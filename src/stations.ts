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
