import { RAD, fromLocal } from './geo';

export const MAX_KM = 30.48; // 100,000 ft
export const EYE_KM = 0.002;
const START_KM = 18.288; // 60,000 ft
const CURVE = 5;
/** Below this slider position you are standing on the ground. */
const SNAP = 0.012;

/** Slider position (0-1) to height above ground; finer control lower down. */
export const heightAt = (v: number) => (v <= SNAP ? EYE_KM : EYE_KM + (MAX_KM - EYE_KM) * (Math.exp(CURVE * v) - 1) / (Math.exp(CURVE) - 1));
export const sliderAt = (km: number) => Math.log(1 + ((km - EYE_KM) / (MAX_KM - EYE_KM)) * (Math.exp(CURVE) - 1)) / CURVE;

const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

/** Where you are and which way you face. */
export class Nav {
  level = sliderAt(START_KM);
  /** Tilt you added on top of the automatic one. */
  tilt = 0;
  /** A picked place, kept in the middle of the view until you move away; you land on it. */
  private over: { lat: number; lon: number } | null = null;
  constructor(public lat: number, public lon: number, public heading: number) {}

  get height() { return heightAt(this.level); }
  /** Still at the place picked, not wandered off. */
  get anchored() { return !!this.over; }
  get grounded() { return this.level <= SNAP; }
  /** Looks down from high up, levels off on the way down, and looks slightly up from the ground. */
  get pitch() { return clamp(15 - 53 * this.level ** 1.5 + this.tilt, -89, 89); }

  setLevel(v: number) {
    this.level = clamp(v, 0, 1);
    if (!this.over) return;
    const back = this.grounded ? 0 : Math.min(40, this.height * 1.73); // puts it 30 degrees below the horizon
    [this.lat, this.lon] = fromLocal(this.over.lat, this.over.lon, 0, -back);
  }
  climb(dv: number) { this.setLevel(this.level + dv); }
  turn(deg: number) { this.heading = (((this.heading + deg) % 360) + 360) % 360; }
  lean(deg: number) { const p = this.pitch; this.tilt += clamp(p + deg, -89, 89) - p; }
  /** Move across the ground relative to the way you face. */
  move(right: number, forward: number) {
    this.over = null;
    const s = Math.sin(this.heading * RAD), c = Math.cos(this.heading * RAD);
    const [lat, lon] = fromLocal(this.lat, this.lon, right * c + forward * s, forward * c - right * s);
    this.turn((lon - this.lon) * Math.sin(lat * RAD)); // north itself turns as you cross meridians
    this.lat = clamp(lat, 10, 72); this.lon = lon;
  }
  /** The starting view of a new place, from the south. */
  visit(lat: number, lon: number) { this.over = { lat, lon }; this.tilt = this.heading = 0; this.setLevel(sliderAt(START_KM)); }
  /** Face a direction exactly. */
  face(heading: number, pitch: number) { this.heading = heading; this.lean(pitch - this.pitch); }
  faceNorth() { this.heading = 0; this.tilt = 0; }

  /**
   * Drag the ground from one screen point to another. Points are angles-of-view: right and up over distance.
   * The ground stays under the finger; near the horizon, where that would fling you away, movement is capped.
   */
  drag(from: [number, number], to: [number, number]) {
    const a = this.onGround(from), b = this.onGround(to);
    if (a && b) this.move(a[0] - b[0], a[1] - b[1]);
    else { const k = this.height * 7; this.move((from[0] - to[0]) * k, (from[1] - to[1]) * k); }
  }
  private onGround([x, y]: [number, number]): [number, number] | null {
    const s = Math.sin(this.pitch * RAD), c = Math.cos(this.pitch * RAD);
    const up = s + y * c, forward = c - y * s;
    if (up > -0.2 * Math.hypot(x, forward)) return null;
    return [(x * this.height) / -up, (forward * this.height) / -up];
  }
}
