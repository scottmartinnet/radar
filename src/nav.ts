import { RAD } from './geo';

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
/** How far the view may stray from the middle of the radar grid, km. */
const REACH = 110;

/** Where you are and which way you face. Distances are km from the scene's origin. */
export class Nav {
  east = 0; north = 0; level = sliderAt(START_KM); heading: number;
  /** Tilt you added on top of the automatic one. */
  tilt = 0;
  constructor(heading: number) { this.heading = heading; }

  get height() { return heightAt(this.level); }
  get grounded() { return this.level <= SNAP; }
  /** Looks down from high up, levels off on the way down, and looks slightly up from the ground. */
  get pitch() { return clamp(15 - 53 * this.level ** 1.5 + this.tilt, -89, 89); }

  setLevel(v: number) { this.level = clamp(v, 0, 1); }
  climb(dv: number) { this.setLevel(this.level + dv); }
  turn(deg: number) { this.heading = (((this.heading + deg) % 360) + 360) % 360; }
  lean(deg: number) { const p = this.pitch; this.tilt += clamp(p + deg, -89, 89) - p; }
  /** Move across the ground relative to the way you face. */
  move(right: number, forward: number) {
    const s = Math.sin(this.heading * RAD), c = Math.cos(this.heading * RAD);
    this.east = clamp(this.east + right * c + forward * s, -REACH, REACH);
    this.north = clamp(this.north - right * s + forward * c, -REACH, REACH);
  }
  /** Back to the starting view, over the origin. */
  reset(heading: number) { this.east = this.north = this.tilt = 0; this.level = sliderAt(START_KM); this.heading = heading; }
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
