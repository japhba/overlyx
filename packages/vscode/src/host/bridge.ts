/**
 * A local HTTP bridge for the webviews: implements the subset of the OverLyX REST API the editor
 * UI calls (`api.ts` in the client, pointed here via OVERLYX_API_BASE). Bound to 127.0.0.1 with a
 * random token in the path; CORS is open (the token is the credential, and only this machine can
 * connect).
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { URL } from 'node:url';
import { isDirectImage, isGraphicsFile, resolveGraphicsPath, toPng } from './graphics.ts';

export interface BridgeDelegate {
  usageBatch?(value: unknown): number;
  /** a formula the editor could not typeset (client editor/typesetreports.ts): to the extension's telemetry */
  typesetReport?(value: unknown): void;
  /** project name → absolute root directory (undefined: unknown project) */
  projectRoot(project: string): string | undefined;
  /** all projects with their files (the client's GET /api/projects shape, roughly) */
  projects(): { name: string; files: unknown[] }[];
  meta(docId: string): Promise<Record<string, unknown>>;
  /** current LaTeX text of a document (the open editor's state, else the file) */
  texText(docId: string): Promise<string>;
  /** the same with its source map (paragraph → character range); `spans: null` when the document is not open */
  texMap(docId: string): Promise<{ text: string; spans: ({ start: number; end: number } | null)[] | null }>;
  applySource(docId: string, text: string): Promise<{ ok: boolean; warnings: string[] }>;
  clip(docId: string, latex: string): Promise<{ blocks: unknown[]; warnings: string[] }>;
  headerGet(docId: string): Promise<{ headerLines: string[] }>;
  headerSet(docId: string, body: { headerLines?: string[]; preamble?: string; set?: Record<string, string> }): Promise<{ ok: boolean; headerLines: string[] }>;
  /** a markdown document's front matter keys (core md/typesetting.ts): read them, set some (null takes one out) */
  frontMatterGet(docId: string): Promise<{ vars: Record<string, unknown>; fonts: unknown[] }>;
  frontMatterSet(docId: string, set: Record<string, unknown>): Promise<{ ok: boolean; vars: Record<string, unknown>; headerLines: string[] }>;
  outline(docId: string): { headings: unknown[]; mtime: number };
  bibSearch(docId: string, q: string, keys: string[], limit: number): Promise<{ entries: unknown[]; total: number; matches?: number }>;
  exportDoc(docId: string, format: string): Promise<Record<string, unknown>>;
  buildStatus(docId: string, withTex: boolean): Record<string, unknown>;
  /** the check of a layout document's text boxes against its last build (core layout/check.ts) */
  layoutCheck(docId: string): unknown;
  cancelBuild(docId: string): boolean;
  pdfPath(docId: string): string | null;
  synctexView(docId: string, line: number, column: number): Promise<unknown>;
  synctexEdit(docId: string, page: number, x: number, y: number): Promise<unknown>;
  cacheDir(): string;
  /** spell checker dictionaries (dictionary-en etc. from node_modules), or null */
  dictionary(lang: string, ext: 'aff' | 'dic'): string | null;
  /** an HTML article's page on the pages' server (deliverables.ts): its folder's address and the page in it, as the server's deliverable-link answers */
  deliverableLink(project: string, relPath: string): Promise<{ base: string; entry: string; expires: number }>;
  /** a local agent's tool call for a document open here, handed over by the tool server (agents/server.ts) */
  agentTool(call: { tool: string; args: Record<string, unknown>; author: string; cwd: string }): Promise<{ result?: unknown; error?: string; gone?: boolean }>;
  /** what was selected last in this window's OverLyX editors, placed in its file (shared/agentSelection.ts), for the tool server's get_selection */
  agentSelection(): unknown;
  /** Google fonts and the account's My fonts, from the OverLyX server signed in to (fonts.ts): `/api/fonts/<sub>` */
  fonts?(method: string, sub: string, search: string, body?: unknown): Promise<{ status: number; type: string; body: Buffer | string; cache?: string }>;
  /** the account's settings from the OverLyX server signed in to (accountprefs.ts): `/api/prefs`, `/api/prefs/account`, `/api/prefs/signin` */
  prefs?(method: string, sub: '' | 'account' | 'signin', body?: unknown): Promise<{ status: number; type: string; body: string }>;
  /** LyX's lib/ directory (the parent of the layouts): the editor's copy as LaTeX reads it (client e2e/lyxlib.ts) */
  lyxlibDir?(): string;
}

const JSON_LIMIT = 32 * 1024 * 1024;

export class Bridge {
  private server: http.Server | null = null;
  port = 0;
  token = crypto.randomBytes(16).toString('hex');

  constructor(private delegate: BridgeDelegate) {}

  /** Base URL (ends without a slash): http://127.0.0.1:<port>/t/<token> */
  get base(): string { return `http://127.0.0.1:${this.port}/t/${this.token}`; }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => { void this.handle(req, res).catch(e => { try { send(res, 500, { error: String(e) }); } catch { /* headers sent */ } }); });
      this.server.on('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        const addr = this.server!.address();
        this.port = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });
  }

  dispose(): void { this.server?.close(); this.server = null; }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // reflect the Origin: pdf.js and the client fetch with credentials, which forbids ACAO '*'
    res.setHeader('Access-Control-Allow-Origin', String(req.headers.origin ?? '*'));
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'content-type');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const prefix = `/t/${this.token}`;
    if (!url.pathname.startsWith(prefix + '/')) { send(res, 403, { error: 'bad token' }); return; }
    const p = url.pathname.slice(prefix.length);
    const d = this.delegate;

    // dictionaries for the spell checker
    let m = /^\/dict\/([a-z-]+)\.(aff|dic)$/.exec(p);
    if (m) {
      const f = d.dictionary(m[1], m[2] as 'aff' | 'dic');
      if (!f || !fs.existsSync(f)) { res.statusCode = 404; res.end(); return; }
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.setHeader('cache-control', 'public, max-age=86400');
      fs.createReadStream(f).pipe(res);
      return;
    }

    if (!p.startsWith('/api/')) { send(res, 404, { error: 'not found' }); return; }
    const api = p.slice(4);
    if (api === '/usage' && req.method === 'POST') {
      const stored = d.usageBatch?.(await body(req, 64 * 1024)) ?? 0;
      if (!stored) { res.statusCode = 204; res.end(); } else send(res, 200, { stored });
      return;
    }

    // Google fonts: the font list, the fonts a document names (fonts.ts)
    m = /^\/fonts\/(.+)$/.exec(api);
    if (m && d.fonts) {
      const r = await d.fonts(req.method ?? 'GET', m[1], url.search, req.method === 'PUT' ? await body(req, 64 * 1024) : undefined);
      res.statusCode = r.status;
      res.setHeader('Content-Type', r.type);
      if (r.cache) res.setHeader('Cache-Control', r.cache);
      res.end(r.body);
      return;
    }

    // the account's settings (accountprefs.ts)
    m = /^\/prefs(?:\/(account|signin))?$/.exec(api);
    if (m && d.prefs) {
      const r = await d.prefs(req.method ?? 'GET', (m[1] ?? '') as '' | 'account' | 'signin', req.method === 'PUT' ? await body(req, 1024 * 1024) : undefined);
      res.statusCode = r.status;
      res.setHeader('Content-Type', r.type);
      res.setHeader('Cache-Control', 'no-store');
      res.end(r.body);
      return;
    }

    // LyX's library for the editor's LaTeX writer (copying a selection as LaTeX), as the server's /api/e2e/lyxlib
    if ((api === '/e2e/status' || api.startsWith('/e2e/lyxlib/')) && d.lyxlibDir) {
      const b = lyxlibBundle(d.lyxlibDir());
      if (api === '/e2e/status') { send(res, 200, { enabled: false, lyxlib: b.version }); return; }
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(b.json);
      return;
    }

    /* ---- stubs the client UI expects to exist ---- */
    if (api === '/auth/me') { send(res, 200, { user: { id: 1, username: 'you', name: 'You', color: '#3b6ea5', isAdmin: false }, google: false }); return; }
    if (api === '/ai/status') { send(res, 200, { available: false, model: '', completionModel: '', models: [] }); return; }
    if (api === '/agent/status') { send(res, 200, { enabled: false, authenticated: false }); return; }
    if (api === '/feedback/info') { send(res, 200, { enabled: false, repo: '', newIssueUrl: '', version: 'vscode', errorReports: false }); return; }
    if (api === '/settings') { send(res, 200, { settings: { allowRecopyTokens: false } }); return; }
    if (api === '/bib/sources') { send(res, 200, { enabled: false, sources: [] }); return; }
    if (api === '/client-error') { send(res, 200, { url: null }); return; }
    if (api === '/client-typeset' && req.method === 'POST') { d.typesetReport?.(await body(req, 16 * 1024)); res.statusCode = 204; res.end(); return; }
    if (api === '/projects' && req.method === 'GET') { send(res, 200, { projects: d.projects() }); return; }
    if (api === '/agent/selection' && req.method === 'GET') { send(res, 200, { selection: d.agentSelection() ?? null }); return; }
    if (api === '/agent/tool' && req.method === 'POST') {
      const b = await body(req);
      if (typeof b?.tool !== 'string' || !b.args || typeof b.args !== 'object' || typeof b.cwd !== 'string') { send(res, 400, { error: 'tool, args and cwd required' }); return; }
      send(res, 200, await d.agentTool({ tool: b.tool, args: b.args, author: String(b.author ?? 'AI agent'), cwd: b.cwd }));
      return;
    }

    /* ---- documents ---- */
    m = /^\/docs\/([^/]+)\/([a-z-]+)(?:\/([a-z-]+))?$/.exec(api);
    if (m) {
      const docId = decodeURIComponent(m[1]);
      const kind = m[3] ? `${m[2]}/${m[3]}` : m[2];
      if (kind === 'meta') { send(res, 200, await d.meta(docId)); return; }
      if (kind === 'tex' && url.searchParams.get('map') === '1') { send(res, 200, await d.texMap(docId)); return; }
      if (kind === 'tex') { res.setHeader('Content-Type', 'application/x-tex; charset=utf-8'); res.end(await d.texText(docId)); return; }
      if (kind === 'source' && req.method === 'POST') {
        const b = await body(req);
        if (typeof b?.text !== 'string') { send(res, 400, { error: 'source text required' }); return; }
        send(res, 200, await d.applySource(docId, b.text)); return;
      }
      if (kind === 'outline') { send(res, 200, d.outline(docId)); return; }
      if (kind === 'header' && req.method === 'GET') { send(res, 200, await d.headerGet(docId)); return; }
      if (kind === 'header' && req.method === 'POST') { send(res, 200, await d.headerSet(docId, await body(req))); return; }
      if (kind === 'frontmatter' && req.method === 'GET') { send(res, 200, await d.frontMatterGet(docId)); return; }
      if (kind === 'frontmatter' && req.method === 'POST') { const b = await body(req); send(res, 200, await d.frontMatterSet(docId, b?.set && typeof b.set === 'object' ? b.set : {})); return; }
      if (kind === 'clip' && req.method === 'POST') {
        const b = await body(req);
        const latex = String(b?.latex ?? '');
        if (!latex.trim() || latex.length > 256 * 1024) { send(res, 400, { error: 'no LaTeX' }); return; }
        send(res, 200, await d.clip(docId, latex));
        return;
      }
      if (kind === 'bib') {
        const keys = String(url.searchParams.get('keys') ?? '').split(',').map(k => k.trim()).filter(Boolean);
        const limit = Math.min(500, Number(url.searchParams.get('limit') ?? 100) || 100);
        send(res, 200, await d.bibSearch(docId, String(url.searchParams.get('q') ?? ''), keys, limit));
        return;
      }
      if (kind === 'export' && req.method === 'POST') { send(res, 200, await d.exportDoc(docId, String((await body(req))?.format ?? 'pdf'))); return; }
      if (kind === 'export/cancel' && req.method === 'POST') { send(res, 200, { ok: d.cancelBuild(docId) }); return; }
      if (kind === 'build') { send(res, 200, d.buildStatus(docId, url.searchParams.get('tex') === '1')); return; }
      if (kind === 'layoutcheck') { send(res, 200, d.layoutCheck(docId)); return; }
      if (kind === 'pdf') {
        const file = d.pdfPath(docId);
        if (!file || !fs.existsSync(file)) { send(res, 404, { error: 'no pdf built yet' }); return; }
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Cache-Control', 'no-store');
        if (url.searchParams.get('download') === '1') res.setHeader('Content-Disposition', `attachment; filename="${path.basename(file)}"`);
        fs.createReadStream(file).pipe(res);
        return;
      }
      if (kind === 'synctex/view') { send(res, 200, { boxes: await d.synctexView(docId, Math.floor(Number(url.searchParams.get('line'))), Number(url.searchParams.get('column') ?? 0) || 0) }); return; }
      if (kind === 'synctex/edit') {
        const r = await d.synctexEdit(docId, Math.floor(Number(url.searchParams.get('page'))), Number(url.searchParams.get('x')), Number(url.searchParams.get('y')));
        send(res, 200, r ?? { line: null });
        return;
      }
      if (kind === 'save' && req.method === 'POST') { send(res, 200, { ok: true }); return; }
      if (kind === 'versions') { send(res, 200, { versions: [] }); return; }
      send(res, 404, { error: `not supported in VS Code: docs/${kind}` });
      return;
    }

    /* ---- an article's page (the Page pane, running HTML blocks) ---- */
    m = /^\/projects\/([^/]+)\/deliverable-link$/.exec(api);
    if (m) {
      const rel = String(url.searchParams.get('path') ?? '');
      if (!/\.html?$/i.test(rel)) { send(res, 400, { error: 'not a page' }); return; }
      try { send(res, 200, await d.deliverableLink(decodeURIComponent(m[1]), rel)); } catch (e) { send(res, 404, { error: String((e as Error).message ?? e) }); }
      return;
    }

    /* ---- uploads (images pasted or dropped into the editor) ---- */
    m = /^\/projects\/([^/]+)\/upload$/.exec(api);
    if (m && req.method === 'POST') {
      const root = d.projectRoot(decodeURIComponent(m[1]));
      if (!root) { send(res, 404, { error: 'unknown project' }); return; }
      const rel = String(url.searchParams.get('path') ?? '');
      if (!rel || rel.includes('..')) { send(res, 400, { error: 'bad path' }); return; }
      const abs = path.resolve(root, rel);
      if (abs !== root && !abs.startsWith(root + path.sep)) { send(res, 403, { error: 'path escapes project' }); return; }
      if (url.searchParams.get('overwrite') === '0' && fs.existsSync(abs)) { send(res, 409, { error: 'file exists' }); return; }
      const data = await rawBody(req);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, data);
      send(res, 200, { ok: true, path: rel });
      return;
    }

    /* ---- project events (server-sent): a graphics file was rewritten → the editor reloads the image ---- */
    m = /^\/projects\/([^/]+)\/events$/.exec(api);
    if (m) {
      const root = d.projectRoot(decodeURIComponent(m[1]));
      if (!root) { send(res, 404, { error: 'unknown project' }); return; }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': connected\n\n');
      const hb = setInterval(() => res.write(': hb\n\n'), 20000);
      const stop = watchGraphics(root, (rel, v) => res.write(`data: ${JSON.stringify({ kind: 'graphics', path: rel, v })}\n\n`));
      req.on('close', () => { clearInterval(hb); stop(); });
      return;
    }

    /* ---- project files: graphics (converted) and raw files ---- */
    m = /^\/projects\/([^/]+)\/(graphics|file)\/(.+)$/.exec(api);
    if (m) {
      const root = d.projectRoot(decodeURIComponent(m[1]));
      if (!root) { send(res, 404, { error: 'unknown project' }); return; }
      const rel = m[3].split('/').map(decodeURIComponent).join('/');
      const requested = path.resolve(root, rel);
      // a figure not beside the document: where its \graphicspath leads (?alt=, project-relative, in order)
      const find = () => [requested, ...url.searchParams.getAll('alt').slice(0, 8).map(a => path.resolve(root, a))].map(resolveGraphicsPath).find(f => fs.existsSync(f)) ?? resolveGraphicsPath(requested);
      const abs = m[2] === 'graphics' ? find() : requested;
      // Local papers may reference shared figures above their own directory. Permit supported
      // graphics through the image endpoint; raw file reads and uploads remain project-bounded.
      if (abs !== root && !abs.startsWith(root + path.sep) && (m[2] !== 'graphics' || !isGraphicsFile(abs))) {
        send(res, 403, { error: 'path escapes project' }); return;
      }
      if (m[2] === 'graphics') noteShown(root, rel, find);
      if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) { send(res, 404, { error: 'not found' }); return; }
      // the browser asks each time and is told "as you have it": a figure kept for minutes under its
      // address showed the picture from before a script had written it again
      const st = fs.statSync(abs), etag = `"${st.mtimeMs}-${st.size}-${url.searchParams.get('w') ?? ''}"`;
      res.setHeader('Cache-Control', 'private, no-cache');
      res.setHeader('ETag', etag);
      if (req.headers['if-none-match'] === etag) { res.statusCode = 304; res.end(); return; }
      if (m[2] === 'graphics' && !isDirectImage(abs)) {
        try {
          const png = await toPng(abs, d.cacheDir(), Math.min(3000, Number(url.searchParams.get('w') ?? 1200) || 1200));
          res.setHeader('Content-Type', 'image/png');
          fs.createReadStream(png).pipe(res);
        } catch (e) { res.removeHeader('ETag'); send(res, 500, { error: 'conversion failed: ' + String(e) }); }
        return;
      }
      res.setHeader('Content-Type', contentType(abs));
      fs.createReadStream(abs).pipe(res);
      return;
    }

    send(res, 404, { error: 'not found: ' + api });
  }
}

/**
 * Graphics files under a project root, watched while an editor listens (one recursive fs.watch
 * per root, shared; changes are reported once the file has been quiet for a moment — a plot
 * script writes in several chunks).
 *
 * That watch does not see everything: nothing above the root (`../figures/plot.pdf` of a paper in its
 * own folder), nothing behind a symlinked folder, on a network drive or where recursive watching is
 * missing, and Linux can lose a file that is deleted and written anew. So the files the editors have
 * asked for — found or not yet there — are also looked at every POLL_MS (a stat each), and what
 * changed is reported under the path they asked for. What changed is told to each new listener too:
 * its events may have been sent while it was away.
 */
type GraphicsWatch = { watcher: fs.FSWatcher | null; subs: Set<(rel: string, v: number) => void>; timers: Map<string, NodeJS.Timeout>; poll?: NodeJS.Timeout };
export const POLL_MS = 1500;
/** a figure an editor shows: its state when last reported or first asked for, and the one seen at the last look (reported once it holds still) */
interface Shown { find: () => string; state: string; seen: string; v: number }
const shownFigures = new Map<string, Map<string, Shown>>();
async function stateOf(file: string): Promise<{ state: string; mtime: number }> {
  try { const st = await fs.promises.stat(file); return st.isFile() ? { state: `${file}|${st.mtimeMs}|${st.size}|${st.ino}`, mtime: Math.round(st.mtimeMs) } : { state: '', mtime: 0 }; } catch { return { state: '', mtime: 0 }; }
}
function noteShown(root: string, rel: string, find: () => string): void {
  let m = shownFigures.get(root);
  if (!m) shownFigures.set(root, m = new Map());
  const had = m.get(rel);
  if (had) { had.find = find; return; }
  let state = '';
  try { const f = find(), st = fs.statSync(f); if (st.isFile()) state = `${f}|${st.mtimeMs}|${st.size}|${st.ino}`; } catch { /* not there yet */ }
  m.set(rel, { find, state, seen: state, v: 0 });
}
async function lookAtShown(root: string, subs: Set<(rel: string, v: number) => void>): Promise<void> {
  for (const [rel, f] of [...(shownFigures.get(root) ?? [])]) {
    const { state, mtime } = await stateOf(f.find());
    const still = state === f.seen;
    f.seen = state;
    if (!still || state === f.state) continue;
    f.state = state;
    if (!state) continue;   // removed: the picture stays until there is another
    f.v = mtime > f.v ? mtime : f.v + 1;
    for (const s of [...subs]) s(rel, f.v);
  }
}
const graphicsWatchers = new Map<string, GraphicsWatch>();
export function watchGraphics(root: string, cb: (rel: string, v: number) => void): () => void {
  let w = graphicsWatchers.get(root);
  if (!w) {
    const entry: GraphicsWatch = { watcher: null, subs: new Set(), timers: new Map() };
    try {
      entry.watcher = fs.watch(root, { recursive: true, persistent: false }, (_event, filename) => {
        if (!filename) return;
        const rel = String(filename).split(path.sep).join('/');
        if (!isGraphicsFile(rel) || rel.split('/').some(seg => seg.startsWith('.') || seg === 'node_modules' || seg === '_build')) return;
        clearTimeout(entry.timers.get(rel));
        entry.timers.set(rel, setTimeout(() => {
          entry.timers.delete(rel);
          let v = Date.now();
          try { const st = fs.statSync(path.join(root, rel)); if (!st.isFile()) return; v = Math.round(st.mtimeMs); } catch { return; }   // removed
          for (const s of [...entry.subs]) s(rel, v);
        }, 400));
      });
      entry.watcher.on('error', () => { /* the directory went away; the editor simply stops reloading */ });
    } catch { entry.watcher = null; }
    const look = () => { entry.poll = setTimeout(() => void lookAtShown(root, entry.subs).finally(() => { if (entry.subs.size) look(); }), POLL_MS); entry.poll.unref(); };
    w = entry;
    graphicsWatchers.set(root, w);
    look();
  }
  const mine = w;
  mine.subs.add(cb);
  for (const [rel, f] of shownFigures.get(root) ?? []) if (f.v) cb(rel, f.v);
  return () => {
    mine.subs.delete(cb);
    if (mine.subs.size) return;
    for (const t of mine.timers.values()) clearTimeout(t);
    clearTimeout(mine.poll);
    mine.watcher?.close();
    if (graphicsWatchers.get(root) === mine) graphicsWatchers.delete(root);
  };
}

let bundle: { dir: string; version: string; json: Buffer } | null = null;
/** LyX's layouts, modules and data files as one JSON (the server's e2e/texlive.ts lyxlibBundle) */
function lyxlibBundle(lib: string): { dir: string; version: string; json: Buffer } {
  if (bundle?.dir === lib) return bundle;
  const files: Record<string, string> = {};
  const add = (rel: string) => { try { files[rel] = fs.readFileSync(path.join(lib, rel), 'utf8'); } catch { /* missing */ } };
  for (const f of ['unicodesymbols', 'languages', 'latexfonts', 'symbols']) add(f);
  const walk = (dir: string) => {
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(path.join(lib, dir), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (/\.(layout|inc|module)$/.test(e.name)) add(rel);
    }
  };
  walk('layouts');
  const json = Buffer.from(JSON.stringify({ files }));
  return bundle = { dir: lib, version: crypto.createHash('sha1').update(json).digest('hex').slice(0, 12), json };
}

function send(res: http.ServerResponse, status: number, data: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

function body(req: http.IncomingMessage, limit = JSON_LIMIT): Promise<any> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { size += c.length; if (size > limit) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

/** Raw request body (uploads); the same size limit as the JSON bodies. */
function rawBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { size += c.length; if (size > JSON_LIMIT) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.tex': 'text/plain; charset=utf-8', '.bib': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.json': 'application/json',
};
function contentType(file: string): string { return TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'; }
