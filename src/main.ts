import * as THREE from 'three';
import { RAD, toLocal } from './geo';
import type { FarJob, FarReply, NationJob, NationReply } from './far.worker';
import type { Motion } from './grid';
import { attachGestures } from './gestures';
import { NationMap, type Spot } from './map';
import { EYE_KM, Nav } from './nav';
import { CURVE, StormView, march, rampCss, type Eye } from './volume';
import { STATIONS, groundAt, latestScan, near } from './stations';
import type { Job, Reply } from './worker';

interface Scene {
  title: string; photo: string; credit: string; source: string; time: string; lat: number; lon: number; altM: number;
  headingDeg: number; pitchDeg: number; focal35mm: number; aspect: number; radars: string[]; mosaic: string;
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
const storm = new StormView();
scene.add(storm.mesh);
// 35 mm equivalents are by diagonal; the photo is 3:4.
const half = 21.63 / info.focal35mm, photoFov = (2 * Math.atan(half / Math.hypot(1, info.aspect))) / RAD;
let photoMode = false, national = false, dHeading = 0, pitch = info.pitchDeg;
const nav = new Nav(info.lat, info.lon, info.headingDeg);
const heading = () => (photoMode ? info.headingDeg + dHeading : nav.heading);
/** Vertical field of view when flying; wider on tall phone screens so storms still fit across. */
const flyFov = () => (stage.clientHeight > stage.clientWidth ? 72 : 55);
const eye = (): Eye => (photoMode
  ? { lat: info.lat, lon: info.lon, height: EYE_KM, ground: info.altM / 1000 }
  : { lat: nav.lat, lon: nav.lon, height: nav.height, ground: groundAt(nav.lat, nav.lon) });
let origin = { lat: info.lat, lon: info.lon };

let drag: { x: number; y: number } | null = null;
let queued = false;
const redraw = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };

/** Sharpness while moving: lowered when this device cannot keep up, raised again when it can. */
let pace = 1, drawnAt = 0;
function draw() {
  const now = performance.now(), took = now - drawnAt;
  drawnAt = now;
  if (moving() && took < 250) pace = Math.max(0.5, Math.min(1, pace * (took > 40 ? 0.93 : took < 24 ? 1.03 : 1)));
  queued = false;
  let w = stage.clientWidth, h = stage.clientHeight, left = 0, top = 0;
  if (photoMode) {
    const W = w, H = h;
    if (w / h > info.aspect) w = h * info.aspect; else h = w / info.aspect;
    left = (W - w) / 2; top = (H - h) / 2;
  }
  const ratio = drag || moving() ? pace : Math.min(devicePixelRatio, 2); // coarser while moving, sharp when still
  renderer.setPixelRatio(ratio); renderer.setSize(w, h);
  marks.width = w * ratio; marks.height = h * ratio; marks.style.width = `${w}px`; marks.style.height = `${h}px`;
  for (const c of [canvas, marks]) { c.style.left = `${left}px`; c.style.top = `${top}px`; }
  camera.aspect = w / h; camera.fov = photoMode ? photoFov : flyFov();
  camera.rotation.set((photoMode ? pitch : nav.pitch) * RAD, -heading() * RAD, 0);
  camera.updateProjectionMatrix(); camera.updateMatrixWorld();
  scene.background = photoMode ? photo : null;
  const strength = +$<HTMLInputElement>('opacity').value;
  const min = +$<HTMLInputElement>('min').value;
  map.setMin(min);
  storm.update(camera, eye(), { origin, strength, minDbz: min, plane: !photoMode, pixel: (camera.fov * RAD) / (h * ratio) });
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
  active: () => !photoMode && !national, changed: () => { redraw(); moved(); }, degPerPx: () => camera.fov / canvas.clientHeight,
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
    const d = new THREE.Vector3(x, y, 0.5).unproject(camera).normalize();
    const hit = march(storm.layers, eye(), [d.x, d.y, -d.z], +$<HTMLInputElement>('min').value);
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

interface Place { lat: number; lon: number; title: string; heading: number }
interface Point { lat: number; lon: number }
const apart = (a: Point, b: Point) => Math.hypot(...toLocal(a.lat, a.lon, b.lat, b.lon));

/** Changes with every new place, so late answers about the last one are dropped. */
let id = 0, demo = false;
/** Where the detailed scans are centred. They follow you, but only once you pause: each is several MB. */
let centre: Point | null = null, wanted = '';
let shown: { scans: string[]; motion: Motion; scanned: number; rain: boolean } | null = null;
let farTime = 0, mapTime = 0, farAsked: Point | null = null, farChecked = 0;

let ready: () => void;
const workerReady = new Promise<void>((r) => { ready = r; });
const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
worker.onerror = (e) => status(`Radar failed: ${e.message}`);
worker.onmessage = ({ data }: MessageEvent<Reply>) => {
  if ('ready' in data) { ready(); return; }
  if (data.id !== id) return;
  if ('step' in data) { if (!shown) status(`${data.step}…`); return; }
  if ('error' in data) { wanted = ''; status(`Radar failed: ${data.error}`); return; }
  status('');
  storm.set('near', { lat: data.lat, lon: data.lon, grid: data.volume });
  shown = { scans: data.scans, scanned: data.scanned, rain: data.rain, motion: data.motion };
  describe(); redraw(); askFar(false);
};

const farWorker = new Worker(new URL('./far.worker.ts', import.meta.url), { type: 'module' });
farWorker.onerror = (e) => status(`National mosaic failed: ${e.message}`);
farWorker.onmessage = ({ data }: MessageEvent<FarReply | NationReply>) => {
  if ('nation' in data) {
    if (data.nation) { map.set(data.nation); mapTime = data.time; } else farChecked = 0;
    if (national) { status(data.nation ? '' : `National map failed: ${data.error}`); describe(); }
    return;
  }
  if (data.id !== id) return;
  if ('error' in data) { farChecked = 0; farAsked = null; status(`Distant storms failed: ${data.error}`); return; }
  storm.set('far', data.grid && { lat: data.lat, lon: data.lon, grid: data.grid });
  farTime = data.grid ? data.time : 0;
  describe(); redraw();
};
/** Recut the distant storms around you; `check` also looks for a newer national mosaic. */
function askFar(check: boolean) {
  if (check) farChecked = Date.now();
  farAsked = { lat: nav.lat, lon: nav.lon };
  farWorker.postMessage({
    id, ...farAsked, check, motion: shown?.motion ?? { east: 0, north: 0 },
    ...(demo ? { stamp: info.mosaic, time: Date.parse(info.time) } : { time: Date.now() }),
  } satisfies FarJob);
}

function describe() {
  const age = (t: number) => { const m = Math.max(0, Math.round((Date.now() - t) / 60e3)); return m < 1 ? 'under a minute old' : `${m} min old`; };
  if (national) {
    $('facts').textContent = 'Click or tap a place to see its storms in 3D. Drag to move, scroll or pinch to zoom.'
      + (mapTime ? ` Colours show the strongest rain at any height, ${age(mapTime)}. Darker areas are out of radar range.` : '');
    return;
  }
  if (!shown) { $('facts').textContent = ''; return; }
  const names = shown.scans.map((s) => STATIONS.find((x) => x.id === s.slice(0, 4))?.name ?? s.slice(0, 4)).join(' and ');
  const { east, north } = shown.motion, mph = Math.hypot(east, north) * 3600 * MI;
  $('facts').textContent = [
    shown.rain ? '' : 'No rain within about 55 miles.',
    mph > 1 && shown.rain ? `Storms moving toward ${((Math.atan2(east, north) / RAD + 360) % 360).toFixed(0)}° at ${mph.toFixed(0)} mph.` : '',
    `Detail from ${names}${demo ? '' : `, ${age(shown.scanned)}`}.`,
    farTime ? `Distant storms from the national mosaic${demo ? '' : `, ${age(farTime)}`}.` : '',
    'Large grid squares are 10 miles; the white dot is ' + (where.value === 'spot' ? 'the place you picked.' : 'your starting point.'),
  ].filter(Boolean).join(' ');
}

const map = new NationMap($<HTMLCanvasElement>('map'), (at, covered) => {
  const [station] = near(at.lat, at.lon);
  if (!covered && !station) { $('note').textContent = 'No US weather radar covers that spot.'; return; }
  where.value = 'spot'; $('note').textContent = '';
  void go({ ...at, title: station ? `Near ${station.name}` : 'Chosen place', heading: 0 }, undefined, at);
});
const FAR_EVERY = 5 * 60e3;
let place = { title: '', where: '' };
function askNation() {
  const check = Date.now() - farChecked > FAR_EVERY;
  if (check) farChecked = Date.now();
  if (!mapTime) status('Loading the national map…');
  farWorker.postMessage({ nation: true, check } satisfies NationJob);
}
/** Switch between the national map and the 3D view, optionally closing in on a place. */
function setNation(next: boolean, to?: Spot) {
  if (next && !national) { place.where = where.value; map.here = centre && { lat: nav.lat, lon: nav.lon }; }
  national = next;
  document.body.classList.toggle('national', next); document.body.classList.toggle('placed', !!centre);
  $('nation').textContent = next ? 'Back to 3D' : 'National map';
  $('title').textContent = next ? 'National map' : place.title;
  status('');
  if (next) { map.show(); askNation(); } else map.hide(to);
  describe();
}
$('nation').onclick = () => {
  $('note').textContent = '';
  if (!national) { const from = where.value; choose('nation'); place.where = from; return; }
  setNation(false); remember(place.where); redraw(); void refresh();
};

/** Show a place. Scans are fixed for the demo; otherwise the newest are fetched and kept up to date. */
async function go(next: Place, scans?: string[], from?: Spot) {
  const mine = ++id;
  demo = !!scans; shown = null; wanted = ''; farTime = 0;
  origin = centre = { lat: next.lat, lon: next.lon };
  storm.set('near', null); storm.set('far', null);
  $('probe').textContent = 'Point at a storm for its distance and height.';
  nav.reset(next.lat, next.lon, next.heading);
  if (from) nav.move(0, -Math.min(40, nav.height / Math.tan(-nav.pitch * RAD))); // step back so the picked place is in the middle of the view
  place.title = next.title;
  document.body.classList.toggle('demo', demo);
  if (!demo) setMode(false);
  setNation(false, from);
  describe(); redraw(); status('Finding radar scans…');
  askFar(demo || Date.now() - farChecked > FAR_EVERY);
  await workerReady;
  if (mine !== id) return;
  if (scans) send(scans, Date.parse(info.time)); else await refresh();
}
function send(scans: string[], time: number) {
  const key = `${scans} ${centre!.lat} ${centre!.lon}`;
  if (key === wanted) return;
  wanted = key;
  worker.postMessage({ id, scans, ...centre!, time } satisfies Job);
}

let checking = false;
async function refresh() {
  if (document.hidden) return;
  if (national) { if (Date.now() - farChecked > FAR_EVERY) askNation(); return; }
  if (!centre || demo || checking) return;
  const mine = id, at = centre;
  checking = true;
  try {
    if (Date.now() - farChecked > FAR_EVERY) askFar(true);
    const scans: string[] = [];
    for (const s of near(at.lat, at.lon)) { // the two nearest that are working
      const scan = await latestScan(s.id);
      if (scan) scans.push(scan);
      if (scans.length === 2) break;
    }
    if (mine !== id || at !== centre) return;
    if (scans.length) send(scans, Date.now());
    else { storm.set('near', null); status(farTime ? '' : 'No working radar within 140 miles.'); redraw(); }
  } catch (e) {
    if (mine === id) status(`Could not check for new scans: ${e instanceof Error ? e.message : e}`);
  } finally {
    checking = false;
    if (mine !== id || at !== centre) void refresh(); // you moved on while we were asking
  }
}
setInterval(() => { describe(); void refresh(); }, 30e3);
document.addEventListener('visibilitychange', () => { describe(); void refresh(); });

let settle = 0;
/** Keep the radar data around you as you fly. */
function moved() {
  if (farAsked && apart(farAsked, nav) > 100) askFar(false);
  clearTimeout(settle);
  settle = window.setTimeout(() => {
    if (demo || !centre || apart(centre, nav) < 45) return;
    centre = { lat: nav.lat, lon: nav.lon };
    void refresh();
  }, 1500);
}

const where = $<HTMLSelectElement>('where');
const group = document.createElement('optgroup'); group.label = 'Radar stations';
for (const s of STATIONS) group.append(new Option(s.name, s.id));
where.append(group);
const showDemo = () => go({ lat: info.lat, lon: info.lon, title: info.title, heading: info.headingDeg }, info.radars);
function remember(value: string) {
  where.value = value;
  try { localStorage.setItem('where', value); } catch { /* private browsing */ }
}
function choose(value: string) {
  remember(value);
  const s = STATIONS.find((x) => x.id === value);
  if (value === 'nation') setNation(true);
  else if (value === 'demo') void showDemo();
  else if (s) void go({ lat: s.lat, lon: s.lon, title: s.name, heading: 0 });
  else {
    const mine = ++id;
    status('Finding your location…');
    const failed = (why: string) => { if (mine === id) { choose('nation'); $('note').textContent = why; } };
    if (!isSecureContext || !navigator.geolocation) { failed('Your location needs a secure (https) page. Pick a place on the map instead.'); return; }
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (mine !== id) return;
      const { latitude: lat, longitude: lon } = coords, covered = near(lat, lon).length > 0;
      if (!covered) { failed('There is no US weather radar near you. Pick a place on the map instead.'); return; }
      void go({ lat, lon, title: 'Your location', heading: 0 });
    }, () => failed('Your location is not available. Pick a place on the map instead.'), { timeout: 15e3, maximumAge: 300e3 });
  }
}
where.onchange = () => { $('note').textContent = ''; choose(where.value); };
let saved = 'nation';
try { saved = localStorage.getItem('where') ?? saved; } catch { /* private browsing */ }
setMode(false);
choose(saved === 'demo' || saved === 'here' || STATIONS.some((s) => s.id === saved) ? saved : 'nation');
