/**
 * Math model → the LaTeX MathJax renders in the editor (client: editor/lyxmath/mathjax.ts).
 *
 * Every cell is wrapped in `\htmlClass{lm-c<id>}{…}` so the view can find the box of each cell in
 * MathJax's output, and (for the editor, `atoms: true`) every atom of a cell in `\htmlClass{lm-a}{…}`,
 * so that each atom has a box of its own — the cell wrapper's children, in order, are its atoms,
 * just like the MathRow LyX lays out from a MathData. `\htmlClass` is OverLyX's command: an mrow
 * with the class, which MathJax treats as transparent for the inter-atom spacing and bin
 * cancellation, so the rendering is unchanged; the glue between two atoms is a margin before the
 * second one. User macros with arguments are expanded from their definitions with the argument
 * cells wrapped too, so they stay editable in place. Constructs MathJax does not know are
 * approximated (see `sanitizeForMathjax`).
 */
import type { Atom, Cell, Grid, Hull, MacroTable } from './ast';
import { SYMBOLS } from './parse';
import { evalColor } from '../layout/colors';
import { approximateImageSymbols, approximateOverlapSymbols, approximateRaisebox, replaceCommand, readGroup, readBracket } from '../macros';
import mathjaxMacrosTable from './mathjax-macros.json';
import { writeCellLatex } from './write';

/** LyX predefined macros MathJax lacks, as macro definitions (scripts/gen-mathjax-macros.ts) */
const mathjaxTable = mathjaxMacrosTable as { macros: Record<string, string>; native: string[]; chars: string[] };
export const MATHJAX_BASE_MACROS: Record<string, string> = Object.fromEntries(Object.entries(mathjaxTable.macros).map(([k, v]) => ['\\' + k, v]));
/** command names MathJax renders natively or via MATHJAX_BASE_MACROS */
const MATHJAX_KNOWN = new Set<string>([...mathjaxTable.native, ...Object.keys(mathjaxTable.macros)]);
/**
 * argument-less commands MathJax knows (its character and delimiter maps) that LyX's table does not:
 * \lt, \gt, \And, upgreek's letters — the parser reads them as unknown commands; drawn, not shown as code
 */
const MATHJAX_CHARS = new Set<string>(mathjaxTable.chars);

export interface CellRef { id: number; owner: Atom | Hull; idx: number }

export interface TexContext {
  macros: MacroTable;
  /** registry of rendered cells, index = cell id */
  cells: CellRef[];
  /** `true` while rendering a macro's expansion template (its cells are not editable) */
  inTemplate?: boolean;
  /** wrap every atom of an editable cell in `\htmlClass{lm-a}{…}` (the editor measures them) */
  atoms?: boolean;
  /** the math font the atoms being rendered stand in (`mathbf` …), for their `symbolKey` */
  font?: string;
}

/** LaTeX's size commands → the editor's size classes (styles.css .lyx-size-*) */
const TEXT_SIZE_CLASS: Record<string, string> = { tiny: 'tiny', scriptsize: 'scriptsize', footnotesize: 'footnotesize', small: 'small', normalsize: 'normal', large: 'large', Large: 'larger', LARGE: 'largest', huge: 'huge', Huge: 'giant' };

/** Operators whose scripts sit above/below in display style (LaTeX \displaylimits default). */
const LIMIT_OPS = new Set(['sum', 'prod', 'coprod', 'bigcap', 'bigcup', 'bigodot', 'bigoplus', 'bigotimes', 'bigsqcup', 'biguplus', 'bigvee', 'bigwedge', 'lim', 'liminf', 'limsup', 'max', 'min', 'sup', 'inf', 'det', 'gcd', 'Pr', 'injlim', 'projlim', 'varinjlim', 'varprojlim', 'varliminf', 'varlimsup'])

const CELL_CLASS = 'lm-c';
/** class of the wrapper around every atom of an editable cell (see `TexContext.atoms`) */
export const ATOM_CLASS = 'lm-a';

/**
 * What an atom is, to find the same symbol elsewhere (the editor's occurrence highlighting,
 * client lyxmath/occurrences.ts), as a class-name-safe key: a letter in its math font (x matches the
 * x of x_i and of x^2, not \mathbf{x}), a symbol command (\alpha, \nabla), and — a symbol with
 * scripts, an accent, a font, a macro — what it writes (x_i matches x_i only). Null for anything else
 * (digits, operators, spaces, structures).
 */
export function symbolKey(a: Atom, font = ''): string | null {
  const f = font ? font + '-' : '';
  switch (a.t) {
    case 'char': return /^\p{L}$/u.test(a.c) ? `${f}c${a.c.codePointAt(0)}` : null;
    case 'sym': return /^[A-Za-z]+$/.test(a.n) ? `${f}s-${a.n}` : null;
    case 'script': case 'deco': case 'font': case 'oldfont': case 'class': case 'macro': case 'cmd': {
      const tex = writeCellLatex([a]);
      let h = 0x811c9dc5;
      for (let i = 0; i < tex.length; i++) h = Math.imul(h ^ tex.charCodeAt(i), 0x01000193);
      return `${f}h${(h >>> 0).toString(36)}`;
    }
    default: return null;
  }
}

/** render `f` with the atoms standing in math font `font` */
function inFont<T>(ctx: TexContext, font: string, f: () => T): T {
  const prev = ctx.font;
  ctx.font = font;
  try { return f(); } finally { ctx.font = prev; }
}

function cellId(ctx: TexContext, owner: Atom | Hull, idx: number): number {
  ctx.cells.push({ id: ctx.cells.length, owner, idx });
  return ctx.cells.length - 1;
}

/** the box of an empty cell (LyX draws one): a blank of the size of a lower-case letter, drawn by the CSS of `lm-empty` */
export const EMPTY_CELL = '\\Space{0.5em}{0.65em}{0.1em}';

/** wrap a cell's content: `\htmlClass{lm-c<id>}{…}`; empty cells get a visible box */
export function cellToTex(cell: Cell, ctx: TexContext, owner: Atom | Hull, idx: number, mode: 'math' | 'text' = 'math'): string {
  if (ctx.inTemplate) return atomsToTex(cell, ctx, mode);
  const id = cellId(ctx, owner, idx);
  const body = atomsToTex(cell, ctx, mode);
  return cell.length ? `\\htmlClass{${CELL_CLASS}${id}}{${body}}` : `\\htmlClass{${CELL_CLASS}${id} lm-empty}{${EMPTY_CELL}}`;
}

const SPACES: Record<string, string> = {
  ',': '\\,', ':': '\\:', ';': '\\;', '!': '\\!', quad: '\\quad', qquad: '\\qquad', thinspace: '\\,', medspace: '\\:', thickspace: '\\;',
  negthinspace: '\\!', negmedspace: '\\negmedspace', negthickspace: '\\negthickspace', enskip: '\\enspace', enspace: '\\enspace', hfill: '\\quad',
  lyxposspace: '\\,', lyxnegspace: '\\!', '~': '\\ ', ' ': '\\ ', 'hspace*{\\fill}': '\\quad',
};

const DECO_MAP: Record<string, string> = { underbar: '\\underline', undertilde: '\\underset{\\sim}', utilde: '\\underset{\\sim}' };

function escapeText(s: string): string {
  return s.replace(/[\\{}$&#%_^~]/g, c => (c === '\\' ? '\\textbackslash ' : c === '~' ? '\\textasciitilde ' : c === '^' ? '\\textasciicircum ' : '\\' + c));
}

/** Editor labels need a text wrapper only when they stand in math mode. */
function textToTex(s: string, mode: 'math' | 'text'): string {
  const text = escapeText(s);
  return mode === 'text' ? text : `\\text{${text}}`;
}

function charToTex(c: string, mode: 'math' | 'text'): string {
  if (mode === 'text') return escapeText(c);
  switch (c) {
    case '{': case '}': case '$': case '&': case '#': case '%': case '_': return '\\' + c;
    case '\\': return '\\backslash ';
    case '^': return '\\hat{}';
    case '~': return '\\sim ';
    case ' ': return '\\ ';
    default: return c;
  }
}

/** the colours of LyX's text colour menu: styles.css has a class for each (`.lyx-color-red`, …) */
const TEXT_COLOR_CLASSES = new Set(['black', 'darkgray', 'gray', 'lightgray', 'white', 'red', 'orange', 'yellow', 'lime', 'green', 'olive', 'teal', 'cyan', 'blue', 'violet', 'purple', 'magenta', 'pink', 'brown']);
const TEXT_OK = new Set<Atom['t']>(['char', 'space', 'kern', 'font', 'box', 'color', 'ref', 'cite', 'hash', 'comment', 'raw', 'unknown', 'cmd', 'brace', 'oldfont', 'style', 'href']);

export function atomsToTex(cell: Cell, ctx: TexContext, mode: 'math' | 'text' = 'math'): string {
  let out = '';
  let prevCmd = false;   // a control word was emitted: separate from following letters
  const wrap = !!ctx.atoms && !ctx.inTemplate;
  for (let i = 0; i < cell.length; i++) {
    const a = cell[i];
    // inside \text{}: math constructs (scripts, symbols, \ensuremath …) are rendered as inline math
    let s = mode === 'text' && !TEXT_OK.has(a.t) ? '$' + atomToTex(a, ctx, 'math') + '$' : (mode === 'math' ? primeToTex(cell, i, ctx) : null) ?? atomToTex(a, ctx, mode);
    if (mode === 'math') s = underPrime(cell, i, s, ctx);
    if (wrap) { const k = mode === 'math' ? symbolKey(a, ctx.font) : null; s = `\\htmlClass{${ATOM_CLASS}${k ? ' lm-k-' + k : ''}}{${s}}`; }
    else if (prevCmd && /^[A-Za-z]/.test(s)) out += ' ';
    out += s;
    prevCmd = /\\[A-Za-z]+$/.test(s);
  }
  return out;
}

const isPrime = (a: Atom | undefined): boolean => a?.t === 'char' && a.c === "'";
/** a script whose nucleus is a prime alone: the `'_{i}` of `x'_{i}` */
const isPrimeScript = (a: Atom): a is Atom & { t: 'script' } => a.t === 'script' && a.nuc.length === 1 && isPrime(a.nuc[0]);

/** What a prime after atom `a` hangs on: the nucleus and the subscript TeX sets it with (not editable), or null where a prime stands by itself. */
function primeBase(a: Atom | undefined, ctx: TexContext): { base: string; down?: string } | null {
  if (!a) return null;
  // measured only, never seen: no cells, no atom boxes
  const c: TexContext = { macros: ctx.macros, cells: [], inTemplate: true, font: ctx.font };
  switch (a.t) {
    case 'char': if (!/^[\p{L}\p{N})\]|]$/u.test(a.c)) return null; break;
    case 'sym': if (a.limits || !['mathord', 'mathalpha', 'mathclose'].includes(SYMBOLS[a.n]?.c ?? '')) return null; break;
    case 'class': if (!['bm', 'boldsymbol', 'heavysymbol'].includes(a.n)) return null; break;
    case 'deco': if (a.limits || /brace$/.test(a.n)) return null; break;
    case 'font': case 'oldfont': case 'brace': case 'delim': break;
    case 'macro': {
      // a macro ending in a subscript of its own (\q := q_{a}): \q' is q'_{a}
      const tex = atomToTex(a, c, 'math');
      const own = /^\\htmlClass\{lm-macro\}\{([\s\S]*)\}$/.exec(tex);
      const split = own && splitTrailingScripts(own[1]);
      if (!split) return { base: tex };
      return split.up !== undefined || !split.base ? null : { base: split.base, down: split.down };
    }
    case 'script': {
      if (a.up || !a.down || a.limits || a.nuc.length !== 1 || a.nuc[0].t === 'script') return null;
      const nuc = primeBase(a.nuc[0], ctx);
      return nuc && { base: nuc.base, down: (nuc.down ?? '') + measured(a.down, ctx) };
    }
    default: return null;
  }
  return { base: atomToTex(a, c, 'math') };
}

/** the scripts on the last prime of a run, from position `i` on (x''_{i}: on the second one) */
function primeTail(cell: Cell, i: number): Atom & { t: 'script' } | null {
  while (isPrime(cell[i])) i++;
  const a = cell[i];
  return a && isPrimeScript(a) && !a.limits ? a : null;
}
const measured = (c: Cell, ctx: TexContext) => (c.length ? atomsToTex(c, { macros: ctx.macros, cells: [], inTemplate: true, font: ctx.font }) : EMPTY_CELL);

/** The subscript of an atom a prime follows sits as low as TeX puts it below a superscript: an invisible one, of no width (`s`: the atom's TeX). */
function underPrime(cell: Cell, i: number, s: string, ctx: TexContext): string {
  const a = cell[i], next = cell[i + 1];
  if ((a.t !== 'script' && a.t !== 'macro') || !next || !(isPrime(next) || isPrimeScript(next))) return s;
  return withoutUnknownCounting(() => {
    if (primeBase(a, ctx)?.down === undefined) return s;
    const up = primeTail(cell, i + 1)?.up;
    const sup = `^{\\vphantom{\\prime ${up ? measured(up, ctx) : ''}}}`;
    return a.t === 'macro' ? s.slice(0, -1) + sup + '}' : s + sup;
  });
}

/**
 * A prime at position `i` of a cell, or a script on one, placed as TeX places it. TeX reads x'_{i}
 * and x_{i}' both as x^{\prime}_{i}, the prime above the subscript; in LyX's model the prime is an
 * atom of its own after x (or after x_{i}), and set as such it stood beside the subscript. The atom
 * keeps its own box: it steps back over what precedes it (`\olback`) and sets the scripts on an
 * invisible copy of that. Null when the atom is no prime, or hangs on nothing.
 */
function primeToTex(cell: Cell, i: number, ctx: TexContext): string | null {
  const a = cell[i];
  if (!isPrime(a) && !isPrimeScript(a)) return null;
  let n = 0;   // the primes between the nucleus and this one
  while (isPrime(cell[i - n - 1])) n++;
  const on = withoutUnknownCounting(() => primeBase(cell[i - n - 1], ctx));
  if (!on) return null;
  // (every prime of x''_{i} stands above the subscript, not only the one that carries it)
  const tail = primeTail(cell, i)?.down;
  const below = on.down ?? (tail && withoutUnknownCounting(() => measured(tail, ctx)));
  const primes = '\\prime '.repeat(n);
  const back = `\\olback{{${on.base}}${n ? `^{${primes}}` : ''}${on.down !== undefined || (n && below !== undefined) ? `_{${below}}` : ''}}`;
  const before = n ? `\\phantom{${primes}}` : '';
  let up = '\\prime ', down = below !== undefined ? `\\phantom{${below}}` : '';
  if (isPrimeScript(a)) {
    if (a.limits || (a.down && on.down !== undefined)) return null;   // (a double subscript, TeX's error)
    up = cellToTex(a.nuc, ctx, a, 0).replace("'", '\\prime ');
    if (a.up) up += cellToTex(a.up, ctx, a, 1);
    if (a.down) down = cellToTex(a.down, ctx, a, a.up ? 2 : 1);
  }
  return `${back}{\\phantom{${on.base}}}^{${before}${up}}${down ? `_{${down}}` : ''}`;
}

const braced = (c: Cell, ctx: TexContext, owner: Atom, idx: number, mode: 'math' | 'text' = 'math') => '{' + cellToTex(c, ctx, owner, idx, mode) + '}';

/**
 * Told the name of each command (`math`) or environment (`env`) a formula shows as its name in TeX
 * code because nothing here knows how to draw it — the editor counts them (client usage.ts
 * recordMacro) so that the common ones get drawn. None by default (the server renders too).
 */
let unknownSink: ((kind: 'math' | 'env', name: string) => void) | null = null;
export function onUnknownMathCommand(sink: typeof unknownSink): void { unknownSink = sink; }
let counting = true;
/**
 * Draw formulas that are not the document's without counting their unknown commands: the Agent
 * panel's transcript quotes the paper's macros (and makes up its own), which the count would
 * otherwise list as commands documents need drawn.
 */
export function withoutUnknownCounting<T>(f: () => T): T {
  const was = counting;
  counting = false;
  try { return f(); } finally { counting = was; }
}
function shownAsCode(kind: 'math' | 'env', name: string): void {
  if (unknownSink && counting) try { unknownSink(kind, name); } catch { /* counting never stops drawing */ }
}

export function atomToTex(a: Atom, ctx: TexContext, mode: 'math' | 'text'): string {
  switch (a.t) {
    case 'char': return charToTex(a.c, mode);
    case 'sym': {
      if (mode === 'text') { const e = SYMBOLS[a.n]; if (!e?.u) shownAsCode('math', a.n); return e?.u ? escapeText(e.u) : `\\textbackslash ${a.n}`; }
      const lim = a.limits ? '\\' + a.limits : '';
      if (a.n === 'adots') return '\\iddots';
      if (!MATHJAX_KNOWN.has(a.n) && /^[A-Za-z]+\*?$/.test(a.n)) { const e = SYMBOLS[a.n]; if (!e?.u) shownAsCode('math', a.n); return e?.u ? `\\htmlClass{lm-unknown}{\\text{${escapeText(e.u)}}}` : `\\htmlClass{lm-unknown}{\\text{\\textbackslash ${escapeText(a.n)}}}`; }
      return '\\' + a.n + lim;
    }
    case 'space': {
      if (a.len !== undefined) return `\\htmlClass{lm-sp}{\\hspace{${a.len}}}`;
      return `\\htmlClass{lm-sp}{${SPACES[a.n] ?? '\\,'}}`;
    }
    case 'kern': return `\\htmlClass{lm-sp}{\\${a.n}${a.len}}`;
    case 'script': {
      const nuc = cellToTex(a.nuc, ctx, a, 0);
      // The cell markup (\htmlClass{lm-cN}{…}) hides the operator inside the nucleus from TeX's
      // limits rule, and MathJax then hangs the scripts to the right — even for \underbrace or a
      // display \sum. \mathop{…}\limits restores the above/below placement where it is forced
      // (\limits, the braces); for \sum & co. \mathop{…} alone has TeX's own rule (\displaylimits):
      // above/below in display style, to the right in text style — \textstyle, a numerator, inline.
      const one = a.nuc.length === 1 ? a.nuc[0] : null;
      const forced = a.limits !== 'nolimits' && (a.limits === 'limits' || (!!one && (
        (one.t === 'deco' && (one.n === 'underbrace' || one.n === 'overbrace'))
        || (one.t === 'sym' && one.limits === 'limits'))));
      const movable = !forced && !a.limits && !!one && one.t === 'sym' && !one.limits && LIMIT_OPS.has(one.n);
      const wantLimits = forced || movable;
      // Scripts on a macro whose expansion ends in scripts of its own (\q := q_{a}, typed \q^x_y):
      // TeX — and the PDF — hang the new x and y to the right of the whole q_a. On screen the new
      // scripts join the macro's: x above q, y appended to a, so nothing dangles off to the side.
      if (one && one.t === 'macro' && (a.up || a.down) && !wantLimits && !a.limits) {
        const merged = mergeScriptsIntoMacro(nuc, a, ctx);
        if (merged !== null) return merged;
      }
      let s = a.nuc.length ? nuc : '{' + nuc + '}';
      if (forced) s = `\\mathop{${s}}\\limits`;
      else if (movable) s = `\\mathop{${s}}`;
      else if (a.limits) s += '\\' + a.limits;
      if (a.up) s += '^' + braced(a.up, ctx, a, a.up && a.down ? 1 : 1);
      if (a.down) s += '_' + braced(a.down, ctx, a, a.up ? 2 : 1);
      return s;
    }
    case 'frac': {
      const c0 = braced(a.c0, ctx, a, 0), c1 = braced(a.c1, ctx, a, 1);
      switch (a.kind) {
        case 'frac': case 'dfrac': case 'tfrac': case 'cfrac': case 'binom': case 'dbinom': case 'tbinom': return `\\${a.kind}${c0}${c1}`;
        case 'cfracleft': return `\\cfrac[l]${c0}${c1}`;
        case 'cfracright': return `\\cfrac[r]${c0}${c1}`;
        case 'over': return `\\frac${c0}${c1}`;
        case 'atop': return `{${c0}\\atop ${c1}}`;
        case 'choose': return `\\binom${c0}${c1}`;
        case 'brace': return `{${c0}\\brace ${c1}}`;
        case 'brack': return `{${c0}\\brack ${c1}}`;
        case 'nicefrac': return `\\nicefrac${c0}${c1}`;
        case 'unitfrac': return `\\nicefrac[\\mathrm]${c0}${c1}` + (a.c2 ? `\\,${braced(a.c2, ctx, a, 2, 'text')}` : '');
        case 'unit': return `${c0}\\,\\text{${cellToTex(a.c1, ctx, a, 1, 'text')}}`;
        default: return `\\frac${c0}${c1}`;
      }
    }
    case 'sqrt': return a.index ? `\\sqrt[${cellToTex(a.index, ctx, a, 1)}]${braced(a.body, ctx, a, 0)}` : `\\sqrt${braced(a.body, ctx, a, 0)}`;
    case 'delim': return `\\left${delimToTex(a.l)}${cellToTex(a.body, ctx, a, 0)}\\right${delimToTex(a.r)}`;
    case 'big': {
      const n = a.n.replace(/^(big|Big|bigg|Bigg)gg?/, '$1');
      return `\\${n}${a.d.startsWith('\\') ? a.d + ' ' : a.d === '{' ? '\\{' : a.d === '}' ? '\\}' : a.d}`;
    }
    case 'brace': return `{${cellToTex(a.body, ctx, a, 0, mode)}}`;
    case 'font': {
      const n = FONT_MAP[a.n] ?? a.n;
      const inner = inFont(ctx, a.n, () => cellToTex(a.body, ctx, a, 0, a.mode));
      if (a.mode === 'text' && mode === 'text' && (n === 'text' || n === 'textnormal')) return `{${inner}}`;
      return `\\${n}{${inner}}`;
    }
    case 'oldfont': return `{\\${a.n} ${inFont(ctx, a.n, () => cellToTex(a.body, ctx, a, 0, mode))}}`;
    case 'box': {
      const n = a.n === 'tag' || a.n === 'tag*' || a.n === 'intertext' ? 'text' : a.n;
      return `\\${n}{${cellToTex(a.body, ctx, a, 0, a.n === 'boxed' ? 'math' : 'text')}}`;
    }
    case 'makebox': return `\\text{${cellToTex(a.body, ctx, a, 2, 'text')}}`;
    case 'deco': {
      const n = DECO_MAP[a.n] ?? '\\' + a.n;
      return `${n}{${cellToTex(a.body, ctx, a, 0)}}` + (a.limits ? '\\' + a.limits : '');
    }
    case 'style': {
      // a size in text (\text{\small …}): the editor's size class — on a layout page LaTeX's absolute
      // size (10 pt in an 11 pt class, however large the box's text), elsewhere relative as MathJax's
      const cls = mode === 'text' ? TEXT_SIZE_CLASS[a.n] : undefined;
      if (cls) return `\\htmlClass{lyx-size-${cls}}{${cellToTex(a.body, ctx, a, 0, mode)}}`;
      return `{\\${a.n} ${cellToTex(a.body, ctx, a, 0, mode)}}`;
    }
    case 'class': {
      const n = a.n === 'bm' || a.n === 'heavysymbol' ? 'boldsymbol' : a.n === 'lefteqn' ? 'mathrlap' : a.n;
      const body = n === 'boldsymbol' ? inFont(ctx, n, () => cellToTex(a.body, ctx, a, 0)) : cellToTex(a.body, ctx, a, 0);
      return `\\${n}{${body}}` + (a.limits ? '\\' + a.limits : '');
    }
    case 'color': {
      if (a.old && a.color === 'normalcolor') return `{\\htmlClass{lm-normalcolor}{${cellToTex(a.body, ctx, a, 0, mode)}}}`;
      const body = cellToTex(a.body, ctx, a, 0, mode);
      // LyX's text colours look as coloured text does (styles.css .lyx-color-*, dark mode included)
      if (TEXT_COLOR_CLASSES.has(a.color)) return `{\\htmlClass{lyx-color-${a.color}}{${body}}}`;
      // anything else xcolor can say (a picked #RRGGBB, [rgb]{…}, red!50!blue) evaluated to MathJax's RGB
      // model — its \color knows neither the HTML model nor mixes; a colour that cannot be evaluated
      // (one the document defines itself) leaves the body plain
      const rgb = evalColor(a.color);
      return rgb ? `{\\color[RGB]{${rgb.map(v => Math.round(Math.min(1, Math.max(0, v)) * 255)).join(',')}}${body}}` : `{${body}}`;
    }
    case 'phantom': { const n = a.n === 'smasht' ? 'smash[t]' : a.n === 'smashb' ? 'smash[b]' : a.n; return `\\${n}{${cellToTex(a.body, ctx, a, 0)}}`; }
    case 'ensuremath': return `{${cellToTex(a.body, ctx, a, 0, 'math')}}`;
    case 'overset': case 'underset': return `\\${a.t}{${cellToTex(a.top, ctx, a, 1)}}{${cellToTex(a.body, ctx, a, 0)}}`;
    case 'stackrel': return `\\stackrel{${cellToTex(a.top, ctx, a, 1)}}{${cellToTex(a.body, ctx, a, 0)}}`;
    case 'xarrow': return `\\${a.n}${a.opt ? `[${cellToTex(a.opt, ctx, a, 1)}]` : ''}{${cellToTex(a.body, ctx, a, 0)}}`;
    case 'ref': return `\\htmlClass{lm-ref}{${textToTex(a.label, mode)}}`;
    case 'cite': return `\\htmlClass{lm-ref}{${textToTex(a.keys, mode)}}`;
    // drawn as a link (styles.css .lm-href), not MathJax's \href: a click in the editor edits, ⌘/Ctrl+click follows it
    case 'href': return `\\htmlClass{lm-href}{${cellToTex(a.body, ctx, a, 0, mode)}}`;
    case 'grid': return gridToTex(a, ctx, mode);
    case 'macro': return macroToTex(a, ctx, mode);
    case 'cmd': {
      const n = CMD_MAP[a.n];
      if (n !== undefined) return n;
      if (a.n.length === 1 && !/[A-Za-z]/.test(a.n)) return '\\' + a.n;
      if (mode === 'math' && MATHJAX_CHARS.has(a.n)) return '\\' + a.n;
      shownAsCode('math', a.n);
      return `\\htmlClass{lm-unknown}{${textToTex('\\' + a.n, mode)}}` + (a.limits ? '' : '');
    }
    case 'hash': return `\\htmlClass{lm-arg}{${textToTex(a.n, mode)}}`;
    case 'comment': return `\\htmlClass{lm-comment}{${textToTex('%' + a.text, mode)}}`;
    case 'env': shownAsCode('env', a.n); return `\\htmlClass{lm-unknown}{\\text{\\textbackslash begin\\{${escapeText(a.n)}\\}}}${cellToTex(a.body, ctx, a, 0, mode)}\\htmlClass{lm-unknown}{\\text{\\textbackslash end\\{${escapeText(a.n)}\\}}}`;
    case 'raw': return a.latex;
    case 'unknown': {
      // a command name being typed: green once it is a valid command, with the completion LyX would offer in grey
      const cls = 'lm-mm' + (a.final ? '' : a.valid ? ' lm-mm-ok' : ' lm-mm-typing');
      return `\\htmlClass{${cls}}{\\texttt{${escapeText(a.n)}}}` + (!a.final && a.hint ? `\\htmlClass{lm-mm-hint}{\\texttt{${escapeText(a.hint)}}}` : '');
    }
  }
}

const FONT_MAP: Record<string, string> = { frak: 'mathfrak', mathds: 'mathbb', textmd: 'text', textup: 'textup', noun: 'textsc', emph: 'textit', textipa: 'text', ce: 'text', cf: 'text' };
const CMD_MAP: Record<string, string> = { textbackslash: '\\textbackslash ', textasciicircum: '\\textasciicircum ', textasciitilde: '\\textasciitilde ', '{': '\\{', '}': '\\}', '_': '\\_', '&': '\\&', '#': '\\#', '$': '\\$', '%': '\\%', ' ': '\\ ', label: '', nonumber: '', notag: '', limits: '', nolimits: '' };

/** a delimiter of \left / \right (stmaryrd's \llangle, \llbracket … are MathJax delimiters too: mathjax-tex.ts) */
function delimToTex(name: string): string {
  if (name === '.') return '.';
  if (name.length === 1) return '<([)]/|>'.includes(name) ? name : name === '{' || name === '}' ? '\\' + name : name;
  return '\\' + name + ' ';
}

function gridToTex(g: Grid & { t: 'grid' }, ctx: TexContext, mode: 'math' | 'text'): string {
  const rows = g.rows.map((r, ri) => {
    // Rules must be outside the cell/atom boxes for MathJax's array parser. Its native
    // hdashline draws the default dash pattern; retain custom patterns only in the saved TeX.
    const rules = r.hrules?.map(rule => '\\' + rule.n).join(' ') ?? '\\hline'.repeat(r.hlines ?? 0);
    if (rules && ri > 0 && ri === g.rows.length - 1 && r.cells.every(c => !c.length) && !r.multi?.length) return rules;
    return (rules ? rules + ' ' : '') + r.cells.map((c, ci) => cellToTex(c, ctx, g, ri * g.ncols + ci, g.env === 'tabular' ? 'text' : mode)).join(' & ');
  }).join(' \\\\ ');
  switch (g.env) {
    case 'cases': return `\\begin{cases}${rows}\\end{cases}`;
    case 'substack': return `\\substack{${rows}}`;
    case 'array': case 'subarray': case 'tabular': return `\\begin{array}{${g.halign ?? 'c'.repeat(g.ncols)}}${rows}\\end{array}`;
    case 'align': return `\\begin{aligned}${rows}\\end{aligned}`;
    case 'lgathered': case 'rgathered': return `\\begin{gathered}${rows}\\end{gathered}`;
    case 'alignedat': return `\\begin{alignedat}{${Math.floor((g.ncols + 1) / 2)}}${rows}\\end{alignedat}`;
    case 'smallmatrix': case 'psmatrix': return `\\begin{smallmatrix}${rows}\\end{smallmatrix}`;
    case 'CD': return `\\begin{CD}${rows}\\end{CD}`;
    default: return `\\begin{${g.env}}${rows}\\end{${g.env}}`;
  }
}

/**
 * The trailing `^{…}` / `_{…}` (or `^x`, `_\alpha`) of a TeX string, split off: `q_{a}` →
 * { base: 'q', down: 'a' }. Null when the string does not end in a script. Braces escaped with a
 * backslash are literal.
 */
export function splitTrailingScripts(s: string): { base: string; up?: string; down?: string } | null {
  let rest = s.trimEnd();
  let up: string | undefined, down: string | undefined;
  const escaped = (i: number) => { let n = 0; for (let j = i - 1; j >= 0 && rest[j] === '\\'; j--) n++; return n % 2 === 1; };
  for (let round = 0; round < 2; round++) {
    let arg: string, cut: number;
    if (rest.endsWith('}') && !escaped(rest.length - 1)) {
      let depth = 0, i = rest.length - 1;
      for (; i >= 0; i--) {
        const c = rest[i];
        if (c === '}' && !escaped(i)) depth++;
        else if (c === '{' && !escaped(i)) { depth--; if (depth === 0) break; }
      }
      if (i <= 0) break;
      arg = rest.slice(i + 1, -1); cut = i;
    } else {
      const m = /(\\[A-Za-z]+|[^\\{}^_\s])\s*$/.exec(rest);
      if (!m || m.index === 0) break;
      arg = m[1]; cut = m.index;
    }
    const before = rest.slice(0, cut).trimEnd();
    const op = before[before.length - 1];
    if ((op !== '^' && op !== '_') || escaped(before.length - 1)) break;
    if (op === '^') { if (up !== undefined) break; up = arg; } else { if (down !== undefined) break; down = arg; }
    rest = before.slice(0, -1).trimEnd();
    if (!rest) return null;
  }
  if (up === undefined && down === undefined) return null;
  return { base: rest, up, down };
}

/** The nucleus markup of a script atom around a macro, with the macro's own trailing scripts merged with the atom's (see the 'script' case). */
function mergeScriptsIntoMacro(nuc: string, a: Atom & { t: 'script' }, ctx: TexContext): string | null {
  // the nucleus cell holds the macro alone — in the editable field (ctx.atoms) inside its atom marker
  const plain = /^(\\htmlClass\{lm-c\d+\}\{\\htmlClass\{lm-macro\}\{)([\s\S]*)\}\}$/.exec(nuc);
  const marked = plain ? null : /^(\\htmlClass\{lm-c\d+\}\{\\htmlClass\{lm-a(?: [\w-]+)?\}\{\\htmlClass\{lm-macro\}\{)([\s\S]*)\}\}\}$/.exec(nuc);
  const m = plain ?? marked;
  if (!m) return null;
  const split = splitTrailingScripts(m[2]);
  if (!split || !split.base) return null;
  const own = (s: string | undefined) => (s === undefined ? '' : `\\htmlClass{lm-macro}{${s}}`);
  const up = own(split.up) + (a.up ? cellToTex(a.up, ctx, a, 1) : '');
  const down = own(split.down) + (a.down ? cellToTex(a.down, ctx, a, a.up ? 2 : 1) : '');
  let s = `${m[1]}${split.base}}}${marked ? '}' : ''}`;
  if (up) s += `^{${up}}`;
  if (down) s += `_{${down}}`;
  return s;
}

/** Expand a user macro: the definition with `#k` replaced by the (editable) argument cells. */
function macroToTex(a: Atom & { t: 'macro' }, ctx: TexContext, mode: 'math' | 'text'): string {
  const info = ctx.macros[a.n];
  const args = a.args.map((c, i) => {
    if (i < a.nopt && !c.length) {
      const value = i === 0 && !a.noptProvided ? info?.optional ?? '' : '';
      // An omitted optional cell shows its default, without an empty mandatory-argument box.
      return `\\htmlClass{${CELL_CLASS}${cellId(ctx, a, i)}}{${expandUserMacros(value, ctx.macros)}}`;
    }
    return cellToTex(c, ctx, a, i, mode);
  });
  if (info?.def === undefined) {
    // no definition: show the name with its arguments (the document's own macro, not counted: shownAsCode)
    return `\\htmlClass{lm-macro}{\\htmlClass{lm-unknown}{\\text{\\textbackslash ${escapeText(a.n)}}}${args.map(s => `\\{${s}\\}`).join('')}}`;
  }
  const def = expandUserMacros(sanitizeForMathjax(info.def, a.n, a.args.length), ctx.macros);
  let body = def;
  // template: arguments are substituted as already-wrapped cells; the rest renders non-editable
  body = body.replace(/#(\d)/g, (_m, d) => { const k = Number(d) - 1; return k < args.length ? `{${args[k]}}` : ''; });
  return `\\htmlClass{lm-macro}{${body}}`;
}

/**
 * User macros used inside another user macro's definition, expanded as TeX would expand them
 * (`\newcommand{\bb}[1]{\mathbf{#1}}`, `\newcommand{\bz}{\bb{z}}`): MathJax knows none of the
 * document's macros, so `\bz` used to show as "\bb" followed by z. Arguments are `{groups}` or
 * single tokens; an absent optional argument uses its default; recursion stops after a few levels.
 */
export function expandUserMacros(tex: string, macros: MacroTable, depth = 0): string {
  if (depth > 6 || !tex.includes('\\')) return tex;
  let out = '';
  for (let i = 0; i < tex.length;) {
    if (tex[i] !== '\\') { out += tex[i++]; continue; }
    const m = /^\\([A-Za-z]+|.)/.exec(tex.slice(i));
    if (!m) { out += tex[i++]; continue; }
    const name = m[1], info = macros[name];
    let j = i + m[0].length;
    if (info?.def === undefined || !/^[A-Za-z]/.test(name)) { out += m[0]; i = j; continue; }
    const nopt = info.nopt ?? 0, args: string[] = [];
    let ok = true;
    for (let k = 0; k < info.nargs; k++) {
      while (tex[j] === ' ') j++;
      if (k < nopt) {
        if (tex[j] === '[') { const group = readBracket(tex, j); if (!group) { ok = false; break; } args.push(group[0]); j = group[1]; }
        else args.push(k === 0 ? info.optional ?? '' : '');
        continue;
      }
      if (tex[j] === '{') { const g = readGroup(tex, j); if (!g) { ok = false; break; } args.push(g[0]); j = g[1]; continue; }
      const tok = /^(\\[A-Za-z]+|\\.|[^\s{}])/.exec(tex.slice(j));
      if (!tok) { ok = false; break; }
      args.push(tok[0]); j += tok[0].length;
    }
    if (!ok) { out += m[0]; i += m[0].length; continue; }
    const body = sanitizeForMathjax(info.def, name, info.nargs).replace(/#(\d)/g, (_x, d) => `{${args[Number(d) - 1] ?? ''}}`);
    out += `{${expandUserMacros(body, macros, depth + 1)}}`;
    i = j;
  }
  return out;
}

const unmath = (s: string) => { const t = s.trim(); const m = /^\$([\s\S]*)\$$/.exec(t); return m ? m[1] : t; };

/**
 * MathJax cannot render some TeX internals / text-mode constructs used in macro definitions:
 * rewrite the common ones into a visual approximation, else show the macro name.
 */
export function sanitizeForMathjax(def: string, name: string, args: number): string {
  let d = def.replace(/\r?\n\s*/g, ' ');
  d = replaceCommand(d, 'scalebox', c => `{${unmath(c)}}`, 2);
  d = replaceCommand(d, 'resizebox', c => `{${unmath(c)}}`, 3);
  d = replaceCommand(d, 'rotatebox', c => `{${unmath(c)}}`, 2);
  d = replaceCommand(d, 'raisebox', approximateRaisebox, 2);
  d = replaceCommand(d, 'vbox', c => `{${c}}`);
  d = replaceCommand(d, 'ensuremath', c => `{${c}}`);
  d = replaceCommand(d, 'accentset', (c, o) => `\\overset{${o[0] ?? ''}}{${c}}`, 2);
  d = replaceCommand(d, 'bm', c => `\\boldsymbol{${c}}`);
  d = replaceCommand(d, 'mathds', c => `\\mathbb{${c}}`);
  // bbold's double-struck alphabet (\mathbbold{\Phi}): \mathbb is MathJax's nearest
  d = replaceCommand(d, 'mathbbold', c => `\\mathbb{${c}}`);
  d = replaceCommand(d, 'intertext', c => `\\text{${c}}`);
  d = replaceCommand(d, 'DeclareMathOperator', () => '', 2);
  // The paper's double-glyph helper overlays two symbols with TeX boxes. Reproduce its
  // fractional horizontal shift with a calibrated negative kern.
  d = replaceCommand(d, 'OverlapSymbols', approximateOverlapSymbols, 3);
  // \includegraphics is OverLyX's MathJax command (an image glyph); the client resolves the file
  // name to the authenticated project graphics endpoint, which also converts PDF/SVG for the browser.
  d = approximateImageSymbols(d);
  // \mathchoice with its four arguments as adjacent groups
  d = replaceCommand(d, 'mathchoice', (last, args) => '\\mathchoice' + [...args, last].map(value => `{${value}}`).join(''), 4);
  if (/\\includegraphics\b/.test(d)) {
    d = d.replace(/\\normalfont\b/g, '');
    d = replaceCommand(d, 'text', c => /\\includegraphics\b/.test(c) ? `{${c}}` : `\\text{${c}}`);
  }
  d = d.replace(/\\relax\b/g, '');
  if (/\\(includesvg|sbox|usebox|ooalign|mathpalette|fontcharht|fontdimen|csname|expandafter|noexpand|@|def\b|let\b|newcommand|renewcommand)/.test(d)) {
    let f = `\\mathrm{${name}}`;
    for (let k = 1; k <= args; k++) f += `\\{#${k}\\}`;
    return f;
  }
  return d;
}

/**
 * The macros of a document's formulas for the renderer: the document's argument-less macros.
 * Macro tables are shared by all formulas of a document (see the client's macrotable.ts), so the
 * converted table is cached per table object — building it is far more expensive than rendering
 * a typical inline formula.
 */
const mathjaxMacroCache = new WeakMap<MacroTable, Record<string, string>>();
const sanitizedCache = new Map<string, string>();
export function mathjaxMacros(table: MacroTable): Record<string, string> {
  const hit = mathjaxMacroCache.get(table);
  if (hit) return hit;
  // (LyX's own, MATHJAX_BASE_MACROS, are the input jax's)
  const out: Record<string, string> = {};
  for (const [name, info] of Object.entries(table)) {
    if (!/^[A-Za-z]+$/.test(name)) continue;
    if (info.def === undefined) continue;
    if (info.nargs === 0) {
      const k = name + '\0' + info.def;
      let s = sanitizedCache.get(k);
      if (s === undefined) { s = sanitizeForMathjax(info.def, name, 0); if (sanitizedCache.size > 5000) sanitizedCache.clear(); sanitizedCache.set(k, s); }
      out['\\' + name] = s;
    }
  }
  mathjaxMacroCache.set(table, out);
  return out;
}

/** The hull as TeX for MathJax (display environments become their inner AMS equivalents). */
export function hullToTex(h: Hull, ctx: TexContext): string {
  const cell = (ri: number, ci: number) => cellToTex(h.rows[ri].cells[ci], ctx, h, ri * h.ncols + ci);
  switch (h.type) {
    case 'simple': case 'equation': case 'none': case 'unknown':
      return cell(0, 0);
    case 'eqnarray': {
      // as LaTeX's eqnarray: the middle column is {}…{}, so a relation there is spaced on both sides
      const rows = h.rows.map((r, ri) => r.cells.map((_c, ci) => (ci === 1 ? '\\displaystyle{}' + cell(ri, ci) + '{}' : '\\displaystyle ' + cell(ri, ci))).join(' & ')).join(' \\\\ ');
      return `\\begin{array}{rcl}${rows}\\end{array}`;
    }
    case 'align': case 'flalign': {
      const rows = h.rows.map((r, ri) => r.cells.map((_c, ci) => cell(ri, ci)).join(' & ')).join(' \\\\ ');
      return `\\begin{aligned}${rows}\\end{aligned}`;
    }
    case 'alignat': case 'xalignat': case 'xxalignat': {
      const rows = h.rows.map((r, ri) => r.cells.map((_c, ci) => cell(ri, ci)).join(' & ')).join(' \\\\ ');
      return `\\begin{alignedat}{${Math.floor((h.ncols + 1) / 2)}}${rows}\\end{alignedat}`;
    }
    case 'gather': case 'multline': {
      const rows = h.rows.map((_r, ri) => cell(ri, 0)).join(' \\\\ ');
      return `\\begin{gathered}${rows}\\end{gathered}`;
    }
  }
}

/** Render a whole hull: the TeX source and the cell registry (`atoms`: wrap every atom, for the editor). */
export function renderHullSource(h: Hull, macros: MacroTable, opts: { atoms?: boolean } = {}): { latex: string; cells: CellRef[] } {
  const ctx: TexContext = { macros, cells: [], atoms: !!opts.atoms };
  const latex = hullToTex(h, ctx);
  return { latex, cells: ctx.cells };
}
