/**
 * PDF builds: the document's .tex text (the file on disk is the LaTeX source) -> latexmk.
 * The build directory gets a copy of the master and its child documents with graphics that
 * pdflatex cannot include (svg, eps, ...) converted to PDF, plus links to the project's assets.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { headerValue, layoutCheck, MANAGED_BEGIN, MANAGED_END, pageBreaks, parsePdfWords, texLogErrors, type LayoutCheck, type PageBreaks } from '@overlyx/core';
import { config } from './config.ts';
import { db, DOC_TABLES } from './db.ts';
import { buildDirPath } from './namespaces.ts';
import { manager, DocManager } from './docs.ts';
import { projectDir, resolveProjectPath, findMaster, childDocuments } from './projects.ts';
import { toPdf } from './graphics.ts';
import { sandboxed, sandboxHome, removeSandboxHome, type SandboxSpec } from './sandbox.ts';
import { lstatIn, listIn, readFileIn, readTextIn, writeFileIn, isRegularFileAt } from './confined.ts';
import { readTextFile, markdownAsTex } from './texdoc.ts';
import { googleFont, fontFaces, provideFaceFonts, houseTexFiles, houseFontWarmups, copyFontFile } from './googlefonts.ts';
import { texCacheFor } from './texcache.ts';
import { isXfont } from '@overlyx/core/xfont.ts';
import { mdTypesetting, textFontsOf, TEXLIVE_FONTS, type LocalFont } from '@overlyx/core/md/typesetting.ts';
import { isMarkdownPath } from '@overlyx/core/md/index.ts';
import { isHtmlPath } from '@overlyx/core/html/deliverable.ts';
import { rewriteParentPaths } from './texpaths.ts';
import { staysInside } from './projectfiles.ts';
import { confinedRoot } from './foldershares.ts';
export { rewriteParentPaths };

/**
 * What a document's build may read of its project: the project — or, a document in a folder shared
 * for editing on its own, that folder; a document shared for editing alone, itself
 * (foldershares.ts confinedRoot) — with the sandbox home that goes with it (one of its own: what its
 * people's code leaves there must not reach the project's other builds, nor theirs its own).
 */
export function buildRoot(project: string, rel: string): { root: string; home: string } {
  const folder = confinedRoot(project, rel);
  return folder ? { root: resolveProjectPath(project, folder), home: sandboxHome(`${project}\0${folder}`) } : { root: projectDir(project), home: sandboxHome(project) };
}

export interface BuildResult { ok: boolean; log: string; pdfPath?: string; texPath?: string; warnings: string[]; tex?: string }

/* ------------------------------------------------------------------ build jobs
 * PDF builds are background jobs: a request enqueues one and returns at once; clients poll
 * `buildStatus`. At most `config.maxBuilds` compile at a time (latexmk runs `nice`d so the editor
 * stays responsive), one per document — a request while a build runs marks it for a re-run with
 * the latest content. */

export type JobStatus = 'queued' | 'exporting' | 'compiling' | 'ok' | 'error' | 'cancelled';
export interface BuildJob {
  id: number;
  docId: string;
  engine: 'overlyx';
  status: JobStatus;
  requestedBy: string;
  startedAt: number;
  phaseAt: number;
  finishedAt?: number;
  /** when the export began (the content the build compiles is from then) */
  exportedAt?: number;
  /** when the export read the documents, right after the open ones were saved: a save the clients
   *  were told about up to then is in this build, a later one is not (recorded as builds.source_at) */
  sourceAt?: number;
  /** last line of latexmk output */
  progress: string;
  rerun: boolean;
  result?: BuildResult;
  cancel?: () => void;
  waiters: ((r: BuildResult) => void)[];
}
export interface PublicJob { id: number; status: JobStatus; engine: string; requestedBy: string; startedAt: number; phaseAt: number; finishedAt?: number; progress: string; rerun: boolean }

const jobs = new Map<string, BuildJob>();
const queue: BuildJob[] = [];
let active = 0;
let nextJobId = 1;

export function publicJob(j: BuildJob): PublicJob {
  return { id: j.id, status: j.status, engine: j.engine, requestedBy: j.requestedBy, startedAt: j.startedAt, phaseAt: j.phaseAt, finishedAt: j.finishedAt, progress: j.progress, rerun: j.rerun };
}

/**
 * Enqueue a build (or attach to the running one) and return its job. `auto`: an automatic build
 * (the client's auto-build setting) never marks a running build for a re-run — the client asks
 * again when the document is still newer than the PDF once it is done, so several open editors
 * reacting to the same save do not build twice.
 */
export function requestBuild(docId: string, _engine: string, requestedBy: string, opts: { auto?: boolean } = {}): BuildJob {
  const cur = jobs.get(docId);
  if (cur && (cur.status === 'queued' || cur.status === 'exporting' || cur.status === 'compiling')) {
    if (cur.status !== 'queued' && !opts.auto) cur.rerun = true;   // the content may have changed: build once more afterwards
    return cur;
  }
  const job: BuildJob = { id: nextJobId++, docId, engine: 'overlyx', status: 'queued', requestedBy, startedAt: Date.now(), phaseAt: Date.now(), progress: '', rerun: false, waiters: [] };
  jobs.set(docId, job);
  queue.push(job);
  pump();
  return job;
}

/** The active job of a document (running or the last finished one). */
export function currentJob(docId: string): BuildJob | undefined { return jobs.get(docId); }

export function cancelBuild(docId: string): boolean {
  const j = jobs.get(docId);
  if (!j) return false;
  if (j.status === 'queued') { const i = queue.indexOf(j); if (i >= 0) queue.splice(i, 1); finish(j, { ok: false, log: 'cancelled', warnings: [] }, 'cancelled'); return true; }
  if (j.status === 'exporting' || j.status === 'compiling') { j.rerun = false; j.status = 'cancelled'; j.cancel?.(); return true; }
  return false;
}

type BuildListener = (docId: string, r: BuildResult) => void;
const buildListeners = new Set<BuildListener>();
/** Called after every finished build (the requested document, and its master when a child was built through it). */
export function onBuildFinished(fn: BuildListener): () => void { buildListeners.add(fn); return () => { buildListeners.delete(fn); }; }
function notifyBuilt(docId: string, r: BuildResult): void {
  for (const l of buildListeners) { try { l(docId, r); } catch (e) { console.error('[build] listener failed:', e); } }
}

const isRunning = (j: BuildJob) => j.status === 'queued' || j.status === 'exporting' || j.status === 'compiling';
const waitFor = (j: BuildJob): Promise<BuildResult> => (!isRunning(j) && j.result ? Promise.resolve(j.result) : new Promise(res => j.waiters.push(res)));

/**
 * The result of a build that includes everything written up to `since` (ms): a build exported
 * after then — finished, running or queued — is reused; otherwise one is requested (a running
 * older build is marked for a re-run, and that re-run is awaited).
 */
export async function buildIncluding(docId: string, requestedBy: string, since: number): Promise<BuildResult> {
  for (let attempt = 0; ; attempt++) {
    const cur = jobs.get(docId);
    const fresh = (j: BuildJob) => j.status === 'queued' || (j.exportedAt ?? 0) >= since;
    if (cur && cur.status !== 'cancelled' && fresh(cur)) return waitFor(cur);
    const job = requestBuild(docId, 'overlyx', requestedBy);
    const r = await waitFor(job);
    if (fresh(job) || attempt >= 3) return r;
    await new Promise(res => setImmediate(res));   // the re-run is queued as the old build winds down
  }
}

/** Wait for a document's build to finish (used by the synchronous API variant). */
export function buildPdf(docId: string, opts: { engine?: string; requestedBy?: string } = {}): Promise<BuildResult> {
  const job = requestBuild(docId, 'overlyx', opts.requestedBy ?? 'api');
  if (job.result && (job.status === 'ok' || job.status === 'error' || job.status === 'cancelled')) return Promise.resolve(job.result);
  return new Promise(res => job.waiters.push(res));
}

function pump(): void {
  while (active < config.maxBuilds && queue.length) {
    const job = queue.shift()!;
    active++;
    void runJob(job).finally(() => {
      active--;
      if (job.rerun) { job.rerun = false; requestBuild(job.docId, job.engine, job.requestedBy); }
      pump();
      if (!active && !queue.length) for (const w of idleWaiters.splice(0)) w();
    });
  }
}

const idleWaiters: (() => void)[] = [];
/** Resolves when no build runs or waits (at once when none does): for the server's own work in the build sandbox (texcache.ts). */
export function buildsIdle(): Promise<void> {
  return !active && !queue.length ? Promise.resolve() : new Promise(res => idleWaiters.push(res));
}

function setPhase(job: BuildJob, status: JobStatus): void { job.status = status; job.phaseAt = Date.now(); }
/** (a cancel request may have changed the status while a step was awaited) */
const isCancelled = (job: BuildJob): boolean => (job.status as JobStatus) === 'cancelled';

function finish(job: BuildJob, r: BuildResult, status: JobStatus): void {
  job.result = r; job.status = status; job.finishedAt = Date.now(); job.cancel = undefined;
  for (const w of job.waiters.splice(0)) w(r);
}

async function runJob(job: BuildJob): Promise<void> {
  const t0 = Date.now();
  try {
    const r = await buildViaLatexmk(job);
    finish(job, r, isCancelled(job) ? 'cancelled' : r.ok ? 'ok' : 'error');
  } catch (e) {
    finish(job, { ok: false, log: 'build failed: ' + String(e), warnings: [] }, 'error');
  }
  // a failed build says why (19 Oct 2026 the journal showed only "error in 5 s" for 40 minutes of
  // builds stopped by one \citep the document's biblatex does not have)
  let why = '';
  if (job.status === 'error' && job.result) { try { const first = buildErrors(job.result.log, 1)[0] ?? job.result.log.split('\n').find(l => l.trim()); if (first) why = ` — ${first.slice(0, 200)}`; } catch { /* no reason then */ } }
  console.log(`[build] ${job.docId} ${job.status} in ${Math.round((Date.now() - t0) / 1000)} s${why}`);
}

/** Forget everything kept under a project's documents (the project was deleted): every table keyed by a document (db.ts DOC_TABLES), the build products. */
export function cleanupProjectData(project: string): void {
  try { removeSandboxHome(project); } catch { /* ignore */ }
  const ids = new Set<string>();
  const under = [project.length + 1, project + '/'] as const;
  db.prepare('DELETE FROM doc_notices_seen WHERE notice_id IN (SELECT id FROM doc_notices WHERE substr(doc_id, 1, ?) = ?)').run(...under);
  for (const [t, c] of DOC_TABLES) {
    for (const r of db.prepare(`SELECT DISTINCT ${c} AS id FROM ${t} WHERE substr(${c}, 1, ?) = ?`).all(...under) as { id: string }[]) ids.add(r.id);
    db.prepare(`DELETE FROM ${t} WHERE substr(${c}, 1, ?) = ?`).run(...under);
  }
  for (const id of ids) {
    for (const d of [buildDirPath(id), texExportDir(id)]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
  }
}

/**
 * Where a LaTeX export that is not a build goes (Export ▸ LaTeX): not the build directory, which
 * belongs to the sandbox while a build of the document runs.
 */
export function texExportDir(docId: string): string {
  return buildDirPath(docId) + '.tex';
}

export function buildDir(docId: string): string {
  const d = buildDirPath(docId);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/** how long latexmk may run (ms) */
const LATEXMK_TIMEOUT_MS = 420000;
/** a project's build: its own memory and process limits (sandbox.ts) */
export const BUILD_CGROUP = { memoryMB: 2500, tasks: 512 };
/** how much a build may write into its directory */
const BUILD_DIR_MAX = 3 * 1024 * 1024 * 1024;

/** the bytes of the files below `dir` (symlinks not followed), counting stops past `stop` */
export function dirBytes(dir: string, stop = Infinity): number {
  let total = 0, files = 0;
  const walk = (d: string, depth: number) => {
    if (depth > 12 || total > stop || files > 200000) return;
    let es: fs.Dirent[];
    try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile()) { files++; try { total += fs.lstatSync(p).size; } catch { /* gone */ } }
      if (total > stop) return;
    }
  };
  walk(dir, 0);
  return total;
}

interface RunHandle { done: Promise<{ code: number; out: string }>; kill: () => void }
/** Spawn a (niced) command, collecting its output; `onLine` receives every output line. */
export function run(cmd: string, args: string[], opts: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; nice?: boolean; onLine?: (l: string) => void; sandbox?: Omit<SandboxSpec, 'cwd' | 'env'> }): RunHandle {
  let child: ChildProcess;
  let killed = false;
  const done = new Promise<{ code: number; out: string }>((resolve) => {
    // detached: the command leads its own process group, so cancelling kills latexmk *and* the
    // pdflatex/bibtex it spawned (they would otherwise keep the output pipes open and run on)
    let env: NodeJS.ProcessEnv = { ...process.env, ...opts.env };
    if (opts.sandbox) {
      const s = sandboxed(cmd, args, { ...opts.sandbox, cwd: opts.cwd, env: Object.fromEntries(Object.entries(opts.env ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string')) });
      cmd = s.cmd; args = s.args; env = s.env;
    }
    const spawnOpts = { cwd: opts.cwd, env, detached: true };
    child = opts.nice ? spawn('nice', ['-n', String(config.buildNiceness), cmd, ...args], spawnOpts) : spawn(cmd, args, spawnOpts);
    let out = '';
    let partial = '';
    const cap = (d: Buffer) => {
      const text = d.toString();
      out += text; if (out.length > 2_000_000) out = out.slice(-1_000_000);
      if (opts.onLine) {
        partial += text;
        const lines = partial.split('\n'); partial = lines.pop() ?? '';
        for (const l of lines) if (l.trim()) opts.onLine(l);
      }
    };
    child.stdout?.on('data', cap); child.stderr?.on('data', cap);
    const t = setTimeout(() => { killGroup(child, 'SIGKILL'); out += '\n[timeout]'; }, opts.timeoutMs ?? 240000);
    child.on('close', (code) => { clearTimeout(t); resolve({ code: killed ? -2 : code ?? -1, out: killed ? out + '\n[cancelled]' : out }); });
    child.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out: out + '\n' + String(e) }); });
  });
  return { done, kill: () => { killed = true; killGroup(child, 'SIGTERM'); setTimeout(() => killGroup(child, 'SIGKILL'), 3000); } };
}
function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!child.pid || child.exitCode !== null) return;
  try { process.kill(-child.pid, signal); } catch { try { child.kill(signal); } catch { /* gone */ } }
}

/* ------------------------------------------------------------------ export */

const PDFLATEX_FORMATS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'mps']);

/**
 * Rewrite \includegraphics references to formats pdflatex cannot include (svg, eps, tif, ...)
 * to PDF copies converted into the build directory (same relative path, .pdf extension).
 */
async function rewriteGraphics(text: string, texDir: string, buildTexDir: string, warnings: string[], root: string): Promise<string> {
  const re = /\\includegraphics\s*(\*?)\s*(\[[^\]]*\])?\s*\{([^}]*)\}/g;
  const jobs: { m: string; name: string }[] = [];
  for (const m of text.matchAll(re)) jobs.push({ m: m[0], name: m[3].trim() });
  // images of layout pages: \olimage{keys}{file}
  for (const m of text.matchAll(/\\olimage\s*\{(?:[^{}]|\{[^{}]*\})*\}\s*\{([^}]*)\}/g)) jobs.push({ m: m[0], name: m[1].trim() });
  let out = text;
  const done = new Map<string, string>();
  for (const j of jobs) {
    if (done.has(j.name)) continue;
    const norm = j.name.replace(/\\/g, '/');
    const ext = norm.includes('.') ? norm.slice(norm.lastIndexOf('.') + 1).toLowerCase() : '';
    if (!ext || PDFLATEX_FORMATS.has(ext)) { done.set(j.name, j.name); continue; }
    const src = path.resolve(texDir, norm);
    const dest = path.join(buildTexDir, norm.slice(0, norm.lastIndexOf('.')) + '.pdf');
    const newName = norm.slice(0, norm.lastIndexOf('.')) + '.pdf';
    try {
      // what the build may read only (the project, or the shared folder: buildRoot) — never another project's pictures
      if (!src.startsWith(root + path.sep) || !staysInside(root, src)) { warnings.push(`graphics file outside what the build may read: ${j.name}`); done.set(j.name, j.name); continue; }
      if (!fs.existsSync(src)) { warnings.push(`graphics file not found: ${j.name}`); done.set(j.name, j.name); continue; }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      try { if (fs.lstatSync(dest).isSymbolicLink()) fs.unlinkSync(dest); } catch { /* not there */ }
      if (!fs.existsSync(dest) || fs.statSync(dest).mtimeMs < fs.statSync(src).mtimeMs) await toPdf(src, dest);
      done.set(j.name, newName);
    } catch (e) {
      warnings.push(`graphics conversion failed for ${j.name}: ${String(e)}`);
      done.set(j.name, j.name);
    }
  }
  for (const [name, newName] of done) {
    if (name === newName) continue;
    out = out.split('{' + name + '}').join('{' + newName + '}');
  }
  return out;
}

/** Live text of a project document: the open document's state, else the file. */
function documentText(project: string, rel: string): string {
  const open = manager.docs.get(`${project}/${rel}`);
  if (open) return open.fileText ?? open.toText();
  return readTextFile(resolveProjectPath(project, rel));
}

/** `text` with the managed block OverLyX writes now (`current`'s) in place of its own */
export function freshManagedBlock(text: string, current: string): string {
  const block = (t: string): [number, number] | null => {
    const a = t.indexOf(MANAGED_BEGIN), b = a >= 0 ? t.indexOf(MANAGED_END, a) : -1;
    return a >= 0 && b > a ? [a, b + MANAGED_END.length] : null;
  };
  const x = block(text), y = block(current);
  return x && y ? text.slice(0, x[0]) + current.slice(y[0], y[1]) + text.slice(x[1]) : text;
}

/** Put the document and its children into the build dir (graphics converted) and return the main file. */
export async function exportTex(docId: string, opts: { into?: string } = {}): Promise<{ dir: string; main: string; warnings: string[]; tex: string; readAt: number }> {
  const doc = await manager.open(docId);
  await manager.saveProject(doc.project);   // the files on disk match what is being built
  const readAt = Date.now();
  const dir = opts.into ?? buildDir(docId);
  fs.mkdirSync(dir, { recursive: true });
  const docDir = path.dirname(doc.absPath);
  const warnings: string[] = [];
  const { root } = buildRoot(doc.project, doc.relPath);
  // a build directory last used by a build that read something else (before the document was shared
  // for editing on its own, or after) starts empty: what that build copied in stays out of this one
  // (never through a link: the build directory holds what the project's code left there)
  const was = readTextIn(dir, '.overlyx-root', 4096);
  if (was !== root) {
    if (was !== null || root !== projectDir(doc.project)) { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); }
    writeFileIn(dir, '.overlyx-root', root);
  }
  sweepBuildDir(dir, projectDir(doc.project));
  linkDocumentAssets(docDir, dir, root);
  if (isMarkdownPath(doc.relPath) || isHtmlPath(doc.relPath)) {
    // a markdown document is built from its LaTeX (an HTML article exported as LaTeX too, though its PDF
    // is the page printed: printArticle): the editor's model written as a .tex file — with the
    // Google fonts its front matter names in the build directory (googlefonts.ts), loaded from there
    const lyx = doc.toLyxDocument();
    const fontFiles: Record<string, LocalFont> = {};
    for (const name of textFontsOf(mdTypesetting(lyx.preamble)).filter(n => !TEXLIVE_FONTS.has(n))) {
      // (Panacea is no font file fontspec loads by name: its body is \olmainfont, its files provideFaceFonts' — core xfont.ts)
      const g = isXfont(name) ? null : await googleFont(name);
      if (!g) continue;
      const sub = path.join('ol-fonts', g.slug);
      fs.mkdirSync(path.join(dir, sub), { recursive: true });
      // (a house font: its variable TrueType files, LuaTeX reads no woff2)
      for (const file of g.tex ? houseTexFiles(g) : g.files.map(f => f.file)) copyFontFile(path.join(g.dir, file), path.join(dir, sub, path.basename(file)));
      fontFiles[name] = { path: `./${sub}/`, ...fontFaces(g) };
    }
    const tex = markdownAsTex(lyx, doc.project, doc.relPath, { fontFiles });
    const main = path.join(dir, path.basename(doc.relPath).replace(/\.[^.]+$/, '') + '.tex');
    const rewritten = await rewriteGraphics(tex, docDir, dir, warnings, root);
    fs.writeFileSync(main, rewritten, 'utf8');
    return { dir, main, warnings, tex: rewritten, readAt };
  }
  const files = [doc.relPath, ...childDocuments(doc.project, doc.relPath)];
  const proj = projectDir(doc.project);
  let mainText = '', mainSource = '';
  for (const rel of files) {
    let text: string;
    try { text = documentText(doc.project, rel); } catch { continue; }
    // a layout document last saved before the layout macros changed builds with today's (they
    // write what the editor's check of its text boxes needs); the file itself changes on its next save
    if (rel === doc.relPath && text.includes('\\begin{olbox}')) text = freshManagedBlock(text, await doc.textAsync());
    const relToDoc = path.relative(docDir, path.join(proj, rel));
    if (relToDoc.startsWith('..')) continue;   // outside the document's directory: found through TEXINPUTS
    // what the build may not read (a document shared for editing alone: the files beside it) stays out
    if (path.join(proj, rel) !== root && !path.join(proj, rel).startsWith(root + path.sep)) continue;
    const target = path.join(dir, relToDoc);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    try { if (fs.lstatSync(target).isSymbolicLink()) fs.unlinkSync(target); } catch { /* not there */ }
    const rewritten = rewriteParentPaths(await rewriteGraphics(text, path.dirname(path.join(proj, rel)), path.dirname(target), warnings, root), path.dirname(path.join(proj, rel)), root);
    fs.writeFileSync(target, rewritten, 'utf8');
    if (rel === doc.relPath) { mainText = rewritten; mainSource = text; }
  }
  // a layout document: the source as built (before the path rewriting), for the check of its text
  // boxes against the PDF (layoutCheckOf: which boxes are unchanged since)
  const olsrc = path.join(dir, path.basename(doc.relPath, '.tex') + '.olsrc');
  if (mainSource.includes('\\begin{olbox}')) fs.writeFileSync(olsrc, mainSource, 'utf8'); else fs.rmSync(olsrc, { force: true });
  return { dir, main: path.join(dir, path.basename(doc.relPath)), warnings, tex: mainText, readAt };
}

/**
 * Make the document's graphics and asset directories visible in the build directory (symlinks),
 * like LyX's temp-dir export. Packages such as `svg` need the files in the working directory to
 * find/keep their conversion cache (svg-inkscape/) and to compare timestamps.
 */
export function linkDocumentAssets(docDir: string, buildDirPath: string, root?: string): void {
  // what the build may not read (a document shared for editing alone: its folder is not the build's, buildRoot) is not linked
  if (root && docDir !== root && !docDir.startsWith(root + path.sep)) return;
  // graphics, and font files kept next to the document (fontspec's `Path=./` looks in the build directory)
  const LINK_EXT = new Set(['.svg', '.svgz', '.png', '.jpg', '.jpeg', '.eps', '.ps', '.tif', '.tiff', '.gif', '.bmp', '.webp', '.pdf_tex', '.pdf', '.ttf', '.otf', '.ttc', '.pfb', '.pfa', '.afm']);
  // Sub-directories are re-created as real directories with symlinked files (never symlinked as a
  // whole): LaTeX may write .aux/.bbl files into them, and those must land in the build directory,
  // not in the user's project.
  let count = 0;
  const linkDir = (srcDir: string, destDir: string, depth: number) => {
    if (depth > 4 || count > 5000) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(srcDir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'svg-inkscape') continue;
      const src = path.join(srcDir, e.name);
      const dest = path.join(destDir, e.name);
      if (e.isDirectory()) {
        try { const st = fs.lstatSync(dest); if (st.isSymbolicLink()) fs.unlinkSync(dest); } catch { /* does not exist */ }
        try { fs.mkdirSync(dest, { recursive: true }); } catch { /* ignore */ }
        linkDir(src, dest, depth + 1);
        continue;
      }
      // in sub-directories every file may be needed (\input{sub/file}); at the top level only graphics
      // (other files are found through TEXINPUTS, and the documents are written by exportTex)
      if (depth === 0 && !LINK_EXT.has(path.extname(e.name).toLowerCase())) continue;
      if (e.name.endsWith('.tex')) continue;
      // a PDF next to a document of the same name is that document's output (an earlier build),
      // not a figure: linking it would make the build write into the user's project
      if (/\.pdf$/i.test(e.name) && ['.lyx', '.tex'].some(x => fs.existsSync(path.join(srcDir, e.name.replace(/\.pdf$/i, x))))) continue;
      try {
        const st = fs.lstatSync(dest);
        if (st.isSymbolicLink()) { if (fs.readlinkSync(dest) === src) continue; fs.unlinkSync(dest); }
        else continue; // a real file produced by the build (or the exporter): leave it alone
      } catch { /* does not exist */ }
      try { fs.symlinkSync(src, dest); count++; } catch { /* ignore */ }
    }
  };
  linkDir(docDir, buildDirPath, 0);
  // the svg package keeps its conversion cache (svg-inkscape/) next to the document when compiling
  // locally: the build works on a copy of it in the build directory (the sandbox writes nowhere in
  // the project), and what it adds goes back afterwards (svgCacheBack)
  for (const name of svgCacheFiles(docDir)) {
    const src = path.join(docDir, SVG_CACHE, name), st = fs.statSync(src);
    const have = lstatIn(buildDirPath, path.join(SVG_CACHE, name));
    if (have?.isFile() && have.size === st.size && have.mtimeMs === st.mtimeMs) continue;
    try { writeFileIn(buildDirPath, path.join(SVG_CACHE, name), fs.readFileSync(src), { mtime: st.mtime }); } catch { /* the build converts it again */ }
  }
}

const SVG_CACHE = 'svg-inkscape';
const SVG_CACHE_MAX_FILE = 20 * 1024 * 1024, SVG_CACHE_MAX_FILES = 500;

/** The regular files of a project directory's svg-inkscape/ (none when it is missing or not a real directory). */
function svgCacheFiles(dir: string): string[] {
  const d = path.join(dir, SVG_CACHE);
  try { if (!fs.lstatSync(d).isDirectory()) return []; } catch { return []; }
  return fs.readdirSync(d, { withFileTypes: true }).filter(e => e.isFile() && !e.name.startsWith('.')).map(e => e.name).slice(0, SVG_CACHE_MAX_FILES);
}

/** What the build added to its copy of the svg package's cache goes into the project's svg-inkscape/ (regular files only, never through a link). */
function svgCacheBack(buildDirPath: string, docDir: string): void {
  let n = 0;
  for (const name of listIn(buildDirPath, SVG_CACHE)) {
    if (name.startsWith('.') || name.endsWith('.overlyx-tmp') || ++n > SVG_CACHE_MAX_FILES) continue;
    const st = lstatIn(buildDirPath, path.join(SVG_CACHE, name));
    if (!st?.isFile() || st.size > SVG_CACHE_MAX_FILE) continue;
    const dest = path.join(docDir, SVG_CACHE, name);
    try { const cur = fs.lstatSync(dest); if (cur.isFile() && cur.size === st.size && cur.mtimeMs === st.mtimeMs) continue; } catch { /* new */ }
    const data = readFileIn(buildDirPath, path.join(SVG_CACHE, name), SVG_CACHE_MAX_FILE);
    if (!data) continue;
    try { writeFileIn(docDir, path.join(SVG_CACHE, name), data, { mtime: st.mtime }); } catch (e) { console.warn(`[build] svg cache ${name}: ${(e as Error).message}`); }
  }
}

/**
 * Make a build directory hold only what the server puts there and LaTeX writes: real directories,
 * regular files, and the links linkDocumentAssets makes (to files of the project). The build runs
 * a project's own code (latexmkrc), which can leave anything in the directory — a link out of it,
 * a FIFO; the server writes the next build's files there and reads its results from there.
 * Runs before an export and after every build, when nothing of the sandbox is running any more
 * (builds of one document never overlap; bwrap's PID namespace ends with the build).
 */
export function sweepBuildDir(dir: string, projectRoot: string): void {
  const root = path.resolve(projectRoot) + path.sep;
  const walk = (d: string, depth: number) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 12) walk(p, depth + 1); else fs.rmSync(p, { recursive: true, force: true }); continue; }
      if (e.isFile()) continue;
      if (e.isSymbolicLink()) {
        let target = '';
        try { target = path.resolve(d, fs.readlinkSync(p)); } catch { /* gone */ }
        let ok = false;
        try { ok = target.startsWith(root) && fs.realpathSync(target).startsWith(fs.realpathSync(root)) && fs.statSync(target).isFile(); } catch { /* dangling */ }
        if (ok) continue;
      }
      try { fs.rmSync(p, { force: true, recursive: true }); } catch { /* gone */ }
    }
  };
  walk(dir, 0);
}

export function texInputs(docDir: string, buildDirPath: string, projDir?: string): NodeJS.ProcessEnv {
  // not recursive: a stray main.bbl/main.aux in some sub-directory of the project must not be picked up;
  // the project's root last, for the paths rewriteParentPaths made root-relative
  const inputs = `${buildDirPath}:${docDir}:${projDir && projDir !== docDir ? projDir + ':' : ''}`;
  // openout_any=p: TeX may only write below the build directory (the sandbox enforces the same)
  // fonts next to the document (fontspec by file name, LuaTeX / XeTeX) are found through the font paths
  // openin_any=p (paranoid): TeX may not \input / \openin absolute or parent-directory paths, so a
  // document cannot read /etc/passwd or files outside its own tree into the PDF or log; openout_any=p
  // likewise confines writes below the build directory (the sandbox enforces both as well).
  return { TEXINPUTS: inputs, BIBINPUTS: inputs, BSTINPUTS: inputs, TTFONTS: inputs, OPENTYPEFONTS: inputs, T1FONTS: inputs, AFMFONTS: inputs, openin_any: 'p', openout_any: 'p', max_print_line: '1000' };
}

async function buildViaLatexmk(job: BuildJob): Promise<BuildResult> {
  const requestedId = job.docId;
  // a child document is built through its master; the child's live content is used because open
  // documents are written to disk first
  const { project, relPath } = DocManager.parseId(requestedId);
  if (isHtmlPath(relPath)) return printArticle(job);
  const masterRel = findMaster(project, relPath);
  const docId = masterRel ? `${project}/${masterRel}` : requestedId;
  const doc = await manager.open(docId);
  const docDir = path.dirname(doc.absPath);
  setPhase(job, 'exporting');
  job.exportedAt = Date.now();
  job.cancel = () => { /* the export cannot be interrupted; its result is discarded (see isCancelled below) */ };
  let exp: Awaited<ReturnType<typeof exportTex>>;
  try {
    exp = await exportTex(docId);
  } catch (e) {
    const r: BuildResult = { ok: false, log: 'export failed: ' + String(e), warnings: [] };
    record(requestedId, r, job.exportedAt);
    return r;
  }
  job.sourceAt = exp.readAt;
  if (isCancelled(job)) return { ok: false, log: 'cancelled', warnings: [] };
  setPhase(job, 'compiling');
  const base = path.basename(exp.main, '.tex');
  // the TeX engine: non-TeX fonts (fontspec) need XeTeX or LuaTeX — like LyX, XeTeX unless the
  // document's default output format says LuaTeX (pdf5); an explicit pdf4 / pdf5 is honoured too
  const header = { lines: doc.getMeta().headerLines };
  const outFmt = headerValue(header, 'default_output_format') ?? 'default';
  const nonTex = headerValue(header, 'use_non_tex_fonts') === 'true';
  // a TeX magic comment at the top of the file (`%!TEX TS-program = lualatex`, `% !TeX program =
  // xelatex` — what TeXShop, Overleaf and LaTeX Workshop read) names the engine the author builds with
  const magic = magicEngine(doc.fileText ?? await doc.textAsync());
  // fonts by name on runs of text (\olfont, core fontface.ts): the Google ones copied into the build
  // directory, where LuaTeX finds them by name (OSFONTDIR) — such a document is built with LuaLaTeX
  // (fontspec; XeTeX would not see the folder) unless the author named XeTeX
  const faceFonts = await provideFaceFonts(exp.tex, exp.dir).catch(() => null);
  // (a Google font named by \setmainfont too: LuaTeX finds it in OSFONTDIR, XeTeX would not)
  const faces = /\\ol(?:font(?:set)?|mainfont)[[{]/.test(exp.tex) || !!faceFonts;
  // markdown is UTF-8 through and through (emoji, arrows, any script): LuaTeX takes it as it is
  const engineFlag = isMarkdownPath(doc.relPath) ? '-pdflua' : magic ?? (outFmt === 'pdf5' ? '-pdflua' : outFmt === 'pdf4' ? '-pdfxe' : faces ? '-pdflua' : nonTex ? '-pdfxe' : '-pdf');
  // build products must be real files in the build directory, never links into the project
  for (const ext of ['.pdf', '.synctex.gz', '.aux', '.log', '.out', '.bbl', '.blg', '.toc', '.fls', '.fdb_latexmk']) {
    const f = path.join(exp.dir, base + ext);
    try { if (fs.lstatSync(f).isSymbolicLink()) fs.unlinkSync(f); } catch { /* not there */ }
  }
  // (a document in a folder shared for editing on its own reads that folder only, one shared alone itself: buildRoot)
  const { root, home } = buildRoot(project, doc.relPath);
  // the project's own code runs in this build: a latexmkrc in the document's directory (Perl) is
  // honoured when the build may read that directory — the project, or a folder shared on its own;
  // not for a document shared for editing alone, whose build reads that document only
  const projectCode = docDir === root || docDir.startsWith(root + path.sep);
  // -norc: no latexmkrc but that one — not one a build left in its directory or its HOME (LuaTeX's
  // Lua writes files there, and latexmk reads ./latexmkrc and ~/.latexmkrc by itself: a document
  // shared alone ran a program that way in its next build). The project's is read where it appears
  // on the command line, so it comes first: our engine choice wins
  const args: string[] = ['-norc'];
  if (projectCode) {
    for (const rc of ['latexmkrc', '.latexmkrc']) {
      const f = path.join(docDir, rc);
      if (fs.existsSync(f)) { args.push('-r', f); break; }
    }
  }
  // -pvc-: a latexmkrc written for the author's desktop ($preview_continuous_mode = 1) must not
  // keep latexmk watching the files until the timeout; -f: an error TeX recovers from (an undefined
  // macro, a missing figure) must not stop latexmk after the first pass — without bibtex / biber
  // and the reruns every citation and reference is "??" until the next build.
  // -shell-escape (minted's Pygments, the svg package's Inkscape, TikZ externalisation…) where the
  // project's code runs anyway: its people can already start any program in the sandbox — one line of
  // latexmkrc turns this on — so it gives them nothing new. A document shared alone keeps TeX Live's
  // restricted list (shell_escape = p): its build starts no program its editors chose.
  args.push(engineFlag, ...(projectCode ? ['-shell-escape'] : []), '-pvc-', '-g', '-f', '-interaction=nonstopmode', '-file-line-error', '-synctex=1', base + '.tex');
  // the build directory is the only writable place (the svg package's cache is a copy in it); the
  // shared cache is not readable (it holds every user's converted pictures and parsed bibliographies)
  // LuaTeX's font caches the server made for every build, read-only (texcache.ts)
  const cache = texCacheFor(home, engineFlag === '-pdflua' || !!faceFonts);
  const sandbox = { rw: [exp.dir], ro: [root, ...cache.ro], home, cgroup: BUILD_CGROUP };
  const texEnv = { ...texInputs(docDir, exp.dir, root), ...(faceFonts ? { OSFONTDIR: faceFonts } : {}), ...cache.env };
  // a house font's faces LuaTeX would cache in the build: one per run first (caching them all in
  // the build would take more memory than it may use; googlefonts.ts houseFontWarmups)
  if (faceFonts) {
    for (const w of houseFontWarmups(exp.tex, cache.fontDirs)) {
      setPhase(job, 'compiling');
      job.progress = `preparing the font ${w.file}`;
      fs.writeFileSync(path.join(exp.dir, 'ol-font-cache.tex'), w.doc);
      await run('lualatex', ['-interaction=nonstopmode', 'ol-font-cache.tex'], { cwd: exp.dir, env: texEnv, timeoutMs: 180000, nice: true, sandbox }).done.catch(() => null);
    }
  }
  const proc = run('latexmk', args, {
    cwd: exp.dir, env: texEnv, timeoutMs: LATEXMK_TIMEOUT_MS, nice: true,
    sandbox,
    onLine: (l) => { job.progress = l.slice(0, 200); },
  });
  job.cancel = () => { job.status = 'cancelled'; proc.kill(); };
  // a build that writes more than BUILD_DIR_MAX into its directory is stopped (one document filling the disk)
  const watch = setInterval(() => {
    if (dirBytes(exp.dir, BUILD_DIR_MAX) > BUILD_DIR_MAX) { clearInterval(watch); job.progress = 'stopped: the build wrote too much'; proc.kill(); }
  }, 3000);
  const r = await proc.done;
  clearInterval(watch);
  job.cancel = undefined;
  // nothing of the sandbox runs any more: whatever the project's code left behind goes
  sweepBuildDir(exp.dir, projectDir(project));
  svgCacheBack(exp.dir, docDir);
  if (isCancelled(job)) { const c: BuildResult = { ok: false, log: 'cancelled', warnings: [] }; record(requestedId, c); return c; }
  const pdf = path.join(exp.dir, base + '.pdf');
  let log = r.out;
  const warnings = [...exp.warnings];
  let realErrors = r.code !== 0;
  const full = readTextIn(exp.dir, base + '.log', 64 * 1024 * 1024);
  if (full !== null) {
    log = extractErrors(full) + '\n\n---- latexmk output ----\n' + r.out.slice(-20000);
    // errors raised inside the generated bibliography come from malformed .bib entries, not from the
    // document: the PDF is still produced, so report them as warnings (as LyX does)
    const errs = errorLocations(full);
    const bbl = errs.filter(e => /\.bbl$/.test(e.file));
    // a .bib that BibTeX / biber cannot read: named at the top of the log and as warnings (the PDF is
    // there, without those entries) — latexmk's failure for it alone is no LaTeX error
    const blg = readTextIn(exp.dir, base + '.blg', 4 * 1024 * 1024);
    const bib = blg ? bibtexErrors(blg) : [];
    if (bib.length) { log = `BibTeX:\n${bib.join('\n')}\n\n` + log; warnings.push(...bib.map(e => `bibliography: ${e}`)); }
    realErrors = errs.length > bbl.length || (r.code !== 0 && errs.length === 0 && !bib.length);
    if (bbl.length) warnings.push(...bbl.map(e => `bibliography: ${path.basename(e.file)}:${e.line}: ${e.message}`));
  }
  const havePdf = isRegularFileAt(pdf);
  const ok = !realErrors && havePdf;
  // stopped at the time limit: said first, in TeX's own error form (the pane lists it on top) — the log
  // of a TeX caught in a loop says nothing, and "[timeout]" stood at the very end of latexmk's output
  if (r.out.includes('\n[timeout]')) log = `! The build was stopped after ${Math.round(LATEXMK_TIMEOUT_MS / 60000)} minutes: TeX did not finish. Usually an endless loop — a macro that calls itself, a \\loop or \\whiledo that never ends, a TikZ or pgfplots picture too big to compute; look at what changed last.\n\n` + log;
  // a package that runs a program and could not (minted): why, in plain words, also first
  const note = programNote(log, projectCode);
  if (note) log = `! ${note}\n\n` + log;
  if (masterRel) log = `(built master document ${masterRel})\n` + log;
  const res: BuildResult = { ok, log, pdfPath: havePdf ? pdf : undefined, texPath: exp.main, warnings, tex: exp.tex };
  // a child document built through its master: its row names its own copy in the build directory as
  // its LaTeX, so that its editor maps lines (inverse search, error lines, Sync to PDF) to its own text
  const ownTex = docId === requestedId ? exp.main : builtCopyOf(exp.dir, docDir, resolveProjectPath(project, relPath));
  record(requestedId, { ...res, texPath: ownTex ?? exp.main }, job.sourceAt);
  if (docId !== requestedId) record(docId, res, job.sourceAt);
  // the master's other chapters show this PDF in their tabs too — opened after a build of the master, a
  // chapter had none until it was built itself
  for (const rel of childDocuments(project, masterRel ?? relPath)) {
    const id = `${project}/${rel}`, copy = id === requestedId ? null : builtCopyOf(exp.dir, docDir, resolveProjectPath(project, rel));
    if (copy) record(id, { ...res, texPath: copy }, job.sourceAt);
  }
  notifyBuilt(requestedId, res);
  if (docId !== requestedId) notifyBuilt(docId, res);
  return res;
}

/**
 * An HTML article's PDF (an .html document is one, docs.ts): no LaTeX — the page as a browser prints
 * it, by the renderer's headless Chromium (render.ts), on behalf of the project's owner.
 */
async function printArticle(job: BuildJob): Promise<BuildResult> {
  const docId = job.docId;
  const doc = await manager.open(docId);
  setPhase(job, 'exporting');
  job.exportedAt = Date.now();
  job.cancel = () => { /* the print cannot be interrupted; its result is discarded */ };
  await manager.saveProject(doc.project);
  job.sourceAt = Date.now();
  if (isCancelled(job)) return { ok: false, log: 'cancelled', warnings: [] };
  setPhase(job, 'compiling');
  let res: BuildResult;
  try {
    const { projectRow } = await import('./access.ts');
    const owner = projectRow(doc.project)?.owner_id;
    if (owner == null) throw new Error('the project has no owner to print it for');
    const { deliverablePdf } = await import('./render.ts');
    // (a page in a folder shared for editing on its own sees that folder only: deliverables.ts pageToken)
    const pdf = await deliverablePdf(doc.project, doc.relPath, owner);
    const dir = buildDir(docId);
    const name = path.basename(doc.relPath).replace(/\.[^.]+$/, '') + '.pdf';
    writeFileIn(dir, name, pdf);
    res = { ok: true, log: `${doc.relPath} printed as a web page (${pdf.length} bytes)`, pdfPath: path.join(dir, name), warnings: [] };
  } catch (e) {
    res = { ok: false, log: 'printing the page failed: ' + String((e as Error)?.message ?? e), warnings: [] };
  }
  if (isCancelled(job)) return { ok: false, log: 'cancelled', warnings: [] };
  record(docId, res, job.sourceAt);
  notifyBuilt(docId, res);
  return res;
}

/** Where the export put its copy of a document below the master's directory (`docDir`), if it is there. */
function builtCopyOf(dir: string, docDir: string, abs: string): string | null {
  const rel = path.relative(docDir, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return isRegularFileAt(path.join(dir, rel)) ? path.join(dir, rel) : null;
}

/** The latexmk engine flag named by a TeX magic comment in the first lines of a document, if any. */
export function magicEngine(text: string): '-pdf' | '-pdfxe' | '-pdflua' | null {
  const head = text.split('\n', 40).join('\n');
  const m = /^\s*%\s*!\s*TeX\s+(?:TS-)?program\s*=\s*([A-Za-z-]+)/im.exec(head);
  if (!m) return null;
  const e = m[1].toLowerCase();
  if (e === 'lualatex' || e === 'luatex' || e === 'lualatex-dev') return '-pdflua';
  if (e === 'xelatex' || e === 'xetex' || e === 'xelatex-dev') return '-pdfxe';
  if (e === 'pdflatex' || e === 'pdftex' || e === 'latex' || e === 'pdflatex-dev') return '-pdf';
  return null;
}

/** `sourceAt`: when the build read the document (BuildJob.sourceAt) */
function record(docId: string, r: BuildResult, sourceAt?: number): void {
  db.prepare('INSERT INTO builds (doc_id, status, log, pdf_path, tex_path, updated_at, warnings, source_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(doc_id) DO UPDATE SET status=excluded.status, log=excluded.log, pdf_path=excluded.pdf_path, tex_path=excluded.tex_path, updated_at=excluded.updated_at, warnings=excluded.warnings, source_at=excluded.source_at')
    .run(docId, r.ok ? 'ok' : 'error', r.log.slice(-200000), r.pdfPath ?? null, r.texPath ?? null, Date.now(), JSON.stringify(r.warnings ?? []), sourceAt ?? null);
}

export interface BuildRow { status: string; log: string; pdf_path: string | null; tex_path: string | null; updated_at: number; warnings: string[]; /** when the build read the document (null: recorded before this was kept) */ source_at: number | null }
export function lastBuild(docId: string): BuildRow | undefined {
  const row = db.prepare('SELECT status, log, pdf_path, tex_path, updated_at, warnings, source_at FROM builds WHERE doc_id = ?').get(docId) as (Omit<BuildRow, 'warnings'> & { warnings: string | null }) | undefined;
  if (!row) return undefined;
  let warnings: string[] = [];
  try { warnings = row.warnings ? JSON.parse(row.warnings) : []; } catch { /* ignore */ }
  return { ...row, warnings };
}

/** Errors of a -file-line-error log: { file, line, message }. */
export function errorLocations(log: string): { file: string; line: number; message: string }[] {
  const out: { file: string; line: number; message: string }[] = [];
  for (const l of log.split('\n')) {
    const m = /^(.+?):(\d+): (.*)$/.exec(l);
    if (m && !/^(l|line)$/.test(m[1])) out.push({ file: m[1], line: Number(m[2]), message: m[3] });
    else if (l.startsWith('! ')) out.push({ file: '', line: 0, message: l.slice(2) });
  }
  return out;
}

/** The first errors of a failed build's log, one line each ("paper.tex:42: Undefined control sequence. — at «\\foo»"), most useful first (core texLogErrors). */
export function buildErrors(log: string, max = 5): string[] {
  const out = texLogErrors(log, max).map(e => `${e.file ? `${path.basename(e.file)}:${e.line}: ` : ''}${e.message}${e.at ? ` — at «${e.at}»` : e.runaway ? ` — the argument began «${e.runaway.slice(0, 60)}»` : ''}`);
  if (!out.length && /Fatal error|Emergency stop|export failed|build failed/.test(log)) out.push((/.*(Fatal error|Emergency stop|export failed|build failed).*/.exec(log)?.[0] ?? 'the build failed').slice(0, 200));
  return out;
}

/**
 * BibTeX's and biber's complaints from their log (<base>.blg) as `refs.bib:3: message` lines — the
 * LaTeX log has none of them, and the build said "(no errors found in log)" while the PDF lacked
 * its bibliography.
 */
export function bibtexErrors(blg: string): string[] {
  const out: string[] = [];
  for (const l of blg.split('\n')) {
    const at = /^(.*?)---line (\d+) of file (.+?\.bib)\s*$/.exec(l);
    if (at) { out.push(`${path.basename(at[3])}:${at[2]}: ${at[1].trim()}`); continue; }
    const open = /^I couldn't open (?:database |style )?file (.+?)\s*$/.exec(l);
    if (open) { out.push(`BibTeX could not open ${open[1]}`); continue; }
    const biber = /\bERROR - (.*)$/.exec(l);
    if (biber) out.push(biber[1].trim());
  }
  return [...new Set(out)];
}

/**
 * Why a build failed for want of a program a package runs — minted runs Pygments — in plain words,
 * with what to do; null when that is not the case. minted's own messages blame the wrong thing ("You
 * must have `pygmentize' installed" when it was there but the build could not start it).
 * `shellEscape`: whether the build could start programs (buildViaLatexmk's projectCode).
 */
export function programNote(log: string, shellEscape: boolean): string | null {
  if (!/Package minted Error/.test(log)) return null;
  const listings = 'Meanwhile the listings package sets code without a program: \\usepackage{listings} and \\begin{lstlisting}[language=Python] … \\end{lstlisting}.';
  if (!shellEscape) return `minted cannot work in this document: it runs the program Pygments, and the build of a document shared for editing on its own starts no programs. ${listings}`;
  if (/You must have `pygmentize' installed/.test(log)) return `minted needs Pygments (the program pygmentize), which this server does not have — the server's administrator can install it (apt install python3-pygments). ${listings}`;
  return null;
}

/** Pull "! error" blocks and file:line:error lines out of a LaTeX log. */
export function extractErrors(log: string): string {
  const lines = log.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('!') || /^[^:\s]+\.tex:\d+:/.test(l) || /^LaTeX (Error|Warning)/.test(l) || /Undefined control sequence/.test(l) || /Citation .* undefined|Reference .* undefined/.test(l)) {
      out.push(lines.slice(i, i + 3).join('\n'));
      i += 2;
    }
  }
  return out.length ? out.join('\n\n') : '(no LaTeX errors in the log)';
}

export { resolveProjectPath };

/* ---------------------------------------------------------------- SyncTeX */

/** A box in the PDF (points, origin at the page's top-left): `x`/`y` its reference point, `h`/`v` the left/bottom of the box, `W`/`H` its width and height. */
export interface SyncBox { page: number; x: number; y: number; h: number; v: number; W: number; H: number }

/**
 * The last build's PDF and .synctex.gz, the master's .tex (`main`) and the document's own .tex as built
 * (`tex`, relative to the build directory: a child document built through its master is its copy
 * below it, `sections/appendix.tex`) — or null when there is nothing to synchronize with.
 */
function synctexFiles(docId: string): { dir: string; pdf: string; main: string; tex: string } | null {
  const b = lastBuild(docId);
  if (!b?.pdf_path || !isRegularFileAt(b.pdf_path)) return null;
  const dir = path.dirname(b.pdf_path), pdf = path.basename(b.pdf_path);
  if (!lstatIn(dir, pdf.replace(/\.pdf$/, '.synctex.gz'))?.isFile()) return null;
  const main = pdf.replace(/\.pdf$/, '.tex');
  const own = b.tex_path ? path.relative(dir, b.tex_path) : '';
  return { dir, pdf, main, tex: own && !own.startsWith('..') && !path.isAbsolute(own) ? own.split(path.sep).join('/') : main };
}

/**
 * The project document a file SyncTeX names is (`<project>/<path>`), or null: a copy in the build
 * directory is the file of that name below the master's directory; a file read from the project
 * itself (found through TEXINPUTS) is that file. Only a regular file of the project counts.
 */
function sourceDocument(docId: string, dir: string, input: string): string | null {
  const { project, relPath } = DocManager.parseId(docId);
  const abs = path.resolve(dir, input);
  let rel: string;
  const inBuild = path.relative(dir, abs);
  if (!inBuild.startsWith('..') && !path.isAbsolute(inBuild)) rel = path.posix.join(path.posix.dirname(findMaster(project, relPath) ?? relPath), inBuild.split(path.sep).join('/'));
  else {
    const inProject = path.relative(projectDir(project), abs);
    if (inProject.startsWith('..') || path.isAbsolute(inProject)) return null;
    rel = inProject.split(path.sep).join('/');
  }
  rel = path.posix.normalize(rel);
  if (!rel || rel.startsWith('..') || path.posix.isAbsolute(rel)) return null;
  try { if (!isRegularFileAt(resolveProjectPath(project, rel))) return null; } catch { return null; }
  return `${project}/${rel}`;
}

/** `synctex` in the sandbox, reading the build directory only: a build running meanwhile may have put anything there */
function synctex(args: string[], cwd: string): Promise<string> {
  const s = sandboxed('synctex', args, { rw: [], ro: [cwd], cwd, env: {}, home: false });
  return new Promise((resolve, reject) => {
    execFile(s.cmd, s.args, { cwd, env: s.env, timeout: 8000, maxBuffer: 4 * 1024 * 1024 }, (err, out) => (err && !out ? reject(err) : resolve(String(out))));
  });
}

/** Forward search: where line `line` (1-based) of the built .tex ended up in the PDF (`synctex view`); several boxes when the line spans more than one. */
export async function synctexView(docId: string, line: number, column = 0): Promise<SyncBox[]> {
  const f = synctexFiles(docId);
  if (!f) return [];
  const out = await synctex(['view', '-i', `${line}:${column}:${f.tex}`, '-o', f.pdf], f.dir);
  const boxes: SyncBox[] = [];
  let cur: Partial<SyncBox> | null = null;
  for (const l of out.split('\n')) {
    const m = /^(Page|x|y|h|v|W|H):(.*)$/.exec(l.trim());
    if (!m) continue;
    if (m[1] === 'Page') { if (cur?.page) boxes.push(cur as SyncBox); cur = { page: Number(m[2]) }; continue; }
    if (cur) (cur as Record<string, number>)[m[1]] = Number(m[2]);
  }
  if (cur?.page) boxes.push(cur as SyncBox);
  return boxes.filter(b => b.page > 0 && Number.isFinite(b.h) && Number.isFinite(b.v));
}

/**
 * Inverse search: the source line under a point of the PDF (`synctex edit`; x/y in points from the
 * page's top-left). `file`: as built, relative to the build directory; `doc`: the project document it
 * is (a chapter \input by the master, the master seen from a chapter) — null for one that is no file of
 * the project (a Markdown document's generated .tex is its document's own: the caller's).
 */
export async function synctexEdit(docId: string, page: number, x: number, y: number): Promise<{ file: string; doc: string | null; line: number; column: number; word?: string; context?: string } | null> {
  const f = synctexFiles(docId);
  if (!f) return null;
  const out = await synctex(['edit', '-o', `${page}:${x.toFixed(2)}:${y.toFixed(2)}:${f.pdf}`], f.dir);
  const input = /^Input:(.*)$/m.exec(out)?.[1]?.trim() ?? '';
  const line = Number(/^Line:(\d+)/m.exec(out)?.[1] ?? NaN);
  const column = Number(/^Column:(-?\d+)/m.exec(out)?.[1] ?? -1);
  if (!Number.isFinite(line) || line < 1) return null;
  const rel = input ? path.relative(f.dir, path.resolve(f.dir, input)) : '';
  const file = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : path.basename(input);
  // the word under the point (pdfTeX gives no column): where on the line the caret goes
  const at = await wordAt(f.dir, f.pdf, page, x, y).catch(() => null);
  return { file, doc: input ? sourceDocument(docId, f.dir, input) : null, line, column, ...(at ? { word: at.word, context: at.context } : {}) };
}

/** The PDF's word at a point of a page (pt from its top-left; the nearest on that line within a few points), its punctuation and a line-end hyphen left off — from `pdftotext -bbox` of that page, in the sandbox. */
async function wordAt(dir: string, pdf: string, page: number, x: number, y: number): Promise<{ word: string; context: string } | null> {
  const s = sandboxed('pdftotext', ['-bbox', '-f', String(page), '-l', String(page), pdf, '-'], { rw: [], ro: [dir], cwd: dir, env: {}, home: false });
  const out = await new Promise<string>((resolve, reject) => {
    execFile(s.cmd, s.args, { cwd: dir, env: s.env, timeout: 8000, maxBuffer: 16 * 1024 * 1024 }, (err, o) => (err ? reject(err) : resolve(String(o))));
  });
  const line = (parsePdfWords(out)[0]?.words ?? []).filter(w => y >= w.y0 - 1 && y <= w.y1 + 1).sort((a, b) => a.x0 - b.x0);
  let best = -1, bestD = 6;
  line.forEach((w, i) => { const d = x < w.x0 ? w.x0 - x : x > w.x1 ? x - w.x1 : 0; if (d < bestD) { bestD = d; best = i; } });
  const clean = (t: string) => t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  const word = best >= 0 ? clean(line[best].text) : '';
  if (word.length < 2) return null;
  // the words around it on its line: the same word elsewhere in the paragraph (or in a footnote of it) is told apart by them
  const context = line.slice(Math.max(0, best - 2), best + 3).map(w => clean(w.text)).filter(Boolean).join(' ');
  return { word, context };
}

/**
 * The pages of the last build for the editor's Pages view (core pagebreaks.ts): where each page
 * begins in the built .tex, the first words of each page, the running heads and feet, the paper and
 * text block — from the .synctex.gz and the PDF's words (`pdftotext -bbox`, in the sandbox). Kept per
 * PDF file (path, size, time), so every editor of the document asks once per build.
 */
const pagesCache = new Map<string, { key: string; value: PageBreaks }>();
export async function synctexPages(docId: string): Promise<PageBreaks | null> {
  const f = synctexFiles(docId);
  if (!f) return null;
  const st = lstatIn(f.dir, f.pdf);
  if (!st?.isFile()) return null;
  const key = `${f.dir}/${f.pdf}:${st.size}:${st.mtimeMs}`;
  const hit = pagesCache.get(docId);
  if (hit?.key === key) return hit.value;
  const gz = readFileIn(f.dir, f.pdf.replace(/\.pdf$/, '.synctex.gz'), 64 * 1024 * 1024);
  if (!gz) return null;
  let text: string;
  try { text = zlib.gunzipSync(gz, { maxOutputLength: 512 * 1024 * 1024 }).toString('utf8'); } catch { return null; }
  const tex = readTextIn(f.dir, f.main, 64 * 1024 * 1024) ?? '';
  const bodyLine = tex.split('\n').findIndex(l => /^[^%]*\\begin\{document\}/.test(l)) + 1;
  let words: ReturnType<typeof parsePdfWords> | null = null;
  try {
    const s = sandboxed('pdftotext', ['-bbox', f.pdf, '-'], { rw: [], ro: [f.dir], cwd: f.dir, env: {}, home: false });
    const out = await new Promise<string>((resolve, reject) => {
      execFile(s.cmd, s.args, { cwd: f.dir, env: s.env, timeout: 20000, maxBuffer: 256 * 1024 * 1024 }, (err, o) => (err ? reject(err) : resolve(String(o))));
    });
    words = parsePdfWords(out);
  } catch { /* no words: the pages begin where the lines say, without their first words */ }
  const value = pageBreaks(text, f.main, bodyLine, words, tex);
  pagesCache.delete(docId);
  pagesCache.set(docId, { key, value });
  while (pagesCache.size > 32) pagesCache.delete(pagesCache.keys().next().value!);
  return value;
}

/**
 * The check of a layout document's text boxes against its last build (core layout/check.ts): what
 * TeX wrote to `<job>.olx`, paired with the boxes of the document now — those unchanged since the build are `fresh`.
 */
export async function layoutCheckOf(docId: string): Promise<LayoutCheck> {
  const b = lastBuild(docId);
  if (!b?.tex_path) return { params: null, boxes: [] };
  const base = b.tex_path.replace(/\.tex$/, '');
  let olx: string, built: string;
  const dir = path.dirname(base), name = path.basename(base);
  const o = readTextIn(dir, name + '.olx', 16 * 1024 * 1024), src = readTextIn(dir, name + '.olsrc', 16 * 1024 * 1024);
  if (o === null || src === null) return { params: null, boxes: [] };
  olx = o; built = src;
  const open = manager.docs.get(docId);
  let live: string;
  try { const { project, relPath } = DocManager.parseId(docId); live = open ? await open.textAsync() : readTextFile(resolveProjectPath(project, relPath)); } catch { return { params: null, boxes: [] }; }
  return layoutCheck(olx, built, live);
}
