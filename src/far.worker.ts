import { cropMosaic, latestStamp, loadMosaic, type Mosaic } from './mosaic';
import { flatten } from './nation';
import type { Motion } from './grid';
import { pack, type Packed } from './volume';

/** `stamp` fixes the mosaic's time; without it the newest is used. `time` is the moment to show. */
export interface FarJob { id: number; lat: number; lon: number; stamp?: string; check: boolean; time: number; motion: Motion }
/** Asks for the national map, looking for a newer mosaic if `check`. */
export interface NationJob { nation: true; check: boolean }
export type NationReply = { nation: Uint8Array<ArrayBuffer>; time: number } | { nation: null; error: string };
export type FarReply = { id: number } & ({ lat: number; lon: number; grid: Packed | null; time: number } | { error: string });

const say = (r: FarReply | NationReply, move: Transferable[] = []) => (self as unknown as Worker).postMessage(r, move);
/** `pinned` while holding the demo's old mosaic, which live views must not use. */
let have = '', pinned = false, mosaic: Mosaic | null = null, queue = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<FarJob | NationJob>) => { queue = queue.then(() => ('nation' in data ? nation(data) : run(data))); };

async function load(check: boolean, stamp?: string) {
  const want = stamp ?? (check || pinned || !mosaic ? await latestStamp() : have);
  if (!want) throw new Error('The national mosaic has no recent data');
  if (want !== have) { mosaic = await loadMosaic(want); have = want; }
  pinned = !!stamp;
  return mosaic!;
}

async function nation({ check }: NationJob) {
  try {
    const m = await load(check), map = flatten(m);
    say({ nation: map, time: m.time }, [map.buffer]);
  } catch (e) {
    say({ nation: null, error: e instanceof Error ? e.message : String(e) });
  }
}

async function run({ id, lat, lon, stamp, check, time, motion }: FarJob) {
  try {
    const m = await load(check, stamp), g = cropMosaic(m, lat, lon, time, motion), grid = g && pack(g);
    say({ id, lat, lon, grid, time: m.time }, grid ? [grid.data.buffer] : []);
  } catch (e) {
    say({ id, error: e instanceof Error ? e.message : String(e) });
  }
}
