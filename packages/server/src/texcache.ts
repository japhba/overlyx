/**
 * LuaTeX's font caches, made once for every build. A LuaLaTeX build (and every Markdown PDF) needs
 * luaotfload's names database — all of the system's and TeX Live's fonts, 20–45 s to make — and a
 * cache of each face it uses; each project's builds have a HOME of their own (sandbox.ts), so every
 * project's first such PDF made them all again. Now the server makes them itself, in the background,
 * into a template `<data>/texcache/<key>`: from its own documents (no project's file), in the build
 * sandbox and cgroup, one LuaLaTeX run per step (a house font face per run: Anodyne's take ~0.8 GB each).
 * The key changes with luaotfload (TeX Live) and the house fonts' files; a missing or old template
 * just means the old behaviour.
 *
 * Builds read it, never write it: bound read-only and named in TEXMFCACHE after the system's cache and
 * the project's HOME. luaotfload writes into the first writable entry (the HOME) and reads font caches
 * from all of them in that order — a cache is valid by its font file's size and time, so a stale one in
 * the HOME is made again there; its names database it reads from the writable entry only, so a HOME
 * without one gets the template's copied in (~430 KB). A cache is Lua bytecode that every reader runs:
 * nothing a project's build wrote reaches another project's build — the template is written only here.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { config } from './config.ts';
import { writeFileIn, readFileIn, lstatIn } from './confined.ts';
import { houseFontFiles, houseFaceDoc, copyFontFile, type CacheDir } from './googlefonts.ts';
import type { run as runFn } from './export.ts';

/** what the warm-up makes — raise it when the documents below change, so that templates are made again */
const WARMUP_VERSION = 1;
const ROOT = () => path.join(config.dataDir, 'texcache');
const NAMES = ['luaotfload-names.luc.gz', 'luaotfload-names.lua.gz'];
const CACHE = path.join('luatex-cache', 'generic');

interface TexSetup {
  /** TEXMFSYSVAR (the system's cache: read-only in the sandbox, read first) */ sysvar: string;
  /** TEXMFVAR below a HOME (`.texlive2023/texmf-var`), or null when it is not below HOME */ varRel: string | null;
  key: string;
}
let setup: TexSetup | null | undefined;

/** TeX's set-up and the template's key (asked once; null without kpsewhich) */
function texSetup(): TexSetup | null {
  if (setup !== undefined) return setup;
  setup = null;
  const HOME = '/ol-home-placeholder';
  const r = spawnSync('kpsewhich', ['-expand-var=$TEXMFSYSVAR\t$TEXMFVAR', 'luaotfload-main.lua'], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME }, encoding: 'utf8', timeout: 10000 });
  const [vars, main] = (r.stdout ?? '').split('\n').map(s => s.trim());
  const [sysvar, texmfvar] = (vars ?? '').split('\t');
  if (r.status !== 0 || !sysvar || !texmfvar || !main) return setup;
  const parts: unknown[] = [WARMUP_VERSION, sysvar, texmfvar];
  for (const f of [main, ...houseFontFiles().map(h => h.file)]) { try { const st = fs.statSync(f); parts.push(f, st.size, Math.floor(st.mtimeMs / 1000)); } catch { parts.push(f, null); } }
  setup = {
    sysvar,
    varRel: texmfvar.startsWith(HOME + '/') ? texmfvar.slice(HOME.length + 1) : null,
    key: crypto.createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, 16),
  };
  return setup;
}

/** the finished template for this TeX and these fonts, or null */
export function texCacheTemplate(): string | null {
  const s = texSetup();
  if (!s) return null;
  const t = path.join(ROOT(), s.key);
  return fs.existsSync(path.join(t, CACHE, 'names', NAMES[0])) ? t : null;
}

const FONTS = path.join(CACHE, 'fonts', 'otl');

/**
 * What a build with this HOME adds to its sandbox for TeX's caches: TEXMFCACHE with the template, the
 * template read-only, and the font cache directories in the order luaotfload reads them (for
 * houseFontWarmups). `lua`: the build runs LuaTeX — a HOME without a names database gets the template's.
 */
export function texCacheFor(home: string, lua: boolean): { env: Record<string, string>; ro: string[]; fontDirs: CacheDir[] } {
  const s = texSetup();
  const t = texCacheTemplate();
  const fontDirs: CacheDir[] = [{ root: s?.sysvar ?? '/var/lib/texmf', rel: FONTS }];
  if (s?.varRel) fontDirs.push({ root: home, rel: path.join(s.varRel, FONTS) });
  if (!s || !t) return { env: {}, ro: [], fontDirs };
  fontDirs.push({ root: t, rel: FONTS });
  if (lua && s.varRel) {
    const names = path.join(s.varRel, CACHE, 'names');
    if (!NAMES.some(n => lstatIn(home, path.join(names, n))?.isFile())) {
      try {
        for (const n of NAMES) { const data = readFileIn(t, path.join(CACHE, 'names', n)); if (data) writeFileIn(home, path.join(names, n), data); }
      } catch (e) { console.warn(`[texcache] could not give a build its names database: ${(e as Error).message}`); }
    }
  }
  // the template after the HOME: luaotfload writes into the first writable entry, and an entry it cannot
  // find it would try to make (the template is there: it is bound)
  return { env: { TEXMFCACHE: `$TEXMFSYSVAR:$TEXMFVAR:${t}` }, ro: [t], fontDirs };
}

/** Remove what is in `<data>/texcache` but this TeX's template (at start, before any build runs). */
export function pruneTexCache(): void {
  const s = texSetup();
  let entries: string[] = [];
  try { entries = fs.readdirSync(ROOT()); } catch { return; }
  for (const e of entries) if (e !== s?.key) fs.rmSync(path.join(ROOT(), e), { recursive: true, force: true });
}

let warming: Promise<void> | null = null;

/**
 * Make this TeX's template if there is none: in the background, each step when no build runs or waits
 * (`idle`), never two at once. Steps: a document of Latin Modern in all its styles and the sizes LaTeX
 * uses, with unicode-math (this makes the names database too); then each house font face on its own.
 */
export function warmTexCache(deps: { run: typeof runFn; idle: () => Promise<void>; cgroup: { memoryMB: number; tasks: number } }): Promise<void> {
  warming ??= (async () => {
    const s = texSetup();
    if (!s || texCacheTemplate()) return;
    const t0 = Date.now();
    const tmp = path.join(ROOT(), `.${s.key}.${process.pid}`), work = path.join(ROOT(), `.work.${process.pid}`);
    try {
      fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(work, { recursive: true, force: true });
      fs.mkdirSync(tmp, { recursive: true }); fs.mkdirSync(work, { recursive: true });
      const steps: { name: string; doc: string }[] = [{ name: 'Latin Modern', doc: LATIN_MODERN }];
      for (const { slug, file } of houseFontFiles()) {
        // (copied as the builds copy it, with its time: a cache is valid for a file of the same size and time)
        copyFontFile(file, path.join(work, 'ol-fonts', slug, path.basename(file)));
        steps.push({ name: path.basename(file), doc: houseFaceDoc(slug, path.basename(file)) });
      }
      for (const step of steps) {
        await deps.idle();
        fs.writeFileSync(path.join(work, 'ol-warm.tex'), step.doc);
        const r = await deps.run('lualatex', ['-interaction=nonstopmode', 'ol-warm.tex'], {
          cwd: work, timeoutMs: 300000, nice: true,
          env: { TEXMFCACHE: `$TEXMFSYSVAR:${tmp}`, TEXINPUTS: `${work}:`, openin_any: 'p', openout_any: 'p' },
          sandbox: { rw: [work, tmp], home: false, cgroup: deps.cgroup },
        }).done;
        if (r.code !== 0) throw new Error(`${step.name}: lualatex ended with ${r.code}: ${r.out.split('\n').filter(l => l.startsWith('!')).slice(0, 2).join(' ') || r.out.slice(-300)}`);
      }
      if (!fs.existsSync(path.join(tmp, CACHE, 'names', NAMES[0]))) throw new Error('no names database was made');
      fs.renameSync(tmp, path.join(ROOT(), s.key));
      console.log(`[texcache] LuaTeX's font caches for new projects are ready (${steps.length} runs, ${Math.round((Date.now() - t0) / 1000)} s)`);
    } catch (e) {
      console.warn(`[texcache] the font caches for new projects could not be made — their first LuaLaTeX build makes its own: ${(e as Error).message}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(work, { recursive: true, force: true });
    }
  })();
  return warming;
}

/** Latin Modern as documents meet it: every style, the optical sizes of LaTeX's sizes (5–17 pt), maths by unicode-math */
const LATIN_MODERN = String.raw`\documentclass{article}
\usepackage{fontspec}
\usepackage{unicode-math}
\begin{document}
\section{Section}\subsection{Subsection}
Text \textit{italic} \textbf{bold \textit{bold italic}} \textsl{slanted} \textsc{Small Caps}
\texttt{mono \textbf{bold} \textit{italic}} \textsf{sans \textbf{bold} \textit{oblique}}
$x_1^{2^a} + \sum_{i=1}^n \int f\,\mathrm{d}y$\footnote{A footnote.}
{\tiny a}{\scriptsize a}{\footnotesize a}{\small a}{\large a}{\Large a}{\LARGE a}{\huge a}{\Huge a}
\end{document}
`;
