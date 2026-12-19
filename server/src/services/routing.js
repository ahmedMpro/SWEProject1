// Travel-time estimates behind a provider interface. ROUTING_PROVIDER=straight (default) | osrm.
// 'straight' is offline and says so (straight line x detour factor). 'osrm' asks an OSRM server (OSRM_URL) with a timeout;
// if it fails the leg falls back to 'straight' and says that too. Every result carries `provider`: 'osrm' or 'straight'.
import { config } from '../config.js';
import { haversine } from '../geo.js';
import { MINUTE_MS } from '../units.js';

export const MODES = ['walk', 'taxi', 'transit', 'car'];
/** Straight-line detour factor and speeds (km/h). Documented constants, not measurements. */
export const ROUTING = { detour: 1.4, speedKmh: { walk: 4.8, taxi: 20, car: 20, transit: 15 }, transitWaitMin: 8 };

const straightProvider = {
  name: 'straight',
  async estimate({ from, to, mode }) {
    const dist = haversine({ lat: from.lat, lng: from.lng }, { lat: to.lat, lng: to.lng }) * ROUTING.detour;
    const mins = (dist / 1000 / ROUTING.speedKmh[mode]) * 60 + (mode === 'transit' ? ROUTING.transitWaitMin : 0);
    return {
      minutes_min: mins,
      minutes_max: mins,
      distance_m: Math.round(dist),
      basis: 'Rough estimate (straight line)',
      provider: 'straight',
    };
  },
};

const cache = new Map();
const TTL = 10 * MINUTE_MS;
const CACHE_MAX = 2000;
/** OSRM request timeout in ms (OSRM_TIMEOUT_MS, default 5000). Read per call so it can be tuned without a restart in tests. */
export const osrmTimeoutMs = () => Math.min(30000, Math.max(200, Number(process.env.OSRM_TIMEOUT_MS) || 5000));

const osrmProvider = {
  name: 'osrm',
  async estimate({ from, to, mode }) {
    if (mode === 'transit') throw new Error('OSRM has no public-transport routing');
    const key = `${from.lat},${from.lng}|${to.lat},${to.lng}|${mode}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL) return hit.v;
    const profile = mode === 'walk' ? 'foot' : 'driving';
    const url = `${config.routing.osrmUrl}/route/v1/${profile}/${from.lng},${from.lat};${to.lng},${to.lat}?overview=false`;
    const res = await fetch(url, { signal: AbortSignal.timeout(osrmTimeoutMs()) });
    if (!res.ok) throw new Error(`OSRM ${res.status}`);
    const r = (await res.json()).routes?.[0];
    if (!r || !Number.isFinite(r.duration) || !Number.isFinite(r.distance)) throw new Error('OSRM returned no route');
    const mins = r.duration / 60;
    const v = {
      minutes_min: mins,
      minutes_max: mins,
      distance_m: Math.round(r.distance),
      basis: 'Road route (OSRM)',
      provider: 'osrm',
    };
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value); // drop the oldest entry
    cache.set(key, { at: Date.now(), v });
    return v;
  },
};

const googleProvider = {
  name: 'google',
  async estimate() {
    throw new Error(
      config.routing.googleKey
        ? 'Google routing is not implemented in this prototype'
        : 'Google routing is not configured',
    );
  },
};

let override = null;
/** Tests inject a fake provider; pass null to restore. */
export const setRoutingProvider = (p) => {
  override = p;
};
// 'estimate' is the old name of 'straight' (older .env files still use it); unknown names also mean 'straight'.
const PROVIDERS = {
  straight: straightProvider,
  estimate: straightProvider,
  osrm: osrmProvider,
  google: googleProvider,
};
const configured = () => override ?? PROVIDERS[String(config.routing.provider || '').toLowerCase()] ?? straightProvider;
export const routingProviderName = () => configured().name;
export const clearRoutingCache = () => cache.clear();

/** Estimate one leg. Never throws for a real provider: if it fails, the leg falls back to the labelled straight-line estimate. */
export async function estimateLeg(args) {
  const provider = configured();
  try {
    const out = await provider.estimate(args);
    return { ...out, provider: out.provider ?? provider.name };
  } catch (e) {
    if (provider.name === 'straight') throw e;
    const r = await straightProvider.estimate(args);
    return {
      ...r,
      basis: `Rough estimate (${provider.name} unavailable)`,
      fell_back: true,
      requested_provider: provider.name,
      fallback_reason: String(e?.message ?? e).slice(0, 120),
    };
  }
}
