import { decode, readPlan, type Turn } from './decode';
import type { Volume } from './level2';
import type { Piece } from './live';
import { loadLayer } from './mosaic';
import { flatten } from './nation';

export type Tasks = {
  plan: { ask: { piece: Piece }; answer: Turn[] };
  cut: { ask: { pieces: Piece[] }; answer: Volume };
  layer: { ask: { url: string }; answer: Uint8Array<ArrayBuffer> };
  nation: { ask: { url: string }; answer: Uint8Array<ArrayBuffer> };
};
type Ask = { [K in keyof Tasks]: { n: number; kind: K } & Tasks[K]['ask'] }[keyof Tasks];

async function get({ url, from, to }: Piece): Promise<Uint8Array> {
  const r = await fetch(url, from === undefined ? {} : { headers: { Range: `bytes=${from}-${to! - 1}` } });
  if (!r.ok) throw new Error(`Radar scan: HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}
async function run(a: Ask): Promise<[unknown, Transferable[]]> {
  if (a.kind === 'plan') return [readPlan(await get(a.piece)), []];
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
