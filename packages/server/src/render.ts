/**
 * Headless rendering of HTML deliverables (deliverables.ts): the agents' render_page (a page as an
 * image and what is wrong with it), the PDF export.
 *
 * A deliverable is anyone's HTML and JavaScript, so the browser that renders it gets nothing of the
 * server: Chromium runs in the bubblewrap sandbox (sandbox.ts — no network namespace, the system
 * read-only, no capabilities) and every request the page makes comes back to this process over
 * the DevTools pipe, where it is answered like the editor's frame would be (resolveDeliverable),
 * or — for a short list of public font and script CDNs — fetched here. Nothing else is reachable:
 * not the server's own API, not the machine's other services.
 *
 * One browser for everybody, started on first use and closed when idle; at most two pages at once.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Route } from 'playwright-core';
import { config } from './config.ts';
import { sandboxAvailable } from './sandbox.ts';
import { pageToken, resolveDeliverable, liveHtml, type RuntimeMode } from './deliverables.ts';
import { deliverableInfo } from '@overlyx/core/html/deliverable.ts';
import { guardedFetch } from './netguard.ts';
import type { DeliverableLayout } from '@overlyx/core/html/layout.ts';
import { measureFonts } from './render-layout.ts';

const ORIGIN = 'http://overlyx.internal';
/** public CDNs a deliverable may load fonts and libraries from */
const CDN_HOSTS = new Set(['fonts.googleapis.com', 'fonts.gstatic.com', 'cdn.jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com', 'esm.sh', 'cdn.tailwindcss.com', 'code.jquery.com', 'd3js.org', 'cdn.plot.ly', 'use.typekit.net', 'rsms.me']);
const CDN_MAX = 20 * 1024 * 1024;
const IDLE_MS = 3 * 60 * 1000;
const RENDER_TIMEOUT_MS = 45000;
/** all of one job: loading, settling and what is made of the page (a long deck as 4K pictures takes about a minute here) */
const JOB_TIMEOUT_MS = 4 * 60 * 1000;
const CLOSE_TIMEOUT_MS = 10000;

let browser: Promise<Browser> | null = null;
let idleTimer: NodeJS.Timeout | null = null;
let running = 0;
const queue: (() => void)[] = [];

/** the shell script that starts Chromium inside bubblewrap (written once into the data directory) */
function sandboxedChrome(): string | undefined {
  const chrome = process.env.OVERLYX_CHROMIUM || chromium.executablePath();
  if (!fs.existsSync(chrome)) throw new Error('Chromium is not installed on the server (npx playwright install chromium)');
  if (!sandboxAvailable()) return chrome;
  const ro = ['/usr', '/lib', '/lib64', '/lib32', '/bin', '/sbin', '/etc/fonts', '/etc/ld.so.cache', '/etc/ld.so.conf', '/etc/ld.so.conf.d', '/etc/passwd', '/etc/group', '/etc/alternatives', '/var/cache/fontconfig', path.dirname(path.dirname(chrome))];
  const args: string[] = [];
  for (const d of ro) if (fs.existsSync(d)) args.push('--ro-bind', d, d);
  args.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--tmpfs', '/dev/shm',
    '--unshare-net', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--die-with-parent',
    ...(process.getuid?.() === 0 ? ['--cap-drop', 'ALL'] : ['--unshare-user']),
    '--clearenv', '--setenv', 'PATH', '/usr/bin:/bin', '--setenv', 'HOME', '/tmp', '--setenv', 'LANG', 'C.UTF-8');
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const script = `#!/bin/sh\nexec bwrap ${args.map(q).join(' ')} -- ${q(chrome)} "$@"\n`;
  const file = path.join(config.dataDir, 'chromium-sandboxed.sh');
  let same = false;
  try { same = fs.readFileSync(file, 'utf8') === script; } catch { /* new */ }
  if (!same) { fs.writeFileSync(file, script, { mode: 0o755 }); }
  return file;
}

async function getBrowser(): Promise<Browser> {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  if (!browser) {
    const launched = chromium.launch({
      executablePath: sandboxedChrome(),
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none', '--disable-background-networking', '--disable-component-update', '--no-first-run'],
      timeout: 30000,
    });
    browser = launched;
    // An idle/shutdown close can finish after a replacement has already started.
    // Only callbacks belonging to the current launch may invalidate the pool.
    launched.then(
      b => b.on('disconnected', () => { if (browser === launched) browser = null; }),
      () => { if (browser === launched) browser = null; },
    );
  }
  return browser;
}

function release(): void {
  running--;
  queue.shift()?.();
  if (!running && !queue.length) {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { const b = browser; browser = null; void b?.then(x => x.close()).catch(() => undefined); }, IDLE_MS);
  }
}
const acquire = () => new Promise<void>(r => { if (running < 2) { running++; r(); } else queue.push(() => { running++; r(); }); });

/** Answer every request of the page: the deliverable's files, the runtime, a public CDN — nothing else. */
async function answer(route: Route): Promise<void> {
  const req = route.request();
  if (process.env.OVERLYX_DEBUG_RENDER) console.log('[render]', req.method(), req.url().slice(0, 140));
  let u: URL;
  try { u = new URL(req.url()); } catch { await route.abort(); return; }
  if (u.origin === ORIGIN) {
    if (u.pathname.startsWith('/_ol/')) {
      const rel = path.posix.normalize(decodeURIComponent(u.pathname.slice('/_ol/'.length)));
      const abs = path.join(config.clientDist, '_ol', rel);
      if (rel.startsWith('..') || !abs.startsWith(path.join(config.clientDist, '_ol') + path.sep) || !fs.existsSync(abs)) { await route.fulfill({ status: 404 }); return; }
      await route.fulfill({ status: 200, path: abs, headers: { 'Access-Control-Allow-Origin': '*' } });
      return;
    }
    const m = /^\/ol-d\/([^/]+)\/(.*)$/.exec(u.pathname);
    if (!m) { await route.fulfill({ status: 404 }); return; }
    const r = await resolveDeliverable(m[1], m[2], Object.fromEntries(u.searchParams), req.resourceType() === 'image' ? 'image' : undefined);
    const headers = { 'Access-Control-Allow-Origin': '*', ...(r.headers ?? {}), ...(r.type ? { 'Content-Type': r.type } : {}) };
    if (r.file) await route.fulfill({ status: r.status, path: r.file, headers });
    else await route.fulfill({ status: r.status, body: r.body ?? '', headers });
    return;
  }
  if (u.protocol === 'https:' && CDN_HOSTS.has(u.hostname) && req.method() === 'GET') {
    try {
      // every hop (a redirect too) on an allowed CDN, over https, on a public address (netguard.ts)
      const res = await guardedFetch(u, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': req.headers()['user-agent'] ?? 'Mozilla/5.0' } }, fetch,
        { allow: h => h.protocol === 'https:' && CDN_HOSTS.has(h.hostname), maxBytes: CDN_MAX });
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > CDN_MAX) { await route.abort(); return; }
      const headers: Record<string, string> = { 'Access-Control-Allow-Origin': '*' };
      const ct = res.headers.get('content-type');
      if (ct) headers['Content-Type'] = ct;
      await route.fulfill({ status: res.status, body: buf, headers });
    } catch { await route.abort(); }
    return;
  }
  await route.abort();
}

/** the page did not finish in the time a render gets (its own scripts keep the browser busy, or it is far too large) */
export class RenderTimeout extends Error {}

/**
 * A page of the pool for one job, which gets `JOB_TIMEOUT_MS` in all. Playwright bounds navigation
 * and waiting, but not `evaluate`, `pdf` or a screenshot: a page whose own script spins after it
 * has loaded would hold its slot for ever, and two of those every export and render_page after
 * them. At the deadline the context is closed, which ends whatever the job awaits on it; a browser
 * that does not even close a context any more is given up (the next job starts a new one).
 */
async function withPage<T>(project: string, rel: string, userId: number, mode: RuntimeMode, viewport: { width: number; height: number }, scale: number, f: (ctx: BrowserContext, page: import('playwright-core').Page) => Promise<T>): Promise<T> {
  await acquire();
  let ctx: BrowserContext | null = null;
  let late = false;
  let deadline: NodeJS.Timeout | null = null;
  const launched = getBrowser();
  const close = async () => {
    const c = ctx;
    ctx = null;
    if (!c) return;
    const closed = await Promise.race([c.close().then(() => true, () => true), new Promise<false>(r => setTimeout(() => r(false), CLOSE_TIMEOUT_MS).unref())]);
    if (closed) return;
    console.error('[render] the browser does not close a page: starting a new one for the next job');
    if (browser === launched) browser = null;
    void launched.then(b => b.close()).catch(() => undefined);
  };
  try {
    const b = await launched;
    ctx = await b.newContext({ viewport, deviceScaleFactor: scale, serviceWorkers: 'block', acceptDownloads: false });
    deadline = setTimeout(() => { late = true; void close(); }, JOB_TIMEOUT_MS);
    await ctx.route('**/*', answer);
    const page = await ctx.newPage();
    page.setDefaultTimeout(RENDER_TIMEOUT_MS);
    // (a page in a folder shared for editing on its own sees that folder only: deliverables.ts pageToken)
    const token = pageToken(project, rel, userId, 10 * 60 * 1000);
    await page.goto(`${ORIGIN}/ol-d/${token}/${rel.split('/').map(encodeURIComponent).join('/')}?ol=${mode}`, { waitUntil: 'load' });
    // the runtime says when fonts, math and the page's own scripts have settled
    await page.waitForFunction(() => (window as unknown as { __olReady?: boolean }).__olReady === true, undefined, { timeout: 20000 }).catch(() => undefined);
    return await f(ctx, page);
  } catch (e) {
    if (late) throw new RenderTimeout('The page took too long to render. If its own scripts keep running (an animation, a loop), they keep the export waiting.');
    throw e;
  } finally {
    if (deadline) clearTimeout(deadline);
    await close();
    release();
  }
}

/* ------------------------------------------------------------------ what the runtime reports */

export interface PageIssue { kind: 'overflow' | 'wrap' | 'offpage' | 'overlap' | 'small-text' | 'contrast' | 'clipped'; text: string; at?: { x: number; y: number; w: number; h: number } }
export interface PageReport { index: number; title: string; issues: PageIssue[] }
export interface DeliverableReport { kind: 'deck' | 'poster' | 'page'; width: number; height: number; pages: PageReport[]; errors: string[] }

/** the size of the deliverable's pages (CSS px), its kind and every page's problems */
async function report(page: import('playwright-core').Page): Promise<DeliverableReport> {
  return await page.evaluate(() => (window as unknown as { __ol: { report(): DeliverableReport } }).__ol.report());
}

export interface RenderedPage { index: number; png: Buffer; report: PageReport }

/**
 * Pages of a deliverable as images (a slide at its own size, a poster at half of it) with their reports. `pages`:
 * 0-based indices (deck); default the first. A web page is shot from the top, `width` CSS px wide.
 */
export async function renderPages(project: string, rel: string, userId: number, opts: { pages?: number[]; width?: number } = {}): Promise<{ report: DeliverableReport; layout: DeliverableLayout; images: RenderedPage[] }> {
  const pageWidth = Math.min(2400, Math.max(320, opts.width ?? 1280));
  // a poster is large (A0: ~3200 CSS px wide): shot at half scale, an image an agent can take in whole
  let kind = 'deck';
  try { kind = deliverableInfo(await liveHtml(project, rel)).kind; } catch { /* rendered as a deck */ }
  const dsf = kind === 'poster' ? 0.5 : 1;
  return withPage(project, rel, userId, 'check', { width: pageWidth, height: 900 }, dsf, async (ctx, page) => {
    const rep = await report(page);
    const want = rep.kind === 'page' ? [0] : [...new Set((opts.pages?.length ? opts.pages : [0]).filter(i => i >= 0 && i < rep.pages.length))].slice(0, 12);
    const layout = await page.evaluate(indices => (window as unknown as { __ol: { layout(pages: number[]): DeliverableLayout } }).__ol.layout(indices), want);
    const cdp = await ctx.newCDPSession(page);
    try { await measureFonts(cdp, layout); } finally { await cdp.detach(); }
    const images: RenderedPage[] = [];
    if (rep.kind === 'page') {
      const full = await page.evaluate(() => Math.min(document.documentElement.scrollHeight, 6000));
      const png = await page.screenshot({ clip: { x: 0, y: 0, width: pageWidth, height: full }, fullPage: true });
      images.push({ index: 0, png, report: rep.pages[0] ?? { index: 0, title: '', issues: [] } });
      return { report: rep, layout, images };
    }
    for (const i of want) {
      const loc = page.locator('[data-ol-slide-index="' + i + '"]');
      const png = await loc.screenshot({ animations: 'disabled' });
      images.push({ index: i, png, report: rep.pages[i] });
    }
    return { report: rep, layout, images };
  });
}

/**
 * A PDF: one page per slide (optionally per click step), a poster at its size, a web page on A4.
 */
export async function deliverablePdf(project: string, rel: string, userId: number, opts: { steps?: boolean } = {}): Promise<Buffer> {
  return withPage(project, rel, userId, 'print', { width: 1280, height: 900 }, 1, async (_ctx, page) => {
    const rep = await report(page);
    if (rep.kind === 'page') return await page.pdf({ format: 'A4', printBackground: true, margin: { top: '12mm', bottom: '12mm', left: '12mm', right: '12mm' } });
    if (rep.kind === 'deck' && opts.steps) await page.evaluate(() => (window as unknown as { __ol: { printSteps(): void } }).__ol.printSteps());
    // the page's own size as CSS has it, not the report's whole pixels: an A0 poster is 3178.58 px wide, and 3179 px
    // printed it 841.4 mm wide (Chromium keeps a PDF page to ~0.01 in: the exact size gives 840.99 mm)
    const size = await page.evaluate(() => { const r = document.querySelector('[data-ol-slide-index="0"]')?.getBoundingClientRect(); return r ? [r.width, r.height] : null; });
    // (unless something scales the page on the screen: then its whole pixels, as before)
    const [w, h] = size && Math.abs(size[0] - rep.width) < 1 && Math.abs(size[1] - rep.height) < 1 ? size : [rep.width, rep.height];
    return await page.pdf({ width: `${w}px`, height: `${h}px`, printBackground: true, preferCSSPageSize: false, margin: { top: '0', right: '0', bottom: '0', left: '0' } });
  });
}

/** for the other things rendered here (render-export.ts: pictures, handouts, PowerPoint) */
export { ORIGIN as RENDER_ORIGIN, withPage, report as pageReport };

export async function shutdownRenderer(): Promise<void> {
  const b = browser;
  browser = null;
  await b?.then(x => x.close()).catch(() => undefined);
}
