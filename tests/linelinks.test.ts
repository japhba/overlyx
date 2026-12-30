/** Links to a line of a document, as agents print them (packages/vscode/src/shared/lineLinks.ts). */
import { describe, it, expect } from 'vitest';
import { lineInBody, lineLinksIn } from '../packages/vscode/src/shared/lineLinks.ts';

describe('line links', () => {
  it('finds the forms agents print', () => {
    const t = 'See paper/main.tex:42, (notes.md:7-9), `/a/b.tex:3:14` and x.tex#L10-L12; not main.tex nor a.py:3';
    expect(lineLinksIn(t).map(l => [t.slice(l.start, l.start + l.length), l.path, l.line, l.endLine])).toEqual([
      ['paper/main.tex:42', 'paper/main.tex', 42, undefined], ['notes.md:7-9', 'notes.md', 7, 9],
      ['/a/b.tex:3:14', '/a/b.tex', 3, undefined], ['x.tex#L10-L12', 'x.tex', 10, 12],
    ]);
  });
  it('leaves the preamble to the text editor', () => {
    const t = '\\documentclass{article}\n% \\begin{document}\n\\begin{document}\nHello\n\\end{document}\n';
    expect([1, 2, 3, 4].map(l => lineInBody(t, l, true))).toEqual([false, false, true, true]);
    expect(lineInBody('\\section{A chapter}\n', 1, true)).toBe(true);
    expect(lineInBody('# Notes\n', 1, false)).toBe(true);
  });
});
