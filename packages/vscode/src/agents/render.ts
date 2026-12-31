/**
 * render_document (agents/server.ts): how OverLyX's editor shows a document, for an agent that
 * cannot see the editor — what it could not typeset (a formula in red, a command it does not know),
 * what it keeps as TeX code (raw LaTeX boxes), figures it cannot find, references to labels that do
 * not exist, parts it failed to draw — each placed in the file's lines, with pictures of those
 * paragraphs (or of the lines asked for).
 *
 * The editor is the extension's own webview (dist/webview/editor.html) in a headless Chrome
 * (chrome.ts), fed as the extension host feeds it: the document parsed here (host/texdoc.ts), its
 * metadata (host/meta.ts) and the local HTTP bridge (host/bridge.ts) for everything else it asks.
 * The file on disk is what is shown (unsaved typing in an open editor is not), and nothing is written.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { lyxToPm, texHeadings } from '@overlyx/core';
import { frontMatterEnd, frontMatterVars, MD_FONTS } from '@overlyx/core/md/index.ts';
import { isArticleHtml } from '@overlyx/core/html/article.ts';
import { Bridge, type BridgeDelegate } from '../host/bridge.ts';
import { buildMeta, bibEntriesFor } from '../host/meta.ts';
import { parseDocumentText, type TexContext } from '../host/texdoc.ts';
import { collectFiles, projectDirFor, readTextFile } from '../host/project.ts';
import { findChrome, launchChrome } from './chrome.ts';

export interface RenderOptions {
  cwd: string;
  layoutDir: string;
  /** the extension's dist/webview (the editor page and its assets) */
  webviewDir: string;
  /** where converted figures are cached */
  cacheDir: string;
  /** the document, relative to cwd or absolute */
  path: string;
  /** source lines to picture ("120-160", "42", "300-"); default: the paragraphs that have problems */
  lines?: string;
  /** most pictures (default 6) */
  maxImages?: number;
  /** the editor's width in CSS px (default 1100) */
  width?: number;
  /** the browser (default: findChrome()) */
  chrome?: string | null;
}

export interface RenderProblem {
  kind: 'formula' | 'undefined command' | 'tex code' | 'figure' | 'reference' | 'drawing' | 'editor error';
  /** 1-based source lines ("12" or "12-14"); absent when it has no place in the file */
  lines?: string;
  /** what is wrong, in words */
  detail: string;
  /** the formula, the TeX code, the figure's file … as the document has it */
  source?: string;
}

export interface RenderImage { caption: string; png: Buffer }

export interface RenderResult {
  report: Record<string, unknown>;
  images: RenderImage[];
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8',
};

/** The webview's files, read-only, on 127.0.0.1 (the page cannot be a file: URL — module scripts). */
function serveDirectory(dir: string): Promise<{ origin: string; close(): void }> {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    const abs = path.resolve(dir, '.' + rel);
    if (!abs.startsWith(dir + path.sep) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) { res.statusCode = 404; res.end(); return; }
    res.setHeader('Content-Type', MIME[path.extname(abs).toLowerCase()] ?? 'application/octet-stream');
    res.setHeader('Access-Control-Allow-Origin', '*');
    fs.createReadStream(abs).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const a = server.address();
      resolve({ origin: `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`, close: () => server.close() });
    });
  });
}

/** "120-160" / "42" / "300-" → an inclusive range of 1-based lines */
export function parseLineRange(spec: string, lastLine: number): { from: number; to: number } {
  const m = /^\s*(\d+)\s*(?:(-)\s*(\d+)?)?\s*$/.exec(spec);
  if (!m) throw new Error(`lines: "${spec}" is not a line or a range of lines ("120-160", "42", "300-")`);
  const from = Number(m[1]), to = m[2] ? (m[3] ? Number(m[3]) : lastLine) : from;
  if (from < 1 || to < from) throw new Error(`lines: "${spec}" is not a range of lines`);
  return { from, to: Math.min(to, lastLine) };
}

/** The 1-based line of every character offset of `text`. */
export function lineIndex(text: string): (offset: number) => number {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return (offset: number) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
}

const lineText = (a: number, b: number) => (a === b ? String(a) : `${a}-${b}`);

/**
 * Where in the file a problem of block `block` is: the lines of `needle` (a formula, TeX code, a
 * file name) inside the block's source when it is there once, else the block's lines.
 */
export function placeInBlock(text: string, span: { start: number; end: number } | null | undefined, needle: string | undefined, lineOf: (o: number) => number): string | undefined {
  if (!span) return undefined;
  const body = text.slice(span.start, span.end);
  const end = Math.max(span.start, span.end - 1);
  for (const n of needle ? [needle.trim(), needle.trim().slice(0, 60)] : []) {
    if (n.length < 2) continue;
    const at = body.indexOf(n);
    if (at >= 0 && body.indexOf(n, at + 1) < 0) return lineText(lineOf(span.start + at), lineOf(span.start + at + n.length - 1));
  }
  return lineText(lineOf(span.start), lineOf(end));
}

/** What the page reports (the script below). */
interface PageProblem { kind: RenderProblem['kind']; block: number; detail: string; source?: string; needle?: string }
interface PageState { ready: boolean; blocks: number; formulas: number; pending: number; images: number; loading: number }

/** in the page: the editor's state while it opens */
const STATE_JS = `(() => {
  const view = window.overlyx && window.overlyx.activeView;
  const imgs = [...document.querySelectorAll('.lyx-graphics img')].filter(i => i.getAttribute('src') || i.dataset.src);
  return {
    ready: !!(view && view.dom.isConnected && document.querySelector('.lyx-editor')),
    blocks: view ? view.state.doc.childCount : 0,
    formulas: document.querySelectorAll('mjx-container').length,
    pending: document.querySelectorAll('.lyx-math-static.pending, .lm-pending').length,
    images: imgs.length,
    loading: imgs.filter(i => !i.getAttribute('src') || !i.complete).length,
  };
})()`;

/** in the page: every problem the editor shows, with the top-level block it is in */
const PROBLEMS_JS = `(() => {
  const view = window.overlyx.activeView, doc = view.state.doc;
  const descOf = (el) => { for (let e = el; e; e = e.parentElement) { const d = e.pmViewDesc; if (d && d.node) return d; } return null; };
  const blockOf = (el) => {
    const d = descOf(el);
    try { if (d) return doc.resolve(Math.max(0, Math.min(d.posBefore, doc.content.size))).index(0); } catch (e) {}
    try { return doc.resolve(Math.max(0, Math.min(view.posAtDOM(el, 0), doc.content.size))).index(0); } catch (e) { return -1; }
  };
  const latexOf = (el) => { const d = descOf(el); return d && d.node && typeof d.node.attrs.latex === 'string' ? d.node.attrs.latex : undefined; };
  const out = [];
  const visible = (el) => !el.hidden && el.getClientRects().length > 0;
  for (const el of document.querySelectorAll('.lm-error:not(.lm-pending)')) {
    const latex = latexOf(el) ?? el.textContent ?? '';
    out.push({ kind: 'formula', block: blockOf(el), detail: el.dataset.error || el.title || 'not typeset: shown as its source, in red', source: latex, needle: latex });
  }
  const undefinedBy = new Map();
  // (a command the editor's own reader does not know: lm-unknown; one MathJax does not: lm-undefined)
  for (const el of document.querySelectorAll('.lm-undefined, .lm-unknown')) {
    const host = descOf(el);
    const key = host ? host.dom : el;
    const e = undefinedBy.get(key) ?? { el, names: new Set(), latex: latexOf(el) };
    e.names.add(el.textContent);
    undefinedBy.set(key, e);
  }
  for (const e of undefinedBy.values()) out.push({ kind: 'undefined command', block: blockOf(e.el), detail: 'not known to the editor, drawn as its name in red: ' + [...e.names].join(', '), source: e.latex, needle: e.latex });
  let comments = 0;
  for (const el of document.querySelectorAll('.lyx-inset-ert')) {
    if (el.parentElement && el.parentElement.closest('.lyx-inset-ert')) continue;
    const d = descOf(el);
    const code = d && d.node ? d.node.textBetween(0, d.node.content.size, '\\n') : el.textContent;
    // (a TeX comment is a box of its own on purpose)
    if (code.split('\\n').every(l => !l.trim() || l.trim().startsWith('%'))) { comments++; continue; }
    out.push({ kind: 'tex code', block: blockOf(el), detail: 'kept as TeX code (a raw LaTeX box): the editor does not draw it', source: code, needle: code });
  }
  for (const el of document.querySelectorAll('.lyx-broken')) out.push({ kind: 'drawing', block: blockOf(el), detail: 'the editor failed to draw this part: ' + (el.title || el.textContent || '') });
  for (const el of document.querySelectorAll('.lyx-graphics')) {
    const img = el.querySelector('img'), missing = el.querySelector('.gfx-missing');
    const d = descOf(el);
    const params = d && d.node ? String(d.node.attrs.params ?? '') : '';
    const m = /filename\\s+"?([^"\\n]+)"?/.exec(params);
    const file = m ? m[1].trim() : (img && img.getAttribute('src')) || '';
    if (missing && visible(missing)) out.push({ kind: 'figure', block: blockOf(el), detail: (missing.firstElementChild && missing.firstElementChild.textContent) || 'figure not found', source: file, needle: file });
    else if (img && img.getAttribute('src') && img.complete && img.naturalWidth === 0) out.push({ kind: 'figure', block: blockOf(el), detail: 'the figure did not load (missing, or a format the editor cannot convert)', source: file, needle: file });
  }
  for (const el of document.querySelectorAll('.ol-ref-missing')) {
    const label = ((el.title || '').split('\u201c')[1] || '').split('\u201d')[0];
    out.push({ kind: 'reference', block: blockOf(el), detail: el.title || 'a reference to a label that does not exist', source: label || el.textContent, needle: label || undefined });
  }
  return { problems: out, comments };
})()`;

/** in the page: scroll block `i` to the top of the editor pane */
const scrollJs = (i: number) => `(() => {
  const view = window.overlyx.activeView, doc = view.state.doc;
  let pos = 0; for (let k = 0; k < ${i}; k++) pos += doc.child(k).nodeSize;
  const dom = view.nodeDOM(pos);
  // (no caret in the pictures)
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  if (dom && dom.scrollIntoView) dom.scrollIntoView({ block: 'start' });
  return !!dom;
})()`;

/** in the page: the boxes (viewport CSS px) of blocks a..b, and of the text column */
const boxesJs = (a: number, b: number) => `(() => {
  const view = window.overlyx.activeView, doc = view.state.doc;
  const out = [];
  let pos = 0;
  for (let k = 0; k <= ${b} && k < doc.childCount; k++) {
    if (k >= ${a}) { const dom = view.nodeDOM(pos); const r = dom && dom.getBoundingClientRect ? dom.getBoundingClientRect() : null; out.push(r ? { top: r.top, bottom: r.bottom } : null); }
    pos += doc.child(k).nodeSize;
  }
  const c = view.dom.getBoundingClientRect();
  return { blocks: out, left: c.left, right: c.right, sx: window.scrollX, sy: window.scrollY, vh: window.innerHeight };
})()`;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Polls `fn` until it returns a value, or the time runs out (then null). */
async function until<T>(fn: () => Promise<T | null | undefined | false>, ms: number, every = 150): Promise<T | null> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) return null;
    await sleep(every);
  }
}

export async function renderDocument(o: RenderOptions): Promise<RenderResult> {
  const abs = path.resolve(o.cwd, o.path);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error(`No such file: ${o.path}`);
  if (!/\.(tex|md|markdown|html?)$/i.test(abs)) throw new Error('render_document shows .tex, markdown (.md) and HTML article documents');
  const editorPage = path.join(o.webviewDir, 'editor.html');
  if (!fs.existsSync(editorPage)) throw new Error(`The editor's page is not built (${editorPage}): run npm run build -w packages/vscode`);
  const chromeExe = o.chrome === undefined ? findChrome() : o.chrome;
  if (!chromeExe) throw new Error('render_document needs Chrome, Chromium, Edge or Brave on this computer (or OVERLYX_CHROME naming one); none was found');

  // the project as the extension takes it: the file's directory, or its master's; files it reads within the working directory
  const folder = abs.startsWith(o.cwd + path.sep) ? o.cwd : undefined;
  const root = projectDirFor(abs, folder);
  const relPath = path.relative(root, abs);
  const readRoot = folder && (root + path.sep).startsWith(folder + path.sep) ? folder : undefined;
  const ctx: TexContext = { root, layoutDir: o.layoutDir, readRoot };
  const text = readTextFile(abs).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  // (an HTML deck or page is not a document: the slide editor shows it — render_page of OverLyX's server)
  if (/\.html?$/i.test(abs) && !isArticleHtml(text)) throw new Error(`${o.path} is not an HTML article (no <meta name="overlyx" content="article">): render_document shows documents`);
  const parsed = parseDocumentText(text, ctx, relPath);
  const pmDoc = lyxToPm(parsed.doc) as { content?: unknown[] };
  const headerLines = parsed.doc.header.lines;
  const project = `local/${path.basename(root) || 'project'}`;
  const docId = `${project}/${relPath.split(path.sep).join('/')}`;
  // where each top-level paragraph came from in the text (what the source pane's map is made of)
  const spans = parsed.sources.length === (pmDoc.content ?? []).length && parsed.sources.some(Boolean) ? parsed.sources : null;
  const lineOf = lineIndex(text);
  const lastLine = lineOf(text.length);

  const readOnly = async (): Promise<never> => { throw new Error('read-only: render_document does not change documents'); };
  const delegate: BridgeDelegate = {
    projectRoot: p => (p === project ? root : undefined),
    projects: () => [{ name: project, files: collectFiles(root) }],
    meta: async () => buildMeta({ ctx, project, relPath, lyx: parsed.doc, isChild: parsed.fragment, fileText: text }),
    texText: async () => text,
    texMap: async () => ({ text, spans }),
    applySource: readOnly,
    clip: readOnly,
    headerGet: async () => ({ headerLines }),
    headerSet: readOnly,
    frontMatterGet: async () => { const end = frontMatterEnd(text); return { vars: frontMatterVars(end ? text.slice(0, end).replace(/\n$/, '').split('\n') : []), fonts: MD_FONTS }; },
    frontMatterSet: readOnly,
    outline: () => { const depth = /\\setcounter\{secnumdepth\}\{(-?\d+)\}/.exec(text); return { headings: texHeadings(text, depth ? Number(depth[1]) : 3) as unknown[], mtime: fs.statSync(abs).mtimeMs }; },
    bibSearch: async (_id, q, keys, limit) => {
      const entries = bibEntriesFor({ ctx, relPath, lyx: parsed.doc });
      if (keys.length) return { entries: entries.filter(e => keys.includes(e.key)), total: entries.length };
      const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
      const hits = entries.filter(e => terms.every(t => e.key.toLowerCase().includes(t) || e.title.toLowerCase().includes(t)));
      return { entries: hits.slice(0, limit), total: entries.length, matches: hits.length };
    },
    exportDoc: readOnly,
    buildStatus: () => ({ build: null, job: null, now: Date.now() }),
    layoutCheck: () => ({ params: null, boxes: [] }),
    cancelBuild: () => false,
    pdfPath: () => null,
    synctexView: async () => [],
    synctexEdit: async () => null,
    cacheDir: () => o.cacheDir,
    dictionary: () => null,
    deliverableLink: readOnly,
    agentTool: async () => ({ error: 'not here' }),
    agentSelection: () => null,
    lyxlibDir: () => path.dirname(o.layoutDir),
  };
  const bridge = new Bridge(delegate);
  await bridge.start();
  const assets = await serveDirectory(o.webviewDir);
  const browser = await launchChrome(chromeExe).catch(e => { bridge.dispose(); assets.close(); throw e; });
  try {
    const page = await browser.newPage();
    const editorErrors: string[] = [];
    let answering = true;
    const init = { type: 'init', docId, base: bridge.base, pmDoc, headerLines, fragment: parsed.fragment, dark: false, ack: null, author: 'render_document' };
    page.on((method, params) => {
      if (method === 'Runtime.bindingCalled' && params.name === '__olHost') {
        const msg = JSON.parse(params.payload);
        if (!answering) return;
        if (msg.type === 'ready') void page.evaluate(`window.postMessage(${JSON.stringify(init)}, '*'), true`).catch(() => undefined);
        else if (msg.type === 'notify' && msg.kind === 'error') editorErrors.push(String(msg.text));
        else if (msg.type === 'loadRelated') void page.evaluate(`window.postMessage(${JSON.stringify({ type: 'relatedError', id: msg.id, error: 'not shown by render_document' })}, '*'), true`).catch(() => undefined);
      } else if (method === 'Runtime.exceptionThrown') {
        const d = params.exceptionDetails;
        editorErrors.push(String(d?.exception?.description ?? d?.text ?? 'script error').split('\n')[0]);
      }
    });
    const width = o.width ?? 1100, height = 1400;
    await page.send('Runtime.enable');
    await page.send('Page.enable');
    await page.send('Network.enable');
    // (the graphics watcher's event stream: nothing changes while a picture is taken)
    await page.send('Network.setBlockedURLs', { urls: ['*/events'] });
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1.5, mobile: false });
    await page.send('Runtime.addBinding', { name: '__olHost' });
    const globals = { page: 'editor', docId, base: bridge.base, assetBase: assets.origin + '/', dark: false, usageStats: false };
    await page.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__OVERLYX_VSCODE__ = ${JSON.stringify(globals)};
        window.__OVERLYX_VSCAPI = { postMessage: m => window.__olHost(JSON.stringify(m)), getState: () => null, setState: () => {} };
        try { localStorage.setItem('ol.theme', 'light'); } catch (e) {}`,
    });
    await page.send('Page.navigate', { url: `${assets.origin}/editor.html` });

    // open: the editor mounted, every formula typeset (static ones in idle time), figures loaded
    const opened = await until(async () => { const s = await page.evaluate<PageState>(STATE_JS); return s.ready ? s : null; }, 30_000, 200);
    if (!opened) throw new Error(`The editor did not open the document within 30 s${editorErrors.length ? ': ' + editorErrors.slice(0, 3).join(' | ') : ''}`);
    let last = '';
    let still = 0;
    await until(async () => {
      const s = await page.evaluate<PageState>(STATE_JS);
      const key = `${s.formulas}/${s.pending}/${s.loading}`;
      still = key === last ? still + 1 : 0;
      last = key;
      return s.pending === 0 && s.loading === 0 && still >= 3;
    }, 45_000, 250);
    const state = await page.evaluate<PageState>(STATE_JS);
    const fits = !!spans && spans.length === state.blocks;
    const spanOf = (block: number) => (fits && block >= 0 ? spans![block] : null);

    const { problems: found, comments } = await page.evaluate<{ problems: PageProblem[]; comments: number }>(PROBLEMS_JS);
    const problems: (RenderProblem & { block: number })[] = found.map(p => ({
      kind: p.kind, block: p.block, detail: p.detail,
      ...(p.source !== undefined ? { source: p.source.length > 600 ? p.source.slice(0, 600) + ' …' : p.source } : {}),
      lines: placeInBlock(text, spanOf(p.block), p.needle, lineOf),
    }));
    for (const e of [...new Set(editorErrors)]) problems.push({ kind: 'editor error', block: -1, detail: e });

    // the blocks to picture: those of the lines asked for, else those with problems
    let wanted: number[];
    let range: { from: number; to: number } | null = null;
    if (o.lines) {
      range = parseLineRange(o.lines, lastLine);
      if (!fits) throw new Error('The document\'s paragraphs could not be placed in its lines (its source map does not fit), so lines cannot be pictured; leave lines out to see its problems');
      wanted = spans!.flatMap((s, i) => (s && lineOf(s.start) <= range!.to && lineOf(Math.max(s.start, s.end - 1)) >= range!.from ? [i] : []));
    } else wanted = [...new Set(problems.map(p => p.block).filter(b => b >= 0))].sort((a, b) => a - b);

    // consecutive blocks share a picture while they fit in it
    const maxImages = o.maxImages ?? 6;
    const MAX_H = 1000;
    const images: RenderImage[] = [];
    let skipped = 0;
    for (let i = 0; i < wanted.length;) {
      if (images.length >= maxImages) { skipped = wanted.length - i; break; }
      const first = wanted[i];
      await page.evaluate(scrollJs(first));
      await sleep(150);
      // formulas brought near the screen are upgraded, figures load
      await until(async () => { const s = await page.evaluate<PageState>(STATE_JS); return s.pending === 0 && s.loading === 0; }, 5000, 150);
      let j = i;
      let box = await page.evaluate<{ blocks: ({ top: number; bottom: number } | null)[]; left: number; right: number; sx: number; sy: number; vh: number }>(boxesJs(first, wanted[wanted.length - 1]));
      const at = (b: number) => box.blocks[b - first];
      while (j + 1 < wanted.length && wanted[j + 1] === wanted[j] + 1 && at(wanted[j + 1]) && at(first) && at(wanted[j + 1])!.bottom - at(first)!.top <= MAX_H) j++;
      box = await page.evaluate(boxesJs(first, wanted[j]));
      const top = box.blocks[0]?.top ?? 0;
      const bottom = Math.max(...box.blocks.map(b => b?.bottom ?? top));
      const clipH = Math.max(8, Math.min(bottom - top, MAX_H, box.vh - Math.max(0, top)) + 16);
      const shot = await page.send('Page.captureScreenshot', {
        format: 'png',
        clip: { x: Math.max(0, box.left - 24 + box.sx), y: Math.max(0, top - 8 + box.sy), width: Math.min(width, box.right - box.left + 48), height: clipH, scale: 1 },
      });
      const span0 = spanOf(first), span1 = spanOf(wanted[j]);
      const where = span0 && span1 ? `lines ${lineText(lineOf(span0.start), lineOf(Math.max(span1.start, span1.end - 1)))}` : `paragraph ${first + 1}${j > i ? `-${wanted[j] + 1}` : ''}`;
      images.push({ caption: `${where}${bottom - top > clipH ? ' (cut off at the bottom: ask for fewer lines to see the rest)' : ''}`, png: Buffer.from(shot.data, 'base64') });
      i = j + 1;
    }
    answering = false;

    const counts: Record<string, number> = {};
    for (const p of problems) counts[p.kind] = (counts[p.kind] ?? 0) + 1;
    const report: Record<string, unknown> = {
      path: path.relative(o.cwd, abs) && !path.relative(o.cwd, abs).startsWith('..') ? path.relative(o.cwd, abs) : abs,
      shown: 'the file on disk, in OverLyX\'s editor (the VS Code extension\'s, headless); unsaved typing in an open editor is not in it',
      paragraphs: state.blocks,
      formulas: state.formulas,
      ...(comments ? { tex_comments: `${comments} (shown as TeX boxes, as they should be)` } : {}),
      ...(state.pending ? { formulas_not_drawn_in_time: state.pending } : {}),
      problems: problems.length ? counts : 'none',
      ...(problems.length ? { found: problems.map(({ block: _b, ...p }) => p) } : {}),
      ...(parsed.warnings.length ? { parse_warnings: parsed.warnings.slice(0, 30) } : {}),
      ...(range ? { pictured: wanted.length ? `lines ${range.from}-${range.to}` : `lines ${range.from}-${range.to}: no paragraph of the text is on these lines (the preamble, or between paragraphs)` } : {}),
      pictures: images.map((im, k) => `${k + 1}: ${im.caption}`),
      ...(skipped ? { not_pictured: `${skipped} more paragraph(s): ask for them with lines, or raise max_images` } : {}),
      ...(!fits ? { note: 'The document\'s paragraphs could not be placed in its lines: problems have no lines, and lines cannot be pictured' } : {}),
    };
    return { report, images };
  } finally {
    await browser.close();
    bridge.dispose();
    assets.close();
  }
}
