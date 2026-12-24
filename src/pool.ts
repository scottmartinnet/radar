import type { Tasks } from './pool.worker';

/** Each worker takes two jobs at a time, so one can download while another decodes. */
const EACH = 2, SIZE = Math.max(2, Math.min(5, (navigator.hardwareConcurrency || 4) - 1));
interface Job { message: object; signal?: AbortSignal; done(answer: unknown): void; failed(e: Error): void }
interface Hand { worker: Worker; busy: number; ready: boolean }

const waiting: Job[] = [], running = new Map<number, { job: Job; hand: Hand }>();
let n = 0;
const hands: Hand[] = Array.from({ length: SIZE }, () => {
  const hand: Hand = { worker: new Worker(new URL('./pool.worker.ts', import.meta.url), { type: 'module' }), busy: 0, ready: false };
  hand.worker.onmessage = ({ data }) => {
    if (data.ready) hand.ready = true;
    else {
      const { job } = running.get(data.n)!;
      running.delete(data.n); hand.busy--;
      if (data.error) job.failed(new Error(data.error)); else job.done(data.answer);
    }
    next();
  };
  hand.worker.onerror = (e) => { for (const [k, r] of running) if (r.hand === hand) { running.delete(k); hand.busy--; r.job.failed(new Error(e.message)); } };
  return hand;
});

function next() {
  while (waiting.length) {
    const hand = hands.filter((h) => h.ready && h.busy < EACH).sort((a, b) => a.busy - b.busy)[0];
    if (!hand) return;
    const job = waiting.shift()!;
    if (job.signal?.aborted) { job.failed(new DOMException('No longer needed', 'AbortError')); continue; }
    hand.busy++; running.set(++n, { job, hand });
    hand.worker.postMessage({ ...job.message, n });
  }
}

/** Download and unpack something away from the page. Aborting drops it if it has not started. */
export function run<K extends keyof Tasks>(kind: K, ask: Tasks[K]['ask'], signal?: AbortSignal): Promise<Tasks[K]['answer']> {
  return new Promise((done, failed) => { waiting.push({ message: { kind, ...ask }, signal, done: done as (a: unknown) => void, failed }); next(); });
}
