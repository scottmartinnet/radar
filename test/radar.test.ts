import { describe, expect, it } from 'vitest';
import { beamTo, fromLocal, toLocal, toView } from '../src/geo';
import { busyBlocks, frame, march, pack } from '../src/volume';
import { HEIGHTS, cropMosaic, stampOf, timeOf, unfilter } from '../src/mosaic';
import { MAP_H, MAP_W, byteDbz, flatten, projection } from '../src/nation';
import { cutToTile, evenOut, joinedUp, tilesAround } from '../src/ground';
import { zoomFor } from '../src/sheet';
import { near } from '../src/stations';
import { choose, useful, type Cut } from '../src/live';
import { coverFov } from '../src/camera';
import { axisAngle, fromDeviceEuler, mul, rotate, toThree } from '../src/quat';
import { Nav, heightAt, sliderAt } from '../src/nav';
import { EMPTY_DBZ } from '../src/level2';
import { sample, type Sweep, type Volume } from '../src/level2';
import { buildGrid, findMotion } from '../src/grid';

describe('geometry', () => {
  it('round-trips local coordinates', () => {
    const [e, n] = toLocal(40, -83, 40.5, -82);
    const [la, lo] = fromLocal(40, -83, e, n);
    expect(la).toBeCloseTo(40.5, 6); expect(lo).toBeCloseTo(-82, 6);
  });
  it('puts a 0.5 degree beam about 1.46 km up at 100 km', () => {
    expect(beamTo(100, 1.46).el).toBeCloseTo(0.5, 1);
  });
  it('drops distant ground below eye level', () => {
    expect(toView(0, 100, 0, 0)[1]).toBeCloseTo(-0.673, 2);
  });
});

describe('ground map', () => {
  it('covers the square around a point', () => {
    expect(tilesAround(31.2, -81.7, 1, 9)).toEqual([[139, 209]]);
    expect(tilesAround(31.2, -81.7, 60, 9)).toHaveLength(9);
  });
  it('cuts lines exactly at the edges of their tile', () => {
    const at = (...p: [number, number][]) => p.map(([x, y]) => ({ x, y }));
    expect(cutToTile(at([-5, 5], [15, 5], [15, 20], [5, 20], [5, 5]), 10)).toEqual([[[0, 5], [10, 5]], [[5, 10], [5, 5]]]);
    expect(cutToTile(at([1, 1], [2, 2], [3, 1]), 10)).toEqual([[[1, 1], [2, 2], [3, 1]]]);
    expect(cutToTile(at([-3, 1], [-1, 9]), 10)).toEqual([]);
  });
  it('drops bits of road that connect to nothing', () => {
    const long: [number, number][][] = [[[100, 100], [400, 100]], [[400, 100], [700, 100]]], atEdge: [number, number][] = [[0, 500], [30, 500]];
    expect(joinedUp([...long, [[100, 800], [130, 800]], atEdge], 1000)).toEqual([...long, atEdge]);
  });
  it('loads finer national map tiles as you zoom in', () => {
    expect([0.156, 0.5, 2, 6].map(zoomFor)).toEqual([3, 4, 6, 8]);
  });
  it('keeps the ends of a line, drops crowded points and fills long gaps', () => {
    expect(evenOut([[0, 0], [0.01, 0], [0.02, 0], [9, 0]], 0.1, 3)).toEqual([[0, 0], [3, 0], [6, 0], [9, 0]]);
  });
});

/** A radar at 40N 83W watching one round storm move at a known speed. */
function fake(els: number[], secs: number[], at: (t: number) => [number, number]): Volume {
  const sweeps: Sweep[] = els.map((el, q) => {
    const rays = 360, gates = 1600, dbz = new Float32Array(rays * gates).fill(EMPTY_DBZ), [x, y] = at(secs[q]);
    for (let a = 0; a < rays; a++) for (let g = 0; g < 500; g++) {
      const r = 2 + g * 0.25, d = Math.hypot(r * Math.sin((a * Math.PI) / 180) - x, r * Math.cos((a * Math.PI) / 180) - y);
      if (d < 12) dbz[a * gates + g] = 60 - 4 * d;
    }
    return { el, time: secs[q] * 1000, rays, gates, firstKm: 2, gateKm: 0.25, dbz };
  });
  return { lat: 40, lon: -83, altKm: 0, sweeps };
}

describe('grid', () => {
  const vol = fake([0.5, 1.5, 3, 5, 8, 0.5], [0, 60, 120, 180, 240, 300], (t) => [40 + 0.02 * t, 30]);
  it('samples a point', () => expect(sample(vol.sweeps[0], 53.13, 50)).toBeGreaterThan(55));
  it('finds the storm motion', () => {
    const m = findMotion(vol, 40, -83);
    expect(m.east).toBeCloseTo(0.02, 2); expect(Math.abs(m.north)).toBeLessThan(0.003);
  });
  it('stacks moving tilts into an upright storm at the wanted time', () => {
    const g = buildGrid([vol], 40, -83, 0, { east: 0.02, north: 0 }, 60, 1, 1, 8);
    for (const k of [1, 3, 5]) {
      let best = -99, bi = 0;
      for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) { const v = g.data[(k * g.ny + j) * g.nx + i]; if (v > best) { best = v; bi = i; } }
      expect(Math.abs(g.x0 + bi * g.dx - 40)).toBeLessThanOrEqual(1);
    }
  });
  it('finds the near edge and strongest rain along a line of sight', () => {
    const v = pack(buildGrid([vol], 40, -83, 0, { east: 0.02, north: 0 }, 60, 1, 1, 8));
    const here = { near: { lat: 40, lon: -83, grid: v }, far: null }, eye = { lat: 40, lon: -83, height: 0.002, ground: 0 };
    const hit = march(here, eye, [0.8, 0.02, 0.6], 20)!;
    expect(hit.km).toBeGreaterThan(38); expect(hit.km).toBeLessThan(42);
    expect(hit.max).toBeGreaterThan(55);
    expect(march(here, eye, [-0.8, 0.02, -0.6], 20)).toBeNull();
  });
  it('lets storms drift on between scans, but not for ever', () => {
    const v = pack(buildGrid([vol], 40, -83, 0, { east: 0.02, north: 0 }, 60, 1, 1, 8)), track = { east: 0.02, north: 0, time: 0 };
    const here = { near: { lat: 40, lon: -83, grid: v, track }, far: null }, eye = { lat: 40, lon: -83, height: 0.002, ground: 0 };
    const toward = (east: number, secs: number) => { const d = Math.hypot(east, 30); return march(here, eye, [east / d, 0.02, 30 / d], 20, secs * 1000)!; };
    expect(Math.abs(toward(50, 500).km - (Math.hypot(50, 30) - 12))).toBeLessThan(3); // 40 km east at first, 10 km more by now
    expect(toward(50, 500).max).toBeGreaterThan(55);
    expect(toward(52, 1e6).max).toBeCloseTo(toward(52, 600).max, 5);
  });
  it('trusts the beam, not the ground far below it', () => {
    const g = buildGrid([vol], 40, -83, 0, { east: 0, north: 0 }, 100, 5, 0.5, 8);
    const at = (km: number, z: number) => g.seen[((z / g.dz) * g.ny + (g.ny - 1) / 2) * g.nx + (km - g.x0) / g.dx];
    // Ground at 100 km sits at -0.337 deg, 0.837 below the 0.5 deg beam: 0.5 ^ (0.837 / 0.475)^2
    expect(at(100, 0)).toBeCloseTo(0.116, 2);
    expect(at(100, 1)).toBeGreaterThan(0.5); expect(at(100, 3)).toBe(1);
    expect(at(20, 0)).toBeGreaterThan(at(100, 0));
  });
});

describe('flying', () => {
  it('starts at 60,000 ft looking down, and levels off at the ground', () => {
    const n = new Nav(40, -83, 90);
    expect(n.height * 3280.84).toBeCloseTo(60000, -1); expect(n.pitch).toBeLessThan(-25);
    n.setLevel(0); expect(n.grounded).toBe(true); expect(n.pitch).toBeGreaterThan(0);
    expect(heightAt(sliderAt(5))).toBeCloseTo(5, 6);
  });
  it('keeps the dragged ground under the finger', () => {
    const n = new Nav(40, -83, 90); // facing east
    const ahead = (y: number) => { const a = -n.pitch - (Math.atan(y) * 180) / Math.PI; return toLocal(40, -83, n.lat, n.lon)[0] + n.height / Math.tan((a * Math.PI) / 180); };
    const spot = ahead(0), at = () => toLocal(40, -83, n.lat, n.lon);
    n.drag([0, 0], [0, -0.2]);
    expect(at()[0]).toBeGreaterThan(5); expect(at()[1]).toBeCloseTo(0, 6);
    expect(ahead(-0.2)).toBeCloseTo(spot, 6);
  });
  it('does not fling you away when dragging near the horizon', () => {
    const n = new Nav(40, -83, 0); n.setLevel(sliderAt(1)); n.lean(-n.pitch);
    n.drag([0, 0.01], [0, -0.05]);
    const [, north] = toLocal(40, -83, n.lat, n.lon);
    expect(north).toBeGreaterThan(0); expect(north).toBeLessThan(1);
  });
});

describe('live scans', () => {
  it('finds the nearest stations first', () => expect(near(40.05, -82.85).slice(0, 2).map((s) => s.id)).toEqual(['KILN', 'KCLE']));
  it('reports no motion under clear skies', () => {
    const clear = fake([0.5, 1.5, 0.5], [0, 60, 300], () => [900, 900]);
    expect(findMotion(clear, 40, -83)).toEqual({ east: 0, north: 0 });
  });
});

describe('national mosaic', () => {
  const W = 3500, lat = 38, lon = -95;
  // A storm 100 km east of the viewer, only above 3 km; nothing seen at 1 km there.
  const [sla, slo] = fromLocal(lat, lon, 100, 0);
  const levels = HEIGHTS.map((h, q) => {
    const l = new Uint8Array(W * 1750).fill(1), ci = Math.round((slo + 129.995) / 0.02), cj = Math.round((54.995 - sla) / 0.02);
    for (let j = -8; j <= 8; j++) for (let i = -8; i <= 8; i++) l[(cj + j) * W + ci + i] = q === 0 ? 0 : +h <= 10 ? 1 + 60 * 3 : 1;
    return l;
  });
  const g = cropMosaic({ time: 0, levels }, lat, lon, 0, { east: 0, north: 0 })!;
  const at = (a: Float32Array, e: number, n: number, z: number) => a[(z * g.ny + (n - g.y0) / 2) * g.nx + (e - g.x0) / 2];
  it('puts storms where they are, and marks unseen air as a guess', () => {
    expect(at(g.data, 100, 0, 5)).toBeCloseTo(50, 0); expect(at(g.data, 0, 0, 5)).toBe(EMPTY_DBZ);
    expect(at(g.seen, 100, 0, 5)).toBe(1); expect(at(g.seen, 100, 0, 0)).toBeLessThan(0.1);
  });
  it('moves storms along their track', () => {
    const later = cropMosaic({ time: 0, levels }, lat, lon, 1000e3, { east: 0.04, north: 0 })!;
    expect(at(later.data, 140, 0, 5)).toBeCloseTo(50, 0); expect(at(later.data, 100, 0, 5)).toBeLessThan(0);
  });
  it('lines up with a detailed layer centred elsewhere', () => {
    const eye = { lat: 39, lon: -92, height: 0, ground: 0 }, centre = { lat, lon };
    const f = frame(centre, eye), [e, n] = [30, 50], p = toLocal(lat, lon, ...fromLocal(eye.lat, eye.lon, e, n));
    expect(f[0] + e * f[3] + n * f[2]).toBeCloseTo(p[0], 0); expect(f[1] - e * f[2] + n * f[3]).toBeCloseTo(p[1], 0);
  });
  it('gives up outside its coverage', () => expect(cropMosaic({ time: 0, levels }, 64, -150, 0, { east: 0, north: 0 })).toBeNull());
  it('reads time stamps', () => expect(stampOf(timeOf('20240817-214842'))).toBe('20240817-214842'));
  it('undoes PNG row prediction', () => {
    const row = new Uint8Array([10, 20, 1, 1]), above = new Uint8Array([5, 5, 7, 7]);
    unfilter(4, row, above); expect([...row]).toEqual([15, 25, 16, 26]);
  });
});

it('never marks air next to rain as empty', () => {
  const n = 40, data = new Uint8Array(n * n * 20 * 2);
  data[((9 * n + 23) * n + 12) * 2] = 200;
  const b = busyBlocks({ nx: n, ny: n, nz: 20, x0: 0, y0: 0, z0: 0, dx: 2, dz: 1, data });
  const at = (i: number, j: number, k: number) => b.data[(((k / b.up) | 0) * b.ny + ((j / b.across) | 0)) * b.nx + ((i / b.across) | 0)];
  for (const [i, j, k] of [[12, 23, 9], [12 + b.across, 23, 9], [12, 23 - b.across, 9], [12, 23, 9 + b.up]]) expect(at(i, j, k)).toBe(200);
  expect(at(12 + 3 * b.across, 23, 9)).toBe(0);
});

describe('national map', () => {
  it('holds all of the lower 48', () => {
    for (const [lat, lon] of [[48.4, -124.7], [32.5, -117.1], [24.5, -81.8], [25.8, -97.1], [47.4, -68.3], [44.8, -66.9], [49.4, -95.2]]) {
      const [x, y] = projection([lon, lat])!;
      expect(x).toBeGreaterThan(0); expect(x).toBeLessThan(MAP_W); expect(y).toBeGreaterThan(0); expect(y).toBeLessThan(MAP_H);
    }
  });
  it('puts rain where it belongs', () => {
    const layer = new Uint8Array(3500 * 1750).fill(1);
    const i = Math.round((-83 + 129.995) / 0.02), j = Math.round((54.995 - 40) / 0.02);
    for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) layer[(j + b) * 3500 + i + a] = 181; // 50 dBZ
    layer.fill(0, 600 * 3500, 610 * 3500); // a band no radar sees, near 42.9N
    const map = flatten(layer), at = (lat: number, lon: number) => { const [x, y] = projection([lon, lat])!; return map[Math.floor(y) * MAP_W + Math.floor(x)]; };
    expect(byteDbz(at(40, -83))).toBeCloseTo(50, 5);
    expect(byteDbz(at(40.3, -83))).toBeCloseTo(-10, 5);
    expect(at(54.995 - 605 * 0.02, -100)).toBe(0);
  });
});

describe('live scans', () => {
  it('skips the wind pass that repeats a low tilt', () => {
    const plan = [[0.48, 1, 6], [0.48, 2, 6], [0.88, 1, 6], [0.88, 2, 6], [1.8, 4, 3], [8, 3, 3]].map(([angle, pulses, pieces]) => ({ angle, pulses, pieces }));
    expect(useful(plan).map((t) => [t.turn, t.first, t.last])).toEqual([[1, 2, 7], [3, 14, 19], [5, 26, 28], [6, 29, 31]]);
  });
  it('takes the newest of each tilt, plus an earlier low one, and keeps recent ones it has', () => {
    const cut = (key: string, angle: number, secs: number): Cut => ({ key, angle, time: secs * 1000, pieces: [] });
    const cuts = [cut('a', 0.48, 0), cut('b', 0.48, 120), cut('c', 0.48, 240), cut('d', 1.8, 60), cut('e', 1.8, 420)];
    expect(choose(cuts, () => false).map((c) => c.key)).toEqual(['c', 'a', 'e']);
    expect(choose(cuts, (k) => 'ab'.includes(k)).map((c) => c.key)).toEqual(['b', 'a', 'e']);
  });
});

describe('looking through the phone', () => {
  it('turns with the phone', () => {
    // Held upright with its back to the east: three.js should look along +x with +y up.
    const q = toThree(mul(axisAngle([0, 0, 1], -Math.PI / 2), fromDeviceEuler(0, 90, 0)));
    const near3 = (v: number[], w: number[]) => v.forEach((x, i) => expect(x).toBeCloseTo(w[i], 6));
    near3(rotate(q, [0, 0, -1]), [1, 0, 0]); near3(rotate(q, [0, 1, 0]), [0, 1, 0]);
  });
  it('matches the camera picture that is on screen', () => {
    expect(coverFov(1920, 1080, 1920, 1080)).toBeCloseTo(39.4, 1); // landscape: the short side
    expect(coverFov(1080, 1920, 390, 844)).toBeCloseTo(65, 6); // tall phone: full height, sides cropped
  });
  it('lands on the place you picked, unless you wandered off', () => {
    const n = new Nav(0, 0, 0);
    n.visit(40, -83); expect(n.lat).toBeLessThan(39.8);
    n.setLevel(0); expect(n.lat).toBeCloseTo(40, 9); expect(n.lon).toBeCloseTo(-83, 9);
    n.visit(40, -83); n.move(10, 0); n.setLevel(0); expect(n.lat).toBeLessThan(39.8);
  });
});
