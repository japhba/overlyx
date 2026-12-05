/**
 * Find in the PDF (PdfViewer): a page's text as pdf.js gives it (its text items, a line ending in
 * `hasEOL`) made searchable, and the places a query occurs in it. The searchable text is normalised
 * as a reader reads: ligatures as letters (NFKC: "ﬃ" → "ffi"), any run of white space — a line
 * break between items included — as one space, a word hyphenated at a line end joined ("bench-" +
 * "mark" → "benchmark"), case folded unless asked otherwise. Every character of it remembers the
 * item and the offset in the item's string it came from, so that a match can be shown on the text
 * layer (whose spans are the same items, in the same order).
 */

export interface TextItemLike { str?: string; hasEOL?: boolean }

export interface PageText {
  /** the normalised text */
  text: string;
  /** per character of `text`: the item (index among the items that have a string) and the offset in its string */
  item: number[];
  off: number[];
}

const fold = (c: string, caseSensitive: boolean): string => {
  const n = c.normalize('NFKC');
  if (caseSensitive) return n;
  const l = n.toLowerCase();
  return l.length === n.length ? l : n;
};

/** A page's searchable text from its text items (those without a string — marked content — are skipped, as the text layer skips them). */
export function pageText(items: readonly TextItemLike[], caseSensitive = false): PageText {
  let text = '';
  const item: number[] = [], off: number[] = [];
  const space = (i: number, o: number) => { if (text && !text.endsWith(' ')) { text += ' '; item.push(i); off.push(o); } };
  let k = -1;
  const strs = items.filter(it => typeof it.str === 'string');
  for (let idx = 0; idx < strs.length; idx++) {
    const it = strs[idx];
    k++;
    const s = it.str!;
    for (let o = 0; o < s.length; o++) {
      const c = s[o];
      if (/\s/.test(c)) { space(k, o); continue; }
      if (c === '­') continue;   // a soft hyphen
      // a word hyphenated at the line's end: the hyphen and the break go when the next line goes on in lower case
      if (c === '-' && o === s.length - 1 && it.hasEOL && o > 0 && /\p{L}/u.test(s[o - 1]) && /^\p{Ll}/u.test(strs[idx + 1]?.str ?? '')) continue;
      for (const f of fold(c, caseSensitive)) { text += f; item.push(k); off.push(o); }
    }
    const hyphenated = it.hasEOL && /\p{L}-$/u.test(s) && /^\p{Ll}/u.test(strs[idx + 1]?.str ?? '');
    if (it.hasEOL && !hyphenated) space(k, s.length);
  }
  if (text.endsWith(' ')) { text = text.slice(0, -1); item.pop(); off.pop(); }
  return { text, item, off };
}

/** The query as the text is normalised (white space as one space, ligatures, case), trimmed. */
export function normalizeQuery(q: string, caseSensitive = false): string {
  let out = '';
  for (const c of q.trim()) out += /\s/.test(c) ? (out.endsWith(' ') ? '' : ' ') : fold(c, caseSensitive);
  return out;
}

/** Where `query` (normalised) occurs in `text`: [start, end) of each occurrence, not overlapping. */
export function findIn(text: string, query: string): [number, number][] {
  const out: [number, number][] = [];
  if (!query) return out;
  for (let i = text.indexOf(query); i >= 0; i = text.indexOf(query, i + query.length)) out.push([i, i + query.length]);
  return out;
}

/** A match's parts per text item: [item, from, to) offsets in each item's string, in order. */
export function matchParts(pt: PageText, start: number, end: number): { item: number; from: number; to: number }[] {
  const parts: { item: number; from: number; to: number }[] = [];
  for (let i = start; i < end; i++) {
    const it = pt.item[i], o = pt.off[i];
    const last = parts[parts.length - 1];
    if (last && last.item === it) { last.from = Math.min(last.from, o); last.to = Math.max(last.to, o + 1); }
    else parts.push({ item: it, from: o, to: o + 1 });
  }
  return parts;
}
