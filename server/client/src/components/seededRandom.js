/**
 * A small seeded random number generator (mulberry32): the same seed always gives the same sequence, so the generated
 * skylines look identical on every load. Returns a function that yields numbers in [0, 1).
 */
export function seededRandom(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 2 ** 32;
  };
}
