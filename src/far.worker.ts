import { cropMosaic, latestStamp, loadMosaic, type Mosaic } from './mosaic';
import type { Motion } from './grid';
import { pack, type Packed } from './volume';

/** `stamp` fixes the mosaic's time; without it the newest is used. `time` is the moment to show. */
export interface FarJob { id: number; lat: number; lon: number; stamp?: string; check: boolean; time: number; motion: Motion }
export type FarReply = { id: number } & ({ lat: number; lon: number; grid: Packed | null; time: number } | { error: string });

const say = (r: FarReply, move: Transferable[] = []) => (self as unknown as Worker).postMessage(r, move);
let have = '', mosaic: Mosaic | null = null, queue = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<FarJob>) => { queue = queue.then(() => run(data)); };

async function run({ id, lat, lon, stamp, check, time, motion }: FarJob) {
  try {
    const want = stamp ?? (check || !mosaic ? await latestStamp() : have);
    if (!want) throw new Error('The national mosaic has no recent data');
    if (want !== have) { mosaic = await loadMosaic(want); have = want; }
    const g = cropMosaic(mosaic!, lat, lon, time, motion), grid = g && pack(g);
    say({ id, lat, lon, grid, time: mosaic!.time }, grid ? [grid.data.buffer] : []);
  } catch (e) {
    say({ id, error: e instanceof Error ? e.message : String(e) });
  }
}
