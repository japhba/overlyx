/**
 * A document's engine (docEngine.ts) as its session uses it: in the window's one worker thread, or —
 * tests, and a computer where the worker does not start — in this thread.
 *
 * The engine's state only saves work, so a worker that died (out of memory, a step that never ended:
 * STEP_MAX) is replaced by a new one and the steps it had not answered are asked again, once; a step
 * that ends the new one too fails with an error, and the editor keeps its text (editorProvider.ts).
 */
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { DocEngine } from './docEngine.ts';
import type { TexContext } from './texdoc.ts';
import { timing } from './timing.ts';

type Op = { [K in keyof DocEngine]: DocEngine[K] extends (...a: never[]) => unknown ? K : never }[keyof DocEngine];
type Args<K extends Op> = Parameters<DocEngine[K]>;
type Result<K extends Op> = ReturnType<DocEngine[K]>;

interface Step { id: number; engine: number; ctx: { root: string; layoutDir: string; readRoot?: string }; project: string; relPath: string; op: Op; args: unknown[] }
/** `texts`: open documents' texts that changed since the last step (null: closed) */
export type ToWorker = (Step & { texts: [string, string | null][] }) | { dispose: number };
export type FromWorker = { id: number; value: unknown } | { id: number; error: { name: string; message: string; stack?: string } };

const STEP_MAX = 120_000;

interface Waiting { step: Step; ctx: TexContext; resolve: (v: never) => void; reject: (e: Error) => void; tries: number; timer?: NodeJS.Timeout }

class DocThread {
  private worker: Worker | null = null;
  private waiting = new Map<number, Waiting>();
  private nextId = 1;
  /** what the worker holds of the window's open documents */
  private sent = new Map<string, { doc: object; version: number }>();
  private answered = false;
  /** the worker does not start here: the engines run in this thread */
  broken = false;

  constructor(private readonly script: string) {}

  ask<T>(step: Omit<Step, 'id'>, ctx: TexContext): Promise<T> {
    return new Promise<T>((resolve, reject) => this.post({ step: { ...step, id: this.nextId++ }, ctx, resolve, reject, tries: 0 }));
  }
  /** a step nobody waits for (id 0): only for a worker that is there */
  tell(step: Omit<Step, 'id'>): void { this.worker?.postMessage({ ...step, id: 0, texts: [] } satisfies ToWorker); }
  dispose(engine: number): void { this.worker?.postMessage({ dispose: engine } satisfies ToWorker); }

  private post(w: Waiting): void {
    this.waiting.set(w.step.id, w);
    w.tries++;
    w.timer = setTimeout(() => { console.error(`OverLyX: ${w.step.op} of ${w.step.relPath} did not end; its worker is replaced`); w.tries = 2; void this.worker?.terminate(); }, STEP_MAX);
    w.timer.unref?.();
    try { (this.worker ?? this.start()).postMessage({ ...w.step, texts: this.changedTexts(w.ctx) } satisfies ToWorker); }
    catch (e) { this.settle(w); w.reject(e as Error); }
  }

  private settle(w: Waiting): void { clearTimeout(w.timer); this.waiting.delete(w.step.id); }

  private start(): Worker {
    const worker = this.worker = new Worker(this.script);
    worker.on('message', (m: FromWorker) => {
      if (!this.answered) timing('document worker: first answer');
      this.answered = true;
      const w = this.waiting.get(m.id);
      if (!w) return;
      this.settle(w);
      if ('error' in m) w.reject(Object.assign(new Error(m.error.message), { name: m.error.name, stack: m.error.stack }));
      else w.resolve(m.value as never);
    });
    const gone = (why: string) => {
      if (this.worker !== worker) return;
      this.worker = null;
      this.sent.clear();
      if (!this.answered) this.broken = true;
      const left = [...this.waiting.values()];
      if (left.length || this.broken) console.error(`OverLyX: the document worker ended (${why})${this.broken ? ' before it answered: documents are worked out in the extension host' : ''}`);
      for (const w of left) {
        this.settle(w);
        if (this.broken || w.tries > 1) w.reject(new WorkerGone(why)); else this.post(w);
      }
    };
    worker.on('error', e => { gone((e as Error)?.message ?? String(e)); void worker.terminate(); });
    worker.on('exit', code => gone(`exit ${code}`));
    return worker;
  }

  /** The open documents of the project whose text the worker does not have yet. */
  private changedTexts(ctx: TexContext): [string, string | null][] {
    const out: [string, string | null][] = [];
    if (!ctx.openTexts) return out;
    const scope = (ctx.readRoot ?? ctx.root) + path.sep;
    const now = new Set<string>();
    for (const d of ctx.openTexts()) {
      if (!d.path.startsWith(scope) || now.has(d.path)) continue;
      now.add(d.path);
      const had = this.sent.get(d.path);
      if (had?.doc === d.doc && had.version === d.version) continue;
      out.push([d.path, d.text()]);
      this.sent.set(d.path, { doc: d.doc, version: d.version });
    }
    for (const file of this.sent.keys()) if (file.startsWith(scope) && !now.has(file)) { this.sent.delete(file); out.push([file, null]); }
    return out;
  }

  stop(): void {
    const w = this.worker;
    this.worker = null;
    for (const x of [...this.waiting.values()]) { this.settle(x); x.reject(new WorkerGone('stopped')); }
    void w?.terminate();
  }
}

export class WorkerGone extends Error { constructor(why: string) { super(`the document could not be worked out (${why})`); this.name = 'WorkerGone'; } }

let thread: DocThread | null = null;
/** From here on engines run in a worker thread with this script (dist/doc-worker.cjs); returns how to stop it. */
export function useDocWorker(script: string): { dispose(): void } {
  const t = thread = new DocThread(script);
  return { dispose: () => { if (thread === t) thread = null; t.stop(); } };
}

let nextEngine = 1;

/** what steps can be asked of */
export interface Asked { ask<K extends Op>(op: K, ...args: Args<K>): Promise<Result<K>> }

export class EngineClient implements Asked {
  private gone = false;
  private readonly key = nextEngine++;
  private local: DocEngine | null = null;
  constructor(private readonly ctx: TexContext, private readonly project: string, private readonly relPath: string) {}

  private step(op: Op, args: unknown[]): Omit<Step, 'id'> {
    const { root, layoutDir, readRoot } = this.ctx;
    return { engine: this.key, ctx: { root, layoutDir, readRoot }, project: this.project, relPath: this.relPath, op, args };
  }
  private here(): DocEngine { return this.local ??= new DocEngine(this.ctx, this.project, this.relPath); }

  async ask<K extends Op>(op: K, ...args: Args<K>): Promise<Result<K>> {
    const t = thread;
    if (t && !t.broken) {
      try { return await t.ask<Result<K>>(this.step(op, args), this.ctx); }
      catch (e) { if (!(e instanceof WorkerGone && t.broken)) throw e; }
      finally { if (this.gone) t.dispose(this.key); }
    }
    return this.inThisThread().ask(op, ...args);
  }

  /** The same steps, done before anything else happens in this thread. */
  inThisThread(): Asked {
    const e = this.here();
    return { ask: async <K extends Op>(op: K, ...args: Args<K>) => (e[op] as (...a: Args<K>) => Result<K>)(...args) };
  }

  /** another file of the project changed: what was parsed with it is stale — for every step asked from now on */
  cool(): void { thread?.tell(this.step('cool', [])); this.local?.cool(); }

  dispose(): void { this.gone = true; thread?.dispose(this.key); this.local = null; }
}
