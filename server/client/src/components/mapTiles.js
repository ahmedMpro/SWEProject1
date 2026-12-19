// Which OpenStreetMap tiles cover the part of the world the SVG map shows, and where each one goes in the map's own units.
// Pure maths (no React, no network). The SVG map projects longitude linearly, which is exactly how a tile's left and right edges
// behave; latitude is linear in the SVG and Mercator in a tile, which over a campus-sized area differs by far less than a pixel.
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

export const lngOfTileX = (x, z) => (x / 2 ** z) * 360 - 180;
export const latOfTileY = (y, z) => deg(Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))));
export const tileXOfLng = (lng, z) => Math.floor(((lng + 180) / 360) * 2 ** z);
export const tileYOfLat = (lat, z) => Math.floor(((1 - Math.asinh(Math.tan(rad(lat))) / Math.PI) / 2) * 2 ** z);

/**
 * `view` = { minLng, maxLng, minLat, maxLat } of everything visible; `pxPerDegLng` = map units per degree of longitude.
 * Picks the zoom whose tiles are about 256 map units wide (never more than `maxTiles` tiles) and returns
 * [{ z, x, y, lngW, lngE, latN, latS }] for the tiles that cover the view.
 */
export function tilesFor(view, pxPerDegLng, maxTiles = 42) {
  if (![view.minLng, view.maxLng, view.minLat, view.maxLat, pxPerDegLng].every(Number.isFinite) || pxPerDegLng <= 0)
    return [];
  let z = Math.min(19, Math.max(8, Math.round(Math.log2((pxPerDegLng * 360) / 256))));
  for (;;) {
    const x0 = tileXOfLng(view.minLng, z);
    const x1 = tileXOfLng(view.maxLng, z);
    const y0 = tileYOfLat(view.maxLat, z);
    const y1 = tileYOfLat(view.minLat, z);
    const count = (x1 - x0 + 1) * (y1 - y0 + 1);
    if (count > maxTiles && z <= 8) return []; // a view this big is not a campus map: draw no tiles rather than hundreds of requests
    if (count <= maxTiles) {
      const out = [];
      for (let x = x0; x <= x1; x++)
        for (let y = y0; y <= y1; y++)
          out.push({
            z,
            x,
            y,
            lngW: lngOfTileX(x, z),
            lngE: lngOfTileX(x + 1, z),
            latN: latOfTileY(y, z),
            latS: latOfTileY(y + 1, z),
          });
      return out;
    }
    z -= 1;
  }
}

export const tileUrl = (t) => `/api/map/tiles/${t.z}/${t.x}/${t.y}.png`;
