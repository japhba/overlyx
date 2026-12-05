/**
 * A request about a document that ran past the document worker's bound (WorkerTimeout: the worker is
 * ended) was sent again at the next save retry (15 s), reconnect or agent's call — and hung the worker
 * for another two minutes each time, with every other document's saves behind it. Now the same request
 * about that document fails at once for a pause (5 min, doubling), its state is still stored, other
 * documents are not held, and the request is tried again after the pause. An editor whose document
 * could not be opened by the worker reconnects (close 1013) instead of being told it is gone (4004).
 */
import { it, expect, vi, afterAll } from 'vitest';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { WebSocket } from 'ws';

const ROOT = vi.hoisted(() => {
  const root = (process.env.TMPDIR ?? '/tmp') + '/overlyx-worker-pause-test';
  process.env.OVERLYX_DATA_DIR = root + '/data';
  process.env.OVERLYX_PROJECTS_DIR = root + '/projects';
  process.env.OVERLYX_DOC_WORKERS = '1';
  return root;
});
rmSync(ROOT, { recursive: true, force: true });
const dir = join(ROOT, 'projects', 'alice', 'p');
mkdirSync(dir, { recursive: true });

const { manager, docWorkers } = await import('../packages/server/src/docs.ts');
const { WorkerTimeout } = await import('../packages/server/src/docpool.ts');
const { attachWebSocket } = await import('../packages/server/src/ws.ts');
const { createUser, toSessionUser, signSession } = await import('../packages/server/src/auth.ts');
const { registerProject } = await import('../packages/server/src/access.ts');
const { connectParams } = await import('../packages/core/src/collab/connect.ts');

const text = (...pars: string[]) => '\\documentclass{article}\n\\begin{document}\n' + pars.map(t => `${t}\n\n`).join('') + '\\end{document}\n';
const server = http.createServer();
afterAll(() => { server.close(); });

it('a save whose text ran too long is not sent to the worker again until its pause is over', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  writeFileSync(join(dir, 'stuck.tex'), text('Alpha.'));
  writeFileSync(join(dir, 'other.tex'), text('Other.'));
  const stuck = await manager.open('alice/p/stuck.tex');
  const other = await manager.open('alice/p/other.tex');

  const sent: string[] = [];
  let hangs = true;
  const call = docWorkers.call.bind(docWorkers);
  vi.spyOn(docWorkers, 'call').mockImplementation((slot, op, doc, ...rest) => {
    sent.push(`${op} ${doc?.id}`);
    // (the mirrors get the updates the request carries, as the real one's would before it hung)
    if (hangs && op === 'render' && doc?.id === 'alice/p/stuck.tex') return call(slot, 'state', doc, ...rest).then(() => { throw new WorkerTimeout('the document worker took over 120 s (render)'); });
    return call(slot, op, doc, ...rest);
  });
  const renders = () => sent.filter(s => s === 'render alice/p/stuck.tex').length;

  stuck.loadFromLyx(stuck.parse(text('Alpha EDITED.')), 'test');
  expect(await stuck.saveToFile()).toBe(false);
  expect(renders()).toBe(1);
  expect(stuck.saveError).toMatch(/document worker took over/);

  // the next save (a retry, a debounce) fails at once, without hanging the worker again
  expect(await stuck.saveToFile()).toBe(false);
  expect(renders()).toBe(1);
  expect(errors.mock.calls.some(c => /not sent to the worker again for 5 min/.test(String(c[0])))).toBe(true);
  // the edits are still stored; another document is saved as usual
  const states = sent.filter(s => s === 'state alice/p/stuck.tex').length;
  await stuck.persistStateAsync();
  expect(sent.filter(s => s === 'state alice/p/stuck.tex').length).toBe(states + 1);
  other.loadFromLyx(other.parse(text('Other EDITED.')), 'test');
  expect(await other.saveToFile()).toBe(true);

  // after the pause the save is tried again — and written once the text can be made
  const now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now + 6 * 60_000);
  hangs = false;
  expect(await stuck.saveToFile()).toBe(true);
  expect(renders()).toBe(2);
  expect(stuck.saveError).toBeNull();
  expect(readFileSync(join(dir, 'stuck.tex'), 'utf8')).toContain('Alpha EDITED.');
  vi.restoreAllMocks();
});

it('an editor whose document the worker could not open reconnects; one whose document is gone is told so', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const user = createUser('alice', 'Alice', null);
  registerProject('alice/p', user.id, {});
  attachWebSocket(server);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const cookie = `ol_session=${signSession(toSessionUser(user))}`;
  const closeCode = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?${new URLSearchParams(connectParams('alice/p/main.tex'))}`, { headers: { cookie } });
    ws.on('error', () => { /* closed by the server */ });
    const [code] = await once(ws, 'close') as [number];
    return code;
  };
  const open = vi.spyOn(manager, 'open');
  open.mockRejectedValueOnce(new WorkerTimeout('the document worker took over 120 s (open)'));
  expect(await closeCode()).toBe(1013);
  open.mockRejectedValueOnce(new Error('file not found: alice/p/main.tex'));
  expect(await closeCode()).toBe(4004);
});
