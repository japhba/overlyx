/**
 * What a guest may reach under /api (packages/server/src/guests.ts): an allow-list, everything else
 * refused. Every route registered on the api router is classified here — the project, document and
 * encrypted-project routes are open (each checks the guest's role), minus the agent's and the AI's;
 * of the rest only the table below. A route added later is closed to guests until guests.ts lists it,
 * so a new route does not fail this test — a change of the list does. Then the rule in Express, which
 * matches routes regardless of case and of a trailing slash: the deny-list it replaced let
 * `POST /api/PROJECTS`, `/api/git/tokens/` and `/projects/x/Agent/threads` through to their routes.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { guestMay } from '../packages/server/src/guests.ts';

const SRC = join(__dirname, '..', 'packages', 'server', 'src');
/** the files whose routes are mounted on the api router (index.ts `api.use(…)`, mountTandem) */
const API_FILES = ['index.ts', 'feedback.ts', 'googlefonts.ts', 'myfonts.ts', 'usage.ts', 'agent.ts', 'mcpAgents.ts', 'e2e/routes.ts', 'gdocs/routes.ts', 'lesswrong/routes.ts', 'zotero.ts', 'library.ts', 'tandem.ts'];

/** the routes besides a project's, a document's and the encrypted projects' that a guest's editor uses */
const GUEST_OTHER = new Set([
  'GET /projects', 'GET /resolve', 'POST /resolve', 'GET /search',
  'GET /settings', 'GET /keys', 'GET /prefs', 'GET /ai/status', 'GET /ai/linked', 'GET /bib/sources', 'GET /gdocs/status', 'GET /lesswrong/status',
  'GET /agent/status', 'GET /agent/models',   // (a key lent to guests: agentshare.ts)
  'GET /feedback/info', 'GET /vscode-extension', 'GET /users/:id/avatar', 'GET /snippets/:key.svg',
  'GET /fonts/catalog', 'GET /fonts/google.css', 'GET /fonts/google/:slug/:file', 'GET /fonts/info', 'GET /fonts/sample', 'GET /fonts/mine',
  'POST /client-error', 'POST /client-glitch', 'POST /client-typeset', 'POST /usage',
]);
/** what spends the server's own keys or the owner's attention: never a guest's */
const SPENDS = ['POST /ai/ink', 'POST /ai/transcribe', 'POST /ai/emoji', 'POST /docs/*/ai/rewrite', 'POST /docs/*/ai/complete', 'POST /docs/*/ai/merge', 'POST /docs/*/ai-repair', 'POST /docs/*/ai-repair/apply', 'GET /bib/search', 'POST /feedback'];

function sample(route: string): string {
  return route
    .replace(/^\/docs\/\*/, '/docs/jan%2Fpaper%2Fmain.tex')
    .replace(/\*/g, 'figs/a.png')
    .replace(/:project/g, 'jan%2Fpaper')
    .replace(/:id\([^)]*\)/g, '1').replace(/:id\b/g, '1')
    .replace(/:key\.svg/, 'k.svg')
    .replace(/:\w+/g, 'x');
}
/** the built-in agent's threads and events, on a key lent to the project and its guests — not lending, keys or sign-ins */
const GUEST_AGENT = /^\/projects\/:project\/agent\/(threads(\/|$)|events$)/;
const expected = (method: string, route: string) =>
  /^\/docs\//.test(route) ? !/\/(ai\/[a-z]+|ai-repair(\/apply)?)$/.test(route)
    : /^\/projects\/:project(\/|$)/.test(route) ? !/^\/projects\/:project\/agent(\/|$)/.test(route) || GUEST_AGENT.test(route)
      : /^\/e2e\//.test(route) ? true
        : GUEST_OTHER.has(`${method} ${route}`);

describe('guests', () => {
  const routes: [string, string][] = [];
  for (const f of API_FILES) {
    for (const m of readFileSync(join(SRC, f), 'utf8').matchAll(/\b(?:api|r)\.(get|post|put|patch|delete)\(\s*(['"`])(\/[^'"`]*)\2/g)) routes.push([m[1].toUpperCase(), m[3]]);
  }

  it('reach the project, document and encrypted-project routes, and of the rest only what the editor around them needs', () => {
    expect(routes.length).toBeGreaterThan(200);
    const wrong = routes.filter(([m, r]) => guestMay(m, sample(r)) !== expected(m, r)).map(([m, r]) => `${m} ${r} → ${guestMay(m, sample(r)) ? 'open' : 'refused'}`);
    expect(wrong).toEqual([]);
    // (every entry of the table is a route that exists)
    for (const k of GUEST_OTHER) expect(routes.some(([m, r]) => `${m} ${r}` === k), k).toBe(true);
  });

  it('spend none of the server\'s keys', () => {
    for (const k of SPENDS) {
      const [m, r] = k.split(' ');
      expect(routes.some(([rm, rr]) => rm === m && rr === r), `${k} exists`).toBe(true);
      expect(guestMay(m, sample(r)), k).toBe(false);
    }
  });

  it('are refused in whatever case and with whatever trailing slash Express would route', async () => {
    // the api router as index.ts builds it: a user, then the guest rule, then routes (Express: case-insensitive, not strict)
    const api = express.Router();
    api.use((req, res, next) => { if (req.headers['x-guest'] === '1' && !guestMay(req.method, req.path)) { res.status(403).end(); return; } next(); });
    const reached = (req: express.Request, res: express.Response) => { res.status(200).send(req.route.path); };
    api.get('/projects', reached); api.post('/projects', reached); api.post('/import/zip', reached); api.post('/git/tokens', reached);
    api.get('/users', reached); api.post('/ai/ink', reached); api.get('/bib/search', reached);
    api.post('/projects/:project/agent/threads', reached); api.get('/projects/:project/events', reached);
    api.put('/projects/:project/agent/key-shares/:provider', reached); api.put('/agent/keys/:provider', reached); api.post('/agent/login', reached);
    api.post('/docs/*/ai/rewrite', reached); api.post('/docs/*/source', reached); api.get('/e2e/me', reached);
    const app = express(); app.use('/api', api);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(r => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    const status = async (method: string, path: string, guest = true) => (await fetch(base + path, { method, headers: guest ? { 'x-guest': '1' } : {} })).status;
    try {
      for (const [m, p] of [['POST', '/projects'], ['POST', '/projects/'], ['POST', '/PROJECTS'], ['POST', '/Import/zip'], ['POST', '/import/zip/'], ['POST', '/GIT/tokens'], ['POST', '/git/tokens/'],
        ['GET', '/users/'], ['GET', '/Users'], ['POST', '/ai/ink'], ['POST', '/AI/Ink/'], ['GET', '/bib/search'], ['GET', '/Bib/Search'],
        ['PUT', '/projects/jan%2Fpaper/agent/key-shares/anthropic'], ['PUT', '/projects/jan%2Fpaper/AGENT/Key-Shares/anthropic/'], ['PUT', '/agent/keys/anthropic'], ['POST', '/Agent/login/'],
        ['POST', '/docs/jan%2Fpaper%2Fmain.tex/ai/rewrite'], ['POST', '/docs/jan%2Fpaper%2Fmain.tex/AI/Rewrite'], ['POST', '/docs/jan%2Fpaper%2Fmain.tex/ai/rewrite/']]) {
        expect(await status(m, p), `${m} ${p}`).toBe(403);
        expect(await status(m, p, false), `${m} ${p} (an account)`).toBe(200);
      }
      for (const [m, p] of [['GET', '/projects'], ['GET', '/projects/'], ['GET', '/projects/jan%2Fpaper/events'], ['POST', '/docs/jan%2Fpaper%2Fmain.tex/source'], ['GET', '/e2e/me'],
        // (a folder called "agent" or "ai" is a folder of the project, not the agent's route)
        ['GET', '/projects/jan%2Fpaper/events']]) expect(await status(m, p), `${m} ${p}`).toBe(200);
      expect(guestMay('GET', '/projects/jan%2Fpaper/file/agent/notes.tex')).toBe(true);
      expect(guestMay('GET', '/docs/jan%2Fpaper%2Fai%2Fnotes.tex/meta')).toBe(true);
    } finally { server.close(); }
  });
});
