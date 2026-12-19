// Bus supervisor accounts as the transport office manages them (docs/BUS_SUPERVISOR_PLAN.md §2.4). Same rules as students.js:
// nothing is hard-deleted (deactivate ends every session at once because requireRole checks `active`), and the office never
// needs to know the password (it can email an invitation link instead). Deactivating also closes the bus assignments.
import crypto from 'node:crypto';
import { bad, conflict, notFound, str, nowIso } from '../util.js';
import { checkPasswordStrength, hashPassword } from './auth.js';
import { audit } from './audit.js';
import { EMAIL } from './students.js';

// Same phone rule as drivers (QA-D005): digits with an optional leading +, spaces and dashes allowed, 8-15 digits.
const PHONE = /^\+?[0-9][0-9 -]{6,18}[0-9]$/;

function phoneOf(v, cur) {
  if (v === undefined) return cur ?? null;
  const phone = str(v, 'Phone', { max: 30, optional: true });
  if (phone == null) return null;
  const digits = phone.replace(/\D/g, '').length;
  if (!PHONE.test(phone) || digits < 8 || digits > 15)
    throw bad('Phone must be a phone number, for example +20 100 123 4567');
  return phone;
}

async function identity(db, b, cur = null) {
  const name = str(b.name === undefined ? cur?.name : b.name, 'Name', { min: 2, max: 80 });
  const email = str(b.email === undefined ? cur?.email : b.email, 'Email', { max: 120 }).toLowerCase();
  if (!EMAIL.test(email)) throw bad('Enter a valid email address');
  if (await db.get('SELECT id FROM users WHERE email = ? AND id <> ?', email, cur?.id ?? 0))
    throw conflict('An account with this email already exists', 'email_taken');
  return { name, email, phone: phoneOf(b.phone, cur?.phone) };
}

/** One supervisor with their current buses and open incident count. */
export async function getSupervisor(db, id) {
  const s = await db.get(
    `SELECT u.id, u.name, u.email, u.phone, u.active, u.locked_until, u.created_at,
            (u.locked_until IS NOT NULL AND u.locked_until > now()) AS locked,
            (SELECT COUNT(*) FROM supervisor_incidents i WHERE i.supervisor_id = u.id AND i.status <> 'resolved') AS open_incidents
       FROM users u WHERE u.id = ? AND u.role = 'supervisor'`,
    id,
  );
  if (!s) throw notFound('Supervisor not found');
  s.buses = await db.all(
    `SELECT b.id, b.number, b.plate, b.status, r.code AS route_code FROM bus_supervisors bs JOIN buses b ON b.id = bs.bus_id
       LEFT JOIN routes r ON r.id = b.route_id WHERE bs.supervisor_id = ? AND bs.unassigned_at IS NULL ORDER BY b.number`,
    id,
  );
  return s;
}

export async function createSupervisor(db, b, actor) {
  const who = await identity(db, b);
  const password = b.password == null || b.password === '' ? null : b.password;
  if (password != null) checkPasswordStrength(password);
  const hash = hashPassword(password ?? crypto.randomBytes(24).toString('base64url'));
  const id = (
    await db.run(
      'INSERT INTO users (role, email, name, phone, password_hash) VALUES (?,?,?,?,?)',
      'supervisor',
      who.email,
      who.name,
      who.phone,
      hash,
    )
  ).id;
  await audit(db, { actor, action: 'supervisor.create', entity: 'user', id, detail: who.email });
  return { supervisor: await getSupervisor(db, id), hasPassword: password != null };
}

export async function updateSupervisor(db, id, b, actor) {
  const cur = await db.get("SELECT * FROM users WHERE id = ? AND role = 'supervisor'", id);
  if (!cur) throw notFound('Supervisor not found');
  const who = await identity(db, b, cur);
  await db.run('UPDATE users SET name = ?, email = ?, phone = ? WHERE id = ?', who.name, who.email, who.phone, id);
  const changed = ['name', 'email', 'phone'].filter((k) => who[k] !== (cur[k] ?? null));
  if (changed.length)
    await audit(db, { actor, action: 'supervisor.update', entity: 'user', id, detail: changed.join(', ') });
  return getSupervisor(db, id);
}

/** Deactivate: sessions end now, sign-in and password reset stop working, and every bus is released for another supervisor. */
export async function deactivateSupervisor(db, id, actor) {
  return db.tx(async () => {
    const cur = await db.get("SELECT * FROM users WHERE id = ? AND role = 'supervisor' FOR UPDATE", id);
    if (!cur) throw notFound('Supervisor not found');
    if (!cur.active) throw conflict('This supervisor is already deactivated', 'already_inactive');
    await db.run('UPDATE users SET active = 0 WHERE id = ?', id);
    const freed = await db.run(
      'UPDATE bus_supervisors SET unassigned_at = ? WHERE supervisor_id = ? AND unassigned_at IS NULL',
      nowIso(),
      id,
    );
    await audit(db, {
      actor,
      action: 'supervisor.deactivate',
      entity: 'user',
      id,
      detail: freed.changes ? `${freed.changes} bus(es) released` : null,
    });
    return { supervisor: await getSupervisor(db, id), released_buses: freed.changes };
  });
}

export async function reactivateSupervisor(db, id, actor) {
  const cur = await db.get("SELECT * FROM users WHERE id = ? AND role = 'supervisor'", id);
  if (!cur) throw notFound('Supervisor not found');
  if (cur.active) throw conflict('This supervisor is already active', 'already_active');
  await db.run('UPDATE users SET active = 1, failed_logins = 0, locked_until = NULL WHERE id = ?', id);
  await audit(db, { actor, action: 'supervisor.reactivate', entity: 'user', id });
  return getSupervisor(db, id);
}

export async function unlockSupervisor(db, id, actor) {
  const cur = await db.get("SELECT * FROM users WHERE id = ? AND role = 'supervisor'", id);
  if (!cur) throw notFound('Supervisor not found');
  await db.run('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?', id);
  await audit(db, { actor, action: 'supervisor.unlock', entity: 'user', id });
  return getSupervisor(db, id);
}
