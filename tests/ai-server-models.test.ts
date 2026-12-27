/**
 * Which models the server's OpenRouter key runs (ai.ts pickModel, the one place a request's model id
 * becomes a model the server pays for): the listed ones and the configured defaults for everyone, any
 * id for an administrator; an account's own OpenRouter key runs any id. Autocomplete runs on
 * the account's own key only. Autocomplete, ⌘J rewrite and the pen's handwriting against a stand-in of OpenRouter that records which key and model it got.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import http from 'node:http';

const ROOT = join(process.env.OVERLYX_SCRATCH ?? tmpdir(), 'overlyx-ai-server-models-test');
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(join(ROOT, 'projects', 'u', 'p'), { recursive: true });
process.env.OVERLYX_DATA_DIR = join(ROOT, 'data');
process.env.OVERLYX_PROJECTS_DIR = join(ROOT, 'projects');

/* OpenRouter's stand-in: the server's key under /server, an account's own key under /openrouter */
const seen: { path: string; auth: string; model?: string }[] = [];
const upstream = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => {
    const auth = String(req.headers.authorization ?? '');
    const model = body ? (JSON.parse(body) as { model?: string }).model : undefined;
    seen.push({ path: `${req.method} ${req.url}`, auth, model });
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/openrouter/v1/key') { res.end(JSON.stringify({ data: { label: 'x' } })); return; }
    res.end(JSON.stringify({ choices: [{ message: { content: '{"latex": ["x"]}' } }] }));
  });
});
await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r));
const up = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`;
process.env.OPENROUTER_API_URL = `${up}/server`;
process.env.OPENROUTER_API_KEY = 'server-key';
process.env.OVERLYX_LLM_UPSTREAM_OPENROUTER = `${up}/openrouter`;
process.env.OVERLYX_AI_MODEL = 'google/configured-default';

const ai = await import('../packages/server/src/ai.ts');
const { manager } = await import('../packages/server/src/docs.ts');
const { createUser } = await import('../packages/server/src/auth.ts');
const { setKey } = await import('../packages/server/src/agentkeys.ts');

afterAll(() => { upstream.close(); rmSync(ROOT, { recursive: true, force: true }); });

writeFileSync(join(ROOT, 'projects', 'u', 'p', 'paper.tex'), '\\documentclass{article}\n\\begin{document}\nThe exponent grows.\n\\end{document}\n');
const doc = await manager.open('u/p/paper.tex');

const person = createUser('person', 'Person', 'pw');
const owner = createUser('owner', 'Owner', 'pw', { isAdmin: true });
const withKey = createUser('haskey', 'Has Key', 'pw');
await setKey(withKey.id, 'openrouter', 'sk-or-own');
const asker = (u: { id: number; is_admin: number }) => ({ id: u.id, isAdmin: !!u.is_admin });
const UNLISTED = 'openai/o9-pro-max';
const last = () => seen[seen.length - 1];
const rewrite = (u: { id: number; is_admin: number }, model?: string) => ai.rewrite(doc, { instruction: 'x', content: [], source: { text: 'a' }, model, user: asker(u) });
const complete = (u: { id: number; is_admin: number }, model?: string) => ai.complete(doc, { kind: 'math', before: 'a', after: '', formula: 'a⟦CURSOR⟧', model, user: asker(u) });

describe('models on the server\'s key', () => {
  it('a listed model and the configured default are accepted for anybody', async () => {
    await rewrite(person, 'anthropic/claude-haiku-4.5');
    expect(last()).toMatchObject({ path: 'POST /server/chat/completions', auth: 'Bearer server-key', model: 'anthropic/claude-haiku-4.5' });
    await rewrite(person, 'google/configured-default');
    expect(last().model).toBe('google/configured-default');
    await rewrite(person);
    expect(last().model).toBe('google/configured-default');
    expect(ai.serverModels()).toEqual(expect.arrayContaining([...ai.MODELS.map(m => m.id), 'google/configured-default']));
    expect(ai.aiStatus(asker(person)).anyModel).toBe(false);
    expect(ai.aiStatus(asker(owner)).anyModel).toBe(true);
  });

  it('an unlisted model is refused on the server\'s key before anything is sent — autocomplete, rewrite and the pen alike', async () => {
    const before = seen.length;
    await expect(rewrite(person, UNLISTED)).rejects.toMatchObject({ status: 403 });
    await expect(rewrite(person, `overlyx:${UNLISTED}`)).rejects.toMatchObject({ status: 403 });
    await expect(ai.rewrite(doc, { instruction: 'x', content: [], model: UNLISTED, user: asker(person) })).rejects.toMatchObject({ status: 403 });
    await expect(ai.recognizeInk({ image: 'data:image/png;base64,iVBORw0KGgo=', model: UNLISTED, user: asker(person) })).rejects.toMatchObject({ status: 403 });
    // no asker is no administrator
    expect(() => ai.pickModel(UNLISTED, 'x/y')).toThrow(/own OpenRouter key/);
    expect(seen.length).toBe(before);
  });

  it('an unlisted model runs on the account\'s own OpenRouter key', async () => {
    await complete(withKey, `openrouter:${UNLISTED}`);
    expect(last()).toMatchObject({ path: 'POST /openrouter/v1/chat/completions', auth: 'Bearer sk-or-own', model: UNLISTED });
    // …but not on the server's key, for the same account
    await expect(rewrite(withKey, UNLISTED)).rejects.toMatchObject({ status: 403 });
  });

  it('autocomplete never runs on the server\'s key — not on its default, a listed model or for an administrator', async () => {
    const before = seen.length;
    for (const who of [person, withKey, owner]) for (const m of [undefined, 'anthropic/claude-haiku-4.5', 'overlyx:google/configured-default', 'chatgpt:gpt-5']) await expect(complete(who, m)).rejects.toMatchObject({ status: 403 });
    // no key on the account
    await expect(complete(person, 'openrouter:google/configured-default')).rejects.toMatchObject({ status: 400 });
    expect(seen.length).toBe(before);
  });

  it('an administrator may run any model on the server\'s key', async () => {
    await rewrite(owner, UNLISTED);
    expect(last()).toMatchObject({ path: 'POST /server/chat/completions', auth: 'Bearer server-key', model: UNLISTED });
    expect(ai.pickModel('not an id', 'x/y', asker(owner))).toBe('x/y');
  });
});
