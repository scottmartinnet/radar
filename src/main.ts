import * as THREE from 'three';
import { RAD } from './geo';
import { attachGestures } from './gestures';
import { EYE_KM, Nav } from './nav';
import { CURVE, march, rampCss, volumeMesh, type Eye, type Packed, type VolumeMesh } from './volume';
import { STATIONS, latestScan, near } from './stations';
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
let photoMode = false, demo = false, dHeading = 0, pitch = info.pitchDeg;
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

const status = (text: string) => { $('status').textContent = text; };
const link = document.createElement('a'); link.href = info.source; link.textContent = info.credit;
$('credit').append(link);
new ResizeObserver(redraw).observe(stage);

interface Place { lat: number; lon: number; groundKm: number; title: string; heading: number }
let place: Place | null = null, shown: { scans: string[]; motion: string; scanned: number; rain: boolean } | null = null;
let id = 0, wanted: string[] = [], ready: () => void;
const workerReady = new Promise<void>((r) => { ready = r; });
const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
worker.onerror = (e) => status(`Radar failed: ${e.message}`);
worker.onmessage = ({ data }: MessageEvent<Reply>) => {
  if ('ready' in data) { ready(); return; }
  if (data.id !== id) return; // for a place or scan we have since left
  if ('step' in data) { if (!shown) status(`${data.step}…`); return; }
  if ('error' in data) { wanted = []; status(`Radar failed: ${data.error}`); return; }
  status('');
  if (storm) { scene.remove(storm.mesh); storm.dispose(); }
  volume = data.volume; storm = volumeMesh(volume); scene.add(storm.mesh);
  const { east, north } = data.motion, mph = Math.hypot(east, north) * 3600 * MI;
  shown = {
    scans: wanted, scanned: data.scanned, rain: data.rain,
    motion: mph > 1 && data.rain ? `Storms moving toward ${((Math.atan2(east, north) / RAD + 360) % 360).toFixed(0)}° at ${mph.toFixed(0)} mph.` : '',
  };
  describe(); redraw();
};

function describe() {
  if (!shown) { $('facts').textContent = ''; return; }
  const names = shown.scans.map((s) => STATIONS.find((x) => x.id === s.slice(0, 4))?.name ?? s.slice(0, 4)).join(' and ');
  const age = Math.max(0, Math.round((Date.now() - shown.scanned) / 60e3));
  $('facts').textContent = [
    shown.rain ? '' : 'No rain within about 55 miles.', shown.motion,
    `Radar: ${names}${demo ? '' : `, scanned ${age < 1 ? 'less than a minute' : `${age} min`} ago`}.`,
    'Large grid squares are 10 miles; the white dot is your starting point.',
  ].filter(Boolean).join(' ');
}

/** Show a place. Scans are fixed for the demo; otherwise the newest are fetched and kept up to date. */
async function go(next: Place, scans?: string[]) {
  const mine = ++id;
  place = next; demo = !!scans; shown = null; wanted = [];
  if (storm) { scene.remove(storm.mesh); storm.dispose(); storm = null; volume = null; }
  $('probe').textContent = 'Point at a storm for its distance and height.';
  nav.reset(next.heading); $('title').textContent = next.title;
  document.body.classList.toggle('demo', demo);
  if (!demo) setMode(false);
  describe(); redraw(); status('Finding radar scans…');
  await workerReady;
  if (mine !== id) return;
  if (scans) send(scans, Date.parse(info.time)); else await refresh();
}
function send(scans: string[], time: number) {
  wanted = scans;
  worker.postMessage({ id, scans, lat: place!.lat, lon: place!.lon, groundKm: place!.groundKm, time } satisfies Job);
}

let checking = false;
async function refresh() {
  if (!place || demo || checking || document.hidden) return;
  const mine = id;
  checking = true;
  try {
    const scans: string[] = [];
    for (const s of near(place.lat, place.lon)) { // the two nearest that are working
      const scan = await latestScan(s.id);
      if (scan) scans.push(scan);
      if (scans.length === 2) break;
    }
    if (mine !== id) return;
    if (!scans.length) status('No working radar within 140 miles.');
    else if (scans.join() !== wanted.join()) send(scans, Date.now());
  } catch (e) {
    if (mine === id) status(`Could not check for new scans: ${e instanceof Error ? e.message : e}`);
  } finally {
    checking = false;
    if (mine !== id) void refresh(); // the place changed while we were asking
  }
}
setInterval(() => { describe(); void refresh(); }, 30e3);
document.addEventListener('visibilitychange', () => { describe(); void refresh(); });

const where = $<HTMLSelectElement>('where');
const group = document.createElement('optgroup'); group.label = 'Radar stations';
for (const s of STATIONS) group.append(new Option(s.name, s.id));
where.append(group);
const showDemo = () => go({ lat: info.lat, lon: info.lon, groundKm: info.altM / 1000, title: info.title, heading: info.headingDeg }, info.radars);
function choose(value: string) {
  where.value = value;
  try { localStorage.setItem('where', value); } catch { /* private browsing */ }
  const s = STATIONS.find((x) => x.id === value);
  if (value === 'demo') void showDemo();
  else if (s) void go({ lat: s.lat, lon: s.lon, groundKm: s.elevM / 1000, title: s.name, heading: 0 });
  else {
    const mine = ++id;
    status('Finding your location…');
    const failed = (why: string) => { if (mine === id) { where.value = 'demo'; void showDemo(); $('note').textContent = why; } };
    if (!isSecureContext || !navigator.geolocation) { failed('Your location needs a secure (https) page. Pick a radar station, or look at the demo.'); return; }
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (mine !== id) return;
      const { latitude: lat, longitude: lon } = coords, s0 = near(lat, lon)[0];
      if (!s0) { failed('There is no US weather radar near you. Pick a radar station, or look at the demo.'); return; }
      void go({ lat, lon, groundKm: s0.elevM / 1000, title: 'Your location', heading: 0 });
    }, () => failed('Your location is not available. Pick a radar station, or look at the demo.'), { timeout: 15e3, maximumAge: 300e3 });
  }
}
where.onchange = () => { $('note').textContent = ''; choose(where.value); };
let saved = 'here';
try { saved = localStorage.getItem('where') ?? 'here'; } catch { /* private browsing */ }
setMode(false);
choose(saved === 'demo' || STATIONS.some((s) => s.id === saved) ? saved : 'here');
