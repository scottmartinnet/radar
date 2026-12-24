export const RAD = Math.PI / 180;
export const EARTH_KM = 6371;
/** Radar beams bend with the air; 4/3 Earth radius is the standard correction. */
const BEAM_KM = (EARTH_KM * 4) / 3;
/** Light bends less than radar; 7/6 is the usual surveying figure. */
const SIGHT_KM = (EARTH_KM * 7) / 6;

/** East and north distance (km) of a point from an origin, along the ground. */
export function toLocal(lat0: number, lon0: number, lat: number, lon: number): [number, number] {
  const a = lat0 * RAD, b = lat * RAD, d = (lon - lon0) * RAD;
  const y = Math.sin(d) * Math.cos(b);
  const x = Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(d);
  const c = Math.atan2(Math.hypot(x, y), Math.sin(a) * Math.sin(b) + Math.cos(a) * Math.cos(b) * Math.cos(d));
  const az = Math.atan2(y, x);
  return [EARTH_KM * c * Math.sin(az), EARTH_KM * c * Math.cos(az)];
}

export function fromLocal(lat0: number, lon0: number, east: number, north: number): [number, number] {
  const c = Math.hypot(east, north) / EARTH_KM, az = Math.atan2(east, north), a = lat0 * RAD;
  const b = Math.asin(Math.sin(a) * Math.cos(c) + Math.cos(a) * Math.sin(c) * Math.cos(az));
  const d = Math.atan2(Math.sin(az) * Math.sin(c) * Math.cos(a), Math.cos(c) - Math.sin(a) * Math.sin(b));
  return [b / RAD, lon0 + d / RAD];
}

/** Beam elevation (deg) and slant range (km) that reach a height above the radar at a ground distance. */
export function beamTo(groundKm: number, heightKm: number): { el: number; range: number } {
  const g = groundKm / BEAM_KM, r = BEAM_KM + heightKm;
  const up = r * Math.cos(g) - BEAM_KM, out = r * Math.sin(g);
  return { el: Math.atan2(up, out) / RAD, range: Math.hypot(up, out) };
}

/** Where a point appears from the camera: ground distance + altitude to straight-line east, up, north (km). */
export function toView(east: number, north: number, altKm: number, camAltKm: number): [number, number, number] {
  const s = Math.hypot(east, north), g = s / SIGHT_KM, r = SIGHT_KM + altKm;
  const out = s > 0 ? (r * Math.sin(g)) / s : 1;
  return [east * out, r * Math.cos(g) - SIGHT_KM - camAltKm, north * out];
}
