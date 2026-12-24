import * as THREE from 'three';
import type { Grid } from './grid';
import { fromLocal, toLocal } from './geo';

/** The grid as byte pairs, ready for a 3D texture: (dBZ - LOW) / SPAN * 255, then how much of it the radar saw. */
export interface Packed extends Omit<Grid, 'data' | 'seen'> { data: Uint8Array<ArrayBuffer> }
/** A grid and the point on Earth it is centred on. */
export interface Layer { lat: number; lon: number; grid: Packed }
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

export function pack(g: Grid): Packed {
  const { seen, data: dbz, ...box } = g, data = new Uint8Array(dbz.length * 2);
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

/** Follow a line of sight (east, up, north) from the eye: where it first meets rain, and the strongest rain on it. */
export function march(layers: Layers, eye: Eye, dir: [number, number, number], min: number) {
  let first: { km: number; altKm: number; seen: number } | null = null, max = -Infinity;
  const flat = Math.hypot(dir[0], dir[2]);
  const [near, far] = [layers.near, layers.far].map((l) => l && { g: l.grid, f: frame(l, eye) });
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
uniform sampler2D nearShade, farShade, ramp;
uniform mat4 unproject;
uniform vec3 sun;
uniform vec4 lines; // the eye in the frame of the ground's grid lines
uniform float height, ground, minDbz, strength, pixel, haze;
uniform bool plane;
in vec2 ndc;
out vec4 outColor;

const float BEND = ${CURVE.toExponential(6)};
const vec3 HORIZON = vec3(0.60, 0.70, 0.79), ZENITH = vec3(0.27, 0.43, 0.62);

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
float quick(vec3 p, float w) {
  float a = w > 0.0 ? toDbz(texture(nearRain, toTex(near, p)).r) : -10.0, b = w < 1.0 && far.on ? toDbz(texture(farRain, toTex(far, p)).r) : -10.0;
  return max(a, b);
}
float seenAt(vec3 p, float w) {
  float a = w > 0.0 ? texture(nearRain, toTex(near, p)).g : 0.0, b = w < 1.0 && far.on ? texture(farRain, toTex(far, p)).g : 0.0;
  return mix(b, a, w);
}
// Cubic smoothing in 8 reads, so the coarse cells do not show as facets.
float cubic(sampler3D s, vec3 q, vec3 count) {
  vec3 c = q * count - 0.5, f = fract(c); c -= f;
  vec3 f2 = f * f, f3 = f2 * f;
  vec3 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0, w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0, w3 = f3 / 6.0, w2 = 1.0 - w0 - w1 - w3;
  vec3 g0 = w0 + w1, g1 = w2 + w3;
  vec3 a = (c - 0.5 + w1 / g0) / count, b = (c + 1.5 + w3 / g1) / count;
  return toDbz(g0.z * (g0.y * (g0.x * texture(s, a).r + g1.x * texture(s, vec3(b.x, a.yz)).r) + g1.y * (g0.x * texture(s, vec3(a.x, b.y, a.z)).r + g1.x * texture(s, vec3(b.xy, a.z)).r))
       + g1.z * (g0.y * (g0.x * texture(s, vec3(a.xy, b.z)).r + g1.x * texture(s, vec3(b.x, a.y, b.z)).r) + g1.y * (g0.x * texture(s, vec3(a.x, b.yz)).r + g1.x * texture(s, b).r)));
}
float smoothRain(vec3 p, float w) {
  float a = w > 0.0 ? cubic(nearRain, toTex(near, p), near.count) : -10.0, b = w < 1.0 && far.on ? cubic(farRain, toTex(far, p), far.count) : -10.0;
  return mix(b, a, w);
}
// How far a ray can safely jump because the blocks around it hold no rain; 0 if they do.
float gap(Box b, sampler3D busy, vec3 p, vec3 dir) {
  vec3 q = (toTex(b, p) * b.count - 0.5) * b.cell / b.block / b.blocks;
  if (any(lessThan(q, vec3(0.0))) || any(greaterThan(q, vec3(1.0)))) return 1e6;
  if (toDbz(texture(busy, q).r) >= minDbz) return 0.0;
  return min(0.8 * b.block.x / max(length(dir.xz), 1e-4), 0.6 * b.block.z / max(abs(dir.y), 1e-4));
}
vec3 slope(vec3 p, float w) {
  float e = mix(1.5, 0.6, w);
  return vec3(smoothRain(p + vec3(e, 0, 0), w) - smoothRain(p - vec3(e, 0, 0), w),
              smoothRain(p + vec3(0, e, 0), w) - smoothRain(p - vec3(0, e, 0), w),
              smoothRain(p + vec3(0, 0, e), w) - smoothRain(p - vec3(0, 0, e), w));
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
vec3 floorColour(vec3 dir, float t) {
  vec2 flat2 = vec2(dir.x, -dir.z) * t, p = place(lines, flat2);
  // Ground covered by one pixel: stretched along the line of sight, narrow across it.
  vec2 along = abs(normalize(p - lines.xy + 1e-6));
  vec2 width = t * pixel * (along / max(-dir.y, 0.02) + along.yx);
  float w = detail(vec3(flat2.x, 0.0, -flat2.y));
  float dark = mix(far.on ? shadow(far, farShade, flat2) : 0.0, w > 0.0 ? shadow(near, nearShade, flat2) : 0.0, w);
  vec3 c = vec3(0.235, 0.275, 0.25) * (1.0 - 0.5 * dark); // rain darkens the ground below it
  c = mix(c, vec3(0.75, 0.82, 0.8), 0.13 * grid(p, 1.609344, width) * exp(-t / 14.0) + 0.3 * grid(p, 16.09344, width) * exp(-t / 90.0));
  float pin = length(p) / max(0.12, 5.0 * t * pixel);
  c = mix(c, vec3(1.0), (1.0 - smoothstep(0.8, 1.0, pin)) * smoothstep(0.1, 0.4, height)); // gone once you stand on it
  return mix(HORIZON, c, exp(-t / haze));
}

void main() {
  vec4 h = unproject * vec4(ndc, 0.5, 1.0);
  vec3 dir = normalize(h.xyz / h.w);
  float lid = ${TOP}.0 - ground;
  vec2 under = reach(dir, 0.0), top = reach(dir, lid);
  float hit = under.x <= under.y && under.x > 0.0 ? under.x : 1e6;
  vec2 span = height < lid ? vec2(0.0, top.y) : (top.x <= top.y && top.x > 0.0 ? top : vec2(1.0, 0.0));
  span.y = min(min(span.y, hit), ${REACH}.0);
  // A different start for each pixel turns step banding into fine grain.
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float t = span.x + max(0.35, span.x * 0.01) * jitter, stride = 0.35;
  vec3 sum = vec3(0.0), edge = vec3(0.0); // the rain itself, and its outline
  float clear = 1.0, open = 1.0, before = -10.0;
  for (int i = 0; i < 420 && t < span.y && clear > 0.02; i++, t += stride) {
    stride = max(0.35, t * 0.01); // distant storms need less detail
    vec3 p = dir * t;
    float leap = min(far.on ? gap(far, farBusy, p, dir) : 1e6, near.on ? gap(near, nearBusy, p, dir) : 1e6);
    if (leap > stride) { stride = min(leap, 16.0); before = -10.0; continue; }
    float w = detail(p);
    if (quick(p, w) < minDbz - 14.0) { before = -10.0; continue; }
    float dbz = smoothRain(p, w);
    if (dbz >= minDbz) {
      float seen = seenAt(p, w); // fades out where the beam passed overhead
      // Air between you and the storm pales it. Over a photo the real haze is already there, so thin the storm instead.
      float crisp = exp(-t / haze), show = plane ? 1.0 : crisp;
      if (before < minDbz) { // entering the storm: a lit skin gives it one clear outline
        float back = stride * clamp((dbz - minDbz) / max(dbz - before, 0.01), 0.0, 1.0);
        vec3 n = -normalize(slope(p - dir * back, w) + 1e-5);
        float light = 0.78 + 0.35 * max(dot(n, sun), 0.0) + 0.08 * n.y;
        float skin = mix(0.1, 0.55, pow(1.0 - abs(dot(n, dir)), 2.0)) * seen * crisp; // distant outlines would pile up into a line along the horizon
        skin *= clear; // rain in front hides it
        edge += open * skin * mix(HORIZON, light * colour(minDbz), plane ? crisp : 1.0); open *= 1.0 - skin;
      }
      // Stronger rain is denser, so cores glow through the lighter rain around them.
      float dense = 0.035 + 0.5 * pow(clamp((dbz - 18.0) / 42.0, 0.0, 1.3), 2.5);
      dense *= smoothstep(0.0, 6.0, dbz - minDbz) * 0.85 + 0.15; // thins out toward the edge
      float a = (1.0 - exp(-dense * seen * stride)) * show;
      sum += clear * a * mix(HORIZON, colour(dbz), plane ? crisp : 1.0); clear *= 1.0 - a;
    }
    before = dbz;
  }
  // Outlines belong against the sky. Inside or in front of heavier rain they only clutter it.
  float bare = clear * clear;
  outColor = vec4(sum + edge * bare, 1.0 - clear * (1.0 - (1.0 - open) * bare)) * strength;
  if (plane) {
    vec3 behind = hit < 1e5 ? floorColour(dir, hit) : mix(HORIZON, ZENITH, 1.0 - exp(-max(dir.y + 2.0 * sqrt(height * BEND), 0.0) * 4.0));
    outColor = vec4(outColor.rgb + (1.0 - outColor.a) * behind, 1.0);
  }
}`;

export interface View { strength: number; minDbz: number; plane: boolean; pixel: number; origin: { lat: number; lon: number } }

/** Draws the storms, ground and sky over the whole screen. */
export class StormView {
  readonly mesh: THREE.Mesh;
  readonly layers: Layers = { near: null, far: null };
  private box = () => ({ low: new THREE.Vector3(), cell: new THREE.Vector3(1, 1, 1), count: new THREE.Vector3(1, 1, 1), block: new THREE.Vector3(1, 1, 1), blocks: new THREE.Vector3(1, 1, 1), frame: new THREE.Vector4(), on: false });
  private uniforms = {
    near: { value: this.box() }, far: { value: this.box() },
    nearRain: { value: new THREE.Data3DTexture(new Uint8Array(2), 1, 1, 1) }, farRain: { value: new THREE.Data3DTexture(new Uint8Array(2), 1, 1, 1) },
    nearBusy: { value: new THREE.Data3DTexture(new Uint8Array(1), 1, 1, 1) }, farBusy: { value: new THREE.Data3DTexture(new Uint8Array(1), 1, 1, 1) },
    nearShade: { value: new THREE.DataTexture(new Uint8Array(4), 1, 1) }, farShade: { value: new THREE.DataTexture(new Uint8Array(4), 1, 1) },
    ramp: { value: rampTexture() }, unproject: { value: new THREE.Matrix4() }, sun: { value: new THREE.Vector3(-0.75, 0.6, 0.1).normalize() },
    lines: { value: new THREE.Vector4() }, height: { value: 0 }, ground: { value: 0 }, minDbz: { value: 20 }, strength: { value: 1 },
    pixel: { value: 0.001 }, haze: { value: 85 }, plane: { value: true },
  };

  constructor() {
    for (const t of [this.uniforms.nearRain.value, this.uniforms.farRain.value]) setUp(t);
    const material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, uniforms: this.uniforms, vertexShader, fragmentShader, transparent: true, depthTest: false, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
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
    for (const which of ['near', 'far'] as const) { const l = this.layers[which]; if (l) u[which].value.frame.set(...frame(l, eye)); }
    u.lines.value.set(...frame(view.origin, eye));
    u.height.value = eye.height; u.ground.value = eye.ground; u.minDbz.value = view.minDbz; u.strength.value = view.strength;
    u.pixel.value = view.pixel; u.plane.value = view.plane;
    u.haze.value = 85 + 4.5 * eye.height; // the air is thinner up high
  }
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
const rampTexture = () => new THREE.CanvasTexture(rampStrip().strip);
