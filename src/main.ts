import './md';
import * as THREE from 'three';
import { RAD, toLocal } from './geo';
import type { FarJob, FarReply } from './far.worker';
import type { Motion } from './grid';
import { PhoneCamera } from './camera';
import { attachGestures } from './gestures';
import { NationMap, type Spot } from './map';
import { choose, liveCuts, type Cut } from './live';
import { COMPOSITE, HEIGHTS, latestComposite, latestStamp, layerUrl, product, timeOf, type Mosaic } from './mosaic';
import { Nav } from './nav';
import type { Hold, Job, Reply } from './near.worker';
import { Orientation } from './orientation';
import type { Ground, Place } from './ground';
import { run } from './pool';
import { azAltFromDir, rotate, toThree } from './quat';
import { CURVE, StormView, frame, march, rampCss, type Eye } from './volume';
import { groundAt, near } from './stations';

const MI = 0.621371, FT = 3280.84;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const stage = $('stage'), canvas = $<HTMLCanvasElement>('view'), marks = $<HTMLCanvasElement>('marks');
const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, powerPreference: 'high-performance' });
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 400);
camera.rotation.order = 'YXZ';
const storm = new StormView();
scene.add(storm.group);
let national = false;
const nav = new Nav(39.8, -98.6, 0);
/** Vertical field of view when flying; wider on tall phone screens so storms still fit across. */
const flyFov = () => (stage.clientHeight > stage.clientWidth ? 72 : 55);
const eye = (): Eye => ({ lat: nav.lat, lon: nav.lon, height: nav.height, ground: groundAt(nav.lat, nav.lon) });
/**
 * On the ground, a phone's movement turns the view, and at your own location the camera shows behind the storms.
 * `motion` and `lens` say whether the phone allows each; null until asked.
 */
const handheld = matchMedia('(pointer: coarse)').matches;
let looking = false, filming = false, motion: boolean | null = null, lens: boolean | null = null, home: Spot | null = null;
const orientation = new Orientation(() => redraw()), sky = $<HTMLVideoElement>('sky'), phone = new PhoneCamera(sky);
let origin: Spot = { lat: nav.lat, lon: nav.lon };
/** Weakest rain drawn, and how solid storms look (0-1). */
let minDbz = 20, strength = 0.85;

let queued = false;
const redraw = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };

/** Sharpness while moving: lowered when this device cannot keep up, raised again when it can. */
let pace = 1, drawnAt = 0, sized = '';
/** Sharpness when still: as high as this device can draw in about a quarter of a second, so stopping never freezes. */
let still = Math.min(devicePixelRatio, 1.5);
/** Roughly how long a sharp frame takes, ms. */
let sharpMs = 250;
/** Between scans storms drift on, slowly enough that a few frames a second do; a slow device gets one, to stay cool. */
let drift = 0;
function keepDrifting() {
  clearTimeout(drift);
  if (!national && shown && (shown.motion.east || shown.motion.north)) drift = window.setTimeout(redraw, Math.max(200, Math.min(1000, 5 * sharpMs)));
}
function draw() {
  const now = performance.now(), took = now - drawnAt;
  drawnAt = now;
  const live = moving() || looking;
  if (live && took < 250) {
    still = Math.max(1, Math.min(devicePixelRatio, 2, 0.9 * still + 0.1 * pace * Math.sqrt(250 / took)));
    pace = Math.max(0.5, Math.min(1, pace * (took > 40 ? 0.93 : took < 24 ? 1.03 : 1)));
  }
  if (live && took < 250) sharpMs = took * (still / pace) ** 2;
  queued = false;
  const w = stage.clientWidth, h = stage.clientHeight;
  const ratio = live ? Math.round(pace * 8) / 8 : still; // coarser while moving, sharp when still
  const fine = Math.min(devicePixelRatio, 2), size = `${w} ${h} ${ratio}`; // the compass marks stay sharp
  if (size !== sized) { // resizing throws the canvases away, so only when needed
    sized = size;
    renderer.setPixelRatio(ratio); renderer.setSize(w, h);
    marks.width = w * fine; marks.height = h * fine; marks.style.width = `${w}px`; marks.style.height = `${h}px`;
  }
  camera.aspect = w / h; camera.fov = (filming && phone.fov(w, h)) || flyFov();
  const held = looking && orientation.screen();
  if (held) {
    const { az, alt } = azAltFromDir(rotate(held, [0, 0, -1]));
    nav.face(az, alt);
    camera.quaternion.set(...toThree(held));
  } else camera.rotation.set(nav.pitch * RAD, -nav.heading * RAD, 0);
  camera.updateProjectionMatrix(); camera.updateMatrixWorld();
  storm.update(camera, eye(), { origin, strength, minDbz, real: filming, pixel: (camera.fov * RAD) / (h * ratio), size: [w * ratio, h * ratio], scale: ratio });
  renderer.render(scene, camera);
  drawMarks(w, h, fine);
  keepDrifting();
  $('altitude-out').textContent = nav.grounded ? 'Ground' : `${(+(nav.height * FT).toPrecision(2)).toLocaleString()} ft`;
  altitude.value = String(nav.level);
  $('needle').style.transform = `rotate(${-nav.heading}deg)`;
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
  if (ground && !nav.grounded) drawNames(g, w, h, ground);
}

/** Names of towns on the ground, the biggest first, as many as fit without crowding. */
function drawNames(g: CanvasRenderingContext2D, w: number, h: number, map: Ground) {
  const [x, y, sin, cos] = frame(map, nav), taken: [number, number, number][] = [], sight = Math.min(130, Math.sqrt(nav.height / CURVE)), v = new THREE.Vector3();
  g.font = '12px system-ui';
  for (const p of map.places) {
    const dx = p.east - x, dy = p.north - y, away = Math.hypot(dx, dy);
    if (away > (p.rank < 40 ? sight : 20)) continue; // villages only close by
    const below = nav.height / away + away * CURVE - 2 * Math.sqrt(nav.height * CURVE);
    if (below < 45 * ((camera.fov * RAD) / h)) continue; // the compass bearings are there
    v.set(dx * cos - dy * sin, -nav.height - away * away * CURVE, -(dy * cos + dx * sin));
    if (v.clone().applyMatrix4(camera.matrixWorldInverse).z > -0.05) continue;
    v.project(camera);
    const px = ((v.x + 1) / 2) * w, py = ((1 - v.y) / 2) * h, half = g.measureText(p.name).width / 2;
    if (px < -half || px > w + half || py < 0 || py > h || taken.some(([a, b, c]) => Math.abs(a - px) < c + half + 28 && Math.abs(b - py) < 34)) continue;
    taken.push([px, py, half]);
    g.globalAlpha = 0.5 + 0.35 * (1 - away / sight);
    g.beginPath(); g.arc(px, py, 1.8, 0, 7); g.fill();
    g.fillText(p.name, px, py - 7);
    if (taken.length >= 14) break;
  }
  g.globalAlpha = 1;
}

const moving = attachGestures(canvas, nav, {
  active: () => !national, changed: () => { $('probe').textContent = ''; adapt(); redraw(); moved(); }, degPerPx: () => camera.fov / canvas.clientHeight,
  aim: (p) => {
    const k = Math.tan((camera.fov / 2) * RAD) / (canvas.clientHeight / 2);
    return [(p.x - canvas.clientWidth / 2) * k, (canvas.clientHeight / 2 - p.y) * k];
  },
});
const altitude = $<HTMLInputElement>('altitude');
altitude.oninput = () => { nav.setLevel(+altitude.value); adapt(); redraw(); };
altitude.addEventListener('touchend', () => { if (nav.grounded) void askMotion(); });
$('compass').onclick = () => { if (looking) return; nav.faceNorth(); redraw(); };

/** Tap a storm to measure it. */
let pressed = { x: 0, y: 0 };
canvas.addEventListener('pointerdown', (e) => { pressed = { x: e.clientX, y: e.clientY }; });
canvas.onclick = (e) => {
  if (Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > 6) return; // that was a drag
  const d = new THREE.Vector3((e.offsetX / canvas.clientWidth) * 2 - 1, 1 - (e.offsetY / canvas.clientHeight) * 2, 0.5).unproject(camera).normalize();
  const hit = march(storm.layers, eye(), [d.x, d.y, -d.z], minDbz);
  $('probe').textContent = hit
    ? `${(hit.km * MI).toFixed(0)} mi away, ${(Math.round((hit.altKm * FT) / 1000) * 1000).toLocaleString()} ft up, as strong as ${hit.max.toFixed(0)} dBZ.`
      + (hit.seen < 0.5 ? ' Mostly below the radar beam, so partly a guess.' : '')
    : 'No rain there.';
};

const status = (text: string) => { $('status').textContent = text; };
/** A message that goes away by itself. */
const notice = (text: string) => { status(text); setTimeout(() => { if ($('status').textContent === text) status(''); }, 6000); };
new ResizeObserver(redraw).observe(stage);

const apart = (a: Spot, b: Spot) => Math.hypot(...toLocal(a.lat, a.lon, b.lat, b.lon));

/** Changes with every new place, so late answers about the last one are dropped. */
let id = 0;
/** Where the detailed scans are centred. They follow you, but only once you pause: each is several MB. */
let centre: Spot | null = null, wanted = '';
let shown: { motion: Motion; scanned: number; rain: boolean } | null = null;
let farTime = 0, mapTime = 0, farAsked: Spot | null = null, farChecked = 0, mapChecked = 0;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const worker = new Worker(new URL('./near.worker.ts', import.meta.url), { type: 'module' });
worker.onerror = (e) => status(`Radar failed: ${e.message}`);
worker.onmessage = ({ data }: MessageEvent<Reply>) => {
  if (data.id !== id) return;
  if ('error' in data) { wanted = ''; status(`Radar failed: ${data.error}`); return; }
  if (!national) status('');
  storm.set('near', { lat: data.lat, lon: data.lon, grid: data.volume, track: { ...data.motion, time: data.time } });
  shown = { scanned: data.scanned, rain: data.rain, motion: data.motion };
  describe(); redraw(); askFar(false);
};

const farWorker = new Worker(new URL('./far.worker.ts', import.meta.url), { type: 'module' });
farWorker.onerror = (e) => status(`Distant storms failed: ${e.message}`);
farWorker.onmessage = ({ data }: MessageEvent<FarReply>) => {
  if (data.id !== id) return;
  storm.set('far', data.grid && { lat: data.lat, lon: data.lon, grid: data.grid, track: data.track });
  farTime = data.grid ? data.time : 0;
  describe(); redraw();
};
/** The mosaic the worker holds, and the newest one we know of. */
let farHeld = '', farLatest = '', farQueue = Promise.resolve();
/** Recut the distant storms around you; `check` also looks for a newer national mosaic. */
function askFar(check: boolean) {
  const mine = id, at = { lat: nav.lat, lon: nav.lon };
  if (check) farChecked = Date.now();
  farAsked = at;
  farQueue = farQueue.then(async () => {
    if (mine !== id) return;
    try {
      if (check || !farLatest) farLatest = await latestStamp() ?? farLatest;
      const stamp = farLatest;
      if (!stamp) throw new Error('The national mosaic has no recent data');
      if (stamp !== farHeld) {
        const levels = await Promise.all(HEIGHTS.map((h) => run('layer', { url: layerUrl(product(h), stamp) })));
        farWorker.postMessage({ levels, time: timeOf(stamp) } satisfies Mosaic, levels.map((l) => l.buffer));
        farHeld = stamp;
      }
      if (mine !== id) return;
      farWorker.postMessage({ id, ...at, motion: shown?.motion ?? { east: 0, north: 0 }, time: Date.now() } satisfies FarJob);
    } catch (e) {
      if (mine === id) { farChecked = 0; farAsked = null; status(`Distant storms failed: ${message(e)}`); }
    }
  });
}

/** The panel at the top: where you are, how old the picture is, and which way storms are going. */
function describe() {
  const age = (t: number) => { const m = Math.max(0, Math.round((Date.now() - t) / 60e3)); return m < 1 ? 'Under a minute old' : `${m} min old`; };
  if (national) {
    $('title').textContent = 'Tap a place to see it in 3D';
    $('facts').textContent = mapTime ? age(mapTime) : '';
    return;
  }
  $('title').textContent = title;
  if (!shown) { $('facts').textContent = farTime ? age(farTime) : ''; return; }
  const { east, north } = shown.motion, mph = Math.hypot(east, north) * 3600 * MI;
  const toward = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round((Math.atan2(east, north) / RAD + 360) / 45) % 8];
  $('facts').textContent = `${age(shown.scanned)} · ` + (!shown.rain ? 'No rain within about 55 miles' : mph > 1 ? `Storms moving ${toward} at ${mph.toFixed(0)} mph` : 'Storms barely moving');
}

const map = new NationMap($<HTMLCanvasElement>('map'), (at, covered) => {
  const [station] = near(at.lat, at.lon);
  if (!covered && !station) { notice('No US weather radar covers that spot.'); return; }
  void go(at, station ? `Near ${station.name}` : 'Chosen place');
});
const FAR_EVERY = 5 * 60e3, MAP_EVERY = 2 * 60e3;
const HOME = 'Your location';
let title = '';
async function askNation() {
  mapChecked = Date.now();
  if (!mapTime) status('Loading the national map…');
  try {
    const stamp = await latestComposite();
    if (!stamp) throw new Error('there is no recent data');
    if (timeOf(stamp) !== mapTime) { map.set(await run('nation', { url: layerUrl(COMPOSITE, stamp) })); mapTime = timeOf(stamp); }
    if (national) { status(''); describe(); }
  } catch (e) {
    mapChecked = 0;
    if (national) status(`National map failed: ${message(e)}`);
  }
}
/** Switch between the national map and the 3D view, optionally closing in on a place. */
function setNation(next: boolean, to?: Spot) {
  if (next) map.here = centre && { lat: nav.lat, lon: nav.lon };
  national = next;
  document.body.classList.toggle('national', next);
  const button = $('nation'), label = !next ? 'National map' : centre ? 'Back to 3D' : 'National map, showing now';
  button.classList.toggle('on', next); button.ariaLabel = button.title = label;
  $('probe').textContent = '';
  status('');
  if (next) { map.show(); if (Date.now() - mapChecked > MAP_EVERY) void askNation(); } else map.hide(to);
  adapt(); describe();
}
$('nation').onclick = () => {
  if (!national) setNation(true);
  else if (centre) { setNation(false); redraw(); void refresh(); }
};

/** Show a place in 3D, and keep its scans up to date. */
async function go(at: Spot, name: string, land = false) {
  ++id;
  stop.abort(); stop = new AbortController(); // skip downloads for the last place
  shown = null; wanted = ''; farTime = 0;
  origin = centre = { ...at };
  storm.set('near', null); storm.set('far', null);
  nav.visit(at.lat, at.lon);
  if (land) nav.setLevel(0);
  if (ground && apart(ground, nav) > 300) storm.setMap(ground = null);
  if (!groundAsked || apart(groundAsked, at) > 25) void askGround(at);
  title = name;
  setNation(false, at);
  rename(); describe(); redraw(); status('Finding radar scans…');
  askFar(Date.now() - farChecked > FAR_EVERY);
  await refresh();
}

/** Turns of the dish the worker has or is about to get. */
const held = new Map<string, Promise<boolean>>();
let stop = new AbortController();
function hold({ key, pieces }: Cut): Promise<boolean> {
  let got = held.get(key);
  if (!got) {
    got = run('cut', { pieces }, stop.signal).then((part) => {
      worker.postMessage({ key, part } satisfies Hold, part.sweeps.map((s) => s.dbz.buffer as ArrayBuffer));
      return true;
    }, () => { held.delete(key); return false; });
    held.set(key, got);
  }
  return got;
}
/** Fetch what is missing, then build the storms. */
async function send(radars: Cut[][], time: number) {
  const mine = id, at = centre!, all = radars.flat(), key = `${all.map((c) => c.key)} ${at.lat} ${at.lon}`;
  if (key === wanted) return;
  wanted = key;
  let done = 0;
  const got = await Promise.all(all.map(async (c) => {
    const ok = await hold(c);
    if (mine === id && !shown && !national) status(`Loading radar scans… ${Math.round((++done / all.length) * 100)}%`);
    return ok && c.key;
  }));
  if (mine !== id || key !== wanted) return;
  const have = radars.map((cuts) => cuts.map((c) => c.key).filter((k) => got.includes(k))).filter((keys) => keys.length);
  if (got.includes(false)) wanted = ''; // try again for the rest next time
  if (!have.length) { status('Radar failed: no scans could be loaded'); return; }
  const keep = new Set(all.map((c) => c.key)), drop = [...held.keys()].filter((k) => !keep.has(k));
  for (const k of drop) held.delete(k);
  worker.postMessage({ id, radars: have, drop, ...at, time } satisfies Job);
}

let checking = false;
async function refresh() {
  if (document.hidden) return;
  if (national) { if (Date.now() - mapChecked > MAP_EVERY) void askNation(); return; }
  if (!centre || checking) return;
  const mine = id, at = centre;
  checking = true;
  try {
    if (Date.now() - farChecked > FAR_EVERY) askFar(true);
    const radars: Cut[][] = [], list = near(at.lat, at.lon);
    while (radars.length < 2 && list.length) { // the two nearest that are working
      const some = list.splice(0, 2 - radars.length);
      const cuts = await Promise.all(some.map((s) => liveCuts(s.id, (url) => run('plan', { url }))));
      for (const c of cuts) if (c?.length) radars.push(choose(c, (k) => held.has(k)));
    }
    if (mine !== id || at !== centre) return;
    if (radars.length) void send(radars, Date.now());
    else { storm.set('near', null); status(''); if (wanted !== 'none') notice('No radar is close enough for fine detail here.'); wanted = 'none'; redraw(); }
  } catch (e) {
    if (mine === id) status(`Could not check for new scans: ${message(e)}`);
  } finally {
    checking = false;
    if (mine !== id || at !== centre) void refresh(); // you moved on while we were asking
  }
}
setInterval(() => { describe(); void refresh(); }, 30e3);
document.addEventListener('visibilitychange', () => { describe(); void refresh(); });

let ground: Ground | null = null, groundAsked: Spot | null = null;
/** Name the place you picked after the nearest real town, or failing that anything near. */
function rename() {
  if (!ground || title === HOME) return;
  const [e, n] = toLocal(ground.lat, ground.lon, origin.lat, origin.lon), far = (p: Place) => Math.hypot(p.east - e, p.north - n);
  const by = (most: number, km: number) => ground!.places.filter((p) => p.rank < most && far(p) < km).sort((a, b) => far(a) - far(b))[0];
  const town = by(40, 25) ?? by(99, 40);
  if (town) title = `Near ${town.name}`;
  describe();
}
/** The map on the ground around you. */
async function askGround({ lat, lon }: Spot) {
  const at = groundAsked = { lat, lon };
  try {
    const map = await run('ground', at);
    if (at !== groundAsked) return; // you moved on
    storm.setMap(ground = map); redraw();
    rename();
  } catch (e) {
    if (at !== groundAsked) return;
    groundAsked = null;
    console.warn(e); // storms still show without it, and moving tries again
  }
}

let settle = 0;
/** Keep the radar data around you as you fly. */
function moved() {
  if (farAsked && apart(farAsked, nav) > 100) askFar(false);
  clearTimeout(settle);
  settle = window.setTimeout(() => {
    if (centre && (!groundAsked || apart(groundAsked, nav) > 45)) void askGround(nav);
    if (!centre || apart(centre, nav) < 45) return;
    centre = { lat: nav.lat, lon: nav.lon };
    void refresh();
  }, 1500);
}

/** Find where you are and go there. */
async function goHome() {
  const mine = id; // dropped if you go somewhere else meanwhile
  status('Finding your location…');
  try {
    if (!isSecureContext || !navigator.geolocation) throw new Error('Your location needs a secure (https) page. Pick a place on the map instead.');
    const { latitude: lat, longitude: lon } = await new Promise<GeolocationCoordinates>((found, failed) =>
      navigator.geolocation.getCurrentPosition((p) => found(p.coords), () => failed(new Error('Your location is not available. Pick a place on the map instead.')), { timeout: 15e3, maximumAge: 300e3 }));
    if (mine !== id) return;
    if (!near(lat, lon).length) throw new Error('There is no US weather radar near you. Pick a place on the map instead.');
    home = { lat, lon };
    void go(home, HOME, handheld);
  } catch (e) {
    if (mine === id) notice(message(e));
  }
}
$('here').onclick = () => { void askMotion(); void goHome(); };

/** iOS asks only straight from a tap, so this must be called from one. */
async function askMotion() {
  if (!handheld || motion || !isSecureContext) return;
  motion = await orientation.allowed();
  if (!motion) notice('Motion access is off, so drag to look around.');
  adapt();
}
/** Turn the phone's motion and camera on or off to suit where you are. */
function adapt() {
  const look = !!motion && !national && !!centre && nav.grounded, film = look && lens !== false && !!home && apart(nav, home) < 1;
  if (look !== looking) {
    looking = look;
    if (look) {
      orientation.setPlace(nav.lat, nav.lon); orientation.start();
      setTimeout(() => { if (looking && !orientation.screen()) { motion = false; adapt(); } }, 3000); // no compass: drag instead
    } else orientation.stop();
  }
  if (film === (filming || starting)) return;
  if (film) {
    starting = true; sky.hidden = false;
    phone.start().then((showing) => { if (showing) { lens = filming = true; starting = false; redraw(); } },
      () => { if (starting) { lens = false; stopFilming(); } });
  } else stopFilming();
}
/** The camera has been asked for but is not showing yet. */
let starting = false;
function stopFilming() { starting = filming = false; phone.stop(); sky.hidden = true; redraw(); }
document.addEventListener('visibilitychange', () => { if (!document.hidden && filming) phone.resume().catch(stopFilming); });

$('ramp').style.background = rampCss();
const slider = (id: string, set: (v: number) => string) => {
  const el = $<HTMLInputElement>(id), show = () => { $(`${id}-out`).textContent = set(+el.value); redraw(); };
  el.addEventListener('input', show); show();
};
slider('min', (v) => { minDbz = v; map.setMin(v); return `${v} dBZ`; });
slider('opacity', (v) => { strength = v / 100; return `${v}%`; });
for (const sheet of document.querySelectorAll('dialog')) {
  $(`${sheet.id}-open`).onclick = () => sheet.showModal();
  sheet.onclick = (e) => { if (e.target === sheet || (e.target as Element).closest('.close')) sheet.close(); }; // the backdrop counts as the sheet itself
}

setNation(true);
