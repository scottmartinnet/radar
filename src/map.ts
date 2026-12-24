import { geoPath } from 'd3-geo';
import { select } from 'd3-selection';
import { zoom, zoomIdentity, type ZoomTransform } from 'd3-zoom';
import { mesh } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import atlas from 'us-atlas/states-10m.json';
import { tileX, tileY } from './ground';
import { MAP_H, MAP_W, byteDbz, projection } from './nation';
import { run } from './pool';
import { zoomFor, type Town } from './sheet';
import { rampStrip } from './volume';

const LAND = [44, 54, 58], WATER = '#1d2937';
/** How many tiles to remember. */
const KEEP = 240;
const OUTSIDE = new Set(['02', '15', '60', '66', '69', '72', '78']); // Alaska, Hawaii and the territories

interface Drawn { towns: Town[]; water: Path2D; borders: Path2D; roads: Path2D }

export interface Spot { lat: number; lon: number }

/** The lower 48 from above: drag and zoom, click a place to pick it. */
export class NationMap {
  /** Where the 3D view is, if anywhere. */
  here: Spot | null = null;
  private minDbz = 20;
  private rain: Uint8Array | null = null;
  private picture = document.createElement('canvas');
  /** State borders that come with the app, for until the tiles arrive. */
  private lines: Path2D;
  /** Map tiles by zoom, x and y; null while loading. */
  private sheets = new Map<string, Drawn | null>();
  private sheetsShown: Drawn[] = [];
  /** The last finished picture, and the last one of the whole country, with the views they show. */
  private crisp = { canvas: document.createElement('canvas'), view: zoomIdentity };
  private whole = { canvas: document.createElement('canvas'), view: zoomIdentity };
  /** The finished picture is out of date. */
  private stale = true;
  private movedAt = 0;
  private settling = 0;
  private view: ZoomTransform = zoomIdentity;
  private fitted = 0;
  private queued = false;
  private leaving = 0;
  private zoomer = zoom<HTMLCanvasElement, unknown>().translateExtent([[0, 0], [MAP_W, MAP_H]]).clickDistance(4);

  constructor(private el: HTMLCanvasElement, pick: (at: Spot, covered: boolean) => void) {
    const topo = atlas as unknown as Topology<{ states: GeometryCollection }>;
    const states = { ...topo.objects.states, geometries: topo.objects.states.geometries.filter((g) => !OUTSIDE.has(String(g.id))) };
    this.lines = new Path2D(geoPath(projection)(mesh(topo, states)) ?? '');
    this.picture.width = MAP_W; this.picture.height = MAP_H;
    this.zoomer.on('zoom', (e: { transform: ZoomTransform }) => { this.view = e.transform; this.movedAt = performance.now(); this.change(); });
    select(el).call(this.zoomer).on('dblclick.zoom', null);
    el.addEventListener('click', (e) => {
      const p = this.view.invert([e.offsetX, e.offsetY]), at = projection.invert!(p);
      if (at) pick({ lat: at[1], lon: at[0] }, !!this.rain?.[Math.floor(p[1]) * MAP_W + Math.floor(p[0])]);
    });
    new ResizeObserver(() => this.fit()).observe(el);
  }

  set(rain: Uint8Array) { this.rain = rain; this.paint(); }
  setMin(dbz: number) { if (dbz !== this.minDbz) { this.minDbz = dbz; this.paint(); } }

  show() {
    cancelAnimationFrame(this.leaving); this.leaving = 0;
    this.el.hidden = false; this.el.style.opacity = ''; this.el.style.pointerEvents = '';
    this.fit();
  }
  /** Go away, closing in on a place first if one is given. */
  hide(to?: Spot) {
    if (this.el.hidden) return;
    cancelAnimationFrame(this.leaving); this.leaving = 0;
    if (!to || matchMedia('(prefers-reduced-motion: reduce)').matches) { this.el.hidden = true; return; }
    this.el.style.pointerEvents = 'none';
    const from = this.view, p = projection([to.lon, to.lat])!, [x, y] = from.apply(p), t0 = performance.now();
    const mid = [this.el.clientWidth / 2, this.el.clientHeight / 2], k = Math.max(from.k * 2, 5);
    const step = (now: number) => {
      const t = Math.max(0, Math.min(1, (now - t0) / 1100)), s = t * t * (3 - 2 * t), scale = from.k * (k / from.k) ** s;
      this.stale = true;
      this.view = zoomIdentity.translate(x + (mid[0] - x) * s - p[0] * scale, y + (mid[1] - y) * s - p[1] * scale).scale(scale);
      this.el.style.opacity = String(Math.min(1, (1 - t) * 2.5));
      this.draw();
      if (t < 1) this.leaving = requestAnimationFrame(step);
      else { this.leaving = 0; this.el.hidden = true; this.view = from; }
    };
    this.leaving = requestAnimationFrame(step);
  }

  private fit() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    const k = Math.min(w / MAP_W, h / MAP_H), whole = !this.fitted || this.view.k <= this.fitted * 1.001;
    this.fitted = k;
    this.zoomer.extent([[0, 0], [w, h]]).scaleExtent([k, 6]);
    if (whole) select(this.el).call(this.zoomer.transform, zoomIdentity.translate((w - k * MAP_W) / 2, (h - k * MAP_H) / 2).scale(k));
    else select(this.el).call(this.zoomer.scaleBy, 1); // keeps the view within bounds
    this.movedAt = 0; this.change();
  }
  private change() { this.stale = true; this.redraw(); }
  redraw() { if (!this.queued) { this.queued = true; requestAnimationFrame(() => { this.queued = false; this.draw(); }); } }

  private paint() {
    if (!this.rain) return;
    const g = this.picture.getContext('2d')!, img = g.createImageData(MAP_W, MAP_H), px = new Uint32Array(img.data.buffer), strip = rampStrip();
    const table = new Uint32Array(256), bytes = new Uint8Array(table.buffer);
    for (let b = 1; b < 256; b++) { // out of radar range looks the same as dry
      const d = byteDbz(b), c = strip.colour(d), a = Math.max(0, Math.min(1, (d - this.minDbz + 1) / 2));
      bytes.set([...c, Math.round(255 * a)], b * 4);
    }
    for (let i = 0; i < px.length; i++) px[i] = table[this.rain[i]];
    g.putImageData(img, 0, 0);
    this.change();
  }

  /** Tiles in view at the zoom that suits it. */
  private inView(w: number, h: number): { z: number; tiles: [number, number][] } {
    const z = zoomFor(this.view.k), seen = new Map<number, [number, number]>(), step = 60;
    for (let y = 0; y < h + step; y += step) for (let x = 0; x < w + step; x += step) {
      const [lon, lat] = projection.invert!(this.view.invert([Math.min(x, w), Math.min(y, h)]))!;
      if (!(lat > -20 && lat < 80 && lon > -179 && lon < -10)) continue; // the projection comes apart far from the US
      const t: [number, number] = [Math.floor(tileX(lon, z)), Math.floor(tileY(lat, z))];
      seen.set(t[0] * 1024 + t[1], t);
    }
    return { z, tiles: [...seen.values()] };
  }
  private ask(z: number, tiles: [number, number][]) {
    for (const [x, y] of tiles) {
      const key = `${z}/${x}/${y}`;
      if (this.sheets.has(key)) continue;
      this.sheets.set(key, null);
      run('sheet', { z, x, y }).then((s) => {
        this.sheets.set(key, { towns: s.towns, water: trace(s.water), borders: trace(s.borders), roads: trace(s.roads) });
        this.change();
      }, () => this.sheets.delete(key)); // asked for again when the map next moves
    }
  }
  /** The finest loaded tiles that fill the view. */
  private ready({ z, tiles }: ReturnType<NationMap['inView']>): Drawn[] {
    for (let up = 0; up < z; up++) {
      const keys = new Set(tiles.map(([x, y]) => `${z - up}/${x >> up}/${y >> up}`)), have = [...keys].map((k) => this.sheets.get(k));
      if (!have.length || !have.every((s) => s)) continue;
      for (const k of keys) { const s = this.sheets.get(k)!; this.sheets.delete(k); this.sheets.set(k, s); } // most recently used last
      for (const [k, s] of this.sheets) { if (this.sheets.size <= KEEP) break; if (s && !keys.has(k)) this.sheets.delete(k); }
      return have as Drawn[];
    }
    return [];
  }

  /** Town names, the biggest first, as many as fit without crowding. */
  private name(g: CanvasRenderingContext2D, towns: Town[], alpha: number, w: number, h: number) {
    const taken: [number, number, number][] = [];
    g.save();
    g.globalAlpha = alpha; g.font = '12px system-ui'; g.textAlign = 'center'; g.fillStyle = '#fff'; g.strokeStyle = '#10151bcc'; g.lineWidth = 3; g.lineJoin = 'round';
    for (const t of towns.sort((a, b) => a.rank - b.rank)) {
      const [x, y] = this.view.apply([t.x, t.y]);
      if (x < 0 || y < 0 || x > w || y > h) continue;
      const half = g.measureText(t.name).width / 2;
      if (taken.some(([a, b, c]) => Math.abs(a - x) < c + half + 30 && Math.abs(b - y) < 40)) continue;
      taken.push([x, y, half]);
      g.beginPath(); g.arc(x, y, 2, 0, 7); g.stroke(); g.fill();
      g.strokeText(t.name, x, y - 7); g.fillText(t.name, x, y - 7);
    }
    g.restore();
  }

  /** Draw rain, land, water and lines for the current view, off screen. It is too slow to do on every frame of a drag. */
  private render(w: number, h: number, ratio: number) {
    const { view, crisp: { canvas } } = this, g = canvas.getContext('2d')!, want = this.inView(w, h);
    this.sheetsShown = this.ready(want);
    this.ask(want.z, want.tiles);
    canvas.width = w * ratio; canvas.height = h * ratio;
    g.scale(ratio, ratio); g.fillStyle = `rgb(${LAND})`; g.fillRect(0, 0, w, h);
    g.translate(view.x, view.y); g.scale(view.k, view.k);
    g.imageSmoothingQuality = 'high';
    g.fillStyle = WATER;
    for (const s of this.sheetsShown) g.fill(s.water);
    if (this.rain) g.drawImage(this.picture, 0, 0);
    g.lineWidth = 1 / view.k;
    const near = closeness(view.k);
    if (near) { g.strokeStyle = `rgba(230, 204, 148, ${0.5 * near})`; for (const s of this.sheetsShown) g.stroke(s.roads); }
    g.strokeStyle = '#c5d0d890';
    if (this.sheetsShown.length) for (const s of this.sheetsShown) g.stroke(s.borders); else g.stroke(this.lines);
    this.crisp.view = view;
    if (view.k <= this.fitted * 1.001) {
      this.whole.canvas.width = canvas.width; this.whole.canvas.height = canvas.height;
      this.whole.canvas.getContext('2d')!.drawImage(canvas, 0, 0); this.whole.view = view;
    }
  }

  private draw() {
    const { el, view } = this, w = el.clientWidth, h = el.clientHeight, ratio = Math.min(devicePixelRatio, 2);
    if (el.hidden || !w) return;
    if (el.width !== Math.round(w * ratio) || el.height !== Math.round(h * ratio)) { el.width = Math.round(w * ratio); el.height = Math.round(h * ratio); }
    const wait = this.leaving ? Infinity : this.movedAt + 120 - performance.now();
    if (this.stale && wait <= 0) { this.stale = false; this.render(w, h, ratio); }
    else if (this.stale && wait < Infinity) { clearTimeout(this.settling); this.settling = window.setTimeout(() => this.redraw(), wait); }
    const g = el.getContext('2d')!;
    g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = `rgb(${LAND})`; g.fillRect(0, 0, el.width, el.height);
    // Until the view settles, move the last pictures: the whole country fills in around the sharp one.
    for (const { canvas, view: was } of this.crisp.view === view ? [this.crisp] : [this.whole, this.crisp]) {
      if (!canvas.width) continue;
      const s = view.k / was.k;
      g.drawImage(canvas, (view.x - was.x * s) * ratio, (view.y - was.y * s) * ratio, canvas.width * s, canvas.height * s);
    }
    g.scale(ratio, ratio);
    const near = closeness(view.k);
    if (near) this.name(g, this.sheetsShown.flatMap((s) => s.towns), near, w, h);
    if (this.here) {
      const [x, y] = view.apply(projection([this.here.lon, this.here.lat])!);
      g.beginPath(); g.arc(x, y, 8, 0, 7); g.strokeStyle = '#10151b'; g.lineWidth = 5; g.stroke(); g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke();
    }
  }
}

/** How far highways and town names have faded in (0-1); over the whole country they would only clutter. */
const closeness = (k: number) => Math.max(0, Math.min(1, (k - 0.7) / 0.8));

/** Lines or areas from coordinate pairs, with NaN between them. */
function trace(at: Float32Array): Path2D {
  const path = new Path2D();
  let start = true;
  for (let i = 0; i < at.length; i += 2) {
    if (Number.isNaN(at[i])) { start = true; continue; }
    if (start) path.moveTo(at[i], at[i + 1]); else path.lineTo(at[i], at[i + 1]);
    start = false;
  }
  return path;
}
