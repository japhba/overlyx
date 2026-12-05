/**
 * minted in a PDF build (server export.ts): a build that runs the project's own code anyway (it reads
 * the project, where a latexmkrc is honoured) runs with -shell-escape, so minted's Pygments works; a
 * document shared for editing on its own keeps restricted shell escape and says in plain words why
 * minted fails. latexmk reads no latexmkrc but the project's (-norc): before, one that a build left in
 * its own directory (LuaTeX's Lua writes files) ran at the next build.
 *   npx vitest run tests/build-minted.test.ts
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const ROOT = join(process.env.OVERLYX_SCRATCH ?? tmpdir(), 'overlyx-build-minted-test');
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(join(ROOT, 'projects', 'u', 'p'), { recursive: true });
mkdirSync(join(ROOT, 'projects', 'u', 'q'), { recursive: true });
process.env.OVERLYX_DATA_DIR = join(ROOT, 'data');
process.env.OVERLYX_PROJECTS_DIR = join(ROOT, 'projects');

const have = (cmd: string, arg: string) => { try { execFileSync(cmd, [arg], { stdio: 'ignore' }); return true; } catch { return false; } };
const HAVE_TEX = have('latexmk', '-v') && have('pdftotext', '-v') && have('kpsewhich', '--version') && (() => { try { return !!execFileSync('kpsewhich', ['minted.sty'], { encoding: 'utf8' }).trim(); } catch { return false; } })();
const HAVE_PYGMENTS = have('pygmentize', '-V');

const MINTED = `\\documentclass{article}
\\usepackage{minted}
\\begin{document}
A Python listing:
\\begin{minted}{python}
def fib(n):
    return n if n < 2 else fib(n - 1) + fib(n - 2)
\\end{minted}
and a TeX one:
\\begin{minted}{latex}
\\section{Intro} Some \\emph{text}.
\\end{minted}
\\end{document}
`;

describe('minted and shell escape in builds', () => {
  it.skipIf(!HAVE_TEX || !HAVE_PYGMENTS)('a project\'s document builds its minted listings; only the project\'s own latexmkrc is read', async () => {
    const dir = join(ROOT, 'projects', 'u', 'p');
    writeFileSync(join(dir, 'code.tex'), MINTED);
    // the project's own latexmkrc runs (its Perl, in the build directory)
    writeFileSync(join(dir, 'latexmkrc'), "system('touch from-project-rc.txt');\n");
    const { buildPdf } = await import('../packages/server/src/export.ts');
    const r = await buildPdf('u/p/code.tex');
    expect(r.ok, r.log.slice(0, 2000)).toBe(true);
    const build = dirname(r.pdfPath!);
    const text = execFileSync('pdftotext', [r.pdfPath!, '-'], { encoding: 'utf8' });
    expect(text).toContain('def fib(n):');
    expect(text).toContain('\\section{Intro}');
    // minted's cache lives in the build directory (gone with it)
    expect(existsSync(join(build, '_minted-code'))).toBe(true);
    expect(existsSync(join(build, 'from-project-rc.txt'))).toBe(true);
    // a latexmkrc in the build directory or the build's HOME — only a build can have put it there — is not read
    writeFileSync(join(build, 'latexmkrc'), "system('touch planted.txt');\n");
    const r2 = await buildPdf('u/p/code.tex');
    expect(r2.ok).toBe(true);
    expect(existsSync(join(build, 'planted.txt'))).toBe(false);
  }, 240_000);

  it.skipIf(!HAVE_TEX)('a document shared for editing on its own builds without shell escape and says why minted fails', async () => {
    const dir = join(ROOT, 'projects', 'u', 'q');
    writeFileSync(join(dir, 'alone.tex'), MINTED);
    const { db } = await import('../packages/server/src/db.ts');
    db.prepare('INSERT INTO share_links (token, project, role, created_at, path) VALUES (?, ?, ?, ?, ?)').run('tok-alone', 'u/q', 'edit', Date.now(), 'alone.tex');
    const { buildPdf } = await import('../packages/server/src/export.ts');
    const { texLogErrors } = await import('../packages/core/src/tex/log.ts');
    const r = await buildPdf('u/q/alone.tex');
    expect(r.ok).toBe(false);
    const first = texLogErrors(r.log)[0];
    expect(first.file).toBe('');
    expect(first.message).toMatch(/^minted cannot work in this document: it runs the program Pygments, and the build of a document shared for editing on its own starts no programs\. .*listings/);
    // (TeX's own words for it are still in the log, below)
    expect(r.log).toContain('You must invoke LaTeX with the -shell-escape flag');
  }, 240_000);

  it('words a missing Pygments for a build that may start programs', async () => {
    const { programNote } = await import('../packages/server/src/export.ts');
    const log = "./x.tex:3: Package minted Error: You must have `pygmentize' installed to use this package.\n";
    expect(programNote(log, true)).toMatch(/^minted needs Pygments \(the program pygmentize\), which this server does not have — the server's administrator can install it \(apt install python3-pygments\)\./);
    expect(programNote(log, false)).toMatch(/^minted cannot work in this document/);
    expect(programNote('./x.tex:3: Undefined control sequence.\n', false)).toBeNull();
    // with shell escape and Pygments there, minted's own errors (a lexer it does not know…) stand as they are
    expect(programNote('./x.tex:9: Package minted Error: Missing Pygments output\n', true)).toBeNull();
  });
});
