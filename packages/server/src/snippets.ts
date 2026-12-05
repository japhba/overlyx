/**
 * Raw LaTeX objects of layout documents (TikZ, pgfplots, anything the editor cannot draw itself)
 * are shown as their typeset image: the snippet is compiled with the document's own preamble on a
 * page of the object's size, in the build sandbox, and converted to SVG. Results are cached by
 * content (data/cache/snippets/<sha1>.svg), so an unchanged object never compiles twice, and at
 * most two snippets compile at a time.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.ts';
import { manager } from './docs.ts';
import { projectDir } from './projects.ts';
import { run, texInputs, linkDocumentAssets, magicEngine, rewriteParentPaths, buildRoot, BUILD_CGROUP } from './export.ts';
import { isRegularFileAt, readFileAt } from './confined.ts';
import { texCacheFor } from './texcache.ts';
import type { Paragraph } from '@overlyx/core';

const SNIPPETS = path.join(config.dataDir, 'cache', 'snippets');
const inflight = new Map<string, Promise<string>>();
let running = 0;
const queue: (() => void)[] = [];
const acquire = () => new Promise<void>(r => { if (running < 2) { running++; r(); } else queue.push(() => { running++; r(); }); });
const release = () => { running--; queue.shift()?.(); };

export function snippetFile(key: string): string | null {
  if (!/^[0-9a-f]{40}$/.test(key)) return null;
  const f = path.join(SNIPPETS, key + '.svg');
  return fs.existsSync(f) ? f : null;
}

/** A snippet that is not the requester's to typeset (SnippetRefused.message says why). */
export class SnippetRefused extends Error {}

/** The LaTeX of the raw objects a document holds (OLRaw, also inside groups) — as the editor sends it. */
export function rawObjectsOf(body: Paragraph[], out = new Set<string>()): Set<string> {
  for (const p of body) {
    for (const it of p.items) {
      if (it.kind !== 'inset') continue;
      const ins = it.inset;
      if (ins.type === 'Leaf' && ins.name === 'OLRaw') {
        const line = ins.params.find(l => l.startsWith('latex '));
        try { out.add(JSON.parse(line ? line.slice(6) : '""')); } catch { /* damaged: none */ }
      } else if (ins.type === 'Text') rawObjectsOf(ins.paragraphs, out);
    }
  }
  return out;
}

/**
 * The SVG of a snippet (its cache key), compiling it when it is not cached yet. `ownOnly`: for
 * someone who may not edit the document — one of the document's own raw objects only, so that they
 * typeset nothing a build of the document would not (a snippet runs in the project's build sandbox,
 * with its HOME, and a folder shared for viewing is not confined to itself).
 */
export async function snippetSvg(docId: string, latex: string, wmm: number, hmm: number, opts: { ownOnly?: boolean } = {}): Promise<string> {
  const doc = await manager.open(docId);
  if (opts.ownOnly && !rawObjectsOf(doc.toLyxDocument().body).has(latex)) throw new SnippetRefused('Only the document\'s own LaTeX objects are typeset for someone who can view it');
  const text = await doc.textAsync();
  const at = text.indexOf('\\begin{document}');
  if (at < 0) throw new Error('not a document');
  const w = Math.max(1, Math.min(2000, wmm)).toFixed(2), h = Math.max(1, Math.min(2000, hmm)).toFixed(2);
  const src = text.slice(0, at) + `\\geometry{paperwidth=${w}mm,paperheight=${h}mm}\n\\begin{document}\n\\begin{frame}[plain]\n\\begin{olraw}{x=0mm,y=0mm,w=${w}mm,h=${h}mm}\n${latex}\n\\end{olraw}\n\\end{frame}\n\\end{document}\n`;
  // (what the document's builds may read: the project, or the folder shared on its own that holds it — part of the key, as it decides the result)
  const where = buildRoot(doc.project, doc.relPath);
  const key = crypto.createHash('sha1').update(src).update(where.root === projectDir(doc.project) ? '' : '\0' + where.root).digest('hex');
  if (snippetFile(key)) return key;
  let p = inflight.get(key);
  if (!p) {
    p = compile(path.dirname(doc.absPath), where, src, key).finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

async function compile(docDir: string, { root, home }: { root: string; home: string }, src: string, key: string): Promise<string> {
  await acquire();
  // its own directory, not inside the document's build directory (a build of the document could change it meanwhile)
  const dir = path.join(config.dataDir, 'cache', 'snippet-build', key);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(SNIPPETS, { recursive: true });
    linkDocumentAssets(docDir, dir, root);
    fs.writeFileSync(path.join(dir, 'snippet.tex'), rewriteParentPaths(src, docDir, root), 'utf8');
    const engine = magicEngine(src) ?? (/\\usepackage(\[[^\]]*\])?\{fontspec\}/.test(src) ? '-pdfxe' : '-pdf');
    const cache = texCacheFor(home, engine === '-pdflua');
    const r = await run('latexmk', ['-norc', engine, '-pvc-', '-interaction=nonstopmode', '-halt-on-error', 'snippet.tex'], {
      cwd: dir, env: { ...texInputs(docDir, dir, root), ...cache.env }, timeoutMs: 60000, nice: true,
      sandbox: { rw: [dir], ro: [root, ...cache.ro], home, cgroup: BUILD_CGROUP },
    }).done;
    if (!isRegularFileAt(path.join(dir, 'snippet.pdf'))) throw new Error('the snippet did not compile' + (r.out.match(/^!.*$/m)?.[0] ? ': ' + r.out.match(/^!.*$/m)![0] : ''));
    // the conversion runs in the sandbox too: the directory holds what the project's code left there
    const c = await run('pdftocairo', ['-svg', '-f', '1', '-l', '1', 'snippet.pdf', 'snippet.svg'], { cwd: dir, timeoutMs: 30000, sandbox: { rw: [dir], home: false } }).done;
    const svg = c.code === 0 ? readFileAt(path.join(dir, 'snippet.svg'), 32 * 1024 * 1024) : null;
    if (!svg) throw new Error('could not convert the snippet');
    fs.writeFileSync(path.join(SNIPPETS, key + '.svg'), svg);
    return key;
  } finally {
    release();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
