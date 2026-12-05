/**
 * Signing out ends that browser's session on the server (auth.ts `/logout`, sessiongen.ts endSession):
 * until 5 Dec 2026 it only cleared the browser's cookie, and a copy of the cookie stayed good for 30
 * days (renewed, for ever). Now the cookie's session id is ended: the cookie, its copies and its
 * renewals sign nobody in, an editor the session had open is closed — and the account's other
 * browsers stay signed in, their editors open.
 */
import { describe, it, expect, vi, afterAll } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import jwt from 'jsonwebtoken';
import { WebSocket } from 'ws';

const ROOT = vi.hoisted(() => {
  const root = (process.env.OVERLYX_SCRATCH ?? process.env.TMPDIR ?? '/tmp') + '/overlyx-session-logout-test';
  process.env.OVERLYX_DATA_DIR = root + '/data';
  process.env.OVERLYX_PROJECTS_DIR = root + '/projects';
  process.env.OVERLYX_DOC_WORKERS = '0';
  process.env.OVERLYX_AGENT_USERS = 'off';
  return root;
});
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(join(ROOT, 'projects', 'ada', 'p'), { recursive: true });
writeFileSync(join(ROOT, 'projects', 'ada', 'p', 'main.tex'), '\\documentclass{article}\n\\begin{document}\nHello.\n\\end{document}\n');

const { attachWebSocket } = await import('../packages/server/src/ws.ts');
const { authMiddleware, authRouter, createUser, toSessionUser, signSession, signOutElsewhere } = await import('../packages/server/src/auth.ts');
const { registerProject } = await import('../packages/server/src/access.ts');
const { JWT_SECRET } = await import('../packages/server/src/config.ts');
const { connectParams } = await import('../packages/core/src/collab/connect.ts');

vi.spyOn(console, 'log').mockImplementation(() => undefined);
const row = createUser('ada', 'Ada', null);
const ada = toSessionUser(row);
registerProject('ada/p', row.id, {});

const app = express();
app.use(authMiddleware);
app.use('/api/auth', authRouter());
app.get('/api/me', (req, res) => { res.json({ user: req.user?.username ?? null }); });
// (index.ts: under /api, signed-in accounts only)
app.post('/api/account/sign-out-elsewhere', (req, res) => { signOutElsewhere(req, res); res.json({ ok: true }); });
const server = http.createServer(app);
attachWebSocket(server);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = (server.address() as AddressInfo).port;
afterAll(() => { server.close(); rmSync(ROOT, { recursive: true, force: true }); });

const me = async (token: string) => {
  const r = await fetch(`http://127.0.0.1:${port}/api/me`, { headers: { cookie: `ol_session=${token}` } });
  return { user: (await r.json()).user as string | null, renewed: r.headers.get('set-cookie')?.match(/ol_session=([^;]+)/)?.[1] ?? null };
};
const editor = async (token: string) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?${new URLSearchParams(connectParams('ada/p/main.tex'))}`, { headers: { cookie: `ol_session=${token}` } });
  ws.on('error', () => undefined);
  await once(ws, 'message');   // open and syncing
  return ws;
};
const sidOf = (token: string) => (jwt.decode(token) as { sid?: string }).sid;

describe('signing out', () => {
  it('ends that browser\'s session — its cookie, a copy, a renewal, its open editor — and no other', async () => {
    const laptop = signSession(ada), phone = signSession(ada);
    expect(sidOf(laptop)).toBeTruthy();
    expect(sidOf(laptop)).not.toBe(sidOf(phone));
    // a renewal of the laptop's session (a month on, the same session) and a copy of its cookie
    const renewal = jwt.sign({ sub: String(ada.id), username: 'ada', sid: sidOf(laptop) }, JWT_SECRET, { expiresIn: '30d' });
    const laptopEditor = await editor(laptop), phoneEditor = await editor(phone);
    const closed = once(laptopEditor, 'close');

    const r = await fetch(`http://127.0.0.1:${port}/api/auth/logout`, { method: 'POST', headers: { cookie: `ol_session=${laptop}` } });
    expect(r.status).toBe(200);
    expect(r.headers.get('set-cookie')).toMatch(/ol_session=;/);
    const [code] = await closed;
    expect(code).toBe(4003);

    expect((await me(laptop)).user).toBeNull();
    expect((await me(renewal)).user).toBeNull();
    expect((await me(phone)).user).toBe('ada');
    await new Promise(res => setTimeout(res, 200));
    expect(phoneEditor.readyState).toBe(WebSocket.OPEN);
    phoneEditor.close();
    await once(phoneEditor, 'close');
  });

  it('a cookie from before session ids gets one at its next request, so that signing out can end it from then on', async () => {
    const legacy = jwt.sign({ sub: String(ada.id), username: 'ada' }, JWT_SECRET, { expiresIn: '30d' });
    const r = await me(legacy);
    expect(r.user).toBe('ada');
    expect(sidOf(r.renewed!)).toBeTruthy();
    // and a cookie with one is left as it is until it is a day old
    expect((await me(r.renewed!)).renewed).toBeNull();
  });
});

describe('signing out everywhere else (Settings ▸ Account)', () => {
  it('ends every other session — cookies, copies, open editors — and this browser goes on with a new cookie', async () => {
    const laptop = signSession(ada), phone = signSession(ada), copy = laptop;
    const laptopEditor = await editor(laptop), phoneEditor = await editor(phone);
    const phoneClosed = once(phoneEditor, 'close'), laptopClosed = once(laptopEditor, 'close');

    const r = await fetch(`http://127.0.0.1:${port}/api/account/sign-out-elsewhere`, { method: 'POST', headers: { cookie: `ol_session=${laptop}` } });
    expect(r.status).toBe(200);
    const fresh = r.headers.get('set-cookie')?.match(/ol_session=([^;]+)/)?.[1];
    expect(fresh).toBeTruthy();
    expect((await phoneClosed)[0]).toBe(4003);
    expect((await laptopClosed)[0]).toBe(4003);   // (its own editors connect again, with the new cookie)

    expect((await me(phone)).user).toBeNull();
    expect((await me(copy)).user).toBeNull();
    expect((await me(fresh!)).user).toBe('ada');
    const again = await editor(fresh!);
    expect(again.readyState).toBe(WebSocket.OPEN);
    again.close();
    await once(again, 'close');
  });
});
