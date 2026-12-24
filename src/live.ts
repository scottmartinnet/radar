import type { Turn } from './decode';

/** Part of a scan file: all of it, or the bytes from `from` up to but not including `to`. */
export interface Piece { url: string; from?: number; to?: number }
/** One useful turn of a radar dish. `pieces` starts with the scan's first piece, which the decoder needs. */
export interface Cut { key: string; angle: number; /** When it finished, ms. */ time: number; pieces: Piece[] }

const BUCKET = 'https://unidata-nexrad-level2-chunks.s3.amazonaws.com/';
const QUIET = 20 * 60e3, VOLUMES = 999;

/** Turns worth fetching: a low tilt's second pass measures wind, and its rain adds nothing. */
export function useful(plan: Turn[]): { turn: number; angle: number; first: number; last: number }[] {
  let at = 2; // piece 1 holds the plan
  return plan.map((t, i) => {
    const first = at, before = plan[i - 1];
    at += t.pieces;
    return { turn: i + 1, angle: t.angle, first, last: at - 1, skip: t.pulses === 2 && before?.pulses === 1 && Math.abs(before.angle - t.angle) < 0.1 };
  }).filter((t) => !t.skip).map(({ skip: _, ...t }) => t);
}

/**
 * The newest turn at each tilt, and one earlier turn at the lowest so storms' motion can be measured.
 * A turn we already hold is kept until there is one 150 s newer: the lowest tilt repeats often, and each is 2 MB.
 */
export function choose(cuts: Cut[], held: (key: string) => boolean): Cut[] {
  const tilts: Cut[][] = [];
  for (const c of [...cuts].sort((a, b) => a.angle - b.angle)) {
    const last = tilts.at(-1);
    if (last && c.angle - last[0].angle < 0.2) last.push(c); else tilts.push([c]);
  }
  return tilts.flatMap((all, i) => {
    all.sort((a, b) => b.time - a.time);
    const best = all.find((c) => held(c.key) && all[0].time - c.time < 150e3) ?? all[0];
    const age = (c: Cut) => best.time - c.time, off = (c: Cut) => Math.abs(age(c) - 300e3); // about 5 minutes measures speed best
    const older = all.filter((c) => age(c) > 90e3 && age(c) < 480e3).sort((a, b) => off(a) - off(b));
    const earlier = i === 0 ? older.find((c) => held(c.key) && age(c) > 180e3) ?? older[0] : undefined;
    return earlier ? [best, earlier] : [best];
  });
}

interface Listed { key: string; stamp: string; n: number; time: number }
async function list(params: Record<string, string>): Promise<string> {
  const r = await fetch(`${BUCKET}?${new URLSearchParams({ 'list-type': '2', ...params })}`, { cache: 'no-store' });
  if (!r.ok) throw new Error(`Live radar: HTTP ${r.status}`);
  return r.text();
}
async function pieces(site: string, volume: number, max = 1000): Promise<Listed[]> {
  const text = await list({ prefix: `${site}/${volume}/`, 'max-keys': String(max) });
  return [...text.matchAll(/<Key>([^<]*\/(\d{8}-\d{6})-(\d{3})-[SIE])<\/Key><LastModified>([^<]*)</g)]
    .map(([, key, stamp, n, time]) => ({ key, stamp, n: +n, time: Date.parse(time) }));
}

const next = (v: number) => (v % VOLUMES) + 1, previous = (v: number) => ((v + VOLUMES - 2) % VOLUMES) + 1;
const current = new Map<string, number>(), plans = new Map<string, Promise<Turn[]>>();

/** Scans are numbered 1-999 and wrap around. The newest is last in a run of numbers; old leftovers can make several runs. */
async function newest(site: string): Promise<number | null> {
  const text = await list({ prefix: `${site}/`, delimiter: '/' });
  const have = new Set([...text.matchAll(/<Prefix>[^<]*\/(\d+)\/<\/Prefix>/g)].map((m) => +m[1]));
  const ends = [...have].filter((v) => !have.has(next(v)));
  const seen = await Promise.all(ends.map(async (v) => ({ v, stamp: (await pieces(site, v, 1))[0]?.stamp ?? '' })));
  return seen.sort((a, b) => (a.stamp < b.stamp ? 1 : -1))[0]?.v ?? null;
}

/** Everything useful from a station's newest scan, even if unfinished, and the one before. Null if it has gone quiet. */
export async function liveCuts(site: string, readPlan: (first: Piece) => Promise<Turn[]>): Promise<Cut[] | null> {
  let volume = current.get(site) ?? await newest(site);
  if (volume === null) return null;
  let [now, after, before] = await Promise.all([pieces(site, volume), pieces(site, next(volume)), pieces(site, previous(volume))]);
  if (after.length && now.length && after[0].stamp > now[0].stamp) [volume, before, now] = [next(volume), now, after];
  if (!now.length || Date.now() - now.at(-1)!.time > QUIET) { current.delete(site); return null; }
  current.set(site, volume);
  const cuts = await Promise.all([before, now].map(async (all) => {
    const start = all.find((p) => p.n === 1);
    if (!start || now[0].time - start.time > QUIET) return [];
    const id = `${site}/${start.stamp}`, first = { url: BUCKET + start.key };
    if (!plans.has(id)) {
      for (const old of plans.keys()) if (old.startsWith(site) && old < `${site}/${before[0]?.stamp}`) plans.delete(old);
      const plan = readPlan(first);
      plan.catch(() => plans.delete(id));
      plans.set(id, plan);
    }
    const byNumber = new Map(all.map((p) => [p.n, p]));
    return useful(await plans.get(id)!).flatMap((t) => {
      const own = Array.from({ length: t.last - t.first + 1 }, (_, i) => byNumber.get(t.first + i));
      return own.every((p) => !!p) ? [{ key: `${id}/${t.turn}`, angle: t.angle, time: own.at(-1)!.time, pieces: [first, ...own.map((p) => ({ url: BUCKET + p.key }))] }] : [];
    });
  }));
  return cuts.flat();
}
