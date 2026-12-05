/**
 * SyncTeX across the files of a build: a chapter \input by its master. Inverse search answered the
 * chapter's line as `appendix.tex` (the directory stripped) and the editor looked for it in the
 * master's text; a chapter's own build row named the master's .tex as its LaTeX, so its tab mapped
 * its lines onto the master's and forward search from it asked about the master's file.
 *   npx vitest run tests/synctex-children.test.ts
 */
import { describe, it, expect, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const ROOT = vi.hoisted(() => {
  const { join } = require('node:path') as typeof import('node:path');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const root = join(process.env.OVERLYX_SCRATCH ?? tmpdir(), 'overlyx-synctex-children-test');
  process.env.OVERLYX_DATA_DIR = join(root, 'data');
  process.env.OVERLYX_PROJECTS_DIR = join(root, 'projects');
  return root;
});
rmSync(ROOT, { recursive: true, force: true });
const DIR = join(ROOT, 'projects', 'u', 'p');
mkdirSync(join(DIR, 'sections'), { recursive: true });
void tmpdir;

const HAVE = (() => { try { execFileSync('latexmk', ['-v'], { stdio: 'ignore' }); execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); execFileSync('synctex', ['help'], { stdio: 'ignore' }); return true; } catch { return false; } })();

/** a word's middle on its page (pt from the page's top-left) */
function wordAt(pdf: string, word: string): { page: number; x: number; y: number } {
  const out = execFileSync('pdftotext', ['-bbox', pdf, '-'], { encoding: 'utf8' });
  let page = 0;
  for (const l of out.split('\n')) {
    if (l.includes('<page ')) page++;
    const m = /xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)</.exec(l);
    if (m && m[5] === word) return { page, x: (+m[1] + +m[3]) / 2, y: (+m[2] + +m[4]) / 2 };
  }
  throw new Error('no word ' + word);
}

describe('SyncTeX in a document with chapters', () => {
  it.skipIf(!HAVE)('names the chapter for a place in it, and a chapter built through its master maps its own lines', async () => {
    writeFileSync(join(DIR, 'main.tex'), '\\documentclass{article}\n\\begin{document}\nThe master paragraph says masterword here.\n\n\\input{sections/appendix}\n\\end{document}\n');
    writeFileSync(join(DIR, 'sections', 'appendix.tex'), '\\section{Proofs}\n\nThe first chapter line.\n\nThe chapter paragraph says chapterword here.\n');
    const { buildPdf, synctexEdit, synctexView, lastBuild } = await import('../packages/server/src/export.ts');
    const r = await buildPdf('u/p/main.tex');
    expect(r.pdfPath).toBeTruthy();
    const inChapter = wordAt(r.pdfPath!, 'chapterword'), inMaster = wordAt(r.pdfPath!, 'masterword');

    // from the master's tab: the chapter's place is the chapter's line, with the document it is
    expect(await synctexEdit('u/p/main.tex', inChapter.page, inChapter.x, inChapter.y)).toMatchObject({ file: 'sections/appendix.tex', doc: 'u/p/sections/appendix.tex', line: 5, word: 'chapterword', context: 'paragraph says chapterword here' });
    expect(await synctexEdit('u/p/main.tex', inMaster.page, inMaster.x, inMaster.y)).toMatchObject({ file: 'main.tex', doc: 'u/p/main.tex', line: 3 });

    // the chapter's own tab: the master's build is its PDF too, with its own copy as its LaTeX
    expect(lastBuild('u/p/sections/appendix.tex')?.pdf_path).toBe(r.pdfPath);
    expect(lastBuild('u/p/sections/appendix.tex')?.tex_path?.endsWith(join('sections', 'appendix.tex'))).toBe(true);
    // and so is its own build (through the master)
    await buildPdf('u/p/sections/appendix.tex');
    expect(lastBuild('u/p/sections/appendix.tex')?.tex_path?.endsWith(join('sections', 'appendix.tex'))).toBe(true);
    expect(lastBuild('u/p/main.tex')?.tex_path?.endsWith('main.tex')).toBe(true);
    // forward search from the chapter's line 5 lands on the chapter's paragraph, not on the master's line 5
    const boxes = await synctexView('u/p/sections/appendix.tex', 5);
    expect(boxes.length).toBeGreaterThan(0);
    expect(Math.abs(boxes[0].v - inChapter.y)).toBeLessThan(12);
    // inverse search in the chapter's tab: the master's place names the master
    expect(await synctexEdit('u/p/sections/appendix.tex', inMaster.page, inMaster.x, inMaster.y)).toMatchObject({ doc: 'u/p/main.tex', line: 3 });
    expect(await synctexEdit('u/p/sections/appendix.tex', inChapter.page, inChapter.x, inChapter.y)).toMatchObject({ doc: 'u/p/sections/appendix.tex', line: 5 });
  }, 180_000);
});
