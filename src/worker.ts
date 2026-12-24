import { decode } from './level2';
import { buildGrid, findMotion, type Motion } from './grid';
import { pack, type Packed } from './volume';

export interface Job { urls: string[]; lat: number; lon: number; altKm: number; time: number }
export type Reply = { ready: true } | { step: string } | { volume: Packed; motion: Motion; ms: number } | { error: string };

const say = (r: Reply, move: Transferable[] = []) => (self as unknown as Worker).postMessage(r, move);

self.onmessage = async ({ data: job }: MessageEvent<Job>) => {
  try {
    say({ step: 'Loading radar scans' });
    const files = await Promise.all(job.urls.map(async (u) => {
      const r = await fetch(u);
      if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`);
      return new Uint8Array(await r.arrayBuffer());
    }));
    const start = performance.now();
    say({ step: 'Decoding radar scans' });
    const vols = files.map(decode);
    say({ step: 'Tracking storm motion' });
    const motion = findMotion(vols[0], job.lat, job.lon);
    say({ step: 'Building the 3D grid' });
    const grid = buildGrid(vols, job.lat, job.lon, job.time, motion);
    const volume = pack(grid, job.altKm);
    say({ volume, motion, ms: performance.now() - start }, [volume.data.buffer]);
  } catch (e) {
    say({ error: e instanceof Error ? e.message : String(e) });
  }
};

// The decoder loads asynchronously, and a message sent before now would be lost.
say({ ready: true });
