import geomagnetism from 'geomagnetism';
import { DEG, angleBetween, axisAngle, azAltFromDir, fromDeviceEuler, mul, rotate, slerp, type Quat, type Vec3 } from './quat';

type PhoneEvent = DeviceOrientationEvent & { webkitCompassHeading?: number; webkitCompassAccuracy?: number };

/** Which way the phone points, relative to true north. Taken from sunshine; hides the iOS and Android differences. */
export class Orientation {
  /** Device to magnetic-north world. */
  private device: Quat | null = null;
  /** iOS measures turns from an arbitrary start: the angle from there to magnetic north, as sine and cosine. */
  private offset: { s: number; c: number } | null = null;
  private declination = 0; // degrees, east positive
  private absolute = false;
  private drawn: Quat | null = null;

  /** `changed` is called when the phone has turned enough to see. */
  constructor(private changed: () => void) {}

  /** iOS allows this only straight from a tap. */
  async allowed(): Promise<boolean> {
    const D = window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> } | undefined;
    if (!D) return false;
    try { return D.requestPermission ? (await D.requestPermission()) === 'granted' : true; } catch { return false; }
  }

  start() {
    window.addEventListener('deviceorientationabsolute' as 'deviceorientation', this.onAbsolute);
    window.addEventListener('deviceorientation', this.onEvent);
  }
  stop() {
    window.removeEventListener('deviceorientationabsolute' as 'deviceorientation', this.onAbsolute);
    window.removeEventListener('deviceorientation', this.onEvent);
    this.device = this.offset = this.drawn = null; this.absolute = false;
  }

  /** Compasses point to magnetic north, which is up to 20° from true north in the US. */
  setPlace(lat: number, lon: number) {
    try { this.declination = geomagnetism.model(new Date(), { allowOutOfBoundsModel: true }).point([lat, lon]).decl; } catch { this.declination = 0; }
  }

  /** Screen (x right, y up, z toward you) to world (x east, y north, z up), or null until the sensors have answered. */
  screen(): Quat | null {
    if (!this.device) return null;
    return mul(mul(axisAngle([0, 0, 1], -this.declination * DEG), this.device), axisAngle([0, 0, 1], -(screen.orientation?.angle ?? 0) * DEG));
  }

  private onAbsolute = (e: PhoneEvent) => {
    if (e.alpha == null || e.beta == null || e.gamma == null) return;
    this.absolute = true;
    this.update(fromDeviceEuler(e.alpha, e.beta, e.gamma));
  };
  private onEvent = (e: PhoneEvent) => {
    if (e.alpha == null || e.beta == null || e.gamma == null) return;
    const q = fromDeviceEuler(e.alpha, e.beta, e.gamma);
    if (typeof e.webkitCompassHeading === 'number') {
      if ((e.webkitCompassAccuracy ?? 0) >= 0) this.updateOffset(q, e.webkitCompassHeading);
      if (this.offset) this.update(mul(axisAngle([0, 0, 1], Math.atan2(this.offset.s, this.offset.c)), q));
    } else if (e.absolute && !this.absolute) this.update(q);
  };
  private update(q: Quat) {
    this.device = this.device ? slerp(this.device, q, 0.5) : q;
    if (this.drawn && angleBetween(this.drawn, this.device) < 0.05 * DEG) return;
    this.drawn = this.device;
    this.changed();
  }
  private updateOffset(q: Quat, heading: number) {
    // What iOS reports the heading of: the camera's direction when held up, the phone's top when flat.
    const cam = rotate(q, [0, 0, -1]), v: Vec3 = Math.abs(cam[2]) < 0.75 ? cam : rotate(q, [0, 1, 0]);
    if (Math.hypot(v[0], v[1]) < 0.3) return;
    const theta = (azAltFromDir(v).az - heading) * DEG, k = this.offset ? 0.05 : 1, was = this.offset ?? { s: 0, c: 0 };
    this.offset = { s: was.s + (Math.sin(theta) - was.s) * k, c: was.c + (Math.cos(theta) - was.c) * k };
  }
}
