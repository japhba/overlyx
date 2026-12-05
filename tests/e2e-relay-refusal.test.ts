/**
 * The encrypted relay's refusals (server e2e/relay.ts): like the document socket's (ws.ts,
 * tests/ws-refusal.test.ts) a close code for a client that asks (REFUSAL_PARAMS) — before, a bare
 * HTTP status, which a browser reads as a network failure (1006), so an encrypted document whose
 * session ended or whose access was taken away said "offline" and retried for ever. A client that
 * does not ask (a bundle from before) gets the bare status as before.
 */
import { it, expect, vi, afterAll, beforeAll } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { WebSocket } from 'ws';

const ROOT = vi.hoisted(() => {
  const root = (process.env.TMPDIR ?? '/tmp') + '/overlyx-e2e-relay-refusal-test';
  process.env.OVERLYX_DATA_DIR = root + '/data';
  process.env.OVERLYX_PROJECTS_DIR = root + '/projects';
  process.env.OVERLYX_DOC_WORKERS = '0';
  return root;
});
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(join(ROOT, 'projects', 'alice', 'secret'), { recursive: true });
mkdirSync(join(ROOT, 'projects', 'alice', 'plain'), { recursive: true });

const { attachWebSocket } = await import('../packages/server/src/ws.ts');
const { createUser, toSessionUser, signSession } = await import('../packages/server/src/auth.ts');
const { registerProject } = await import('../packages/server/src/access.ts');
const { markE2e } = await import('../packages/server/src/e2e/store.ts');
const { REFUSAL_PARAMS, CLOSE_SIGNED_OUT, CLOSE_NO_ACCESS } = await import('../packages/core/src/collab/connect.ts');

const server = http.createServer();
let base = '', alice = '', bob = '';
beforeAll(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const a = createUser('alice', 'Alice', null), b = createUser('bob', 'Bob', null);
  registerProject('alice/secret', a.id, {});
  registerProject('alice/plain', a.id, {});
  markE2e('alice/secret');
  alice = `ol_session=${signSession(toSessionUser(a))}`;
  bob = `ol_session=${signSession(toSessionUser(b))}`;
  attachWebSocket(server);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `ws://127.0.0.1:${(server.address() as { port: number }).port}/e2e?`;
});
afterAll(() => { server.close(); rmSync(ROOT, { recursive: true, force: true }); });

const url = (project: string, asks: boolean) => base + new URLSearchParams({ project, doc: 'manifest', ...(asks ? REFUSAL_PARAMS : {}) });
/** how the connection ends: a close code, or the HTTP status of a refused upgrade; `open` when it was let in */
async function outcome(project: string, asks: boolean, cookie?: string): Promise<{ close?: number; reason?: string; status?: number; open?: true }> {
  const ws = new WebSocket(url(project, asks), cookie ? { headers: { cookie } } : {});
  return new Promise(resolve => {
    ws.on('unexpected-response', (_req, res) => { resolve({ status: res.statusCode }); ws.terminate(); });
    ws.on('message', () => { resolve({ open: true }); ws.close(); });
    ws.on('close', (code, reason) => resolve({ close: code, reason: reason.toString() }));
    ws.on('error', () => { /* the outcome comes with the close */ });
  });
}

it('signed out: 4401 when the client asks, the bare 401 otherwise', async () => {
  expect(await outcome('alice/secret', true)).toEqual({ close: CLOSE_SIGNED_OUT, reason: 'signed out' });
  expect(await outcome('alice/secret', false)).toEqual({ status: 401 });
});

it('no access: 4403 when asked, the bare 403 otherwise', async () => {
  expect(await outcome('alice/secret', true, bob)).toEqual({ close: CLOSE_NO_ACCESS, reason: 'no access' });
  expect(await outcome('alice/secret', false, bob)).toEqual({ status: 403 });
});

it('no such encrypted project: the same 4403 (whether it exists is not said), the bare 404 for old clients', async () => {
  expect(await outcome('alice/plain', true, alice)).toEqual({ close: CLOSE_NO_ACCESS, reason: 'no access' });
  expect(await outcome('alice/none', true, bob)).toEqual({ close: CLOSE_NO_ACCESS, reason: 'no access' });
  expect(await outcome('alice/plain', false, alice)).toEqual({ status: 404 });
});

it('a member connects, asking or not', async () => {
  expect(await outcome('alice/secret', true, alice)).toEqual({ open: true });
  expect(await outcome('alice/secret', false, alice)).toEqual({ open: true });
});
