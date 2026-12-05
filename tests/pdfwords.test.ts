/** Word boxes of a PDF line from the glyphs pdf.js draws (packages/client/src/app/pdfwords.ts). */
import { describe, it, expect } from 'vitest';
import { wordBoxes, type Glyph } from '../packages/client/src/app/pdfwords.ts';

/** glyphs of `text` from x, each 5 pt wide, a space as a TeX glue of `glue` pt (no glyph) */
function line(text: string, x: number, glue: number[], font = 'g_d0_f1', y = 100): Glyph[] {
  const out: Glyph[] = []; let k = 0;
  for (const c of text) { if (c === ' ') { x += glue[k++] ?? 3; continue; } out.push({ x, y, adv: 5, font, ch: c }); x += 5; }
  return out;
}

describe('wordBoxes', () => {
  it('places each word of a justified TeX line by its own glyphs, whatever the glue between', () => {
    const gs = line('ab cde f', 72, [3.7, 6.2]);
    expect(wordBoxes({ str: 'ab cde f', font: 'g_d0_f1', x: 72, y: 100, w: 59.9 }, gs)).toEqual([
      { from: 0, to: 2, left: 72, right: 82 }, { from: 3, to: 6, left: 85.7, right: 100.7 }, { from: 7, to: 8, left: 106.9, right: 111.9 },
    ]);
  });
  it('splits at the largest gaps when a ligature is one glyph for several letters', () => {
    const gs = line('eﬃ ab', 10, [4]);   // "eﬃ" drawn as 2 glyphs, pdf.js's text says "effi"
    const b = wordBoxes({ str: 'effi ab', font: 'g_d0_f1', x: 10, y: 100, w: 24 }, gs)!;
    expect(b.map(w => [w.from, w.to, w.left, w.right])).toEqual([[0, 4, 10, 20], [5, 7, 24, 34]]);
  });
  it('keeps to its font and baseline, and gives up when the glyphs are not there', () => {
    const gs = [...line('ab cd', 10, [3]), ...line('xy', 30, [], 'g_d0_f2'), ...line('zz', 10, [], 'g_d0_f1', 112)];
    expect(wordBoxes({ str: 'ab cd', font: 'g_d0_f1', x: 10, y: 100, w: 23 }, gs)?.map(w => w.left)).toEqual([10, 23]);
    expect(wordBoxes({ str: 'ab cd', font: 'g_d0_f9', x: 10, y: 100, w: 23 }, gs)).toBeNull();
    expect(wordBoxes({ str: '   ', font: 'g_d0_f1', x: 10, y: 100, w: 3 }, gs)).toBeNull();
  });
});
