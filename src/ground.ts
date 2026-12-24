import { VectorTile, type VectorTileLayer } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { RAD, fromLocal, toLocal } from './geo';

/** Close to the centre the map is detailed; from there to `reach` only big things show. Radii in km. */
export const RINGS = [{ zoom: 9, reach: 60 }, { zoom: 6, reach: 300 }] as const;
/** Water masks are this many pixels across. */
export const MASK = 2048;
export const BORDER = 0, HIGHWAY = 1, ROAD = 2;

export interface Place { name: string; east: number; north: number; rank: number }
/** The map around a point, in km east and north of it. */
export interface Ground {
  lat: number; lon: number;
  /** Five numbers for each piece of line: both ends, then what it is. */
  lines: Float32Array<ArrayBuffer>;
  /** One mask per ring, south row first. */
  water: Uint8Array<ArrayBuffer>[];
  /** Most important first. */
  places: Place[];
}

export const tileX = (lon: number, z: number) => ((lon + 180) / 360) * 2 ** z;
export const tileY = (lat: number, z: number) => ((1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2) * 2 ** z;
const lonOf = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const latOf = (y: number, z: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) / RAD;

/** Map tiles that cover a square around a point. */
export function tilesAround(lat: number, lon: number, km: number, z: number): [number, number][] {
  const edge = [-1, 0, 1].flatMap((e) => [-1, 0, 1].map((n) => fromLocal(lat, lon, e * km, n * km)));
  const xs = edge.map(([, o]) => Math.floor(tileX(o, z))), ys = edge.map(([a]) => Math.floor(tileY(a, z))), out: [number, number][] = [];
  for (let y = Math.max(0, Math.min(...ys)); y <= Math.min(2 ** z - 1, Math.max(...ys)); y++)
    for (let x = Math.min(...xs); x <= Math.max(...xs); x++) out.push([x, y]);
  return out;
}

/** Drop points closer together than `least`, and add some so that no gap is over `most`: lines have to follow Earth's curve. */
export function evenOut(line: [number, number][], least: number, most: number): [number, number][] {
  const out = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const a = out.at(-1)!, b = line[i], d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d < least && i < line.length - 1) continue;
    const n = Math.max(1, Math.ceil(d / most));
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

/** The parts of a line inside its own tile. Tiles overlap a little, and without this lines there would be drawn twice. */
export function cutToTile(line: { x: number; y: number }[], size: number): [number, number][][] {
  const out: [number, number][][] = [];
  let run: [number, number][] | null = null;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], dx = b.x - a.x, dy = b.y - a.y;
    let from = 0, to = 1;
    for (const [d, room] of [[-dx, a.x], [dx, size - a.x], [-dy, a.y], [dy, size - a.y]]) {
      if (d === 0) { if (room < 0) to = -1; } else if (d < 0) from = Math.max(from, room / d); else to = Math.min(to, room / d);
    }
    if (from >= to) { run = null; continue; }
    if (!run || from > 0) out.push(run = [[a.x + from * dx, a.y + from * dy]]);
    run.push([a.x + to * dx, a.y + to * dy]);
    if (to < 1) run = null;
  }
  return out;
}

/**
 * Drop short stretches of road that connect to nothing: bits of freeway along a lesser road, which would look like a dotted line.
 * What reaches the tile's edge stays, since it may go on.
 */
export function joinedUp(lines: [number, number][][], size: number): [number, number][][] {
  const cell = size / 256, group = lines.map((_, i) => i), seen = new Map<number, number>();
  const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i])));
  for (const [i, line] of lines.entries()) for (const [x, y] of line) {
    const a = Math.round(x / cell), b = Math.round(y / cell);
    for (let u = a - 1; u <= a + 1; u++) for (let v = b - 1; v <= b + 1; v++) { const other = seen.get(u * 4096 + v); if (other !== undefined) group[root(other)] = root(i); }
    seen.set(a * 4096 + b, i);
  }
  const box = new Map<number, [number, number, number, number]>();
  for (const [i, line] of lines.entries()) {
    const r = root(i), b = box.get(r) ?? [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of line) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); }
    box.set(r, b);
  }
  return lines.filter((_, i) => { const [l, t, r, b] = box.get(root(i))!; return l <= 0 || t <= 0 || r >= size || b >= size || Math.hypot(r - l, b - t) > 0.2 * size; });
}

let source: Promise<string> | null = null;
const tileUrl = () => (source ??= get('https://tiles.openfreemap.org/planet').then((r) => r.json()).then((j) => j.tiles[0] as string).catch((e) => { source = null; throw e; }));
async function get(url: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Map: HTTP ${r.status}`);
  return r;
}

/** One map tile, and where a point of it (0-1 across and down) is on Earth. */
export async function readTile(z: number, x: number, y: number) {
  const n = 2 ** z, url = (await tileUrl()).replace('{z}', `${z}`).replace('{x}', `${((x % n) + n) % n}`).replace('{y}', `${y}`);
  const { layers } = new VectorTile(new PbfReader(new Uint8Array(await (await get(url)).arrayBuffer())));
  return { layers, place: (across: number, down: number): [number, number] => [latOf(y + down, z), lonOf(x + across, z)] };
}

const IMPORTANCE: Record<string, number> = { city: 0, town: 20, village: 40 };
/** A town's name and how much it matters, lowest first; null for anything else. */
export function townOf(p: Record<string, unknown>): { name: string; rank: number } | null {
  const name = String(p['name:en'] ?? p.name ?? ''), base = IMPORTANCE[String(p.class)];
  return name && base !== undefined ? { name, rank: base + Number(p.rank ?? 19) } : null;
}

export async function loadGround(lat: number, lon: number): Promise<Ground> {
  const lines: number[] = [], water: Uint8Array<ArrayBuffer>[] = [], places = new Map<string, Place>();
  for (const [i, { zoom, reach }] of RINGS.entries()) {
    const inner = i ? RINGS[i - 1].reach : 0, canvas = new OffscreenCanvas(MASK, MASK), g = canvas.getContext('2d', { willReadFrequently: true })!;
    const tiles = await Promise.all(tilesAround(lat, lon, reach, zoom).map(([x, y]) => readTile(zoom, x, y)));
    for (const { layers, place } of tiles) {
      const local = (p: { x: number; y: number }, l: VectorTileLayer) => toLocal(lat, lon, ...place(p.x / l.extent, p.y / l.extent));
      const each = (name: string, see: (f: ReturnType<VectorTileLayer['feature']>, l: VectorTileLayer) => void) => {
        const l = layers[name];
        for (let k = 0; k < (l?.length ?? 0); k++) see(l.feature(k), l);
      };
      const cut = (f: ReturnType<VectorTileLayer['feature']>, l: VectorTileLayer) => f.loadGeometry().flatMap((p) => cutToTile(p, l.extent));
      const draw = (parts: [number, number][][], l: VectorTileLayer, kind: number) => {
        for (const part of parts) {
          const run = evenOut(part.map(([px, py]) => local({ x: px, y: py }, l)), reach / 1500, 6);
          for (let k = 1; k < run.length; k++) {
            const [a, b] = [run[k - 1], run[k]], e = (a[0] + b[0]) / 2, n = (a[1] + b[1]) / 2, far = Math.hypot(e, n);
            if (far < inner || far > reach) continue;
            lines.push(...a, ...b, kind);
          }
        }
      };
      each('boundary', (f, l) => { const p = f.properties; if ((p.admin_level === 2 || p.admin_level === 4) && !p.maritime) draw(cut(f, l), l, BORDER); });
      const highways: [number, number][][] = [];
      each('transportation', (f, l) => {
        const c = f.properties.class;
        if (c === 'motorway') highways.push(...cut(f, l));
        else if (!i && (c === 'trunk' || c === 'primary')) draw(cut(f, l), l, ROAD);
      });
      if (highways.length) draw(i ? joinedUp(highways, layers.transportation.extent) : highways, layers.transportation, HIGHWAY); // close by, lesser roads fill the gaps
      g.fillStyle = '#fff';
      each('water', (f, l) => {
        g.beginPath();
        for (const ring of f.loadGeometry()) {
          ring.forEach((p, k) => {
            const [e, n] = local(p, l), at = [((e + reach) / (2 * reach)) * MASK, ((n + reach) / (2 * reach)) * MASK] as const;
            if (k) g.lineTo(...at); else g.moveTo(...at);
          });
          g.closePath();
        }
        g.fill('evenodd');
      });
      each('place', (f, l) => {
        const town = townOf(f.properties);
        if (!town) return;
        const [east, north] = local(f.loadGeometry()[0][0], l), far = Math.hypot(east, north);
        if (far >= inner && far < reach) places.set(`${town.name} ${Math.round(east / 5)} ${Math.round(north / 5)}`, { ...town, east, north });
      });
    }
    const px = g.getImageData(0, 0, MASK, MASK).data, mask = new Uint8Array(MASK * MASK);
    for (let k = 0; k < mask.length; k++) mask[k] = px[k * 4 + 3];
    water.push(mask);
  }
  return { lat, lon, lines: new Float32Array(lines), water, places: [...places.values()].sort((a, b) => a.rank - b.rank) };
}
