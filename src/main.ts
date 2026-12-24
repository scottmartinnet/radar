import * as THREE from 'three';
import { RAD } from './geo';
import { attachGestures } from './gestures';
import { EYE_KM, Nav } from './nav';
import { CURVE, march, rampCss, volumeMesh, type Eye, type Packed, type VolumeMesh } from './volume';
import type { Job, Reply } from './worker';

interface Scene {
  title: string; photo: string; credit: string; source: string; time: string; lat: number; lon: number; altM: number;
  headingDeg: number; pitchDeg: number; focal35mm: number; aspect: number; radars: string[];
}
const MI = 0.621371, FT = 3280.84;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const base = 'data/columbus-2024-08-17/';
const info: Scene = await (await fetch(base + 'scene.json')).json();

const stage = $('stage'), canvas = $<HTMLCanvasElement>('view'), marks = $<HTMLCanvasElement>('marks');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 400);
camera.rotation.order = 'YXZ';
const photo = await new THREE.TextureLoader().loadAsync(base + info.photo);
photo.colorSpace = THREE.SRGBColorSpace;
const sky = new THREE.Color('#5f86ad');
// 35 mm equivalents are by diagonal; the photo is 3:4.
const half = 21.63 / info.focal35mm, photoFov = (2 * Math.atan(half / Math.hypot(1, info.aspect))) / RAD;
let photoMode = false, dHeading = 0, pitch = info.pitchDeg;
const nav = new Nav(info.headingDeg);
const heading = () => (photoMode ? info.headingDeg + dHeading : nav.heading);
/** Vertical field of view when flying; wider on tall phone screens so storms still fit across. */
const flyFov = () => (stage.clientHeight > stage.clientWidth ? 72 : 55);
const eye = (): Eye => (photoMode ? { east: 0, north: 0, height: EYE_KM } : nav);

let storm: VolumeMesh | null = null, volume: Packed | null = null;
let drag: { x: number; y: number } | null = null;
let queued = false;
const redraw = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };

function draw() {
  queued = false;
  let w = stage.clientWidth, h = stage.clientHeight, left = 0, top = 0;
  if (photoMode) {
    const W = w, H = h;
    if (w / h > info.aspect) w = h * info.aspect; else h = w / info.aspect;
    left = (W - w) / 2; top = (H - h) / 2;
  }
  const ratio = drag || moving() ? 1 : Math.min(devicePixelRatio, 2); // coarser while moving, sharp when still
  renderer.setPixelRatio(ratio); renderer.setSize(w, h);
  marks.width = w * ratio; marks.height = h * ratio; marks.style.width = `${w}px`; marks.style.height = `${h}px`;
  for (const c of [canvas, marks]) { c.style.left = `${left}px`; c.style.top = `${top}px`; }
  camera.aspect = w / h; camera.fov = photoMode ? photoFov : flyFov();
  camera.rotation.set((photoMode ? pitch : nav.pitch) * RAD, -heading() * RAD, 0);
  camera.updateProjectionMatrix(); camera.updateMatrixWorld();
  scene.background = photoMode ? photo : sky;
  const strength = +$<HTMLInputElement>('opacity').value;
  const min = +$<HTMLInputElement>('min').value;
  storm?.update(camera, { eye: eye(), strength, minDbz: min, plane: !photoMode, pixel: (camera.fov * RAD) / (h * ratio) });
  renderer.render(scene, camera);
  drawMarks(w, h, ratio);
  $('heading-out').textContent = `${heading().toFixed(1)}° (${dHeading >= 0 ? '+' : ''}${dHeading.toFixed(1)}°)`;
  $('altitude-out').textContent = nav.grounded ? 'Ground' : `${(+(nav.height * FT).toPrecision(2)).toLocaleString()} ft`;
  altitude.value = String(nav.level);
  $('needle').style.transform = `rotate(${-nav.heading}deg)`;
  $('pitch-out').textContent = `${pitch.toFixed(1)}°`;
  $('min-out').textContent = `${min} dBZ`;
  $('opacity-out').textContent = `${Math.round(strength * 100)}%`;
}

/** Horizon line with compass bearings. */
function drawMarks(w: number, h: number, ratio: number) {
  const g = marks.getContext('2d')!;
  g.setTransform(ratio, 0, 0, ratio, 0, 0); g.clearRect(0, 0, w, h);
  g.strokeStyle = g.fillStyle = '#fff'; g.font = '13px system-ui'; g.textAlign = 'center'; g.lineWidth = 1;
  g.shadowColor = '#000'; g.shadowBlur = 4;
  const names: Record<number, string> = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
  const drop = -2 * Math.sqrt(eye().height * CURVE); // the horizon sinks as you climb
  let last: [number, number] | null = null;
  g.beginPath();
  for (let a = 0; a <= 360; a++) {
    const v = new THREE.Vector3(Math.sin(a * RAD), drop, -Math.cos(a * RAD));
    const behind = v.clone().applyMatrix4(camera.matrixWorldInverse).z > -0.05;
    v.project(camera);
    const p: [number, number] = [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h];
    if (behind) { last = null; continue; }
    if (last) { g.moveTo(...last); g.lineTo(...p); }
    last = p;
    if (a % 10 === 0 || a % 45 === 0) {
      g.moveTo(p[0], p[1] - 5); g.lineTo(p[0], p[1] + 5);
      g.fillText(names[a % 360] ?? `${a % 360}°`, p[0], p[1] + 20);
    }
  }
  g.stroke();
}

function setMode(next: boolean) {
  photoMode = next;
  $('photo-mode').setAttribute('aria-pressed', String(next)); $('look-mode').setAttribute('aria-pressed', String(!next));
  document.body.classList.toggle('fly', !next);
  redraw();
}
$('photo-mode').onclick = () => setMode(true);
$('look-mode').onclick = () => setMode(false);
const slider = (id: string, set: (v: number) => void) => { $<HTMLInputElement>(id).oninput = (e) => { set(+(e.target as HTMLInputElement).value); redraw(); }; };
slider('heading', (v) => { dHeading = v; }); slider('pitch', (v) => { pitch = v; }); slider('opacity', () => {}); slider('min', () => {});
$('ramp').style.background = rampCss();
const syncSliders = () => { $<HTMLInputElement>('heading').value = String(dHeading); $<HTMLInputElement>('pitch').value = String(pitch); };
$('reset').onclick = () => { dHeading = 0; pitch = info.pitchDeg; syncSliders(); redraw(); };
syncSliders();

// Drag moves the radar over the photo.
canvas.style.touchAction = 'none';
canvas.onpointerdown = (e) => { if (!photoMode) return; drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); };
canvas.onpointerup = canvas.onpointercancel = () => { drag = null; redraw(); };
canvas.onpointermove = (e) => {
  if (!drag) { if (!moving()) probe(e); return; }
  const scale = camera.fov / canvas.clientHeight, dx = (e.clientX - drag.x) * scale, dy = (e.clientY - drag.y) * scale;
  drag = { x: e.clientX, y: e.clientY };
  dHeading = Math.max(-40, Math.min(40, dHeading - dx)); pitch = Math.max(-10, Math.min(60, pitch + dy)); syncSliders();
  redraw();
};
const moving = attachGestures(canvas, nav, {
  active: () => !photoMode, changed: redraw, degPerPx: () => camera.fov / canvas.clientHeight,
  aim: (p) => {
    const k = Math.tan((camera.fov / 2) * RAD) / (canvas.clientHeight / 2);
    return [(p.x - canvas.clientWidth / 2) * k, (canvas.clientHeight / 2 - p.y) * k];
  },
});
const altitude = $<HTMLInputElement>('altitude');
altitude.oninput = () => { nav.setLevel(+altitude.value); redraw(); };
$('compass').onclick = () => { nav.faceNorth(); redraw(); };

let probing = 0;
function probe(e: PointerEvent) {
  cancelAnimationFrame(probing);
  const x = (e.offsetX / canvas.clientWidth) * 2 - 1, y = 1 - (e.offsetY / canvas.clientHeight) * 2;
  probing = requestAnimationFrame(() => {
    if (!volume) return;
    const d = new THREE.Vector3(x, y, 0.5).unproject(camera).normalize();
    const hit = march(volume, eye(), [d.x, d.y, -d.z], +$<HTMLInputElement>('min').value);
    $('probe').textContent = hit
      ? `Nearest edge ${(hit.km * MI).toFixed(0)} mi away, bearing ${((Math.atan2(d.x, -d.z) / RAD + 360) % 360).toFixed(0)}°, `
        + `${(Math.round((hit.altKm * FT) / 1000) * 1000).toLocaleString()} ft up. Strongest along this line: ${hit.max.toFixed(0)} dBZ.`
        + (hit.seen < 0.5 ? ' Mostly below the radar beam, so this part is a guess.' : '')
      : 'No radar return here.';
  });
}

$('title').textContent = info.title;
const link = document.createElement('a'); link.href = info.source; link.textContent = info.credit;
$('credit').append(link, '. Radar: NOAA NEXRAD.');
new ResizeObserver(redraw).observe(stage);

const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
worker.onerror = (e) => { $('status').textContent = `Radar failed: ${e.message}`; };
worker.onmessage = ({ data }: MessageEvent<Reply>) => {
  if ('ready' in data) { worker.postMessage(job); return; }
  if ('step' in data) { $('status').textContent = `${data.step}…`; return; }
  if ('error' in data) { $('status').textContent = `Radar failed: ${data.error}`; return; }
  $('status').textContent = '';
  volume = data.volume; storm = volumeMesh(volume); scene.add(storm.mesh);
  const { east, north } = data.motion;
  $('facts').textContent = `Storms moving toward ${((Math.atan2(east, north) / RAD + 360) % 360).toFixed(0)}° at ${(Math.hypot(east, north) * 3600 * MI).toFixed(0)} mph. `
    + `Built in ${(data.ms / 1000).toFixed(1)} s. Large grid squares are 10 miles; the white dot is where the photo was taken.`;
  redraw();
};
const job: Job = {
  urls: info.radars.map((r) => new URL(base + r, location.href).href), lat: info.lat, lon: info.lon, altKm: info.altM / 1000,
  time: Date.parse(info.time),
};
setMode(false);
