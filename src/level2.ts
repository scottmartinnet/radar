import './bz2-url';
import Level2Radar from 'nexrad-level-2-data';

/** What the grid holds where the radar saw nothing. */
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

/** Averages a few gates of correlation, which is noisy one gate at a time. */
function isWeather(rho: (number | null)[], k: number): boolean {
  let sum = 0, n = 0;
  for (let q = Math.max(0, k - 3); q <= k + 3 && q < rho.length; q++) { const r = rho[q]; if (r !== null) { sum += r; n++; } }
  return n === 0 || sum / n > 0.8;
}

export function decode(file: Uint8Array): Volume {
  const radar = new Level2Radar(file, { logger: false });
  const sweeps: Sweep[] = [];
  let site: Omit<Volume, 'sweeps'> | undefined;
  for (const n of radar.listElevations()) {
    radar.setElevation(n);
    const radials = radar.getHeader().filter((r) => r?.reflect);
    if (radials.length < 300) continue;
    const v = radials[0].volume;
    if (v) site ??= { lat: v.latitude, lon: v.longitude, altKm: (v.elevation + v.feedhorn_height) / 1000 };
    const { first_gate, gate_size } = radials[0].reflect!;
    const gates = Math.max(...radials.map((r) => r.reflect!.gate_count));
    const rays = radials.length > 500 ? 720 : 360;
    const dbz = new Float32Array(rays * gates).fill(EMPTY_DBZ);
    const sorted = [...radials].sort((a, b) => a.azimuth - b.azimuth);
    let j = 0;
    for (let i = 0; i < rays; i++) {
      const az = (i * 360) / rays;
      while (j < sorted.length - 1 && Math.abs(sorted[j + 1].azimuth - az) <= Math.abs(sorted[j].azimuth - az)) j++;
      const ray = az < 1 && 360 - sorted.at(-1)!.azimuth + az < Math.abs(sorted[j].azimuth - az) ? sorted.at(-1)! : sorted[j];
      const data = ray.reflect!.moment_data, rho = ray.rho?.moment_data;
      for (let k = 0; k < data.length; k++) {
        const d = data[k];
        if (d === null || d <= EMPTY_DBZ) continue;
        if (rho && d < 45 && !isWeather(rho, k)) continue;
        dbz[i * gates + k] = d;
      }
    }
    const els = radials.map((r) => r.elevation_angle).sort((a, b) => a - b);
    const times = radials.map((r) => (r.julian_date - 1) * 864e5 + r.mseconds);
    sweeps.push({
      el: els[els.length >> 1], time: (Math.min(...times) + Math.max(...times)) / 2,
      rays, gates, firstKm: first_gate, gateKm: gate_size, dbz,
    });
  }
  if (!site) throw new Error('No radar site in file');
  return { ...site, sweeps };
}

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
