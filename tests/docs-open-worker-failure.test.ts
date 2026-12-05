/**
 * An open whose document worker fails (the worker went away twice, or the request ran past its bound)
 * said nothing about the stored state — yet it was taken as "the stored state does not give the
 * document back", and the document was built afresh from its file and stored as saved. A state with
 * edits its file never got (a hard stop; a save failing for hours on a full disk) was overwritten with
 * no version. Now such an open fails, the stored state stays, and the next open has the edits.
 */
import { it, expect, vi } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = vi.hoisted(() => {
  const root = (process.env.TMPDIR ?? '/tmp') + '/overlyx-open-worker-failure-test';
  process.env.OVERLYX_DATA_DIR = root + '/data';
  process.env.OVERLYX_PROJECTS_DIR = root + '/projects';
  process.env.OVERLYX_DOC_WORKERS = '1';
  return root;
});
rmSync(ROOT, { recursive: true, force: true });
const dir = join(ROOT, 'projects', 'u', 'p');
mkdirSync(dir, { recursive: true });

const { manager, docWorkers } = await import('../packages/server/src/docs.ts');
const { WorkerGone } = await import('../packages/server/src/docpool.ts');

const text = (...pars: string[]) => '\\documentclass{article}\n\\begin{document}\n' + pars.map(t => `${t}\n\n`).join('') + '\\end{document}\n';

it('an open whose worker fails keeps the stored edits the file does not have', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const id = 'u/p/a.tex';
  writeFileSync(join(dir, 'a.tex'), text('Alpha one.', 'Beta two.'));
  const doc = await manager.open(id);
  doc.loadFromLyx(doc.parse(text('Alpha one.', 'Beta two UNSAVED WORK.')), 'test');
  doc.persistState();                                   // stored; the server stops before the save
  (manager as unknown as { forgetDoc(d: unknown): void }).forgetDoc(doc);

  const call = docWorkers.call.bind(docWorkers);
  // the worker goes away under the open, and again under the open sent once more (a timeout fails the
  // same way, and then pauses the document's open: docs-worker-pause.test.ts)
  const spy = vi.spyOn(docWorkers, 'call').mockImplementation((slot, op, ...rest) =>
    op === 'open' ? Promise.reject(new WorkerGone('document worker 0 exited (1)')) : call(slot, op, ...rest));
  await expect(manager.open(id)).rejects.toBeInstanceOf(WorkerGone);
  spy.mockRestore();

  const again = await manager.open(id);
  expect(again.toText()).toContain('UNSAVED WORK');
});
