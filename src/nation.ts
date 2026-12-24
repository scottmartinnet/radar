import { geoAlbers } from 'd3-geo';
import { EMPTY_DBZ } from './rain';
import { H, MISSING, SCALE, W, cellAt, type Mosaic } from './mosaic';

/** The national map: an equal-area view of the lower 48 states, 2 km to a pixel. */
export const MAP_W = 2500, MAP_H = 1600, MAP_KM = 2;
export const projection = geoAlbers().scale(6371 / MAP_KM).translate([MAP_W / 2, MAP_H / 2]);
/** dBZ of a stored byte; 0 means no radar sees there. */
export const byteDbz = (b: number) => (b - 1) / SCALE + EMPTY_DBZ;

/** Strongest rain at any height, laid out on the map. */
export function flatten(m: Mosaic): Uint8Array<ArrayBuffer> {
  const max = new Uint8Array(W * H), out = new Uint8Array(MAP_W * MAP_H);
  for (const l of m.levels) for (let c = 0; c < max.length; c++) if (l[c] > max[c]) max[c] = l[c];
  // Work out positions every few pixels and blend between them: the projection is slow and very smooth.
  const step = 10, nx = MAP_W / step + 1, ny = MAP_H / step + 1, xs = new Float32Array(nx * ny), ys = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const [lon, lat] = projection.invert!([i * step, j * step])!;
    [xs[j * nx + i], ys[j * nx + i]] = cellAt(lat, lon);
  }
  for (let v = 0; v < MAP_H; v++) for (let u = 0; u < MAP_W; u++) {
    const c = ((v / step) | 0) * nx + ((u / step) | 0), a = (u % step + 0.5) / step, b = (v % step + 0.5) / step;
    const mix = (s: Float32Array) => (1 - b) * ((1 - a) * s[c] + a * s[c + 1]) + b * ((1 - a) * s[c + nx] + a * s[c + nx + 1]);
    const x = mix(xs), y = mix(ys), x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) continue;
    const o = y0 * W + x0, p = max[o], q = max[o + 1], r = max[o + W], s = max[o + W + 1];
    out[v * MAP_W + u] = p === MISSING || q === MISSING || r === MISSING || s === MISSING
      ? max[o + (fx > 0.5 ? 1 : 0) + (fy > 0.5 ? W : 0)]
      : Math.round((1 - fy) * ((1 - fx) * p + fx * q) + fy * ((1 - fx) * r + fx * s));
  }
  return out;
}
