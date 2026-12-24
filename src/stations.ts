import list from './stations.json';
import { toLocal } from './geo';

export interface Station { id: string; name: string; lat: number; lon: number; elevM: number }
export const STATIONS: Station[] = (list as [string, string, number, number, number][])
  .map(([id, name, lat, lon, elevM]) => ({ id, name, lat, lon, elevM }));

/** Stations that can see storms around a point, nearest first. */
export function near(lat: number, lon: number, maxKm = 230): Station[] {
  return STATIONS.map((s) => ({ s, km: Math.hypot(...toLocal(lat, lon, s.lat, s.lon)) }))
    .filter((x) => x.km < maxKm).sort((a, b) => a.km - b.km).map((x) => x.s);
}

/** Rough ground height above sea level, km: nearby stations' heights, the closest counting most. */
export function groundAt(lat: number, lon: number): number {
  let sum = 0, weight = 0;
  for (const s of STATIONS) {
    const d = (s.lat - lat) ** 2 + ((s.lon - lon) * 0.78) ** 2, w = 1 / (d * d + 1e-4);
    sum += w * s.elevM; weight += w;
  }
  return sum / weight / 1000;
}

const BUCKET = 'https://unidata-nexrad-level2.s3.amazonaws.com/';
const digits = (t: number) => new Date(t).toISOString().replace(/\D/g, '');

/** Address of a scan from its file name, such as KILN20240817_214815_V06. */
export function scanUrl(name: string): string {
  return `${BUCKET}${name.slice(4, 8)}/${name.slice(8, 10)}/${name.slice(10, 12)}/${name.slice(0, 4)}/${name}`;
}

/** File name of a station's newest finished scan in the last 40 minutes, or null if it has gone quiet. */
export async function latestScan(id: string, now = Date.now()): Promise<string | null> {
  const from = now - 40 * 60e3, days = [...new Set([now, from].map((t) => digits(t).slice(0, 8)))];
  for (const d of days) {
    const folder = `${d.slice(0, 4)}/${d.slice(4, 6)}/${d.slice(6, 8)}/${id}/`, f = digits(from);
    const query = new URLSearchParams({ 'list-type': '2', prefix: folder, 'start-after': `${folder}${id}${f.slice(0, 8)}_${f.slice(8, 14)}` });
    const r = await fetch(`${BUCKET}?${query}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`Radar archive: HTTP ${r.status}`);
    const names = [...(await r.text()).matchAll(/<Key>[^<]*\/([^/<]+_V0\d)<\/Key>/g)].map((m) => m[1]).sort();
    if (names.length) return names.at(-1)!;
  }
  return null;
}
