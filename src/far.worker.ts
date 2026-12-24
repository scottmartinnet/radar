import { cropMosaic, type Mosaic } from './mosaic';
import type { Motion } from './grid';
import { pack, type Packed, type Track } from './volume';

/** Cut the storms around a point out of the national mosaic sent last. `time` is the moment to show. */
export interface FarJob { id: number; lat: number; lon: number; time: number; motion: Motion }
/** `time` is when the mosaic was made; `track` starts at the moment asked for. */
export interface FarReply { id: number; lat: number; lon: number; grid: Packed | null; time: number; track: Track }

let mosaic: Mosaic | null = null;
self.onmessage = ({ data }: MessageEvent<FarJob | Mosaic>) => {
  if ('levels' in data) { mosaic = data; return; }
  const { id, lat, lon, time, motion } = data, g = cropMosaic(mosaic!, lat, lon, time, motion), grid = g && pack(g);
  (self as unknown as Worker).postMessage({ id, lat, lon, grid, time: mosaic!.time, track: { ...motion, time } } satisfies FarReply, grid ? [grid.data.buffer] : []);
};
