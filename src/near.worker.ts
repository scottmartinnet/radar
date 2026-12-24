import { buildGrid, findMotion, type Motion } from './grid';
import type { Volume } from './level2';
import { pack, type Packed } from './volume';

/** A decoded turn of the dish, to keep until dropped. */
export interface Hold { key: string; part: Volume }
/** Build the storms from turns held, one list per radar. `time` is the moment to show; storms are moved along their track to it. */
export interface Job { id: number; radars: string[][]; drop: string[]; lat: number; lon: number; time: number }
export type Reply = { id: number } & ({ lat: number; lon: number; volume: Packed; motion: Motion; time: number; scanned: number; rain: boolean } | { error: string });

const say = (r: Reply, move: Transferable[] = []) => (self as unknown as Worker).postMessage(r, move);
const held = new Map<string, Volume>();

self.onmessage = ({ data }: MessageEvent<Job | Hold>) => {
  if ('key' in data) { held.set(data.key, data.part); return; }
  const { id, radars, drop, lat, lon, time } = data;
  for (const k of drop) held.delete(k);
  try {
    const vols = radars.map((keys) => {
      const parts = keys.flatMap((k) => held.get(k) ?? []);
      return { ...parts[0], sweeps: parts.flatMap((p) => p.sweeps) };
    });
    let motion: Motion = { east: 0, north: 0 };
    for (const v of vols) { motion = findMotion(v, lat, lon); if (motion.east || motion.north) break; }
    const grid = buildGrid(vols, lat, lon, time, motion);
    let cells = 0;
    for (const d of grid.data) if (d >= 20) cells++;
    const low = Math.min(...vols[0].sweeps.map((s) => s.el)) + 0.2;
    const volume = pack(grid), scanned = Math.max(...vols[0].sweeps.filter((s) => s.el < low).map((s) => s.time));
    say({ id, lat, lon, volume, motion, time, scanned, rain: cells > 200 }, [volume.data.buffer]);
  } catch (e) {
    say({ id, error: e instanceof Error ? e.message : String(e) });
  }
};
