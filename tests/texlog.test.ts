/** A build log's errors (packages/core/src/tex/log.ts): file, line, message and where on the line — each once. */
import { describe, it, expect } from 'vitest';
import { texLogErrors } from '../packages/core/src/tex/log.ts';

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
