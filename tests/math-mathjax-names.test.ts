/**
 * Commands MathJax knows are drawn, not shown as TeX code: core math/mathjax-macros.json (made by
 * scripts/gen-mathjax-macros.ts) is in step with MathJax's own tables as OverLyX configures them,
 * and an argument-less command MathJax knows but LyX's table does not (\lt, \gt) is drawn.
 *   npx vitest run tests/math-mathjax-names.test.ts
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { mathjax } from '@mathjax/src/js/mathjax.js';
import { parseFormula, renderHullSource, onUnknownMathCommand } from '@overlyx/core';
import { makeTexInput } from '../packages/client/src/editor/lyxmath/mathjax-tex.ts';
import { mathjaxCharacterNames } from '../scripts/mathjax-names.ts';
import { toMathml } from './mathjax';

const table = JSON.parse(readFileSync(new URL('../packages/core/src/math/mathjax-macros.json', import.meta.url), 'utf8')) as { chars: string[] };
const symbols = JSON.parse(readFileSync(new URL('../packages/core/src/math/symbols.json', import.meta.url), 'utf8')) as Record<string, unknown>;

describe('MathJax\'s own symbols', () => {
  it('the table lists the argument-less commands MathJax knows and LyX does not (regenerate: npx tsx scripts/gen-mathjax-macros.ts)', () => {
    const tex = makeTexInput({ macros: {}, strict: true });
    mathjax.document('', { InputJax: tex });
    const derived = mathjaxCharacterNames(tex).filter(n => !(n in symbols) && /^[A-Za-z]+$/.test(n)).sort();
    expect(table.chars).toEqual(derived);
    expect(table.chars).toEqual(expect.arrayContaining(['lt', 'gt']));
  });

  it('\\lt and \\gt are drawn as < and >, and not counted as commands shown as code', () => {
    const seen: string[] = [];
    onUnknownMathCommand((kind, name) => seen.push(`${kind} ${name}`));
    try {
      const src = renderHullSource(parseFormula('$a \\lt b \\gt c$'), {}).latex;
      expect(src).not.toContain('lm-unknown');
      const mml = toMathml(src);
      expect(mml).toMatch(/<mo[^>]*>(?:&lt;|<)<\/mo>/);
      expect(mml).toMatch(/<mo[^>]*>(?:&gt;|>)<\/mo>/);
      // a command nothing knows is still shown as code, and counted
      expect(renderHullSource(parseFormula('$\\nosuchcmd$'), {}).latex).toContain('lm-unknown');
    } finally { onUnknownMathCommand(null); }
    expect(seen).toEqual(['math nosuchcmd']);
  });
});
