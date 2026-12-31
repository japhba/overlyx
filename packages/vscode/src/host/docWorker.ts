/**
 * The worker thread of docClient.ts: a DocEngine per open document, asked one step at a time. It has no
 * VS Code API: the unsaved texts of open documents, which a parse reads for \input files, macros and
 * bibliographies (TexContext.readText), come along with the requests that follow a change of them.
 */
import { parentPort } from 'node:worker_threads';
import { DocEngine } from './docEngine.ts';
import type { ToWorker, FromWorker } from './docClient.ts';

const engines = new Map<number, DocEngine>();
const open = new Map<string, string>();
const port = parentPort!;

port.on('message', (m: ToWorker) => {
  if ('dispose' in m) { engines.delete(m.dispose); return; }
  let answer: FromWorker;
  try {
    for (const [file, text] of m.texts) { if (text === null) open.delete(file); else open.set(file, text); }
    let e = engines.get(m.engine);
    if (!e) engines.set(m.engine, e = new DocEngine({ ...m.ctx, readText: file => open.get(file) }, m.project, m.relPath));
    answer = { id: m.id, value: (e[m.op] as (...a: unknown[]) => unknown)(...m.args) };
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    answer = { id: m.id, error: { name: err.name, message: err.message, stack: err.stack } };
  }
  // (cool: nobody waits)
  if (m.id) port.postMessage(answer);
});
