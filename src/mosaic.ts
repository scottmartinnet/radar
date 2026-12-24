import { EMPTY_DBZ } from './level2';
import { fromLocal } from './geo';
import type { Grid, Motion } from './grid';

/**
 * NOAA's MRMS mosaic: every radar in the lower 48 states merged into one 3D picture every 2 minutes.
 * We read nine of its heights at half resolution, which is plenty for storms in the distance.
 */
export const HEIGHTS = ['01.00', '02.00', '03.00', '04.50', '06.00', '08.00', '10.00', '13.00', '16.00'];
const BUCKET = 'https://noaa-mrms-pds.s3.amazonaws.com/';
const NI = 7000, NJ = 3500, NORTH = 54.995, WEST = -129.995, CELL = 0.01;
export const W = NI / 2, H = NJ / 2;
/** Stored bytes: 0 = no radar sees here, 1 and up = dBZ from EMPTY_DBZ in thirds. */
export const MISSING = 0, SCALE = 3;
/** Column and row (fractional) of a place; half-size cells sit half a cell in. */
export const cellAt = (lat: number, lon: number): [number, number] => [(lon - WEST) / (2 * CELL) - 0.25, (NORTH - lat) / (2 * CELL) - 0.25];

export interface Mosaic { time: number; levels: Uint8Array[] }

export const COMPOSITE = 'MergedReflectivityQCComposite_00.50';
export const product = (h: string) => `MergedReflectivityQC_${h}`;
export const layerUrl = (path: string, stamp: string) => `${BUCKET}CONUS/${path}/${stamp.slice(0, 8)}/MRMS_${path}_${stamp}.grib2.gz`;
export const stampOf = (t: number) => { const s = new Date(t).toISOString().replace(/\D/g, ''); return `${s.slice(0, 8)}-${s.slice(8, 14)}`; };
export const timeOf = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(9, 11), +s.slice(11, 13), +s.slice(13, 15));

/** Moments published in the last 20 minutes for one product. */
async function stamps(path: string, now: number): Promise<string[]> {
  const from = stampOf(now - 20 * 60e3), days = [...new Set([from, stampOf(now)].map((s) => s.slice(0, 8)))];
  const lists = await Promise.all(days.map(async (day) => {
    const prefix = `CONUS/${path}/${day}/MRMS_${path}_`;
    const r = await fetch(`${BUCKET}?${new URLSearchParams({ 'list-type': '2', prefix, 'start-after': prefix + from })}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`National mosaic: HTTP ${r.status}`);
    return [...(await r.text()).matchAll(/_(\d{8}-\d{6})\.grib2\.gz<\/Key>/g)].map((m) => m[1]);
  }));
  return lists.flat().sort();
}
/** Newest moment for which every height has been published. */
export async function latestStamp(now = Date.now()): Promise<string | null> {
  const [first, ...rest] = await Promise.all(HEIGHTS.map((h) => stamps(product(h), now)));
  return first.filter((s) => rest.every((l) => l.includes(s))).at(-1) ?? null;
}
/** Newest national map: the strongest rain at any height, already worked out by NOAA. */
export const latestComposite = async (now = Date.now()) => (await stamps(COMPOSITE, now)).at(-1) ?? null;

export async function loadLayer(address: string): Promise<Uint8Array<ArrayBuffer>> {
  const r = await fetch(address);
  if (!r.ok) throw new Error(`National mosaic: HTTP ${r.status}`);
  return readGrib(new Uint8Array(await new Response(r.body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()));
}

/** One MRMS GRIB2 file: a fixed lat/lon grid whose values are a 16-bit greyscale PNG. */
export async function readGrib(b: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (v.getUint32(0) !== 0x47524942) throw new Error('Not a GRIB file');
  let ref = 0, div = 1;
  for (let o = 16; o < b.length - 4;) {
    const n = v.getUint32(o), section = b[o + 4];
    if (section === 3 && (v.getUint32(o + 30) !== NI || v.getUint32(o + 34) !== NJ)) throw new Error('Unexpected mosaic grid');
    if (section === 5) {
      if (v.getUint16(o + 9) !== 41 || b[o + 19] !== 16 || v.getUint16(o + 15) !== 0) throw new Error('Unexpected mosaic packing');
      ref = v.getFloat32(o + 11); div = 10 ** v.getUint16(o + 17);
    }
    if (section === 7) return readPng(b.subarray(o + 5, o + n), ref, div);
    o += n;
  }
  throw new Error('No data in GRIB file');
}

/** Unpacks the PNG row by row, halving it as it goes: whole, it would need 50 MB. */
async function readPng(png: Uint8Array, ref: number, div: number): Promise<Uint8Array<ArrayBuffer>> {
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength), parts: BlobPart[] = [];
  for (let p = 8; p < png.length;) {
    const n = v.getUint32(p);
    if (v.getUint32(p + 4) === 0x49444154) parts.push(png.slice(p + 8, p + 8 + n));
    p += 12 + n;
  }
  const out = new Uint8Array(W * H), sum = new Float32Array(W), count = new Uint8Array(W), size = NI * 2;
  let row = new Uint8Array(size), above = new Uint8Array(size), filter = -1, at = 0, j = 0;
  const reader = new Blob(parts).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    for (let p = 0; p < value.length;) {
      if (filter < 0) { filter = value[p++]; at = 0; continue; }
      const n = Math.min(size - at, value.length - p);
      row.set(value.subarray(p, p + n), at); at += n; p += n;
      if (at < size) continue;
      unfilter(filter, row, above);
      for (let i = 0; i < NI; i++) {
        const d = (ref + ((row[2 * i] << 8) | row[2 * i + 1])) / div; // -999: not covered, -99: no echo
        if (d < -900) continue;
        sum[i >> 1] += Math.max(EMPTY_DBZ, d); count[i >> 1]++;
      }
      if (j & 1) {
        const o = (j >> 1) * W;
        for (let i = 0; i < W; i++) out[o + i] = count[i] ? 1 + Math.max(0, Math.min(254, Math.round((sum[i] / count[i] - EMPTY_DBZ) * SCALE))) : MISSING;
        sum.fill(0); count.fill(0);
      }
      j++; filter = -1; [row, above] = [above, row];
    }
  }
  if (j !== NJ) throw new Error('Mosaic file was cut short');
  return out;
}

/** Undo PNG's per-row prediction, for 2-byte pixels. */
export function unfilter(kind: number, row: Uint8Array, above: Uint8Array) {
  const n = row.length;
  if (kind === 1) for (let i = 2; i < n; i++) row[i] += row[i - 2];
  else if (kind === 2) for (let i = 0; i < n; i++) row[i] += above[i];
  else if (kind === 3) for (let i = 0; i < n; i++) row[i] += ((i > 1 ? row[i - 2] : 0) + above[i]) >> 1;
  else if (kind === 4) for (let i = 0; i < n; i++) {
    const a = i > 1 ? row[i - 2] : 0, b = above[i], c = i > 1 ? above[i - 2] : 0, p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    row[i] += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  }
}

/** Cut a box around a point, moving storms along their track from the mosaic's time to `time`. Null where nothing is covered. */
export function cropMosaic(m: Mosaic, lat: number, lon: number, time: number, motion: Motion, halfKm = 400, dx = 2, dz = 1, topKm = 19): Grid | null {
  const nx = (2 * halfKm) / dx + 1, ny = nx, nz = topKm / dz + 1, dt = (time - m.time) / 1000;
  const data = new Float32Array(nx * ny * nz).fill(EMPTY_DBZ), seen = new Float32Array(nx * ny * nz);
  const kms = HEIGHTS.map(Number), top = kms.length - 1, col = new Float32Array(kms.length);
  let covered = false;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const [la, lo] = fromLocal(lat, lon, -halfKm + i * dx - motion.east * dt, -halfKm + j * dx - motion.north * dt);
    const [x, y] = cellAt(la, lo), x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) continue;
    let low = -1;
    for (let q = 0; q <= top; q++) {
      const l = m.levels[q], c = y0 * W + x0;
      let s = 0, w = 0;
      for (let k = 0; k < 4; k++) {
        const b = l[c + (k & 1) + (k >> 1) * W], f = (k & 1 ? fx : 1 - fx) * (k >> 1 ? fy : 1 - fy);
        if (b !== MISSING) { s += f * (b - 1); w += f; }
      }
      col[q] = w > 0 ? s / w / SCALE + EMPTY_DBZ : NaN;
      if (low < 0 && w > 0) low = q;
    }
    if (low < 0) continue;
    covered = true;
    for (let k = 0; k < nz; k++) {
      const z = k * dz, c = (k * ny + j) * nx + i;
      if (z <= kms[low]) { // below what any radar saw: assume rain falls to the ground, but mark it as a guess
        data[c] = col[low]; seen[c] = 0.5 ** ((kms[low] - z) ** 2);
        continue;
      }
      let q = low;
      while (q < top && kms[q + 1] < z) q++;
      seen[c] = 1;
      if (q === top) { data[c] = EMPTY_DBZ + Math.max(0, 1 - (z - kms[top]) / 2) * (col[top] - EMPTY_DBZ); continue; }
      const f = (z - kms[q]) / (kms[q + 1] - kms[q]), b = Number.isNaN(col[q + 1]) ? EMPTY_DBZ : col[q + 1];
      data[c] = (1 - f) * (Number.isNaN(col[q]) ? EMPTY_DBZ : col[q]) + f * b;
    }
  }
  return covered ? { nx, ny, nz, x0: -halfKm, y0: -halfKm, z0: 0, dx, dz, data, seen } : null;
}
