/** A build log's errors (packages/core/src/tex/log.ts): file, line, message and where on the line — each once. */
import { describe, it, expect } from 'vitest';
import { texLogErrors, texLogUndefined, runawayLine } from '../packages/core/src/tex/log.ts';

const LOG = `./broken.tex:6: Undefined control sequence.
l.6 ...a command nobody defined: \\undefinedthing
                                                   here.

./broken.tex:8: Missing $ inserted.
<inserted text> 
                $
l.8 ...h math gone wrong: $x^2 + \\frac{1}{2$
                                            and more.

---- latexmk output ----
./broken.tex:6: Undefined control sequence.
l.6 ...a command nobody defined: \\undefinedthing
! Emergency stop.
`;

describe('texLogErrors', () => {
  it('reads file, line, message and the context, once each', () => {
    expect(texLogErrors(LOG)).toEqual([
      { file: './broken.tex', line: 6, message: 'Undefined control sequence.', at: '...a command nobody defined: \\undefinedthing' },
      { file: './broken.tex', line: 8, message: 'Missing $ inserted.', at: '...h math gone wrong: $x^2 + \\frac{1}{2$' },
      { file: '', line: 0, message: 'Emergency stop.', at: '' },
    ]);
  });
  it('stops at max', () => {
    expect(texLogErrors(LOG, 1)).toHaveLength(1);
  });
});

describe('texLogUndefined', () => {
  it('names the references and citations a build left undefined, each once', () => {
    const log = "LaTeX Warning: Reference `sec:nowhere' on page 1 undefined on input line 4.\n\nLaTeX Warning: Citation `nokey' on page 1 undefined on input line 4.\n"
      + "Package natbib Warning: Citation `smith20' on page 3 undefined on input line 40.\n"
      + "LaTeX Warning: Reference `sec:nowhere' on page 2 undefined on input line 9.\n"
      + "LaTeX Warning: There were undefined references.\n";
    expect(texLogUndefined(log)).toEqual({ refs: ['sec:nowhere'], cites: ['nokey', 'smith20'] });
    expect(texLogUndefined('LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.')).toEqual({ refs: [], cites: [] });
  });
  it("reads a build's last pass only, not latexmk's transcript of the first (before bibtex resolved them)", () => {
    const build = "(no LaTeX errors in the log)\n\n---- latexmk output ----\nPackage natbib Warning: Citation `peng2025s' on page 2 undefined on input line 94.\nLatexmk: applying rule 'bibtex main'...\n";
    expect(texLogUndefined(build)).toEqual({ refs: [], cites: [] });
    expect(texLogUndefined("LaTeX Warning: Reference `sec:x' on page 1 undefined on input line 4.\n\n---- latexmk output ----\n")).toEqual({ refs: ['sec:x'], cites: [] });
  });
});

describe('a runaway argument (a missing })', () => {
  const log = "))\nRunaway argument?\n{bold text that never closes. \\par A third paragraph after it. \\end {\\ETC.\n! File ended while scanning use of \\textbf .\n<inserted text> \n                \\par \n<*> brace.tex\n\n! Emergency stop.\n";
  it('keeps how the argument began with the error TeX could not place', () => {
    expect(texLogErrors(log)).toEqual([
      { file: '', line: 0, message: 'File ended while scanning use of \\textbf .', at: '', runaway: '{bold text that never closes. \\par A third paragraph after it. \\end {' },
      { file: '', line: 0, message: 'Emergency stop.', at: '' },
    ]);
  });
  it('finds where it begins in the LaTeX as built', () => {
    const tex = "\\documentclass{article}\n\\begin{document}\nA first paragraph.\n\nA second paragraph with \\textbf{bold text that\n never closes.\n\nA third paragraph after it.\n\\end{document}\n";
    expect(runawayLine(tex, '{bold text that never closes. \\par A third paragraph after it. \\end {')).toBe(4);
    expect(runawayLine(tex, '{nothing like it}')).toBe(-1);
  });
});
