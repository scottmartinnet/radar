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

const tileX = (lon: number, z: number) => ((lon + 180) / 360) * 2 ** z;
const tileY = (lat: number, z: number) => ((1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2) * 2 ** z;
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

let source: Promise<string> | null = null;
const tileUrl = () => (source ??= get('https://tiles.openfreemap.org/planet').then((r) => r.json()).then((j) => j.tiles[0] as string).catch((e) => { source = null; throw e; }));
async function get(url: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Map: HTTP ${r.status}`);
  return r;
}

const IMPORTANCE: Record<string, number> = { city: 0, town: 20, village: 40 };

export async function loadGround(lat: number, lon: number): Promise<Ground> {
  const url = await tileUrl(), lines: number[] = [], water: Uint8Array<ArrayBuffer>[] = [], places = new Map<string, Place>();
  for (const [i, { zoom, reach }] of RINGS.entries()) {
    const inner = i ? RINGS[i - 1].reach : 0, canvas = new OffscreenCanvas(MASK, MASK), g = canvas.getContext('2d', { willReadFrequently: true })!;
    const tiles = await Promise.all(tilesAround(lat, lon, reach, zoom).map(async ([x, y]) => {
      const n = 2 ** zoom, r = await get(url.replace('{z}', `${zoom}`).replace('{x}', `${((x % n) + n) % n}`).replace('{y}', `${y}`));
      return { x, y, layers: new VectorTile(new PbfReader(new Uint8Array(await r.arrayBuffer()))).layers };
    }));
    for (const { x, y, layers } of tiles) {
      const local = (p: { x: number; y: number }, l: VectorTileLayer) => toLocal(lat, lon, latOf(y + p.y / l.extent, zoom), lonOf(x + p.x / l.extent, zoom));
      const each = (name: string, see: (f: ReturnType<VectorTileLayer['feature']>, l: VectorTileLayer) => void) => {
        const l = layers[name];
        for (let k = 0; k < (l?.length ?? 0); k++) see(l.feature(k), l);
      };
      const draw = (f: ReturnType<VectorTileLayer['feature']>, l: VectorTileLayer, kind: number) => {
        for (const part of f.loadGeometry()) {
          const run = evenOut(part.map((p) => local(p, l)), reach / 1500, 6);
          for (let k = 1; k < run.length; k++) {
            const [a, b] = [run[k - 1], run[k]], e = (a[0] + b[0]) / 2, n = (a[1] + b[1]) / 2, far = Math.hypot(e, n);
            if (far < inner || far > reach) continue;
            const [la, lo] = fromLocal(lat, lon, e, n), tx = tileX(lo, zoom), dx = tx - x - Math.round((tx - x - 0.5) / 2 ** zoom) * 2 ** zoom, dy = tileY(la, zoom) - y;
            if (dx >= 0 && dx < 1 && dy >= 0 && dy < 1) lines.push(...a, ...b, kind); // tiles overlap a little, which would draw it twice
          }
        }
      };
      each('boundary', (f, l) => { const p = f.properties; if ((p.admin_level === 2 || p.admin_level === 4) && !p.maritime) draw(f, l, BORDER); });
      each('transportation', (f, l) => {
        const c = f.properties.class;
        if (c === 'motorway') draw(f, l, HIGHWAY);
        else if (!i && (c === 'trunk' || c === 'primary')) draw(f, l, ROAD);
      });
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
        const p = f.properties, name = String(p['name:en'] ?? p.name ?? ''), base = IMPORTANCE[String(p.class)];
        if (!name || base === undefined) return;
        const [east, north] = local(f.loadGeometry()[0][0], l), far = Math.hypot(east, north);
        if (far >= inner && far < reach) places.set(`${name} ${Math.round(east / 5)} ${Math.round(north / 5)}`, { name, east, north, rank: base + Number(p.rank ?? 19) });
      });
    }
    const px = g.getImageData(0, 0, MASK, MASK).data, mask = new Uint8Array(MASK * MASK);
    for (let k = 0; k < mask.length; k++) mask[k] = px[k * 4 + 3];
    water.push(mask);
  }
  return { lat, lon, lines: new Float32Array(lines), water, places: [...places.values()].sort((a, b) => a.rank - b.rank) };
}
