import { geoPath } from 'd3-geo';
import { select } from 'd3-selection';
import { zoom, zoomIdentity, type ZoomTransform } from 'd3-zoom';
import { mesh } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import atlas from 'us-atlas/states-10m.json';
import { MAP_H, MAP_W, byteDbz, projection } from './nation';
import { rampStrip } from './volume';

/** Largest first: when labels would collide, the bigger city wins. */
const CITIES: [string, number, number][] = [
  ['New York', 40.71, -74.01], ['Los Angeles', 34.05, -118.24], ['Chicago', 41.88, -87.63], ['Dallas', 32.78, -96.8], ['Houston', 29.76, -95.37],
  ['Washington', 38.9, -77.04], ['Atlanta', 33.75, -84.39], ['Miami', 25.76, -80.19], ['Phoenix', 33.45, -112.07], ['Boston', 42.36, -71.06],
  ['San Francisco', 37.77, -122.42], ['Detroit', 42.33, -83.05], ['Seattle', 47.61, -122.33], ['Minneapolis', 44.98, -93.27], ['Denver', 39.74, -104.99],
  ['St. Louis', 38.63, -90.2], ['Orlando', 28.54, -81.38], ['Charlotte', 35.23, -80.84], ['San Antonio', 29.42, -98.49], ['Portland', 45.52, -122.68],
  ['Pittsburgh', 40.44, -79.99], ['Las Vegas', 36.17, -115.14], ['Cincinnati', 39.1, -84.51], ['Kansas City', 39.1, -94.58], ['Columbus', 39.96, -83],
  ['Nashville', 36.16, -86.78], ['Salt Lake City', 40.76, -111.89], ['Memphis', 35.15, -90.05], ['Oklahoma City', 35.47, -97.52], ['New Orleans', 29.95, -90.07],
  ['Buffalo', 42.89, -78.88], ['Albuquerque', 35.08, -106.65], ['Omaha', 41.26, -95.93], ['El Paso', 31.76, -106.49], ['Boise', 43.62, -116.2],
  ['Little Rock', 34.75, -92.29], ['Spokane', 47.66, -117.43], ['Des Moines', 41.59, -93.62], ['Jackson', 32.3, -90.18], ['Sioux Falls', 43.55, -96.73],
  ['Portland', 43.66, -70.26], ['Amarillo', 35.22, -101.83], ['Fargo', 46.88, -96.79], ['Billings', 45.78, -108.5], ['Rapid City', 44.08, -103.23], ['Bismarck', 46.81, -100.78],
];
const LAND = [44, 54, 58];
const OUTSIDE = new Set(['02', '15', '60', '66', '69', '72', '78']); // Alaska, Hawaii and the territories

export interface Spot { lat: number; lon: number }

/** The lower 48 from above: drag and zoom, click a place to pick it. */
export class NationMap {
  /** Where the 3D view is, if anywhere. */
  here: Spot | null = null;
  private minDbz = 20;
  private rain: Uint8Array | null = null;
  private picture = document.createElement('canvas');
  private lines: Path2D;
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
    this.zoomer.on('zoom', (e: { transform: ZoomTransform }) => { this.view = e.transform; this.redraw(); });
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
    cancelAnimationFrame(this.leaving);
    this.el.hidden = false; this.el.style.opacity = ''; this.el.style.pointerEvents = '';
    this.fit();
  }
  /** Go away, closing in on a place first if one is given. */
  hide(to?: Spot) {
    if (this.el.hidden) return;
    cancelAnimationFrame(this.leaving);
    if (!to || matchMedia('(prefers-reduced-motion: reduce)').matches) { this.el.hidden = true; return; }
    this.el.style.pointerEvents = 'none';
    const from = this.view, p = projection([to.lon, to.lat])!, [x, y] = from.apply(p), t0 = performance.now();
    const mid = [this.el.clientWidth / 2, this.el.clientHeight / 2], k = Math.max(from.k * 2, 5);
    const step = (now: number) => {
      const t = Math.max(0, Math.min(1, (now - t0) / 1100)), s = t * t * (3 - 2 * t), scale = from.k * (k / from.k) ** s;
      this.view = zoomIdentity.translate(x + (mid[0] - x) * s - p[0] * scale, y + (mid[1] - y) * s - p[1] * scale).scale(scale);
      this.el.style.opacity = String(Math.min(1, (1 - t) * 2.5));
      this.draw();
      if (t < 1) this.leaving = requestAnimationFrame(step);
      else { this.el.hidden = true; this.view = from; }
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
    this.redraw();
  }
  redraw() { if (!this.queued) { this.queued = true; requestAnimationFrame(() => { this.queued = false; this.draw(); }); } }

  private paint() {
    if (!this.rain) return;
    const g = this.picture.getContext('2d')!, img = g.createImageData(MAP_W, MAP_H), px = new Uint32Array(img.data.buffer), strip = rampStrip();
    const table = new Uint32Array(256), bytes = new Uint8Array(table.buffer);
    bytes.set([...LAND, 255]); // out of radar range looks the same as dry
    for (let b = 1; b < 256; b++) {
      const d = byteDbz(b), c = strip.colour(d), a = Math.max(0, Math.min(1, (d - this.minDbz + 1) / 2));
      for (let q = 0; q < 3; q++) bytes[b * 4 + q] = Math.round(LAND[q] * (1 - a) + c[q] * a);
      bytes[b * 4 + 3] = 255;
    }
    for (let i = 0; i < px.length; i++) px[i] = table[this.rain[i]];
    g.putImageData(img, 0, 0);
    this.redraw();
  }

  private draw() {
    const { el, view } = this, w = el.clientWidth, h = el.clientHeight, ratio = Math.min(devicePixelRatio, 2);
    if (el.hidden || !w) return;
    if (el.width !== Math.round(w * ratio) || el.height !== Math.round(h * ratio)) { el.width = Math.round(w * ratio); el.height = Math.round(h * ratio); }
    const g = el.getContext('2d')!;
    g.setTransform(ratio, 0, 0, ratio, 0, 0); g.fillStyle = `rgb(${LAND})`; g.fillRect(0, 0, w, h);
    g.save(); g.translate(view.x, view.y); g.scale(view.k, view.k);
    g.imageSmoothingQuality = 'high';
    if (this.rain) g.drawImage(this.picture, 0, 0);
    g.strokeStyle = '#c5d0d880'; g.lineWidth = 1 / view.k; g.stroke(this.lines);
    g.restore();

    g.font = '13px system-ui'; g.textBaseline = 'middle'; g.lineJoin = 'round';
    const taken: [number, number, number, number][] = [];
    for (const [name, lat, lon] of CITIES) {
      const [x, y] = view.apply(projection([lon, lat])!), wide = g.measureText(name).width;
      const left = x < w && x + 6 + wide > w ? x - 6 - wide : x + 6; // flips over at the right edge
      const box: [number, number, number, number] = [Math.min(x, left) - 5, y - 9, Math.max(x, left + wide) + 5, y + 9];
      if (box[2] < 0 || x > w || box[3] < 0 || y > h || taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) continue;
      taken.push(box);
      g.strokeStyle = '#10151bcc'; g.lineWidth = 3; g.fillStyle = '#fff';
      g.beginPath(); g.arc(x, y, 2, 0, 7); g.stroke(); g.fill();
      g.strokeText(name, left, y); g.fillText(name, left, y);
    }
    if (this.here) {
      const [x, y] = view.apply(projection([this.here.lon, this.here.lat])!);
      g.beginPath(); g.arc(x, y, 8, 0, 7); g.strokeStyle = '#10151b'; g.lineWidth = 5; g.stroke(); g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke();
    }
  }
}
