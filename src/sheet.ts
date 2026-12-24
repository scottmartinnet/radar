import { cutToTile, evenOut, joinedUp, readTile, townOf } from './ground';
import { projection } from './nation';

/** Where a town is on the national map. */
export interface Town { name: string; rank: number; x: number; y: number }
/** One tile of the national map in its own flat coordinates: x, y pairs, with NaN pairs between lines. */
export interface Sheet { towns: Town[]; water: Float32Array<ArrayBuffer>; borders: Float32Array<ArrayBuffer>; roads: Float32Array<ArrayBuffer> }

/** Finest zoom worth loading: beyond it tiles hold streets we do not draw. */
export const FINEST = 8;

/** Tile zoom that suits a map scale (screen pixels per map pixel, 2 km each). */
export const zoomFor = (k: number) => Math.max(2, Math.min(FINEST, Math.floor(Math.log2((40075 * 0.78 * k) / (256 * 2)))));

export async function loadSheet(z: number, x: number, y: number): Promise<Sheet> {
  const { layers, place } = await readTile(z, x, y), out = { water: [] as number[], borders: [] as number[], roads: [] as number[] };
  const trace = (name: string, to: number[], area: boolean, want: (p: Record<string, unknown>) => boolean) => {
    const l = layers[name], e = l?.extent ?? 1;
    let parts: [number, number][][] = [];
    for (let i = 0; i < (l?.length ?? 0); i++) {
      const f = l.feature(i);
      if (!want(f.properties)) continue;
      for (const r of f.loadGeometry()) if (area) parts.push(r.map((q) => [q.x, q.y])); else parts.push(...cutToTile(r, e));
    }
    if (to === out.roads) parts = joinedUp(parts, e);
    for (const part of parts) {
      const across = (k: 0 | 1) => { let a = Infinity, b = -Infinity; for (const p of part) { a = Math.min(a, p[k]); b = Math.max(b, p[k]); } return b - a; };
      if (area && Math.max(across(0), across(1)) < e / 170) continue; // a pond under 2-3 pixels
      to.push(NaN, NaN);
      for (const p of evenOut(part, e / 512, e / 16)) { // under a pixel apart is wasted; and straight on a tile is a curve on our map
        const [lat, lon] = place(p[0] / e, p[1] / e);
        to.push(...projection([lon, lat])!);
      }
    }
  };
  trace('water', out.water, true, () => true);
  trace('boundary', out.borders, false, (p) => (p.admin_level === 2 || p.admin_level === 4) && !p.maritime);
  trace('transportation', out.roads, false, (p) => p.class === 'motorway' || (z >= 6 && p.class === 'trunk'));
  const towns: Town[] = [], l = layers.place;
  for (let i = 0; i < (l?.length ?? 0); i++) {
    const f = l.feature(i), town = townOf(f.properties), p = f.loadGeometry()[0][0];
    if (!town || p.x < 0 || p.y < 0 || p.x >= l.extent || p.y >= l.extent) continue;
    const [lat, lon] = place(p.x / l.extent, p.y / l.extent), [x, y] = projection([lon, lat])!;
    towns.push({ ...town, x, y });
  }
  return { towns, water: new Float32Array(out.water), borders: new Float32Array(out.borders), roads: new Float32Array(out.roads) };
}
