/**
 * An open whose document worker fails (the request ran past the worker's bound, or the worker went away
 * twice) said nothing about the stored state — yet it was taken as "the stored state does not give the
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
const { WorkerTimeout } = await import('../packages/server/src/docpool.ts');

const text = (...pars: string[]) => '\\documentclass{article}\n\\begin{document}\n' + pars.map(t => `${t}\n\n`).join('') + '\\end{document}\n';

it('an open whose worker times out keeps the stored edits the file does not have', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const id = 'u/p/a.tex';
  writeFileSync(join(dir, 'a.tex'), text('Alpha one.', 'Beta two.'));
  const doc = await manager.open(id);
  doc.loadFromLyx(doc.parse(text('Alpha one.', 'Beta two UNSAVED WORK.')), 'test');
  doc.persistState();                                   // stored; the server stops before the save
  (manager as unknown as { forgetDoc(d: unknown): void }).forgetDoc(doc);

  const call = docWorkers.call.bind(docWorkers);
  const spy = vi.spyOn(docWorkers, 'call').mockImplementation((slot, op, ...rest) =>
    op === 'open' ? Promise.reject(new WorkerTimeout('the document worker took over 120 s (open)')) : call(slot, op, ...rest));
  await expect(manager.open(id)).rejects.toBeInstanceOf(WorkerTimeout);
  spy.mockRestore();

  const again = await manager.open(id);
  expect(again.toText()).toContain('UNSAVED WORK');
});
