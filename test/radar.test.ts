import { describe, expect, it } from 'vitest';
import { beamTo, fromLocal, toLocal, toView } from '../src/geo';
import { march, pack } from '../src/volume';
import { near, scanUrl } from '../src/stations';
import { Nav, heightAt, sliderAt } from '../src/nav';
import { EMPTY_DBZ, sample, type Sweep, type Volume } from '../src/level2';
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
    const v = pack(buildGrid([vol], 40, -83, 0, { east: 0.02, north: 0 }, 60, 1, 1, 8), 0);
    const hit = march(v, { east: 0, north: 0, height: 0.002 }, [0.8, 0.02, 0.6], 20)!;
    expect(hit.km).toBeGreaterThan(38); expect(hit.km).toBeLessThan(42);
    expect(hit.max).toBeGreaterThan(55);
    expect(march(v, { east: 0, north: 0, height: 0.002 }, [-0.8, 0.02, -0.6], 20)).toBeNull();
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
    const n = new Nav(90);
    expect(n.height * 3280.84).toBeCloseTo(60000, -1); expect(n.pitch).toBeLessThan(-25);
    n.setLevel(0); expect(n.grounded).toBe(true); expect(n.pitch).toBeGreaterThan(0);
    expect(heightAt(sliderAt(5))).toBeCloseTo(5, 6);
  });
  it('keeps the dragged ground under the finger', () => {
    const n = new Nav(90); // facing east
    const ahead = (y: number) => { const a = -n.pitch - (Math.atan(y) * 180) / Math.PI; return n.east + n.height / Math.tan((a * Math.PI) / 180); };
    const spot = ahead(0);
    n.drag([0, 0], [0, -0.2]);
    expect(n.east).toBeGreaterThan(5); expect(n.north).toBeCloseTo(0, 6);
    expect(ahead(-0.2)).toBeCloseTo(spot, 6);
  });
  it('does not fling you away when dragging near the horizon', () => {
    const n = new Nav(0); n.setLevel(sliderAt(1)); n.lean(-n.pitch);
    n.drag([0, 0.01], [0, -0.05]);
    expect(n.north).toBeGreaterThan(0); expect(n.north).toBeLessThan(1);
  });
});

describe('live scans', () => {
  it('finds the nearest stations first', () => expect(near(40.05, -82.85).slice(0, 2).map((s) => s.id)).toEqual(['KILN', 'KCLE']));
  it('builds a scan address from its name', () =>
    expect(scanUrl('KILN20240817_214815_V06')).toBe('https://unidata-nexrad-level2.s3.amazonaws.com/2024/08/17/KILN/KILN20240817_214815_V06'));
  it('reports no motion under clear skies', () => {
    const clear = fake([0.5, 1.5, 0.5], [0, 60, 300], () => [900, 900]);
    expect(findMotion(clear, 40, -83)).toEqual({ east: 0, north: 0 });
  });
});
