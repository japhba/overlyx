/**
 * The files of a project as the file system has them: paths inside a project, what kind a file is,
 * which .tex file is a document's master. No database here — the document workers (docpool.ts) use
 * it as well as the main thread; projects.ts re-exports all of it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { hasSettingsLine, isProjectKey, GROUP_MANIFEST, parseDocGroup, type DocGroup } from '@overlyx/core';
import { isMarkdownPath } from '@overlyx/core/md/index.ts';
import { config } from './config.ts';

/** `doc`: a .tex document (has \\begin{document}, is \\input by one, or was written by OverLyX — a fragment with its settings line); `tex`: other LaTeX sources (preamble, macros, .sty); `dir`: a directory (so empty folders show in the explorer) */
export interface ProjectFile {
  path: string; name: string; size: number; mtime: number; kind: 'doc' | 'lyx' | 'bib' | 'image' | 'tex' | 'pdf' | 'board' | 'html' | 'dir' | 'other';
  /** an HTML file: the kind of deliverable it is (its `<meta name="overlyx">`; none: a plain web page) */
  deliverable?: 'deck' | 'poster' | 'page';
  /** a document that is an HTML article (core html/article.ts): kind 'doc', opened in the document editor */
  format?: 'article';
  /** a directory that is a document group (its GROUP_MANIFEST, core/docgroup.ts): its documents in order */
  group?: DocGroup;
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.svg', '.pdf', '.eps', '.ps', '.tif', '.tiff', '.webp', '.bmp']);

export function fileKind(name: string): ProjectFile['kind'] {
  const ext = path.extname(name).toLowerCase();
  if (ext === '.lyx') return 'lyx';
  if (ext === '.bib') return 'bib';
  if (ext === '.tex' || ext === '.sty' || ext === '.cls') return 'tex';
  if (ext === '.pdf') return 'pdf';
  if (ext === '.board') return 'board';
  // an HTML deliverable (a deck, a poster, a web page: deliverables.ts) opens in the deliverable editor
  if (ext === '.html' || ext === '.htm') return 'html';
  // markdown files open in the document editor
  if (isMarkdownPath(name)) return 'doc';
  if (IMAGE_EXT.has(ext)) return 'image';
  return 'other';
}

/** What a .tex file contains, cached by mtime + size. */
const texInfoCache = new Map<string, { key: string; hasDocument: boolean; authored: boolean; includes: string[] }>();
/** `authored`: OverLyX wrote the file (it carries a settings line) — a fragment edited on its own is a document, not a preamble. */
export function texInfo(abs: string, st: fs.Stats): { hasDocument: boolean; authored: boolean; includes: string[] } {
  const key = `${st.mtimeMs}:${st.size}`;
  const hit = texInfoCache.get(abs);
  if (hit && hit.key === key) return hit;
  let hasDocument = false;
  let authored = false;
  const includes: string[] = [];
  if (st.size < 16 * 1024 * 1024) {
    let text = '';
    try { text = fs.readFileSync(abs, 'utf8'); } catch { /* ignore */ }
    authored = hasSettingsLine(text);
    // comments do not count (a note may quote \begin{document})
    const code = text.split('\n').map(l => { let out = ''; for (let i = 0; i < l.length; i++) { const c = l[i]; if (c === '\\') { out += c + (l[i + 1] ?? ''); i++; continue; } if (c === '%') break; out += c; } return out; }).join('\n');
    const begin = code.indexOf('\\begin{document}');
    hasDocument = begin >= 0;
    // files \input from the body are documents too (child documents); preamble inputs are not
    const body = hasDocument ? code.slice(begin) : code;
    for (const m of body.matchAll(/\\(?:input|include)\s*\{([^}]+)\}/g)) includes.push(m[1].trim());
  }
  if (texInfoCache.size > 2000) texInfoCache.clear();
  const info = { key, hasDocument, authored, includes };
  texInfoCache.set(abs, info);
  return info;
}

/** What an HTML file is (its meta tag, read from its head), cached by mtime + size. */
const htmlKindCache = new Map<string, { key: string; kind: ProjectFile['deliverable'] | 'article' }>();
export function htmlKind(abs: string, st: fs.Stats): ProjectFile['deliverable'] | 'article' {
  const key = `${st.mtimeMs}:${st.size}`;
  const hit = htmlKindCache.get(abs);
  if (hit && hit.key === key) return hit.kind;
  let kind: ProjectFile['deliverable'] | 'article';
  try {
    const fd = fs.openSync(abs, 'r');
    // (a blank deck begins with its font's licence, a 24 KB comment: its meta tag is past the first 16 KB — it was listed as a web page)
    const buf = Buffer.alloc(Math.min(st.size, 65536));
    fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const m = /<meta\b[^>]*\bname\s*=\s*["']?overlyx["']?[^>]*>/i.exec(buf.toString('utf8'));
    const c = m && /\bcontent\s*=\s*["']?\s*([a-z]+)/i.exec(m[0])?.[1]?.toLowerCase();
    kind = c === 'deck' || c === 'slides' ? 'deck' : c === 'poster' ? 'poster' : c === 'page' || c === 'webpage' ? 'page' : c === 'article' ? 'article' : undefined;
  } catch { kind = undefined; }
  if (htmlKindCache.size > 2000) htmlKindCache.clear();
  htmlKindCache.set(abs, { key, kind });
  return kind;
}

/** Is the project file at `abs` an HTML article (a document, not a deliverable)? */
export function isArticleFile(abs: string): boolean {
  if (!/\.html?$/i.test(abs)) return false;
  try { const st = fs.statSync(abs); return st.isFile() && htmlKind(abs, st) === 'article'; } catch { return false; }
}

export function collect(root: string, dir: string, out: ProjectFile[], depth: number): ProjectFile[] {
  if (depth > 6) return out;
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules' || e.name.endsWith('.overlyx-tmp')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      try {
        const d: ProjectFile = { path: path.relative(root, full), name: e.name, size: 0, mtime: fs.statSync(full).mtimeMs, kind: 'dir' };
        const manifest = path.join(full, GROUP_MANIFEST);
        if (fs.existsSync(manifest)) { const g = parseDocGroup(fs.readFileSync(manifest, 'utf8')); if (g) d.group = g; }
        out.push(d);
      } catch { /* ignore */ }
      collect(root, full, out, depth + 1);
      continue;
    }
    // (gone since the directory was read, or a link to nothing: not listed — it must not fail the whole list)
    let st: fs.Stats;
    try { st = fs.statSync(full); } catch { continue; }
    const kind = fileKind(e.name);
    const f: ProjectFile = { path: path.relative(root, full), name: e.name, size: st.size, mtime: st.mtimeMs, kind };
    if (kind === 'html') {
      const d = htmlKind(full, st);
      // an article is a document (the document editor), a deck / poster / page a deliverable (the canvas)
      if (d === 'article') { f.kind = 'doc'; f.format = 'article'; } else if (d) f.deliverable = d;
    }
    out.push(f);
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Whether a project is end-to-end encrypted (e2e/store.ts sets it on the main thread; the document
 * workers never get such a project's documents). Its files are ciphertext under `.e2e/`, which
 * nothing but e2e/store.ts reads or writes.
 */
let encrypted: (project: string) => boolean = () => false;
export function setEncryptedCheck(fn: (project: string) => boolean): void { encrypted = fn; }

/** Resolve a path inside a project, refusing to escape the project directory (and any file of an end-to-end encrypted project). */
export function resolveProjectPath(project: string, rel: string): string {
  if (!isProjectKey(project)) throw new Error('bad project name');
  const root = path.join(config.projectsDir, project);
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('path escapes project');
  if (abs !== root && encrypted(project)) throw Object.assign(new Error('This project is end-to-end encrypted: the server cannot open its files'), { status: 403, code: 'e2e' });
  if (!staysInside(root, abs)) throw new Error('path escapes project');
  return abs;
}

/**
 * Whether what exists of `abs` really lies inside `root` once symlinks are resolved — a link in a
 * project (nothing of OverLyX makes one; git checks them out as plain files) must not take a read or
 * a write out of it. A dangling link on the way counts as outside: writing through it would create its target.
 */
export function staysInside(root: string, abs: string): boolean {
  let realRoot: string;
  try { realRoot = fs.realpathSync.native(root); } catch { return true; }   // a project being created
  for (let p = abs; ; p = path.dirname(p)) {
    let real: string | null = null;
    try { real = fs.realpathSync.native(p); }
    catch {
      try { if (fs.lstatSync(p).isSymbolicLink()) return false; } catch { /* missing: look at its directory */ }
    }
    if (real !== null) return real === realRoot || real.startsWith(realRoot + path.sep);
    if (p === root || p === path.dirname(p)) return true;
  }
}

export function projectDir(project: string): string {
  return resolveProjectPath(project, '.');
}

/** what a file is written to before it is renamed into place (left out of file lists, git, the sync) */
const TMP_SUFFIX = '.overlyx-tmp';

/** LyX backup / temp files that should never be treated as documents. */
export function isBackupFile(name: string): boolean {
  return name.endsWith('~') || name.startsWith('#') || name.endsWith('.emergency') || name.endsWith(TMP_SUFFIX);
}

/**
 * Write `file` atomically: to `<file>.overlyx-tmp`, then renamed over it, so a reader sees the old
 * content or the new, never half of it. A write that fails (a full disk) removes its temporary copy
 * and throws. `fsync`: on disk before the rename (a document's text); `mode`: of a new file.
 */
export function writeFileAtomic(file: string, data: string | Uint8Array, opts: { fsync?: boolean; mode?: number } = {}): void {
  const tmp = file + TMP_SUFFIX;
  try {
    const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    const fd = fs.openSync(tmp, 'w', opts.mode);
    try {
      for (let at = 0; at < bytes.length;) at += fs.writeSync(fd, bytes, at, bytes.length - at);
      if (opts.fsync) fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* the write's error is the one that matters */ }
    throw e;
  }
}

/**
 * Find the master document of a child: the project's .tex documents whose body \\inputs /
 * \\includes it (directly or through another child). Returns a project-relative path or null.
 */
export function findMaster(project: string, relPath: string): string | null {
  const root = projectDir(project);
  const files = collect(root, root, [], 0).filter(f => f.kind === 'tex' && f.name.endsWith('.tex') && !isBackupFile(f.name) && f.path !== relPath);
  const withDoc: string[] = [];
  const parents = new Map<string, string[]>();   // child → files including it
  for (const f of files) {
    let st: fs.Stats;
    try { st = fs.statSync(path.join(root, f.path)); } catch { continue; }
    const info = texInfo(path.join(root, f.path), st);
    if (info.hasDocument) withDoc.push(f.path);
    for (const inc of info.includes) {
      const target = path.normalize(path.join(path.dirname(f.path), inc.endsWith('.tex') ? inc : inc + '.tex'));
      const list = parents.get(target) ?? [];
      list.push(f.path);
      parents.set(target, list);
    }
  }
  // walk up from the child to a file with \\begin{document}
  const seen = new Set<string>();
  const candidates: string[] = [];
  const up = (rel: string, depth: number) => {
    if (depth > 6 || seen.has(rel)) return;
    seen.add(rel);
    for (const p of parents.get(rel) ?? []) { if (withDoc.includes(p)) candidates.push(p); else up(p, depth + 1); }
  };
  up(relPath, 0);
  if (!candidates.length) return null;
  candidates.sort((a, b) => Number(!/(^|\/)main\.tex$/.test(a)) - Number(!/(^|\/)main\.tex$/.test(b)) || a.length - b.length || a.localeCompare(b));
  return candidates[0];
}
