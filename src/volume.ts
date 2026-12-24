import * as THREE from 'three';
import type { Grid } from './grid';
import { fromLocal, toLocal } from './geo';
import { MASK, RINGS, type Ground } from './ground';

/** The grid as byte pairs, ready for a 3D texture: (dBZ - LOW) / SPAN * 255, then how much of it the radar saw. */
export interface Packed extends Omit<Grid, 'data' | 'seen'> { data: Uint8Array<ArrayBuffer> }
/** Which way storms are going, km/s, and the moment (ms) their grid shows. */
export interface Track { east: number; north: number; time: number }
/** A grid and the point on Earth it is centred on. */
export interface Layer { lat: number; lon: number; grid: Packed; track?: Track }
/** `near` is fine detail around one spot; `far` is coarser and reaches the horizon. */
export interface Layers { near: Layer | null; far: Layer | null }
/** Height is above the ground, and the ground is above sea level; both km. */
export interface Eye { lat: number; lon: number; height: number; ground: number }

const LOW = -10, SPAN = 85, TOP = 19, REACH = 450;
/** Width of the band where near detail gives way to the far grid, km. */
const FEATHER = 10;
/** Earth's curve as seen by eye: ground drops s²/2R, with R = 7/6 of Earth's radius. */
export const CURVE = 1 / (2 * 7433);

/** Rain strength colours, blended smoothly between stops. */
const RAMP: [number, string][] = [
  [10, '#3f8fd8'], [22, '#22a6c9'], [32, '#27b45c'], [41, '#e6dc35'], [50, '#f7901e'], [58, '#e0262e'], [68, '#b727b0'],
];
export function rampCss(): string {
  const a = RAMP[0][0], b = RAMP.at(-1)![0];
  return `linear-gradient(90deg, ${RAMP.map(([d, c]) => `${c} ${((d - a) / (b - a)) * 100}%`).join(', ')})`;
}

/** Cubic B-spline smoothing in place, so that drawing needs only plain blended reads and the cells still do not show. */
function soften(d: Float32Array, nx: number, ny: number, nz: number): Float32Array {
  for (const [step, count] of [[1, nx], [nx, ny], [nx * ny, nz]]) {
    for (let start = 0; start < d.length; start++) {
      if (Math.floor(start / step) % count) { start += step * (count - 1) - 1; continue; } // only the first cell of each line
      let before = d[start], here = before;
      for (let i = 0, c = start; i < count; i++, c += step) {
        const after = i < count - 1 ? d[c + step] : here;
        d[c] = (before + 4 * here + after) / 6;
        before = here; here = after;
      }
    }
  }
  return d;
}

export function pack(g: Grid): Packed {
  const { seen, data: raw, ...box } = g, data = new Uint8Array(raw.length * 2), dbz = soften(raw, g.nx, g.ny, g.nz);
  for (let i = 0; i < dbz.length; i++) {
    data[i * 2] = Math.max(0, Math.min(255, Math.round(((dbz[i] - LOW) / SPAN) * 255)));
    data[i * 2 + 1] = Math.round(seen[i] * 255);
  }
  return { ...box, data };
}

/** Strongest rain in and right around each block of cells, so that empty air can be skipped. */
export function busyBlocks(g: Packed) {
  const across = Math.max(1, Math.round(12 / g.dx)), up = Math.max(1, Math.round(4 / g.dz));
  const nx = Math.ceil(g.nx / across), ny = Math.ceil(g.ny / across), nz = Math.ceil(g.nz / up);
  const own = new Uint8Array(nx * ny * nz), data = new Uint8Array(own.length);
  for (let k = 0; k < g.nz; k++) for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const v = g.data[((k * g.ny + j) * g.nx + i) * 2], c = (((k / up) | 0) * ny + ((j / across) | 0)) * nx + ((i / across) | 0);
    if (v > own[c]) own[c] = v;
  }
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let max = 0;
    for (let c = Math.max(0, k - 1); c <= Math.min(nz - 1, k + 1); c++) for (let b = Math.max(0, j - 1); b <= Math.min(ny - 1, j + 1); b++)
      for (let a = Math.max(0, i - 1); a <= Math.min(nx - 1, i + 1); a++) max = Math.max(max, own[(c * ny + b) * nx + a]);
    data[(k * ny + j) * nx + i] = max;
  }
  return { nx, ny, nz, across, up, data };
}

/** The eye in a layer's own flat coordinates: east, north, and which way true north points there. */
export function frame(centre: { lat: number; lon: number }, eye: { lat: number; lon: number }): [number, number, number, number] {
  const [e, n] = toLocal(centre.lat, centre.lon, eye.lat, eye.lon);
  const [e1, n1] = toLocal(centre.lat, centre.lon, ...fromLocal(eye.lat, eye.lon, 0, 1)), d = Math.hypot(e1 - e, n1 - n);
  return [e, n, (e1 - e) / d, (n1 - n) / d];
}

/** Storms keep moving between scans, but not for ever if scans stop coming. */
const DRIFT_MS = 10 * 60e3;
/** The eye in a layer's coordinates once its storms have moved along to `now`. */
export function drifted(l: Layer, eye: { lat: number; lon: number }, now: number): [number, number, number, number] {
  const f = frame(l, eye);
  if (l.track) { const s = Math.max(0, Math.min(DRIFT_MS, now - l.track.time)) / 1000; f[0] -= l.track.east * s; f[1] -= l.track.north * s; }
  return f;
}

/** Follow a line of sight (east, up, north) from the eye: where it first meets rain, and the strongest rain on it. */
export function march(layers: Layers, eye: Eye, dir: [number, number, number], min: number, now = Date.now()) {
  let first: { km: number; altKm: number; seen: number } | null = null, max = -Infinity;
  const flat = Math.hypot(dir[0], dir[2]);
  const [near, far] = [layers.near, layers.far].map((l) => l && { g: l.grid, f: drifted(l, eye, now) });
  const read = ({ g, f }: NonNullable<typeof near>, e: number, n: number, alt: number) => {
    const px = f[0] + e * f[3] + n * f[2], py = f[1] - e * f[2] + n * f[3];
    const x = (px - g.x0) / g.dx, y = (py - g.y0) / g.dx, z = (alt - g.z0) / g.dz;
    if (x < 0 || y < 0 || z < 0 || x >= g.nx - 1 || y >= g.ny - 1 || z >= g.nz - 1) return null;
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), fx = x - i, fy = y - j, fz = z - k;
    let b = 0, seen = 0;
    for (let q = 0; q < 8; q++) {
      const w = (q & 1 ? fx : 1 - fx) * (q & 2 ? fy : 1 - fy) * (q & 4 ? fz : 1 - fz);
      const c = (((k + (q >> 2)) * g.ny + j + ((q >> 1) & 1)) * g.nx + i + (q & 1)) * 2;
      b += w * g.data[c]; seen += (w * g.data[c + 1]) / 255;
    }
    const edge = Math.max(0, Math.min(1, (-g.x0 - Math.max(Math.abs(px), Math.abs(py))) / FEATHER));
    return { dbz: LOW + (b / 255) * SPAN, seen, edge: edge * edge * (3 - 2 * edge) };
  };
  for (let t = 0.25; t < REACH; t += Math.max(0.25, t * 0.005)) {
    const s = t * flat, up = eye.height + t * dir[1] + s * s * CURVE;
    if (up < 0) break;
    const alt = eye.ground + up;
    if (alt > TOP) { if (dir[1] >= 0) break; continue; }
    const a = near && read(near, t * dir[0], t * dir[2], alt), b = (a?.edge ?? 0) < 1 && far ? read(far, t * dir[0], t * dir[2], alt) : null;
    const w = a?.edge ?? 0, dbz = w * (a?.dbz ?? LOW) + (1 - w) * (b?.dbz ?? LOW);
    if (dbz < min) continue;
    first ??= { km: t, altKm: alt, seen: w * (a?.seen ?? 0) + (1 - w) * (b?.seen ?? 0) };
    max = Math.max(max, dbz);
  }
  return first && { ...first, max };
}

const vertexShader = /* glsl */ `
out vec2 ndc;
void main() { ndc = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const fragmentShader = /* glsl */ `
precision highp float;
precision highp sampler3D;
struct Box { vec3 low, cell, count, block, blocks; vec4 frame; bool on; };
uniform Box near, far;
uniform sampler3D nearRain, farRain, nearBusy, farBusy;
uniform sampler2D nearShade, farShade, ramp, nearWater, farWater;
uniform mat4 unproject;
uniform vec3 sun;
uniform vec4 lines; // the eye in the frame of the ground's grid lines
uniform vec4 land; // the eye in the frame of the map
uniform bool mapped; // the map has loaded
uniform bool real; // drawn over the camera's picture instead of our own sky and ground
uniform float height, ground, minDbz, strength, pixel, haze;
in vec2 ndc;
out vec4 outColor;

const float BEND = ${CURVE.toExponential(6)};
const vec3 HORIZON = vec3(0.56, 0.57, 0.60), ZENITH = vec3(0.23, 0.24, 0.28);

vec2 place(vec4 f, vec2 p) { return f.xy + vec2(p.x * f.w + p.y * f.z, p.y * f.w - p.x * f.z); }
vec3 toTex(Box b, vec3 p) {
  float alt = ground + height + p.y + dot(p.xz, p.xz) * BEND;
  return ((vec3(place(b.frame, vec2(p.x, -p.z)), alt) - b.low) / b.cell + 0.5) / b.count;
}
// 1 well inside the detailed grid, 0 outside it.
float detail(vec3 p) {
  if (!near.on) return 0.0;
  vec2 q = abs(place(near.frame, vec2(p.x, -p.z)));
  return smoothstep(0.0, ${FEATHER}.0, -near.low.x - max(q.x, q.y));
}
float toDbz(float v) { return v * ${SPAN}.0 + ${LOW}.0; }
// Rain strength, and how much of it the radar saw.
vec2 rainAt(vec3 p, float w) {
  vec2 a = w > 0.0 ? texture(nearRain, toTex(near, p)).rg : vec2(0.0), b = w < 1.0 && far.on ? texture(farRain, toTex(far, p)).rg : vec2(0.0);
  vec2 v = mix(b, a, w);
  return vec2(toDbz(v.x), v.y);
}
// How far a ray can safely jump because the blocks around it hold no rain; 0 if they do.
float gap(Box b, sampler3D busy, vec3 p, vec3 dir) {
  vec3 q = (toTex(b, p) * b.count - 0.5) * b.cell / b.block / b.blocks;
  if (any(lessThan(q, vec3(0.0))) || any(greaterThan(q, vec3(1.0)))) return 1e6;
  if (toDbz(texture(busy, q).r) >= minDbz) return 0.0;
  return min(0.8 * b.block.x / max(length(dir.xz), 1e-4), 0.6 * b.block.z / max(abs(dir.y), 1e-4));
}
vec3 slope(vec3 p, float w) {
  float e = mix(2.4, 0.9, w); // wider than a cell, so kinks between cells do not show
  return vec3(rainAt(p + vec3(e, 0, 0), w).x - rainAt(p - vec3(e, 0, 0), w).x,
              rainAt(p + vec3(0, e, 0), w).x - rainAt(p - vec3(0, e, 0), w).x,
              rainAt(p + vec3(0, 0, e), w).x - rainAt(p - vec3(0, 0, e), w).x);
}
vec3 colour(float dbz) { return texture(ramp, vec2((dbz - ${RAMP[0][0]}.0) / ${RAMP.at(-1)![0] - RAMP[0][0]}.0, 0.5)).rgb; }

// Both distances at which a ray reaches a height above ground, nearest first; x > y means never.
vec2 reach(vec3 dir, float level) {
  float a = dot(dir.xz, dir.xz) * BEND, c = height - level;
  if (a < 1e-9) return dir.y == 0.0 ? vec2(1.0, -1.0) : vec2(-c / dir.y);
  float d = dir.y * dir.y - 4.0 * a * c;
  if (d < 0.0) return vec2(1.0, -1.0);
  float q = -0.5 * (dir.y + (dir.y < 0.0 ? -1.0 : 1.0) * sqrt(d)), r = q / a, s = q == 0.0 ? r : c / q;
  return vec2(min(r, s), max(r, s));
}
float grid(vec2 p, float every, vec2 width) {
  vec2 d = abs(fract(p / every - 0.5) - 0.5) * every / width;
  return 1.0 - smoothstep(0.5, 1.5, min(d.x, d.y));
}
float shadow(Box b, sampler2D s, vec2 flat2) { return texture(s, ((place(b.frame, flat2) - b.low.xy) / b.cell.xy + 0.5) / b.count.xy).r; }
// 1 on water, with a crisp shore however close you are.
float wet(vec2 flat2) {
  vec2 q = place(land, flat2), a = q / ${2 * RINGS[0].reach}.0 + 0.5, b = q / ${2 * RINGS[1].reach}.0 + 0.5;
  float n = texture(nearWater, a).r, f = texture(farWater, b).r, sn = max(length(fwidth(a)) * ${MASK}.0, 0.02), sf = max(length(fwidth(b)) * ${MASK}.0, 0.02);
  n = mix(smoothstep(0.5 - sn * 0.5, 0.5 + sn * 0.5, n), n, min(sn, 1.0)); f = mix(smoothstep(0.5 - sf * 0.5, 0.5 + sf * 0.5, f), f, min(sf, 1.0));
  float d = length(q);
  return mapped ? mix(n, f, smoothstep(${RINGS[0].reach - 4}.0, ${RINGS[0].reach}.0, d)) * (1.0 - smoothstep(${RINGS[1].reach - 40}.0, ${RINGS[1].reach}.0, d)) : 0.0;
}
vec3 floorColour(vec3 dir, float t) {
  vec2 flat2 = vec2(dir.x, -dir.z) * t, p = place(lines, flat2);
  // Ground covered by one pixel: stretched along the line of sight, narrow across it.
  vec2 along = abs(normalize(p - lines.xy + 1e-6));
  vec2 width = t * pixel * (along / max(-dir.y, 0.02) + along.yx);
  float w = detail(vec3(flat2.x, 0.0, -flat2.y));
  float dark = mix(far.on ? shadow(far, farShade, flat2) : 0.0, w > 0.0 ? shadow(near, nearShade, flat2) : 0.0, w);
  vec3 c = mix(vec3(0.235, 0.275, 0.25), vec3(0.15, 0.23, 0.32), wet(flat2)) * (1.0 - 0.5 * dark); // rain darkens the ground below it
  c = mix(c, vec3(0.75, 0.82, 0.8), (mapped ? 0.0 : 0.13) * grid(p, 1.609344, width) * exp(-t / 14.0) + (mapped ? 0.12 : 0.3) * grid(p, 16.09344, width) * exp(-t / 90.0));
  float pin = length(p) / max(0.12, 5.0 * t * pixel);
  c = mix(c, vec3(1.0), (1.0 - smoothstep(0.8, 1.0, pin)) * smoothstep(0.1, 0.4, height)); // gone once you stand on it
  return mix(HORIZON, c, exp(-t / haze));
}

void main() {
  vec4 h = unproject * vec4(ndc, 0.5, 1.0);
  vec3 dir = normalize(h.xyz / h.w);
  vec2 under = reach(dir, 0.0); // the ground
  float hit = under.x <= under.y && under.x > 0.0 ? under.x : 1e6;
#ifdef BACKDROP
  vec3 below = floorColour(dir, min(hit, 1e4)); // worked out for sky too, so that shores next to it stay smooth
  outColor = vec4(hit < 1e5 ? below : mix(HORIZON, ZENITH, 1.0 - exp(-max(dir.y + 2.0 * sqrt(height * BEND), 0.0) * 4.0)), 1.0);
#else
  float lid = ${TOP}.0 - ground;
  vec2 top = reach(dir, lid);
  vec2 span = height < lid ? vec2(0.0, top.y) : (top.x <= top.y && top.x > 0.0 ? top : vec2(1.0, 0.0));
  span.y = min(min(span.y, hit), min(${REACH}.0, 3.5 * haze)); // beyond that, haze hides all but 3%
  // A different start for each pixel turns step banding into fine grain.
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float t = span.x + max(0.4, span.x * 0.014) * jitter, stride = 0.4;
  vec3 sum = vec3(0.0), edge = vec3(0.0); // the rain itself, and its outline
  float clear = 1.0, open = 1.0, before = -10.0;
  for (int i = 0; i < 420 && t < span.y && clear > 0.02; i++, t += stride) {
    stride = max(0.4, t * 0.014); // distant storms need less detail
    vec3 p = dir * t;
    float leap = min(far.on ? gap(far, farBusy, p, dir) : 1e6, near.on ? gap(near, nearBusy, p, dir) : 1e6);
    if (leap > stride) { stride = min(leap, 16.0); before = -10.0; continue; }
    float w = detail(p);
    vec2 rain = rainAt(p, w);
    float dbz = rain.x;
    if (dbz >= minDbz) {
      float seen = rain.y; // fades out where the beam passed overhead
      float crisp = exp(-t / haze); // air between you and the storm pales it
      float tint = real ? 1.0 : crisp; // the real sky has its own haze, so there the storm thins out instead
      if (before < minDbz && clear > 0.2) { // past that, rain in front hides it; entering the storm: a lit skin gives it one clear outline
        float back = stride * clamp((dbz - minDbz) / max(dbz - before, 0.01), 0.0, 1.0);
        vec3 n = -normalize(slope(p - dir * back, w) + 1e-5);
        float light = 0.78 + 0.35 * max(dot(n, sun), 0.0) + 0.08 * n.y;
        float skin = mix(0.1, 0.55, pow(1.0 - abs(dot(n, dir)), 2.0)) * seen * crisp; // distant outlines would pile up into a line along the horizon
        skin *= clear;
        edge += open * skin * mix(HORIZON, light * colour(minDbz), tint); open *= 1.0 - skin;
      }
      // Stronger rain is denser, so cores glow through the lighter rain around them.
      float dense = 0.035 + 0.5 * pow(clamp((dbz - 18.0) / 42.0, 0.0, 1.3), 2.5);
      dense *= smoothstep(0.0, 6.0, dbz - minDbz) * 0.85 + 0.15; // thins out toward the edge
      float a = (1.0 - exp(-dense * seen * stride)) * (real ? crisp : 1.0);
      sum += clear * a * mix(HORIZON, colour(dbz), tint); clear *= 1.0 - a;
    }
    before = dbz;
  }
  // Outlines belong against the sky. Inside or in front of heavier rain they only clutter it.
  float bare = clear * clear;
  outColor = vec4(sum + edge * bare, 1.0 - clear * (1.0 - (1.0 - open) * bare)) * strength;
#endif
}`;

// Roads and borders: strips of constant width on screen that lie on the curved ground.
const lineVertex = /* glsl */ `
in vec4 ends;
in float kind;
uniform vec4 land;
uniform vec2 size;
uniform float height, scale;
out float away, side, half_;
flat out vec4 tint;
vec3 seat(vec2 q) {
  q -= land.xy;
  vec2 p = vec2(q.x * land.w - q.y * land.z, q.y * land.w + q.x * land.z);
  return (viewMatrix * vec4(p.x, -height - dot(p, p) * ${CURVE.toExponential(6)}, -p.y, 1.0)).xyz;
}
void main() {
  const float NEAREST = 0.001;
  vec3 a = seat(ends.xy), b = seat(ends.zw);
  if (a.z > -NEAREST && b.z > -NEAREST) { gl_Position = vec4(2.0, 2.0, 0.0, 1.0); return; }
  if (a.z > -NEAREST) a = mix(b, a, (-NEAREST - b.z) / (a.z - b.z));
  if (b.z > -NEAREST) b = mix(a, b, (-NEAREST - a.z) / (b.z - a.z));
  vec4 ca = projectionMatrix * vec4(a, 1.0), cb = projectionMatrix * vec4(b, 1.0), c = position.x < 0.5 ? ca : cb;
  vec2 along = (cb.xy / cb.w - ca.xy / ca.w) * size;
  along = length(along) > 1e-4 ? normalize(along) : vec2(1.0, 0.0);
  tint = kind < 0.5 ? vec4(0.93, 0.95, 0.97, 0.6) : kind < 1.5 ? vec4(0.90, 0.80, 0.58, 0.5) : vec4(0.80, 0.80, 0.74, 0.24);
  half_ = scale * (kind < 1.5 ? 0.7 : 0.5);
  side = position.y * (half_ + 1.0);
  away = length(position.x < 0.5 ? a : b);
  gl_Position = vec4(c.xy + vec2(-along.y, along.x) * side * 2.0 / size * c.w, 0.0, c.w);
}`;
const lineFragment = /* glsl */ `
precision highp float;
uniform float height, haze;
in float away, side, half_;
flat in vec4 tint;
out vec4 outColor;
void main() {
  if (away * away * ${CURVE.toExponential(6)} > height) discard; // past the horizon
  // Seen edge-on, lines would pile up along the horizon.
  float a = tint.a * exp(-away / haze) * min(1.0, 25.0 * height / away) * clamp(half_ + 0.5 - abs(side), 0.0, 1.0);
  outColor = vec4(tint.rgb * a, a);
}`;
const OVER = { depthTest: false, depthWrite: false, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor } as const;

/** `size` is the picture's, in pixels, and `scale` how many of them make one of the page's. */
export interface View { strength: number; minDbz: number; pixel: number; size: [number, number]; scale: number; real: boolean; origin: { lat: number; lon: number } }

/** Draws the storms, ground and sky over the whole screen. */
export class StormView {
  readonly group = new THREE.Group();
  private backdrop: THREE.Mesh;
  private lines: THREE.Mesh<THREE.InstancedBufferGeometry>;
  private map: Ground | null = null;
  readonly layers: Layers = { near: null, far: null };
  private box = () => ({ low: new THREE.Vector3(), cell: new THREE.Vector3(1, 1, 1), count: new THREE.Vector3(1, 1, 1), block: new THREE.Vector3(1, 1, 1), blocks: new THREE.Vector3(1, 1, 1), frame: new THREE.Vector4(), on: false });
  private uniforms = {
    near: { value: this.box() }, far: { value: this.box() },
    nearRain: { value: new THREE.Data3DTexture(new Uint8Array(2), 1, 1, 1) }, farRain: { value: new THREE.Data3DTexture(new Uint8Array(2), 1, 1, 1) },
    nearBusy: { value: new THREE.Data3DTexture(new Uint8Array(1), 1, 1, 1) }, farBusy: { value: new THREE.Data3DTexture(new Uint8Array(1), 1, 1, 1) },
    nearShade: { value: new THREE.DataTexture(new Uint8Array(4), 1, 1) }, farShade: { value: new THREE.DataTexture(new Uint8Array(4), 1, 1) },
    ramp: { value: rampTexture() }, unproject: { value: new THREE.Matrix4() }, sun: { value: new THREE.Vector3(-0.75, 0.6, 0.1).normalize() },
    lines: { value: new THREE.Vector4() }, height: { value: 0 }, ground: { value: 0 }, minDbz: { value: 20 }, strength: { value: 1 },
    pixel: { value: 0.001 }, haze: { value: 85 }, real: { value: false },
    land: { value: new THREE.Vector4() }, mapped: { value: false }, size: { value: new THREE.Vector2(1, 1) }, scale: { value: 1 },
    nearWater: { value: new THREE.DataTexture(new Uint8Array(4), 1, 1) }, farWater: { value: new THREE.DataTexture(new Uint8Array(4), 1, 1) },
  };

  constructor() {
    for (const t of [this.uniforms.nearRain.value, this.uniforms.farRain.value]) setUp(t);
    const full = new THREE.BufferGeometry();
    full.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const shared = { glslVersion: THREE.GLSL3, uniforms: this.uniforms } as const;
    this.backdrop = new THREE.Mesh(full, new THREE.ShaderMaterial({
      ...shared, vertexShader, fragmentShader, defines: { BACKDROP: 1 }, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    }));
    this.lines = new THREE.Mesh(strips(new Float32Array(0)), new THREE.ShaderMaterial({ ...shared, ...OVER, vertexShader: lineVertex, fragmentShader: lineFragment, side: THREE.DoubleSide }));
    const rain = new THREE.Mesh(full, new THREE.ShaderMaterial({ ...shared, ...OVER, vertexShader, fragmentShader }));
    for (const [i, m] of [this.backdrop, this.lines, rain].entries()) { m.frustumCulled = false; m.renderOrder = i; this.group.add(m); }
  }

  /** The map on the ground, or none. */
  setMap(map: Ground | null) {
    this.map = map;
    this.uniforms.mapped.value = !!map;
    if (!map) return;
    this.lines.geometry.dispose();
    this.lines.geometry = strips(map.lines);
    for (const [i, name] of (['nearWater', 'farWater'] as const).entries()) {
      const t = new THREE.DataTexture(map.water[i], MASK, MASK, THREE.RedFormat);
      t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
      this.uniforms[name].value.dispose(); this.uniforms[name].value = t;
    }
  }

  set(which: 'near' | 'far', layer: Layer | null) {
    this.layers[which] = layer;
    const box = this.uniforms[which].value, rain = this.uniforms[`${which}Rain`], shade = this.uniforms[`${which}Shade`];
    box.on = !!layer;
    if (!layer) return;
    const g = layer.grid;
    box.low.set(g.x0, g.y0, g.z0); box.cell.set(g.dx, g.dx, g.dz); box.count.set(g.nx, g.ny, g.nz);
    rain.value.dispose(); shade.value.dispose();
    rain.value = setUp(new THREE.Data3DTexture(g.data, g.nx, g.ny, g.nz));
    const b = busyBlocks(g), busy = this.uniforms[`${which}Busy`];
    box.block.set(b.across * g.dx, b.across * g.dx, b.up * g.dz); box.blocks.set(b.nx, b.ny, b.nz);
    busy.value.dispose();
    busy.value = new THREE.Data3DTexture(b.data, b.nx, b.ny, b.nz);
    busy.value.format = THREE.RedFormat; busy.value.unpackAlignment = 1; busy.value.needsUpdate = true;
    // Strongest rain above each point, to shade the ground.
    const dark = new Uint8Array(g.nx * g.ny * 4), size = g.nx * g.ny;
    for (let c = 0; c < size; c++) {
      let max = 0;
      for (let k = 0; k < g.nz; k++) max = Math.max(max, g.data[(k * size + c) * 2]);
      dark[c * 4] = 255 * Math.max(0, Math.min(1, (LOW + (max / 255) * SPAN - 15) / 40));
    }
    shade.value = new THREE.DataTexture(dark, g.nx, g.ny);
    shade.value.minFilter = shade.value.magFilter = THREE.LinearFilter; shade.value.needsUpdate = true;
  }

  update(camera: THREE.PerspectiveCamera, eye: Eye, view: View) {
    const u = this.uniforms;
    u.unproject.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
    for (const which of ['near', 'far'] as const) { const l = this.layers[which]; if (l) u[which].value.frame.set(...drifted(l, eye, Date.now())); }
    u.lines.value.set(...frame(view.origin, eye));
    u.height.value = eye.height; u.ground.value = eye.ground; u.minDbz.value = view.minDbz; u.strength.value = view.strength;
    u.pixel.value = view.pixel; u.size.value.set(...view.size); u.scale.value = view.scale;
    if (this.map) u.land.value.set(...frame(this.map, eye));
    this.backdrop.visible = !view.real; this.lines.visible = !view.real && !!this.map;
    u.real.value = view.real;
    u.haze.value = view.real ? 170 : 85 + 4.5 * eye.height; // the air is thinner up high; a real storm needs to show from afar
  }
}

/** One four-cornered strip for each piece of line. */
function strips(lines: Float32Array<ArrayBuffer>) {
  const g = new THREE.InstancedBufferGeometry(), all = new THREE.InstancedInterleavedBuffer(lines, 5);
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 0, 1, 0, 1, 1, 0]), 3));
  g.setIndex([0, 1, 2, 2, 1, 3]);
  g.setAttribute('ends', new THREE.InterleavedBufferAttribute(all, 4, 0)); g.setAttribute('kind', new THREE.InterleavedBufferAttribute(all, 1, 4));
  g.instanceCount = lines.length / 5;
  return g;
}
function setUp(t: THREE.Data3DTexture) {
  t.format = THREE.RGFormat; t.minFilter = t.magFilter = THREE.LinearFilter; t.unpackAlignment = 1; t.needsUpdate = true;
  return t;
}
/** The colours as a 256-pixel strip, and one at a time. */
export function rampStrip() {
  const strip = document.createElement('canvas'); strip.width = 256; strip.height = 1;
  const g = strip.getContext('2d')!, fill = g.createLinearGradient(0, 0, 256, 0), a = RAMP[0][0], b = RAMP.at(-1)![0];
  for (const [d, c] of RAMP) fill.addColorStop((d - a) / (b - a), c);
  g.fillStyle = fill; g.fillRect(0, 0, 256, 1);
  const px = g.getImageData(0, 0, 256, 1).data;
  return { strip, colour: (dbz: number) => { const i = Math.round(Math.max(0, Math.min(1, (dbz - a) / (b - a))) * 255) * 4; return [px[i], px[i + 1], px[i + 2]]; } };
}
function rampTexture() {
  const t = new THREE.CanvasTexture(rampStrip().strip);
  t.minFilter = THREE.LinearFilter; t.generateMipmaps = false; // blurred copies would tint pixels whose neighbours stop elsewhere along the ray
  return t;
}
