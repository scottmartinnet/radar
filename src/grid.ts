import { EMPTY_DBZ } from './level2';
import { pickTilts, sample, type Sweep, type Volume } from './level2';
import { RAD, beamTo, toLocal } from './geo';

/** East/north km per second. */
export interface Motion { east: number; north: number }

export interface Grid {
  nx: number; ny: number; nz: number;
  /** Lower corner and spacing in km; z is altitude above sea level. */
  x0: number; y0: number; z0: number; dx: number; dz: number;
  data: Float32Array;
  /** 0-1: how much of a beam reached this cell. Below the lowest beam the rain is only assumed. */
  seen: Float32Array;
}

const BEAM_DEG = 0.95;

/** Storm motion from two low sweeps of one radar: the shift that best lines them up near the camera. */
export function findMotion(vol: Volume, lat: number, lon: number, radiusKm = 70): Motion {
  const low = Math.min(...vol.sweeps.map((s) => s.el));
  const lows = vol.sweeps.filter((s) => s.el < low + 0.2 && s.gates > 1500).sort((a, b) => a.time - b.time);
  const a = lows[0], b = lows.at(-1)!;
  const dt = (b.time - a.time) / 1000;
  if (!(dt > 90)) return { east: 0, north: 0 };
  const [cx, cy] = toLocal(vol.lat, vol.lon, lat, lon);
  const at = (s: Sweep, x: number, y: number) =>
    Math.max(0, sample(s, Math.atan2(x, y) / RAD, Math.hypot(x, y)) - 15);
  const step = 0.5, n = Math.round((2 * radiusKm) / step) + 1;
  const image = (s: Sweep) => {
    const m = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) m[j * n + i] = at(s, cx - radiusKm + i * step, cy - radiusKm + j * step);
    return m;
  };
  const A = image(a), B = image(b);
  const reach = Math.ceil((dt * 0.03) / step);
  let best = -1, bi = 0, bj = 0;
  for (let sj = -reach; sj <= reach; sj++) for (let si = -reach; si <= reach; si++) {
    let ab = 0, aa = 0, bb = 0;
    for (let j = reach; j < n - reach; j += 2) for (let i = reach; i < n - reach; i += 2) {
      const p = A[j * n + i], q = B[(j + sj) * n + i + si];
      ab += p * q; aa += p * p; bb += q * q;
    }
    const score = ab / Math.sqrt(aa * bb || 1);
    if (score > best) { best = score; bi = si; bj = sj; }
  }
  if (best < 0.5) return { east: 0, north: 0 }; // too little rain to follow
  return { east: (bi * step) / dt, north: (bj * step) / dt };
}

/** Blend radars onto a box around the camera, moving every tilt to where the storm was at `time`. */
export function buildGrid(vols: Volume[], lat: number, lon: number, time: number, motion: Motion,
  halfKm = 90, dx = 0.75, dz = 0.5, topKm = 19): Grid {
  const nx = Math.round((2 * halfKm) / dx) + 1, ny = nx, nz = Math.round(topKm / dz) + 1;
  const sum = new Float32Array(nx * ny * nz), weight = new Float32Array(nx * ny * nz);
  const reached = new Float32Array(nx * ny * nz);
  for (const vol of vols) {
    const tilts = pickTilts(vol.sweeps, time);
    const [cx, cy] = toLocal(vol.lat, vol.lon, lat, lon);
    const shift = tilts.map((s) => [(motion.east * (s.time - time)) / 1000, (motion.north * (s.time - time)) / 1000]);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = cx - halfKm + i * dx, y = cy - halfKm + j * dx, ground = Math.hypot(x, y);
      // Nearer radars see finer detail, so they count for more.
      const w = Math.exp(-((ground / 100) ** 2));
      const read = tilts.map(() => NaN);
      const look = (t: number, range: number) => {
        if (Number.isNaN(read[t])) {
          const px = x + shift[t][0], py = y + shift[t][1];
          read[t] = sample(tilts[t], Math.atan2(px, py) / RAD, range + Math.hypot(px, py) - ground);
        }
        return read[t];
      };
      for (let k = 0; k < nz; k++) {
        const { el, range } = beamTo(ground, k * dz - vol.altKm);
        let v: number, power = 1;
        if (el <= tilts[0].el) { // below the lowest beam: assume rain falls to the ground, but mark how little was seen
          v = look(0, range);
          power = 0.5 ** (((tilts[0].el - el) / (BEAM_DEG / 2)) ** 2); // the beam is at half power half a beamwidth off centre
        }
        else {
          let t = 0;
          while (t < tilts.length && tilts[t].el < el) t++;
          if (t === tilts.length) {
            if (el > tilts[t - 1].el + BEAM_DEG / 2) continue; // overhead gap
            v = look(t - 1, range);
          } else {
            const f = (el - tilts[t - 1].el) / (tilts[t].el - tilts[t - 1].el);
            v = (1 - f) * look(t - 1, range) + f * look(t, range);
          }
        }
        const c = (k * ny + j) * nx + i;
        sum[c] += w * v; weight[c] += w; reached[c] = Math.max(reached[c], power);
      }
    }
  }
  for (let c = 0; c < sum.length; c++) sum[c] = weight[c] > 0 ? sum[c] / weight[c] : EMPTY_DBZ;
  return { nx, ny, nz, x0: -halfKm, y0: -halfKm, z0: 0, dx, dz, data: sum, seen: reached };
}
