import { decode, type Volume } from './level2';
import { buildGrid, findMotion, type Motion } from './grid';
import { pack, type Packed } from './volume';
import { scanUrl } from './stations';

/** `time` is the moment to show; storms are moved along their track to it. */
export interface Job { id: number; scans: string[]; lat: number; lon: number; time: number }
export type Reply = { ready: true } | { id: number } & (
  { step: string } | { lat: number; lon: number; scans: string[]; volume: Packed; motion: Motion; scanned: number; rain: boolean; ms: number } | { error: string });

const say = (r: Reply, move: Transferable[] = []) => (self as unknown as Worker).postMessage(r, move);
const decoded = new Map<string, Volume>();

async function load(id: number, name: string): Promise<Volume> {
  const have = decoded.get(name);
  if (have) return have;
  const r = await fetch(scanUrl(name));
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  say({ id, step: 'Decoding radar scans' });
  return decode(bytes);
}

let queue = Promise.resolve();
self.onmessage = ({ data: job }: MessageEvent<Job>) => { queue = queue.then(() => run(job)); };

async function run({ id, scans, lat, lon, time }: Job) {
  try {
    say({ id, step: 'Loading radar scans' });
    const vols = await Promise.all(scans.map((s) => load(id, s)));
    decoded.clear(); // keep only what is on screen; a scan is large
    scans.forEach((s, i) => decoded.set(s, vols[i]));
    const start = performance.now();
    say({ id, step: 'Building the storms' });
    let motion: Motion = { east: 0, north: 0 };
    for (const v of vols) { motion = findMotion(v, lat, lon); if (motion.east || motion.north) break; }
    const grid = buildGrid(vols, lat, lon, time, motion);
    let cells = 0;
    for (const d of grid.data) if (d >= 20) cells++;
    const volume = pack(grid), scanned = Math.max(...vols[0].sweeps.map((s) => s.time));
    say({ id, lat, lon, scans, volume, motion, scanned, rain: cells > 200, ms: performance.now() - start }, [volume.data.buffer]);
  } catch (e) {
    say({ id, error: e instanceof Error ? e.message : String(e) });
  }
}

// The decoder loads asynchronously, and a message sent before now would be lost.
say({ ready: true });
