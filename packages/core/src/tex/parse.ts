/**
 * LaTeX → document model (the LyX-shaped AST of lyx/ast.ts), driven by the document class:
 * commands and environments declared by the class's layout files (sections, lists, theorems,
 * footnotes, captions, character styles, ...) become paragraphs with layouts and insets, the
 * common LaTeX vocabulary (fonts, math, references, citations, graphics, floats, tables, spaces,
 * change tracking, notes) is mapped to LyX's insets, and everything the model has no place for is
 * kept verbatim in ERT insets — so any file parses, nothing is dropped, and the writer (tex/write.ts)
 * reproduces the LaTeX the parser understood.
 */
import { join } from 'node:path';
import type {
  Change, FontState, Inset, Item, LeafInset, LyxDocument, Paragraph, ParagraphParams, TextInset,
} from '../lyx/ast.ts';
import { lyxAuthorId, quote, headerBlock, headerValue } from '../lyx/ast.ts';
import { DEFAULT_LAYOUT_DIR, PACKAGE_INSETS, loadDocumentClass, applyDocumentTheorems, textclassForLatexClass, type DocumentClass, type InsetLayout, type LayoutStyle } from '../latex/layouts.ts';
import { loadUnicodeSymbols, type UnicodeDB } from '../latex/unicode.ts';
import { loadLanguages, type LanguageDB } from '../latex/languages.ts';
import { Scanner, groupEnd, optionalHoldsParagraphs, type Tok } from './scanner.ts';
import { extractInkData } from '../ink.ts';
import { parseFace, faceValue } from '../fontface.ts';
import { makeHeaderLines, preambleFacts, splitDocument, type PreambleFacts } from './preamble.ts';
import { parseTabular } from './table.ts';
import { PAGE_LAYOUT, GROUP_LAYOUT, PAGE_PROPS_INSET, NOTES_INSET } from '../layout/model.ts';

export interface ParseTexOptions {
  layoutDir?: string;
  /** directories searched first for layout files (the project directory) */
  localDirs?: string[];
  /** header lines of the master document (for a child document / fragment) */
  masterHeader?: string[];
  /** read a file relative to the document (\input'ed preamble files: package detection) */
  readFile?: (name: string) => string | undefined;
}

export interface ParseTexResult {
  doc: LyxDocument;
  warnings: string[];
  /** true when the file has no \begin{document} (a child document / fragment) */
  fragment: boolean;
  /**
   * Where every body paragraph came from: the character range of the text (after the
   * normalisation parseTex applies — no byte order mark, \n line ends), from the first token the
   * writer would write for it to where it ended; null for a paragraph the parser made up (and all
   * of them when the body is not one slice of the text). What saving keeps unchanged paragraphs'
   * own LaTeX by (tex/preserve.ts).
   */
  sources: ({ start: number; end: number } | null)[];
  /** the body's range in the normalised text (\begin{document} … \end{document} exclusive), null when unknown */
  bodyRange: { start: number; end: number } | null;
}

/* ------------------------------------------------------------ tables */

const MATH_ENVS = new Set([
  'equation', 'equation*', 'align', 'align*', 'alignat', 'alignat*', 'flalign', 'flalign*', 'gather', 'gather*', 'multline', 'multline*',
  'eqnarray', 'eqnarray*', 'xalignat', 'xalignat*', 'xxalignat', 'displaymath', 'math',
]);
/** environments whose content is not LaTeX text: kept verbatim */
const RAW_ENVS = new Set([
  'verbatim', 'verbatim*', 'lstlisting', 'minted', 'Verbatim', 'BVerbatim', 'LVerbatim', 'alltt', 'filecontents', 'filecontents*',
  'tikzpicture', 'tikzcd', 'pgfpicture', 'algorithmic', 'algorithmic*', 'lstlisting*', 'comment*', 'asy', 'luacode', 'luacode*', 'pycode', 'sagesilent',
]);
/**
 * A group that starts with a size declaration ({\small …}) is text in that size, not an argument of
 * the unknown command or environment before it: what the writer writes after raw LaTeX.
 */
function sizeGroup(s: string, pos: number): boolean {
  return /^\{\s*\\(tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|fontsize)(?![A-Za-z])/.test(s.slice(pos, pos + 20));
}

/** commands whose first brace arguments are no text (sizes, colours, angles): kept raw with the command */
const RAW_LEADING_ARGS: Record<string, number> = {
  resizebox: 2, 'resizebox*': 2, scalebox: 1, rotatebox: 1, colorbox: 1, fcolorbox: 2, textcolor: 1, raisebox: 1,
  adjustbox: 1, hyperlink: 1, hypertarget: 1, olfont: 1,
};
/** raw environments whose content is LaTeX code (they may nest), not verbatim text */
const CODE_ENVS = new Set(['tikzpicture', 'tikzcd', 'pgfpicture', 'algorithmic', 'algorithmic*']);
const TABULAR_ENVS = new Set(['tabular', 'tabular*', 'tabularx', 'longtable', 'xltabular']);
const ALIGN_ENVS: Record<string, string> = { center: 'center', flushleft: 'left', flushright: 'right', centering: 'center', raggedright: 'left', raggedleft: 'right' };
/** commands whose arguments are LaTeX code, not text: taken verbatim into one ERT */
const RAW_ARG_CMDS = new Set([
  'setlength', 'addtolength', 'setcounter', 'addtocounter', 'newcounter', 'stepcounter', 'refstepcounter', 'definecolor', 'colorlet', 'pgfplotsset',
  'tikzset', 'lstset', 'hypersetup', 'newtheorem', 'newtheorem*', 'theoremstyle', 'usepackage', 'RequirePackage', 'setstretch', 'linespread',
  'geometry', 'captionsetup', 'floatname', 'numberwithin', 'pagestyle', 'thispagestyle', 'graphicspath', 'DeclareGraphicsExtensions', 'let',
  'newlength', 'setboolean', 'newboolean', 'newif', 'usetikzlibrary', 'DeclareMathOperator', 'DeclareMathOperator*', 'DeclarePairedDelimiter',
  'newenvironment', 'renewenvironment', 'newfloat', 'floatstyle', 'restylefloat', 'floatplacement', 'sisetup', 'DeclareSIUnit', 'bibliographystyle*',
  'setmainfont', 'setsansfont', 'setmonofont', 'fontsize', 'newsavebox', 'sbox', 'savebox', 'label*', 'clearpage*', 'vspace**', 'renewcommand*',
  'providecommand*', 'newcommand*', 'input*', 'xdef', 'edef', 'gdef', 'expandafter', 'csname', 'makeatletter', 'makeatother', 'AtBeginDocument',
  'AtEndDocument', 'addcontentsline', 'markboth', 'markright', 'lhead', 'rhead', 'chead', 'lfoot', 'rfoot', 'cfoot', 'fancyhead', 'fancyfoot',
  'DeclareRobustCommand', 'DeclareTextCommand', 'newrefformat', 'crefname', 'Crefname', 'creflabelformat', 'labelformat',
]);
const FONT_CMDS: Record<string, Partial<FontState>> = {
  textbf: { series: 'bold' }, textmd: { series: 'medium' }, emph: { emph: 'on' }, textit: { shape: 'italic' }, textsl: { shape: 'slanted' },
  textsc: { shape: 'smallcaps' }, textup: { shape: 'up' }, texttt: { family: 'typewriter' }, textsf: { family: 'sans' }, textrm: { family: 'roman' },
  textnormal: { family: 'default', series: 'default', shape: 'default' },
  underline: { bar: 'under' }, uline: { bar: 'under' }, uuline: { uuline: 'on' }, uwave: { uwave: 'on' }, sout: { strikeout: 'on' }, xout: { xout: 'on' },
  noun: { noun: 'on' },
};
const FONT_DECLS: Record<string, Partial<FontState>> = {
  bfseries: { series: 'bold' }, mdseries: { series: 'medium' }, itshape: { shape: 'italic' }, slshape: { shape: 'slanted' }, scshape: { shape: 'smallcaps' },
  upshape: { shape: 'up' }, ttfamily: { family: 'typewriter' }, sffamily: { family: 'sans' }, rmfamily: { family: 'roman' }, em: { emph: 'toggle' },
  normalfont: { family: 'default', series: 'default', shape: 'default' }, bf: { series: 'bold' }, it: { shape: 'italic' }, tt: { family: 'typewriter' },
  sc: { shape: 'smallcaps' }, sl: { shape: 'slanted' }, rm: { family: 'roman' }, sf: { family: 'sans' },
};
const SIZE_DECLS: Record<string, string> = {
  tiny: 'tiny', scriptsize: 'scriptsize', footnotesize: 'footnotesize', small: 'small', normalsize: 'normal', large: 'large', Large: 'larger',
  LARGE: 'largest', huge: 'huge', Huge: 'giant',
};
const SPACE_CMDS: Record<string, string> = {
  ',': '\\thinspace{}', ';': '\\thickspace{}', ':': '\\medspace{}', '!': '\\negthinspace{}', ' ': '\\space{}',
  thinspace: '\\thinspace{}', medspace: '\\medspace{}', thickspace: '\\thickspace{}', negthinspace: '\\negthinspace{}', negmedspace: '\\negmedspace{}',
  negthickspace: '\\negthickspace{}', quad: '\\quad{}', qquad: '\\qquad{}', enspace: '\\enspace{}', enskip: '\\enskip{}', hfill: '\\hfill{}',
  dotfill: '\\dotfill{}', hrulefill: '\\hrulefill{}', leftarrowfill: '\\leftarrowfill{}', rightarrowfill: '\\rightarrowfill{}',
  upbracefill: '\\upbracefill{}', downbracefill: '\\downbracefill{}', nobreakspace: '\\nobreakspace{}', textvisiblespace: '\\textvisiblespace{}',
  newblock: '\\newblock{}',
};
const SPECIAL_CMDS: Record<string, string> = {
  ldots: 'ldots', dots: 'ldots', LyX: 'LyX', TeX: 'TeX', LaTeX: 'LaTeX', LaTeXe: 'LaTeX2e', slash: 'breakableslash',
  LyXZeroWidthSpace: 'allowbreak', lyxarrow: 'menuseparator', '-': 'softhyphen',
};
const CITE_CMDS = new Set([
  'cite', 'citet', 'citep', 'citealt', 'citealp', 'citeauthor', 'citeyear', 'citeyearpar', 'nocite', 'Citet', 'Citep', 'Citealt', 'Citealp', 'Citeauthor',
  'Cite', 'citetitle', 'fullcite', 'footcite', 'footcitetext', 'autocite', 'Autocite', 'textcite', 'Textcite', 'parencite', 'Parencite', 'supercite',
  'smartcite', 'Smartcite', 'citedate', 'citeurl', 'citenum',
]);
/** packages with their own author–year citation commands (\citeauthor, \citeyear) other than natbib */
const OWN_CITE_PACKAGES = ['apacite', 'harvard', 'chicago', 'achicago', 'jurabib', 'authordate1-4', 'astron', 'named'];
/**
 * The body cites with natbib's commands: the document has natbib although no package in reach says
 * so — its class or a style file the reader cannot see loads it (a conference's .sty kept outside
 * the project). With the basic engine the writer would write each of them as \cite. \citeauthor and
 * \citeyear are also the commands of other author–year packages: loaded, those say nothing.
 */
function usesNatbib(body: string, packages: Set<string>): boolean {
  if (/\\[Cc]ite[tp]\*?(?![A-Za-z@])/.test(body)) return true;
  if (OWN_CITE_PACKAGES.some(p => packages.has(p))) return false;
  return /\\(?:[Cc]ite(?:alt|alp|author|fullauthor)|citeyear(?:par)?|citenum|citetext)\*?(?![A-Za-z@])/.test(body);
}
const REF_CMDS = new Set(['ref','eqref', 'pageref', 'vref', 'vpageref', 'nameref', 'cref', 'Cref', 'labelcref', 'autoref', 'prettyref', 'cpageref', 'Cpageref']);
/** refstyle-like \Xref commands (X = label prefix) */
const REFSTYLE_PREFIXES = new Set(['sec', 'subsec', 'fig', 'tab', 'eq', 'thm', 'lem', 'cor', 'prop', 'def', 'alg', 'chap', 'app', 'enu', 'fn', 'lst', 'par']);
const ACCENTS = new Set(['"', "'", '`', '^', '~', '=', '.', 'u', 'v', 'H', 't', 'c', 'd', 'b', 'k', 'r']);
const NEWPAGE_CMDS: Record<string, string> = { newpage: 'newpage', pagebreak: 'pagebreak', clearpage: 'clearpage', cleardoublepage: 'cleardoublepage', nopagebreak: 'nopagebreak' };
const VSPACE_CMDS: Record<string, string> = { smallskip: 'smallskip', medskip: 'medskip', bigskip: 'bigskip', vfill: 'vfill' };
const CHAR_CMDS: Record<string, string> = {
  '{': '{', '}': '}', '$': '$', '&': '&', '%': '%', '#': '#', '_': '_', textbackslash: '\\', textasciitilde: '~', textasciicircum: '^',
  textquotedbl: '"', textless: '<', textgreater: '>', textbar: '|', textunderscore: '_', textbraceleft: '{', textbraceright: '}', textdollar: '$',
  textcompwordmark: '\u200c',
};
/** quote commands → the character they print; the inset (style/side/level) follows the document's quote style */
const QUOTE_CMDS: Record<string, number> = {
  textquotedblleft: 0x201c, textquotedblright: 0x201d, textquoteleft: 0x2018, textquoteright: 0x2019, glqq: 0x201e, grqq: 0x201c, glq: 0x201a, grq: 0x2018,
  flqq: 0x00ab, frqq: 0x00bb, flq: 0x2039, frq: 0x203a, quotedblbase: 0x201e, quotesinglbase: 0x201a, guillemotleft: 0x00ab, guillemotright: 0x00bb,
  guilsinglleft: 0x2039, guilsinglright: 0x203a,
};
/** [left double, right double, left single, right single] per LyX quote style (InsetQuotes) */
const QUOTE_STYLES: Record<string, [number, number, number, number]> = {
  e: [0x201c, 0x201d, 0x2018, 0x2019], s: [0x201d, 0x201d, 0x2019, 0x2019], g: [0x201e, 0x201c, 0x201a, 0x2018], p: [0x201e, 0x201d, 0x201a, 0x2019],
  c: [0x00ab, 0x00bb, 0x2039, 0x203a], a: [0x00bb, 0x00ab, 0x203a, 0x2039], q: [0x0022, 0x0022, 0x0027, 0x0027], b: [0x2018, 0x2019, 0x201c, 0x201d],
  w: [0x00bb, 0x00bb, 0x2019, 0x2019], f: [0x00ab, 0x00bb, 0x201c, 0x201d], i: [0x00ab, 0x00bb, 0x00ab, 0x00bb], r: [0x00ab, 0x00bb, 0x201e, 0x201c],
  k: [0x300c, 0x300d, 0x300e, 0x300f], j: [0x300a, 0x300b, 0x3008, 0x3009], h: [0x201e, 0x201d, 0x00bb, 0x00ab],
};

/* ------------------------------------------------------------ state */

interface State { font: FontState; change?: Change }

interface TextCtx {
  pars: Paragraph[];
  /** layout and depth of the next paragraph */
  layout: string;
  depth: number;
  /** depth of an environment started here */
  nestDepth: number;
  /** layout of the enclosing environment, null outside environments */
  envLayout: string | null;
  /** the enclosing item environment (\item starts a new paragraph) */
  itemStyle: LayoutStyle | null;
  cur: Paragraph | null;
  /** a command layout just ended; an immediately following tracked break still belongs to it */
  endedCommand?: Paragraph;
  align: string | null;
  noindent: boolean;
  appendix: boolean;
  owner: 'main' | 'float' | 'inset' | 'cell';
  float?: TextInset;
  /** the default layout of this text ('Standard' or 'Plain Layout') */
  base: string;
  /** "[" written as raw LaTeX after an unknown command, not closed yet */
  openBrackets: number;
  /** the next blank is dropped (after an inset the writer puts on its own line) */
  skipSpace: boolean;
  /** index in `pars` of the enclosing environment's first paragraph */
  envStart?: number;
  /**
   * Inside how many constructs kept as raw LaTeX around parsed content (an environment OverLyX does
   * not know, an unknown command's argument): an alignment declared there stays raw LaTeX too — as
   * a paragraph's alignment it would be written as \begin{center} … \end{center} around paragraphs
   * the construct's \begin and \end are in, splitting it.
   */
  rawDepth: number;
}

/**
 * bracket: the text of an optional argument, which the first `]` outside braces closes (as in TeX);
 * rawArg: inside an unknown command's argument, where braces are the command's syntax (key={a, b})
 */
interface Stop { close?: boolean; env?: string; item?: boolean; cell?: boolean; itemStart?: number; endgroup?: boolean; bracket?: boolean; rawArg?: boolean }
type StopReason = 'eof' | 'close' | 'end' | 'item' | 'amp' | 'newrow' | 'endgroup' | 'bracket';

const cloneState = (st: State): State => ({ font: { ...st.font }, change: st.change ? { ...st.change } : undefined });

function newCtx(base: string, owner: TextCtx['owner'] = 'inset'): TextCtx {
  return { pars: [], layout: base, depth: 0, nestDepth: 0, envLayout: null, itemStyle: null, cur: null, align: null, noindent: false, appendix: false, owner, base, openBrackets: 0, skipSpace: false, rawDepth: 0 };
}

/** asctime(gmtime(t)) → unix seconds ("Tue Aug 26 14:03:00 2026"). */
/** \ensuremath{…} the writer makes of a typed arrow (editor/plugins/arrows.ts) → the character */
const ENSUREMATH_ARROWS: Record<string, string> = { '\\longrightarrow': '\u27f6', '\\longleftarrow': '\u27f5', '\\leftrightarrow': '\u2194', '\\longleftrightarrow': '\u27f7' };

export function parseAsctime(s: string): number {
  const m = /^\s*(?:\w{3})\s+(\w{3})\s+(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})\s+(\d{4})\s*$/.exec(s);
  if (!m) { const n = Number(s); if (Number.isFinite(n)) return n; const d = Date.parse(s); return Number.isNaN(d) ? 0 : Math.floor(d / 1000); }
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const mon = months.indexOf(m[1]);
  return Math.floor(Date.UTC(Number(m[6]), mon < 0 ? 0 : mon, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])) / 1000);
}

/** "0.9\columnwidth" → "90col%", "3cm" → "3cm" (Length::asLatexString inverted). */
export function lyxLength(s: string): string {
  const t = s.trim();
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))\s*\\(textwidth|columnwidth|paperwidth|linewidth|textheight|paperheight|baselineskip)$/.exec(t);
  if (m) {
    const units: Record<string, string> = { textwidth: 'text%', columnwidth: 'col%', paperwidth: 'page%', linewidth: 'line%', textheight: 'theight%', paperheight: 'pheight%', baselineskip: 'baselineskip%' };
    const v = parseFloat(m[1]) * 100;
    return `${Number(v.toFixed(4))}${units[m[2]]}`;
  }
  const m2 = /^\\(textwidth|columnwidth|paperwidth|linewidth|textheight|paperheight)$/.exec(t);
  if (m2) return '100' + { textwidth: 'text%', columnwidth: 'col%', paperwidth: 'page%', linewidth: 'line%', textheight: 'theight%', paperheight: 'pheight%' }[m2[1]];
  return t;
}

/** Literal, unbraced TeX glue. Register expressions and other expandable forms stay raw. */
function readVSkip(s: Scanner): string | null {
  const number = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)[ \t]*`;
  const dimension = number + String.raw`(?:pt|pc|in|bp|cm|mm|dd|cc|sp|em|ex)(?![A-Za-z])`;
  const stretch = `(?:${dimension}|${number}fil{1,3}(?![A-Za-z]))`;
  const match = new RegExp(`^${dimension}(?:[ \\t]*plus[ \\t]*${stretch})?(?:[ \\t]*minus[ \\t]*${stretch})?`).exec(s.s.slice(s.pos));
  if (!match) return null;
  // Never take just the fixed part of glue whose stretch/shrink we cannot read.
  if (/^(?:\s|%[^\n]*(?:\n|$))*(?:plus|minus)/.test(s.s.slice(s.pos + match[0].length))) return null;
  s.pos += match[0].length;
  return match[0];
}

/* ------------------------------------------------------------ parser */

/** The header line of a note block (`%% @note`, `%% @comment collapsed`, …) as the scanner sees it (first `%` removed). */
const NOTE_HEADER = /^% @(note|comment|greyedout)(?:\s+(open|collapsed))?\s*$/;
/** the closer of a note block (`%% @end`); older files have none — a note then ends at the first line that is not `%% …` */
const NOTE_END = /^% @end\s*$/;

/** the 1-based line of the scanner's position within its text (for messages) */
function lineAt(s: Scanner): number {
  // (the newlines of a text are found once: counting from the start for every warning made a
  // document with many unknown environments quadratic — 40% of parsing an 850 kB paper)
  let nl = newlineCache.get(s);
  if (!nl) {
    nl = [];
    for (let i = s.s.indexOf('\n'); i >= 0; i = s.s.indexOf('\n', i + 1)) nl.push(i);
    newlineCache.set(s, nl);
  }
  let lo = 0, hi = nl.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (nl[m] < s.pos) lo = m + 1; else hi = m; }
  return lo + 1;
}
const newlineCache = new WeakMap<Scanner, number[]>();

/** nesting beyond this is kept as raw LaTeX (BodyParser.depth) */
const MAX_DEPTH = 200;

/** `\\fontsize{25}{30}` → "25pt" (leading 1.2 × the size), "25pt/33.5pt" otherwise; null for sizes that are no plain lengths */
function absoluteSize(size: string, skip: string): string | null {
  const num = (v: string) => { const m = /^\s*(\d+(?:\.\d+)?)\s*(pt)?\s*$/.exec(v); return m ? Number(m[1]) : null; };
  const a = num(size), b = num(skip);
  if (a === null || b === null || a <= 0) return null;
  const f = (n: number) => String(Math.round(n * 100) / 100);
  return Math.abs(b - 1.2 * a) < 0.051 ? `${f(a)}pt` : `${f(a)}pt/${f(b)}pt`;
}

/** a frame holding OverLyX layout objects is a layout page */
const LAYOUT_OBJECT_RE = /\\(?:begin\{ol(?:box|group|raw)\}|ol(?:shape|image|page)(?![a-zA-Z]))/;
/** where the next layout object starts (at the beginning of a line) */
const LAYOUT_NEXT_RE = /\n[ \t]*\\(?:begin\{ol(?:box|group|raw)\}|ol(?:shape|image|page)(?![a-zA-Z])|note(?![a-zA-Z]))/g;

class BodyParser {
  warnings: string[] = [];
  /** Title declarations available to draw; the definitions stay in the user's preamble. */
  hasPreambleTitle = false;
  /** lines of the file before the body text (so warnings name the file's line) */
  lineBase = 0;
  /** preamble material found in the body (agents type it there): collected, re-homed by parseTex */
  absorbPreamble = false;
  absorbedPreamble: string[] = [];
  authors = new Map<number, { name: string; email: string }>();
  private cmdStyles = new Map<string, LayoutStyle[]>();
  private envStyles = new Map<string, LayoutStyle>();
  private cmdInsets = new Map<string, InsetLayout>();
  private cmdInsetParams = new Map<string, InsetLayout[]>();
  private envInsets = new Map<string, InsetLayout>();
  private unicodeRev = new Map<string, string>();
  private babelToLang = new Map<string, string>();
  private pendingBibStyle = '';
  private pendingNociteAll = false;
  /** where a \bibliographystyle / \nocite{*} of the body began: the writer writes them with the bibliography (sources) */
  private bibStart: number | null = null;
  /** read a file relative to the document (sketch SVGs; set from ParseTexOptions.readFile) */
  readFile?: (name: string) => string | undefined;
  /**
   * Where each body paragraph lies in the body text (ParseTexResult.sources): its start is the
   * first token of what the writer writes as the paragraph — a \noindent, a \begin{center}, the
   * \section or \item, else its first character — but not the \begin of the environment around
   * it, which the writer writes outside the paragraph too; its end is where it was closed.
   */
  readonly starts = new Map<Paragraph, number>();
  readonly ends = new Map<Paragraph, number>();
  /** the body's scanner and text context (only their top-level paragraphs have sources) */
  private main: Scanner | null = null;
  private root: TextCtx | null = null;
  /** start of the latest token the body's scanner gave a parse loop */
  private tokStart = 0;
  /** the heading whose title is being read (\section{…}), and whether inside an alignment there */
  private titlePar: Paragraph | null = null;
  private inTitleAlign = false;
  /** where the body's scanner was when something was last put into a top-level paragraph */
  private lastPush = 0;
  /** start of the first token since the last top-level paragraph ended (null: none yet) */
  private pendingStart: number | null = null;
  private envStack: string[] = [];
  /** where the last environment layout ended (a separator goes between two of the same style) */
  private lastEnvEnd: { src: string; pos: number } | null = null;
  private quoteStyle: string;

  constructor(readonly dc: DocumentClass, unicode: UnicodeDB, langs: LanguageDB, readonly facts: PreambleFacts, private readonly settings: { language: string; quotes: string }) {
    for (const [, s] of dc.styles) {
      if (s.obsoletedBy || !s.latexName || s.latexName === 'dummy') continue;
      if (s.latexType === 'Command') { const list = this.cmdStyles.get(s.latexName) ?? []; list.push(s); this.cmdStyles.set(s.latexName, list); }
      else if (s.latexType !== 'Paragraph') { if (!this.envStyles.has(s.latexName)) this.envStyles.set(s.latexName, s); }
    }
    for (const [, il] of dc.insetLayouts) {
      if (il.obsoletedBy || !il.latexName) continue;
      // (an inset for a package's commands: not where the document defines the command itself — the package's .sty in the project defining it is the package)
      if (PACKAGE_INSETS.has(il.name) && facts.ownDefined.has(il.latexName)) continue;
      const map = il.latexType === 'command' ? this.cmdInsets : il.latexType === 'environment' ? this.envInsets : null;
      if (map && !map.has(il.latexName)) map.set(il.latexName, il);
      // beamer's \mode<article> / \mode<presentation>: one command, told apart by the parameter that follows
      if (il.latexType === 'command' && il.latexParam) { const l = this.cmdInsetParams.get(il.latexName) ?? []; l.push(il); this.cmdInsetParams.set(il.latexName, l); }
    }
    for (const [code, sym] of unicode) {
      if (!sym.textCommand || sym.combining) continue;
      const key = sym.textCommand.replace(/\{\}$/, '');
      if (!this.unicodeRev.has(key)) this.unicodeRev.set(key, String.fromCodePoint(code));
    }
    for (const [name, l] of langs) if (l.babel && !this.babelToLang.has(l.babel)) this.babelToLang.set(l.babel, name);
    const styleChar: Record<string, string> = { english: 'e', swedish: 's', german: 'g', polish: 'p', swiss: 'c', danish: 'a', plain: 'q', british: 'b', swedishg: 'w', french: 'f', frenchin: 'i', russian: 'r', cjk: 'k', cjkangle: 'j', hungarian: 'h' };
    this.quoteStyle = styleChar[settings.quotes] ?? 'e';
  }

  /** The Quotes inset for a quotation mark character in the document's quote style. */
  private quoteInset(code: number): Inset {
    const table = QUOTE_STYLES[this.quoteStyle] ?? QUOTE_STYLES.e;
    let idx = table.indexOf(code);
    let style = this.quoteStyle;
    if (idx < 0) {
      // not a quote of this style: the first style that has it
      for (const [st, t] of Object.entries(QUOTE_STYLES)) { const i = t.indexOf(code); if (i >= 0) { idx = i; style = st; break; } }
    }
    if (idx < 0) { idx = 0; style = 'e'; }
    return { type: 'Leaf', name: 'Quotes', arg: style + (idx % 2 === 0 ? 'l' : 'r') + (idx < 2 ? 'd' : 's'), params: [] };
  }

  /** A title-block paragraph (Title, Author, Date, ...) parsed so far — what \maketitle is regenerated from. */
  private hasTitlePar(ctx: TextCtx): boolean {
    return ctx.pars.some(p => this.dc.styles.get(p.layout)?.inTitle === true);
  }

  private makeTitle(ctx: TextCtx, st: State, name: string): void {
    if (!this.hasTitlePar(ctx)) {
      if (name === 'maketitle' && this.hasPreambleTitle && ctx === this.root && !ctx.rawDepth && this.dc.latexName !== 'beamer' && !this.facts.defined.has(name)) {
        this.endPar(ctx);
        this.startsHere(ctx);
        this.pushInset(ctx, st, { type: 'Leaf', name: 'Title', arg: name, params: [] });
      } else this.pushERT(ctx, st, '\\' + name);
    }
    this.endPar(ctx);
  }

  authorId(name: string): number {
    const id = lyxAuthorId(name, '');
    if (!this.authors.has(id)) this.authors.set(id, { name, email: '' });
    return id;
  }

  /* ---------------------------------------------------------- paragraphs */

  private ensurePar(ctx: TextCtx): Paragraph {
    // (something is put into the paragraph: what the body's scanner read so far is part of it)
    if (ctx === this.root && this.main) this.lastPush = this.main.pos;
    if (ctx.cur) return ctx.cur;
    ctx.endedCommand = undefined;
    const p: Paragraph = { layout: ctx.layout, depth: ctx.depth, params: {}, items: [] };
    if (ctx.align) p.params.align = ctx.align;
    if (ctx.noindent) { p.params.noindent = true; ctx.noindent = false; }
    if (ctx.appendix) { p.params.start_of_appendix = true; ctx.appendix = false; }
    ctx.pars.push(p);
    ctx.cur = p;
    this.noteStart(ctx, p);
    return p;
  }

  private newPar(ctx: TextCtx, layout: string, depth: number, params: ParagraphParams = {}): Paragraph {
    this.endPar(ctx);
    const p: Paragraph = { layout, depth, params: { ...params }, items: [] };
    if (ctx.align && !p.params.align) p.params.align = ctx.align;
    if (ctx.noindent) { p.params.noindent = true; ctx.noindent = false; }
    if (ctx.appendix) { p.params.start_of_appendix = true; ctx.appendix = false; }
    ctx.pars.push(p);
    ctx.cur = p;
    this.noteStart(ctx, p);
    return p;
  }

  /** A token of the body's scanner reached a parse loop: what a top-level paragraph's source starts with. */
  private noteToken(t: Tok): void {
    this.tokStart = t.start;
    if (this.pendingStart !== null || this.root?.cur) return;
    // blanks, closing braces, \end and \maketitle (written after the title block) belong to what came before
    if (t.kind === 'space' || t.kind === 'par' || t.kind === 'eof' || t.kind === 'close' || (t.kind === 'cs' && (t.value === 'end' || t.value === 'maketitle'))) return;
    this.pendingStart = t.start;
  }

  /** The token just read (\appendix, \begin{center}) is part of the next paragraph, which the writer writes it with (sources). */
  private startsHere(ctx: TextCtx): void {
    if (ctx === this.root && this.pendingStart === null) this.pendingStart = this.tokStart;
  }

  private noteBibStart(s: Scanner, t: Tok): void {
    if (s === this.main && this.bibStart === null) this.bibStart = t.start;
  }

  /** The bibliography's paragraph starts at its \bibliographystyle when that came first (sources). */
  private takeBibStart(ctx: TextCtx): void {
    if (ctx === this.root && this.bibStart !== null && (this.pendingStart === null || this.bibStart < this.pendingStart)) this.pendingStart = this.bibStart;
    this.bibStart = null;
  }

  private noteStart(ctx: TextCtx, p: Paragraph): void {
    if (ctx !== this.root) return;
    this.starts.set(p, this.pendingStart ?? this.tokStart);
    this.pendingStart = null;
  }

  private endPar(ctx: TextCtx): void {
    const p = ctx.cur;
    ctx.endedCommand = undefined;
    ctx.skipSpace = false;
    if (p && ctx === this.root) this.ends.set(p, Math.max(this.tokStart, this.lastPush));
    if (!p) return;
    // TeX ignores blanks at the end of a paragraph (a tracked change is kept)
    while (p.items.length) {
      const last = p.items[p.items.length - 1];
      if (last.kind !== 'text' || last.change) break;
      last.text = last.text.replace(/ +$/, '');
      if (last.text) break;
      p.items.pop();
    }
    ctx.cur = null;
  }

  private freeSpacing(ctx: TextCtx): boolean {
    const st = this.dc.styles.get(ctx.cur?.layout ?? ctx.layout);
    return !!st && st.freeSpacing && !st.passThru;
  }

  private pushText(ctx: TextCtx, st: State, text: string, keepBlank = false): void {
    if (!text) return;
    if (text === ' ' && !keepBlank) {
      // no blanks at the start of a paragraph, no double blanks (and no paragraph made of blanks),
      // none right after an inset the writer puts on a line of its own
      if (!ctx.cur) return;
      if (ctx.skipSpace) return;
      const last = ctx.cur.items[ctx.cur.items.length - 1];
      if (!last) return;
      if (last.kind === 'text' && this.endsBlank(last) && sameFont(last.font, st.font) && sameChange(last.change, st.change)) return;
    }
    ctx.skipSpace = false;
    const p = this.ensurePar(ctx);
    const last = p.items[p.items.length - 1];
    // Raw LaTeX that ends in a control word, then letters: what ended the word in the file (a
    // \centering, a \small — now the paragraph's alignment, a font) is not written there any more,
    // so the word gets the blank that ends it, or it would swallow the letters (\begingroupc)
    if (last && last.kind === 'inset' && last.inset.type === 'Text' && last.inset.name === 'ERT' && /^[A-Za-z]/.test(text) && sameFont(last.font, st.font) && sameChange(last.change, st.change)) {
      const pars = last.inset.paragraphs;
      const lp = pars[pars.length - 1];
      const lt = lp.items[lp.items.length - 1];
      if (lt && lt.kind === 'text' && /\\[A-Za-z]+$/.test(lt.text) && !/(^|[^\\])(\\\\)*\\\\[A-Za-z]+$/.test(lt.text)) appendErtText(lp, ' ');
    }
    if (last && last.kind === 'text' && sameFont(last.font, st.font) && sameChange(last.change, st.change)) {
      last.text += text;
      this.tail = { item: last, length: last.text.length, blank: text.endsWith(' ') };
      return;
    }
    const it: Item = { kind: 'text', text, font: { ...st.font } };
    if (st.change) it.change = { ...st.change };
    p.items.push(it);
    this.tail = { item: it, length: text.length, blank: text.endsWith(' ') };
  }

  /**
   * Whether a text item ends in a blank — known from the piece pushText appended last, without
   * reading the item's text: looking at the end of a string that grows by appending makes the
   * engine copy all of it every time, so a paragraph of n words took n² (6 s for 200 kB on one
   * line, a minute for 400 kB — on the server's only thread). Anything else that changed the item
   * since (its length differs) is answered from the text itself.
   */
  private endsBlank(it: Item & { kind: 'text' }): boolean {
    const t = this.tail;
    return t && t.item === it && t.length === it.text.length ? t.blank : it.text.endsWith(' ');
  }
  private tail: { item: Item; length: number; blank: boolean } | null = null;

  private pushInset(ctx: TextCtx, st: State, inset: Inset): void {
    const it: Item = { kind: 'inset', inset, font: { ...st.font } };
    if (st.change) it.change = { ...st.change };
    const p = this.ensurePar(ctx);
    if (ownLineBefore(inset)) {
      let last = p.items[p.items.length - 1];
      if (last && last.kind === 'text' && !last.change) { last.text = last.text.replace(/ +$/, ''); if (!last.text) p.items.pop(); }
      // a line break right before display math does nothing in LaTeX; the writer adds one itself
      // inside struck-out text
      last = p.items[p.items.length - 1];
      if (inset.type === 'Formula' && last && last.kind === 'inset' && last.inset.type === 'Leaf' && last.inset.name === 'Newline' && last.inset.arg === 'newline') p.items.pop();
    }
    p.items.push(it);
    ctx.skipSpace = ownLineAfter(inset);
  }

  private pushSpecial(ctx: TextCtx, st: State, arg: string): void {
    const it: Item = { kind: 'special', token: '\\SpecialChar', arg, font: { ...st.font } };
    if (st.change) it.change = { ...st.change };
    this.ensurePar(ctx).items.push(it);
    ctx.skipSpace = false;
  }

  /** Raw LaTeX: appended to a directly preceding ERT inset when possible. */
  private pushERT(ctx: TextCtx, st: State, text: string): void {
    if (!text) return;
    const p = this.ensurePar(ctx);
    ctx.skipSpace = false;
    const last = p.items[p.items.length - 1];
    if (last && last.kind === 'inset' && last.inset.type === 'Text' && last.inset.name === 'ERT' && sameFont(last.font, st.font) && sameChange(last.change, st.change)) {
      const pars = last.inset.paragraphs;
      const lp = pars[pars.length - 1];
      const line = this.ertLine(lp);
      if (line.comment) { appendErtLines(pars, text); return; }
      appendErtText(lp, text);
      if (text.includes('\n')) { const merged = ertText(pars); pars.splice(0, pars.length, ...ertParagraphs(merged)); }
      else this.ertTail = { par: lp, length: line.length + text.length, ...scanComment(text, line.escaped) };
      return;
    }
    this.pushInset(ctx, st, { type: 'Text', name: 'ERT', arg: '', params: [], status: 'collapsed', paragraphs: ertParagraphs(text) });
  }

  /**
   * The line a raw-LaTeX inset ends with: whether it holds a comment (what follows must start a
   * new line) and whether it ends in a backslash that takes the next character. Kept for the line
   * appended to last and carried on from the appended piece: scanning the whole line on every
   * append made a run of raw LaTeX (`\a\b\c…`, `^_^_…`) quadratic — 50 s for 80 kB.
   */
  private ertLine(lp: Paragraph): { length: number; comment: boolean; escaped: boolean } {
    const last = lp.items[lp.items.length - 1];
    const text = last && last.kind === 'text' ? last.text : '';
    const t = this.ertTail;
    if (t && t.par === lp && t.length === text.length) return t;
    this.ertTail = { par: lp, length: text.length, ...scanComment(text, false) };
    return this.ertTail;
  }
  private ertTail: { par: Paragraph; length: number; comment: boolean; escaped: boolean } | null = null;

  /* ---------------------------------------------------------- main loop */

  parseBody(text: string): Paragraph[] {
    const s = new Scanner(text);
    const ctx = newCtx('Standard', 'main');
    this.main = s;
    this.root = ctx;
    this.parseText(s, ctx, { font: {} }, {});
    this.endPar(ctx);
    return ctx.pars;
  }

  /**
   * How deep groups, environments and commands with arguments are nested where this is running.
   * Beyond MAX_DEPTH nothing is entered any more: a group, an environment or a command is kept as
   * the raw LaTeX it is (so the reader never runs out of stack on `{{{{…` — it threw there — and the
   * model is never deeper than the code reading it can follow). TeX itself gives up at 255 levels.
   */
  private depth = 0;

  private parseText(s: Scanner, ctx: TextCtx, st: State, stop: Stop): StopReason {
    this.depth++;
    try { return this.parseTokens(s, ctx, st, stop); } finally { this.depth--; }
  }

  private parseTokens(s: Scanner, ctx: TextCtx, st: State, stop: Stop): StopReason {
    for (;;) {
      const t = s.next();
      if (s === this.main) this.noteToken(t);
      if (this.depth >= MAX_DEPTH && this.keepRaw(s, ctx, st, t)) continue;
      switch (t.kind) {
        case 'eof': return 'eof';
        case 'par': this.endPar(ctx); continue;
        case 'space': this.pushText(ctx, st, ' '); continue;
        case 'text': {
          // (inside braces, which every reading of a group marks with `close`, a ] closes nothing)
          const at = this.handleText(ctx, st, t.value, !!stop.bracket && !stop.close);
          if (at < 0) continue;
          s.pos = t.start + at + 1;
          return 'bracket';
        }
        case 'open': {
          // a group right after raw LaTeX ending in ^ or _ is the script's argument: keep the
          // braces raw too, or "x_{J}^{r1}" comes back as the wrong "x_J^r1"
          const script = lastERTEndsWithScript(ctx);
          if (script) this.pushERT(ctx, st, '{');
          // a \centering (\raggedright, …) inside the group ends with it, as in TeX: {\centering … \par}
          // centres what it holds, not the rest of the document
          const align = ctx.align;
          const start = { par: ctx.cur, pars: ctx.pars.length, items: ctx.cur?.items.length ?? 0, tail: tailText(ctx.cur) };
          this.groupDepth++;
          const inner = cloneState(st);
          const r = this.parseText(s, ctx, inner, { ...stop, close: true, item: false, endgroup: false });
          this.groupDepth--;
          ctx.align = align;
          if (script) this.pushERT(ctx, st, '}');
          // (in an unknown command's argument every group keeps its braces, but one that declares a
          // font — {\small …}, whose braces the writer writes itself)
          else if (r === 'close') this.keepGroupOfRaw(ctx, st, start, !!stop.rawArg && sameFont(inner.font, st.font));
          if (r === 'close' || r === 'eof') continue;
          return r;   // \end / \item / cell separator inside a group: propagate
        }
        case 'close':
          if (stop.close) {
            // a group closed inside a top-level paragraph is part of it (the brace of \section{…})
            if (s === this.main && this.root?.cur) this.lastPush = s.pos;
            return 'close';
          }
          continue;   // a stray brace
        case 'math': this.handleMath(s, ctx, st); continue;
        case 'amp':
          if (stop.cell) return 'amp';
          this.pushERT(ctx, st, '&');
          continue;
        case 'tilde':
          // in a free-spacing layout (LyX-Code) the writer puts ~ for every blank: read it back as one
          if (this.freeSpacing(ctx)) { this.pushText(ctx, st, ' ', true); continue; }
          this.pushInset(ctx, st, { type: 'Leaf', name: 'space', arg: '~', params: [] });
          continue;
        case 'sup': case 'sub': case 'hash': this.pushERT(ctx, st, t.value); continue;
        case 'comment': this.handleComment(s, ctx, st, t); continue;
        case 'cs': {
          const r = this.handleCommand(s, ctx, st, t, stop);
          if (r) return r;
          continue;
        }
      }
    }
  }

  /**
   * At the nesting limit: a group, an environment, a command (with the groups after it) as raw
   * LaTeX, byte for byte. False for what ends or divides the level being read (`}`, \end, \item,
   * a row or cell end, \par) and for plain text, which are read as everywhere.
   */
  private keepRaw(s: Scanner, ctx: TextCtx, st: State, t: Tok): boolean {
    if (t.kind === 'open') {
      const end = groupEnd(s.s, t.start);
      this.pushERT(ctx, st, s.s.slice(t.start, end));
      s.pos = end;
      return true;
    }
    if (t.kind !== 'cs' || t.value === 'end' || t.value === 'item' || t.value === '\\' || t.value === 'par') return false;
    if (t.value === 'begin') {
      const env = s.readGroup();
      if (env !== null) s.readUntilEnd(env.trim(), true);
    }
    this.pushERT(ctx, st, s.s.slice(t.start, s.pos));
    return true;
  }

  /**
   * A group whose content holds raw LaTeX with a control word keeps its braces, as raw LaTeX too:
   * what that LaTeX declares (\setlength, \renewcommand, \mymacro) ends with the group, as in TeX,
   * and a control word at the group's end does not take the blank after it ({\mymacro} text).
   * A group of text and modelled fonts only (`{\small …}`) is the fonts' business: the writer groups
   * them itself.
   */
  private keepGroupOfRaw(ctx: TextCtx, st: State, start: { par: Paragraph | null; pars: number; items: number; tail: string | null }, always = false): void {
    // the paragraphs the group's content went into: from the one it began in (a group may hold
    // paragraph breaks and environments: {\setlength…  …  }, \twocolumn[{… \begin{abstract}…}])
    const i0 = start.par ? ctx.pars.lastIndexOf(start.par) : start.pars;
    if (i0 < 0 || i0 >= ctx.pars.length) return;
    const p = ctx.pars[i0];
    if (ctx.cur !== p || i0 !== ctx.pars.length - 1) {
      // across paragraphs only where neither brace lands in a paragraph that an environment, an
      // alignment or nesting wraps (whatever the writer opens in between it then closes in between:
      // { and } stay balanced); a {\centering … \par} is the alignment's business
      const plain = (layout: string, depth: number, align: string | null | undefined) => layout === ctx.base && depth === 0 && !align;
      if (!plain(p.layout, p.depth, p.params.align)) return;
      if (ctx.cur ? !plain(ctx.cur.layout, ctx.cur.depth, ctx.cur.params.align) : !plain(ctx.layout, ctx.depth, ctx.align)) return;
    }
    const from = start.par ? start.items : 0;
    const content = [p.items.slice(from), ...ctx.pars.slice(i0 + 1).map(q => q.items)].flat();
    // what the group began with may have been appended to the item before it (split off below)
    const before = p.items[from - 1];
    if (always) {
      // but not the writer's own {*} {[} {]}: it writes the character so again
      const grown = before?.kind === 'text' && start.tail !== null ? before.text.slice(start.tail.length) : '';
      if (content.every(it => it.kind === 'text') && /^[*[\]]$/.test(grown + content.map(it => (it as { text: string }).text).join(''))) return;
    } else if (!content.some(it => it.kind === 'inset' && it.inset.type === 'Text' && it.inset.name === 'ERT' && /\\[A-Za-z@]/.test(ertText(it.inset.paragraphs)))) return;
    if (before && start.tail !== null) {
      const now = itemText(before) ?? '';
      if (now.length > start.tail.length) {
        const grown = now.slice(start.tail.length);
        if (before.kind === 'text') { before.text = start.tail; p.items.splice(from, 0, { ...before, text: grown }); }
        else if (before.kind === 'inset' && !grown.includes('\n')) {
          const ins = before.inset as TextInset;
          ins.paragraphs = ertParagraphs(start.tail);
          p.items.splice(from, 0, { ...before, inset: { ...ins, paragraphs: ertParagraphs(grown) } });
        } else return;
      }
    }
    const first = p.items[from];
    const isErt = (it: Item | undefined): it is Item & { kind: 'inset' } => !!it && it.kind === 'inset' && it.inset.type === 'Text' && it.inset.name === 'ERT';
    if (isErt(first) && sameFont(first.font, st.font) && sameChange(first.change, st.change)) {
      const head = (first.inset as TextInset).paragraphs[0].items[0];
      if (head && head.kind === 'text') head.text = '{' + head.text; else (first.inset as TextInset).paragraphs[0].items.unshift({ kind: 'text', text: '{', font: {} });
    } else {
      const it: Item = { kind: 'inset', font: { ...st.font }, inset: { type: 'Text', name: 'ERT', arg: '', params: [], status: 'collapsed', paragraphs: ertParagraphs('{') } };
      if (st.change) it.change = { ...st.change };
      p.items.splice(from, 0, it);
    }
    this.pushERT(ctx, st, '}');
  }
  /**
   * \begingroup … \endgroup: a group as braces are — a font, an alignment, a definition declared in
   * it ends with it; the two words stay raw LaTeX around what is read in between.
   */
  private handleBegingroup(s: Scanner, ctx: TextCtx, st: State, t: Tok, stop: Stop): StopReason | null {
    // (the blank after a word, as for any raw command: kept unless a group or a blank follows)
    this.pushERT(ctx, st, '\\begingroup' + (t.spaceAfter && !/^[{}[\s]/.test(s.peekChar() || ' ') ? ' ' : ''));
    const align = ctx.align;
    this.groupDepth++;
    const r = this.parseText(s, ctx, cloneState(st), { ...stop, item: false, endgroup: true });
    this.groupDepth--;
    ctx.align = align;
    if (r !== 'endgroup') return r === 'eof' ? null : r;
    // \endgroup itself as any raw command (with a {} after it, the blank that follows)
    return this.handleCommand(s, ctx, st, this.endgroupTok!, { ...stop, endgroup: false });
  }
  /** the \endgroup that ended the group being read */
  private endgroupTok: Tok | null = null;

  /** how many brace groups enclose what is being read (definitions in them are local) */
  private groupDepth = 0;

  /** A run of text; with `bracket`, the index of the `]` that ends the optional argument being read (-1: none). */
  private handleText(ctx: TextCtx, st: State, v: string, bracket = false): number {
    let buf = '';
    const flush = () => { if (buf) { this.pushText(ctx, st, buf); buf = ''; } };
    for (let i = 0; i < v.length; i++) {
      const c = v[i];
      // a bracket right after raw LaTeX is probably an optional argument of it: keep it raw,
      // together with the bracket closing it (LyX would write a literal "{[}")
      if (c === '[' && !buf && lastIsERT(ctx)) { this.pushERT(ctx, st, '['); ctx.openBrackets++; continue; }
      if (c === ']' && ctx.openBrackets > 0) { flush(); this.pushERT(ctx, st, ']'); ctx.openBrackets--; continue; }
      if (c === ']' && bracket) { flush(); return i; }
      if (c === '-' && v[i + 1] === '-') {
        if (v[i + 2] === '-') { buf += '\u2014'; i += 2; } else { buf += '\u2013'; i += 1; }
        continue;
      }
      if (c === '`') {
        flush();
        if (v[i + 1] === '`') { this.pushInset(ctx, st, this.quoteInset(0x201c)); i++; }
        else this.pushInset(ctx, st, this.quoteInset(0x2018));
        continue;
      }
      if (c === "'" && v[i + 1] === "'") {
        flush();
        this.pushInset(ctx, st, this.quoteInset(0x201d));
        i++;
        continue;
      }
      buf += c;
    }
    flush();
    return -1;
  }

  private handleMath(s: Scanner, ctx: TextCtx, st: State): void {
    if (s.peekChar() === '$') {
      // $$ ... $$ display math
      s.pos++;
      const inner = s.readUntil('$$');
      if (inner === null) { this.pushERT(ctx, st, '$$'); return; }
      this.pushInset(ctx, st, { type: 'Formula', inline: false, latex: '\\[\n' + inner.trim() + '\n\\]' });
      return;
    }
    const save = s.pos;
    const inner = s.readDollarMath();
    if (inner === null) { s.pos = save; this.pushERT(ctx, st, '$'); return; }
    // ${}$ is how the writer writes an empty formula (latex/insets.ts latexFormula)
    this.pushInset(ctx, st, { type: 'Formula', inline: true, latex: inner === '{}' ? '$$' : '$' + inner + '$' });
  }

  private handleComment(s: Scanner, ctx: TextCtx, st: State, t: Tok): void {
    const v = t.value;
    if (v.startsWith('% @branch ')) {
      try {
        const meta = JSON.parse(v.slice('% @branch '.length));
        if (typeof meta.name !== 'string' || typeof meta.selected !== 'boolean' || !Array.isArray(meta.params) || !meta.params.every((p: unknown) => typeof p === 'string')) throw new Error('invalid branch');
        const start = s.s.indexOf('\n', t.start) + 1;
        const markers = /^%% @(branch .*|endbranch)\r?$/gm;
        markers.lastIndex = start;
        let depth = 1, end: RegExpExecArray | null;
        while ((end = markers.exec(s.s))) {
          if (end[1].startsWith('branch ')) depth++;
          else if (--depth === 0) break;
        }
        if (start > 0 && end) {
          let body = s.s.slice(start, end.index);
          if (!meta.selected) body = body.split('\n').map(l => l.replace(/^%% /, '')).join('\n');
          s.pos = end.index + end[0].length;
          if (s.s[s.pos] === '\n' && s.s[s.pos + 1] !== '\n') s.pos++;
          this.pushInset(ctx, st, { type: 'Text', name: 'Branch', arg: meta.name, params: meta.params, status: meta.status === 'collapsed' ? 'collapsed' : 'open', paragraphs: this.parseInsetString(body, 'Plain Layout') });
          return;
        }
      } catch { /* malformed/unclosed markers stay verbatim in ERT */ }
    }
    const m = NOTE_HEADER.exec(v);
    if (m) {
      // an OverLyX note block: the following "%% " lines are its LaTeX content
      const lines: string[] = [];
      for (;;) {
        const save = s.pos;
        const n = s.next();
        // "%% @end" closes the note; a "%% @note" line at this level starts the next note (nested ones carry another "%% ")
        if (n.kind === 'comment' && NOTE_END.test(n.value)) break;
        if (n.kind === 'comment' && n.value.startsWith('%') && !NOTE_HEADER.test(n.value)) { lines.push(n.value.slice(1).replace(/^ /, '')); continue; }
        s.pos = save;
        break;
      }
      const kind = m[1] === 'note' ? 'Note' : m[1] === 'comment' ? 'Comment' : 'Greyedout';
      const pars = this.parseInsetString(lines.join('\n'), 'Plain Layout');
      // "%% @note collapsed": the note is shown folded (LyX's "status collapsed"); open otherwise
      this.pushInset(ctx, st, { type: 'Text', name: 'Note', arg: kind, params: [], status: m[2] === 'collapsed' ? 'collapsed' : 'open', paragraphs: pars });
      return;
    }
    if (v.trim() === '') return;   // "%\n" = line continuation
    this.pushERT(ctx, st, '%' + v);
  }

  /** Parse a LaTeX string as the content of an inset (a fresh text context). */
  private parseInsetString(text: string, base: string, owner: TextCtx['owner'] = 'inset'): Paragraph[] {
    const s = new Scanner(text);
    const ctx = newCtx(base, owner);
    this.parseText(s, ctx, { font: {} }, {});
    this.endPar(ctx);
    if (!ctx.pars.length) ctx.pars.push({ layout: base, depth: 0, params: {}, items: [] });
    return ctx.pars;
  }

  /** Parse a `{...}` group (or the rest until `}` at the scanner position) as inset content. */
  private parseInsetGroup(s: Scanner, base: string, _st?: State, owner: TextCtx['owner'] = 'inset', float?: TextInset): Paragraph[] {
    const ctx = newCtx(base, owner);
    ctx.float = float;
    // The inset itself carries the surrounding change; its contents only carry explicit marks.
    const inner: State = { font: {} };
    if (s.peekChar() === '{' || (s.skipBlanks(), s.peekChar() === '{')) {
      s.pos++;
      this.parseText(s, ctx, inner, { close: true });
    }
    this.endPar(ctx);
    if (!ctx.pars.length) ctx.pars.push({ layout: base, depth: 0, params: {}, items: [] });
    return ctx.pars;
  }

  /** Parse environment content until \end{name} as inset content. */
  private parseInsetEnv(s: Scanner, name: string, base: string, _st?: State, owner: TextCtx['owner'] = 'inset', float?: TextInset): Paragraph[] {
    const ctx = newCtx(base, owner);
    ctx.float = float;
    const inner: State = { font: {} };
    this.envStack.push(name);
    this.parseText(s, ctx, inner, { env: name });
    this.envStack.pop();
    this.endPar(ctx);
    if (!ctx.pars.length) ctx.pars.push({ layout: base, depth: 0, params: {}, items: [] });
    return ctx.pars;
  }

  /* ---------------------------------------------------------- commands */

  private handleCommand(s: Scanner, ctx: TextCtx, st: State, t: Tok, stop: Stop): StopReason | null {
    let name = t.value;
    if (name === 'begingroup') return this.handleBegingroup(s, ctx, st, t, stop);
    if (name === 'endgroup' && stop.endgroup) { this.endgroupTok = t; return 'endgroup'; }
    // \begin / \end
    if (name === 'begin') {
      const env = s.readGroup();
      if (env === null) { this.pushERT(ctx, st, '\\begin'); return null; }
      this.handleEnvironment(s, ctx, st, env.trim());
      return null;
    }
    if (name === 'end') {
      const save = s.pos;
      const env = s.readGroup();
      if (env !== null && stop.env === env.trim()) return 'end';
      if (env !== null && this.envStack.includes(env.trim())) {
        // an \end for an outer environment: this level is done (unbalanced input)
        s.pos = save;
        return stop.env !== undefined ? 'end' : null;
      }
      this.pushERT(ctx, st, env === null ? '\\end' : `\\end{${env}}`);
      return null;
    }
    if (name === 'item' || (stop.item && ctx.itemStyle && name === ctx.itemStyle.itemCommand)) {
      if (stop.item) { stop.itemStart = t.start; return 'item'; }
      const opt = s.readOptional();
      this.pushERT(ctx, st, '\\item' + (opt !== null ? `[${opt}]` : '') + (t.spaceAfter ? ' ' : ''));
      return null;
    }
    if (name === '\\') {
      if (stop.cell) { s.readOptional(); return 'newrow'; }
      const opt = s.readOptional();
      if (opt !== null) this.pushERT(ctx, st, `\\\\[${opt}]`);
      else { s.readStar(); this.pushInset(ctx, st, { type: 'Leaf', name: 'Newline', arg: 'newline', params: [] }); }
      return null;
    }
    if (name === 'par') { if (!this.inTitleAlign) this.endPar(ctx); return null; }
    // an absolute font size, \fontsize{25}{30}\selectfont: the size mark "25pt" (with its leading when it is not 1.2 ×)
    if (name === 'fontsize') {
      const save = s.pos;
      const a = s.readGroup(), b = a !== null ? s.readGroup() : null;
      s.skipBlanks();
      if (a !== null && b !== null && s.s.startsWith('\\selectfont', s.pos) && !/[a-zA-Z]/.test(s.s[s.pos + 11] ?? '')) {
        const size = absoluteSize(a, b);
        if (size) { s.pos += 11; while (s.s[s.pos] === ' ' || s.s[s.pos] === '\t') s.pos++; st.font.size = size; return null; }
      }
      s.pos = save;
    }
    if (name === 'protect' || name === 'relax' || name === 'ignorespaces' || name === 'unskip' || name === 'leavevmode') return null;
    if (name === 'makeatletter') { s.atLetter = true; this.pushERT(ctx, st, '\\makeatletter' + (t.spaceAfter ? ' ' : '')); return null; }
    if (name === 'makeatother') { s.atLetter = false; this.pushERT(ctx, st, '\\makeatother' + (t.spaceAfter ? ' ' : '')); return null; }

    // starred variants of layout commands (\section*)
    const starred = s.peekChar() === '*';
    if (starred && (this.cmdStyles.has(name + '*') || this.cmdInsets.has(name + '*'))) { s.pos++; name += '*'; }

    // change tracking
    if (name === 'lyxadded' || name === 'lyxdeleted') {
      s.readOptional();
      const author = s.readGroup() ?? 'Unknown';
      const time = s.readGroup() ?? '0';
      const change: Change = { type: name === 'lyxadded' ? 'inserted' : 'deleted', author: this.authorId(author.trim()), time: parseAsctime(time) };
      s.skipBlanks();
      if (s.peekChar() === '{') {
        const end = groupEnd(s.s, s.pos);
        const inner = s.s.slice(s.pos + 1, end - 1);
        if (inner === '¶' || inner === '\\par') {
          s.pos = end;
          // Command layouts already ended their paragraph (e.g. \paragraph*{...}). The mark
          // still belongs to that paragraph, rather than to a newly manufactured empty one.
          const p = ctx.cur ?? ctx.endedCommand ?? this.ensurePar(ctx);
          p.endChange = change;
          if (ctx === this.root && ctx.endedCommand) {
            this.ends.set(p, s.pos);
            this.pendingStart = null;
          }
          ctx.endedCommand = undefined;
          return null;
        }
        s.pos++;
        const r = this.parseText(s, ctx, { font: { ...st.font }, change }, { ...stop, close: true, item: false });
        if (r !== 'close' && r !== 'eof') return r;
      }
      return null;
    }
    if (name === 'lyxobjdeleted' || name === 'lyxdisplayobjdeleted' || name === 'lyxudisplayobjdeleted') {
      s.readGroup(); s.readGroup();
      const author = 'Unknown';
      const change: Change = { type: 'deleted', author: this.authorId(author), time: 0 };
      s.skipBlanks();
      if (s.peekChar() === '{') { s.pos++; this.parseText(s, ctx, { font: { ...st.font }, change }, { close: true }); }
      return null;
    }

    // Body title paragraphs regenerate the command; a preamble title gets a preview inset
    // that writes only the command, keeping its definitions in their original place.
    if (name === this.dc.titleLatexName && this.dc.titleLatexType === 'CommandAfter') {
      if (s.peekChar() === '{' && s.peekChar(1) === '}') s.pos += 2;
      this.makeTitle(ctx, st, name);
      return null;
    }

    // paragraph layouts (commands); several styles may share a LaTeX name and differ in a parameter
    // (KOMA's \setkomavar{fromname}{...}): the one whose parameter follows wins
    // — not inside a construct kept as raw LaTeX (rawDepth): a heading there would end the paragraph's
    // environment while the raw \begin{proof} is still open in it; it stays raw LaTeX too
    const styles = ctx.rawDepth ? undefined : this.cmdStyles.get(name);
    if (styles) {
      let style = styles.find(x => !x.latexParam);
      for (const cand of styles) {
        if (!cand.latexParam) continue;
        const save = s.pos;
        s.skipBlanks();
        if (s.s.startsWith(cand.latexParam, s.pos)) { s.pos += cand.latexParam.length; style = cand; break; }
        s.pos = save;
      }
      if (style) { this.handleCommandLayout(s, ctx, st, style); return null; }
    }

    // \parbox[pos][height][inner]{width}{…}: LyX's frameless box with use_parbox (its text may have paragraphs)
    if (name === 'parbox' && this.handleParbox(s, ctx, st)) return null;
    if (name === 'path') {
      const arg = this.facts.defined.has(name) ? null : readPathArgument(s);
      if (arg) {
        this.pushInset(ctx, st, {
          type: 'Text', name: 'Flex', arg: 'Path', status: 'open',
          params: arg.delimiter === '{' ? [] : ['delimiter ' + quote(arg.delimiter)],
          paragraphs: [{ layout: 'Plain Layout', depth: 0, params: {}, items: arg.text ? [{ kind: 'text', text: arg.text, font: {} }] : [] }],
        });
      } else this.pushERT(ctx, st, '\\path' + (t.spaceAfter ? ' ' : ''));
      return null;
    }
    // insets defined by inset layouts (\footnote, \caption, \url, \code, ...)
    let il = this.cmdInsets.get(name);
    for (const cand of this.cmdInsetParams.get(name) ?? []) {
      const save = s.pos;
      s.skipBlanks();
      if (s.s.startsWith(cand.latexParam, s.pos)) { s.pos += cand.latexParam.length; il = cand; break; }
      s.pos = save;
    }
    // beamer's overlay-aware font commands (Flex:Bold = \textbf<2>{…}) are fonts without an overlay
    if (il && !(FONT_CMDS[name] && s.peekChar() !== '<')) { this.handleInsetCommand(s, ctx, st, il); return null; }

    // fonts
    const fc = FONT_CMDS[name];
    if (fc) {
      const inner: State = { font: { ...st.font, ...fc }, change: st.change };
      if (name === 'emph' && st.font.emph === 'on') inner.font.emph = 'off';
      s.skipBlanks();
      if (s.peekChar() === '{') { s.pos++; const r = this.parseText(s, ctx, inner, { ...stop, close: true, item: false }); if (r !== 'close' && r !== 'eof') return r; }
      return null;
    }
    const decl = FONT_DECLS[name];
    if (decl) { Object.assign(st.font, decl); if (name === 'em') st.font.emph = st.font.emph === 'on' ? 'off' : 'on'; return null; }
    const size = SIZE_DECLS[name];
    if (size) { st.font.size = size; return null; }
    if (name === 'olfont') {
      // a font by name, \olfont[axes][features]{Family}{text} (fontface.ts): the `face` font attribute
      const save = s.pos;
      const axes = s.readOptional();
      const feats = axes !== null ? s.readOptional() : null;
      const family = s.readGroup();
      s.skipBlanks();
      const face = family !== null && s.peekChar() === '{' ? parseFace([family, axes ?? '', feats ?? ''].join('|')) : null;
      if (face) {
        const inner: State = { font: { ...st.font, face: faceValue(face) }, change: st.change };
        s.pos++;
        const r = this.parseText(s, ctx, inner, { ...stop, close: true, item: false });
        if (r !== 'close' && r !== 'eof') return r;
        return null;
      }
      s.pos = save;
    }
    if (name === 'textcolor' || name === 'color') {
      // \textcolor{name} (LyX's named colours) or \textcolor[HTML|rgb|RGB|gray]{spec} (the colour
      // picker): custom colours are kept as '#rrggbb' in the font
      const model = s.readOptional();
      const c = s.readGroup();
      if (c === null) { this.pushERT(ctx, st, '\\' + name + (model !== null ? `[${model}]` : '')); return null; }
      const color = model === null ? c.trim() : colorFromModel(model.trim(), c.trim());
      if (color === null) { this.pushERT(ctx, st, `\\${name}[${model}]{${c}}`); return null; }
      if (name === 'color') { st.font.color = color; return null; }
      const inner: State = { font: { ...st.font, color }, change: st.change };
      s.skipBlanks();
      if (s.peekChar() === '{') { s.pos++; const r = this.parseText(s, ctx, inner, { ...stop, close: true, item: false }); if (r !== 'close' && r !== 'eof') return r; }
      return null;
    }
    if (name === 'foreignlanguage' || name === 'textlang') {
      const lang = s.readGroup();
      const lyxLang = lang === null ? undefined : this.babelToLang.get(lang.trim()) ?? lang.trim();
      const inner: State = { font: { ...st.font, lang: lyxLang }, change: st.change };
      s.skipBlanks();
      if (s.peekChar() === '{') { s.pos++; const r = this.parseText(s, ctx, inner, { ...stop, close: true, item: false }); if (r !== 'close' && r !== 'eof') return r; }
      return null;
    }
    if (name === 'selectlanguage') {
      const lang = s.readGroup();
      if (lang !== null) st.font.lang = this.babelToLang.get(lang.trim()) ?? lang.trim();
      return null;
    }

    // math
    if (name === '(') {
      const inner = s.readUntil('\\)');
      if (inner === null) { this.pushERT(ctx, st, '\\('); return null; }
      this.pushInset(ctx, st, { type: 'Formula', inline: true, latex: '\\(' + inner + '\\)' });
      return null;
    }
    if (name === '[') {
      const inner = s.readUntil('\\]');
      if (inner === null) { this.pushERT(ctx, st, '\\['); return null; }
      this.pushInset(ctx, st, { type: 'Formula', inline: false, latex: '\\[' + inner + '\\]' });
      return null;
    }
    if (name === 'ensuremath') {
      const g = s.readGroup();
      // the arrows the writer can only put in math (lib/unicodesymbols has no text command for them): typed arrows, read back as typed
      const arrow = g !== null ? ENSUREMATH_ARROWS[g] : undefined;
      if (arrow) this.pushText(ctx, st, arrow);
      else if (g !== null) this.pushInset(ctx, st, { type: 'Formula', inline: true, latex: '\\ensuremath{' + g + '}' });
      else this.pushERT(ctx, st, '\\ensuremath');
      return null;
    }

    // macro definitions in the body → FormulaMacro insets
    if (/^(?:newcommand|renewcommand|providecommand|newcommandx|renewcommandx|def|global|long|DeclareMathOperator)\*?$/.test(name)) {
      const start = t.start;
      const def = readMacroDefinition(s.s, start);
      // A definition local to a group or an environment (\renewcommand{\arraystretch}{1.5} in a
      // table) stays raw LaTeX: as a math macro it would be written \global\long\def — for the rest
      // of the document.
      if (def && (this.groupDepth > 0 || this.envStack.length > 0) && !/^(?:\\(?:long|outer|protected)\s*)*\\(?:global\b|gdef\b|xdef\b)/.test(def.text)) {
        s.pos = def.end;
        this.pushERT(ctx, st, def.text);
        return null;
      }
      if (def) {
        s.pos = def.end;
        const lines = [def.text];
        // "...}%% @display {…}": the display form of the macro (LyX's second line) — see latexMacro
        const eol = s.s.indexOf('\n', s.pos);
        const rest = s.s.slice(s.pos, eol < 0 ? s.s.length : eol);
        const dm = /^%% @display (\{.*\})\s*$/.exec(rest);
        if (dm) { lines.push(dm[1]); s.pos += rest.length; }
        // a trailing "%" (LyX writes "...}%\n") is part of the definition line
        else if (s.s[s.pos] === '%' && s.s[s.pos + 1] === '\n') s.pos += 1;   // the newline stays: a blank line after it is a paragraph break
        this.pushInset(ctx, st, { type: 'FormulaMacro', lines });
        return null;
      }
    }

    // spaces, breaks, pages
    const sp = SPACE_CMDS[name];
    if (sp !== undefined) {
      if (s.peekChar() === '{' && s.peekChar(1) === '}') s.pos += 2;
      this.pushInset(ctx, st, { type: 'Leaf', name: 'space', arg: sp, params: [] });
      return null;
    }
    if (name === 'hspace') {
      const star = s.readStar();
      const len = s.readGroup();
      if (len === null) { this.pushERT(ctx, st, '\\hspace' + (star ? '*' : '')); return null; }
      if (star && len.trim() === '\\fill') { this.pushInset(ctx, st, { type: 'Leaf', name: 'space', arg: '\\hspace*{\\fill}', params: [] }); return null; }
      this.pushInset(ctx, st, { type: 'Leaf', name: 'space', arg: star ? '\\hspace*{}' : '\\hspace{}', params: ['\\length ' + lyxLength(len)] });
      return null;
    }
    if (name === 'newline') { this.pushInset(ctx, st, { type: 'Leaf', name: 'Newline', arg: 'newline', params: [] }); return null; }
    if (name === 'linebreak') { s.readOptional(); if (s.peekChar() === '{' && s.peekChar(1) === '}') s.pos += 2; this.pushInset(ctx, st, { type: 'Leaf', name: 'Newline', arg: 'linebreak', params: [] }); return null; }
    const np = NEWPAGE_CMDS[name];
    if (np) { if (s.peekChar() === '{' && s.peekChar(1) === '}') s.pos += 2; this.pushInset(ctx, st, { type: 'Leaf', name: 'Newpage', arg: np, params: [] }); return null; }
    const vs = VSPACE_CMDS[name];
    if (vs) { if (s.peekChar() === '{' && s.peekChar(1) === '}') s.pos += 2; this.pushInset(ctx, st, { type: 'Leaf', name: 'VSpace', arg: vs, params: [] }); return null; }
    if (name === 'vspace') {
      const star = s.readStar();
      const len = s.readGroup();
      if (len === null) { this.pushERT(ctx, st, '\\vspace' + (star ? '*' : '')); return null; }
      const l = len.trim();
      const named: Record<string, string> = { '\\smallskipamount': 'smallskip', '\\medskipamount': 'medskip', '\\bigskipamount': 'bigskip', '\\fill': 'vfill', '.5\\baselineskip': 'halfline', '0.5\\baselineskip': 'halfline', '\\baselineskip': 'fullline' };
      this.pushInset(ctx, st, { type: 'Leaf', name: 'VSpace', arg: (named[l] ?? lyxLength(l)) + (star ? '*' : ''), params: [] });
      return null;
    }
    if (name === 'vskip' && !this.facts.defined.has(name)) {
      const glue = readVSkip(s);
      if (glue !== null) {
        // Unlike \vspace, the primitive ends the current paragraph before adding its glue.
        this.endPar(ctx);
        this.pushInset(ctx, st, { type: 'Leaf', name: 'VSpace', arg: glue, params: ['LatexCommand vskip'] });
        return null;
      }
    }
    if (name === 'noindent') { if (ctx.cur && ctx.cur.items.length) this.pushERT(ctx, st, '\\noindent' + (t.spaceAfter ? ' ' : '')); else ctx.noindent = true; return null; }
    if (name === 'appendix') { this.endPar(ctx); this.startsHere(ctx); ctx.appendix = true; return null; }
    if (name === 'centering' || name === 'raggedright' || name === 'raggedleft') {
      if (ctx.rawDepth) { this.pushERT(ctx, st, '\\' + name + (t.spaceAfter ? ' ' : '')); return null; }
      if (s.peekChar() === '{' && s.peekChar(1) === '}') s.pos += 2;
      const align = ALIGN_ENVS[name];
      if (ctx.float && !ctx.pars.length && !ctx.cur) { setParam(ctx.float.params, 'alignment', align); return null; }
      if (ctx.cur) ctx.cur.params.align = align;
      ctx.align = align;
      return null;
    }
    if (name === 'maketitle') {
      if (s.peekChar() === '{' && s.peekChar(1) === '}') s.pos += 2;
      this.makeTitle(ctx, st, name);
      return null;
    }
    if (name === 'today' && !this.facts.defined.has(name)) {
      if (s.peekChar() === '{' && s.peekChar(1) === '}') s.pos += 2;
      this.pushInset(ctx, st, { type: 'Leaf', name: 'Date', arg: '', params: [] });
      return null;
    }

    // special characters
    const ch = CHAR_CMDS[name];
    if (ch !== undefined) {
      if (name.length > 1 && s.peekChar() === '{' && s.peekChar(1) === '}') s.pos += 2;
      this.pushText(ctx, st, ch);
      return null;
    }
    const sc = SPECIAL_CMDS[name];
    if (sc) {
      if (s.peekChar() === '{' && s.peekChar(1) === '}') s.pos += 2;
      this.pushSpecial(ctx, st, sc);
      return null;
    }
    if (name === 'nobreakdash' && s.peekChar() === '-') { s.pos++; this.pushSpecial(ctx, st, 'nobreakdash'); return null; }
    if (name === '@' && s.peekChar() === '.') { s.pos++; this.pushSpecial(ctx, st, 'endofsentence'); return null; }
    const q = QUOTE_CMDS[name];
    if (q) { if (s.peekChar() === '{' && s.peekChar(1) === '}') s.pos += 2; this.pushInset(ctx, st, this.quoteInset(q)); return null; }
    if (ACCENTS.has(name)) {
      const r = this.readAccented(s, name);
      if (r !== null) { this.pushText(ctx, st, r); return null; }
    }
    // a command the user's preamble (re)defines is their macro, not the unicode symbol of that name
    const uni = this.facts.defined.has(name) ? undefined : this.unicodeRev.get('\\' + name);
    if (uni !== undefined && !(s.peekChar() === '{' && s.peekChar(1) !== '}')) {
      if (s.peekChar() === '{' && s.peekChar(1) === '}') s.pos += 2;
      this.pushText(ctx, st, uni);
      return null;
    }
    if (name === 'textquotedblplain') { this.pushText(ctx, st, '"'); return null; }

    // references, citations, labels, links
    if (name === 'label') {
      const g = s.readGroup();
      if (g === null) { this.pushERT(ctx, st, '\\label'); return null; }
      this.pushInset(ctx, st, { type: 'Leaf', name: 'CommandInset', arg: 'label', params: ['LatexCommand label', 'name ' + quote(g.trim())] });
      return null;
    }
    if (name === 'crefrange' || name === 'Crefrange') {
      const star = s.readStar(), a = s.readGroup(), b = s.readGroup();
      if (a !== null && b !== null) this.pushInset(ctx, st, refInset('formatted', a.trim() + ',' + b.trim(), { caps: name === 'Crefrange', nolink: star, tuple: 'range', package: 'cleveref' }));
      else this.pushERT(ctx, st, '\\' + name + (star ? '*' : '') + (a === null ? '' : '{' + a + '}') + (b === null ? '' : '{' + b + '}'));
      return null;
    }
    if (REF_CMDS.has(name) || (name.endsWith('ref') && REFSTYLE_PREFIXES.has(name.slice(0, -3)) && !this.facts.defined.has(name))) {
      const star = s.readStar();
      const opt = s.readOptional();
      const g = s.readGroup();
      if (g === null) { this.pushERT(ctx, st, '\\' + name + (star ? '*' : '') + (opt !== null ? `[${opt}]` : '')); return null; }
      const ref = g.trim();
      if (name === 'cref' || name === 'Cref' || name === 'prettyref' || name === 'autoref') {
        // (which command the author chose stays with the reference: the document's own choice of
        // package for references written fresh is no reason to turn "Section 2" into "2")
        this.pushInset(ctx, st, refInset('formatted', ref, { caps: name === 'Cref', nolink: star, package: name === 'cref' || name === 'Cref' ? 'cleveref' : name === 'autoref' ? 'hyperref' : 'prettyref' }));
      } else if (!REF_CMDS.has(name)) {
        // \figref{x} (refstyle): formatted reference to "fig:x"
        const prefix = name.slice(0, -3);
        const plural = opt === 's';
        this.pushInset(ctx, st, refInset('formatted', ref.includes(':') ? ref : `${prefix.toLowerCase()}:${ref}`, { caps: prefix[0] === prefix[0].toUpperCase() && prefix[0] !== prefix[0].toLowerCase(), plural, nolink: star, package: 'refstyle' }));
      } else {
        const cmd = name === 'labelcref' ? 'formatted' : name === 'cpageref' || name === 'Cpageref' ? 'pageref' : name;
        this.pushInset(ctx, st, refInset(cmd, ref, { nolink: star }));
      }
      return null;
    }
    if (CITE_CMDS.has(name)) {
      const star = s.readStar();
      const opt1 = s.readOptional();
      const opt2 = opt1 !== null ? s.readOptional() : null;
      const g = s.readGroup();
      if (g === null) { this.pushERT(ctx, st, '\\' + name + (star ? '*' : '')); return null; }
      const key = g.replace(/\s+/g, '');
      if (name === 'nocite' && key === '*') { this.pendingNociteAll = true; this.noteBibStart(s, t); return null; }
      const params = ['LatexCommand ' + name + (star ? '*' : '')];
      if (opt2 !== null) { params.push('after ' + quote(opt2), 'before ' + quote(opt1!)); }
      else if (opt1 !== null) params.push('after ' + quote(opt1));
      params.push('key ' + quote(key), 'literal "true"');
      this.pushInset(ctx, st, { type: 'Leaf', name: 'CommandInset', arg: 'citation', params });
      return null;
    }
    if (name === 'href') {
      // (hyperref reads the URL as \url does)
      const url = readLiteralGroup(s) ?? s.readGroup();
      const text = s.readGroup();
      if (url === null) { this.pushERT(ctx, st, '\\href'); return null; }
      let target = url.trim().replace(/\\%/g, '%').replace(/\\#/g, '#');
      const params = ['LatexCommand href'];
      // (trimmed, but a control space at its end — "…,}\ " in a bibliography — stays one)
      const nameText = text === null ? '' : text.trim() + (/(^|[^\\])(\\\\)*\\$/.test(text.trim()) ? ' ' : '');
      if (nameText && nameText !== target) params.push('name ' + quote(nameText));
      let type = '';
      if (target.startsWith('mailto:')) { type = 'mailto:'; target = target.slice(7); }
      else if (target.startsWith('file:')) { type = 'file:'; target = target.slice(5); }
      params.push('target ' + quote(target));
      if (type) params.push('type ' + quote(type));
      params.push('literal "true"');
      this.pushInset(ctx, st, { type: 'Leaf', name: 'CommandInset', arg: 'href', params });
      return null;
    }
    if (name === 'input' || name === 'include' || name === 'verbatiminput' || name === 'lstinputlisting' || name === 'inputminted') {
      const star = s.readStar();
      const opt = name === 'lstinputlisting' ? s.readOptional() : null;
      if (name === 'inputminted') s.readGroup();
      const g = s.readGroup();
      if (g === null) { this.pushERT(ctx, st, '\\' + name + (star ? '*' : '')); return null; }
      const params = ['LatexCommand ' + name + (star ? '*' : ''), 'filename ' + quote(g.trim())];
      if (opt !== null) params.push('lstparams ' + quote(opt));
      params.push('literal "true"');
      this.pushInset(ctx, st, { type: 'Leaf', name: 'CommandInset', arg: 'include', params });
      return null;
    }
    if (name === 'bibliographystyle') { this.pendingBibStyle = (s.readGroup() ?? '').trim(); this.noteBibStart(s, t); return null; }
    if (name === 'bibliography') {
      const g = s.readGroup() ?? '';
      const params = ['LatexCommand bibtex', `btprint "${this.pendingNociteAll ? 'btPrintAll' : 'btPrintCited'}"`, 'bibfiles ' + quote(g.replace(/\s+/g, '').replace(/\.bib(?=,|$)/g, ''))];
      const style = this.pendingBibStyle || this.facts.bibliographystyle;
      if (this.pendingBibStyle) params.push('options ' + quote(style));
      params.push('encoding "default"');
      this.pendingBibStyle = ''; this.pendingNociteAll = false;
      this.endPar(ctx);
      this.takeBibStart(ctx);
      this.pushInset(ctx, st, { type: 'Leaf', name: 'CommandInset', arg: 'bibtex', params });
      this.endPar(ctx);
      return null;
    }
    if (name === 'printbibliography') {
      const opt = s.readOptional();
      const params = ['LatexCommand bibtex', `btprint "${this.pendingNociteAll ? 'btPrintAll' : 'btPrintCited'}"`, 'bibfiles ' + quote(this.facts.addbibresources.map(f => f.replace(/\.bib$/, '')).join(','))];
      if (opt) params.push('biblatexopts ' + quote(opt));
      params.push('encoding "default"');
      this.pendingNociteAll = false;
      this.endPar(ctx);
      this.takeBibStart(ctx);
      this.pushInset(ctx, st, { type: 'Leaf', name: 'CommandInset', arg: 'bibtex', params });
      this.endPar(ctx);
      return null;
    }
    if (name === 'tableofcontents' || name === 'lstlistoflistings' || name === 'listoflistings') {
      if (s.peekChar() === '{' && s.peekChar(1) === '}') s.pos += 2;
      this.pushInset(ctx, st, { type: 'Leaf', name: 'CommandInset', arg: 'toc', params: ['LatexCommand ' + (name === 'listoflistings' ? 'lstlistoflistings' : name)] });
      return null;
    }
    if (name === 'listoffigures' || name === 'listoftables' || name === 'listofalgorithms') {
      if (s.peekChar() === '{' && s.peekChar(1) === '}') s.pos += 2;
      this.pushInset(ctx, st, { type: 'Leaf', name: 'FloatList', arg: name === 'listoffigures' ? 'figure' : name === 'listoftables' ? 'table' : 'algorithm', params: [] });
      return null;
    }
    if (name === 'printindex') {
      const opt = s.readOptional();
      if (s.peekChar() === '{' && s.peekChar(1) === '}') s.pos += 2;
      this.pushInset(ctx, st, { type: 'Leaf', name: 'CommandInset', arg: 'index_print', params: ['LatexCommand printindex', 'type ' + quote(opt ?? 'idx'), 'literal "true"'] });
      return null;
    }
    if (name === 'printnomenclature') {
      const opt = s.readOptional();
      if (s.peekChar() === '{' && s.peekChar(1) === '}') s.pos += 2;
      const params = ['LatexCommand printnomenclature', `set_width "${opt ? 'custom' : 'none'}"`];
      if (opt) params.push('width ' + quote(lyxLength(opt)));
      this.pushInset(ctx, st, { type: 'Leaf', name: 'CommandInset', arg: 'nomencl_print', params });
      return null;
    }
    if (name === 'nomenclature') {
      const prefix = s.readOptional();
      const sym = s.readGroup();
      const desc = s.readGroup();
      if (sym === null || desc === null) { this.pushERT(ctx, st, '\\nomenclature'); return null; }
      const params = ['LatexCommand nomenclature'];
      if (prefix) params.push('prefix ' + quote(prefix));
      params.push('symbol ' + quote(sym), 'description ' + quote(desc), 'literal "true"');
      this.pushInset(ctx, st, { type: 'Leaf', name: 'CommandInset', arg: 'nomenclature', params });
      return null;
    }
    if (name === 'index') {
      const opt = s.readOptional();
      const pars = this.parseInsetGroup(s, 'Plain Layout', st);
      this.pushInset(ctx, st, { type: 'Text', name: 'Index', arg: opt ?? 'idx', params: ['range none', 'pageformat default'], status: 'open', paragraphs: pars });
      return null;
    }
    if (name === 'includegraphics') {
      s.readStar();
      const opt = s.readOptional();
      const g = s.readGroup();
      if (g === null) { this.pushERT(ctx, st, '\\includegraphics'); return null; }
      this.pushInset(ctx, st, graphicsInset(g.trim(), opt ?? ''));
      return null;
    }
    if (name === 'olsketch') {
      // OverLyX margin ink: the command anchors freehand strokes to this paragraph; the strokes
      // live in the referenced SVG (and expand to nothing in the output)
      const g = s.readGroup();
      if (g === null) { this.pushERT(ctx, st, '\\olsketch'); return null; }
      const src = g.trim();
      const svg = this.readFile?.(src);
      const data = svg ? extractInkData(svg) : null;
      this.pushInset(ctx, st, { type: 'Leaf', name: 'Sketch', arg: src, params: data !== null ? [data] : [] });
      return null;
    }
    if (name === 'mbox') {
      // \mbox{\ref{..}} is what the writer puts around references inside struck-out / tracked text:
      // the reference alone is the content
      const save = s.pos;
      const inner = this.parseInsetGroup(s, 'Plain Layout', st);
      if (inner.length === 1 && inner[0].items.length === 1 && inner[0].items[0].kind === 'inset' && inner[0].items[0].inset.type === 'Leaf' && inner[0].items[0].inset.name === 'CommandInset') {
        this.pushInset(ctx, st, inner[0].items[0].inset);
        return null;
      }
      s.pos = save;
    }
    if (name === 'fbox' || name === 'framebox') {
      // \fbox{\begin{minipage}...\end{minipage}}: LyX's boxed box
      const save = s.pos;
      s.skipBlanks();
      if (s.peekChar() === '{') {
        s.pos++;
        s.skipBlanks();
        if (/^\\begin\s*\{minipage\}/.test(s.s.slice(s.pos, s.pos + 20))) {
          s.pos += s.s.slice(s.pos).indexOf('{minipage}') + '{minipage}'.length;
          this.handleMinipage(s, ctx, st, 'Boxed');
          s.skipBlanks();
          if (s.peekChar() === '}') s.pos++;
          return null;
        }
      }
      s.pos = save;
      // Ordinary framed text uses the same editable Box inset, without an inner minipage.
      // Only \framebox accepts optional width/alignment; its picture-mode (w,h) form stays raw.
      const width = name === 'framebox' ? s.readOptional() : null;
      const align = width !== null ? s.readOptional() : null;
      s.skipBlanks();
      if (s.peekChar() === '{') {
        const params = ['has_inner_box 0', 'use_makebox 0', 'width ' + quote(width === null ? '' : lyxLength(width)), 'hor_pos ' + quote(align ?? 'c')];
        const pars = this.parseInsetGroup(s, 'Plain Layout', st);
        this.pushInset(ctx, st, { type: 'Text', name: 'Box', arg: 'Boxed', params, status: 'open', paragraphs: pars });
        return null;
      }
      s.pos = save;
    }
    if (name === 'phantom' || name === 'hphantom' || name === 'vphantom') {
      const pars = this.parseInsetGroup(s, 'Plain Layout', st);
      this.pushInset(ctx, st, { type: 'Text', name: 'Phantom', arg: name === 'hphantom' ? 'HPhantom' : name === 'vphantom' ? 'VPhantom' : 'Phantom', params: [], status: 'open', paragraphs: pars });
      return null;
    }
    if (name === 'verb') {
      const d = s.peekChar();
      if (d && d !== ' ') {
        const end = s.s.indexOf(d, s.pos + 1);
        if (end > 0) { this.pushERT(ctx, st, '\\verb' + s.s.slice(s.pos, end + 1)); s.pos = end + 1; return null; }
      }
    }
    if (name === 'rule') {
      const opt = s.readOptional();
      const w = s.readGroup();
      const h = s.readGroup();
      if (w !== null && h !== null) {
        const params = ['LatexCommand rule'];
        if (opt) params.push('offset ' + quote(lyxLength(opt)));
        params.push('width ' + quote(lyxLength(w)), 'height ' + quote(lyxLength(h)));
        this.pushInset(ctx, st, { type: 'Leaf', name: 'CommandInset', arg: 'line', params });
        return null;
      }
    }

    // verbatim arguments
    if (RAW_ARG_CMDS.has(name) || (name.endsWith('*') && RAW_ARG_CMDS.has(name.slice(0, -1)))) {
      let raw = '\\' + name + (s.readStar() ? '*' : '');
      // \let\a\b, \newlength\foo, \setlength\parindent{0pt}: arguments that are bare commands —
      // as many as the command has, never more (\setlength{\tabcolsep}{3pt} \resizebox{…}{…}{…}
      // \end{table} once went into the ERT, the float's end with it)
      const arity: Record<string, number> = { let: 2, newlength: 1, setlength: 2, addtolength: 2, setcounter: 2, addtocounter: 2, definecolor: 3, colorlet: 2, linespread: 1 };
      let args = 0;
      for (;;) {
        const save = s.pos;
        if (arity[name] !== undefined && args >= arity[name]) break;
        s.skipBlanks();
        const c = s.peekChar();
        if (c === '{' && !sizeGroup(s.s, s.pos)) { const e = groupEnd(s.s, s.pos); raw += s.s.slice(s.pos, e); s.pos = e; args++; continue; }
        if (c === '[') { const o = s.readOptional(); if (o === null) { s.pos = save; break; } raw += `[${o}]`; continue; }
        if (c === '=' && name === 'let') { raw += '='; s.pos++; continue; }
        if (c === '\\' && (name === 'let' || name === 'newlength' || name === 'setlength' || name === 'addtolength')) {
          const m = /^\\([A-Za-z@]+|.)/.exec(s.s.slice(s.pos));
          if (m) { raw += m[0]; s.pos += m[0].length; args++; continue; }
        }
        s.pos = save;
        break;
      }
      if (this.absorbPreamble && (name.startsWith('newtheorem') || name === 'theoremstyle')) {
        // a declaration typed into the body: kept, but in the preamble where it belongs — the
        // dynamic theorem layouts were already derived from it
        this.absorbedPreamble.push(raw);
        return null;
      }
      this.pushERT(ctx, st, raw + (s.s[s.pos - 1] !== '}' && s.s[s.pos - 1] !== ']' && t.spaceAfter ? ' ' : ''));
      return null;
    }

    // \bibitem in running text — inside a \lyxadded{...} change group the Bib_Environment item
    // loop never sees it: the same CommandInset as at an item start, carrying the change mark
    if (name === 'bibitem') {
      const opt = s.readOptional();
      const key = s.readGroup();
      if (key !== null) {
        const params = ['LatexCommand bibitem'];
        if (opt !== null) params.push('label ' + quote(opt));
        params.push('key ' + quote(key.trim()), 'literal "true"');
        this.pushInset(ctx, st, { type: 'Leaf', name: 'CommandInset', arg: 'bibitem', params });
        return null;
      }
      if (opt !== null) { this.pushERT(ctx, st, `\\bibitem[${opt}]`); return null; }
    }

    // unknown command: ERT, its brace arguments parsed as text between ERT braces — except those
    // of the box commands that are no text (a size, a colour, an angle: in the outer font they
    // would be written {\footnotesize !} and no longer be one)
    let head = '\\' + name + (s.readStar() ? '*' : '');
    let first = true;
    for (let n = RAW_LEADING_ARGS[name] ?? 0; n > 0;) {
      const save = s.pos;
      s.skipBlanks();
      const c = s.peekChar();
      if (c === '[') { const o = s.readOptional(); if (o === null) { s.pos = save; break; } head += `[${o}]`; continue; }
      if (c !== '{') { s.pos = save; break; }
      const e = groupEnd(s.s, s.pos);
      head += s.s.slice(s.pos, e);
      s.pos = e;
      n--;
      first = false;
    }
    this.pushERT(ctx, st, head);
    for (;;) {
      const save = s.pos;
      s.skipBlanks();
      const c = s.peekChar();
      if (c === '[' && optionalHoldsParagraphs(s.s, s.pos)) {
        // an optional argument that holds paragraphs (\twocolumn[ a title block, an abstract ]) is
        // text, read between raw [ and ] as a brace argument is; one of options stays raw (below)
        s.pos++;
        this.pushERT(ctx, st, '[');
        const align = ctx.align, open = ctx.openBrackets;
        ctx.openBrackets = 0;
        ctx.rawDepth++;
        const r = this.parseText(s, ctx, cloneState(st), { ...stop, close: false, item: false, endgroup: false, bracket: true, rawArg: false });
        ctx.rawDepth--;
        ctx.align = align;
        ctx.openBrackets = open;
        first = false;
        if (r !== 'bracket') return r === 'eof' ? null : r;
        this.pushERT(ctx, st, ']');
        continue;
      }
      if (c === '[') { const o = s.readOptional(); if (o === null) { s.pos = save; break; } this.pushERT(ctx, st, `[${o}]`); first = false; continue; }
      if (c === '{' && !sizeGroup(s.s, s.pos)) {
        s.pos++;
        this.pushERT(ctx, st, '{');
        const align = ctx.align;
        ctx.rawDepth++;
        const r = this.parseText(s, ctx, cloneState(st), { ...stop, close: true, item: false, endgroup: false, rawArg: true });
        ctx.rawDepth--;
        ctx.align = align;
        this.pushERT(ctx, st, '}');
        first = false;
        if (r !== 'close' && r !== 'eof') return r;
        continue;
      }
      s.pos = save;
      break;
    }
    if (first && t.spaceAfter && /^[A-Za-z@]/.test(name) && !/^[{}[\s]/.test(s.peekChar() || ' ')) this.pushERT(ctx, st, ' ');
    return null;
  }

  private readAccented(s: Scanner, accent: string): string | null {
    const save = s.pos;
    let arg: string | null = null;
    if (s.peekChar() === '{') { const g = s.readGroup(); arg = g === null ? null : g; }
    else {
      const m = /^(\\[A-Za-z]+|\\.|[^\s\\{}])/.exec(s.s.slice(s.pos));
      if (m) { arg = m[1]; s.pos += m[1].length; }
    }
    if (arg === null || arg === '') { s.pos = save; return null; }
    const key = `\\${accent}{${arg}}`;
    const dotless = arg === 'i' ? '\\i' : arg === 'j' ? '\\j' : null;
    const hit = this.unicodeRev.get(key) ?? this.unicodeRev.get(`\\${accent}${arg}`) ?? (dotless ? this.unicodeRev.get(`\\${accent}{${dotless}}`) : undefined);
    if (hit !== undefined) return hit;
    s.pos = save;
    return null;
  }

  /** \section{...}-like commands: a paragraph of the style. */
  private handleCommandLayout(s: Scanner, ctx: TextCtx, st: State, style: LayoutStyle): void {
    // inside an environment that auto-nests it (beamer: \frametitle, \pause, \column in a frame): one level deeper
    // beamer's \pause inside a paragraph stays where it is (LyX's Pause is a paragraph of its own)
    if (style.name === 'Pause' && ctx.cur?.items.length) {
      const o = s.readOptional();
      this.pushERT(ctx, st, '\\pause' + (o !== null ? `[${o}]` : ' '));
      return;
    }
    const env = ctx.envLayout ? this.dc.styles.get(ctx.envLayout) : undefined;
    // …and so does beamer's \note[item] (LyX's NoteItem) in an environment that nests its content:
    // at the environment's own depth it would end the frame
    const nested = !!env && (env.autoNests.includes(style.name) || (env.autoNests.length > 0 && style.name === 'NoteItem'));
    if (nested) { this.endPar(ctx); this.hangFrom(ctx); }
    const par = this.newPar(ctx, style.name, nested ? ctx.nestDepth : ctx.depth);
    const inner: State = { font: {}, change: st.change };
    for (const a of this.readArguments(s, style.args)) par.items.push({ kind: 'inset', font: {}, inset: a });
    s.skipBlanks();
    if (s.peekChar() === '{') {
      s.pos++;
      ctx.cur = par;
      const title = this.titlePar;
      this.titlePar = par;
      this.parseText(s, ctx, inner, { close: true });
      this.titlePar = title;
      ctx.cur = par;
    }
    this.absorbLabels(s, ctx, inner);
    this.endPar(ctx);
    ctx.endedCommand = par;
  }

  /**
   * The arguments declared by a layout ("1", "2", ... in order): mandatory ones as {...} (an empty
   * {} is a missing one), optional ones as [...], and those with their own delimiters as declared
   * (beamer's overlay specifications <2->, default overlays [<+->], a frame's title {...}). An
   * absent optional argument is skipped; the first absent mandatory one ends the list.
   */
  private readArguments(s: Scanner, args: Map<string, import('../latex/layouts.ts').ArgumentSpec>, prefix = ''): TextInset[] {
    const out: TextInset[] = [];
    const ids = [...args.keys()].filter(id => (prefix ? id.startsWith(prefix) : !id.includes(':'))).map(id => parseInt(id.slice(prefix.length), 10)).filter(n => !Number.isNaN(n)).sort((a, b) => a - b);
    if (!ids.length) {
      // no declared arguments: keep [...] options anyway
      let n = 1;
      for (;;) { const o = s.readOptional(); if (o === null) break; out.push(argumentInset(prefix + String(n++), this.parseInsetString(o, 'Plain Layout'))); }
      return out;
    }
    const specs = ids.map(n => args.get(prefix + n)!).filter(Boolean);
    const delims = (a: import('../latex/layouts.ts').ArgumentSpec) => [a.leftDelim || (a.mandatory ? '{' : '['), a.rightDelim || (a.mandatory ? '}' : ']')];
    for (const [i, spec] of specs.entries()) {
      const id = spec.id.startsWith(prefix) ? spec.id : prefix + spec.id;
      const [l, r] = delims(spec);
      if (l === '{') {
        const save = s.pos;
        s.skipBlanks();
        if (s.peekChar() !== '{') { s.pos = save; if (spec.mandatory) break; continue; }
        const g = s.readGroup();
        if (g === null) { s.pos = save; break; }
        if (g.trim()) out.push(argumentInset(id, this.parseInsetString(g, 'Plain Layout')));
      } else if (l === '[' && r === ']') {
        // "[<+->]" belongs to a later argument delimited by "[<"
        const save = s.pos;
        s.skipBlanks();
        const other = s.s.startsWith('[<', s.pos) && specs.slice(i + 1).some(a => delims(a)[0] === '[<');
        s.pos = save;
        if (other) continue;
        const o = s.readOptional();
        if (o === null) { if (spec.mandatory) break; continue; }
        out.push(argumentInset(id, this.parseInsetString(o, 'Plain Layout')));
      } else {
        const d = s.readDelimited(l, r);
        if (d === null) { if (spec.mandatory) break; continue; }
        out.push(argumentInset(id, this.parseInsetString(d, 'Plain Layout')));
      }
    }
    return out;
  }

  /** LyX writes every declared argument before the paragraph's own braces: they are all arguments. */
  private lastMandatoryIsContent(_args: Map<string, unknown>, _max: number): boolean { return false; }

  /** \label{...} (and \index) directly after a heading or caption belongs to it. */
  private absorbLabels(s: Scanner, ctx: TextCtx, st: State): void {
    for (;;) {
      const save = s.pos;
      s.skipBlanks();
      const m = /^\\label\s*\{/.exec(s.s.slice(s.pos, s.pos + 12));
      if (!m) { s.pos = save; return; }
      s.pos += m[0].length - 1;
      const g = s.readGroup();
      if (g === null) { s.pos = save; return; }
      this.pushInset(ctx, st, { type: 'Leaf', name: 'CommandInset', arg: 'label', params: ['LatexCommand label', 'name ' + quote(g.trim())] });
    }
  }

  /** A literal argument's text — but for the change-tracking marks the writer puts around changed text in it. */
  private literalItems(text: string): Item[] {
    const items: Item[] = [];
    const push = (t: string, change?: Change) => {
      if (!t) return;
      const last = items[items.length - 1];
      if (last && last.kind === 'text' && sameChange(last.change, change)) { last.text += t; return; }
      items.push(change ? { kind: 'text', text: t, font: {}, change } : { kind: 'text', text: t, font: {} });
    };
    const s = new Scanner(text);
    const re = /\\lyx(added|deleted)(?![A-Za-z])/g;
    let at = 0;
    for (let m; (m = re.exec(text));) {
      s.pos = re.lastIndex;
      s.readOptional();
      const author = s.readGroup(), time = s.readGroup();
      s.skipBlanks();
      const inner = author !== null && time !== null && s.peekChar() === '{' ? readPathArgument(s) : null;
      if (!inner) continue;
      push(text.slice(at, m.index));
      push(inner.text, { type: m[1] === 'added' ? 'inserted' : 'deleted', author: this.authorId(author!.trim()), time: parseAsctime(time!) });
      at = re.lastIndex = s.pos;
    }
    push(text.slice(at));
    return items;
  }

  /** An inset defined by an inset layout with LatexType command. */
  private handleInsetCommand(s: Scanner, ctx: TextCtx, st: State, il: InsetLayout): void {
    const { name, arg } = insetNameOf(il);
    const args = this.readArguments(s, il.args);
    const base = name === 'Flex' && !il.forcePlain && il.multiPar ? 'Standard' : 'Plain Layout';
    // a pass-through inset's argument (\url) is written as it is, so it is read as it is — as the
    // command itself reads it: a ~ is no space, a % no comment, a brace no group
    const literal = il.passThru ? readLiteralGroup(s) : null;
    const pars = literal !== null ? [{ layout: base, depth: 0, params: {}, items: this.literalItems(literal) }] : this.parseInsetGroup(s, base, st);
    for (const a of args.reverse()) pars[0].items.unshift({ kind: 'inset', font: {}, inset: a });
    if ([...il.args.keys()].some(id => id.startsWith('post:'))) {
      for (const a of this.readArguments(s, il.args, 'post:')) pars[pars.length - 1].items.push({ kind: 'inset', font: {}, inset: a });
    }
    const inset: TextInset = { type: 'Text', name, arg, params: [], status: name === 'Foot' || name === 'Marginal' ? 'collapsed' : 'open', paragraphs: pars };
    if (name === 'Caption') inset.status = undefined;
    if (name === 'Index') inset.params = ['range none', 'pageformat default'];
    this.pushInset(ctx, st, inset);
    if (name === 'Caption') {
      // \caption{...}\label{...}: the label sits inside the caption in LyX
      const last = pars[pars.length - 1];
      const save = ctx.cur;
      const tmp: TextCtx = { ...newCtx('Plain Layout'), cur: last, pars };
      this.absorbLabels(s, tmp, { font: {} });
      ctx.cur = save;
    }
  }

  /* ---------------------------------------------------------- environments */

  private handleEnvironment(s: Scanner, ctx: TextCtx, st: State, env: string): void {
    if (MATH_ENVS.has(env)) {
      if (env === 'math') { const inner = s.readUntilEnd(env); this.pushInset(ctx, st, { type: 'Formula', inline: true, latex: '\\begin{math}' + inner + '\\end{math}' }); return; }
      const inner = s.readUntilEnd(env);
      this.pushInset(ctx, st, { type: 'Formula', inline: false, latex: `\\begin{${env}}${inner}\\end{${env}}` });
      return;
    }
    if (RAW_ENVS.has(env)) {
      const opt = env === 'lstlisting' || env === 'minted' || env === 'Verbatim' ? s.readOptional() : null;
      const lang = env === 'minted' ? s.readGroup() : null;
      // LaTeX code (not verbatim text) may hold the same environment: a tikzpicture in a node
      const inner = s.readUntilEnd(env, CODE_ENVS.has(env));
      this.endPar(ctx);
      this.pushERT(ctx, st, `\\begin{${env}}` + (opt !== null ? `[${opt}]` : '') + (lang !== null ? `{${lang}}` : '') + inner + `\\end{${env}}`);
      this.endPar(ctx);
      return;
    }
    if (TABULAR_ENVS.has(env)) {
      const start = s.pos;
      const tab = parseTabular(s, env, (text) => this.parseInsetString(text, 'Plain Layout', 'cell'));
      if (tab) { this.pushInset(ctx, st, tab); return; }
      s.pos = start;
      const inner = s.readUntilEnd(env, true);   // (a tabular in a cell of a tabular)
      this.pushERT(ctx, st, `\\begin{${env}}${inner}\\end{${env}}`);
      return;
    }
    const align = ALIGN_ENVS[env];
    if (align && this.titlePar && ctx.cur === this.titlePar) {
      // an aligned heading as the writer writes it, \section{\protect\begin{center}…\protect\par\end{center}}:
      // the heading's alignment (its \par is the environment's, not the end of the heading)
      this.titlePar.params.align = align;
      const inAlign = this.inTitleAlign;
      this.inTitleAlign = true;
      this.envStack.push(env);
      this.parseText(s, ctx, cloneState(st), { env });
      this.envStack.pop();
      this.inTitleAlign = inAlign;
      return;
    }
    if (align && !ctx.rawDepth) {
      this.endPar(ctx);
      this.startsHere(ctx);
      const saved = ctx.align;
      ctx.align = align;
      this.envStack.push(env);
      this.parseText(s, ctx, cloneState(st), { env });
      this.envStack.pop();
      const last = ctx.cur;
      this.endPar(ctx);
      // the last paragraph's source takes the \end{center} along, as the writer's span does
      // (…\par\end{center}): one kept next to an edited one brings its own closer (core tex/preserve.ts)
      if (last && ctx === this.root && s === this.main) this.ends.set(last, s.pos);
      ctx.align = saved;
      return;
    }
    // floats: figure, table, figure*, sidewaysfigure, algorithm, ...
    const fl = this.floatOf(env);
    if (fl) {
      // a float is an inset inside the paragraph (LyX: the paragraph goes on after \end{figure})
      const placement = s.readOptional();
      const inset: TextInset = { type: 'Text', name: 'Float', arg: fl.type, params: [`placement ${placement !== null && placement.trim() ? placement.trim() : 'document'}`, 'alignment document', `wide ${fl.wide}`, `sideways ${fl.sideways}`], status: 'open', paragraphs: [] };
      inset.paragraphs = this.parseInsetEnv(s, env, 'Plain Layout', st, 'float', inset);
      this.pushInset(ctx, st, inset);
      return;
    }
    if (env === 'wrapfigure' || env === 'wraptable') {
      const lines = s.readOptional();
      const placement = s.readGroup() ?? 'o';
      const overhang = s.readOptional();
      const width = s.readGroup() ?? '0.5\\columnwidth';
      const inset: TextInset = { type: 'Text', name: 'Wrap', arg: env.slice(4), params: [`lines ${lines ?? 0}`, `placement ${placement.trim()}`, `overhang ${overhang ? lyxLength(overhang) : '0col%'}`, `width ${lyxLength(width)}`], status: 'open', paragraphs: [] };
      inset.paragraphs = this.parseInsetEnv(s, env, 'Plain Layout', st, 'float', inset);
      this.pushInset(ctx, st, inset);
      return;
    }
    if (env === 'minipage') { this.handleMinipage(s, ctx, st, 'Frameless'); return; }
    // a page of a layout document: a frame that holds positioned objects (layout/model.ts)
    if (env === 'frame' && ctx.owner === 'main' && this.tryLayoutPage(s, ctx)) return;
    // a master page of a layout document (\begin{olmaster}{name=…}): drawn behind the frames that name it
    if (env === 'olmaster' && ctx.owner === 'main') { this.layoutMaster(s, ctx); return; }
    // beamer's column environment, \begin{column}[T]{0.5\textwidth} … \end{column}: LyX's Column
    // paragraph (\column{…}) with the content after it, as for the command form
    if (env === 'column' && ctx.envLayout?.startsWith('Columns') && this.dc.styles.has('Column')) { this.handleColumnEnv(s, ctx, st); return; }
    // environments from the layout files
    const style = this.envStyles.get(env);
    if (style) { this.handleEnvLayout(s, ctx, st, env, style); return; }
    const il = this.envInsets.get(env);
    if (il) {
      const { name, arg } = insetNameOf(il);
      const args = il.args.size ? this.readArguments(s, il.args) : [];
      const base = name === 'Branch' || (name === 'Flex' && !il.forcePlain && il.multiPar) ? 'Standard' : 'Plain Layout';
      const pars = this.parseInsetEnv(s, env, base, st);
      if (args.length) {
        if (!pars.length) pars.push({ layout: base, depth: 0, params: {}, items: [] });
        pars[0].items.unshift(...args.map(a => ({ kind: 'inset' as const, font: {}, inset: a })));
      }
      this.pushInset(ctx, st, { type: 'Text', name, arg, params: [], status: 'open', paragraphs: pars });
      return;
    }
    // unknown environment: ERT around its content — and a note for the user (the source pane shows it)
    if (!align) this.warnings.push(`\\begin{${env}} on line ${this.lineBase + lineAt(s)} is not an environment OverLyX knows: kept as raw LaTeX`);
    let raw = `\\begin{${env}}`;
    for (;;) {
      const c = s.peekChar();
      if (c === '[') { const o = s.readOptional(); if (o === null) break; raw += `[${o}]`; continue; }
      if (c === '{' && !sizeGroup(s.s, s.pos)) { const e = groupEnd(s.s, s.pos); const g = s.s.slice(s.pos, e); if (g.length > 80 || g.includes('\n\n')) break; raw += g; s.pos = e; continue; }
      break;
    }
    this.pushERT(ctx, st, raw);
    this.envStack.push(env);
    // what is declared inside ends with the environment (an alignment stays raw there: rawDepth)
    const outerAlign = ctx.align;
    ctx.rawDepth++;
    const r = this.parseText(s, ctx, cloneState(st), { env });
    ctx.rawDepth--;
    ctx.align = outerAlign;
    this.envStack.pop();
    if (r === 'end') this.pushERT(ctx, st, `\\end{${env}}`);
  }

  /* ---------------------------------------------------------- layout pages */

  /**
   * `\begin{frame}[opts] … \end{frame}` holding OverLyX layout objects (\begin{olbox}, \olshape,
   * \olimage, \begin{olgroup}, \begin{olraw}, \olpage, \note) → a paragraph of layout OLPage whose
   * items are the object insets, in drawing order. Anything else in the frame is kept as unplaced
   * raw LaTeX where it stood. A frame without layout objects is left to beamer's Frame layout.
   */
  private tryLayoutPage(s: Scanner, ctx: TextCtx): boolean {
    const save = s.pos;
    const opts = s.readOptional();
    const inner = s.readUntilEnd('frame');
    if (!LAYOUT_OBJECT_RE.test(inner)) { s.pos = save; return false; }
    const sc = new Scanner(inner);
    const items = this.parseLayoutObjects(sc, null);
    let props = items.find(it => it.kind === 'inset' && it.inset.type === 'Leaf' && it.inset.name === PAGE_PROPS_INSET);
    if (!props) { props = { kind: 'inset', font: {}, inset: { type: 'Leaf', name: PAGE_PROPS_INSET, arg: '', params: ['keys ', `frame ${opts ?? ''}`] } }; items.unshift(props); }
    else if (props.kind === 'inset' && props.inset.type === 'Leaf') { props.inset.params.push(`frame ${opts ?? ''}`); items.splice(items.indexOf(props), 1); items.unshift(props); }
    this.endPar(ctx);
    ctx.pars.push({ layout: PAGE_LAYOUT, depth: 0, params: {}, items });
    ctx.cur = null;
    return true;
  }

  /** `\begin{olmaster}{keys} … \end{olmaster}` (the environment's name has been read) → a paragraph of layout OLPage of role master. */
  private layoutMaster(s: Scanner, ctx: TextCtx): void {
    const keys = s.readGroup() ?? '';
    const inner = s.readUntilEnd('olmaster');
    const items = this.parseLayoutObjects(new Scanner(inner), null)
      .filter(it => !(it.kind === 'inset' && 'name' in it.inset && (it.inset.name === PAGE_PROPS_INSET || it.inset.name === NOTES_INSET)));
    items.unshift({ kind: 'inset', font: {}, inset: { type: 'Leaf', name: PAGE_PROPS_INSET, arg: '', params: ['keys ' + keys, 'role master'] } });
    this.endPar(ctx);
    ctx.pars.push({ layout: PAGE_LAYOUT, depth: 0, params: {}, items });
    ctx.cur = null;
  }

  /** The objects of a page (or of a group, until `\end{olgroup}`). */
  private parseLayoutObjects(sc: Scanner, endEnv: string | null): Item[] {
    const items: Item[] = [];
    const leaf = (name: string, params: string[]): Item => ({ kind: 'inset', font: {}, inset: { type: 'Leaf', name, arg: '', params } });
    const unplaced = (latex: string) => { if (latex.trim()) items.push(leaf('OLRaw', ['keys ', 'latex ' + JSON.stringify(latex.replace(/^\s*\n|\s+$/g, '')), 'placed false'])); };
    for (;;) {
      const start = sc.pos;
      while (sc.pos < sc.s.length && /\s/.test(sc.s[sc.pos])) sc.pos++;
      if (sc.pos >= sc.s.length) break;
      const rest = sc.s.slice(sc.pos, sc.pos + 20);
      if (endEnv && rest.startsWith(`\\end{${endEnv}}`)) { sc.pos += `\\end{${endEnv}}`.length; break; }
      const m = /^\\(?:begin\{(olbox|olgroup|olraw)\}|(olshape|olimage|olpage|note)(?![a-zA-Z]))/.exec(rest);
      if (!m) {
        // raw LaTeX up to the next object (or the end of the group / page)
        LAYOUT_NEXT_RE.lastIndex = sc.pos;
        const nx = LAYOUT_NEXT_RE.exec(sc.s);
        let end = nx ? nx.index + nx[0].indexOf('\\') : sc.s.length;
        if (endEnv) { const e = sc.s.indexOf(`\\end{${endEnv}}`, sc.pos); if (e >= 0 && e < end) end = e; }
        if (end <= sc.pos) end = sc.s.length;
        unplaced(sc.s.slice(start, end));
        sc.pos = end;
        continue;
      }
      const env = m[1], cmd = m[2];
      sc.pos += m[0].length;
      if (env === 'olbox') {
        const keys = sc.readGroup() ?? '';
        const pars = this.parseInsetEnv(sc, 'olbox', 'Plain Layout');
        items.push({ kind: 'inset', font: {}, inset: { type: 'Text', name: 'OLBox', arg: '', params: ['keys ' + keys], paragraphs: pars } });
      } else if (env === 'olgroup') {
        const keys = sc.readGroup() ?? '';
        const children = this.parseLayoutObjects(sc, 'olgroup');
        items.push({ kind: 'inset', font: {}, inset: { type: 'Text', name: 'OLGroup', arg: '', params: ['keys ' + keys], paragraphs: [{ layout: GROUP_LAYOUT, depth: 0, params: {}, items: children }] } });
      } else if (env === 'olraw') {
        const keys = sc.readGroup() ?? '';
        const latex = sc.readUntilEnd('olraw');
        items.push(leaf('OLRaw', ['keys ' + keys, 'latex ' + JSON.stringify(latex.replace(/^[ \t]*\n/, '').replace(/\n[ \t]*$/, ''))]));
      } else if (cmd === 'olshape') {
        const keys = sc.readGroup() ?? '';
        const d = sc.readGroup() ?? '';
        items.push(leaf('OLShape', ['keys ' + keys, 'path ' + d.replace(/\s+/g, ' ').trim()]));
      } else if (cmd === 'olimage') {
        const keys = sc.readGroup() ?? '';
        const src = sc.readGroup() ?? '';
        items.push(leaf('OLImage', ['keys ' + keys, 'src ' + src.trim()]));
      } else if (cmd === 'olpage') {
        items.push(leaf(PAGE_PROPS_INSET, ['keys ' + (sc.readGroup() ?? '')]));
      } else if (cmd === 'note') {
        const opt = sc.readOptional();
        const text = sc.readGroup();
        if (text === null || opt !== null) { unplaced(sc.s.slice(start, sc.pos)); continue; }
        items.push({ kind: 'inset', font: {}, inset: { type: 'Text', name: NOTES_INSET, arg: '', params: [], paragraphs: this.parseInsetString(text, 'Plain Layout') } });
      }
    }
    return items;
  }

  /** \begin{minipage}[pos][height][inner]{width} (the environment name has been read) → a Box inset. */
  private handleMinipage(s: Scanner, ctx: TextCtx, st: State, arg: 'Frameless' | 'Boxed'): void {
    const pos = s.readOptional();
    const height = s.readOptional();
    const innerPos = height !== null ? s.readOptional() : null;
    // the writer subtracts the frame from a full-width box: take that back
    const width = (s.readGroup() ?? '\\columnwidth').replace(/(\s*-\s*2\\fboxsep\s*-\s*2\\fboxrule)+\s*$/, '').replace(/(\s*-\s*2\\FrameSep\s*-\s*2\\FrameRule)+\s*$/, '');
    // (LaTeX's minipage is centred on the line when no position is given, as \parbox is)
    const p = (pos ?? 'c').trim() || 'c';
    const params = [`position "${p}"`, 'hor_pos "c"', 'has_inner_box 1', `inner_pos "${(innerPos ?? p).trim()}"`, 'use_parbox 0', 'use_makebox 0', `width "${lyxLength(width)}"`, 'special "none"', `height "${height ? lyxLength(height) : '1in'}"`, `height_special "${height ? 'none' : 'totalheight'}"`, 'thickness "0.4pt"', 'separation "3pt"', 'shadowsize "4pt"', 'framecolor "black"', 'backgroundcolor "none"'];
    const pars = this.parseInsetEnv(s, 'minipage', 'Plain Layout', st);
    // the writer adds \noindent in front of a full-width box itself
    const ert = lastErtParagraph(ctx);
    if (ert) {
      const t = ertText([ert]);
      if (/\\noindent\s*$/.test(t)) { setErtText(ert, t.replace(/\\noindent\s*$/, '')); if (!ertText([ert])) ctx.cur!.items.pop(); }
    } else if (ctx.cur && !ctx.cur.items.length && ctx.cur.params.noindent) delete ctx.cur.params.noindent;
    else if (!ctx.cur && ctx.noindent) ctx.noindent = false;
    this.pushInset(ctx, st, { type: 'Text', name: 'Box', arg, params, status: 'open', paragraphs: pars });
  }

  private handleParbox(s: Scanner, ctx: TextCtx, st: State): boolean {
    const save = s.pos;
    const pos = s.readOptional();
    const height = pos !== null ? s.readOptional() : null;
    const innerPos = height !== null ? s.readOptional() : null;
    const width = s.readGroup();
    s.skipBlanks();
    if (width === null || s.peekChar() !== '{') { s.pos = save; return false; }
    const p = (pos ?? 'c').trim() || 'c';
    const params = [`position "${p}"`, 'hor_pos "c"', 'has_inner_box 1', `inner_pos "${(innerPos ?? p).trim()}"`, 'use_parbox 1', 'use_makebox 0', `width "${lyxLength(width)}"`, 'special "none"', `height "${height ? lyxLength(height) : '1in'}"`, `height_special "${height ? 'none' : 'totalheight'}"`, 'thickness "0.4pt"', 'separation "3pt"', 'shadowsize "4pt"', 'framecolor "black"', 'backgroundcolor "none"'];
    const pars = this.parseInsetGroup(s, 'Plain Layout', st);
    this.pushInset(ctx, st, { type: 'Text', name: 'Box', arg: 'Frameless', params, status: 'open', paragraphs: pars });
    return true;
  }

  private floatOf(env: string): { type: string; wide: boolean; sideways: boolean } | null {
    let name = env;
    const wide = name.endsWith('*');
    if (wide) name = name.slice(0, -1);
    const sideways = name.startsWith('sideways');
    if (sideways) name = name.slice(8);
    if (!this.dc.floats.has(name)) return null;
    return { type: name, wide, sideways };
  }

  /** \begin{itemize} / \begin{quote} / \begin{theorem} ...: paragraphs of the style, nested by depth. */
  private handleEnvLayout(s: Scanner, ctx: TextCtx, st: State, env: string, style: LayoutStyle): void {
    const beginPos = s.pos - `\\begin{${env}}`.length;
    this.endPar(ctx);
    const isItem = style.latexType === 'Item_Environment' || style.latexType === 'List_Environment' || style.latexType === 'Bib_Environment';
    // (an alignment declared inside ends with the environment, as in TeX)
    const saved = { layout: ctx.layout, depth: ctx.depth, nestDepth: ctx.nestDepth, envLayout: ctx.envLayout, itemStyle: ctx.itemStyle, envStart: ctx.envStart, align: ctx.align };
    // a nested environment needs a paragraph of the enclosing one to hang from
    this.hangFrom(ctx);
    const depth = ctx.nestDepth;
    // environment arguments → Argument insets of the first paragraph
    const args: TextInset[] = [];
    if (style.latexType === 'Bib_Environment' || style.labelType === 'Bibliography') s.readGroup();
    else if (style.latexType === 'List_Environment' && style.latexParam === '') { const g = s.readGroup(); if (g !== null && g.trim()) args.push(argumentInset('listpreamble:1', this.parseInsetString(g, 'Plain Layout'))); }
    if (style.args.size) args.push(...this.readArguments(s, style.args));
    // right after an environment of the same style: a separator keeps the two apart (else the
    // writer merges them — two frames would become one); LyX's plain one is written as "%"
    const last = [...ctx.pars].reverse().find(p => p.depth <= depth);
    if (last && last.layout === style.name && last.depth === depth && ctx.pars.indexOf(last) >= (ctx.envStart ?? 0)) {
      const between = this.lastEnvEnd?.src === s.s ? s.s.slice(this.lastEnvEnd.pos, beginPos) : '';
      const kind = /\n[ \t]*\n/.test(between) ? 'parbreak' : 'plain';
      ctx.pars.push({ layout: ctx.base, depth, params: {}, items: [{ kind: 'inset', font: {}, inset: { type: 'Leaf', name: 'Separator', arg: kind, params: [] } }] });
    }
    ctx.layout = style.name; ctx.depth = depth; ctx.nestDepth = depth + 1; ctx.envLayout = style.name; ctx.itemStyle = isItem ? style : null;
    ctx.envStart = ctx.pars.length;
    // the writer writes the \begin outside the environment's first paragraph (sources)
    if (ctx === this.root) this.pendingStart = null;
    // beamer's frame subtitle, \begin{frame}{Title}{Subtitle}: LyX's FrameSubtitle paragraph
    let subtitle: string | null = null;
    if (env === 'frame' && args.some(a => a.arg === '4') && this.dc.styles.has('FrameSubtitle')) {
      const save = s.pos;
      s.skipBlanks();
      subtitle = s.peekChar() === '{' ? s.readGroup() : null;
      if (subtitle === null) s.pos = save;
    }
    this.envStack.push(env);
    if (isItem) {
      // Declarations and comments before the first \item belong to the environment, not an
      // extra item. Use the normal parser to find the real item (ignoring commands in groups,
      // comments and nested environments), then keep the preamble verbatim on its first item.
      const preambleStart = s.pos;
      const stop: Stop = { env, item: true };
      let r = this.parseText(s, ctx, cloneState(st), stop);
      if (r === 'item') {
        this.endPar(ctx);
        ctx.pars.splice(ctx.envStart);
        const preamble = s.s.slice(preambleStart, stop.itemStart).trim();
        if (preamble) args.push({ ...argumentInset('listpreamble:raw', ertParagraphs(preamble)), status: 'collapsed' });
        // The writer emits the preamble outside the first paragraph's source span too.
        if (ctx === this.root) this.pendingStart = stop.itemStart!;
      }
      let first = true;
      const overlay = [...style.args.values()].some(a => a.id.startsWith('item:') && a.leftDelim === '<');
      while (r === 'item') {
        // beamer: \item<2-> and \item<2->[label] (the overlay specification is an argument of the item)
        const itemArgs = overlay ? this.readArguments(s, new Map([...style.args].filter(([id, a]) => id.startsWith('item:') && a.leftDelim === '<')), 'item:') : [];
        const opt = s.readOptional();
        if (overlay && !itemArgs.length) itemArgs.push(...this.readArguments(s, new Map([...style.args].filter(([id, a]) => id.startsWith('item:') && a.leftDelim === '<')), 'item:'));
        const par = this.newPar(ctx, style.name, depth);
        if (first) { for (const a of args) par.items.push({ kind: 'inset', font: {}, inset: a }); first = false; }
        for (const a of itemArgs) par.items.push({ kind: 'inset', font: {}, inset: a });
        if (opt !== null) {
          const labelArg = [...style.args.values()].find(a => a.id.startsWith('item:') && (a.leftDelim || '[') === '[');
          if (style.labelType === 'Manual') {
            // description-like: the label is the first word(s) of the paragraph, spaces protected
            this.pushLabelWords(ctx, cloneState(st), opt);
          } else if (style.latexType === 'Bib_Environment') {
            /* handled below */
          } else {
            par.items.push({ kind: 'inset', font: {}, inset: argumentInset(labelArg?.id ?? 'item:1', this.parseInsetString(opt, 'Plain Layout')) });
          }
        }
        if (style.latexType === 'Bib_Environment' || style.labelType === 'Bibliography') {
          // \bibitem[label]{key}
          const key = s.readGroup() ?? '';
          const params = ['LatexCommand bibitem'];
          if (opt !== null) params.push('label ' + quote(opt));
          params.push('key ' + quote(key.trim()), 'literal "true"');
          par.items.push({ kind: 'inset', font: {}, inset: { type: 'Leaf', name: 'CommandInset', arg: 'bibitem', params } });
        }
        s.skipBlanks();
        // paragraphs after a blank line inside the item continue at depth + 1
        ctx.layout = 'Standard'; ctx.depth = depth + 1;
        r = this.parseText(s, ctx, cloneState(st), { env, item: true });
        ctx.layout = style.name; ctx.depth = depth;
      }
    } else {
      if (subtitle !== null) {
        // the frame's own (empty) first paragraph, then the subtitle nested in it
        this.newPar(ctx, style.name, depth);
        this.endPar(ctx);
        const sp = this.newPar(ctx, 'FrameSubtitle', depth + 1);
        ctx.cur = sp;
        const sub = new Scanner(subtitle);
        this.parseText(sub, ctx, { font: {}, change: st.change }, {});
        this.endPar(ctx);
        s.skipBlanks();
      }
      const r0 = this.parseText(s, ctx, cloneState(st), { env });
      void r0;
      if (args.length) {
        let firstPar = ctx.pars.slice(ctx.envStart).find(p => p.layout === style.name && p.depth === depth);
        // a frame with only nested content (a title, a list): its own first paragraph holds the arguments
        if (!firstPar) { firstPar = { layout: style.name, depth, params: {}, items: [] }; ctx.pars.splice(ctx.envStart!, 0, firstPar); }
        firstPar.items.unshift(...args.map(a => ({ kind: 'inset' as const, font: {}, inset: a })));
      }
    }
    this.envStack.pop();
    this.endPar(ctx);
    this.lastEnvEnd = { src: s.s, pos: s.pos };
    Object.assign(ctx, saved);
  }

  private handleColumnEnv(s: Scanner, ctx: TextCtx, st: State): void {
    this.endPar(ctx);
    this.hangFrom(ctx);
    const par = this.newPar(ctx, 'Column', ctx.nestDepth);
    const opt = s.readOptional();
    if (opt !== null) par.items.push({ kind: 'inset', font: {}, inset: argumentInset('1', this.parseInsetString(opt, 'Plain Layout')) });
    s.skipBlanks();
    if (s.peekChar() === '{') {
      s.pos++;
      ctx.cur = par;
      this.parseText(s, ctx, { font: {}, change: st.change }, { close: true });
    }
    this.endPar(ctx);
    const saved = { layout: ctx.layout, depth: ctx.depth };
    this.envStack.push('column');
    this.parseText(s, ctx, cloneState(st), { env: 'column' });
    this.envStack.pop();
    this.endPar(ctx);
    Object.assign(ctx, saved);
  }

  /** Nested material (an environment, an auto-nested command) needs a paragraph of the enclosing environment to hang from. */
  private hangFrom(ctx: TextCtx): void {
    if (!ctx.envLayout) return;
    const mine = ctx.pars.slice(ctx.envStart ?? 0);
    if (!mine.some(p => p.layout === ctx.envLayout && p.depth === ctx.nestDepth - 1)) {
      ctx.pars.push({ layout: ctx.envLayout, depth: ctx.nestDepth - 1, params: {}, items: [] });
    }
  }

  /** "\item[foo bar] text" in a description: "foo~bar text" (LyX's manual label). */
  private pushLabelWords(ctx: TextCtx, st: State, label: string): void {
    const pars = this.parseInsetString(label, 'Plain Layout');
    const par = this.ensurePar(ctx);
    for (const it of pars[0].items) {
      if (it.kind === 'text') {
        const words = it.text.split(' ');
        words.forEach((w, i) => {
          if (i > 0) par.items.push({ kind: 'inset', font: { ...it.font }, inset: { type: 'Leaf', name: 'space', arg: '~', params: [] } });
          if (w) par.items.push({ ...it, text: w });
        });
      } else par.items.push(it);
    }
    this.pushText(ctx, st, ' ');
  }
}

/* ------------------------------------------------------------ helpers */

function sameFont(a: FontState, b: FontState): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if ((a as Record<string, unknown>)[k] !== (b as Record<string, unknown>)[k]) return false;
  return true;
}
function sameChange(a?: Change, b?: Change): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.type === b.type && a.author === b.author && a.time === b.time;
}

/** Insets the writer starts on a line of their own (a blank before them is not written). */
function ownLineBefore(ins: Inset): boolean {
  if (ins.type === 'Formula') return !ins.inline;
  if (ins.type === 'FormulaMacro') return true;
  if (ins.type === 'Text') return ins.name === 'Float' || ins.name === 'Wrap';
  if (ins.type === 'Leaf') return ins.name === 'CommandInset' && (ins.arg === 'bibtex');
  return false;
}
/** Insets after which the writer breaks the line (a blank after them is not written). */
function ownLineAfter(ins: Inset): boolean {
  if (ownLineBefore(ins)) return true;
  if (ins.type === 'Leaf') return ins.name === 'Newline' || ins.name === 'VSpace' || ins.name === 'Separator' || ins.name === 'FloatList';
  return false;
}

/** The last paragraph of an ERT inset that ends the current paragraph (single-paragraph ERT only). */
function lastErtParagraph(ctx: TextCtx): Paragraph | null {
  const p = ctx.cur;
  if (!p || !p.items.length) return null;
  const last = p.items[p.items.length - 1];
  if (last.kind !== 'inset' || last.inset.type !== 'Text' || last.inset.name !== 'ERT' || last.inset.paragraphs.length !== 1) return null;
  return last.inset.paragraphs[0];
}
function setErtText(p: Paragraph, text: string): void {
  p.items = text ? [{ kind: 'text', text, font: {} }] : [];
}

function lastIsERT(ctx: TextCtx): boolean {
  const p = ctx.cur;
  if (!p || !p.items.length) return false;
  const last = p.items[p.items.length - 1];
  return last.kind === 'inset' && last.inset.type === 'Text' && last.inset.name === 'ERT';
}

/** The raw LaTeX directly before the cursor ends in a bare script character (^ or _). */
function lastERTEndsWithScript(ctx: TextCtx): boolean {
  const p = ctx.cur;
  if (!p || !p.items.length) return false;
  const last = p.items[p.items.length - 1];
  if (last.kind !== 'inset' || last.inset.type !== 'Text' || last.inset.name !== 'ERT') return false;
  return /[\^_]$/.test(ertText(last.inset.paragraphs));
}

/** Whether a `%` in `s` starts a comment (`escaped`: the text before ended in a backslash that takes the first character), and whether `s` ends in such a backslash. */
function scanComment(s: string, escaped: boolean): { comment: boolean; escaped: boolean } {
  let i = escaped ? 1 : 0;
  for (; i < s.length; i++) { if (s[i] === '\\') { i++; continue; } if (s[i] === '%') return { comment: true, escaped: false }; }
  return { comment: false, escaped: i > s.length };
}

/** The inner paragraphs of a body paragraph that is nothing but one collapsed ERT of pure
 *  comment lines (every line '%…' or empty), or null. */
function commentOnlyErt(p: Paragraph): Paragraph[] | null {
  if (p.items.length !== 1 || Object.keys(p.params).length) return null;
  const it = p.items[0];
  if (it.kind !== 'inset' || it.change || Object.keys(it.font ?? {}).length) return null;
  const ins = it.inset;
  if (ins.type !== 'Text' || ins.name !== 'ERT' || ins.status !== 'collapsed') return null;
  for (const par of ins.paragraphs) {
    if (par.items.some(x => x.kind !== 'text')) return null;
    const line = par.items.map(x => (x.kind === 'text' ? x.text : '')).join('');
    if (line && !line.startsWith('%')) return null;
  }
  return ins.paragraphs;
}

/** Consecutive comment-only paragraphs collapse into ONE TeX-Code inset: a commented-out block
 *  (a "% \widemath{…}" over many lines, remarks separated by blank lines) otherwise renders as a
 *  tall pile of one-line "TeX Code" buttons in the editor. The blank line between the source
 *  paragraphs becomes an empty line inside the ERT (the writer's parbreakIsNewline turns it back
 *  into exactly one blank line), so the written file stays byte-identical. */
function mergeCommentErts(pars: Paragraph[], merged?: (into: Paragraph, from: Paragraph) => void): void {
  for (let i = 1; i < pars.length; i++) {
    const prev = pars[i - 1], cur = pars[i];
    if (prev.layout !== cur.layout || prev.depth !== cur.depth) continue;
    const a = commentOnlyErt(prev), b = commentOnlyErt(cur);
    if (!a || !b) continue;
    a.push({ layout: 'Plain Layout', depth: 0, params: {}, items: [] }, ...b);
    merged?.(prev, cur);
    pars.splice(i, 1);
    i--;
  }
}

function ertParagraphs(text: string): Paragraph[] {
  return text.split('\n').map(line => ({ layout: 'Plain Layout', depth: 0, params: {}, items: line ? [{ kind: 'text', text: line, font: {} } as Item] : [] }));
}
/** url's arguments are literal: neither % nor backslashes start TeX tokens. */
function readPathArgument(s: Scanner): { text: string; delimiter: string } | null {
  const delimiter = s.peekChar();
  // Leave TikZ's \path[options] / \path (coordinates) / \path node … as code.
  if (!delimiter || (delimiter !== '{' && /[\sA-Za-z0-9\\()[\]<>}]/.test(delimiter))) return null;
  let depth = 1;
  for (let i = s.pos + 1; i < s.s.length; i++) {
    const c = s.s[i];
    if (c === '\n' && s.s[i + 1] === '\n') return null;
    if (delimiter === '{' && c === '{') depth++;
    if (delimiter === '{' ? c === '}' && --depth === 0 : c === delimiter) {
      const text = s.s.slice(s.pos + 1, i);
      s.pos = i + 1;
      return { text, delimiter };
    }
  }
  return null;
}

/** A `{…}` argument read literally (balanced braces, nothing else special); null, nothing consumed, when there is none on this line. */
function readLiteralGroup(s: Scanner): string | null {
  const save = s.pos;
  s.skipBlanks();
  const arg = s.peekChar() === '{' ? readPathArgument(s) : null;
  if (arg && !arg.text.includes('\n')) return arg.text;
  s.pos = save;
  return null;
}

/** The text of a paragraph's last item, when it is text or raw LaTeX (what a push may append to). */
function tailText(p: Paragraph | null): string | null {
  const last = p?.items[p.items.length - 1];
  return last ? itemText(last) : null;
}
function itemText(it: Item): string | null {
  if (it.kind === 'text') return it.text;
  return it.kind === 'inset' && it.inset.type === 'Text' && it.inset.name === 'ERT' ? ertText(it.inset.paragraphs) : null;
}

function ertText(pars: Paragraph[]): string {
  return pars.map(p => p.items.map(it => (it.kind === 'text' ? it.text : '')).join('')).join('\n');
}
function appendErtText(p: Paragraph, text: string): void {
  const last = p.items[p.items.length - 1];
  if (last && last.kind === 'text') last.text += text;
  else p.items.push({ kind: 'text', text, font: {} });
}
function appendErtLines(pars: Paragraph[], text: string): void {
  pars.push(...ertParagraphs(text));
}

function setParam(params: string[], key: string, value: string): void {
  const i = params.findIndex(l => l === key || l.startsWith(key + ' '));
  if (i >= 0) params[i] = key + ' ' + value; else params.push(key + ' ' + value);
}

function argumentInset(id: string, pars: Paragraph[]): TextInset {
  return { type: 'Text', name: 'Argument', arg: id, params: [], status: 'open', paragraphs: pars };
}

function refInset(cmd: string, ref: string, o: { caps?: boolean; plural?: boolean; nolink?: boolean; tuple?: string; package?: string }): LeafInset {
  return { type: 'Leaf', name: 'CommandInset', arg: 'ref', params: ['LatexCommand ' + cmd, 'reference ' + quote(ref), `plural "${o.plural ? 'true' : 'false'}"`, `caps "${o.caps ? 'true' : 'false'}"`, 'noprefix "false"', `nolink "${o.nolink ? 'true' : 'false'}"`, ...(o.tuple ? ['tuple ' + quote(o.tuple)] : []), ...(o.package ? ['package ' + quote(o.package)] : [])] };
}

/** InsetLayout name → LyX inset name / argument ("Note:Comment" → Note Comment, "Flex:URL" → Flex URL). */
function insetNameOf(il: InsetLayout): { name: string; arg: string } {
  const [head, ...rest] = il.name.split(':');
  const arg = rest.join(':');
  switch (head) {
    case 'Foot': return { name: 'Foot', arg: '' };
    case 'Script': return { name: 'script', arg };
    case 'Caption': return { name: 'Caption', arg: arg || 'Standard' };
    default: return { name: head, arg };
  }
}

function graphicsInset(filename: string, options: string): LeafInset {
  const params: string[] = ['\tfilename ' + filename];
  let width = '', height = '', scale = '', angle = '';
  let keep = false, clip = false, draft = false;
  const special: string[] = [];
  for (const o of splitOptions(options)) {
    const eq = o.indexOf('=');
    const k = (eq < 0 ? o : o.slice(0, eq)).trim();
    const v = eq < 0 ? '' : o.slice(eq + 1).trim();
    if (!k) continue;
    switch (k) {
      case 'width': width = lyxLength(v); break;
      case 'height': case 'totalheight': height = lyxLength(v); break;
      case 'scale': scale = String(Number((parseFloat(v) * 100).toFixed(2))); break;
      case 'keepaspectratio': keep = true; break;
      case 'angle': angle = v; break;
      case 'clip': clip = true; break;
      case 'draft': draft = true; break;
      default: special.push(o.trim());
    }
  }
  if (scale) params.push('\tscale ' + scale);
  if (width) params.push('\twidth ' + width);
  if (height) params.push('\theight ' + height);
  if (keep) params.push('\tkeepAspectRatio');
  if (angle) params.push('\trotateAngle ' + angle);
  if (draft) params.push('\tdraft');
  if (clip) params.push('\tclip');
  if (special.length) params.push('\tspecial ' + special.join(','));
  return { type: 'Leaf', name: 'Graphics', arg: '', params };
}

function splitOptions(s: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = '';
  for (const c of s) {
    if (c === '{') depth++;
    else if (c === '}') depth--;
    if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/** A \newcommand / \def / \global\long\def definition starting at `start`; returns its text and end. */
export function readMacroDefinition(s: string, start: number): { text: string; end: number } | null {
  const head = /^(?:\\global\s*)?(?:\\long\s*)?(?:\\outer\s*)?(?:\\protected\s*)?\\(newcommand\*?|renewcommand\*?|providecommand\*?|newcommandx\*?|renewcommandx\*?|def|edef|gdef|DeclareMathOperator\*?)\s*/.exec(s.slice(start));
  if (!head) return null;
  let i = start + head[0].length;
  // name
  let m = /^(\{\s*\\[A-Za-z@]+\s*\}|\\[A-Za-z@]+|\\.)/.exec(s.slice(i));
  if (!m) return null;
  i += m[0].length;
  const kind = head[1];
  if (kind.startsWith('def') || kind === 'edef' || kind === 'gdef') {
    while (i < s.length && s[i] !== '{') { if (s[i] === '\n' && s[i + 1] === '\n') return null; i++; }
  } else {
    for (;;) {
      const o = /^\s*\[[^\]]*\]/.exec(s.slice(i));
      if (!o) break;
      i += o[0].length;
    }
    while (i < s.length && (s[i] === ' ' || s[i] === '\t' || s[i] === '\n')) i++;
    if (s[i] !== '{') {
      m = /^\\[A-Za-z@]+|^./.exec(s.slice(i));
      if (!m) return null;
      return { text: s.slice(start, i + m[0].length), end: i + m[0].length };
    }
  }
  if (s[i] !== '{') return null;
  const end = groupEnd(s, i);
  return { text: s.slice(start, end), end };
}

/* ------------------------------------------------------------ entry point */

const unicodeCache = new Map<string, UnicodeDB>();
const langCache = new Map<string, LanguageDB>();

function libDir(layoutDir: string): string { return join(layoutDir, '..'); }

/** Direct title declarations only: comments, macro bodies and hooks are not declarations. */
function preambleTitleCommands(preamble: string, dc: DocumentClass): string {
  const fields = new Map<string, string>();
  const names = new Set([...dc.styles.values()].filter(s => s.inTitle && s.latexType === 'Command' && !s.latexParam).map(s => s.latexName));
  const s = new Scanner(preamble);
  while (!s.eof) {
    const t = s.next();
    if (t.kind === 'open') { s.pos = groupEnd(preamble, t.start); continue; }
    if (t.kind !== 'cs') continue;
    const definition = readMacroDefinition(preamble, t.start);
    if (definition) { s.pos = definition.end; continue; }
    if (!names.has(t.value)) continue;
    s.readOptional(); // a short running title is not the printed title
    const g = s.readGroup();
    if (g !== null) fields.set(t.value, g.replace(/\\and\b/g, '\\\\'));
  }
  if (!fields.has('title')) return '';
  if (names.has('date') && !fields.has('date')) fields.set('date', '\\today');
  const order = ['title', 'subtitle', 'author', 'institute', ...fields.keys()].filter((name, i, all) => name !== 'date' && all.indexOf(name) === i);
  order.push('date');
  return order.filter(name => fields.has(name)).map(name => `\\${name}{${fields.get(name)}}`).join('\n');
}

/** Draw title declarations from the current header without copying derived content into the body. */
export function parseTexTitle(headerLines: string[], opts: ParseTexOptions = {}): Paragraph[] {
  const header = { lines: headerLines };
  const preamble = (headerBlock(header, 'preamble') ?? []).join('\n');
  const layoutDir = opts.layoutDir ?? DEFAULT_LAYOUT_DIR;
  const dc = loadDocumentClass(headerValue(header, 'textclass') ?? 'article', headerBlock(header, 'modules') ?? [], layoutDir, opts.localDirs);
  const commands = preambleTitleCommands(preamble, dc);
  if (!commands) return [];
  const lib = libDir(layoutDir);
  const unicode = unicodeCache.get(lib) ?? loadUnicodeSymbols(join(lib, 'unicodesymbols'));
  const langs = langCache.get(lib) ?? loadLanguages(join(lib, 'languages'));
  unicodeCache.set(lib, unicode); langCache.set(lib, langs);
  return new BodyParser(dc, unicode, langs, preambleFacts(preamble, opts.readFile), {
    language: headerValue(header, 'language') ?? 'english', quotes: headerValue(header, 'quotes_style') ?? 'english',
  }).parseBody(commands);
}

export function parseTex(text: string, opts: ParseTexOptions = {}): ParseTexResult {
  if (text.startsWith('\ufeff')) text = text.slice(1);
  text = text.replace(/\r\n/g, '\n');
  const layoutDir = opts.layoutDir ?? DEFAULT_LAYOUT_DIR;
  const lib = libDir(layoutDir);
  let unicode = unicodeCache.get(lib);
  if (!unicode) { unicode = loadUnicodeSymbols(join(lib, 'unicodesymbols')); unicodeCache.set(lib, unicode); }
  let langs = langCache.get(lib);
  if (!langs) { langs = loadLanguages(join(lib, 'languages')); langCache.set(lib, langs); }

  const split = splitDocument(text);
  const warnings: string[] = [];
  const settings = split.settings;
  const facts = preambleFacts(split.userPreamble, opts.readFile);
  const setStr = (k: string): string | undefined => (typeof settings[k] === 'string' || typeof settings[k] === 'number' || typeof settings[k] === 'boolean' ? String(settings[k]) : undefined);

  // header
  let headerLines: string[];
  let textclass: string;
  let modules: string[] = Array.isArray(settings.modules) ? (settings.modules as unknown[]).map(String) : [];
  const masterValue = (k: string): string | undefined => {
    const l = opts.masterHeader?.find(x => x.startsWith('\\' + k + ' '));
    return l?.slice(k.length + 2);
  };
  if (!split.hasDocument && opts.masterHeader) {
    headerLines = opts.masterHeader.filter(l => !l.startsWith('\\author '));
    textclass = masterValue('textclass') ?? 'article';
    const ms = opts.masterHeader.indexOf('\\begin_modules'), me = opts.masterHeader.indexOf('\\end_modules');
    if (ms >= 0 && me > ms) modules = opts.masterHeader.slice(ms + 1, me);
  } else {
    textclass = setStr('textclass') ?? (split.className ? textclassForLatexClass(split.className, layoutDir, opts.localDirs) ?? split.className : 'article');
    headerLines = [];
  }
  // the document's own \newtheorem environments (preamble or body) become theorem layouts — a child
  // document's are its master's (declared in the master's preamble: \begin{theorem} in an \input
  // chapter is the master's theorem, not raw TeX)
  const masterPreamble = !split.hasDocument && opts.masterHeader ? (headerBlock({ lines: opts.masterHeader }, 'preamble') ?? []).join('\n') : '';
  const dc = applyDocumentTheorems(loadDocumentClass(textclass, modules, layoutDir, opts.localDirs), masterPreamble + '\n' + split.userPreamble + '\n' + split.body, layoutDir, opts.localDirs);
  if (dc.warnings.length) warnings.push(...dc.warnings);

  // derived settings: what the preamble's packages imply where the settings line does not say —
  // natbib or biblatex citations, hyperref, cleveref, fontspec (built with XeTeX), babel's
  // language. They take effect (the build's engine, how citations and references are written)
  // also in a file OverLyX wrote, whose preamble may have gained a package since (by hand, from an
  // agent, from git); they are not written into the file's settings line (core tex/preserve.ts
  // keeps the file's line and changes only the settings that changed), so the next open derives
  // them again from what the preamble then loads.
  const derived: Record<string, string> = {};
  const body = split.body;
  if (!setStr('cite_engine')) {
    if (facts.packages.has('biblatex')) { derived.cite_engine = 'biblatex'; derived.cite_engine_type = 'authoryear'; }
    else if (facts.packages.has('natbib') || dc.provides.has('natbib') || dc.provides.has('natbib-internal') || usesNatbib(body, facts.packages)) {
      derived.cite_engine = 'natbib';
      derived.cite_engine_type = /numbers/.test(facts.packageOptions.get('natbib') ?? '') ? 'numerical' : 'authoryear';
    }
  }
  if (!setStr('crossref_package') && facts.packages.has('cleveref')) derived.crossref_package = 'cleveref';
  if (!setStr('use_hyperref') && facts.packages.has('hyperref')) derived.use_hyperref = 'true';
  if (!setStr('use_non_tex_fonts') && facts.packages.has('fontspec')) { derived.use_non_tex_fonts = 'true'; derived.default_output_format = 'pdf4'; }
  if (!setStr('biblio_style') && facts.bibliographystyle) derived.biblio_style = facts.bibliographystyle;
  if (!setStr('use_minted') && facts.packages.has('minted')) derived.use_minted = '1';
  if (!setStr('language')) {
    const babel = /\\usepackage\[([^\]]*)\]\{babel\}/.exec(split.userPreamble);
    if (babel) { const last = babel[1].split(',').map(x => x.trim()).filter(Boolean).pop(); const l = last && [...langs.entries()].find(([, v]) => v.babel === last); if (l) derived.language = l[0]; }
  }

  const language = setStr('language') ?? derived.language ?? masterValue('language') ?? 'english';
  const quotes = setStr('quotes_style') ?? masterValue('quotes_style') ?? 'english';
  const parser = new BodyParser(dc, unicode, langs, facts, { language, quotes });
  parser.hasPreambleTitle = !!preambleTitleCommands(split.userPreamble, dc);
  parser.absorbPreamble = split.hasDocument && /\\newtheorem/.test(body);
  { const at = split.bodyStart >= 0 ? split.bodyStart : text.indexOf(body); if (at > 0) { let n = 0; for (let i = 0; i < at; i++) if (text.charCodeAt(i) === 10) n++; parser.lineBase = n; } }
  parser.readFile = opts.readFile;
  const pars = parser.parseBody(body);
  warnings.push(...parser.warnings);
  let userPreamble = split.userPreamble;
  if (parser.absorbedPreamble.length) userPreamble = (userPreamble.replace(/\s+$/, '') + '\n' + parser.absorbedPreamble.join('\n')).replace(/^\n+/, '');
  mergeCommentErts(pars, (into, from) => { const e = parser.ends.get(from); if (e !== undefined) parser.ends.set(into, e); });
  const bodyRange = split.bodyStart >= 0 ? { start: split.bodyStart, end: split.bodyStart + body.length } : null;
  const sources = sourcesOf(pars, parser, body, bodyRange);
  // A freshly created document can contain only its title block. Give it an empty
  // body paragraph to type in; its null source keeps the untouched LaTeX unchanged.
  if (split.hasDocument && pars.length && pars.every(p => dc.styles.get(p.layout)?.inTitle === true)) {
    pars.push({ layout: dc.defaultStyle, depth: 0, params: {}, items: [] });
    sources.push(null);
  }

  const authors = [...parser.authors.entries()].map(([id, a]) => ({ id, name: a.name, email: a.email }));
  if (!split.hasDocument && opts.masterHeader) {
    for (const a of authors) headerLines.push(`\\author ${a.id} "${a.name}" ""`);
  } else {
    headerLines = makeHeaderLines({ textclass, options: split.classOptions, preamble: userPreamble, modules, settings, derived, authors });
  }
  const doc: LyxDocument = {
    preamble: split.head.replace(/\s+$/, '').split('\n').filter((l, i, a) => !(i === a.length - 1 && l === '')),
    format: 643,
    header: { lines: headerLines },
    body: pars.length ? pars : [{ layout: 'Standard', depth: 0, params: {}, items: [] }],
    trailer: split.trailer.replace(/^\n/, '').replace(/\s+$/, '') ? split.trailer.replace(/^\n/, '').replace(/\s+$/, '').split('\n') : [],
  };
  return { doc, warnings, fragment: !split.hasDocument, sources: pars.length ? sources : [null], bodyRange };
}

/** The body paragraphs' ranges in the whole text: increasing starts, ends trimmed of blanks. */
function sourcesOf(pars: Paragraph[], parser: BodyParser, body: string, range: { start: number } | null): ParseTexResult['sources'] {
  if (!range) return pars.map(() => null);
  let last = -1;
  const out = pars.map(p => {
    const start = parser.starts.get(p);
    if (start === undefined || start <= last || start >= body.length) return null;
    last = start;
    return { start, end: Math.max(start, Math.min(parser.ends.get(p) ?? start, body.length)) };
  });
  // a paragraph ends before the next one starts (a \bibliographystyle read while it was open), blanks trimmed
  let next = body.length;
  for (let i = out.length - 1; i >= 0; i--) {
    const s = out[i];
    if (!s) continue;
    let end = Math.max(s.start, Math.min(s.end, next));
    while (end > s.start && /\s/.test(body[end - 1])) end--;
    out[i] = { start: range.start + s.start, end: range.start + end };
    next = s.start;
  }
  return out;
}

/** A colour given with an xcolor model → '#rrggbb', or null when the model is not understood. */
export function colorFromModel(model: string, spec: string): string | null {
  const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  const nums = spec.split(',').map(x => Number(x.trim()));
  if (model === 'HTML') return /^[0-9a-fA-F]{6}$/.test(spec) ? '#' + spec.toLowerCase() : null;
  if (model === 'rgb' && nums.length === 3 && nums.every(Number.isFinite)) return '#' + nums.map(n => hex(n * 255)).join('');
  if (model === 'RGB' && nums.length === 3 && nums.every(Number.isFinite)) return '#' + nums.map(hex).join('');
  if (model === 'gray' && nums.length === 1 && Number.isFinite(nums[0])) return '#' + hex(nums[0] * 255).repeat(3);
  return null;
}
