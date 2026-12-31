/**
 * API keys lent to a project (server agentshare.ts, Settings ▸ Project ▸ AI assistance): who may lend
 * and who may use one, that it stands in only for a missing connection, that the proxy decides at each
 * request from the thread it names, and that the thread reads its own project only. The Claude engine
 * runs a real turn on a lent key (Claude Code against a stand-in Anthropic API).
 */
import { describe, it, expect, afterAll } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import http from 'node:http';
import express from 'express';

const ROOT = join(process.env.OVERLYX_SCRATCH ?? tmpdir(), 'overlyx-agent-key-shares-test');
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(join(ROOT, 'projects', 'owner', 'p'), { recursive: true });
writeFileSync(join(ROOT, 'projects', 'owner', 'p', 'paper.tex'), '\\documentclass{article}\n\\begin{document}\nHello.\n\\end{document}\n');
process.env.OVERLYX_DATA_DIR = join(ROOT, 'data');
process.env.OVERLYX_PROJECTS_DIR = join(ROOT, 'projects');
process.env.OVERLYX_CODEX_BIN = resolve(process.cwd(), 'scripts/codex-stub.mjs');
// (the stand-in engines run as the server's own user — tests/agent-sandbox.test.ts runs the real ones as agent uids under root)
process.env.OVERLYX_AGENT_USERS = 'off';

/* the providers' stand-in: keys are checked, models listed, model requests echo the credential they arrived with */
const seen: { path: string; auth: string; key: string }[] = [];
const upstream = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => {
    const auth = String(req.headers.authorization ?? ''), key = String(req.headers['x-api-key'] ?? '');
    seen.push({ path: `${req.method} ${req.url}`, auth, key });
    const json = (status: number, v: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
    const good = /good/.test(auth + key);
    if (req.url?.startsWith('/openai/v1/models')) return good ? json(200, { data: [] }) : json(401, { error: { message: 'bad key' } });
    if (req.url?.startsWith('/openrouter/v1/key')) return good ? json(200, { data: { label: 'x' } }) : json(401, { error: { message: 'bad key' } });
    if (req.url?.startsWith('/openrouter/v1/models')) return json(200, { data: [
      { id: 'anthropic/claude-sonnet-9', name: 'Anthropic: Claude Sonnet 9', created: 30, supported_parameters: ['tools', 'reasoning'] },
      { id: 'anthropic/claude-sonnet-9:batch', name: 'batch', created: 30, supported_parameters: ['tools', 'reasoning'] },
      { id: 'google/gemini-9-pro', name: 'Google: Gemini 9 Pro', created: 20, supported_parameters: ['tools', 'reasoning'] },
      { id: 'google/gemini-9-image', name: 'Google: Gemini 9 Image', created: 25, supported_parameters: ['tools', 'reasoning'] },
      { id: 'openai/gpt-9-chat', name: 'OpenAI: GPT-9 Chat', created: 10, supported_parameters: ['temperature'] },
    ] });
    if (req.url?.startsWith('/anthropic/v1/models')) {
      if (!good) return json(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
      return json(200, { data: [{ type: 'model', id: 'claude-test-9', display_name: 'Claude Test 9', created_at: '2026-10-01T00:00:00Z' }], has_more: false, first_id: 'claude-test-9', last_id: 'claude-test-9' });
    }
    if (req.url?.startsWith('/anthropic/v1/messages')) {
      if (req.url.includes('count_tokens')) return json(200, { input_tokens: 1 });
      const j = JSON.parse(body || '{}');
      if (!j.stream) return json(200, { id: 'm', type: 'message', role: 'assistant', model: j.model, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ev = (e: string, d: object) => res.write(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`);
      ev('message_start', { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
      ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello from ' } });
      ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Claude.' } });
      ev('content_block_stop', { type: 'content_block_stop', index: 0 });
      ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } });
      ev('message_stop', { type: 'message_stop' });
      res.end();
      return;
    }
    if (req.url?.includes('/v1/responses')) return json(200, { echo: { auth, body: JSON.parse(body || '{}') }, output: [{ type: 'message', content: [{ type: 'output_text', text: `oa:${JSON.parse(body || '{}').model}` }] }] });
    if (req.url?.includes('/v1/chat/completions')) return json(200, { choices: [{ message: { content: `or:${JSON.parse(body || '{}').model}:${auth}` } }] });
    json(404, {});
  });
});
await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r));
const up = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`;
process.env.OVERLYX_LLM_UPSTREAM_OPENAI = `${up}/openai`;
process.env.OVERLYX_LLM_UPSTREAM_OPENROUTER = `${up}/openrouter`;
process.env.OVERLYX_LLM_UPSTREAM_ANTHROPIC = `${up}/anthropic`;

const { agentRoutes, shutdownAgents, forgetGuestAgent } = await import('../packages/server/src/agent.ts');
const { llmProxy, listenInternal, mintInternalToken } = await import('../packages/server/src/agentnet.ts');
const { createUser, createGuest } = await import('../packages/server/src/auth.ts');
const { registerProject } = await import('../packages/server/src/access.ts');
const { db } = await import('../packages/server/src/db.ts');
const { addMember, createLink, acceptLink, adoptGuest } = await import('../packages/server/src/access.ts');
const { codexSignedIn, signInOver, SIGN_IN_OVER } = await import('../packages/server/src/agentshare.ts');
const { setKey, removeKey } = await import('../packages/server/src/agentkeys.ts');

const owner = createUser('owner', 'Owner', 'pw');
const other = createUser('olga', 'Olga', 'pw');
registerProject('owner/p', owner.id);

const users = { owner, olga: other } as Record<string, { id: number; username: string }>;
const app = express();
app.use('/internal/llm', llmProxy());
app.use(express.json());
app.use((req, _res, next) => { (req as any).user = { ...users[String(req.headers['x-user'] ?? 'owner')], name: 'x', color: '#000', isAdmin: false }; next(); });
app.use('/api', agentRoutes());
const server = http.createServer(app);
await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const base = `${origin}/api`;
// the sandboxed Claude engine's way in: the MCP tools stand-in (the proxy is the real one)
const mcpSeen: string[] = [];
const mcp = express.Router();
mcp.use(express.json(), (req, res) => {
  mcpSeen.push(String(req.headers['x-overlyx-thread'] ?? ''));
  const j = req.body ?? {};
  if (j.method === 'initialize') { res.json({ jsonrpc: '2.0', id: j.id, result: { protocolVersion: j.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'stub', version: '1' } } }); return; }
  if (j.method === 'tools/list') { res.json({ jsonrpc: '2.0', id: j.id, result: { tools: [] } }); return; }
  res.status(202).end();
});
const internal = listenInternal(mcp);

afterAll(() => { shutdownAgents(); server.close(); internal.close(); upstream.close(); rmSync(ROOT, { recursive: true, force: true }); });

const asUser = (u: string) => ({ 'x-user': u, 'content-type': 'application/json' });
const call = async (method: string, path: string, body?: unknown, u = 'owner') => { const r = await fetch(base + path, { method, headers: asUser(u), ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: r.status, body: await r.json() }; };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));


const P = '/projects/owner%2Fp/agent';
const { toSessionUser } = await import('../packages/server/src/auth.ts');
registerProject('owner/other', owner.id);
addMember('owner/p', 'olga', 'edit', toSessionUser(owner as never));
addMember('owner/other', 'olga', 'edit', toSessionUser(owner as never));
await setKey(owner.id, 'openrouter', 'sk-or-good-owner');

const keyOfThread = (tid: string) => (db.prepare('SELECT mcp_key FROM agent_threads WHERE thread_id = ?').get(tid) as { mcp_key: string }).mcp_key;
const ask = async (userId: number, thread?: string) => {
  const r = await fetch(`${origin}/internal/llm/openrouter/v1/responses`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${mintInternalToken(userId)}`, ...(thread ? { 'x-overlyx-thread': thread } : {}) }, body: '{"model":"m"}' });
  return r.ok ? ((await r.json()) as { echo: { auth: string } }).echo.auth : r.status;
};

describe('a key lent to a project', () => {
  let tid = '', thread = '';

  it('is nobody else\'s until its owner lends it; only one\'s own keys can be lent', async () => {
    expect((await call('GET', '/agent/status?project=owner%2Fp', undefined, 'olga')).body.authenticated).toBe(false);
    expect((await call('POST', `${P}/threads`, { provider: 'openrouter', model: 'x' }, 'olga')).status).toBe(400);
    expect((await call('PUT', `${P}/key-shares/openrouter`, { shared: true }, 'olga')).status).toBe(404);
    expect((await call('PUT', `${P}/key-shares/openai`, { shared: true })).status).toBe(404);
    expect((await call('PUT', `${P}/key-shares/openrouter`, { shared: true })).body.mine).toEqual([{ provider: 'openrouter', hint: '…wner', shared: true, scope: 'project', guests: true, some: false, elsewhere: false }]);
  });

  it('gives the project\'s other editors a connection there, and shows whose — not the key', async () => {
    const st = (await call('GET', '/agent/status?project=owner%2Fp', undefined, 'olga')).body;
    expect(st.authenticated).toBe(true);
    expect(st.providers.openrouter).toEqual({ connected: true, hint: null, sharedBy: 'Owner' });
    expect((await call('GET', '/agent/models?project=owner%2Fp', undefined, 'olga')).body.models.length).toBeGreaterThan(0);
    expect((await call('GET', `${P}/key-shares`, undefined, 'olga')).body).toEqual({ mine: [], others: [{ provider: 'openrouter', name: 'Owner' }], exceptions: null });
    // in that project only
    expect((await call('GET', '/agent/status', undefined, 'olga')).body.authenticated).toBe(false);
    expect((await call('GET', '/agent/status?project=owner%2Fother', undefined, 'olga')).body.authenticated).toBe(false);
    expect((await call('POST', '/projects/owner%2Fother/agent/threads', { provider: 'openrouter', model: 'x' }, 'olga')).status).toBe(400);
  });

  it('starts threads that read the project only, whatever is asked for', async () => {
    const r = await call('POST', `${P}/threads`, { provider: 'openrouter', model: 'google/gemini-9-pro', scope: 'all' }, 'olga');
    expect(r.body).toMatchObject({ provider: 'openrouter', scope: 'project' });
    tid = r.body.id; thread = keyOfThread(tid);
    expect((await call('POST', `${P}/threads/${tid}/scope`, { scope: 'all' }, 'olga')).body.scope).toBe('project');
    // codex names the thread on its model requests
    const log = readFileSync(join(ROOT, 'data', 'agent-home', String(other.id), 'thread-params.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    expect(log.find(l => l.method === 'thread/start' && l.threadId === tid).config['model_providers.overlyx-openrouter.http_headers']).toEqual({ 'X-OverLyX-Thread': thread });
  });

  it('is put on requests of such a thread, and of nothing else', async () => {
    expect(await ask(other.id, thread)).toBe('Bearer sk-or-good-owner');
    expect(await ask(other.id)).toBe(401);
    expect(await ask(other.id, 'made-up')).toBe(401);
    const stranger = createUser('sam', 'Sam', 'pw');
    expect(await ask(stranger.id, thread)).toBe(401);   // someone else's thread
  });

  it('gives way to a key of one\'s own for that provider', async () => {
    await setKey(other.id, 'openrouter', 'sk-or-good-olga');
    expect(await ask(other.id, thread)).toBe('Bearer sk-or-good-olga');
    expect((await call('GET', '/agent/status?project=owner%2Fp', undefined, 'olga')).body.providers.openrouter.sharedBy).toBeUndefined();
    removeKey(other.id, 'openrouter');
    await setKey(other.id, 'openai', 'sk-good-olga');   // on another provider
    // … the lent one stays on offer beside it (the client's default is one's own)
    expect(await ask(other.id, thread)).toBe('Bearer sk-or-good-owner');
    expect((await call('GET', '/agent/status?project=owner%2Fp', undefined, 'olga')).body.providers).toMatchObject({ openai: { connected: true }, openrouter: { connected: true, sharedBy: 'Owner' } });
    removeKey(other.id, 'openai');
    expect(await ask(other.id, thread)).toBe('Bearer sk-or-good-owner');
  });

  it('a ChatGPT sign-in OpenAI no longer renews is no connection, until the next sign-in', () => {
    const file = join(ROOT, 'data', 'agent-home', String(other.id), 'auth.json');
    const had = existsSync(file);
    if (!had) writeFileSync(file, '{}');
    expect(codexSignedIn(other.id)).toBe(true);
    expect(SIGN_IN_OVER.test('ERROR codex_login::auth::manager: Failed to refresh token: Your access token could not be refreshed. Please log out and sign in again.')).toBe(true);
    expect(SIGN_IN_OVER.test('Failed to refresh token: connection reset')).toBe(false);
    signInOver(other.id);
    expect(codexSignedIn(other.id)).toBe(false);
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    expect(codexSignedIn(other.id)).toBe(true);
    if (!had) rmSync(file);
  });

  it('ends for a viewer, when it is taken back, and with the key', async () => {
    db.prepare("UPDATE project_members SET role = 'view' WHERE project = 'owner/p' AND user_id = ?").run(other.id);
    expect(await ask(other.id, thread)).toBe(401);
    db.prepare("UPDATE project_members SET role = 'edit' WHERE project = 'owner/p' AND user_id = ?").run(other.id);
    expect(await ask(other.id, thread)).toBe('Bearer sk-or-good-owner');
    await call('PUT', `${P}/key-shares/openrouter`, { shared: false });
    expect(await ask(other.id, thread)).toBe(401);
    await call('PUT', `${P}/key-shares/openrouter`, { shared: true });
    removeKey(owner.id, 'openrouter');
    await setKey(owner.id, 'openrouter', 'sk-or-good-new');   // a new key is not lent because the old one was
    expect(await ask(other.id, thread)).toBe(401);
  });

  it('is for guests with an edit link too, unless its owner leaves them out', async () => {
    const guest = createGuest('Gil');
    const link = createLink('owner/p', 'edit', toSessionUser(owner as never)), look = createLink('owner/p', 'view', toSessionUser(owner as never));
    const g = toSessionUser(guest), viewer = toSessionUser(createGuest());
    users.gil = g as never; users.vic = viewer as never;
    acceptLink(link.token, g); acceptLink(look.token, viewer);
    await call('PUT', `${P}/key-shares/openrouter`, { shared: true });
    const st = (await call('GET', '/agent/status?project=owner%2Fp', undefined, 'gil')).body;
    expect(st).toMatchObject({ guest: true, authenticated: true, providers: { openrouter: { connected: true, sharedBy: 'Owner' } } });
    expect((await call('GET', '/agent/status?project=owner%2Fp', undefined, 'vic')).body.authenticated).toBe(false);
    expect((await call('POST', `${P}/threads`, { provider: 'openrouter', model: 'x' }, 'vic')).status).toBe(403);
    expect((await call('POST', `${P}/threads`, {}, 'gil')).status).toBe(403);   // no ChatGPT, only the lent key
    const t = (await call('POST', `${P}/threads`, { provider: 'openrouter', model: 'google/gemini-9-pro', scope: 'all' }, 'gil')).body;
    expect(t.scope).toBe('project');
    expect(await ask(g.id, keyOfThread(t.id))).toBe('Bearer sk-or-good-new');
    // their own threads only, though others' read this project alone
    expect((await call('GET', `${P}/threads`, undefined, 'gil')).body.threads.map((x: { id: string }) => x.id)).toEqual([t.id]);
    expect((await call('GET', `${P}/threads/${tid}`, undefined, 'gil')).status).toBe(403);
    // they lend nothing
    expect((await call('PUT', `${P}/key-shares/openrouter`, { shared: true }, 'gil')).status).toBe(403);
    // left out by the lender: at the next request
    expect((await call('PUT', `${P}/key-shares/openrouter`, { shared: true, guests: false })).body.mine).toMatchObject([{ shared: true, guests: false }]);
    expect(await ask(g.id, keyOfThread(t.id))).toBe(401);
    expect((await call('POST', `${P}/threads/${t.id}/turn`, { text: 'hi' }, 'gil')).status).toBe(403);
    expect(await ask(other.id, thread)).toBe('Bearer sk-or-good-new');
    // gone with the guest
    forgetGuestAgent(g.id);
    expect(db.prepare('SELECT COUNT(*) AS n FROM agent_threads WHERE user_id = ?').get(g.id)).toEqual({ n: 0 });
    expect(existsSync(join(ROOT, 'data', 'agent-home', String(g.id)))).toBe(false);
  });

  it('stops with its owner\'s access', async () => {
    await call('PUT', `${P}/key-shares/openrouter`, { shared: true });
    const lender = createUser('lena', 'Lena', 'pw');
    users.lena = lender;
    addMember('owner/p', 'lena', 'edit', toSessionUser(owner as never));
    await setKey(lender.id, 'openrouter', 'sk-or-good-lena');
    await call('PUT', `${P}/key-shares/openrouter`, { shared: false });
    await call('PUT', `${P}/key-shares/openrouter`, { shared: true }, 'lena');
    expect(await ask(other.id, thread)).toBe('Bearer sk-or-good-lena');
    db.prepare("DELETE FROM project_members WHERE project = 'owner/p' AND user_id = ?").run(lender.id);
    expect(await ask(other.id, thread)).toBe(401);
  });
});

describe('whom a key is for', () => {
  const K = 'Bearer sk-or-good-new';
  const lentIn = async (project: string, u: string) => !!(await call('GET', `/agent/status?project=${encodeURIComponent(project)}`, undefined, u)).body.providers.openrouter.sharedBy;
  const put = (scope: string, guests = true, project = 'owner/p', u = 'owner') => call('PUT', `/projects/${encodeURIComponent(project)}/agent/key-shares/openrouter`, { scope, guests }, u);
  const except = (to: object, on: boolean, u = 'owner') => call('PUT', `${P}/key-exceptions`, { ...to, on }, u);
  const mine = async () => (await call('GET', `${P}/key-shares`)).body.mine[0];

  it('all projects its account owns, one kept out; never projects of others', async () => {
    await put('off');
    expect([await lentIn('owner/p', 'olga'), await lentIn('owner/other', 'olga')]).toEqual([false, false]);
    expect((await put('all')).body.mine[0]).toMatchObject({ scope: 'all', shared: true });
    expect([await lentIn('owner/p', 'olga'), await lentIn('owner/other', 'olga')]).toEqual([true, true]);
    // somebody adds the lender to a project of theirs
    registerProject('olga/trap', other.id);
    addMember('olga/trap', 'owner', 'edit', toSessionUser(other as never));
    expect(await lentIn('olga/trap', 'olga')).toBe(false);
    expect((await put('all', true, 'olga/trap')).status).toBe(403);
    await put('off');
    expect([await lentIn('owner/p', 'olga'), await lentIn('owner/other', 'olga')]).toEqual([false, true]);
    expect(await mine()).toMatchObject({ scope: 'off', elsewhere: true });
    expect((await call('GET', '/agent/key-sharing')).body.keys).toMatchObject([{ all: true, projects: [], except: ['owner/p'] }]);
    await put('project');
    expect([await lentIn('owner/p', 'olga'), await lentIn('owner/other', 'olga')]).toEqual([true, false]);
    expect((await call('PUT', '/agent/key-sharing/openrouter', { all: true })).body.keys[0].all).toBe(true);
    await call('PUT', '/agent/key-sharing/openrouter', { all: false });
    await put('off');
    expect((await call('GET', '/agent/key-sharing')).body.keys).toMatchObject([{ all: false, projects: [], except: [] }]);
  });

  it('guests left out of one project only', async () => {
    const gus = toSessionUser(createGuest('Gus')); users.gus = gus as never;
    for (const p of ['owner/p', 'owner/other']) acceptLink(createLink(p, 'edit', toSessionUser(owner as never)).token, gus);
    await put('all');
    await put('all', false);
    expect([await lentIn('owner/p', 'gus'), await lentIn('owner/other', 'gus'), await lentIn('owner/p', 'olga')]).toEqual([false, true, true]);
    await call('PUT', '/agent/key-sharing/openrouter', { all: false });
    expect(await lentIn('owner/p', 'olga')).toBe(false);
  });

  it('single people and links, either way: the person before the link before the project', async () => {
    const link = createLink('owner/p', 'edit', toSessionUser(owner as never)).token;
    const gia = toSessionUser(createGuest('Gia')); users.gia = gia as never;
    acceptLink(link, gia);
    // off, but for one link
    await put('off');
    expect((await except({ link }, true)).body.exceptions).toMatchObject({ links: { [link]: true }, people: { [gia.id]: true, [other.id]: false } });
    expect([await lentIn('owner/p', 'gia'), await lentIn('owner/p', 'olga')]).toEqual([true, false]);
    expect(await mine()).toMatchObject({ scope: 'off', some: true });
    await except({ user: gia.id }, false);
    expect(await lentIn('owner/p', 'gia')).toBe(false);
    await except({ user: gia.id }, true);
    expect(await lentIn('owner/p', 'gia')).toBe(true);
    // on, but for one person — also at the proxy
    await put('project');
    const t = (await call('POST', `${P}/threads`, { provider: 'openrouter', model: 'google/gemini-9-pro' }, 'olga')).body;
    expect(await ask(other.id, keyOfThread(t.id))).toBe(K);
    await except({ user: other.id }, false);
    expect(await ask(other.id, keyOfThread(t.id))).toBe(401);
    expect(await lentIn('owner/p', 'gia')).toBe(true);
    // a guest who signs in brings what was said of them along
    await except({ user: gia.id }, false);
    const acct = createUser('gia2', 'Gia', 'pw'); users.gia2 = acct;
    adoptGuest(gia, acct.id);
    expect(await lentIn('owner/p', 'gia2')).toBe(false);
    // the owner's alone to say, and only of editors and editing links of the project
    expect((await except({ user: other.id }, true, 'olga')).status).toBe(403);
    expect((await except({ user: 99999 }, true)).status).toBe(404);
    expect((await except({ link: createLink('owner/other', 'edit', toSessionUser(owner as never)).token }, true)).status).toBe(404);
    await except({ user: other.id }, true);
    expect(await ask(other.id, keyOfThread(t.id))).toBe(K);
    await put('off');
  });
});

const claudeInstalled = (() => {
  try { execFileSync('bwrap', ['--version'], { stdio: 'ignore' }); } catch { return false; }
  return existsSync(resolve(process.cwd(), 'node_modules/@anthropic-ai/claude-agent-sdk/package.json'));
})();

describe.skipIf(!claudeInstalled)('a Claude engine thread on a lent Anthropic key', () => {
  it('runs a turn: Claude Code names the thread, the proxy adds the lender\'s key', async () => {
    await setKey(owner.id, 'anthropic', 'sk-ant-good-owner');
    await call('PUT', `${P}/key-shares/anthropic`, { shared: true });
    const t = await call('POST', `${P}/threads`, { provider: 'anthropic', model: 'claude-test-9' }, 'olga');
    expect(t.status).toBe(200);
    const before = seen.length;
    expect((await call('POST', `${P}/threads/${t.body.id}/turn`, { text: 'say hello' }, 'olga')).status).toBe(200);
    let turn: { status: string; items: { type: string; text?: string }[] } | undefined;
    for (let i = 0; i < 120 && turn?.status !== 'completed'; i++) { await sleep(500); turn = (await call('GET', `${P}/threads/${t.body.id}`, undefined, 'olga')).body.thread.turns[0]; }
    expect(turn?.items.find(i => i.type === 'agentMessage')?.text).toBe('Hello from Claude.');
    const requests = seen.slice(before).filter(s => s.path.startsWith('POST /anthropic/v1/messages'));
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every(s => s.key === 'sk-ant-good-owner')).toBe(true);
  }, 90_000);
});
