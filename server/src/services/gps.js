// GPS API (M2): per-bus device keys and batch ingest of buffered fixes with noise filtering.
// Nothing here invents a position: every fix is either stored and applied, or counted under the reason it was refused.
import crypto from 'node:crypto';
import { haversine, validCoord } from '../geo.js';
import { bad, conflict, notFound, unauthorized } from '../util.js';
import { audit } from './audit.js';
import { ingestPosition } from './transit.js';
import { insertRow } from '../db/rows.js';
import { SECOND_MS, MINUTE_MS, DAY_MS } from '../units.js';

export const GPS = {
  maxBatch: 200, // fixes per request (a phone offline for ~10 min at one fix every 3 s)
  futureSkewMs: MINUTE_MS, // a fix stamped further ahead than this is refused
  maxAgeMs: DAY_MS, // a buffered fix older than this is refused (the trip it belonged to is long over)
  maxAccuracyM: 100, // a fix whose own error radius is worse than this is noise
  maxReportedSpeedMps: 80, // a fix whose own speed_mps field is above this is refused as invalid
  maxSpeedMps: 40, // 144 km/h: a campus bus cannot do this; the jump between two fixes beyond it is a glitch
  minJumpM: 100, // ...but only when the jump is longer than normal GPS jitter
  keepDays: 30, // history and batch log retention
};
/** Share of batches that also prune old history (housekeeping rides on normal traffic; no separate job to forget to start). */
const PRUNE_CHANCE = 0.01;
/** Why a fix was refused: the counter in the batch log, and the name in the answer. */
const REJECT_REASONS = {
  invalid: 'invalid',
  future: 'future',
  old: 'too_old',
  accuracy: 'poor_accuracy',
  speed: 'impossible_speed',
};

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const newDeviceKey = () => `cmk_${crypto.randomBytes(32).toString('base64url')}`;

// ---------------------------------------------------------------- device keys (admin)

/**
 * Create or rotate the bus's device key. The old key stops working in the same transaction. Returns the plain key ONCE.
 * `simulated`: the key is for the Campus Simulator (services/simulator.js). Its fixes are labelled simulated and may skip ahead.
 */
export async function issueDeviceKey(db, admin, { busId, label = null, simulated = false }) {
  const bus = await db.get('SELECT id, number FROM buses WHERE id = ?', busId);
  if (!bus) throw notFound('Bus not found');
  const key = newDeviceKey();
  const row = await db.tx(async () => {
    await db.get('SELECT id FROM buses WHERE id = ? FOR UPDATE', busId); // two admins rotating at once are serialised
    const had = await db.run(
      'UPDATE bus_device_keys SET revoked_at = now() WHERE bus_id = ? AND revoked_at IS NULL',
      busId,
    );
    const r = await db.run(
      'INSERT INTO bus_device_keys (bus_id, key_hash, key_hint, label, created_by, simulated) VALUES (?,?,?,?,?,?)',
      busId,
      sha256(key),
      key.slice(-4),
      label,
      admin?.id ?? null,
      simulated ? 1 : 0,
    );
    await audit(db, {
      actor: admin,
      action: `gps.key.${simulated ? 'simulate' : had.changes ? 'rotate' : 'create'}`,
      entity: 'bus',
      id: busId,
      detail: `Bus ${bus.number}`,
    });
    return db.get('SELECT id, bus_id, key_hint, label, created_at, simulated FROM bus_device_keys WHERE id = ?', r.id);
  });
  return { key, device: row };
}

export async function revokeDeviceKey(db, admin, busId) {
  const bus = await db.get('SELECT id, number FROM buses WHERE id = ?', busId);
  if (!bus) throw notFound('Bus not found');
  const r = await db.run(
    'UPDATE bus_device_keys SET revoked_at = now() WHERE bus_id = ? AND revoked_at IS NULL',
    busId,
  );
  if (!r.changes) throw conflict('This bus has no active device key');
  await audit(db, { actor: admin, action: 'gps.key.revoke', entity: 'bus', id: busId, detail: `Bus ${bus.number}` });
}

/** Every bus with its key status, last activity and the last 24 h of batch counters, for the admin monitor. */
export async function deviceOverview(db, now = Date.now()) {
  const since = new Date(now - DAY_MS).toISOString();
  const rows = await db.all(
    `SELECT b.id AS bus_id, b.number, b.plate, b.status,
            k.id AS key_id, k.key_hint, k.label, k.created_at AS key_created_at, k.last_used_at, k.simulated AS key_simulated,
            p.ts AS position_ts, p.source AS position_source,
            COALESCE(l.batches, 0) AS batches_24h, COALESCE(l.errors, 0) AS batch_errors_24h,
            COALESCE(l.received, 0) AS fixes_24h, COALESCE(l.accepted, 0) AS accepted_24h, COALESCE(l.duplicates, 0) AS duplicates_24h,
            COALESCE(l.out_of_order, 0) AS out_of_order_24h, COALESCE(l.rejected, 0) AS rejected_24h
     FROM buses b
     LEFT JOIN bus_device_keys k ON k.bus_id = b.id AND k.revoked_at IS NULL
     LEFT JOIN bus_positions p ON p.bus_id = b.id
     LEFT JOIN (SELECT bus_id, COUNT(*) AS batches, COUNT(*) FILTER (WHERE error IS NOT NULL) AS errors, SUM(fixes) AS received,
                       SUM(accepted) AS accepted, SUM(duplicates) AS duplicates, SUM(out_of_order) AS out_of_order,
                       SUM(rejected_invalid + rejected_future + rejected_old + rejected_accuracy + rejected_speed) AS rejected
                FROM gps_ingest_log WHERE received_at >= ? GROUP BY bus_id) l ON l.bus_id = b.id
     ORDER BY b.number`,
    since,
  );
  return rows.map((r) => {
    const age = r.position_ts ? Math.max(0, Math.round((now - new Date(r.position_ts).getTime()) / SECOND_MS)) : null;
    // "real" = a device reported it; "simulated" = the demo simulator; "none" = no position at all.
    const data = r.position_source == null ? 'none' : r.position_source === 'demo' ? 'simulated' : 'real';
    return { ...r, position_age_sec: age, data, has_key: r.key_id != null };
  });
}

// ---------------------------------------------------------------- batch ingest (device)

/** The bus a device key belongs to, or a 401. Records "last used" (at most every 30 s, so a busy phone does not write on every batch). */
export async function authDevice(db, key) {
  if (typeof key !== 'string' || key.length < 20 || key.length > 200) throw unauthorized('Invalid device key');
  const k = await db.get(
    `SELECT k.id AS key_id, k.bus_id, k.simulated, b.number AS bus_number FROM bus_device_keys k JOIN buses b ON b.id = k.bus_id
     WHERE k.key_hash = ? AND k.revoked_at IS NULL`,
    sha256(key),
  );
  if (!k) throw unauthorized('Invalid device key');
  await db.run(
    "UPDATE bus_device_keys SET last_used_at = now() WHERE id = ? AND (last_used_at IS NULL OR last_used_at < now() - interval '30 seconds')",
    k.key_id,
  );
  return k;
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** Why a single fix is refused before it touches the database, or null. Pure. */
export function screenFix(f, now = Date.now()) {
  if (!f || typeof f !== 'object') return { reason: 'invalid' };
  const { lat, lng } = f;
  if (!finite(lat) || !finite(lng) || !validCoord(lat, lng)) return { reason: 'invalid' };
  if (typeof f.ts !== 'string' && !finite(f.ts)) return { reason: 'invalid' };
  const t = new Date(f.ts).getTime();
  if (!Number.isFinite(t)) return { reason: 'invalid' };
  for (const [v, min, max] of [
    [f.speed_mps, 0, GPS.maxReportedSpeedMps],
    [f.heading, 0, 360],
    [f.accuracy_m, 0, 1e6],
  ]) {
    if (v != null && (!finite(v) || v < min || v > max)) return { reason: 'invalid' };
  }
  if (t > now + GPS.futureSkewMs) return { reason: 'future' };
  if (t < now - GPS.maxAgeMs) return { reason: 'old' };
  if (f.accuracy_m != null && f.accuracy_m > GPS.maxAccuracyM) return { reason: 'accuracy' };
  return { t };
}

/** True when moving from `prev` to the new fix would need an impossible speed. */
export function impossibleJump(prev, next) {
  const dt = (next.t - new Date(prev.ts).getTime()) / SECOND_MS;
  if (dt <= 0) return false;
  const d = haversine({ lat: prev.lat, lng: prev.lng }, { lat: next.lat, lng: next.lng });
  return d > GPS.minJumpM && d / dt > GPS.maxSpeedMps;
}

/**
 * Ingest a batch of buffered fixes for one bus. Fixes are processed oldest first, so the order the phone sent them in does not matter.
 * Idempotent: a fix with the same (bus, ts) is stored once and counted as a duplicate when it is sent again.
 */
/** Screen every fix; the usable ones come back oldest first, the others are counted by reason. */
function screenAll(fixes, counts, now) {
  const screened = [];
  for (const f of fixes) {
    const s = screenFix(f, now);
    if (s.reason) counts[`rejected_${s.reason}`] += 1;
    else
      screened.push({
        t: s.t,
        lat: f.lat,
        lng: f.lng,
        speed: f.speed_mps ?? null,
        heading: f.heading ?? null,
        accuracy: f.accuracy_m ?? null,
      });
  }
  return screened.sort((a, b) => a.t - b.t);
}

/** Store one screened fix and apply it to the bus's trip. Returns which counter it adds to. */
async function storeFix(db, device, f) {
  const iso = new Date(f.t).toISOString();
  const prev = await db.get(
    'SELECT lat, lng, ts FROM gps_fixes WHERE bus_id = ? AND ts < ? ORDER BY ts DESC LIMIT 1',
    device.bus_id,
    iso,
  );
  // A simulator key may skip ahead along the route ("jump to before a stop"); a real device never teleports.
  if (prev && !device.simulated && impossibleJump(prev, f)) return { outcome: 'rejected_speed' };
  const ins = await insertRow(
    db,
    'gps_fixes',
    {
      bus_id: device.bus_id,
      ts: iso,
      lat: f.lat,
      lng: f.lng,
      speed_mps: f.speed,
      heading: f.heading,
      accuracy_m: f.accuracy,
      simulated: device.simulated ? 1 : 0,
    },
    'ON CONFLICT (bus_id, ts) DO NOTHING',
  );
  if (!ins.changes) return { outcome: 'duplicates' };
  // 'simulator': the position is labelled simulated ('demo') and its stop passages are kept out of the learning data
  const out = await ingestPosition(db, {
    busId: device.bus_id,
    lat: f.lat,
    lng: f.lng,
    speed: f.speed,
    heading: f.heading,
    ts: iso,
    source: device.simulated ? 'simulator' : 'device',
  });
  return out.accepted ? { outcome: 'accepted', iso } : { outcome: 'out_of_order' };
}

/** One gps_ingest_log row per batch: the counters, and the error when the batch was refused as a whole. */
const logBatch = (db, device, counts, error = null) =>
  insertRow(db, 'gps_ingest_log', { bus_id: device.bus_id, key_id: device.key_id, ...counts, error });

function batchSummary(counts, latest) {
  const reasons = Object.keys(REJECT_REASONS);
  return {
    received: counts.fixes,
    accepted: counts.accepted,
    duplicates: counts.duplicates,
    out_of_order: counts.out_of_order,
    rejected: reasons.reduce((n, r) => n + counts[`rejected_${r}`], 0),
    rejected_by_reason: Object.fromEntries(reasons.map((r) => [REJECT_REASONS[r], counts[`rejected_${r}`]])),
    latest_ts: latest,
  };
}

export async function ingestBatch(db, device, fixes, now = Date.now()) {
  const counts = {
    fixes: Array.isArray(fixes) ? fixes.length : 0,
    accepted: 0,
    duplicates: 0,
    out_of_order: 0,
    ...Object.fromEntries(Object.keys(REJECT_REASONS).map((r) => [`rejected_${r}`, 0])),
  };
  if (!Array.isArray(fixes) || !fixes.length) {
    await logBatch(db, device, counts, 'fixes must be a non-empty list');
    throw bad('fixes must be a non-empty list');
  }
  if (fixes.length > GPS.maxBatch) {
    await logBatch(db, device, counts, `too many fixes (max ${GPS.maxBatch})`);
    throw bad(`At most ${GPS.maxBatch} fixes per batch`);
  }

  let latest = null;
  for (const f of screenAll(fixes, counts, now)) {
    const { outcome, iso } = await storeFix(db, device, f);
    counts[outcome] += 1;
    if (iso) latest = iso;
  }
  await logBatch(db, device, counts);
  if (Math.random() < PRUNE_CHANCE) await pruneOld(db);
  return batchSummary(counts, latest);
}

export async function pruneOld(db, now = Date.now()) {
  const cutoff = new Date(now - GPS.keepDays * DAY_MS).toISOString();
  await db.run('DELETE FROM gps_fixes WHERE ts < ?', cutoff);
  await db.run('DELETE FROM gps_ingest_log WHERE received_at < ?', cutoff);
}
