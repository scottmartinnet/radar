import type { Nav } from './nav';

interface Point { x: number; y: number }
interface Hooks {
  /** Screen point as right and up over distance, for the current field of view. */
  aim(p: Point): [number, number];
  degPerPx(): number;
  changed(): void;
  active(): boolean;
}

/** Map-app gestures, with mouse, trackpad and keyboard equivalents. Returns whether a gesture is under way. */
export function attachGestures(el: HTMLElement, nav: Nav, hooks: Hooks): () => boolean {
  const down = new Map<number, Point>();
  let turning = false, pair: { gap: number; angle: number; y: number; kind: '' | 'tilt' | 'pinch' } | null = null;
  const at = (e: PointerEvent): Point => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const measure = () => {
    const [a, b] = [...down.values()];
    return { gap: Math.hypot(b.x - a.x, b.y - a.y), angle: Math.atan2(b.y - a.y, b.x - a.x), y: (a.y + b.y) / 2 };
  };
  const look = (dx: number, dy: number) => { const k = hooks.degPerPx(); nav.turn(-dx * k); nav.lean(dy * k); };

  el.addEventListener('pointerdown', (e) => {
    if (!hooks.active() || down.size === 2) return;
    el.setPointerCapture(e.pointerId); down.set(e.pointerId, at(e));
    turning = e.shiftKey || e.button === 2;
    pair = down.size === 2 ? { ...measure(), kind: '' } : null;
  });
  el.addEventListener('pointermove', (e) => {
    const was = down.get(e.pointerId);
    if (!was || !hooks.active()) return;
    const now = at(e);
    down.set(e.pointerId, now);
    if (!pair) {
      if (nav.grounded || turning) look(now.x - was.x, now.y - was.y);
      else nav.drag(hooks.aim(was), hooks.aim(now));
    } else {
      const m = measure();
      const twist = Math.atan2(Math.sin(m.angle - pair.angle), Math.cos(m.angle - pair.angle));
      const squeeze = Math.log(m.gap / pair.gap), slide = m.y - pair.y;
      if (!pair.kind) { // wait until it is clear which gesture this is, so tilting does not also turn or climb
        if (Math.abs(squeeze) > 0.1 || Math.abs(twist) > 0.1) pair = { ...m, kind: 'pinch' };
        else if (Math.abs(slide) > 14) pair = { ...m, kind: 'tilt' };
        return;
      }
      if (pair.kind === 'tilt') nav.lean(-slide * hooks.degPerPx() * 1.5); // up looks toward the horizon, as in map apps
      else { nav.climb(-squeeze * 0.3); nav.turn((-twist * 180) / Math.PI); }
      pair = { ...m, kind: pair.kind };
    }
    hooks.changed();
  });
  const up = (e: PointerEvent) => { if (down.delete(e.pointerId)) { pair = null; hooks.changed(); } };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('wheel', (e) => {
    if (!hooks.active()) return;
    e.preventDefault();
    nav.climb(e.deltaY * (e.ctrlKey ? 0.004 : 0.0006)); // trackpad pinch arrives as ctrl + wheel
    hooks.changed();
  }, { passive: false });

  const held = new Set<string>();
  const keys: Record<string, (s: number) => void> = {
    KeyW: (s) => nav.move(0, s * pace()), KeyS: (s) => nav.move(0, -s * pace()), KeyA: (s) => nav.move(-s * pace(), 0), KeyD: (s) => nav.move(s * pace(), 0),
    KeyQ: (s) => nav.turn(-50 * s), KeyE: (s) => nav.turn(50 * s), KeyR: (s) => nav.lean(35 * s), KeyF: (s) => nav.lean(-35 * s),
    PageUp: (s) => nav.climb(0.3 * s), PageDown: (s) => nav.climb(-0.3 * s),
  };
  Object.assign(keys, { ArrowUp: keys.KeyW, ArrowDown: keys.KeyS, ArrowLeft: keys.KeyA, ArrowRight: keys.KeyD });
  const pace = () => 0.5 + nav.height; // km per second
  let last = 0;
  const tick = (t: number) => {
    if (!held.size || !hooks.active()) { held.clear(); hooks.changed(); return; }
    const s = Math.min(0.1, (t - last) / 1000); last = t;
    for (const k of held) keys[k](s);
    hooks.changed(); requestAnimationFrame(tick);
  };
  addEventListener('keydown', (e) => {
    if (!keys[e.code] || !hooks.active() || e.metaKey || e.ctrlKey || e.altKey || e.target instanceof HTMLInputElement) return;
    e.preventDefault();
    if (!held.size) { last = performance.now(); requestAnimationFrame(tick); }
    held.add(e.code);
  });
  addEventListener('keyup', (e) => held.delete(e.code));
  addEventListener('blur', () => held.clear());
  return () => down.size > 0 || held.size > 0;
}
