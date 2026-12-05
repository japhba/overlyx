/**
 * The fonts OverLyX offers, for the two places a font is chosen. They are independent, like LyX's
 * screen fonts (Preferences) and document fonts (Document ▸ Settings):
 *
 *   EDITOR_FACES        the editor's text (Settings ▸ Fonts ▸ Text font, per browser): Computer
 *                       Modern (CMU Serif), the text fonts of the OpenType math fonts listed on
 *                       https://tex.stackexchange.com/q/425098 and a few more, all served with the
 *                       client (fonts/web, scripts/build-editor-fonts.py) and fetched only once
 *                       chosen. Only open fonts: never a computer's own proprietary face (Palatino
 *                       was one until 3 Nov 2026; tests/open-fonts.test.ts), never Apple's San
 *                       Francisco fonts (CLAUDE.md, tests/no-sf-fonts.test.ts).
 *   MATH_FONTS          the editor's formulas (Settings ▸ Fonts ▸ Math font): MathJax's fonts, each
 *                       made from an OpenType math font, which MathJax lays formulas out with
 *                       (editor/lyxmath/mathfonts.ts loads them). "Matching the text font" is the
 *                       math font closest in style to the text face.
 *   DOCUMENT_FONT_SETS  what the PDF is typeset in (Document ▸ Settings ▸ Fonts): LyX font names
 *                       (lib/latexfonts) of TeX fonts that come with TeX Live, each text font with the
 *                       math font made for it, so text and formulas agree. Written as LyX's
 *                       \font_roman / \font_sans / \font_typewriter / \font_math, so a .lyx file
 *                       opens with the same fonts in LyX.
 *
 * Each document font set names the editor face closest to it, for Settings ▸ Fonts ▸ Text font ▸
 * "As in the document".
 */
import { TEXT_X_HEIGHT } from './web/metrics.gen';
import { isXfont } from '@overlyx/core/xfont.ts';

export interface EditorFace {
  id: string;
  label: string;
  hint: string;
  /** CSS font-family of the text (Computer Modern stands in while a web font loads) */
  text: string;
  /** the sans-serif and typewriter families (Text Style ▸ Family) when the face has its own */
  sans?: string;
  mono?: string;
  /** the math font closest in style (Math font ▸ "Matching the text font") */
  math: string;
  /** its x-height (em): formulas are sized to it */
  xHeight: number;
}

export interface MathFont {
  id: string;
  label: string;
  hint: string;
  /** its x-height (em; MathJax's font data): formulas are sized by it */
  xHeight: number;
  /** the height of its capital H (em; MathJax's font data): an article's formulas are sized by it (editor/article.ts) */
  capHeight: number;
}

const CM = '"CMU Serif", serif';
/** Computer Modern's x-height (CMU Serif's) */
export const CM_X_HEIGHT = 0.4306;

export const DEFAULT_EDITOR_FACE = 'cm';
export const DEFAULT_MATH_FONT = 'newcm';
/** Math font ▸ the math font drawn for the text face */
export const MATCH_TEXT = 'match';

/** a face served with the client: family "OLT <files>" (fonts/web/webfonts.css) */
function served(id: string, label: string, hint: string, math: string, extra: { files?: string; sans?: string; mono?: string } = {}): EditorFace {
  const files = extra.files ?? id;
  return { id, label, hint, math, text: `"OLT ${files}", ${CM}`, sans: extra.sans, mono: extra.mono, xHeight: TEXT_X_HEIGHT[files] ?? CM_X_HEIGHT };
}

export const EDITOR_FACES: EditorFace[] = [
  { id: 'cm', label: 'Computer Modern', hint: 'LaTeX’s own typeface (built in)', text: CM, math: 'newcm', xHeight: CM_X_HEIGHT },
  served('newcm', 'New Computer Modern', 'Computer Modern in the heavier Book weight', 'newcm'),
  served('libertinus', 'Libertinus', 'Linux Libertine’s successor; serif, sans and mono', 'stix2', { sans: '"OLT libertinus sans"', mono: '"OLT libertinus mono"' }),
  served('stix', 'STIX Two', 'a Times for science', 'stix2', { files: 'stix2' }),
  served('xits', 'XITS', 'STIX’s first version, a Times', 'stix2'),
  served('termes', 'TeX Gyre Termes', 'a Times', 'termes'),
  served('pagella', 'TeX Gyre Pagella', 'a Palatino', 'pagella'),
  served('bonum', 'TeX Gyre Bonum', 'a Bookman', 'bonum'),
  served('schola', 'TeX Gyre Schola', 'a Century Schoolbook', 'schola'),
  served('dejavu', 'DejaVu Serif', 'Bitstream Vera’s serif', 'dejavu'),
  served('garamond', 'EB Garamond', 'Garamond', 'pagella'),
  served('crimson', 'Crimson Pro', 'an old-style book face', 'pagella'),
  served('charis', 'Charis SIL', 'Charter, extended', 'schola'),
  served('xcharter', 'XCharter', 'Charter', 'schola'),
  served('erewhon', 'Erewhon', 'Utopia', 'stix2'),
  served('kp', 'Kp Roman', 'the Kp fonts (Johannes Kepler)', 'pagella'),
  served('concrete', 'Concrete', 'Knuth’s Concrete Roman (Concrete Mathematics)', 'euler'),
  served('oldstandard', 'Old Standard', 'a 19th-century Modern', 'modern'),
  served('neohellenic', 'GFS Neohellenic', 'with only slight serifs', 'newcm'),
  served('plex', 'IBM Plex Serif', 'IBM’s corporate serif', 'stix2'),
  served('pl46', 'PL46', 'a Polish typeface of 1946 (no italic)', 'newcm'),
  // (OverLyX's own sans-serif, the interface's font: fonts/anodyne, declared by its anodyne.css, variable)
  { id: 'anodyne', label: 'Anodyne', hint: 'OverLyX’s sans-serif: clear I l 1 and O 0, maths symbols, weights 100–900, grade', text: `Anodyne, ${CM}`, math: 'anodyne', xHeight: 0.536 },
  served('fira', 'Fira Sans', 'sans-serif; typewriter Fira Mono', 'fira', { mono: '"OLT fira mono"' }),
  served('lato', 'Lato', 'sans-serif', 'fira'),
  served('notosans', 'Noto Sans', 'sans-serif, for every script', 'fira'),
  served('arsenal', 'Arsenal', 'sans-serif', 'fira'),
  served('luciole', 'Luciole', 'sans-serif drawn for readers with low vision', 'fira'),
  served('pennstander', 'Pennstander', 'informal, handwriting-like', 'fira'),
];

/** MathJax's fonts (x- and cap heights from their font data), in the order of the menu */
export const MATH_FONTS: MathFont[] = [
  { id: 'newcm', label: 'New Computer Modern', hint: 'LaTeX’s Computer Modern, complete', xHeight: 0.442, capHeight: 0.683 },
  { id: 'modern', label: 'Latin Modern', hint: 'Computer Modern as lmodern draws it', xHeight: 0.442, capHeight: 0.683 },
  { id: 'tex', label: 'MathJax TeX', hint: 'Computer Modern as MathJax 3 and KaTeX draw it', xHeight: 0.442, capHeight: 0.683 },
  { id: 'stix2', label: 'STIX Two', hint: 'a Times, the largest set of symbols', xHeight: 0.479, capHeight: 0.657 },
  { id: 'termes', label: 'TeX Gyre Termes', hint: 'a Times', xHeight: 0.441, capHeight: 0.662 },
  { id: 'pagella', label: 'TeX Gyre Pagella', hint: 'a Palatino', xHeight: 0.482, capHeight: 0.692 },
  { id: 'asana', label: 'Asana Math', hint: 'a Palatino (pxfonts)', xHeight: 0.482, capHeight: 0.692 },
  { id: 'bonum', label: 'TeX Gyre Bonum', hint: 'a Bookman', xHeight: 0.499, capHeight: 0.681 },
  { id: 'schola', label: 'TeX Gyre Schola', hint: 'a Century Schoolbook', xHeight: 0.47, capHeight: 0.722 },
  { id: 'dejavu', label: 'TeX Gyre DejaVu', hint: 'DejaVu Serif', xHeight: 0.519, capHeight: 0.729 },
  { id: 'euler', label: 'Euler', hint: 'Hermann Zapf’s upright AMS Euler letters', xHeight: 0.46, capHeight: 0.683 },
  { id: 'fira', label: 'Fira Math', hint: 'sans-serif, Fira Sans', xHeight: 0.527, capHeight: 0.689 },
  // (OverLyX's conversion of Anodyne's MATH table: scripts/build-mathjax-font.py)
  { id: 'anodyne', label: 'Anodyne', hint: 'sans-serif, Anodyne: OverLyX’s own (Noto Sans Math’s design)', xHeight: 0.536, capHeight: 0.714 },
  // (OverLyX's conversion of Lete Sans Math 0.63: Panacea's formulas, in the editor as in the PDF — core xfont.ts)
  { id: 'letesans', label: 'Lete Sans Math', hint: 'sans-serif, Lato’s design: Panacea’s formulas', xHeight: 0.506, capHeight: 0.716 },
  // (New Computer Modern with sans-serif letters: editor/lyxmath/mathfonts.ts; beamer slides draw their formulas so)
  { id: 'beamer', label: 'Beamer’s default', hint: 'Computer Modern’s symbols with sans-serif letters, as beamer sets formulas', xHeight: 0.442, capHeight: 0.683 },
];

/** Faces that were renamed: a preference saved under the old id keeps its face. */
const FORMER_FACES: Record<string, string> = { noto: 'fira', sans: 'fira', palatino: 'pagella' };

/** The math fonts of before MathJax (KaTeX with stand-in faces, 26 Sep 2026): a saved preference gets the closest one. */
const FORMER_MATH_FONTS: Record<string, string> = {
  cm: 'tex', lm: 'modern', 'newcm-book': 'newcm', xits: 'stix2', libertinus: 'stix2', garamond: 'pagella', xcharter: 'schola',
  erewhon: 'stix2', kp: 'pagella', 'kp-light': 'pagella', 'kp-sans': 'fira', concrete: 'euler', oldstandard: 'modern', neohellenic: 'newcm',
  plex: 'stix2', pl46: 'newcm', 'fira-text': 'fira', lete: 'fira', noto: 'fira', arsenal: 'fira', luciole: 'fira', pennstander: 'fira',
};

/** Settings ▸ Fonts ▸ Text font: a face, or the face closest to the document's roman font */
export const FOLLOW_DOCUMENT = 'document';

export interface DocumentFontSet {
  id: string;
  label: string;
  hint: string;
  /** LyX font names (lib/latexfonts); 'default' / 'auto' leave the choice to LaTeX or to the roman font */
  roman: string;
  sans: string;
  typewriter: string;
  math: string;
  /** \font_sf_scale for the sans font (percent) */
  sfScale?: number;
  /** the closest editor face */
  face: string;
}

export const DOCUMENT_FONT_SETS: DocumentFontSet[] = [
  { id: 'cm', label: 'Computer Modern', hint: 'LaTeX’s default', roman: 'default', sans: 'default', typewriter: 'default', math: 'auto', face: 'cm' },
  { id: 'lmodern', label: 'Latin Modern', hint: 'Computer Modern with complete accented letters', roman: 'lmodern', sans: 'default', typewriter: 'default', math: 'auto', face: 'cm' },
  { id: 'libertinus', label: 'Libertinus', hint: 'serif, sans and mono, with Libertinus Math', roman: 'libertinus', sans: 'default', typewriter: 'default', math: 'libertinusmath', face: 'libertinus' },
  { id: 'times', label: 'Times', hint: 'with Helvetica, Courier and newtx math', roman: 'times', sans: 'helvet', typewriter: 'courier', math: 'newtxmath', sfScale: 92, face: 'termes' },
  { id: 'palatino', label: 'Palatino', hint: 'with Palatino math (mathpazo)', roman: 'palatino', sans: 'default', typewriter: 'default', math: 'auto', face: 'pagella' },
  { id: 'charter', label: 'Charter', hint: 'with Charter math (Mathdesign)', roman: 'md-charter', sans: 'default', typewriter: 'default', math: 'auto', face: 'xcharter' },
  { id: 'utopia', label: 'Utopia', hint: 'with Fourier math', roman: 'utopia', sans: 'default', typewriter: 'default', math: 'auto', face: 'erewhon' },
  { id: 'crimson', label: 'Crimson Pro', hint: 'with newtx math in Cochineal’s style', roman: 'CrimsonPro', sans: 'default', typewriter: 'default', math: 'cochineal-ntxm', face: 'crimson' },
];

/** Other LyX roman fonts (and non-TeX font names), mapped to the closest editor face. */
const ROMAN_FACES: Record<string, string> = {
  cmr: 'cm', lmodern: 'cm', lmr: 'cm', ae: 'cm', 'latin modern roman': 'cm', 'cmu serif': 'cm', 'new computer modern': 'newcm', newcomputermodern: 'newcm',
  libertine: 'libertinus', 'libertine-full': 'libertinus', 'libertinus-full': 'libertinus', 'libertinus serif': 'libertinus', 'linux libertine o': 'libertinus', 'linux libertine': 'libertinus',
  'stix two text': 'stix', stix2: 'stix', 'stix two': 'stix', xits: 'xits',
  times: 'termes', ptm: 'termes', mathptm: 'termes', tgtermes: 'termes', 'tex gyre termes': 'termes', 'times new roman': 'termes', 'nimbus roman': 'termes', tinos: 'termes',
  palatino: 'pagella', ppl: 'pagella', pplj: 'pagella', mathpple: 'pagella', tgpagella: 'pagella', 'tex gyre pagella': 'pagella', 'palatino linotype': 'pagella', p052: 'pagella',
  bookman: 'bonum', pbk: 'bonum', tgbonum: 'bonum', 'tex gyre bonum': 'bonum', newcent: 'schola', pnc: 'schola', tgschola: 'schola', 'tex gyre schola': 'schola', 'century schoolbook': 'schola',
  dejavuserif: 'dejavu', 'dejavu serif': 'dejavu', dejavuserifcondensed: 'dejavu',
  'fira sans': 'fira', 'new computer modern 10': 'newcm', 'latin modern': 'cm', anodyne: 'anodyne',
  charter: 'xcharter', xcharter: 'xcharter', 'md-charter': 'xcharter', mdbch: 'xcharter', 'bitstream charter': 'xcharter', 'charis sil': 'charis',
  utopia: 'erewhon', futs: 'erewhon', futj: 'erewhon', 'md-utopia': 'erewhon', mdput: 'erewhon', erewhon: 'erewhon', heuristica: 'erewhon',
  cochineal: 'crimson', crimson: 'crimson', crimsonpro: 'crimson', crimsonpromedium: 'crimson', crimsonprolight: 'crimson', 'crimson pro': 'crimson', 'crimson text': 'crimson',
  garamondx: 'garamond', 'md-garamond': 'garamond', ugm: 'garamond', mdugm: 'garamond', 'eb garamond': 'garamond', ebgaramond: 'garamond',
  kpfonts: 'kp', 'kp roman': 'kp', ccfonts: 'concrete', 'cmu concrete': 'concrete', oldstandard: 'oldstandard', 'old standard': 'oldstandard',
  'gfs neohellenic': 'neohellenic', ibmplexserif: 'plex', 'ibm plex serif': 'plex',
};

/**
 * A font a document names that the editor does not carry — a Google font, which the server fetches
 * and serves (server googlefonts.ts; fonts/googlefont.ts loads it): `gf:<family>`, drawn in that
 * family, Computer Modern while it loads (or where it is no Google font).
 */
export const GOOGLE_FACE = 'gf:';

export function editorFace(id: string): EditorFace {
  // (`gf:Inter|wdth=90|+onum`: the family, its axes and features drawn by the text styles — editor/paragraphsep.ts)
  if (id.startsWith(GOOGLE_FACE)) {
    const name = id.slice(GOOGLE_FACE.length).split('|')[0];
    // (Panacea's formulas are Lete Sans Math, in the PDF too: core xfont.ts OLXFONT_DEF)
    if (isXfont(name)) return { id, label: name, hint: 'every script', text: `${JSON.stringify(name)}, ${CM}`, math: 'letesans', xHeight: 0.51 };
    return { id, label: name, hint: 'Google Fonts', text: `${JSON.stringify(name)}, ${CM}`, math: 'newcm', xHeight: 0.47 };
  }
  id = FORMER_FACES[id] ?? id;
  return EDITOR_FACES.find(f => f.id === id) ?? EDITOR_FACES[0];
}

export function mathFont(id: string): MathFont {
  id = FORMER_MATH_FONTS[id] ?? id;
  return MATH_FONTS.find(f => f.id === id) ?? MATH_FONTS[0];
}

/** The math font shown for a Math font preference with a text face. */
export function resolvedMathFont(pref: string, face: string): MathFont {
  return mathFont(pref === MATCH_TEXT ? editorFace(face).math : pref);
}

/**
 * The size of formulas relative to the text: the text's own beside the math font made for the face,
 * as in the PDF (MathJax's x-height for New Computer Modern, 0.442, is not its glyphs' 0.431); beside
 * another math font, its x-height the text's. Was 1.1 times that, KaTeX's habit beside CMU Serif.
 */
export function mathScale(face: EditorFace, math: MathFont): number {
  if (face.math === math.id) return 1;
  return Math.round(face.xHeight / math.xHeight * 1000) / 1000;
}

/** The quoted values of a font header line: `"libertinus" "default"` → ['libertinus', 'default']. */
export function fontValues(value: string): string[] {
  const out: string[] = [];
  for (const m of value.matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2]);
  return out;
}

function headerValue(headerLines: string[], key: string): string {
  return headerLines.find(l => l.startsWith('\\' + key + ' '))?.slice(key.length + 2) ?? '';
}

/** the editor face drawn for a font name (a markdown document's front matter: mainfont, headings' font), or null */
export function faceForFontName(name: string): EditorFace | null {
  const id = ROMAN_FACES[name.trim().toLowerCase()];
  return id ? editorFace(id) : null;
}

/**
 * The editor face closest to a document's roman font: its font set's face, else a known relative,
 * else Computer Modern. With non-TeX fonts (fontspec) the system font name counts.
 */
export function documentFace(headerLines: string[]): string {
  const [tex = 'default', nonTex = 'default'] = fontValues(headerValue(headerLines, 'font_roman'));
  const nonTexFonts = headerValue(headerLines, 'use_non_tex_fonts') === 'true';
  const name = nonTexFonts ? nonTex : tex;
  const set = DOCUMENT_FONT_SETS.find(s => s.roman === name);
  // a font by name the editor does not carry: the Google font of that name, if it is one
  return set?.face ?? ROMAN_FACES[name.toLowerCase()] ?? (nonTexFonts && name !== 'default' && /^[A-Za-z0-9][A-Za-z0-9 ]{0,59}$/.test(name) ? GOOGLE_FACE + name : DEFAULT_EDITOR_FACE);
}

/** The font set a document's settings amount to, or undefined when they are something else. */
export function matchFontSet(values: { font_roman: string; font_sans: string; font_typewriter: string; font_math: string }): DocumentFontSet | undefined {
  const first = (v: string, dflt: string) => fontValues(v)[0] || dflt;
  const rm = first(values.font_roman, 'default'), sf = first(values.font_sans, 'default'), tt = first(values.font_typewriter, 'default'), math = first(values.font_math, 'auto');
  return DOCUMENT_FONT_SETS.find(s => s.roman === rm && s.sans === sf && s.typewriter === tt && s.math === math);
}

/** The header values for a font set; the second (non-TeX) name of each value is kept. */
export function fontSetValues(set: DocumentFontSet, current: { font_roman: string; font_sans: string; font_typewriter: string; font_math: string; font_sf_scale: string }): Record<string, string> {
  const pair = (tex: string, cur: string, dflt: string) => `"${tex}" "${fontValues(cur)[1] ?? dflt}"`;
  const [, sfNonTex = '100'] = fontValues(current.font_sf_scale);
  return {
    font_roman: pair(set.roman, current.font_roman, 'default'),
    font_sans: pair(set.sans, current.font_sans, 'default'),
    font_typewriter: pair(set.typewriter, current.font_typewriter, 'default'),
    font_math: pair(set.math, current.font_math, 'auto'),
    font_sf_scale: `${set.sfScale ?? 100} ${sfNonTex}`,
  };
}
