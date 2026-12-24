import * as THREE from 'three';
import type { Grid } from './grid';

/** The grid as byte pairs, ready for a 3D texture: (dBZ - LOW) / SPAN * 255, then how much of it the radar saw. */
export interface Packed extends Omit<Grid, 'data' | 'seen'> { data: Uint8Array<ArrayBuffer>; groundKm: number }
/** Viewpoint in km: east and north of the grid's centre, and height above the ground. */
export interface Eye { east: number; north: number; height: number }

const LOW = -10, SPAN = 85;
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

export function pack(g: Grid, groundKm: number): Packed {
  const { seen, data: dbz, ...box } = g, data = new Uint8Array(dbz.length * 2);
  for (let i = 0; i < dbz.length; i++) {
    data[i * 2] = Math.max(0, Math.min(255, Math.round(((dbz[i] - LOW) / SPAN) * 255)));
    data[i * 2 + 1] = Math.round(seen[i] * 255);
  }
  return { ...box, data, groundKm };
}

/** Follow a line of sight (east, up, north) from the eye: where it first meets rain, and the strongest rain on it. */
export function march(v: Packed, eye: Eye, dir: [number, number, number], min: number) {
  let first: { km: number; altKm: number; seen: number } | null = null, max = -Infinity;
  const flat = Math.hypot(dir[0], dir[2]);
  for (let t = 0.25; t < 300; t += 0.25) {
    const s = t * flat, up = eye.height + t * dir[1] + s * s * CURVE;
    if (up < 0) break;
    const x = (eye.east + t * dir[0] - v.x0) / v.dx, y = (eye.north + t * dir[2] - v.y0) / v.dx, z = (v.groundKm + up - v.z0) / v.dz;
    if (z > v.nz - 2 || x < 0 || y < 0 || x > v.nx - 2 || y > v.ny - 2) continue;
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), fx = x - i, fy = y - j, fz = z - k;
    let b = 0, seen = 0;
    for (let q = 0; q < 8; q++) {
      const w = (q & 1 ? fx : 1 - fx) * (q & 2 ? fy : 1 - fy) * (q & 4 ? fz : 1 - fz);
      const c = (((k + (q >> 2)) * v.ny + j + ((q >> 1) & 1)) * v.nx + i + (q & 1)) * 2;
      b += w * v.data[c]; seen += (w * v.data[c + 1]) / 255;
    }
    const dbz = LOW + (b / 255) * SPAN;
    if (dbz < min) continue;
    first ??= { km: t, altKm: v.groundKm + up, seen };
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
uniform sampler3D rain;
uniform sampler2D ramp;
uniform mat4 unproject;
uniform vec3 low, cell, count, sun;
uniform sampler2D shade;
uniform vec3 eye; // east, north, height above ground
uniform float ground, minDbz, strength, pixel;
uniform bool plane;
in vec2 ndc;
out vec4 outColor;

vec3 toTex(vec3 p) {
  float alt = ground + eye.z + p.y + dot(p.xz, p.xz) * ${CURVE.toExponential(6)};
  return ((vec3(eye.x + p.x, eye.y - p.z, alt) - low) / cell + 0.5) / count;
}
float quick(vec3 q) { return texture(rain, q).r * ${SPAN}.0 + ${LOW}.0; }
// Cubic smoothing in 8 reads, so the coarse cells do not show as facets.
float smoothRain(vec3 q) {
  vec3 c = q * count - 0.5, f = fract(c); c -= f;
  vec3 f2 = f * f, f3 = f2 * f;
  vec3 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0, w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0, w3 = f3 / 6.0, w2 = 1.0 - w0 - w1 - w3;
  vec3 g0 = w0 + w1, g1 = w2 + w3;
  vec3 a = (c - 0.5 + w1 / g0) / count, b = (c + 1.5 + w3 / g1) / count;
  return g0.z * (g0.y * (g0.x * quick(a) + g1.x * quick(vec3(b.x, a.yz))) + g1.y * (g0.x * quick(vec3(a.x, b.y, a.z)) + g1.x * quick(vec3(b.xy, a.z))))
       + g1.z * (g0.y * (g0.x * quick(vec3(a.xy, b.z)) + g1.x * quick(vec3(b.x, a.y, b.z))) + g1.y * (g0.x * quick(vec3(a.x, b.yz)) + g1.x * quick(b)));
}
vec3 slope(vec3 p) {
  const float e = 0.6;
  return vec3(smoothRain(toTex(p + vec3(e, 0, 0))) - smoothRain(toTex(p - vec3(e, 0, 0))),
              smoothRain(toTex(p + vec3(0, e, 0))) - smoothRain(toTex(p - vec3(0, e, 0))),
              smoothRain(toTex(p + vec3(0, 0, e))) - smoothRain(toTex(p - vec3(0, 0, e))));
}
vec3 colour(float dbz) { return texture(ramp, vec2((dbz - ${RAMP[0][0]}.0) / ${RAMP.at(-1)![0] - RAMP[0][0]}.0, 0.5)).rgb; }

// Both distances at which a ray reaches a height above ground, nearest first; x > y means never.
vec2 reach(vec3 dir, float height) {
  float a = dot(dir.xz, dir.xz) * ${CURVE.toExponential(6)}, c = eye.z - height;
  if (a < 1e-9) return dir.y == 0.0 ? vec2(1.0, -1.0) : vec2(-c / dir.y);
  float d = dir.y * dir.y - 4.0 * a * c;
  if (d < 0.0) return vec2(1.0, -1.0);
  float q = -0.5 * (dir.y + (dir.y < 0.0 ? -1.0 : 1.0) * sqrt(d)), r = q / a, s = q == 0.0 ? r : c / q;
  return vec2(min(r, s), max(r, s));
}
float lines(vec2 p, float every, vec2 width) {
  vec2 d = abs(fract(p / every - 0.5) - 0.5) * every / width;
  return 1.0 - smoothstep(0.5, 1.5, min(d.x, d.y));
}
vec3 floorColour(vec3 dir, float t) {
  vec2 p = eye.xy + vec2(dir.x, -dir.z) * t;
  // Ground covered by one pixel: stretched along the line of sight, narrow across it.
  vec2 along = abs(normalize(vec2(dir.x, -dir.z) + 1e-6));
  vec2 width = t * pixel * (along / max(-dir.y, 0.02) + along.yx);
  vec3 c = vec3(0.235, 0.275, 0.25);
  vec2 q = (p - low.xy) / (cell.xy * (count.xy - 1.0));
  bool covered = all(greaterThan(q, vec2(0.0))) && all(lessThan(q, vec2(1.0)));
  c *= covered ? 1.0 - 0.5 * texture(shade, q).r : 0.7; // rain darkens the ground below it; no radar data beyond the edge
  float fade = exp(-t / 90.0);
  c = mix(c, vec3(0.75, 0.82, 0.8), 0.13 * lines(p, 1.609344, width) * exp(-t / 14.0) + 0.3 * lines(p, 16.09344, width) * fade);
  float pin = length(p) / max(0.12, 5.0 * t * pixel);
  c = mix(c, vec3(1.0), (1.0 - smoothstep(0.8, 1.0, pin)) * smoothstep(0.1, 0.4, eye.z)); // gone once you stand on it
  return mix(vec3(0.373, 0.525, 0.678), c, exp(-t / 260.0));
}

void main() {
  vec4 h = unproject * vec4(ndc, 0.5, 1.0);
  vec3 dir = normalize(h.xyz / h.w);
  vec2 under = reach(dir, 0.0), top = reach(dir, low.z + (count.z - 1.0) * cell.z - ground);
  float hit = under.x <= under.y && under.x > 0.0 ? under.x : 1e6;
  bool inside = eye.z < low.z + (count.z - 1.0) * cell.z - ground;
  vec2 span = inside ? vec2(0.0, top.y) : (top.x <= top.y && top.x > 0.0 ? top : vec2(1.0, 0.0));
  vec2 side = vec2(dir.x, -dir.z), size = cell.xy * (count.xy - 1.0);
  side = mix(side, vec2(1e-6), lessThan(abs(side), vec2(1e-6)));
  vec2 a0 = (low.xy - eye.xy) / side, a1 = (low.xy + size - eye.xy) / side;
  span.x = max(span.x, max(min(a0.x, a1.x), min(a0.y, a1.y)));
  span.y = min(min(span.y, hit), min(max(a0.x, a1.x), max(a0.y, a1.y)));
  float STEP = max(0.35, (span.y - span.x) / 380.0);
  // A different start for each pixel turns step banding into fine grain.
  float t = span.x + STEP * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  vec3 sum = vec3(0.0);
  float clear = 1.0, before = -10.0;
  for (int i = 0; i < 382 && t < span.y && clear > 0.02; i++, t += STEP) {
    vec3 p = dir * t, q = toTex(p);
    if (quick(q) < minDbz - 14.0) { before = -10.0; continue; }
    float dbz = smoothRain(q);
    if (dbz >= minDbz) {
      float seen = texture(rain, q).g; // fades out where the beam passed overhead
      if (before < minDbz) { // entering the storm: a lit skin gives it one clear outline
        float back = STEP * clamp((dbz - minDbz) / max(dbz - before, 0.01), 0.0, 1.0);
        vec3 n = -normalize(slope(p - dir * back) + 1e-5);
        float light = 0.62 + 0.5 * max(dot(n, sun), 0.0) + 0.12 * n.y;
        float skin = mix(0.12, 0.6, pow(1.0 - abs(dot(n, dir)), 2.0)) * seen;
        sum += clear * skin * light * colour(minDbz); clear *= 1.0 - skin;
      }
      // Stronger rain is denser, so cores glow through the lighter rain around them.
      float dense = 0.035 + 0.5 * pow(clamp((dbz - 18.0) / 42.0, 0.0, 1.3), 2.5);
      float a = 1.0 - exp(-dense * seen * STEP);
      sum += clear * a * colour(dbz); clear *= 1.0 - a;
    }
    before = dbz;
  }
  outColor = vec4(sum, 1.0 - clear) * strength;
  if (plane && hit < 1e5) outColor = vec4(outColor.rgb + (1.0 - outColor.a) * floorColour(dir, hit), 1.0);
}`;

export interface VolumeMesh { mesh: THREE.Mesh; update(camera: THREE.PerspectiveCamera, view: { eye: Eye; strength: number; minDbz: number; plane: boolean; pixel: number }): void; dispose(): void }

export function volumeMesh(v: Packed): VolumeMesh {
  const rain = new THREE.Data3DTexture(v.data, v.nx, v.ny, v.nz);
  rain.format = THREE.RGFormat; rain.minFilter = rain.magFilter = THREE.LinearFilter; rain.unpackAlignment = 1; rain.needsUpdate = true;
  // Strongest rain above each point, to shade the ground.
  const dark = new Uint8Array(v.nx * v.ny * 4);
  for (let c = 0; c < v.nx * v.ny; c++) {
    let max = 0;
    for (let k = 0; k < v.nz; k++) max = Math.max(max, v.data[(k * v.nx * v.ny + c) * 2]);
    dark[c * 4] = 255 * Math.max(0, Math.min(1, (LOW + (max / 255) * SPAN - 15) / 40));
  }
  const shade = new THREE.DataTexture(dark, v.nx, v.ny);
  shade.minFilter = shade.magFilter = THREE.LinearFilter; shade.needsUpdate = true;
  const strip = document.createElement('canvas'); strip.width = 256; strip.height = 1;
  const g = strip.getContext('2d')!, fill = g.createLinearGradient(0, 0, 256, 0), a = RAMP[0][0], b = RAMP.at(-1)![0];
  for (const [d, c] of RAMP) fill.addColorStop((d - a) / (b - a), c);
  g.fillStyle = fill; g.fillRect(0, 0, 256, 1);
  const uniforms = {
    rain: { value: rain }, ramp: { value: new THREE.CanvasTexture(strip) }, unproject: { value: new THREE.Matrix4() },
    low: { value: new THREE.Vector3(v.x0, v.y0, v.z0) }, cell: { value: new THREE.Vector3(v.dx, v.dx, v.dz) },
    count: { value: new THREE.Vector3(v.nx, v.ny, v.nz) }, sun: { value: new THREE.Vector3(-0.75, 0.6, 0.1).normalize() },
    shade: { value: shade }, eye: { value: new THREE.Vector3() }, ground: { value: v.groundKm },
    minDbz: { value: 20 }, strength: { value: 1 }, plane: { value: false }, pixel: { value: 0.001 },
  };
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, uniforms, vertexShader, fragmentShader, transparent: true, depthTest: false, depthWrite: false,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return {
    mesh,
    dispose() { for (const t of [rain, shade, uniforms.ramp.value]) t.dispose(); material.dispose(); geometry.dispose(); },
    update(camera, { eye, strength, minDbz, plane, pixel }) {
      uniforms.unproject.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
      uniforms.eye.value.set(eye.east, eye.north, eye.height); uniforms.plane.value = plane; uniforms.pixel.value = pixel;
      uniforms.strength.value = strength; uniforms.minDbz.value = minDbz;
    },
  };
}
