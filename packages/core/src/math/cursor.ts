/**
 * The math cursor and editing operations — a port of LyX's Cursor.cpp (math parts),
 * DocIterator, InsetMathNest::interpretChar / doDispatch and the idx* cell navigation of
 * the individual insets (LyX 2.5).
 *
 * A cursor is a stack of slices; each slice names a cell of an inset (`owner`, `idx`) and a
 * position inside it. The first slice is always a cell of the formula's hull. Cells are looked
 * up on demand (`cellAt`), exactly like LyX's CursorSlice::cell(), so edits that replace atoms
 * never invalidate the cursor.
 */
import type { Atom, Cell, Grid, Hull, HullType, MacroTable, Limits } from './ast';
import { cloneCell } from './ast';
import { parseCell, parseGridCells, SYMBOLS, isKnownCommand } from './parse';
import { writeCellLatex } from './write';

export type Owner = Atom | Hull;
export interface Slice { owner: Owner; idx: number; pos: number }

export const isHull = (o: Owner): o is Hull => 'numberedRows' in o;

/* ------------------------------------------------------------------ cells of an inset */

/** Cells of an inset in LyX's idx order (InsetMathScript: nuc, then up/down as in LyX). */
export function atomCells(o: Owner): Cell[] {
  if (isHull(o)) return o.rows.flatMap(r => r.cells);
  const a = o;
  switch (a.t) {
    case 'script': return a.up && a.down ? [a.nuc, a.up, a.down] : a.up ? [a.nuc, a.up] : a.down ? [a.nuc, a.down] : [a.nuc];
    case 'frac': return a.c2 ? [a.c0, a.c1, a.c2] : [a.c0, a.c1];
    case 'sqrt': return a.index ? [a.body, a.index] : [a.body];
    case 'delim': case 'brace': case 'font': case 'oldfont': case 'box': case 'deco': case 'style': case 'class': case 'color': case 'phantom': case 'ensuremath': case 'env': case 'href':
      return [a.body];
    case 'makebox': return [a.width, a.align, a.body];
    case 'overset': case 'underset': case 'stackrel': return a.bottom ? [a.body, a.top, a.bottom] : [a.body, a.top];
    case 'xarrow': return a.opt ? [a.body, a.opt] : [a.body];
    case 'grid': return a.rows.flatMap(r => r.cells);
    case 'macro': return a.args;
    default: return [];
  }
}
export const nargs = (o: Owner) => atomCells(o).length;
/** InsetMathNest::isActive: the cursor can enter it */
export const isActive = (a: Atom) => a.t !== 'ref' && nargs(a) > 0;
/** Enter the first mandatory argument, or the first optional one when there are no mandatory arguments. */
const firstArg = (a: Atom): number => a.t === 'sqrt' && a.index ? 1 : a.t === 'macro' && a.nopt < a.args.length ? a.nopt : 0;
/** InsetMathNest::confirmDeletion: big insets are selected before they are deleted */
export const confirmDeletion = (a: Atom) => nargs(a) > 0;

const gridOf = (o: Owner): Grid | undefined => (isHull(o) ? o : o.t === 'grid' ? o : undefined);
/** CursorSlice ordering within one inset: by cell index, then position */
const sliceLE = (a: Slice, b: Slice) => a.idx < b.idx || (a.idx === b.idx && a.pos <= b.pos);
const sliceGT = (a: Slice, b: Slice) => !sliceLE(a, b);
const ncolsOf = (o: Owner) => gridOf(o)?.ncols ?? 1;

/** Script inset helpers (InsetMathScript::idxOfScript etc.) */
const scriptIdx = (s: Extract<Atom, { t: 'script' }>, up: boolean): number => {
  if (s.up && s.down) return up ? 1 : 2;
  if (up ? s.up : s.down) return 1;
  return 0;
};

/* ------------------------------------------------------------------ the cursor */

export interface MathCursorHost {
  /** LyX x-target: the position in a cell closest to a screen x (used for up/down); default 0 */
  xToPos?: (cell: Cell, xTarget: number | null) => number;
  /** the formula was left forwards (true) or backwards (false) */
  leave?: (forward: boolean) => void;
  /**
   * The formula is being typed as LaTeX (it was opened by typing `$`): what follows a typed `^` / `_`
   * or a command typed without `{` is one token, as in TeX — `x^2+1`, `\frac12`, `\mathbb R^n` —
   * instead of LyX's "stay in the box until → or Space" (see MathCursor.tokenDone).
   */
  typingTex?: () => boolean;
}

/** a level the cursor left on its own when a typed script or argument was complete (Backspace right after goes back in) */
interface TokenLevel { owner: Atom; idx: number; mark: 'token' | 'brace' }

/** environments `\begin{…}` typed as TeX makes a grid of */
const TEX_GRID_ENVS = new Set(['matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'smallmatrix', 'cases', 'aligned', 'gathered', 'split', 'array']);
/** a relation or binary operator: a formula does not end there (a space typed after one is TeX's, not "leave") */
const OPERATOR_CHARS = new Set(['=', '+', '-', '<', '>', ',', ':', ';', '(', '[', '|', '/', '*']);
const OPERATOR_SYMS = new Set(['cdot', 'times', 'div', 'pm', 'mp', 'ast', 'star', 'circ', 'bullet', 'oplus', 'otimes', 'cup', 'cap', 'wedge', 'vee', 'setminus',
  'leq', 'le', 'geq', 'ge', 'neq', 'ne', 'approx', 'sim', 'simeq', 'cong', 'equiv', 'propto', 'll', 'gg', 'subset', 'subseteq', 'supset', 'supseteq', 'in', 'notin', 'ni',
  'to', 'rightarrow', 'leftarrow', 'Rightarrow', 'Leftarrow', 'leftrightarrow', 'Leftrightarrow', 'mapsto', 'implies', 'iff', 'coloneqq', 'perp', 'parallel', 'mid']);
/** big operators and function names: an operand (operandStart) does not reach back past them */
const OPERAND_STOPS = new Set(['sum', 'prod', 'coprod', 'int', 'iint', 'iiint', 'oint', 'bigcup', 'bigcap', 'bigoplus', 'bigotimes', 'bigvee', 'bigwedge',
  'lim', 'limsup', 'liminf', 'max', 'min', 'sup', 'inf', 'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'coth',
  'log', 'ln', 'lg', 'exp', 'det', 'dim', 'ker', 'arg', 'deg', 'gcd', 'hom', 'Pr', 'quad', 'qquad']);
function isOperatorAtom(a: Atom): boolean {
  if (a.t === 'char') return OPERATOR_CHARS.has(a.c);
  return (a.t === 'sym' || a.t === 'cmd') && OPERATOR_SYMS.has(a.n);
}

export class MathCursor {
  slices: Slice[];
  anchor: Slice[] | null = null;
  private selecting = false;
  xTarget: number | null = null;
  /**
   * the cells a typed `{` opened — a command's argument (`\mathcal{`, `\frac{a}{`) or a script
   * (`x^{`): a `}` typed at its end closes it instead of inserting `\}`, and a space inside is TeX's
   * (ignored), not LyX's "out of this box"
   */
  private braced = new WeakSet<Cell>();
  /** grids made by typing `\begin{…}`: a space in their cells is TeX's too */
  private texGrids = new WeakSet<Atom>();
  /** the next argument cell a typed `}` moved to: a `{` typed at its start just opens it */
  private expectBrace: Cell | null = null;
  /**
   * Scripts and arguments typed as TeX (host.typingTex) without a `{`: they take one token — a
   * character, a command with the arguments it takes, a `{…}` group — and the cursor goes on by
   * itself once it is complete (tokenDone).
   */
  private oneToken = new WeakSet<Cell>();
  /** `\sqrt[` typed as TeX: the index, closed by `]` */
  private bracketed = new WeakSet<Cell>();
  /** the levels the cursor last left by itself (tokenDone, a `}`), outermost first, and where it landed: Backspace there goes back in */
  private tokenExit: { at: Slice[]; levels: TokenLevel[] } | null = null;

  constructor(public hull: Hull, public macros: MacroTable = {}, public host: MathCursorHost = {}) {
    this.slices = [{ owner: hull, idx: 0, pos: 0 }];
  }

  /* ---- slice accessors */
  get depth() { return this.slices.length; }
  get top(): Slice { return this.slices[this.slices.length - 1]; }
  get owner(): Owner { return this.top.owner; }
  /** the inset atom the cursor is in (undefined at hull level) */
  get inset(): Atom | undefined { return isHull(this.top.owner) ? undefined : this.top.owner; }
  cellAt(s: Slice): Cell { return atomCells(s.owner)[s.idx] ?? []; }
  get cell(): Cell { return this.cellAt(this.top); }
  get pos() { return this.top.pos; }
  set pos(p: number) { this.top.pos = p; }
  get idx() { return this.top.idx; }
  set idx(i: number) { this.top.idx = i; }
  get lastpos() { return this.cell.length; }
  get lastidx() { return nargs(this.owner) - 1; }
  get row() { return Math.floor(this.idx / ncolsOf(this.owner)); }
  get col() { return this.idx % ncolsOf(this.owner); }
  get nrows() { return gridOf(this.owner)?.rows.length ?? 1; }
  get ncols() { return ncolsOf(this.owner); }
  nextAtom(): Atom | undefined { return this.cell[this.pos]; }
  prevAtom(): Atom | undefined { return this.cell[this.pos - 1]; }
  get selection() { return this.selecting && this.anchor !== null; }

  clone(): Slice[] { return this.slices.map(s => ({ ...s })); }
  setSlices(s: Slice[]) { this.slices = s.map(x => ({ ...x })); }
  /** same cell: same owner and idx */
  static sameCell(a: Slice, b: Slice) { return a.owner === b.owner && a.idx === b.idx; }

  /* ---- selection (Cursor::selHandle, resetAnchor, selBegin/selEnd) */
  resetAnchor() { this.anchor = this.clone(); }
  clearSelection() { this.selecting = false; this.anchor = null; }
  selHandle(selecting: boolean): boolean {
    if (selecting === this.selecting) return false;
    if (selecting) this.resetAnchor();
    else this.anchor = null;
    this.selecting = selecting;
    return true;
  }
  /**
   * CursorData::normalAnchor: the anchor cut to the cursor's depth. When the anchor is deeper and
   * the cursor stands at or before the inset it descends into, the anchor moves behind that inset,
   * so a selection between them takes the inset whole.
   */
  normalAnchor(): Slice {
    const a = this.anchor;
    const d = this.depth;
    if (!a || a.length < d) return { ...this.top };
    const normal = { ...a[d - 1] };
    if (d < a.length && sliceLE(this.top, normal)) normal.pos++;
    return normal;
  }
  /** CursorData::setSelection: selecting, unless the normalized anchor is where the cursor is */
  setSelection(): void {
    this.selecting = true;
    if (!this.anchor) { this.selecting = false; return; }
    const n = this.normalAnchor();
    if (n.idx === this.idx && n.pos === this.pos) this.selecting = false;
  }
  /**
   * Cursor::setCursorSelectionTo: move the cursor to `dit` keeping the anchor, with `dit` cut to
   * where it diverges from the anchor (an inset the anchor is not in is taken whole; a position
   * deeper on the anchor's own chain is cut back to the anchor's depth). Shift+click.
   */
  setCursorSelectionTo(dit: Slice[]): void {
    const a = this.anchor ?? this.clone();
    let i = 0;
    while (i < dit.length && i < a.length && MathCursor.sameCell(dit[i], a[i]) && dit[i].pos === a[i].pos) i++;
    let d = dit.map(x => ({ ...x }));
    if (i !== d.length) {
      if (i === a.length) d = d.slice(0, Math.max(1, i));            // a proper extension of the anchor
      else if (i + 1 < d.length) {
        d = d.slice(0, i + 1);                                       // remove the excess below the divergence
        if (sliceGT(d[i], a[i])) d[i].pos++;                          // place it after the inset it was in
      }
    }
    this.slices = d;
    this.setSelection();
  }
  /**
   * The selection: its common cell and range [from, to), or a range of whole cells of the common
   * inset (LyX selBegin/selEnd with the normalized anchor: the side that is deeper than the common
   * cell contributes the position of the inset it is in, moved behind it when the other side is at
   * or before it — the inset is taken whole).
   */
  selRange(): { owner: Owner; idx1: number; idx2: number; from: number; to: number; depth: number } | null {
    if (!this.selection || !this.anchor) return null;
    const a = this.anchor, c = this.slices;
    let k = 0;
    for (;;) {
      const sa = a[k], sc = c[k];
      if (!sa || !sc || sa.owner !== sc.owner) { k--; break; }
      if (sa.idx !== sc.idx) return { owner: sa.owner, idx1: Math.min(sa.idx, sc.idx), idx2: Math.max(sa.idx, sc.idx), from: 0, to: 0, depth: k };
      if (sa.pos !== sc.pos || k === a.length - 1 || k === c.length - 1) break;
      k++;
    }
    if (k < 0) return null;
    const pa = a[k].pos, pc = c[k].pos;
    const na = a.length > k + 1 && pc <= pa ? pa + 1 : pa;
    const nc = c.length > k + 1 && pa <= pc ? pc + 1 : pc;
    return { owner: a[k].owner, idx1: a[k].idx, idx2: a[k].idx, from: Math.min(na, nc), to: Math.max(na, nc), depth: k };
  }
  /** the cells of a whole-cell selection: a rectangle in a grid (InsetMathGrid::idxBetween), idx1..idx2 in other insets */
  selCells(r: { owner: Owner; idx1: number; idx2: number }): number[][] {
    const g = gridOf(r.owner);
    if (!g) { const out: number[] = []; for (let i = r.idx1; i <= r.idx2; i++) out.push(i); return [out]; }
    const nc = g.ncols;
    const r1 = Math.floor(r.idx1 / nc), r2 = Math.floor(r.idx2 / nc), c1 = Math.min(r.idx1 % nc, r.idx2 % nc), c2 = Math.max(r.idx1 % nc, r.idx2 % nc);
    const rows: number[][] = [];
    for (let row = r1; row <= r2; row++) { const cols: number[] = []; for (let col = c1; col <= c2; col++) cols.push(row * nc + col); rows.push(cols); }
    return rows;
  }
  /** cap::grabSelection: LaTeX of the selection */
  grabSelection(): string {
    const r = this.selRange();
    if (!r) return '';
    if (r.idx1 === r.idx2) return writeCellLatex(this.cellAt({ owner: r.owner, idx: r.idx1, pos: 0 }).slice(r.from, r.to));
    const cells = atomCells(r.owner);
    return this.selCells(r).map(row => row.map(i => writeCellLatex(cells[i] ?? [])).join('&')).join('\\\\');
  }
  /** cap::eraseSelection */
  eraseSelection(): boolean {
    const r = this.selRange();
    if (!r) return false;
    this.slices = this.slices.slice(0, r.depth + 1);
    this.top.idx = r.idx1;
    if (r.idx1 === r.idx2) {
      this.cell.splice(r.from, r.to - r.from);
      this.top.pos = r.from;
    } else {
      const cells = atomCells(r.owner);
      for (const row of this.selCells(r)) for (const i of row) cells[i]?.splice(0);
      this.top.pos = 0;
    }
    this.clearSelection();
    return true;
  }
  grabAndEraseSelection(): string { const s = this.grabSelection(); this.eraseSelection(); return s; }
  /** cap::selClearOrDel with auto_region_delete */
  selClearOrDel() { if (this.selection) this.eraseSelection(); else this.clearSelection(); }
  selectAll() { this.slices = this.slices.slice(0, 1); this.top.idx = 0; this.top.pos = 0; this.resetAnchor(); this.selecting = true; this.top.idx = this.lastidx; this.top.pos = this.lastpos; }

  /* ---- basic movement (DocIterator) */
  posForward(): boolean { if (this.pos === this.lastpos) return false; this.top.pos++; return true; }
  posBackward(): boolean { if (this.pos === 0) return false; this.top.pos--; return true; }
  push(a: Atom, idx = 0, pos = 0) { this.slices.push({ owner: a, idx, pos }); }
  pop(): boolean { if (this.depth === 1) return false; this.slices.pop(); return true; }
  popBackward(): boolean { return this.pop(); }
  popForward(): boolean { if (this.depth === 1) return false; this.slices.pop(); this.top.pos++; return true; }
  /** Cursor::pushBackward: enter an inset at its first cell */
  pushBackward(a: Atom) { this.push(a); this.idxFirst(); }

  /** InsetMathNest::idxFirst / idxLast (with the per-inset overrides) */
  idxFirst(): boolean {
    const o = this.owner;
    if (isHull(o)) { this.idx = 0; this.pos = 0; return true; }
    if (!isActive(o)) return false;
    this.idx = firstArg(o);
    this.pos = 0;
    return true;
  }
  idxLast(): boolean {
    const o = this.owner;
    if (isHull(o)) { this.idx = this.lastidx; this.pos = this.lastpos; return true; }
    if (!isActive(o)) return false;
    this.idx = o.t === 'sqrt' && o.index ? 0 : this.lastidx;
    this.pos = this.lastpos;
    return true;
  }
  /** InsetMathNest::idxNext / idxPrev */
  idxNext(): boolean { if (this.idx === this.lastidx) return false; this.idx++; this.pos = 0; return true; }
  idxPrev(): boolean { if (this.idx === 0) return false; this.idx--; this.pos = this.lastpos; return true; }
  /** idxForward / idxBackward: moving on to the next cell of the same inset (scripts: never) */
  idxForward(): boolean {
    const o = this.owner;
    if (isHull(o) || o.t === 'grid') { if (this.col + 1 === this.ncols) return false; this.idx++; this.pos = 0; return true; }
    if (o.t === 'script') return false;
    if (o.t === 'sqrt') { if (this.idx === 0) return false; this.idx = 0; this.pos = 0; return true; }
    if (o.t === 'frac') return false;
    return this.idxNext();
  }
  idxBackward(): boolean {
    const o = this.owner;
    if (isHull(o) || o.t === 'grid') { if (this.col === 0) return false; this.idx--; this.pos = this.lastpos; return true; }
    if (o.t === 'script') return false;
    if (o.t === 'sqrt') { if (!o.index || this.idx === 1) return false; this.idx = 1; this.pos = this.lastpos; return true; }
    if (o.t === 'frac') return false;
    return this.idxPrev();
  }
  /** idxUpDown of the owner inset */
  idxUpDown(up: boolean): boolean {
    const o = this.owner;
    if (isHull(o) || o.t === 'grid') {
      const g = o as Grid;
      if (up) { if (this.row === 0) return false; this.idx -= g.ncols; } else { if (this.row + 1 >= g.rows.length) return false; this.idx += g.ncols; }
      this.pos = this.host.xToPos ? this.host.xToPos(this.cell, this.xTarget) : 0;
      return true;
    }
    switch (o.t) {
      case 'script': {
        if (this.idx === 0) {
          const has = up ? o.up : o.down;
          if (!has) return false;
          if (this.pos === this.lastpos || this.pos === 0) { this.idx = scriptIdx(o, up); this.pos = 0; return true; }
          return false;
        }
        if (this.idx === scriptIdx(o, true)) { if (up) return false; this.idx = 0; this.pos = this.lastpos; return true; }
        if (this.idx === scriptIdx(o, false)) { if (!up) return false; this.idx = 0; this.pos = this.lastpos; return true; }
        return false;
      }
      case 'frac': {
        // InsetMathFrac::idxUpDown: numerator <-> denominator
        if (o.kind === 'unit' || (o.kind === 'unitfrac' && o.c2)) return false;
        const target = up ? 0 : 1;
        if (this.idx === target) return false;
        this.idx = target;
        this.pos = this.host.xToPos ? this.host.xToPos(this.cell, this.xTarget) : 0;
        return true;
      }
      case 'sqrt': {
        if (!o.index) return false;
        const target = up ? 1 : 0;
        if (this.idx === target) return false;
        this.idx = target; this.pos = up ? this.lastpos : 0;
        return true;
      }
      case 'overset': case 'underset': case 'stackrel': {
        // cell 0 = body, cell 1 = top (overset) / bottom (underset)
        const topIsUp = o.t !== 'underset';
        const target = (up === topIsUp) ? 1 : 0;
        if (this.idx === target) return false;
        this.idx = target; this.pos = this.host.xToPos ? this.host.xToPos(this.cell, this.xTarget) : 0;
        return true;
      }
      case 'xarrow': {
        if (!o.opt) return false;
        const target = up ? 0 : 1;
        if (this.idx === target) return false;
        this.idx = target; this.pos = 0;
        return true;
      }
      default: return false;
    }
  }

  /** Cursor::openable: can the cursor move into this atom? */
  openable(a: Atom | undefined): boolean {
    if (!a || !isActive(a)) return false;
    if (!this.selection || !this.anchor) return true;
    // we can't move into anything new during selection
    if (this.depth >= this.anchor.length) return false;
    return this.anchor[this.depth].owner === a;
  }

  /** Cursor::mathForward */
  mathForward(word = false): boolean {
    if (this.pos < this.lastpos) {
      if (word) {
        const mc = mathClass(this.nextAtom()!);
        do this.posForward(); while (this.pos < this.lastpos && mc === mathClass(this.nextAtom()!));
        if (this.pos < this.lastpos) { const m2 = mathClass(this.nextAtom()!); if (m2 === 'bin' || m2 === 'rel' || m2 === 'punct') do this.posForward(); while (this.pos < this.lastpos && m2 === mathClass(this.nextAtom()!)); }
      } else if (this.openable(this.nextAtom())) {
        this.pushBackward(this.nextAtom()!);
      } else this.posForward();
      return true;
    }
    if (this.idxForward()) return true;
    if (this.depth >= 2 && this.popForward()) return true;
    return false;
  }
  /** Cursor::mathBackward */
  mathBackward(word = false): boolean {
    if (this.pos > 0) {
      if (word) {
        const mc = mathClass(this.prevAtom()!);
        do this.posBackward(); while (this.pos > 0 && mc === mathClass(this.prevAtom()!));
        if (this.pos > 0 && (mc === 'bin' || mc === 'rel' || mc === 'punct')) { const m2 = mathClass(this.prevAtom()!); do this.posBackward(); while (this.pos > 0 && m2 === mathClass(this.prevAtom()!)); }
      } else if (this.openable(this.prevAtom())) {
        this.posBackward();
        this.push(this.nextAtom()!);
        this.idxLast();
      } else this.posBackward();
      return true;
    }
    if (this.idxBackward()) return true;
    if (this.depth >= 2 && this.popBackward()) return true;
    return false;
  }

  /** Cursor::upDownInMath (without the screen-y checks; the view supplies xToPos) */
  upDown(up: boolean): boolean {
    const old = this.clone();
    if (!this.selection) {
      if (this.pos !== 0) {
        const p = this.prevAtom();
        if (p && p.t === 'script' && (up ? p.up : p.down)) { this.top.pos--; this.push(p, scriptIdx(p, up)); this.pos = this.lastpos; return true; }
      }
      if (this.pos !== this.lastpos) {
        const n = this.nextAtom();
        if (n && n.t === 'script' && (up ? n.up : n.down)) { this.push(n, scriptIdx(n, up)); this.pos = 0; return true; }
      }
    }
    if (this.idxUpDown(up)) return true;
    if (this.depth >= 2) {
      // leave the inset upwards/downwards: try the parent's cells
      this.popBackward();
      if (this.idxUpDown(up)) return true;
      // no vertical neighbour: stay where we came from
      this.setSlices(old);
      // LyX moves the cursor out of the inset when there is nothing above/below; we do the same
      this.popBackward();
      return true;
    }
    this.setSlices(old);
    return false;
  }

  /** LFUN_LINE_BEGIN / LFUN_LINE_END */
  lineBegin(): boolean {
    this.macroModeClose();
    if (this.pos !== 0) this.pos = 0;
    else if (this.col !== 0) { this.idx -= this.col; this.pos = 0; }
    else if (this.idx !== 0) { this.idx = 0; this.pos = 0; }
    else return false;
    return true;
  }
  lineEnd(): boolean {
    this.macroModeClose();
    if (this.pos !== this.lastpos) this.pos = this.lastpos;
    else if (this.ncols > 1 && this.col !== this.ncols - 1) { this.idx = this.idx - this.col + this.ncols - 1; this.pos = this.lastpos; }
    else if (this.idx !== this.lastidx) { this.idx = this.lastidx; this.pos = this.lastpos; }
    else return false;
    return true;
  }
  /** LFUN_CELL_FORWARD / BACKWARD (Tab): next cell of the inset, or out */
  cellForward() {
    this.selHandle(false); this.macroModeClose();
    if (!this.idxNext()) { if (this.lastidx === 0) this.popForward(); else { this.idx = 0; this.pos = 0; } }
  }
  cellBackward() {
    this.selHandle(false); this.macroModeClose();
    if (!this.idxPrev()) { if (this.lastidx === 0) this.popBackward(); else { this.idx = this.lastidx; this.pos = 0; } }
  }

  /* ---- insertion */
  plainInsert(a: Atom) { this.cell.splice(this.pos, 0, a); this.top.pos++; }
  plainErase() { this.cell.splice(this.pos, 1); }
  /** Cursor::insert(MathAtom) */
  insertAtom(a: Atom) { this.macroModeClose(); this.selClearOrDel(); this.plainInsert(a); }
  /** Cursor::insert(MathData) */
  insertCell(md: Cell) { this.macroModeClose(); if (this.selection) this.eraseSelection(); this.cell.splice(this.pos, 0, ...md); this.top.pos += md.length; }
  insertChar(c: string) { this.selClearOrDel(); this.insertAtom({ t: 'char', c }); }
  /** Cursor::niceInsert(MathAtom): insert an inset, move the selection into its first cell and the cursor into it */
  niceInsertAtom(a: Atom) {
    this.macroModeClose();
    const safe = this.grabAndEraseSelection();
    this.plainInsert(a);
    if (isActive(a)) {
      const first = firstArg(a);
      const cells = atomCells(a);
      if (safe) cells[first].splice(0, 0, ...parseCell(safe, this.macros, this.mode === 'text' ? 'text' : 'math'));
      this.editInsertedInset();
    }
  }
  /** LyX math-mode (Ctrl+M): `\text{}` in math; inside text math again (`\ensuremath{}`, as `$…$` in \text would be); around the selection */
  mathMode() {
    const sel = this.grabAndEraseSelection();
    this.niceInsertAtom(this.mode === 'text' ? { t: 'ensuremath', body: parseCell(sel, this.macros, 'math') } : { t: 'font', n: 'text', body: parseCell(sel, this.macros, 'text'), mode: 'text' });
  }
  /** Cursor::niceInsert(docstring): parse and insert; a single inset is entered */
  niceInsert(latex: string, enter = true): number {
    if (!latex) return 0;
    const md = parseCell(latex, this.macros, this.mode === 'text' ? 'text' : 'math');
    if (md.length === 1 && (enter || this.selection)) this.niceInsertAtom(md[0]);
    else this.insertCell(md);
    return md.length;
  }
  /**
   * LFUN_PASTE (InsetMathGrid::doDispatch): cells copied from a grid (`x & =1 \\ y & =2`) go in
   * cell by cell from the cursor's cell — each at the cursor position — and columns / rows are
   * added for what does not fit. Where the formula cannot grow (a `$…$`, an equation, a fraction …)
   * the rest is appended to its last cell, so nothing pasted is lost. One cell is niceInsert.
   */
  paste(latex: string): void {
    if (!latex) return;
    const mode = this.mode === 'text' ? 'text' : 'math';
    const rows = parseGridCells(latex, this.macros, mode);
    if (rows.length === 1 && rows[0].length === 1) { this.niceInsert(latex, false); return; }
    this.macroModeClose();
    if (this.selection) this.eraseSelection();
    const g = gridOf(this.owner);
    if (!g) { this.insertCell(rows.flat(2)); return; }
    const startRow = this.row, startCol = this.col, pos = this.pos;
    const growRows = this.gridRowsOK(), growCols = this.gridColsOK();
    // the part that lands in existing cells is inserted at the cursor position, the rest appended
    const fitRows = Math.min(rows.length, g.rows.length - startRow), fitCols = g.ncols - startCol;
    rows.forEach((cells, r) => {
      if (startRow + r >= g.rows.length && growRows) this.addRow(g.rows.length - 1);
      const row = g.rows[Math.min(startRow + r, g.rows.length - 1)];
      cells.forEach((cell, c) => {
        if (startCol + c >= g.ncols && growCols) {
          addCol(g, g.ncols);
          if (!isHull(this.owner) && g.halign !== undefined) g.halign += 'c';
        }
        const target = row.cells[Math.min(startCol + c, g.ncols - 1)];
        if (r < fitRows && c < fitCols) target.splice(Math.min(pos, target.length), 0, ...cell);
        else target.push(...cell);
      });
    });
    this.idx = startRow * g.ncols + startCol;
    this.pos = Math.min(pos, this.lastpos);
  }
  /** Cursor::editInsertedInset: enter the inset just inserted (first empty cell) */
  editInsertedInset() {
    if (this.pos === 0) return;
    const p = this.prevAtom()!;
    if (!isActive(p)) return;
    this.posBackward();
    this.push(p);
    this.idxFirst();
    if (this.cell.length) { if (!this.idxNext()) this.popForward(); }
  }
  /** Cursor::handleNest: wrap the selection into a nest inset (e.g. \left..\right, fonts) */
  handleNest(a: Atom) {
    const safe = this.grabAndEraseSelection();
    const cells = atomCells(a);
    if (cells.length) cells[a.t === 'macro' ? firstArg(a) : 0].push(...parseCell(safe, this.macros, this.mode === 'text' ? 'text' : 'math'));
    this.insertAtom(a);
    this.editInsertedInset();
  }

  /**
   * Where the operand before the cursor begins (the math keyboard's fraction, as Desmos's: after
   * `2x` or `(a+b)` the a/b key makes it the numerator): back to an operator, a space, a big
   * operator or function name, or an opening bracket — a bracketed group `(…)` / `[…]` is taken
   * whole, with what it is applied to (`f(x)`). The cursor's position when nothing precedes it.
   */
  operandStart(): number {
    const cell = this.cell;
    let i = this.pos;
    while (i > 0) {
      const a = cell[i - 1];
      if (a.t === 'char' && (a.c === ')' || a.c === ']')) {
        const open = a.c === ')' ? '(' : '[';
        let depth = 0, j = i - 1;
        for (; j >= 0; j--) {
          const b = cell[j];
          if (b.t !== 'char') continue;
          if (b.c === a.c) depth++;
          else if (b.c === open && --depth === 0) break;
        }
        if (j < 0) break;
        i = j;
        continue;
      }
      if (isOperatorAtom(a) || a.t === 'space' || a.t === 'kern' || (a.t === 'char' && /[\s{]/.test(a.c))) break;
      if ((a.t === 'sym' || a.t === 'cmd') && OPERAND_STOPS.has(a.n)) break;
      i--;
    }
    return i;
  }
  /** select the operand before the cursor (operandStart); false when there is none or a selection already */
  selectOperand(): boolean {
    if (this.selection) return false;
    const start = this.operandStart(), end = this.pos;
    if (start >= end) return false;
    this.pos = start;
    this.resetAnchor();
    this.pos = end;
    this.setSelection();
    return this.selection;
  }

  /* ---- hyperlinks (\href{target}{…}, the link box of editor/links.ts) */
  /**
   * The link the cursor is in, else the one right beside it (a link counts as under the cursor
   * while the cursor touches it, as in a word processor): the atom, the index of the slice whose
   * cell holds it and its position in that cell.
   */
  linkAt(): { atom: Extract<Atom, { t: 'href' }>; slice: number; pos: number } | null {
    for (let i = this.slices.length - 1; i >= 1; i--) {
      const o = this.slices[i].owner as Atom;
      if (o.t === 'href') return { atom: o, slice: i - 1, pos: this.slices[i - 1].pos };
    }
    const prev = this.prevAtom(), next = this.nextAtom();
    if (prev?.t === 'href') return { atom: prev, slice: this.depth - 1, pos: this.pos - 1 };
    if (next?.t === 'href') return { atom: next, slice: this.depth - 1, pos: this.pos };
    return null;
  }
  /**
   * Make the selection a link to `target`, or insert a new link whose content is `text` typed as
   * it would be typed (in math, inside `\text{}`); the cursor ends behind the link. False when the
   * selection spans cells of a grid.
   */
  insertLink(target: string, text: string): boolean {
    const r = this.selRange();
    if (r && r.idx1 !== r.idx2) return false;
    this.macroModeClose();
    if (this.selection) { this.handleNest({ t: 'href', target, body: [] }); return true; }
    const link: Atom = { t: 'href', target, body: [] };
    this.insertAtom(link);
    this.posBackward();
    this.push(link);
    const depth = this.depth;
    if (text && this.mode === 'math') this.niceInsertAtom({ t: 'font', n: 'text', body: [], mode: 'text' });
    for (const ch of text) { if (ch === '\\') this.insertAtom({ t: 'cmd', n: 'textbackslash' }); else this.interpretChar(ch); }
    this.macroModeClose();
    this.slices = this.slices.slice(0, depth);
    this.popForward();
    return true;
  }
  /** Take the link under the cursor away; its content stays where it was, the cursor too. */
  unlink(): boolean {
    const l = this.linkAt();
    if (!l) return false;
    this.clearSelection();
    const inside = this.slices[l.slice + 1]?.owner === l.atom;
    const cell = this.cellAt(this.slices[l.slice]);
    cell.splice(l.pos, 1, ...l.atom.body);
    if (inside) {
      const at = this.slices[l.slice + 1].pos;
      this.slices.splice(l.slice + 1, 1);
      this.slices[l.slice].pos = l.pos + at;
    } else if (this.pos > l.pos) this.pos = l.pos + l.atom.body.length;
    return true;
  }

  /* ---- colour: LyX's text colour applied in a formula (InsetMathNest::handleFont2 wraps the
   * selection in InsetMathColor, written `{\color{c} …}`) */
  /** The innermost colour the cursor is in (`\color` / `\textcolor`; `\normalcolor` resets it). */
  colorAt(): string | null {
    for (let i = this.slices.length - 1; i >= 1; i--) {
      const o = this.slices[i].owner as Atom;
      if (o.t === 'color') return o.color === 'normalcolor' ? null : o.color;
    }
    return null;
  }
  /**
   * Colour the selection `color` (null: the default colour again). A selection that is one colour
   * atom, or all of one's content, changes that atom; otherwise the selection is wrapped in a new
   * one, and colours inside it give way (as in a word processor). No selection: a colour atom to
   * type into (LyX), or the one the cursor is in changes / goes away. False when the selection
   * spans cells of a grid.
   */
  setColor(color: string | null): boolean {
    this.macroModeClose();
    const r = this.selRange();
    if (r && r.idx1 !== r.idx2) return false;
    if (!r) {
      let i = this.slices.length - 1;
      while (i >= 1 && (this.slices[i].owner as Atom).t !== 'color') i--;
      const around = i >= 1 ? this.slices[i].owner as Extract<Atom, { t: 'color' }> : null;
      if (!color) { if (!around) return false; this.unwrapSlice(i, false); return true; }
      if (around && !around.body.length) { around.color = color; return true; }
      this.handleNest({ t: 'color', color, body: [], old: true });
      return true;
    }
    const cell = this.cellAt({ owner: r.owner, idx: r.idx1, pos: 0 });
    const one = r.to - r.from === 1 && cell[r.from]?.t === 'color' ? cell[r.from] as Extract<Atom, { t: 'color' }> : null;
    const owner = (r.owner as Atom).t === 'color' && r.from === 0 && r.to === cell.length ? r.owner as Extract<Atom, { t: 'color' }> : null;
    if (one && color) { one.color = color; return true; }
    if (owner && color) { owner.color = color; return true; }
    if (one) {
      cell.splice(r.from, 1, ...one.body);
      this.clearSelection();
      this.slices = this.slices.slice(0, r.depth + 1);
      Object.assign(this.slices[r.depth], { idx: r.idx1, pos: r.from + one.body.length });
      return true;
    }
    if (owner) { this.clearSelection(); this.slices = this.slices.slice(0, r.depth + 1); this.unwrapSlice(r.depth, true); return true; }
    const inside = this.colorAt() !== null;
    const body = uncolor(parseCell(this.grabAndEraseSelection(), this.macros, this.mode === 'text' ? 'text' : 'math'));
    if (color) this.insertAtom({ t: 'color', color, body, old: true });
    else if (inside) this.insertAtom({ t: 'color', color: 'normalcolor', body, old: true });
    else this.insertCell(body);
    return true;
  }
  /** Replace the colour atom that slice `i` is inside of by its content; the cursor stays in the content (or goes behind it, `after`). */
  private unwrapSlice(i: number, after: boolean): void {
    const atom = this.slices[i].owner as Extract<Atom, { t: 'color' }>;
    const parent = this.slices[i - 1];
    const at = after ? atom.body.length : this.slices[i].pos;
    this.cellAt(parent).splice(parent.pos, 1, ...atom.body);
    this.slices.splice(i, 1);
    parent.pos += at;
    if (after) this.slices = this.slices.slice(0, i);
  }

  /** the mode of the cell the cursor is in (text inside \text{}, \mbox{} …) */
  get mode(): 'math' | 'text' {
    for (let i = this.slices.length - 1; i >= 1; i--) {
      const o = this.slices[i].owner as Atom;
      if (o.t === 'font') return o.mode;
      if (o.t === 'box') return o.n === 'boxed' ? 'math' : 'text';
      if (o.t === 'ensuremath' || o.t === 'macro') return 'math';
      if (o.t === 'makebox') return 'text';
      if (o.t === 'grid' && o.env === 'tabular') return 'text';
    }
    return 'math';
  }

  /* ---- macro mode (typing a command name after a backslash) */
  inMacroMode(): boolean { const p = this.prevAtom(); return !!p && p.t === 'unknown' && !p.final; }
  activeMacro(): Extract<Atom, { t: 'unknown' }> | null { const p = this.prevAtom(); return p && p.t === 'unknown' && !p.final ? p : null; }
  macroName(): string { return this.activeMacro()?.n ?? ''; }
  /** Is the command name being typed a complete, known command (`\beta`, a document macro)? */
  macroNameKnown(): boolean { const n = this.macroName().slice(1); return n.length > 0 && isKnownCommand(n, this.macros); }
  /** Cursor::macroModeClose: turn the typed name into the real inset */
  macroModeClose(cancel = false): boolean {
    const p = this.activeMacro();
    if (!p) return false;
    p.final = true;
    const sel = p.sel ?? '';
    const s = p.n;
    this.top.pos--;
    this.plainErase();
    if (s === '\\' || cancel) return false;
    const name = s.slice(1);
    // \limits / \nolimits apply to the previous atom
    if (name === 'limits' || name === 'nolimits') {
      const prev = this.prevAtom() as { limits?: Limits } | undefined;
      if (prev && allowsLimitsChange(prev as Atom)) { prev.limits = name; return true; }
      return false;
    }
    // \bigl( etc.: a size modifier followed by a delimiter
    const big = /^(big|Big|bigg|Bigg|biggg|Biggg)[lmr]?$/.test(name) ? name : null;
    const userMacro = this.macros[name];
    let atom: Atom;
    if (userMacro) atom = { t: 'macro', n: name, args: Array.from({ length: userMacro.nargs }, () => [] as Cell), nopt: userMacro.nopt ?? 0 };
    else if (big) atom = { t: 'unknown', n: '\\' + name, final: true };
    else if (name === 'left' || name === 'right') atom = { t: 'unknown', n: '\\' + name, final: true };
    else atom = createInsetMath(name, this.macros);
    // selection as the first argument
    const cells = atomCells(atom);
    if (cells.length && sel) cells[firstArg(atom)].push(...parseCell(sel, this.macros));
    // mode changes: a text command inside math is wrapped … we keep it simple and insert directly
    this.plainInsert(atom);
    return true;
  }

  /* ---- InsetMathNest::interpretChar */
  interpretChar(c: string): boolean {
    // a script or argument typed as TeX that holds its token already (a symbol from the palette, a
    // command closed with → or Tab) is left before anything else goes in
    this.tokenDone();
    const done = this.interpret(c);
    this.tokenDone();
    return done;
  }
  private interpret(c: string): boolean {
    let saveSelection = '';
    if (c === '^' || c === '_') saveSelection = this.grabAndEraseSelection();
    this.xTarget = null;
    if (this.inMacroMode()) {
      const p = this.activeMacro()!;
      const name = p.n;
      if (name === '\\#') { this.backspace(); const n = Number(c); if (n >= 1 && n <= 9) this.insertAtom({ t: 'hash', n: '#' + n }); return true; }
      const starMacro = c === '*' && (SYMBOLS[name.slice(1) + '*'] || this.macros[name.slice(1) + '*']);
      if (/^[A-Za-z]$/.test(c) || starMacro) { p.n = name + c; return true; }
      if (name === '\\') {
        if (c === '\\' && this.mode === 'math' && this.texNewlineOK()) { this.backspace(); this.texNewline(); }
        else if (c === '\\') { this.backspace(); this.niceInsertAtom(this.mode === 'text' ? { t: 'cmd', n: 'textbackslash' } : { t: 'sym', n: 'backslash' }); }
        else if (c === '^' && this.mode === 'math') { this.backspace(); this.niceInsertAtom({ t: 'sym', n: 'mathcircumflex' }); }
        else if (c === '{' || c === '%') {
          const sel = p.sel ?? '';
          this.backspace();
          if (c === '{') this.niceInsertAtom({ t: 'brace', body: parseCell(sel, this.macros) });
          else this.niceInsertAtom({ t: 'comment', text: sel });
        } else if (c === '#') p.n = name + c;
        else { this.backspace(); this.niceInsertAtom(createInsetMath(c, this.macros)); }
        return true;
      }
      const bigName = name.slice(1);
      if (/^(big|Big|bigg|Bigg|biggg|Biggg)[lmr]?$/.test(bigName)) {
        const delim = c === '{' ? '\\{' : c === '}' ? '\\}' : c;
        if (isBigDelim(delim)) { p.final = true; this.top.pos--; this.plainErase(); this.plainInsert({ t: 'big', n: bigName, d: delim }); return true; }
      }
      if ((bigName === 'left' || bigName === 'right') && (isBigDelim(c) || c === '.')) {
        // LyX has no special case; we insert the delimiter pair as the math-delim command does
        p.final = true; this.top.pos--; this.plainErase();
        if (bigName === 'left') { const pair = matchingDelim(c); this.handleNest({ t: 'delim', l: delimName(c), r: delimName(pair), body: [] }); }
        else {
          // \right<d> closes the pair with the delimiter the author typed — an asymmetric pair
          // (the evaluation bar \left. ... \right|) is typed exactly like the symmetric ones
          const d = this.depth >= 2 && (this.owner as Atom).t === 'delim' ? (this.owner as Atom & { t: 'delim' }) : null;
          if (d) d.r = delimName(c);
          this.popForwardIfIn('delim');
        }
        return true;
      }
      if (this.macroModeClose()) {
        const atom = this.prevAtom();
        if (atom && isActive(atom)) {
          this.posBackward(); this.push(atom); this.idxFirst();
          // `\mathcal{F}` typed as TeX: the brace opens the argument, it is not a brace group of its own
          // (the arguments in the order TeX reads them: `\overset{top}{base}`)
          if (c === '{' && !this.cell.length) { this.idx = typedArgs(atom)[0]; this.braced.add(this.cell); return true; }
          if (this.cell.length) { if (!this.idxNext()) this.popForward(); }
          else if (this.tex) { this.idx = typedArgs(atom)[0]; this.awaitToken(); }
        }
      }
      if (c === '{') { this.tokenDone(); this.niceInsertAtom({ t: 'brace', body: [] }); }
      else if (c !== ' ') this.interpretChar(c);
      return true;
    }
    if (this.selection && c === ' ') { this.clearSelection(); return true; }
    if (c === '\\') {
      const safe = this.grabAndEraseSelection();
      this.insertAtom({ t: 'unknown', n: '\\', final: false, sel: safe });
      return true;
    }
    this.selClearOrDel();
    const mode = this.mode;
    if (c === '\n') { if (mode !== 'math') this.insertChar(c); return true; }
    if (c === ' ') {
      // TeX skips the spaces before a script's or an argument's token (`\frac 1 2`, `x^ 2`)
      if (this.pendingToken()) return true;
      if (mode !== 'math') {
        const pos = this.pos, last = this.lastpos;
        const prev = this.prevAtom(), next = this.nextAtom();
        const isSp = (a: Atom | undefined) => !!a && a.t === 'char' && a.c === ' ';
        if ((pos === 0 && last === 0) || (pos === 0 && !isSp(next)) || (pos === last && !isSp(prev)) || (pos > 0 && !isSp(prev) && !isSp(next))) this.insertChar(c);
        return true;
      }
      const prev = this.prevAtom();
      if (this.pos !== 0 && prev && prev.t === 'space' && prev.len === undefined) { prev.n = nextSpace(prev.n); return true; }
      // typed as TeX — inside braces the author typed (`\frac{a + b}{c}`), or after an operator a
      // formula cannot end with (`x = \sqrt{y}`): a TeX space, nothing to insert, no leaving
      if (this.braced.has(this.cell) || this.bracketed.has(this.cell) || (this.depth >= 2 && this.texGrids.has(this.owner as Atom))) return true;
      if (prev && isOperatorAtom(prev) && (this.depth === 1 || (this.owner as Atom).t !== 'script')) return true;
      if (this.popForward()) return true;
      return this.pos !== this.lastpos;   // at the very end: leave the formula (caller handles false)
    }
    if (mode !== 'text') {
      if (c === '_') { this.script(false, saveSelection, true); return true; }
      if (c === '^') { this.script(true, saveSelection, true); return true; }
      if (c === '~') { this.niceInsertAtom({ t: 'sym', n: 'sim' }); return true; }
    } else {
      if (c === '^') { this.niceInsertAtom({ t: 'cmd', n: 'textasciicircum' }); return true; }
      if (c === '~') { this.niceInsertAtom({ t: 'cmd', n: 'textasciitilde' }); return true; }
    }
    if (c === '}' && this.depth >= 2 && (this.owner as Atom).t === 'brace' && this.pos === this.lastpos) {
      // the closing brace of a group typed as TeX (`\cmd{…}`): `\begin{pmatrix}` makes that grid, `\end{…}` leaves it, else out of the group
      if (this.texEnvironment()) return true;
      this.popForward();
      return true;
    }
    if (c === '}' && !this.braced.has(this.cell) && this.depth >= 2 && (this.owner as Atom).t === 'script' && this.pos === this.lastpos) {
      // a script typed without braces holds one thing in TeX (`\varepsilon_0}`): the brace closes what encloses it
      const saved = this.clone();
      while (this.depth >= 2 && !this.braced.has(this.cell) && (this.owner as Atom).t === 'script' && this.pos === this.lastpos) this.popForward();
      if (!(this.braced.has(this.cell) && this.pos === this.lastpos)) this.setSlices(saved);
    }
    if (c === '}' && this.braced.has(this.cell) && this.pos === this.lastpos) {
      // the closing brace of an argument or script opened with `{`: on to the next argument
      // (`\frac{a}{b}`, `\overset{top}{base}`) or out — a script's (`x^{2}`) always out
      const o = this.owner as Atom, idx = this.idx, before = this.clone();
      this.braced.delete(this.cell);
      const next = o.t === 'script' ? -1 : nextTypedArg(o, idx);
      if (next >= 0) { this.idx = next; this.pos = 0; this.expectBrace = this.cell; this.awaitToken(); }
      else { this.popForward(); this.noteExit(before, { owner: o, idx, mark: 'brace' }); }
      return true;
    }
    if (c === '{' && this.expectBrace === this.cell && this.pos === 0 && !this.cell.length) { this.expectBrace = null; this.oneToken.delete(this.cell); this.braced.add(this.cell); return true; }
    if (this.depth >= 2 && this.tex) {
      // `\sqrt[3]{x}` typed as TeX: `[` before the root's token opens its index, `]` goes back to the root
      const o = this.owner as Atom;
      if (c === '[' && o.t === 'sqrt' && !o.index && this.pendingToken()) { this.oneToken.delete(this.cell); o.index = []; this.idx = 1; this.pos = 0; this.bracketed.add(o.index); return true; }
      if (c === ']' && this.bracketed.has(this.cell) && this.pos === this.lastpos) { this.bracketed.delete(this.cell); this.idx = 0; this.pos = 0; this.awaitToken(); return true; }
    }
    if (c === '&' && this.gridCellNext()) return true;
    if (c === '{' || c === '}' || c === '&' || c === '$' || c === '#' || c === '%' || c === '_') { this.niceInsertAtom(createInsetMath(c, this.macros)); return true; }
    this.insertChar(c);
    return true;
  }

  private popForwardIfIn(t: Atom['t']) { if (this.depth >= 2 && (this.owner as Atom).t === t) this.popForward(); }

  /* ---- environments typed as TeX: \begin{pmatrix} a & b \\ c & d \end{pmatrix} */

  /** in a grid (a matrix, cases, a multi-column hull): `&` goes to the next cell of the row, adding a column at its end */
  private gridCellNext(): boolean {
    const o = this.owner;
    const g = gridOf(o);
    if (!g || (isHull(o) && !COL_HULLS.has(o.type))) return false;
    if (this.col + 1 < g.ncols) { this.idx++; this.pos = 0; return true; }
    return this.gridAppendColumn();
  }
  /** `\\` typed as TeX: a new row after this one, the cursor in its first cell; a displayed equation becomes a gather (rows, no columns) */
  private texNewline(): void {
    const o = this.owner;
    if (isHull(o) && o.type === 'equation') mutateHull(o, 'gather');
    const g = gridOf(this.owner);
    if (!g) return;
    const r = this.row;
    // what follows the cursor in its cell starts the new row
    const tail = this.cell.splice(this.pos);
    this.addRow(r);
    this.idx = (r + 1) * g.ncols;
    this.pos = 0;
    this.cell.push(...tail);
  }
  /** `\\` typed makes a new row: in a grid or a display formula (not an inline one) */
  private texNewlineOK(): boolean {
    const o = this.owner;
    if (isHull(o)) return o.type !== 'simple' && (ROW_HULLS.has(o.type) || o.type === 'equation');
    return !!gridOf(o);
  }
  /** `}` closing `\begin{env}` (a grid of that environment, the cursor in its first cell) or `\end{…}` (out of the grid) */
  private texEnvironment(): boolean {
    const brace = this.owner as Atom & { t: 'brace'; body: Cell };
    const name = brace.body.length && brace.body.every(a => a.t === 'char' && /[A-Za-z*]/.test(a.c)) ? brace.body.map(a => (a as { c: string }).c).join('') : '';
    if (!name) return false;
    const parent = this.slices[this.slices.length - 2];
    const cell = atomCells(parent.owner)[parent.idx];
    const before = cell[parent.pos - 1];
    const cmd = before && before.t === 'cmd' ? before.n : '';
    if (cmd !== 'begin' && cmd !== 'end') return false;
    if (cmd === 'begin' && !TEX_GRID_ENVS.has(name)) return false;
    // the `\begin` / `\end` and its brace go
    this.slices.pop();
    cell.splice(parent.pos - 1, 2);
    this.top.pos = parent.pos - 1;
    if (cmd === 'end') {
      if (!isHull(this.owner) && gridOf(this.owner)) this.popForward();
      return true;
    }
    const ncols = name === 'cases' || name === 'aligned' || name === 'alignedat' || name === 'split' ? 2 : 1;
    const g: Atom = { t: 'grid', env: name.replace(/\*$/, ''), ncols, rows: [{ cells: Array.from({ length: ncols }, () => [] as Cell) }], ...(name === 'array' ? { halign: 'c' } : {}) } as Atom;
    this.texGrids.add(g);
    this.plainInsert(g);
    this.top.pos--;
    this.push(g, 0, 0);
    return true;
  }

  /** InsetMathNest::script: ^ and _ */
  script(up: boolean, saveSelection = '', typed = false): boolean {
    if (this.inMacroMode() && this.macroName() === '\\') {
      if (up) this.niceInsertAtom({ t: 'sym', n: 'mathcircumflex' }); else this.interpretChar('_');
      return true;
    }
    this.macroModeClose();
    const o = this.owner;
    if (!isHull(o) && o.t === 'script' && this.idx === 0) {
      ensureScript(o, up);
      this.idx = scriptIdx(o, up); this.pos = 0;
    } else if (this.pos !== 0 && this.prevAtom()!.t === 'script') {
      this.top.pos--;
      const s = this.nextAtom() as Extract<Atom, { t: 'script' }>;
      const had = !!(up ? s.up : s.down)?.length;
      this.push(s);
      ensureScript(s, up);
      this.idx = scriptIdx(s, up); this.pos = this.lastpos;
      // typed as TeX, `^` on a superscript (`x^2^3`, "Double superscript" for TeX): a superscript of its
      // last token, x^{2^{3}}, as Word's linear input reads it — and on out of both once that is typed
      if (typed && this.tex && had && !saveSelection) { this.oneToken.add(this.cell); return this.script(up, '', true); }
    } else {
      let s: Extract<Atom, { t: 'script' }>;
      if (this.pos === 0) { s = { t: 'script', nuc: [] }; this.insertAtom(s); }
      else { s = { t: 'script', nuc: [this.prevAtom()!] }; this.cell[this.pos - 1] = s; }
      ensureScript(s, up);
      this.top.pos--;
      this.push(s, 1, 0);
    }
    this.niceInsert(saveSelection, false);
    this.resetAnchor(); this.clearSelection();
    // `x^{` typed as TeX: the brace opens the script, it is not a brace of its own
    if (!this.cell.length) this.expectBrace = this.cell;
    if (typed) this.awaitToken();
    return true;
  }

  /* ---- TeX's one token after `^`, `_` and a command typed without `{` (host.typingTex) */

  /** Tab / Enter on a command name being typed: the command, the cursor in its first argument (LyX) — one token's worth when typed as TeX */
  finishMacro(): void { this.macroModeClose(); this.editInsertedInset(); this.awaitToken(); this.tokenDone(); }

  private get tex(): boolean { return !!this.host.typingTex?.(); }
  /** the cursor is at the start of an empty script or argument that waits for its one token */
  pendingToken(): boolean { return this.oneToken.has(this.cell) && !this.cell.length; }
  /** the (empty) cell the cursor is in takes one token, or a `{` that opens it as a group — typed as TeX only */
  awaitToken(): void {
    if (!this.tex || this.cell.length || this.depth < 2) return;
    this.expectBrace = this.cell;
    this.oneToken.add(this.cell);
  }
  /**
   * A script or argument typed as TeX without `{` holds one token: once it is there — the cursor at
   * the end of the cell, no command name still being typed — the cursor goes on to the command's
   * next argument (`\frac12`) or out, and on out of every enclosing one-token cell this completes
   * (`x^\frac12` + 1: the fraction, then the superscript). LyX's rule elsewhere: the cursor stays
   * in the box until → or Space.
   */
  tokenDone(): void {
    while (this.depth >= 2 && this.oneToken.has(this.cell) && this.lastpos > 0 && this.pos === this.lastpos && !this.inMacroMode() && !this.selection) {
      const o = this.owner as Atom, idx = this.idx, before = this.clone();
      this.oneToken.delete(this.cell);
      const next = o.t === 'script' ? -1 : nextTypedArg(o, idx);
      if (next >= 0) { this.idx = next; this.pos = 0; this.awaitToken(); return; }
      this.popForward();
      this.noteExit(before, { owner: o, idx, mark: 'token' });
    }
  }
  /** the cursor left `level` by itself (typed as TeX); an exit right where the last one landed carries that one on */
  private noteExit(before: Slice[], level: TokenLevel): void {
    if (!this.tex) return;
    const inner = this.tokenExit && sameSlices(this.tokenExit.at, before) ? this.tokenExit.levels : [];
    this.tokenExit = { at: this.clone(), levels: [level, ...inner] };
  }
  /**
   * Backspace right after the cursor left a script or argument by itself (`x^2|`): back to the end of
   * what was typed in there, which the Backspace then deletes — `x^|`, waiting for a token again — as
   * Backspace takes back the last character of LaTeX source. Only where it landed, with what it
   * left still there.
   */
  private reenterToken(): boolean {
    const exit = this.tokenExit;
    if (!exit || !sameSlices(exit.at, this.slices)) return false;
    this.tokenExit = null;
    const saved = this.clone();
    for (const l of exit.levels) {
      if (this.prevAtom() !== l.owner || l.idx >= nargs(l.owner)) { this.setSlices(saved); return false; }
      this.posBackward(); this.push(l.owner, l.idx); this.pos = this.lastpos;
    }
    // each level is again what it was: a group a `}` closes, or one token the cursor leaves by itself
    for (const l of exit.levels) (l.mark === 'brace' ? this.braced : this.oneToken).add(atomCells(l.owner)[l.idx]);
    return true;
  }

  /* ---- deletion (Cursor::backspace / erase / pullArg) */
  backspace(force = false): boolean {
    if (this.selection) { this.eraseSelection(); return true; }
    this.reenterToken();
    if (this.pos === 0) {
      const o = this.owner;
      if (this.lastpos === 0 && !isHull(o) && o.t === 'script' && this.idx > 0) {
        // an empty superscript or subscript (`x^|`): it goes, its nucleus stays — LyX's pullArg took
        // the nucleus with it (the script's own cell is empty)
        if (this.cell === o.up) delete o.up; else delete o.down;
        this.pop();
        if (!o.up && !o.down) { this.cell.splice(this.pos, 1, ...o.nuc); this.pos += o.nuc.length; }
        else this.pos++;
        this.clearSelection();
        return true;
      }
      if (this.lastpos === 0 && nargs(o) === 1 && !isHull(o)) {
        // empty one-cell inset: delete it
        this.popBackward(); this.plainErase(); this.clearSelection(); return true;
      }
      if (isHull(o)) return false;   // at the very start of the formula: leave
      if (o.t === 'grid' || isHull(o)) { return this.mathBackward(); }
      this.pullArg();
      return true;
    }
    if (this.inMacroMode()) { const p = this.activeMacro()!; if (p.n.length > 1) { p.n = p.n.slice(0, -1); return true; } }
    const prev = this.prevAtom()!;
    if (!force && confirmDeletion(prev)) { this.resetAnchor(); this.selecting = true; this.top.pos--; return true; }
    this.top.pos--; this.plainErase();
    return true;
  }
  erase(force = false): boolean {
    if (this.inMacroMode()) return true;
    if (this.selection) { this.eraseSelection(); return true; }
    const o = this.owner;
    // InsetMathHull::doDispatch LFUN_CHAR_DELETE_FORWARD: Delete at the end of a row's last cell
    // (where the number/label is drawn) first removes the row's label, then its number, before
    // the grid behaviour applies
    if (isHull(o) && this.pos === this.lastpos && this.col + 1 === o.ncols) {
      const r = this.row;
      if (o.labels[r]) { o.labels[r] = undefined; return true; }
      if (o.numberedRows[r]) { o.numberedRows[r] = false; return true; }
    }
    if (this.pos === this.lastpos && this.idxDelete()) return true;
    if (this.pos === this.lastpos) {
      if (isHull(o)) return false;
      const oneCell = nargs(o) === 1;
      if (oneCell && this.lastpos === 0) { this.popBackward(); this.plainErase(); this.clearSelection(); return true; }
      if (!oneCell) this.idxGlue(); else this.pullArg();   // LyX ≥ 2.4 leaves one-cell insets alone; users expect the dissolve
      return true;
    }
    const next = this.nextAtom()!;
    if (!force && confirmDeletion(next)) { this.resetAnchor(); this.selecting = true; this.top.pos++; return true; }
    this.plainErase();
    return true;
  }
  /** Cursor::pullArg: replace the inset by the content of the current cell */
  pullArg(): boolean {
    const md = this.cell.slice();
    if (!this.popBackward()) return false;
    this.plainErase();
    this.cell.splice(this.pos, 0, ...md);
    this.clearSelection();
    return true;
  }
  /** InsetMathGrid::idxDelete: delete an empty row when Delete is pressed at its end */
  private idxDelete(): boolean {
    const g = gridOf(this.owner);
    if (!g || g.rows.length === 1) return false;
    if (isHull(this.owner) && !ROW_HULLS.has(this.owner.type)) return false;
    const row = this.row;
    if (!g.rows[row].cells.every(c => !c.length)) return false;
    this.delRow(row);
    if (this.idx >= g.rows.length * g.ncols) this.idx = g.rows.length * g.ncols - 1;
    this.pos = this.lastpos;
    return true;
  }
  /** InsetMathGrid::idxGlue: join with the next cell / row */
  private idxGlue() {
    const g = gridOf(this.owner);
    if (!g) return;
    const c = this.col, r = this.row;
    if (c + 1 === g.ncols) {
      if (r + 1 !== g.rows.length) { for (let cc = 0; cc < g.ncols; cc++) g.rows[r].cells[c].push(...g.rows[r + 1].cells[cc]); this.delRow(r + 1); }
    } else {
      g.rows[r].cells[c].push(...g.rows[r].cells[c + 1]);
      for (let cc = c + 2; cc < g.ncols; cc++) g.rows[r].cells[cc - 1] = g.rows[r].cells[cc];
      g.rows[r].cells[g.ncols - 1] = [];
    }
  }

  /* ---- rows of grids and hulls */
  addRow(row: number) {
    const g = gridOf(this.owner);
    if (!g) return;
    if (isHull(this.owner) && !ROW_HULLS.has(this.owner.type)) return;
    g.rows.splice(row + 1, 0, { cells: Array.from({ length: g.ncols }, () => [] as Cell) });
    if (isHull(this.owner)) {
      const h = this.owner;
      let numbered = numberedType(h);
      let label: string | undefined;
      if (h.type === 'multline') { if (row + 1 === g.rows.length - 1) { h.numberedRows[row] = false; label = h.labels[row]; h.labels[row] = undefined; } else numbered = false; }
      h.numberedRows.splice(row + 1, 0, numbered);
      h.labels.splice(row + 1, 0, label);
    }
  }
  delRow(row: number) {
    const g = gridOf(this.owner);
    if (!g || g.rows.length <= 1) return;
    if (isHull(this.owner) && !ROW_HULLS.has(this.owner.type)) return;
    g.rows.splice(row, 1);
    if (isHull(this.owner)) { this.owner.numberedRows.splice(row, 1); this.owner.labels.splice(row, 1); }
  }

  /* ---- LyX tabular-feature append-row / delete-row / append-column / delete-column in grids
     (matrices, cases, arrays) and multi-row hulls (InsetMathGrid::doDispatch; InsetMathHull
     restricts rows to rowChangeOK() and columns to colChangeOK() types) */
  /** Can rows be added / removed at the cursor (LyX InsetMathHull::rowChangeOK for hulls)? */
  gridRowsOK(): boolean {
    const g = gridOf(this.owner);
    return !!g && (!isHull(this.owner) || ROW_HULLS.has(this.owner.type));
  }
  /** Can columns be added / removed at the cursor (InsetMathHull::colChangeOK)? */
  gridColsOK(): boolean {
    const g = gridOf(this.owner);
    return !!g && (!isHull(this.owner) || COL_HULLS.has(this.owner.type));
  }
  /** append-row: a new row below the current one; the cursor moves into it */
  gridAppendRow(): boolean {
    if (!this.gridRowsOK()) return false;
    const g = gridOf(this.owner)!;
    const r = this.row, c = this.col;
    this.addRow(r);
    this.idx = (r + 1) * g.ncols + c;
    this.pos = 0;
    return true;
  }
  /** delete-row: remove the current row (the last row of a grid stays) */
  gridDeleteRow(): boolean {
    if (!this.gridRowsOK()) return false;
    const g = gridOf(this.owner)!;
    if (g.rows.length <= 1) return false;
    const r = this.row, c = this.col;
    this.delRow(r);
    this.idx = Math.min(r, g.rows.length - 1) * g.ncols + c;
    this.pos = 0;
    return true;
  }
  /** append-column: a new column right of the current one; the cursor moves into it */
  gridAppendColumn(): boolean {
    if (!this.gridColsOK()) return false;
    const g = gridOf(this.owner)!;
    const r = this.row, c = this.col;
    addCol(g, c + 1);
    if (!isHull(this.owner) && g.halign !== undefined) g.halign = g.halign.slice(0, c + 1) + 'c' + g.halign.slice(c + 1);
    this.idx = r * g.ncols + c + 1;
    this.pos = 0;
    return true;
  }
  /** delete-column: remove the current column (the last column stays) */
  gridDeleteColumn(): boolean {
    if (!this.gridColsOK()) return false;
    const g = gridOf(this.owner)!;
    if (g.ncols <= 1) return false;
    const r = this.row, c = this.col;
    delCol(g, c);
    if (!isHull(this.owner) && g.halign !== undefined) g.halign = g.halign.slice(0, c) + g.halign.slice(c + 1);
    this.idx = r * g.ncols + Math.min(c, g.ncols - 1);
    this.pos = 0;
    return true;
  }
  /** LFUN_NEWLINE_INSERT: split the current row at the cursor (hulls mutate simple/equation into align first) */
  newline() {
    // in a script, fraction, root … of a row of a displayed formula: the row breaks after it — a \\
    // typed inside left the script's braces around the next row (d\lambda_{i\\ &= …})
    if (!isHull(this.owner) && !gridOf(this.owner)) {
      let up = this.depth - 1;
      while (up > 0 && !isHull(this.slices[up - 1].owner) && !gridOf(this.slices[up - 1].owner)) up--;
      if (up > 0) while (this.depth > up) this.popForward();
    }
    const o = this.owner;
    if (isHull(o) && (o.type === 'simple' || o.type === 'equation')) {
      const p = this.pos;
      mutateHull(o, 'align');
      let pos = p;
      for (let idx = 0; idx < nargs(o); idx++) { const c = atomCells(o)[idx]; if (c.length < pos) pos -= c.length; else { this.idx = idx; this.pos = pos; break; } }
    }
    const g = gridOf(this.owner);
    if (!g) { this.insertAtom({ t: 'cmd', n: '\\' }); return; }
    if (isHull(this.owner) && !ROW_HULLS.has(this.owner.type)) return;
    const oldr = this.row, oldc = this.col;
    this.addRow(oldr);
    const rows = g.rows;
    for (let c = oldc + 1; c < g.ncols; c++) { const t = rows[oldr].cells[c]; rows[oldr].cells[c] = rows[oldr + 1].cells[c]; rows[oldr + 1].cells[c] = t; }
    // split the current cell at the cursor: the tail goes to the new row's cell in the same column
    const tail = this.cell.splice(this.pos);
    rows[oldr + 1].cells[oldc].splice(0, 0, ...tail);
    this.idx = (oldr + 1) * g.ncols + oldc;
    this.pos = 0;
  }

  /* ---- fonts (InsetMathNest::handleFont) */
  handleFont(font: string) {
    const o = this.owner;
    if (!isHull(o) && (o.t === 'font' || o.t === 'class') && o.n === font) {
      // toggle off: split the font inset around the cursor / selection
      const safe = this.selection ? this.grabAndEraseSelection() : '';
      if (this.lastpos !== 0) {
        if (this.pos === 0) this.popBackward();
        else if (this.pos === this.lastpos) this.popForward();
        else {
          const head = this.cell.splice(0, this.pos);
          const at: Atom = { ...(o as Extract<Atom, { t: 'font' }>), body: head };
          this.popBackward(); this.plainInsert(at);
        }
      } else { this.popBackward(); this.plainErase(); }
      if (safe) this.insertCell(parseCell(safe, this.macros));
      return;
    }
    this.handleNest(createInsetMath(font, this.macros));
  }

  /* ---- hull-level commands */
  numberToggle() {
    const h = this.hull;
    const old = numberedType(h);
    if (h.type === 'multline') { const row = h.rows.length - 1; h.numberedRows[row] = !old; if (old) h.labels[row] = undefined; }
    else for (let row = 0; row < h.rows.length; row++) { h.numberedRows[row] = !old; if (old) h.labels[row] = undefined; }
  }
  numberLineToggle() {
    const h = this.hull;
    const r = h.type === 'multline' ? h.rows.length - 1 : this.slices[0].idx / h.ncols | 0;
    const old = h.numberedRows[r] === true;
    h.numberedRows[r] = !old;
    if (old) h.labels[r] = undefined;
  }
  /** LyX math-label: the label of the cursor's row (`row` overrides it), which becomes numbered */
  setLabel(label: string, row?: number) {
    const h = this.hull;
    const r = h.type === 'multline' ? h.rows.length - 1 : row !== undefined && row >= 0 && row < h.rows.length ? row : this.slices[0].idx / h.ncols | 0;
    if (label.trim()) h.numberedRows[r] = true;
    h.labels[r] = label.trim() || undefined;
  }
  mutate(type: HullType) {
    const row = this.slices[0].idx / this.hull.ncols | 0, col = this.slices[0].idx % this.hull.ncols;
    mutateHull(this.hull, type);
    this.slices = this.slices.slice(0, 1);
    this.idx = Math.min(row * this.hull.ncols + col, this.lastidx);
    if (this.pos > this.lastpos) this.pos = this.lastpos;
    this.clearSelection();
  }
  /** LFUN_MATH_LIMITS: toggle limits of the operator before/after the cursor */
  toggleLimits() {
    const cand = [this.nextAtom(), this.prevAtom(), this.cell[this.cell.length - 1]].find(a => a && allowsLimitsChange(a)) as (Atom & { limits?: Limits }) | undefined;
    if (!cand) return;
    cand.limits = cand.limits === 'limits' ? 'nolimits' : cand.limits === 'nolimits' ? undefined : 'limits';
  }

  /**
   * Grow (dir 1) or shrink (dir -1) the innermost pair of delimiters around the cursor by one
   * step of the ladder plain → \big → \Big → \bigg → \Bigg → \left…\right (variable). The pair
   * is a \left…\right inset the cursor is in, or matching delimiters (plain or \bigl…\bigr) in
   * a cell on the cursor's path. The cursor keeps its place in the content. False: no pair.
   */
  delimResize(dir: 1 | -1): boolean {
    const ladder = ['', 'big', 'Big', 'bigg', 'Bigg', 'left'];
    for (let k = this.depth - 1; k >= 0; k--) {
      const sl = this.slices[k];
      // the cell at depth k is inside a \left…\right inset: that pair
      if (k >= 1 && !isHull(sl.owner) && sl.owner.t === 'delim') {
        const d = sl.owner;
        const next = ladder[ladder.indexOf('left') + dir];
        if (!next || next === 'left') return false;
        if (d.l === '.' || d.r === '.') return false;   // an invisible side has no fixed-size form
        const parent = this.slices[k - 1];
        const pcell = this.cellAt(parent);
        const at = parent.pos;
        if (pcell[at] !== d) return false;
        const l = delimLatex(d.l), r = delimLatex(d.r);
        const repl: Cell = [...sizedPair(next, l, r, d.body)];
        pcell.splice(at, 1, ...repl);
        // the cursor: from inside the body to the same place in the parent cell
        const deeper = this.slices.slice(k + 1);
        this.slices = [...this.slices.slice(0, k - 1), { owner: parent.owner, idx: parent.idx, pos: at + 1 + sl.pos }, ...deeper];
        return true;
      }
      // matching delimiters in this cell around the position
      const cell = this.cellAt(sl);
      const pair = enclosingDelims(cell, sl.pos);
      if (!pair) continue;
      const { open, close, size, l, r } = pair;
      const i = ladder.indexOf(size);
      const next = ladder[i + dir];
      if (next === undefined) return false;
      const body = cell.slice(open + 1, close);
      const repl = sizedPair(next, l, r, body);
      cell.splice(open, close - open + 1, ...repl);
      if (next === 'left') {
        const delim = repl[0];
        const inside = sl.pos > open && sl.pos <= close;
        const deeper = this.slices.slice(k + 1);
        if (inside) this.slices = [...this.slices.slice(0, k), { owner: sl.owner, idx: sl.idx, pos: open }, { owner: delim, idx: 0, pos: sl.pos - open - 1 }, ...deeper];
        else this.slices = [...this.slices.slice(0, k), { owner: sl.owner, idx: sl.idx, pos: open + 1 }];
      } else if (sl.pos > close) {
        this.slices = [...this.slices.slice(0, k), { owner: sl.owner, idx: sl.idx, pos: sl.pos + (repl.length - (close - open + 1)) }];
      }
      return true;
    }
    return false;
  }

  /** InsetMathScript::notifyCursorLeaves: empty scripts vanish when the cursor leaves them. Call with the previous slices. */
  notifyLeave(old: Slice[]) {
    for (let d = old.length - 1; d >= 1; d--) {
      const o = old[d].owner as Atom;
      if (this.slices.some(s => s.owner === o)) continue;   // still inside
      if (o.t !== 'script') continue;
      if (o.up && o.down) {
        if (!o.down.length) delete o.down; else if (!o.up.length) delete o.up;
      }
      if ((o.up && !o.up.length && !o.down) || (o.down && !o.down.length && !o.up) || (!o.up && !o.down)) {
        // dissolve the script inset: replace it by its nucleus in the parent cell
        const parent = old[d - 1];
        const cell = atomCells(parent.owner)[parent.idx];
        const i = cell.indexOf(o);
        if (i >= 0) {
          cell.splice(i, 1, ...o.nuc);
          // fix positions of slices pointing into the parent cell
          for (const s of this.slices) if (s.owner === parent.owner && s.idx === parent.idx && s.pos > i) s.pos += o.nuc.length - 1;
        }
      }
    }
  }
}

/* ------------------------------------------------------------------ helpers */

const ROW_HULLS = new Set<HullType>(['eqnarray', 'align', 'flalign', 'alignat', 'xalignat', 'xxalignat', 'gather', 'multline']);
const COL_HULLS = new Set<HullType>(['align', 'flalign', 'alignat', 'xalignat', 'xxalignat']);

/** LyX's delimiter name (`(`, `{`, `langle`) as LaTeX (`(`, `\{`, `\langle`) */
export function delimLatex(name: string): string {
  if (name === '{' || name === '}') return '\\' + name;
  return /^[A-Za-z]+$/.test(name) ? '\\' + name : name;
}

const OPENERS = new Set(['(', '[', '\\{', '\\langle', '\\lfloor', '\\lceil', '\\llbracket', '\\llangle', '\\lvert', '\\lVert', '\\lbrace']);
const CLOSERS = new Set([')', ']', '\\}', '\\rangle', '\\rfloor', '\\rceil', '\\rrbracket', '\\rrangle', '\\rvert', '\\rVert', '\\rbrace']);
const AMBIGUOUS = new Set(['|', '\\|', '\\vert', '\\Vert']);

/** A delimiter atom's LaTeX and side ('l', 'r', or '?' for | and friends), with the size of a \big… atom ('' for a plain one). */
function delimAtom(a: Atom | undefined): { d: string; side: 'l' | 'r' | '?'; size: string } | null {
  if (!a) return null;
  let d: string, size = '';
  if (a.t === 'big') {
    d = a.d;
    const m = /^(big|Big|bigg|Bigg)([lmr]?)$/.exec(a.n);
    if (!m) return null;
    size = m[1];
    if (m[2] === 'l') return { d, side: 'l', size };
    if (m[2] === 'r') return { d, side: 'r', size };
  } else if (a.t === 'char') d = a.c;
  else if (a.t === 'sym' || a.t === 'cmd') d = delimLatex(a.n);
  else return null;
  if (OPENERS.has(d)) return { d, side: 'l', size };
  if (CLOSERS.has(d)) return { d, side: 'r', size };
  if (AMBIGUOUS.has(d)) return { d, side: '?', size };
  return null;
}

/** The innermost matching delimiter pair around position `pos` of a cell (or just before it). */
export function enclosingDelims(cell: Cell, pos: number): { open: number; close: number; size: string; l: string; r: string } | null {
  // an opener before the position, skipping closed pairs
  let depth = 0, open = -1, od: ReturnType<typeof delimAtom> = null;
  for (let i = Math.min(pos, cell.length) - 1; i >= 0; i--) {
    const d = delimAtom(cell[i]);
    if (!d) continue;
    if (d.side === 'r') { depth++; continue; }
    if (d.side === 'l' || d.side === '?') { if (depth === 0) { open = i; od = d; break; } if (d.side === 'l') depth--; }
  }
  if (open < 0 || !od) {
    // the cursor may sit right after the closing delimiter: look at the atom before it
    const last = delimAtom(cell[pos - 1]);
    if (last && (last.side === 'r' || last.side === '?') && pos - 1 > 0) return enclosingDelims(cell, pos - 1);
    return null;
  }
  // the matching closer after the opener
  depth = 0;
  for (let j = open + 1; j < cell.length; j++) {
    const d = delimAtom(cell[j]);
    if (!d) continue;
    if (d.side === 'l') { depth++; continue; }
    if (d.side === 'r' || d.side === '?') {
      if (depth === 0) {
        if (j < pos) return null;   // the pair closed before the cursor
        return d.size === od.size ? { open, close: j, size: od.size, l: od.d, r: d.d } : null;
      }
      if (d.side === 'r') depth--;
    }
  }
  return null;
}

/** The atoms for a delimiter pair of the given size around `body`: plain characters, \bigl…\bigr atoms, or one \left…\right inset. */
function sizedPair(size: string, l: string, r: string, body: Cell): Cell {
  if (size === 'left') return [{ t: 'delim', l: delimName(l), r: delimName(r), body }];
  if (size === '') return [...parseCell(l), ...body, ...parseCell(r)];
  return [{ t: 'big', n: size + 'l', d: l }, ...body, { t: 'big', n: size + 'r', d: r }];
}

export function numberedType(h: Hull): boolean {
  if (h.type === 'simple' || h.type === 'none' || h.type === 'unknown') return false;
  return h.numberedRows.some(n => n === true);
}

/** the cells of a command in the order TeX reads its arguments (`\overset{top}{base}`, `\sqrt[index]{body}`; the idx order is LyX's, the base first) */
function typedArgs(a: Atom): number[] {
  switch (a.t) {
    case 'overset': case 'underset': case 'stackrel': return a.bottom ? [2, 1, 0] : [1, 0];
    case 'sqrt': return a.index ? [1, 0] : [0];
    default: { const first = firstArg(a); return Array.from({ length: Math.max(0, nargs(a) - first) }, (_, i) => first + i); }
  }
}
/** the argument typed after cell `idx` of `a`, -1 after its last */
function nextTypedArg(a: Atom, idx: number): number {
  const order = typedArgs(a), i = order.indexOf(idx);
  return i >= 0 && i + 1 < order.length ? order[i + 1] : -1;
}
const sameSlices = (a: Slice[], b: Slice[]) => a.length === b.length && a.every((s, i) => s.owner === b[i].owner && s.idx === b[i].idx && s.pos === b[i].pos);

function ensureScript(s: Extract<Atom, { t: 'script' }>, up: boolean) {
  if (up && !s.up) s.up = [];
  if (!up && !s.down) s.down = [];
}

const SPACE_CYCLE = [',', ':', ';', 'quad', 'qquad', '!'];
const nextSpace = (n: string) => SPACE_CYCLE[(SPACE_CYCLE.indexOf(n) + 1) % SPACE_CYCLE.length];

// LyX's InsetMathBig::isBigInsetDelim list plus \llangle/\rrangle (OverLyX's double angle brackets, see core/math/llangle.ts)
const BIG_DELIMS = new Set(['(', ')', '\\{', '\\}', '\\lbrace', '\\rbrace', '[', ']', '|', '/', '\\slash', '\\|', '\\vert', '\\Vert', "'", '<', '>', '\\\\', '\\backslash', '\\langle', '\\lceil', '\\lfloor', '\\rangle', '\\rceil', '\\rfloor', '\\llbracket', '\\rrbracket', '\\llangle', '\\rrangle', '\\downarrow', '\\Downarrow', '\\uparrow', '\\Uparrow', '\\updownarrow', '\\Updownarrow']);
const isBigDelim = (d: string) => BIG_DELIMS.has(d);
const matchingDelim = (c: string): string => ({ '(': ')', '[': ']', '{': '}', '<': '>', '|': '|', '.': '.', '\\{': '\\}', '\\langle': '\\rangle', '\\llangle': '\\rrangle', '\\lfloor': '\\rfloor', '\\lceil': '\\rceil', '\\llbracket': '\\rrbracket', '\\|': '\\|', '\\Vert': '\\Vert', '\\lVert': '\\rVert', '\\lvert': '\\rvert' } as Record<string, string>)[c] ?? '.';
/** delimiter names as InsetMathDelim stores them (`\{` → `{`, `\langle` → `langle`) */
export const delimName = (d: string) => (d.startsWith('\\') ? d.slice(1) : d);

export function allowsLimitsChange(a: Atom): boolean {
  if (a.t === 'sym') { const e = SYMBOLS[a.n]; return !!e && (e.c === 'mathop' || e.c === 'func' || e.c === 'funclim'); }
  return a.t === 'class' && a.n === 'mathop' || a.t === 'macro' || a.t === 'cmd';
}

export type MathClass = 'ord' | 'op' | 'bin' | 'rel' | 'open' | 'close' | 'punct' | 'inner';
/** InsetMath::mathClass for word movement and intelligent splitting */
export function mathClass(a: Atom): MathClass {
  switch (a.t) {
    case 'char': {
      // InsetMathChar::makeSubstitute: some ASCII characters are drawn/classified via symbols
      const subst = ({ '-': 'lyxminus', ':': 'ordinarycolon', '+': 'lyxplus', '>': 'lyxgt', '<': 'lyxlt', '=': 'lyxeqrel' } as Record<string, string>)[a.c];
      const e = subst ? SYMBOLS[subst] : undefined;
      if (e && e.c) return classOf(e.c);
      if (a.c === ',' || a.c === ';') return 'punct';
      if (a.c === '(' || a.c === '[') return 'open';
      if (a.c === ')' || a.c === ']' || a.c === '!' || a.c === '?') return 'close';
      return 'ord';
    }
    case 'sym': { const e = SYMBOLS[a.n]; if (!e) return 'ord'; if (e.c === 'func' || e.c === 'funclim') return 'op'; return classOf(e.c ?? ''); }
    case 'class': return classOf(a.n);
    case 'delim': return 'inner';
    case 'big': return a.n.endsWith('l') ? 'open' : a.n.endsWith('r') ? 'close' : 'rel';
    case 'script': return a.nuc.length ? mathClass(a.nuc[0]) : 'ord';
    case 'frac': return 'inner';
    case 'space': return 'ord';
    default: return 'ord';
  }
}
const classOf = (s: string): MathClass => {
  switch (s) { case 'mathop': return 'op'; case 'mathbin': return 'bin'; case 'mathrel': return 'rel'; case 'mathopen': return 'open'; case 'mathclose': return 'close'; case 'mathpunct': return 'punct'; case 'mathinner': return 'inner'; default: return 'ord'; }
};

/** MathFactory::createInsetMath for a typed command name: an inset with empty cells, a symbol, or an unknown command */
export function createInsetMath(name: string, macros: MacroTable): Atom {
  if (name.length === 1 && '{}&$#%_'.includes(name)) return { t: 'cmd', n: name };
  const md = parseCell('\\' + name, macros);
  if (md.length === 1) return md[0];
  return { t: 'cmd', n: name };
}

/* ---- InsetMathHull::mutate and helpers */

function firstRelOp(md: Cell): number {
  for (let i = 0; i < md.length; i++) if (mathClass(md[i]) === 'rel') return i;
  return md.length;
}
function addCol(g: Grid, col: number) { g.ncols++; for (const r of g.rows) r.cells.splice(col, 0, []); }
function delCol(g: Grid, col: number) { if (g.ncols === 1) return; g.ncols--; for (const r of g.rows) r.cells.splice(col, 1); }
function splitTo2Cols(h: Hull) {
  addCol(h, 1);
  for (const r of h.rows) { const pos = firstRelOp(r.cells[0]); r.cells[1] = r.cells[0].splice(pos); }
}
function splitTo3Cols(h: Hull) {
  if (h.ncols < 2) splitTo2Cols(h);
  addCol(h, 2);
  for (const r of h.rows) { if (r.cells[1].length) r.cells[2] = r.cells[1].splice(1); }
}
function changeCols(h: Hull, cols: number) {
  if (h.ncols === cols) return;
  if (h.ncols < cols) { if (cols < 3) splitTo2Cols(h); else { splitTo3Cols(h); while (h.ncols < cols) addCol(h, h.ncols); } return; }
  for (const r of h.rows) for (let col = cols; col < h.ncols; col++) r.cells[cols - 1].push(...r.cells[col]);
  while (h.ncols > cols) delCol(h, h.ncols - 1);
}
function glueall(h: Hull, type: HullType) {
  const md: Cell = h.rows.flatMap(r => r.cells.flat());
  let label: string | undefined;
  if (type === 'equation') label = h.labels.find(l => l);
  h.rows = [{ cells: [md] }]; h.ncols = 1; h.type = 'simple'; h.numberedRows = [false]; h.labels = [label];
}
const setType = (h: Hull, t: HullType) => { h.type = t; };

export function mutateHull(h: Hull, newtype: HullType): void {
  if (newtype === h.type) return;
  const setNumbered = (v: boolean) => { for (let i = 0; i < h.numberedRows.length; i++) h.numberedRows[i] = v; };
  switch (h.type) {
    case 'none': setType(h, 'simple'); h.numberedRows[0] = false; mutateHull(h, newtype); break;
    case 'simple':
      if (newtype === 'none') { setType(h, 'none'); h.numberedRows[0] = false; }
      else { setType(h, 'equation'); h.numberedRows[0] = !!h.labels[0]; mutateHull(h, newtype); }
      break;
    case 'equation':
      switch (newtype) {
        case 'none': case 'simple': setType(h, 'simple'); h.numberedRows[0] = false; mutateHull(h, newtype); break;
        case 'eqnarray': splitTo3Cols(h); setType(h, 'eqnarray'); break;
        case 'multline': case 'gather': setType(h, newtype); break;
        default: splitTo2Cols(h); setType(h, 'align'); mutateHull(h, newtype); break;
      }
      break;
    case 'eqnarray':
      switch (newtype) {
        case 'none': case 'simple': case 'equation': glueall(h, newtype); mutateHull(h, newtype); break;
        default: changeCols(h, 2); setType(h, 'align'); mutateHull(h, newtype); break;
      }
      break;
    case 'align': case 'alignat': case 'xalignat': case 'flalign':
      switch (newtype) {
        case 'none': case 'simple': case 'equation': case 'eqnarray': changeCols(h, 3); setType(h, 'eqnarray'); mutateHull(h, newtype); break;
        case 'gather': case 'multline': changeCols(h, 1); setType(h, newtype); break;
        case 'xxalignat': setNumbered(false); setType(h, newtype); break;
        default: setType(h, newtype); break;
      }
      break;
    case 'xxalignat':
      setNumbered(false);
      switch (newtype) {
        case 'none': case 'simple': case 'equation': case 'eqnarray': changeCols(h, 3); setType(h, 'eqnarray'); mutateHull(h, newtype); break;
        case 'gather': case 'multline': changeCols(h, 1); setType(h, newtype); break;
        default: setType(h, newtype); break;
      }
      break;
    case 'multline': case 'gather':
      switch (newtype) {
        case 'gather': case 'multline': setType(h, newtype); break;
        case 'align': case 'flalign': case 'alignat': case 'xalignat': splitTo2Cols(h); setType(h, newtype); break;
        case 'xxalignat': splitTo2Cols(h); setNumbered(false); setType(h, newtype); break;
        default: splitTo3Cols(h); setType(h, 'eqnarray'); mutateHull(h, newtype); break;
      }
      break;
    default: break;
  }
}

export { ROW_HULLS, COL_HULLS };
export const cloneHull = (h: Hull): Hull => JSON.parse(JSON.stringify(h));
export { cloneCell };

/** The cell without `\color` groups (their content stays), inside nested atoms too: a new colour for a selection replaces the ones in it. */
function uncolor(cell: Cell): Cell {
  const out: Cell = [];
  for (const a of cell) {
    if (a.t === 'color' && a.old) { out.push(...uncolor(a.body)); continue; }
    for (const c of atomCells(a)) c.splice(0, c.length, ...uncolor(c));
    out.push(a);
  }
  return out;
}
