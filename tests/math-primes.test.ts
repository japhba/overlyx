/** Primes beside subscripts: x'_i and x_i' are both x^{\prime}_{i} to TeX, the prime above the subscript. */
import { describe, it, expect } from 'vitest';
import { parseFormula, cellToTex, type TexContext } from '../packages/core/src/math';
import { toMathml } from './mathjax';

const tex = (src: string, macros = {}) => {
  const hull = parseFormula(`$${src}$`, macros);
  const ctx: TexContext = { macros, cells: [], atoms: true };
  return { out: cellToTex(hull.rows[0].cells[0], ctx, hull, 0), ctx };
};

describe('primes', () => {
  it('stack with the subscript, before or after it', () => {
    for (const src of ["x'_{i}", "x_{i}'", "x''_{i}", "x_{i}''", "\\mathbf{h}'_{\\eta}", "x'^{2}", "x_{i}'^{2}", "f'(x)'"]) {
      const { out } = tex(src);
      expect(out, src).toContain('\\olback{');
      expect(out, src).not.toContain("'");
      expect(toMathml(out), src).toMatch(/<msu(p|bsup)/);
    }
    expect(toMathml(tex("x'_{i}").out)).toContain('<msubsup');
    expect(toMathml(tex("x_{i}'").out)).toContain('<msubsup');
  });
  it('the prime and the scripts stay editable cells, each once', () => {
    const { out, ctx } = tex("x'_{i}");
    expect(ctx.cells.length).toBe(3);
    for (const c of ctx.cells) expect(out.split(`{lm-c${c.id}}`).length).toBe(2);
  });
  it('a prime on nothing, an operator or a superscript is left alone', () => {
    for (const src of ["'", "+'", "\\sum'_{i}", "x^{2}'"]) expect(tex(src).out, src).not.toContain('\\olback');
  });
});
