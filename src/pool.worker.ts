import { decode, readPlan, type Turn } from './decode';
import { loadGround, type Ground } from './ground';
import type { Volume } from './level2';
import { loadLayer } from './mosaic';
import { flatten } from './nation';
import { loadSheet, type Sheet } from './sheet';

export type Tasks = {
  plan: { ask: { url: string }; answer: Turn[] };
  cut: { ask: { pieces: string[] }; answer: Volume };
  ground: { ask: { lat: number; lon: number }; answer: Ground };
  sheet: { ask: { z: number; x: number; y: number }; answer: Sheet };
  layer: { ask: { url: string }; answer: Uint8Array<ArrayBuffer> };
  nation: { ask: { url: string }; answer: Uint8Array<ArrayBuffer> };
};
type Ask = { [K in keyof Tasks]: { n: number; kind: K } & Tasks[K]['ask'] }[keyof Tasks];

async function get(url: string): Promise<Uint8Array> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Radar scan: HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}
async function run(a: Ask): Promise<[unknown, Transferable[]]> {
  if (a.kind === 'plan') return [readPlan(await get(a.url)), []];
  if (a.kind === 'ground') { const g = await loadGround(a.lat, a.lon); return [g, [g.lines.buffer, ...g.water.map((w) => w.buffer)]]; }
  if (a.kind === 'sheet') { const s = await loadSheet(a.z, a.x, a.y); return [s, [s.water.buffer, s.borders.buffer, s.roads.buffer]]; }
  if (a.kind === 'cut') {
    const parts = await Promise.all(a.pieces.map(get)), file = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { file.set(p, at); at += p.length; }
    const v = decode(file);
    return [v, v.sweeps.map((s) => s.dbz.buffer as ArrayBuffer)];
  }
  const layer = await loadLayer(a.url), out = a.kind === 'nation' ? flatten(layer) : layer;
  return [out, [out.buffer]];
}
const say = (m: object, move: Transferable[] = []) => (self as unknown as Worker).postMessage(m, move);
self.onmessage = async ({ data }: MessageEvent<Ask>) => {
  try { const [answer, move] = await run(data); say({ n: data.n, answer }, move); }
  catch (e) { say({ n: data.n, error: e instanceof Error ? e.message : String(e) }); }
};
say({ ready: true }); // the decoder loads asynchronously, and a message sent before now would be lost
