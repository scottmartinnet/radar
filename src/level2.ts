/** Stands for no rain. */
export const EMPTY_DBZ = -10;

export interface Sweep {
  el: number;
  /** Middle of the sweep, ms since epoch. */
  time: number;
  /** Data is resampled to evenly spaced azimuths starting at 0. */
  rays: number;
  gates: number;
  firstKm: number;
  gateKm: number;
  dbz: Float32Array;
}
export interface Volume { lat: number; lon: number; altKm: number; sweeps: Sweep[] }

/** One sweep per tilt, lowest first: the long-range one nearest the wanted time. */
export function pickTilts(sweeps: Sweep[], time: number): Sweep[] {
  const out: Sweep[] = [];
  for (const s of [...sweeps].sort((a, b) => a.el - b.el)) {
    const last = out.at(-1);
    if (!last || s.el - last.el > 0.2) { out.push(s); continue; }
    const longer = s.gates - last.gates;
    if (longer > 100 || (longer > -100 && Math.abs(s.time - time) < Math.abs(last.time - time))) out[out.length - 1] = s;
  }
  return out;
}

/** Reflectivity at an azimuth and range, blended between neighbouring samples. */
export function sample(s: Sweep, azDeg: number, rangeKm: number): number {
  const g = (rangeKm - s.firstKm) / s.gateKm;
  if (g < 0 || g >= s.gates - 1) return EMPTY_DBZ;
  const a = ((((azDeg % 360) + 360) % 360) * s.rays) / 360;
  const a0 = Math.floor(a) % s.rays, a1 = (a0 + 1) % s.rays, fa = a - Math.floor(a);
  const g0 = Math.floor(g), fg = g - g0, d = s.dbz, n = s.gates;
  return (1 - fa) * ((1 - fg) * d[a0 * n + g0] + fg * d[a0 * n + g0 + 1])
    + fa * ((1 - fg) * d[a1 * n + g0] + fg * d[a1 * n + g0 + 1]);
}
