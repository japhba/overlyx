/** Find in the PDF: a page's text items made searchable, matches mapped back to the items (packages/client/src/app/pdffind.ts). */
import { describe, it, expect } from 'vitest';
import { pageText, normalizeQuery, findIn, matchParts } from '../packages/client/src/app/pdffind.ts';

const ITEMS = [
  { str: 'The eﬃcient banded layer bench-', hasEOL: true },
  { type: 'beginMarkedContent' },
  { str: 'marks the', hasEOL: false },
  { str: ' ', hasEOL: false },
  { str: 'Attention   model', hasEOL: true },
  { str: 'over-', hasEOL: true },
  { str: 'All results.', hasEOL: false },
];

describe('pageText', () => {
  it('reads ligatures as letters, joins a hyphenated line end, a line break and white space as one space', () => {
    expect(pageText(ITEMS).text).toBe('the efficient banded layer benchmarks the attention model over- all results.');
    // a hyphen before an upper-case line start stays (a compound): "over- All" → "over- all" (case folded after the decision)
    expect(pageText(ITEMS, true).text).toBe('The efficient banded layer benchmarks the Attention model over- All results.');
  });
  it('remembers for each character the item and offset it came from', () => {
    const pt = pageText(ITEMS);
    const at = pt.text.indexOf('efficient');
    expect([pt.item[at], pt.off[at]]).toEqual([0, 4]);
    expect([pt.item[at + 1], pt.off[at + 1]]).toEqual([0, 5]);   // "ffi" is one character of the item
    expect([pt.item[at + 3], pt.off[at + 3]]).toEqual([0, 5]);
    const bm = pt.text.indexOf('benchmarks');
    expect(matchParts(pt, bm, bm + 'benchmarks'.length)).toEqual([{ item: 0, from: 25, to: 30 }, { item: 1, from: 0, to: 5 }]);
  });
});

describe('findIn', () => {
  it('finds a query across a line break and a ligature, case-insensitive', () => {
    const pt = pageText(ITEMS);
    expect(findIn(pt.text, normalizeQuery('Efficient  Banded'))).toEqual([[4, 20]]);
    expect(findIn(pt.text, normalizeQuery('benchmarks the attention'))).toHaveLength(1);
    expect(findIn(pt.text, normalizeQuery('the'))).toEqual([[0, 3], [38, 41]]);
    expect(findIn(pt.text, normalizeQuery(''))).toEqual([]);
  });
});
