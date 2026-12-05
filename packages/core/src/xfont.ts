/**
 * OverLyX's second house family, "the everything font" (prototype, name not decided): one family
 * name whose faces are open fonts composed by Unicode range — Google Sans Flex for Latin (weight 1–
 * 1000, width 25–151, optical size 1–144, slant 0…−10, roundness), Noto Sans for Greek, Cyrillic and
 * Devanagari (weight, width), Noto Sans SC / JP / KR for Chinese, Japanese and
 * Korean (weight). A run set in it keeps its weight in every script: the browser applies the run's
 * `font-weight` / `font-variation-settings` to each face it draws with, and a face ignores an axis
 * it does not have (CJK has no width, optical size or slant).
 *
 *   editor    one family of @font-face rules by unicode-range (server googlefonts.ts: css2's slices of
 *             each member, fetched from Google when a page first needs one, kept, served from here)
 *   decks     a font stack of the members, linked from Google Fonts (xfontDeckCss / xfontGoogleQuery)
 *
 * The members' order is the priority (the browser checks the last @font-face rule that covers a
 * character first, and a face that lacks the glyph sends it on to the one before).
 */

/** the family's working name — the owner names it; everything else follows this constant */
export const XFONT_FAMILY = 'Panacea';
/** the folder its pieces are kept in (server cache) */
export const XFONT_SLUG = 'xfont';

export interface XfontMember {
  /** the Google Fonts family */
  family: string;
  /** css2's axis query after `family=Name:` (every axis the member has, whole ranges) */
  axes: string;
  /** keep only these code points of the member's slices (the CJK faces: their own scripts, not their Latin) */
  only?: [number, number][];
  /** never these code points (Google Sans Flex: css2's slices list CJK and Greek code points it has no glyphs for) */
  drop?: [number, number][];
}

/** Chinese, Japanese and Korean: Hangul Jamo, CJK radicals … Ext A, unified ideographs, Hangul syllables, compatibility forms, full-width forms, Ext B … */
export const CJK_RANGES: [number, number][] = [
  [0x1100, 0x11ff], [0x2e80, 0x2fdf], [0x2ff0, 0x9fff], [0xa960, 0xa97f], [0xac00, 0xd7ff],
  [0xf900, 0xfaff], [0xfe10, 0xfe1f], [0xfe30, 0xfe4f], [0xff00, 0xffef], [0x1f200, 0x1f2ff], [0x20000, 0x3ffff],
];

/** Greek, Cyrillic and Devanagari (Noto Sans' scripts besides Latin) */
export const GREEK_CYRILLIC_RANGES: [number, number][] = [
  [0x0370, 0x03ff], [0x0400, 0x052f], [0x0900, 0x097f], [0x1c80, 0x1c8f], [0x1cd0, 0x1cff], [0x1f00, 0x1fff],
  [0x2de0, 0x2dff], [0xa640, 0xa69f], [0xa830, 0xa83f], [0xa8e0, 0xa8ff],
];

/** lowest priority first: Korean, Japanese, then Chinese (Han characters in their simplified-Chinese forms), Noto Sans, Google Sans Flex */
export const XFONT_MEMBERS: XfontMember[] = [
  { family: 'Noto Sans KR', axes: 'wght@100..900', only: CJK_RANGES },
  { family: 'Noto Sans JP', axes: 'wght@100..900', only: CJK_RANGES },
  { family: 'Noto Sans SC', axes: 'wght@100..900', only: CJK_RANGES },
  // (only its other scripts: two faces that cover the same Latin letters would both be downloaded)
  { family: 'Noto Sans', axes: 'wdth,wght@62.5..100,100..900', only: GREEK_CYRILLIC_RANGES },
  // (css2's "math" slice of it lists the Greek alphabet, which it does not have: a page of Greek would download 0.8 MB for nothing)
  { family: 'Google Sans Flex', axes: 'opsz,slnt,wdth,wght,ROND@1..144,-10..0,25..151,1..1000,0..100', drop: [...CJK_RANGES, ...GREEK_CYRILLIC_RANGES] },
];

/**
 * Upright faces only: Google Sans Flex has no italic (a slant axis), and a family with italic faces
 * for some scripts alone would send italic Latin to the next font of the stack — italic text is the
 * browser's slanted upright in every script (CJK too), until the family has an italic of its own.
 */
/** the axes the font list offers (Google Sans Flex's; the other members follow weight, Noto Sans width too) */
export const XFONT_AXES: { t: string; min: number; max: number; d: number }[] = [
  { t: 'wght', min: 1, max: 1000, d: 400 },
  { t: 'wdth', min: 25, max: 151, d: 100 },
  { t: 'opsz', min: 1, max: 144, d: 18 },
  { t: 'slnt', min: -10, max: 0, d: 0 },
  { t: 'ROND', min: 0, max: 100, d: 0 },
];
/** Google Sans Flex 5.000's OpenType features people choose (FontPicker shows those it knows) */
export const XFONT_FEATURES = ['dlig', 'dnom', 'frac', 'lnum', 'numr', 'ordn', 'pnum', 'sinf', 'ss01', 'ss02', 'ss09', 'subs', 'sups', 'tnum', 'zero'];

export const isXfont = (family: string) => family.trim().toLowerCase() === XFONT_FAMILY.toLowerCase();

/* ------------------------------------------------------------------ unicode-range arithmetic */

/** `U+0000-00FF, U+0131, U+4??` → sorted, merged [from, to] pairs */
export function parseUnicodeRange(s: string): [number, number][] {
  const out: [number, number][] = [];
  for (const part of s.split(',')) {
    const t = part.trim().replace(/^U\+/i, '');
    if (!t) continue;
    let lo: number, hi: number;
    if (t.includes('?')) { lo = parseInt(t.replace(/\?/g, '0'), 16); hi = parseInt(t.replace(/\?/g, 'F'), 16); }
    else if (t.includes('-')) { const [a, b] = t.split('-'); lo = parseInt(a, 16); hi = parseInt(b.replace(/^U\+/i, ''), 16); }
    else lo = hi = parseInt(t, 16);
    if (Number.isFinite(lo) && Number.isFinite(hi) && lo <= hi) out.push([lo, hi]);
  }
  return mergeRanges(out);
}

function mergeRanges(r: [number, number][]): [number, number][] {
  const s = [...r].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [lo, hi] of s) {
    const last = out[out.length - 1];
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi); else out.push([lo, hi]);
  }
  return out;
}

export function intersectRanges(a: [number, number][], b: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [lo, hi] of a) for (const [l2, h2] of b) { const l = Math.max(lo, l2), h = Math.min(hi, h2); if (l <= h) out.push([l, h]); }
  return mergeRanges(out);
}

export function subtractRanges(a: [number, number][], b: [number, number][]): [number, number][] {
  let cur = mergeRanges(a);
  for (const [l2, h2] of mergeRanges(b)) {
    const next: [number, number][] = [];
    for (const [lo, hi] of cur) {
      if (h2 < lo || l2 > hi) { next.push([lo, hi]); continue; }
      if (lo < l2) next.push([lo, l2 - 1]);
      if (hi > h2) next.push([h2 + 1, hi]);
    }
    cur = next;
  }
  return cur;
}

export const formatUnicodeRange = (r: [number, number][]) =>
  r.map(([lo, hi]) => (lo === hi ? `U+${lo.toString(16).toUpperCase()}` : `U+${lo.toString(16).toUpperCase()}-${hi.toString(16).toUpperCase()}`)).join(', ');

/** a member's slice as the composite uses it: its unicode-range narrowed by `only` / `drop` (null: nothing of it is used) */
export function memberRange(m: XfontMember, range: string): string | null {
  let r = parseUnicodeRange(range);
  if (m.only) r = intersectRanges(r, m.only);
  if (m.drop) r = subtractRanges(r, m.drop);
  return r.length ? formatUnicodeRange(r) : null;
}

/* ------------------------------------------------------------------ decks */

/**
 * A deck's CSS family for it: the family's name first (the font lists know it by that), then the
 * members, highest priority first — a deck's HTML takes them from Google Fonts like any other
 * linked font (the name itself exists only in OverLyX's pages).
 */
export function xfontDeckCss(): string {
  const q = (f: string) => (/^[A-Za-z][A-Za-z-]*$/.test(f) ? f : JSON.stringify(f));
  return [XFONT_FAMILY, ...[...XFONT_MEMBERS].reverse().map(m => m.family)].map(q).join(', ') + ', sans-serif';
}

/** the css2 query of all its members: `family=Google+Sans+Flex:opsz,…@…&family=Noto+Sans:…` */
export const xfontGoogleQuery = () => [...XFONT_MEMBERS].reverse().map(m => `family=${m.family.replace(/ /g, '+')}:${m.axes}`).join('&');
