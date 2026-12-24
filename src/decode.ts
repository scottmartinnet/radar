import './bz2-url';
import Level2Radar from 'nexrad-level-2-data';
import { EMPTY_DBZ, type Volume } from './level2';

// Loading the decoder takes a moment, and a worker misses messages sent before then: see pool.ts.

type Sweep = Volume['sweeps'][number];
/** One turn of the dish, as planned: the dish repeats some tilts, and uses low ones twice with different pulses. */
export interface Turn { angle: number; pulses: number; pieces: number }

/** The plan for a scan, from its first piece. */
export function readPlan(first: Uint8Array): Turn[] {
  const plan = new Level2Radar(first, { logger: false }).vcp?.record.elevations ?? [];
  return plan.filter((e) => !!e).map((e) => ({
    angle: e.elevation_angle, pulses: e.waveform_type, pieces: e.super_res_control.super_res.halfDegreeAzimuth ? 6 : 3, // 120 rays each
  }));
}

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

