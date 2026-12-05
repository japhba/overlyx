/**
 * Panacea, OverLyX's second house family — "the everything font", a sibling of Anodyne (the interface
 * font) for documents and slides, picked like any font and the default of nothing: one family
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
 *   PDF       Google Sans Flex with luaotfload fallback fonts at the face's weight (XFONT_TEX_*, OLXFONT_DEF)
 *
 * The members' order is the priority (the browser checks the last @font-face rule that covers a
 * character first, and a face that lacks the glyph sends it on to the one before).
 */

/** the family's name (everything else follows this constant) */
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
/** a line in every script it covers (the font list's panel shows it in the family) */
export const XFONT_SAMPLE = 'Latin Ελληνικά Кириллица 中文 日本語 한국어';
export const XFONT_FEATURES = ['dlig', 'dnom', 'frac', 'lnum', 'numr', 'ordn', 'pnum', 'sinf', 'ss01', 'ss02', 'ss09', 'subs', 'sups', 'tnum', 'zero'];

export const isXfont = (family: string) => family.trim().toLowerCase() === XFONT_FAMILY.toLowerCase();

/* ------------------------------------------------------------------ the PDF */

/**
 * In LuaLaTeX (\olfont, OLXFONT_DEF below) the family is Google Sans Flex by its axes, and what it
 * lacks comes from luaotfload fallback fonts loaded at the face's weight (`olxfont<weight>`, first
 * that has the character wins): these files, which the server puts into the build (googlefonts.ts
 * provideFaceFonts) — the members' variable TrueType files from google/fonts, renamed.
 */
export const XFONT_TEX_LATIN = 'Google Sans Flex';
export const XFONT_TEX_FALLBACKS: { family: string; file: string; repo: string }[] = [
  { family: 'Noto Sans', file: 'xfont-noto-sans.ttf', repo: 'ofl/notosans/NotoSans[wdth,wght].ttf' },
  { family: 'Noto Sans SC', file: 'xfont-noto-sans-sc.ttf', repo: 'ofl/notosanssc/NotoSansSC[wght].ttf' },
  { family: 'Noto Sans JP', file: 'xfont-noto-sans-jp.ttf', repo: 'ofl/notosansjp/NotoSansJP[wght].ttf' },
  { family: 'Noto Sans KR', file: 'xfont-noto-sans-kr.ttf', repo: 'ofl/notosanskr/NotoSansKR[wght].ttf' },
];

/**
 * Its formulas: Lete Sans Math (Chenjing Bu, Daniel Flipo; Lato's design, OFL — x-height and cap height
 * within 1 % of Google Sans Flex's) — in the PDF when the family is the body's font and the document
 * chose no math font (OLXFONT_DEF), in the editor for such a document (client fonts/catalog.ts, the
 * MathJax font `letesans` built from it by scripts/build-mathjax-font.py). Optional: without them the
 * formulas stay the document's.
 */
export const XFONT_TEX_MATH: { family: string; file: string; url: string }[] = [
  { family: 'Lete Sans Math', file: 'xfont-lete-sans-math.otf', url: 'https://raw.githubusercontent.com/abccsss/LeteSansMath/master/LeteSansMath.otf' },
  { family: 'Lete Sans Math Bold', file: 'xfont-lete-sans-math-bold.otf', url: 'https://raw.githubusercontent.com/abccsss/LeteSansMath/master/LeteSansMath-Bold.otf' },
];
/** packages that choose a document's formula font: with one of them loaded, the body in Panacea leaves the formulas alone */
export const MATH_FONT_PACKAGES = ['unicode-math', 'newtxmath', 'newpxmath', 'newtx', 'mathpazo', 'mathptmx', 'mathpple', 'eulervm', 'euler', 'fourier', 'fouriernc',
  'kpfonts', 'mathdesign', 'libertinust1math', 'stix', 'stix2', 'txfonts', 'pxfonts', 'cmbright', 'ccfonts', 'concmath', 'arev', 'mathastext', 'notomath',
  'firamath', 'firamath-otf', 'fdsymbol', 'MnSymbol', 'mtpro2', 'lucidabr', 'lxfonts', 'sfmath', 'sansmathfonts', 'gfsneohellenicot', 'boisik'];

/**
 * Has the document chosen its formulas' font — LyX's math font with non-TeX fonts (`font_math`'s second
 * value), a markdown document's `mathfont`, or a package of MATH_FONT_PACKAGES its preamble loads? The
 * editor's rule for drawing a Panacea body's formulas in Lete Sans Math (client fonts/editorfont.ts), the
 * same as OLXFONT_DEF's in the PDF: with a choice, both keep the document's.
 */
export function choosesMathFont(preamble: string, mathFont = 'auto'): boolean {
  if (mathFont && mathFont !== 'auto' && mathFont !== 'default') return true;
  const live = preamble.replace(/(^|[^\\])%.*$/gm, '$1');
  for (const m of live.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)) {
    if (m[1].split(',').some(p => MATH_FONT_PACKAGES.includes(p.trim()))) return true;
  }
  return false;
}

/** does a family named in LaTeX (\olfont, a text style's font, the body's) mean this family */
export const usesXfont = (families: (string | undefined)[]) => families.some(f => !!f && isXfont(f.split('|')[0]));

/**
 * The Lua that makes the fallback lists (for \directlua inside \ExplSyntaxOn, where a space is `~`):
 * `olxfont.fallback(weight, width, "i" or "")` names the list for a face — Noto Sans at that weight
 * and width (62.5–100: the font keeps to its range, as in the browser), the CJK fonts at that weight
 * (they have no other axis), all slanted like Google Sans Flex's −10° in italic (as the browser
 * slants every script of an italic run) — and makes it the first time.
 */
export const xfontLuaFallbacks = () => [
  'olxfont = olxfont or {}',
  'function olxfont.fallback(w, wd, it)',
  ' local name = "olxfont" .. w .. "w" .. math.floor(wd * 10 + 0.5) .. it',
  ' if not olxfont[name] and luaotfload.add_fallback then',
  '  local s = it == "i" and ";slant=0.176" or ""',
  '  luaotfload.add_fallback(name, {' + XFONT_TEX_FALLBACKS.map(f => `"file:${f.file}:mode=harf;axis={wght=" .. w .. ${f.family === 'Noto Sans' ? '",wdth=" .. wd .. ' : ''}"}" .. s`).join(', ') + '})',
  '  olxfont[name] = true',
  ' end',
  ' tex.sprint(name)',
  'end',
].join(' ').replace(/ +/g, '~');

/**
 * \olfont{Panacea} for the managed block — only in documents that use the family (latex/text.ts,
 * tex/write.ts require `olxfont`), after OLFONT_DEF, which it leaves as it is: every other document's
 * block stays byte for byte what it was. It takes over \olfontset and \olmainfont (by their public
 * names, \NewCommandCopy: whichever OLFONT_DEF a file's block holds) for this family alone and hands
 * every other family to them. With LuaTeX: Google Sans Flex by its axes, HarfBuzz, the fallback fonts
 * at the face's weight (bold: its bold weight, as OLFONT_DEF and core boldWeightOf), italic by the slant
 * axis (the family has no italic). XeTeX cannot take fallback fonts or axes: the text stays in the
 * document's font, with one warning in the log. pdfTeX: OLFONT_DEF prints every font by name as the
 * document's font already (no fontspec), and this does nothing.
 */
export const OLXFONT_DEF = String.raw`\ExplSyntaxOn
\cs_if_exist:NT \fontspec { \cs_if_exist:NT \olfontset { \cs_if_exist:NT \NewCommandCopy { \cs_if_exist:NF \__olxfont_set:nn {
\bool_new:N \g__olxfont_warned_bool
\tl_new:N \l__olxfont_opts_tl
\tl_new:N \l__olxfont_w_tl
\tl_new:N \l__olxfont_wd_tl
\tl_new:N \l__olxfont_axes_tl
\prop_new:N \l__olxfont_axes_prop
\int_new:N \l__olxfont_w_int
\int_new:N \l__olxfont_b_int
\sys_if_engine_luatex:TF
  {
    % (${XFONT_FAMILY}, OverLyX's core xfont.ts) the fallback fonts at a face's weight, width and slant: a list made the first time a face asks for it
    \directlua { ${xfontLuaFallbacks()} }
    \cs_new:Npn \__olxfont_axis:nn #1#2 { , #1 = #2 }
    % fontspec's options for axes #1 (\olfont's: 350 or wght=350,opsz=32) and features #2
    \cs_new_protected:Npn \__olxfont_opts:nn #1#2
      {
        \prop_clear:N \l__olxfont_axes_prop
        \tl_if_in:nnTF {#1} {=}
          { \prop_set_from_keyval:Nn \l__olxfont_axes_prop {#1} }
          { \tl_if_blank:nF {#1} { \prop_put:Nnn \l__olxfont_axes_prop {wght} {#1} } }
        \prop_pop:NnNF \l__olxfont_axes_prop {wght} \l__olxfont_w_tl { \tl_set:Nn \l__olxfont_w_tl {400} }
        \tl_set:Ne \l__olxfont_axes_tl { \prop_map_tokens:Nn \l__olxfont_axes_prop { \__olxfont_axis:nn } }
        \int_set:Nn \l__olxfont_w_int { \fp_eval:n { max(100, min(900, round(\l__olxfont_w_tl / 100) * 100)) } }
        \int_set:Nn \l__olxfont_b_int { \int_compare:nNnTF { \l__olxfont_w_int } < {700} {700} {900} }
        \prop_get:NnNF \l__olxfont_axes_prop {wdth} \l__olxfont_wd_tl { \tl_set:Nn \l__olxfont_wd_tl {100} }
        \tl_set:Ne \l__olxfont_opts_tl
          {
            Renderer = HarfBuzz , Ligatures = TeX ,
            BoldFont = {${XFONT_TEX_LATIN.replace(/ /g, '~')}} , ItalicFont = {${XFONT_TEX_LATIN.replace(/ /g, '~')}} , BoldItalicFont = {${XFONT_TEX_LATIN.replace(/ /g, '~')}} ,
            UprightFeatures = { RawFeature = { axis = { wght = \l__olxfont_w_tl \l__olxfont_axes_tl } } , RawFeature = { fallback = \__olxfont_fallback:Vn \l__olxfont_w_int {} } } ,
            ItalicFeatures = { RawFeature = { axis = { wght = \l__olxfont_w_tl \l__olxfont_axes_tl , slnt = -10 } } , RawFeature = { fallback = \__olxfont_fallback:Vn \l__olxfont_w_int {i} } } ,
            BoldFeatures = { RawFeature = { axis = { wght = \int_use:N \l__olxfont_b_int \l__olxfont_axes_tl } } , RawFeature = { fallback = \__olxfont_fallback:Vn \l__olxfont_b_int {} } } ,
            BoldItalicFeatures = { RawFeature = { axis = { wght = \int_use:N \l__olxfont_b_int \l__olxfont_axes_tl , slnt = -10 } } , RawFeature = { fallback = \__olxfont_fallback:Vn \l__olxfont_b_int {i} } } ,
            \tl_if_blank:nF {#2} { RawFeature = { \exp_not:n {#2} } , }
          }
      }
    % the name of the fallback list for weight #1, this face's width, italic #2 (i or empty)
    \cs_new:Npn \__olxfont_fallback:nn #1#2 { \directlua { olxfont.fallback(#1, \l__olxfont_wd_tl, "#2") } }
    \cs_generate_variant:Nn \__olxfont_fallback:nn { V }
    % (its fonts are in the build when the server could fetch them: else the document's font, one warning)
    \int_new:N \g__olxfont_here_int
    \cs_new_protected:Npn \__olxfont_here:n #1
      {
        \int_compare:nNnT { \g__olxfont_here_int } = {0}
          {
            \IfFontExistsTF {${XFONT_TEX_LATIN.replace(/ /g, '~')}} { \int_gset:Nn \g__olxfont_here_int {1} }
              { \int_gset:Nn \g__olxfont_here_int {2} \PackageWarningNoLine { overlyx } { ${XFONT_FAMILY.replace(/ /g, '~')}'s~fonts~were~not~found:~its~text~is~printed~in~the~document's~font } }
          }
        \int_compare:nNnT { \g__olxfont_here_int } = {1} {#1}
      }
    \cs_new_protected:Npn \__olxfont_set:nn #1#2
      { \__olxfont_here:n { \__olxfont_opts:nn {#1} {#2} \use:e { \exp_not:N \fontspec {${XFONT_TEX_LATIN.replace(/ /g, '~')}} [ \exp_not:V \l__olxfont_opts_tl ] } } }
    \cs_new_protected:Npn \__olxfont_main:nn #1#2
      {
        \__olxfont_here:n
          {
            \__olxfont_opts:nn {#1} {#2}
            \cs_set:Npn \encodingdefault {TU}
            \use:e { \exp_not:N \setmainfont {${XFONT_TEX_LATIN.replace(/ /g, '~')}} [ \exp_not:V \l__olxfont_opts_tl ] }
            \__olxfont_math:
          }
      }
    % the body in it: formulas in Lete Sans Math (as the editor draws them), unless the document chose a math font
    \bool_new:N \l__olxfont_math_bool
    \cs_new_protected:Npn \__olxfont_math:
      {
        \bool_set_false:N \l__olxfont_math_bool
        \clist_map_inline:nn { ${MATH_FONT_PACKAGES.join(', ')} }
          { \@ifpackageloaded {##1} { \bool_set_true:N \l__olxfont_math_bool \clist_map_break: } { } }
        \bool_if:NF \l__olxfont_math_bool
          {
            \IfFontExistsTF { ${XFONT_TEX_MATH[0].file} }
              {
                \RequirePackage { amsmath }
                \RequirePackage { unicode-math }
                \setmathfont { ${XFONT_TEX_MATH[0].file} }
                \IfFontExistsTF { ${XFONT_TEX_MATH[1].file} } { \setmathfont { ${XFONT_TEX_MATH[1].file} } [ version = bold ] } { }
              }
              { }
          }
      }
  }
  {
    \cs_new_protected:Npn \__olxfont_set:nn #1#2
      {
        \bool_if:NF \g__olxfont_warned_bool
          { \bool_gset_true:N \g__olxfont_warned_bool \PackageWarningNoLine { overlyx } { ${XFONT_FAMILY.replace(/ /g, '~')}~needs~LuaLaTeX:~its~text~is~printed~in~the~document's~font } }
      }
    \cs_new_eq:NN \__olxfont_main:nn \__olxfont_set:nn
  }
\NewCommandCopy \__olxfont_olfontset:w \olfontset
\DeclareDocumentCommand \olfontset { O{} O{} m }
  { \str_if_eq:eeTF { \tl_trim_spaces:n {#3} } {${XFONT_FAMILY.replace(/ /g, '~')}} { \__olxfont_set:nn {#1} {#2} } { \__olxfont_olfontset:w [#1] [#2] {#3} } }
\cs_if_exist:NT \olmainfont
  {
    \NewCommandCopy \__olxfont_olmainfont:w \olmainfont
    \DeclareDocumentCommand \olmainfont { O{} O{} m }
      { \str_if_eq:eeTF { \tl_trim_spaces:n {#3} } {${XFONT_FAMILY.replace(/ /g, '~')}} { \__olxfont_main:nn {#1} {#2} } { \__olxfont_olmainfont:w [#1] [#2] {#3} } }
  }
} } } }
\ExplSyntaxOff`;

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
