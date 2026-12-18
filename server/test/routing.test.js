// M5: routing provider (straight | osrm) with a mocked OSRM server. No network, no database.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
process.env.NODE_ENV = 'test';
const { config } = await import('../src/config.js');
const { estimateLeg, routingProviderName, clearRoutingCache, setRoutingProvider } =
  await import('../src/services/routing.js');

const A = { lat: 30.0444, lng: 31.2357 }; // Tahrir
const B = { lat: 30.0626, lng: 31.2497 }; // ~2.4 km north-east
const realFetch = globalThis.fetch;
const savedProvider = config.routing.provider;
const savedUrl = config.routing.osrmUrl;
let calls;

/** Replace fetch with `handler(url, init)`; record every URL asked for. */
const mockFetch = (handler) => {
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(String(url));
    return handler(String(url), init);
  };
};
const osrmOk = (duration, distance) => () =>
  new Response(JSON.stringify({ code: 'Ok', routes: [{ duration, distance }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

beforeEach(() => {
  setRoutingProvider(null);
  clearRoutingCache();
  config.routing.osrmUrl = 'http://osrm.test';
  delete process.env.OSRM_TIMEOUT_MS;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  config.routing.provider = savedProvider;
  config.routing.osrmUrl = savedUrl;
  delete process.env.OSRM_TIMEOUT_MS;
});

test('ROUTE-01 default is the straight-line estimate, labelled, and never touches the network', async () => {
  for (const name of [undefined, '', 'straight', 'estimate', 'nonsense']) {
    config.routing.provider = name;
    mockFetch(() => {
      throw new Error('must not be called');
    });
    assert.equal(routingProviderName(), 'straight', `provider=${name}`);
    const r = await estimateLeg({ from: A, to: B, mode: 'car' });
    assert.equal(r.provider, 'straight');
    assert.equal(r.basis, 'Rough estimate (straight line)');
    assert.ok(r.minutes_min > 0 && r.distance_m > 2000);
    assert.equal(calls.length, 0);
  }
});

test('ROUTE-02 osrm: road duration and distance come from the OSRM response; profile follows the mode; base URL from config', async () => {
  config.routing.provider = 'osrm';
  mockFetch(osrmOk(600, 3200));
  assert.equal(routingProviderName(), 'osrm');
  const car = await estimateLeg({ from: A, to: B, mode: 'car' });
  assert.deepEqual(
    [car.provider, car.minutes_min, car.minutes_max, car.distance_m, car.basis],
    ['osrm', 10, 10, 3200, 'Road route (OSRM)'],
  );
  assert.equal(car.fell_back, undefined);
  assert.match(
    calls[0],
    /^http:\/\/osrm\.test\/route\/v1\/driving\/31\.2357,30\.0444;31\.2497,30\.0626\?/,
    'lng,lat order as OSRM expects',
  );
  await estimateLeg({ from: A, to: B, mode: 'walk' });
  assert.match(calls[1], /\/route\/v1\/foot\//);
});

test('ROUTE-03 osrm results are cached per (from, to, mode)', async () => {
  config.routing.provider = 'osrm';
  mockFetch(osrmOk(300, 1000));
  await estimateLeg({ from: A, to: B, mode: 'taxi' });
  await estimateLeg({ from: A, to: B, mode: 'taxi' });
  assert.equal(calls.length, 1);
  await estimateLeg({ from: B, to: A, mode: 'taxi' });
  assert.equal(calls.length, 2, 'the other direction is a different route');
});

test('ROUTE-04 osrm failures fall back to the straight line and say so (HTTP error, bad body, no route, network error)', async () => {
  config.routing.provider = 'osrm';
  const failures = [
    ['HTTP 503', () => new Response('busy', { status: 503 })],
    ['bad JSON', () => new Response('<html>', { status: 200 })],
    ['no route', () => new Response(JSON.stringify({ code: 'NoRoute', routes: [] }), { status: 200 })],
    [
      'network',
      () => {
        throw new TypeError('fetch failed');
      },
    ],
  ];
  for (const [label, handler] of failures) {
    clearRoutingCache();
    mockFetch(handler);
    const r = await estimateLeg({ from: A, to: B, mode: 'car' });
    assert.equal(r.provider, 'straight', label);
    assert.equal(r.fell_back, true, label);
    assert.equal(r.requested_provider, 'osrm', label);
    assert.equal(r.basis, 'Rough estimate (osrm unavailable)', label);
    assert.ok(r.minutes_min > 0, label);
  }
});

test('ROUTE-05 osrm timeout: a slow server is abandoned after OSRM_TIMEOUT_MS and the leg falls back', async () => {
  config.routing.provider = 'osrm';
  process.env.OSRM_TIMEOUT_MS = '300';
  mockFetch(
    (_url, init) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(osrmOk(60, 100)()), 5000);
        init.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(init.signal.reason);
        });
      }),
  );
  const t0 = Date.now();
  const r = await estimateLeg({ from: A, to: B, mode: 'car' });
  const took = Date.now() - t0;
  assert.equal(r.fell_back, true);
  assert.equal(r.provider, 'straight');
  assert.ok(took >= 250 && took < 3000, `gave up after ${took} ms`);
});

test('ROUTE-06 OSRM has no public transport: transit legs use the labelled straight line without asking OSRM', async () => {
  config.routing.provider = 'osrm';
  mockFetch(osrmOk(60, 100));
  const r = await estimateLeg({ from: A, to: B, mode: 'transit' });
  assert.equal(r.provider, 'straight');
  assert.equal(r.fell_back, true);
  assert.equal(calls.length, 0);
});
