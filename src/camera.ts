/** Field of view along the picture's long side for a typical phone's main camera, degrees. */
const LONG_FOV = 65;

/** The rear camera. Its picture fills the screen, cropped to fit. */
export class PhoneCamera {
  private stream: MediaStream | null = null;
  /** Counts starts and stops, so an answer that comes too late is dropped. */
  private turn = 0;
  constructor(private video: HTMLVideoElement) {}

  /** True once the picture is showing; false if stopped or restarted meanwhile. */
  async start(): Promise<boolean> {
    const mine = ++this.turn;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
    if (mine !== this.turn) { for (const t of stream.getTracks()) t.stop(); return false; }
    this.stream = stream;
    const track = stream.getVideoTracks()[0];
    // Hold the zoom at 1x where possible, so the phone does not switch lenses.
    const zoom = (track.getCapabilities?.() as { zoom?: { min: number; max: number } } | undefined)?.zoom;
    if (zoom) await track.applyConstraints({ advanced: [{ zoom: Math.max(zoom.min, Math.min(zoom.max, 1)) } as MediaTrackConstraintSet] }).catch(() => {});
    if (mine !== this.turn) return false;
    this.video.srcObject = stream;
    await this.video.play();
    return mine === this.turn;
  }
  stop() {
    this.turn++;
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = this.video.srcObject = null;
  }
  /** The phone may stop the camera while the page is in the background. */
  async resume() {
    if (!this.stream) return;
    if (this.stream.getVideoTracks()[0]?.readyState !== 'live') await this.start();
    else if (this.video.paused) await this.video.play();
  }
  /** Vertical field of view of the part on screen, degrees; null until there is a picture. */
  fov(width: number, height: number): number | null {
    return this.video.videoWidth ? coverFov(this.video.videoWidth, this.video.videoHeight, width, height) : null;
  }
}

/** Vertical field of view of a picture enlarged to cover a screen. */
export function coverFov(w: number, h: number, width: number, height: number): number {
  const focal = Math.max(w, h) / 2 / Math.tan((LONG_FOV * Math.PI) / 360), scale = Math.max(width / w, height / h);
  return (2 * Math.atan(height / scale / 2 / focal) * 180) / Math.PI;
}
