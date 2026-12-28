/**
 * LyxMathField — the editable formula widget: the LyX math model rendered with MathJax
 * (mathjax.ts), a LyX cursor (core/math/cursor.ts) drawn as an overlay, LyX's keyboard and mouse
 * behaviour, undo.
 *
 * DOM: <span class="lm-field"><span class="lm-content">MathJax</span><span class="lm-overlay">caret,
 * selection, corner markers</span><span class="lm-input" contenteditable></span></span>
 * Every cell of the model is wrapped in `\htmlClass{lm-c<id>}{…}` and every atom in
 * `\htmlClass{lm-a}{…}` by the renderer (core/math/mathjax.ts), each a box of MathJax's layout,
 * so the caret, the selection, the corner markers and the mouse work on LyX's coordinate model
 * (geometry.ts): every atom has a box, every cell a baseline and a content-tight box. The mouse
 * follows InsetMathNest::editXY / lfunMousePress / lfunMouseMotion exactly.
 */
import {
  parseFormula, writeFormula, writeCellLatex, parseCell, renderHullSource, mathjaxMacros, MathCursor, atomCells, nargs, numberedType, isKnownCommand, completeCommand,
  type Hull, type HullType, type MacroTable, type Slice, type Atom, type Cell, type CellRef, type Owner,
} from '@overlyx/core';
import { MathGeometry, editXY, moveToClosestEdge, partOfAnchor, insetAt, boundaryX, x2pos, lineOf, selectionBoxes, type AtomGeom } from './geometry';
import { editorContext, figureUrl } from '../context';
import { getPrefs } from '../../prefs';
import { documentViewScale } from '../viewscale';
import { renderMath, onMathRendererChange } from './mathjax';
import { noteTypeset } from '../typesetreports';
import { inputModeFor, mathKbdFocus, mathKbdDestroyed, noteHardwareKey, setSystemKeyboard } from '../mathkbd/hook';

export type MoveOutDirection = 'backward' | 'forward' | 'upward' | 'downward';

export interface FieldOptions {
  latex: string;
  display: boolean;
  macros: MacroTable;
  /** Project location used to resolve image-based math macros. */
  imageContext?: MathImageContext;
  /** a display formula: the room it has before it breaks into lines, in em of its font (setWidth) */
  width?: number;
  readOnly?: boolean;
  onChange?: (latex: string) => void;
  /**
   * The cursor left the formula. `dissolve`: the formula is empty and was left with a horizontal
   * move (arrow / Backspace / Delete) — the owner may remove it (an empty formula left behind
   * by Ctrl+M, then a cursor key, is never wanted).
   */
  onMoveOut?: (dir: MoveOutDirection, opts: { insertSpace?: boolean; dissolve?: boolean; putBack?: string }) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  /** Alt+M n/d/t: numbering / environment commands handled by the node view; '$$' = a second $ typed into an empty inline formula opened with $ (make it a display formula) */
  onCommand?: (key: string) => void;
  /**
   * A drag left the formula (LyX: the motion bubbles to the surrounding text, formula taken whole).
   * `reenter(ev)` hands the drag back when the pointer returns into the formula (returns false when
   * the pointer is not over it): the selection shrinks back into the formula, as in LyX.
   */
  onDragOut?: (ev: MouseEvent, reenter: (ev: MouseEvent) => boolean) => void;
  /** Shift+click on a formula that has no cursor of its own to extend from: the document selects, the formula taken whole */
  onShiftClick?: (ev: MouseEvent) => void;
  /** a Shift+arrow hit the formula's edge: the selection continues outside, formula taken whole */
  onSelectOut?: (dir: MoveOutDirection) => void;
  /** Ctrl/⌘+C with nothing selected in the formula: the formula itself onto the clipboard, as the document copies it */
  onCopyWhole?: (data: DataTransfer) => void;
}

export interface MathImageContext { project?: string | null; docDir?: string }

/** how a formula's \includegraphics files are found: the project's graphics endpoint (PDF and SVG converted for the browser) */
export function mathImageResolver(context?: MathImageContext): (src: string) => string {
  return (src: string) => {
    const project = context?.project ?? editorContext.project;
    const docDir = context?.docDir ?? editorContext.docDir;
    // explicit web/data URLs are already usable; TeX project file names are relative paths
    if (!project || !src || /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/)/i.test(src)) return src;
    return figureUrl(project, src, docDir, 400);
  };
}

/** Image glyphs (`lm-image-glyph`, core/macros.ts) are drawn as alpha masks, so their ink follows the text colour. */
export function maskImageGlyphs(root: ParentNode): void {
  for (const glyph of Array.from(root.querySelectorAll<HTMLElement>('.lm-image-glyph mjx-mglyph'))) {
    const img = glyph.querySelector('img');
    if (!img) continue;
    const url = img.getAttribute('src')!.replace(/["\\\n\r\f]/g, c => '\\' + c.charCodeAt(0).toString(16) + ' ');
    glyph.setAttribute('style', `${glyph.getAttribute('style') ?? ''}mask-image:url("${url}");`);
  }
}

interface Parent { owner: Owner; idx: number; pos: number }

/** somebody else's cursor in this formula (editor/collab.ts PeerCursor, drawn by the field) */
export interface PeerCaret {
  key: string;
  /** their cursor and selection anchor as LyxMathField.cursorData gives them */
  cursor: unknown;
  color: string;
  /** their caret with its name flag (as in the text) */
  build(): HTMLElement;
}
type CursorPath = number[][];
const isPath = (p: unknown): p is CursorPath => Array.isArray(p) && p.length > 0 && p.length < 64 && p.every(s => Array.isArray(s) && s.length === 2 && s.every(n => Number.isInteger(n) && n >= 0));

const MARKER_COLOR = '#c000c0';   // LyX Color_mathframe

/** LyX math.bind Alt+M bindings: key → LaTeX to insert (`#0` marks the cursor cell) */
export const MATH_ALT_M: Record<string, string> = {
  f: '\\frac{#0}{}', s: '\\sqrt{#0}', r: '\\sqrt[]{#0}', u: '\\sum', i: '\\int', l: '\\lim', c: '\\begin{cases}#0 & \\\\ & \\end{cases}', o: '\\oint', p: '\\partial', b: '\\bar{#0}', h: '\\hat{#0}', v: '\\vec{#0}', w: '\\text{#0}', '~': '\\tilde{#0}', '^': '\\hat{#0}', '_': '\\underline{#0}', ',': '\\,', ':': '\\:', ';': '\\;', '!': '\\!',
  '(': '\\left(#0\\right)', '[': '\\left[#0\\right]', '{': '\\left\\{#0\\right\\}', '|': '\\left|#0\\right|', '<': '\\left\\langle #0\\right\\rangle',
};

let seq = 0;
let active: LyxMathField | null = null;
/** the field that currently has the keyboard focus */
/** A formula pasted into a field may carry its delimiters ($…$, $$…$$, \[…\], \(…\)) — only the content belongs inside. */
export function stripMathDelims(s: string): string {
  const t = s.trim();
  const m = /^(\$\$|\$|\\\[|\\\()([\s\S]*?)(\$\$|\$|\\\]|\\\))$/.exec(t);
  if (!m) return t;
  const close: Record<string, string> = { '$$': '$$', $: '$', '\\[': '\\]', '\\(': '\\)' };
  return close[m[1]] === m[3] ? m[2].trim() : t;
}

export function activeMathField(): LyxMathField | null { return active; }
/** called whenever a math field gains or loses the focus (the toolbar switches to LyX's math toolbar) */
export const mathFocusListeners = new Set<(field: LyxMathField | null) => void>();
/** called after every cursor move or edit inside a field (the source pane follows the cursor) */
export const mathCursorListeners = new Set<(field: LyxMathField) => void>();
function notifyCursor(f: LyxMathField): void { for (const l of mathCursorListeners) { try { l(f); } catch { /* ignore */ } } }
function notifyFocus(): void { for (const l of mathFocusListeners) { try { l(active); } catch { /* ignore */ } } }

export class LyxMathField {
  dom: HTMLSpanElement;
  private content: HTMLSpanElement;
  private overlay: HTMLSpanElement;
  private input: HTMLSpanElement;
  hull: Hull;
  cursor: MathCursor;
  macros: MacroTable;
  display: boolean;
  readOnly: boolean;
  private cells: CellRef[] = [];
  private parents = new Map<Owner, Parent>();
  /** the formula's states to go back to: its content, the cursor, and whether it was being typed as TeX (undoing the `\` takes that back too) */
  private undoStack: { hull: string; path: number[][]; tex: boolean; token: boolean }[] = [];
  private redoStack: { hull: string; path: number[][]; tex: boolean; token: boolean }[] = [];
  private lastEdit = { kind: '', time: 0 };
  private focused = false;
  private raf = 0;
  private opts: FieldOptions;
  private altM = false;
  /**
   * Set when the formula was opened by typing `$` (or `$$`) in the text: `$` then closes it again
   * (the cursor leaves forwards, as after the closing dollar of `$x$`), a second `$` in the still
   * empty inline formula makes it a display formula, and Backspace in the empty formula puts the
   * typed marker back as text (the convention of the `- ` / `# ` triggers: Backspace undoes them).
   */
  dollar: '' | '$' | '$$' = '';
  /** a backslash command or a brace was typed into this formula: it is being typed as TeX (Space at its top level does not leave it) */
  private texTyped = false;
  /**
   * The formula was opened by typing LaTeX in the text — `\begin{equation}` (editor/plugins/typedtex.ts);
   * one opened with `$` is (`dollar`) too: `^`, `_` and a command's argument without `{` take one
   * token, as in TeX (MathCursorHost.typingTex). Ctrl+M, the toolbar and a click keep LyX's rule.
   */
  typedAsLatex = false;
  private dragging = false;
  private deadHat = false;
  private lastLatex: string;
  private _macroKey = '';
  private hoverAtom: Atom | null = null;
  /** measured boxes of the current rendering (rebuilt when the content is re-rendered or moved) */
  private geom: MathGeometry | null = null;
  private geomStamp = '';
  /** the anchor of the mouse drag in progress (LyX's real anchor: the markers follow it while selecting) */
  private dragAnchor: Slice[] | null = null;
  private windowListeners: [string, (ev: MouseEvent) => void][] = [];
  /** an autocomplete suggestion shown faintly after the caret (ai/mathassist.ts); Tab inserts it */
  private ghost: string | null = null;
  /** counts renderings (a retry renders again only if nothing else did meanwhile) */
  private renderStamp = 0;
  /** a display formula's room before it breaks into lines (em), see FieldOptions.width */
  private width: number | undefined;
  /** the y of the caret's line (up/down into a cell broken into lines keep to it) */
  private caretY: number | undefined;
  private offRenderer: () => void;
  /** others' cursors in this formula (drawn whether or not it has the keyboard) */
  private peers: PeerCaret[] = [];
  private peersKey = '';
  readonly id = ++seq;

  constructor(opts: FieldOptions) {
    this.opts = opts;
    this.macros = opts.macros;
    this.display = opts.display;
    this.width = opts.width;
    this.readOnly = !!opts.readOnly;
    this.hull = parseFormula(opts.latex, this.macros);
    this.lastLatex = opts.latex;
    this.cursor = this.newCursor();
    this.cursor.idx = this.cursor.lastidx; this.cursor.pos = this.cursor.lastpos;
    this.dom = document.createElement('span');
    this.dom.className = 'lm-field' + (opts.display ? ' display' : '');
    this.content = document.createElement('span');
    this.content.className = 'lm-content';
    this.overlay = document.createElement('span');
    this.overlay.className = 'lm-overlay';
    // the keyboard and IME go into a hidden contenteditable, not a <textarea>: Chrome takes every
    // focused textarea for a form field (its password manager, with macOS Passwords, offered saved
    // logins at each click into a formula; autocomplete=off does not stop it), as do 1Password,
    // Bitwarden & co.; a contenteditable is left alone, like the text around the formula
    this.input = document.createElement('span');
    this.input.className = 'lm-input';
    this.input.contentEditable = 'true';
    this.input.setAttribute('role', 'textbox');
    this.input.setAttribute('aria-label', 'formula');
    this.input.setAttribute('autocorrect', 'off'); this.input.setAttribute('autocapitalize', 'off');
    this.input.spellcheck = false; this.input.tabIndex = -1;
    this.dom.append(this.content, this.overlay, this.input);
    this.wire();
    // another math font: drawn again
    this.offRenderer = onMathRendererChange(() => this.render());
    this.render();
  }

  private newCursor(): MathCursor {
    return new MathCursor(this.hull, this.macros, { xToPos: (cell, x) => this.xToPos(cell, x), typingTex: () => !!this.dollar || this.typedAsLatex });
  }

  /* ------------------------------------------------------------ public API */
  get latex(): string { return writeFormula(this.hull); }
  /** replace the content (external change); the cursor stays where possible */
  setLatex(latex: string): void {
    if (latex === this.lastLatex) return;
    const path = this.pathOf(this.cursor.slices);
    this.hull = parseFormula(latex, this.macros);
    this.lastLatex = latex;
    this.cursor = this.newCursor();
    if (!this.restorePath(path)) { this.cursor.idx = this.cursor.lastidx; this.cursor.pos = this.cursor.lastpos; }
    this.render();
  }
  setMacros(macros: MacroTable, key: string): void {
    if (key === this._macroKey) return;
    this._macroKey = key;
    this.macros = macros;
    // a macro's arity changes how the source parses (\bh with an unknown arity became a bare
    // command atom rendered as "unknown" — a field created before the document's macros arrived
    // stayed broken): re-parse the current content with the new table, keeping the cursor
    const latex = writeFormula(this.hull);
    const path = this.pathOf(this.cursor.slices);
    this.hull = parseFormula(latex, this.macros);
    this.lastLatex = latex;
    this.cursor = this.newCursor();
    if (!this.restorePath(path)) { this.cursor.idx = this.cursor.lastidx; this.cursor.pos = this.cursor.lastpos; }
    this.render();
  }
  hasFocus(): boolean { return this.focused; }
  /** text as if typed at the cursor (keys typed before the field had the keyboard) */
  typeText(text: string): void { this.typed(text); }
  /** a key as if pressed in the field (an arrow, Backspace, Escape … typed before the field had the keyboard) */
  pressKey(init: KeyboardEventInit): void { this.keydown(new KeyboardEvent('keydown', { ...init, cancelable: true })); }
  /** the room a display formula has before it breaks into lines (em of its font); drawn again when it changed */
  setWidth(width: number | undefined): void { if (width === this.width) return; this.width = width; this.render(); }
  /** the row of the top-level cell the cursor is in (0 for inline / single-row formulas) */
  topRow(): number { return Math.floor(this.cursor.slices[0].idx / Math.max(1, this.hull.ncols)); }
  /** no content in any cell */
  isEmpty(): boolean { return !this.hull.rows.some(r => r.cells.some(c => c.length)); }
  /** the rendered cells (ids match the `lm-c<id>` classes in the DOM) */
  cellRefs(): CellRef[] { return this.cells; }
  /** bounding boxes of the hull's rows (client coordinates) */
  rowRects(): DOMRect[] { return rowRectsOf(this.hull, this.cells, this.content); }
  /** the cursor sits at the end of its cell (where a continuation can be suggested) */
  atCellEnd(): boolean { const c = this.cursor; return c.pos === (atomCells(c.owner)[c.idx] ?? []).length; }
  /** LaTeX of the current cell before / after the cursor */
  cellLatexAround(): { before: string; after: string } { const c = this.cursor; const cell = atomCells(c.owner)[c.idx] ?? []; return { before: writeCellLatex(cell.slice(0, c.pos)), after: writeCellLatex(cell.slice(c.pos)) }; }
  /** a string identifying the cursor position (to check that nothing moved while a request was in flight) */
  cursorPath(): string { return this.pathOf(this.cursor.slices).join(';'); }
  /** the cursor and the selection's anchor as data (published for the other editors of the document, editor/collab.ts) */
  cursorData(): { head: CursorPath; anchor: CursorPath | null } {
    const c = this.cursor;
    return { head: this.pathOf(c.slices), anchor: c.selection && c.anchor ? this.pathOf(c.anchor) : null };
  }
  /** others' cursors in this formula (cursorData of their field): drawn with their name flag, and their selections */
  setPeers(peers: PeerCaret[]): void {
    const key = JSON.stringify(peers.map(p => [p.key, p.color, p.cursor]));
    this.peers = peers;
    if (key === this.peersKey) return;
    this.peersKey = key;
    this.scheduleLayout();
  }
  /** show (or clear) an autocomplete suggestion after the caret; it is rendered like the formula, in the ghost colour */
  setGhost(latex: string | null): void { const g = latex && latex.trim() ? latex.trim() : null; if (g === this.ghost) return; this.ghost = g; this.render(); }
  get ghostText(): string | null { return this.ghost; }
  private clearGhost(): boolean { if (!this.ghost) return false; this.ghost = null; return true; }
  focus(where?: 'start' | 'end'): void {
    if (where === 'start') { this.cursor.slices = this.cursor.slices.slice(0, 1); this.cursor.idx = 0; this.cursor.pos = 0; }
    if (where === 'end') { this.cursor.slices = this.cursor.slices.slice(0, 1); this.cursor.idx = this.cursor.lastidx; this.cursor.pos = this.cursor.lastpos; }
    this.cursor.clearSelection();
    this.focusInput();
    this.scheduleLayout();
  }
  /** the cursor put where a point is (as a click there would), and the keyboard into the formula */
  focusAt(clientX: number, clientY: number): void {
    const old = this.cursor.clone();
    const g = this.geometry();
    const s = editXY(g, this.hull, clientX, clientY);
    moveToClosestEdge(g, s, clientX);
    this.cursor.slices = s; this.cursor.clearSelection(); this.cursor.resetAnchor(); this.cursor.xTarget = null;
    this.focusInput();
    this.moved(old);
  }
  blur(): void { this.input.blur(); }
  /**
   * The math keyboard's ⌨ key and back: the system keyboard (on) or none (the math keyboard) for this
   * field — the input is focused again under the new inputmode, which is what makes iOS show or hide
   * its keyboard; the owner does not hear of the blur in between.
   */
  useSystemKeyboard(on: boolean): void {
    setSystemKeyboard(on);
    this.hold();
    this.input.blur();
    this.focusInput();
    this.endHold(false);
  }
  /** the document's caret goes along: typing reaches a contenteditable only through it */
  private focusInput(): void {
    // the math keyboard (editor/mathkbd) instead of the system's on touch screens: asked for before the focus
    const mode = inputModeFor();
    if (this.input.inputMode !== mode) this.input.inputMode = mode;
    this.input.focus({ preventScroll: true });
    const sel = this.input.ownerDocument.getSelection();
    if (sel && !this.input.contains(sel.anchorNode)) sel.collapse(this.input, 0);
  }

  private held = false;
  /**
   * A popup that works on this field's cursor takes the keyboard (the link box, editor/links.ts):
   * the field keeps its cursor and selection — its owner does not hear of the blur, which would
   * set the formula again from the document — until endHold: back into the field (`refocus`), or
   * the popup closed elsewhere, and the blur takes its course.
   */
  hold(): void { this.held = true; }
  endHold(refocus: boolean): void {
    if (!this.held) return;
    this.held = false;
    if (refocus) { this.focusInput(); this.scheduleLayout(); }
    else if (!this.focused) { this.overlay.replaceChildren(); if (this.peers.length) this.scheduleLayout(); this.opts.onBlur?.(); }
  }
  /** the colour the cursor is in (the Text colour button shows it), null for the default */
  colorAtCursor(): string | null { return this.cursor.colorAt(); }
  /** the link (\href) the cursor is in or touches: its target as written in the LaTeX */
  linkAtCursor(): { target: string } | null {
    const l = this.cursor.linkAt();
    return l ? { target: l.atom.target } : null;
  }
  /** the box of the link at the cursor, else of the caret (client coordinates; the link box and bubble are placed under it) */
  linkAnchor(): { left: number; top: number; bottom: number } | null {
    const c = this.cursor, l = c.linkAt();
    const box = l ? this.geometry().atom(l.atom) : null;
    if (box) return { left: box.left, top: box.top, bottom: box.bottom };
    const cr = this.caretRect(c.owner, c.idx, c.pos);
    return cr ? { left: cr.x, top: cr.top, bottom: cr.bottom } : null;
  }
  destroy(): void {
    cancelAnimationFrame(this.raf); this.offRenderer(); this.renderStamp++;
    for (const [t, l] of this.windowListeners) window.removeEventListener(t, l as EventListener);
    this.windowListeners = [];
    this.focused = false;
    if (active === this) { active = null; notifyFocus(); }
    mathKbdDestroyed(this);
    this.dom.remove();
  }

  /** Commands for menus, toolbars and shortcuts. */
  execute(cmd: string, ...args: unknown[]): boolean {
    if (this.readOnly) return false;
    const c = this.cursor;
    const change = (kind: string, f: () => void) => { this.snapshot(kind); f(); this.commit(); return true; };
    switch (cmd) {
      // (a symbol from the palette is a script's token as a typed one is: the cursor goes on past it)
      case 'insert': return change('insert', () => { this.insertLatex(String(args[0] ?? '')); c.tokenDone(); });
      // clipboard text: rows / cells copied from a grid go in cell by cell (MathCursor.paste)
      case 'paste': { const t = stripMathDelims(String(args[0] ?? '')); return t ? change('paste', () => c.paste(t)) : false; }
      case 'moveToMathfieldStart': this.focus('start'); return true;
      case 'moveToMathfieldEnd': this.focus('end'); return true;
      case 'moveToSuperscript': return change('script', () => c.script(true));
      case 'moveToSubscript': return change('script', () => c.script(false));
      case 'delim': return change('delim', () => { const l = String(args[0] ?? '('), r = String(args[1] ?? ')'); c.handleNest({ t: 'delim', l: l.replace(/^\\/, ''), r: r.replace(/^\\/, ''), body: [] }); });
      case 'bigdelim': return change('bigdelim', () => { const [ln, ld, rn, rd] = args as string[]; const sel = c.grabAndEraseSelection(); c.insertAtom({ t: 'big', n: ln, d: ld }); if (rn) { c.insertAtom({ t: 'big', n: rn, d: rd }); c.posBackward(); } if (sel) c.niceInsert(sel, false); });
      case 'matrix': return change('matrix', () => { const rows = Number(args[0] ?? 2), cols = Number(args[1] ?? 2), env = String(args[2] ?? 'matrix'); const halign = String(args[3] ?? ''); c.niceInsertAtom({ t: 'grid', env, ncols: cols, rows: Array.from({ length: rows }, () => ({ cells: Array.from({ length: cols }, () => [] as Cell) })), halign: env === 'array' ? (halign || 'c'.repeat(cols)) : undefined }); });
      case 'font': return change('font', () => c.handleFont(String(args[0] ?? 'mathrm')));
      case 'delimSize': { this.snapshot('delim'); const ok = c.delimResize(Number(args[0]) < 0 ? -1 : 1); if (ok) this.commit(); else this.undoStack.pop(); return ok; }
      case 'limits': return change('limits', () => c.toggleLimits());
      case 'numberToggle': return change('number', () => c.numberToggle());
      case 'numberLineToggle': return change('number', () => c.numberLineToggle());
      case 'label': return change('label', () => c.setLabel(String(args[0] ?? ''), typeof args[1] === 'number' ? args[1] : undefined));
      case 'mutate': return change('mutate', () => c.mutate(args[0] as HullType));
      case 'newline': return change('newline', () => c.newline());
      case 'selectAll': c.selectAll(); this.scheduleLayout(); return true;
      case 'undo': return this.undo();
      case 'redo': return this.redo();
      // replace the selection (or insert at the cursor) with LaTeX as it is, no "enter the first cell" magic (AI rewrite)
      case 'replace': return change('replace', () => { c.grabAndEraseSelection(); c.insertCell(parseCell(String(args[0] ?? ''), this.macros, c.mode)); });
      // replace the whole formula (its full source, delimiters / environment included); the cursor goes to the end
      case 'replaceFormula': {
        this.snapshot('replace');
        this.hull = parseFormula(String(args[0] ?? ''), this.macros);
        this.cursor = this.newCursor();
        this.cursor.idx = this.cursor.lastidx; this.cursor.pos = this.cursor.lastpos;
        this.commit();
        return true;
      }
      case 'text': return change('text', () => c.mathMode());
      // the math keyboard's ⁿ√: a root with an index, the cursor in the index (the selection under the root)
      case 'root': return change('root', () => { const sel = c.grabAndEraseSelection(); c.insertAtom({ t: 'sqrt', body: sel ? parseCell(sel, this.macros, c.mode) : [], index: [] }); c.editInsertedInset(); });
      // the math keyboard's a/b: the operand before the cursor (2x, (a+b)) or the selection becomes the numerator
      case 'smartFrac': return change('frac', () => { c.macroModeClose(); c.selectOperand(); c.niceInsertAtom(parseCell('\\frac{}{}', this.macros, c.mode)[0]); });
      // ⌘K (editor/links.ts): the selection becomes a link to args[0] (LaTeX), else a new link with the text args[1];
      // on a link: its target changes
      case 'link': {
        const target = String(args[0] ?? ''), text = String(args[1] ?? '');
        const on = c.selection ? null : c.linkAt();
        if (on) return change('link', () => { on.atom.target = target; });
        this.snapshot('link');
        if (!c.insertLink(target, text)) { this.undoStack.pop(); return false; }
        this.commit();
        return true;
      }
      case 'unlink': return c.linkAt() ? change('unlink', () => c.unlink()) : false;
      // the Text colour palette in a formula: the selection coloured {\color{c} …} as LyX does (null: default colour)
      case 'color': {
        this.snapshot('color');
        if (!c.setColor(args[0] == null ? null : String(args[0]))) { this.undoStack.pop(); return false; }
        this.commit();
        return true;
      }
      // plain delimiter pair around the selection (no \left / \bigl): `\llangle x \rrangle`
      case 'pair': return change('pair', () => { const [l, r] = args as string[]; const sel = c.grabAndEraseSelection(); c.niceInsert(l, false); c.niceInsert(r, false); c.posBackward(); if (sel) c.niceInsert(sel, false); });
      // LyX math-size: \displaystyle etc. wrap the selection (or start an inset at the cursor)
      case 'style': return change('style', () => c.handleNest({ t: 'style', n: String(args[0] ?? 'displaystyle').replace(/^\\/, ''), body: [] }));
      // LyX tabular-feature append-row / delete-row / append-column / delete-column
      case 'appendRow': return c.gridRowsOK() ? change('grid', () => c.gridAppendRow()) : false;
      case 'deleteRow': return c.gridRowsOK() ? change('grid', () => c.gridDeleteRow()) : false;
      case 'appendColumn': return c.gridColsOK() ? change('grid', () => c.gridAppendColumn()) : false;
      case 'deleteColumn': return c.gridColsOK() ? change('grid', () => c.gridDeleteColumn()) : false;
      default: return false;
    }
  }

  /** insert LaTeX at the cursor; `#0` marks where the cursor should end up, `#?` empty cells */
  private insertLatex(latex: string): void {
    const c = this.cursor;
    const src = latex.replace(/#\?/g, '');
    const hasMark = src.includes('#0');
    const cell = parseCell(src.replace(/#0/g, ''), this.macros, c.mode);
    if (cell.length === 1 && hasMark) { c.niceInsertAtom(cell[0]); return; }
    if (cell.length === 1 && nargs(cell[0]) > 0) { c.niceInsertAtom(cell[0]); return; }
    c.insertCell(cell);
  }

  /* ------------------------------------------------------------ rendering */
  /** the command name being typed, annotated with validity and LyX's completion */
  private updateMacroModeHint(): void {
    const p = this.cursor.activeMacro();
    if (!p) return;
    const name = p.n.slice(1);
    p.valid = name.length > 0 && isKnownCommand(name, this.macros);
    const cand = completeCommand(name, this.macros, 1)[0];
    p.hint = cand ? cand.slice(name.length) : undefined;
  }

  render(): void {
    this.updateMacroModeHint();
    const rendered = renderHullSource(this.hull, this.macros, { atoms: true });
    let latex = rendered.latex;
    const cells = rendered.cells;
    this.cells = cells;
    this.rebuildParents();
    if (this.ghost && this.focused && !this.cursor.selection && !this.cursor.inMacroMode() && this.atCellEnd()) {
      const ref = cells.find(c => c.owner === this.cursor.owner && c.idx === this.cursor.idx);
      if (ref) latex = injectGhost(latex, ref.id, this.ghost, this.cursor.mode === 'text');
    }
    const r = renderMath(latex, { display: this.display, width: this.display ? this.width : undefined, macros: mathjaxMacros(this.macros), image: mathImageResolver(this.opts.imageContext) });
    if (r.node) { this.content.replaceChildren(r.node); maskImageGlyphs(this.content); }
    else if (r.error || !this.content.firstChild) this.content.innerHTML = errorMarkup(this.lastLatex, r.error ? r.error : null);
    // font data (or an image's shape) still on its way: rendered again once it is here
    if (r.retry) { const stamp = ++this.renderStamp; void r.retry.then(() => { if (stamp === this.renderStamp && this.dom.isConnected) this.render(); }); }
    this.geom = null;
    this.dom.classList.toggle('empty', this.isEmpty());
    this.scheduleLayout();
  }

  /** parent links for every cell owner (for cursor paths from clicks) */
  private rebuildParents(): void {
    this.parents.clear();
    const walk = (owner: Owner) => {
      const cells = atomCells(owner);
      cells.forEach((cell, idx) => cell.forEach((atom, pos) => { if (nargs(atom) > 0) { this.parents.set(atom, { owner, idx, pos }); walk(atom); } }));
    };
    walk(this.hull);
  }

  private scheduleLayout(): void { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.layout(); }); }

  /** the boxes of the current rendering, re-measured when the content was re-rendered or has moved (scrolling, reflow) */
  private geometry(): MathGeometry {
    const r = this.content.getBoundingClientRect();
    const stamp = `${r.left},${r.top},${r.width},${r.height}`;
    if (!this.geom || stamp !== this.geomStamp) { this.geom = new MathGeometry(this.content, this.cells, this.parents); this.geomStamp = stamp; }
    return this.geom;
  }

  /** the caret before position `pos` of a cell: x of the boundary (MathData::pos2x), the cell's font line box (client coordinates) */
  private caretRect(owner: Owner, idx: number, pos: number): { x: number; top: number; bottom: number } | null {
    const cg = this.geometry().cell(owner, idx);
    if (!cg) return null;
    const line = cg.lines[lineOf(cg, pos)] ?? cg;
    return { x: boundaryX(cg, pos), top: line.lineTop, bottom: line.lineBottom };
  }

  /** MathCursor host: the position in a cell closest to a client x (the x target of up/down moves) */
  private xToPos(cell: Cell, x: number | null): number {
    if (x === null) return 0;
    const ref = this.cells.find(c => (atomCells(c.owner)[c.idx] ?? null) === cell);
    const cg = ref ? this.geometry().cell(ref.owner, ref.idx) : null;
    return cg ? x2pos(cg, x, this.caretY) : 0;
  }

  layout(): void {
    const ov = this.overlay;
    ov.replaceChildren();
    const base = this.dom.getBoundingClientRect();
    const scale = documentViewScale(this.dom);
    const c = this.cursor;
    const g = this.geometry();
    // the inset under the mouse pointer is marked (Color_mathframe), also when not editing
    const hover = this.hoverAtom;
    if (hover && !(this.focused && c.slices.some(s => s.owner === hover))) { const r = g.atom(hover); if (r) this.corners(ov, base, r, markerKind(hover)); }
    for (const p of this.peers) this.drawPeer(ov, base, scale, g, p);
    if (!this.focused && !this.held) return;
    this.drawSelection(ov, base, scale, g, c, 'lm-sel');
    // caret
    const cr = this.caretRect(c.owner, c.idx, c.pos);
    if (cr) {
      this.caretY = (cr.top + cr.bottom) / 2;
      const d = document.createElement('span');
      d.className = 'lm-caret';
      d.style.cssText = `left:${(cr.x - base.left) / scale - 0.5}px;top:${(cr.top - base.top) / scale}px;height:${(cr.bottom - cr.top) / scale}px`;
      ov.appendChild(d);
      // keep the hidden input near the caret so IME popups appear in place
      this.input.style.left = `${(cr.x - base.left) / scale}px`; this.input.style.top = `${(cr.top - base.top) / scale}px`;
    }
    // LyX corner markers around every inset on the cursor's path — the anchor's path while the
    // mouse selects (Inset::editing: no flicker from the moving cursor)
    const path = this.dragging && this.dragAnchor ? this.dragAnchor : c.slices;
    for (let d = 1; d < path.length; d++) {
      const inset = path[d].owner as Atom;
      const r = g.atom(inset);
      if (!r) continue;
      this.corners(ov, base, r, markerKind(inset), inset.t === 'macro' ? '\\' + inset.n : undefined);
    }
    // At viewport magnification the end of a formula can move beyond the clipped page. Keep
    // the active caret visible using screen-pixel scrolling, without changing the formula layout.
    if (this.focused && scale > 1 && cr) {
      const sc = this.dom.closest<HTMLElement>('.editor-scroll');
      if (sc) {
        const r = sc.getBoundingClientRect();
        const top = r.top + (sc.querySelector('.ruler')?.getBoundingClientRect().height ?? 0) + 8;
        const dx = cr.x < r.left + 12 ? cr.x - r.left - 12 : cr.x > r.right - 12 ? cr.x - r.right + 12 : 0;
        const dy = cr.top < top ? cr.top - top : cr.bottom > r.bottom - 24 ? cr.bottom - r.bottom + 24 : 0;
        if (dx) sc.scrollLeft += dx;
        if (dy) { const before = sc.scrollTop; sc.scrollTop += dy; if (this.caretY !== undefined) this.caretY -= sc.scrollTop - before; }
      }
    }
  }

  /**
   * The selection of `c` (MathData::drawSelection): inside one cell from boundary to boundary over
   * the cell's height; whole cells when it spans cells.
   */
  private drawSelection(ov: HTMLElement, base: DOMRect, scale: number, g: MathGeometry, c: MathCursor, className: string, background?: string): void {
    const sel = c.selRange();
    if (!sel) return;
    const paint = (x1: number, x2: number, top: number, bottom: number) => {
      const d = document.createElement('span');
      d.className = className;
      d.style.cssText = `left:${(x1 - base.left) / scale}px;top:${(top - base.top) / scale}px;width:${Math.max(2, (x2 - x1) / scale)}px;height:${(bottom - top) / scale}px`;
      if (background) d.style.background = background;
      ov.appendChild(d);
    };
    if (sel.idx1 === sel.idx2) {
      const cg = g.cell(sel.owner, sel.idx1);
      if (cg) for (const b of selectionBoxes(cg, sel.from, sel.to)) paint(b.left, b.right, b.top, b.bottom);
    } else {
      for (const row of c.selCells(sel)) for (const idx of row) { const cg = g.cell(sel.owner, idx); if (cg) paint(cg.left, cg.right, cg.top, cg.bottom); }
    }
  }

  /** somebody else's cursor (and selection) in this formula, in their colour; nothing where their path is not one of this formula */
  private drawPeer(ov: HTMLElement, base: DOMRect, scale: number, g: MathGeometry, p: PeerCaret): void {
    const data = p.cursor as { head?: unknown; anchor?: unknown } | null;
    const head = isPath(data?.head) ? this.slicesOf(data.head) : null;
    if (!head) return;
    const anchor = isPath(data?.anchor) ? this.slicesOf(data.anchor) : null;
    if (anchor) {
      const sel = new MathCursor(this.hull, this.macros);
      sel.setSlices(anchor); sel.resetAnchor(); sel.setSlices(head); sel.setSelection();
      this.drawSelection(ov, base, scale, g, sel, 'lm-peer-sel', /^#[0-9a-f]{6}$/i.test(p.color) ? p.color + '40' : undefined);
    }
    const top = head[head.length - 1];
    const cr = this.caretRect(top.owner, top.idx, top.pos);
    if (!cr) return;
    const d = document.createElement('span');
    d.className = 'lm-peer';
    d.style.cssText = `left:${(cr.x - base.left) / scale - 1}px;top:${(cr.top - base.top) / scale}px;height:${(cr.bottom - cr.top) / scale}px`;
    d.append(p.build());
    ov.appendChild(d);
  }

  /**
   * MathRow drawMarkers: 3px hooks in the corners of the inset's box — one pixel left of its
   * content, at its right edge, one pixel above and below (LyX reserves that margin around marked
   * insets); the lower pair always, the upper pair for MARKER2 insets.
   */
  private corners(ov: HTMLElement, base: DOMRect, r: AtomGeom, kind: 'lower' | 'both', label?: string): void {
    const scale = documentViewScale(this.dom);
    const l = (r.glyphLeft - base.left) / scale - 1, rt = (r.glyphRight - base.left) / scale;
    const t = (r.top - base.top) / scale - 1, b = (r.bottom - base.top) / scale + 1;
    const corner = (x: number, y: number, h: 'left' | 'right', v: 'top' | 'bottom') => {
      const d = document.createElement('span');
      d.className = 'lm-corner';
      d.style.cssText = `left:${x}px;top:${y}px;border-${h}:1px solid ${MARKER_COLOR};border-${v}:1px solid ${MARKER_COLOR}`;
      ov.appendChild(d);
    };
    corner(l, b - 3, 'left', 'bottom'); corner(rt - 3, b - 3, 'right', 'bottom');
    if (kind === 'both') { corner(l, t, 'left', 'top'); corner(rt - 3, t, 'right', 'top'); }
    if (label) { const d = document.createElement('span'); d.className = 'lm-macro-name'; d.textContent = label; d.style.cssText = `left:${l}px;top:${t - 10}px`; ov.appendChild(d); }
  }

  /* ------------------------------------------------------------ cursor paths (for undo and clicks) */
  private pathOf(slices: Slice[]): number[][] { return slices.map(s => [s.idx, s.pos]); }
  private restorePath(path: number[][]): boolean {
    const slices = this.slicesOf(path);
    if (!slices) return false;
    this.cursor.slices = slices;
    return true;
  }
  /** the cursor slices a path stands for in the current formula (cut where the formula has no such inset; null: no such cell) */
  private slicesOf(path: number[][]): Slice[] | null {
    const slices: Slice[] = [{ owner: this.hull, idx: 0, pos: 0 }];
    for (let i = 0; i < path.length; i++) {
      const [idx, pos] = path[i];
      const owner = slices[i].owner;
      const cells = atomCells(owner);
      if (idx >= cells.length) return null;
      slices[i].idx = idx; slices[i].pos = Math.min(pos, cells[idx].length);
      if (i + 1 < path.length) { const atom = cells[idx][pos]; if (!atom || nargs(atom) === 0) return slices; slices.push({ owner: atom, idx: 0, pos: 0 }); }
    }
    return slices;
  }

  /* ------------------------------------------------------------ editing plumbing */
  private snapshot(kind: string): void {
    const now = Date.now();
    if (kind === 'type' && this.lastEdit.kind === 'type' && now - this.lastEdit.time < 800) { this.lastEdit.time = now; return; }
    this.undoStack.push(this.state());
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
    this.lastEdit = { kind, time: now };
  }
  /** what undo goes back to: the content, the cursor, whether it was typed as TeX and whether the cursor waited for a script's token (`x^` then a pause) */
  private state(): { hull: string; path: number[][]; tex: boolean; token: boolean } {
    return { hull: JSON.stringify(this.hull), path: this.pathOf(this.cursor.slices), tex: this.texTyped, token: this.cursor.pendingToken() };
  }
  private restore(s: { hull: string; path: number[][]; tex: boolean; token: boolean }): void {
    this.texTyped = s.tex;
    this.hull = JSON.parse(s.hull);
    this.cursor = this.newCursor();
    if (!this.restorePath(s.path)) { this.cursor.idx = this.cursor.lastidx; this.cursor.pos = this.cursor.lastpos; }
    else if (s.token) this.cursor.awaitToken();
  }
  undo(): boolean {
    const s = this.undoStack.pop();
    if (!s) return false;
    this.redoStack.push(this.state());
    this.restore(s); this.lastEdit = { kind: '', time: 0 }; this.commit();
    return true;
  }
  redo(): boolean {
    const s = this.redoStack.pop();
    if (!s) return false;
    this.undoStack.push(this.state());
    this.restore(s); this.commit();
    return true;
  }
  /** after a model change: re-render and notify (`keepGhost`: the change was typing the suggestion's beginning) */
  private commit(keepGhost = false): void {
    if (!keepGhost) this.ghost = null;
    this.render();
    const latex = this.latex;
    if (latex !== this.lastLatex) { this.lastLatex = latex; this.opts.onChange?.(latex); }
    if (this.focused) notifyCursor(this);
  }
  /** cursor moved without a model change (may still remove empty scripts) */
  private moved(old: Slice[]): void {
    const before = this.latex;
    this.cursor.notifyLeave(old);
    if (this.latex !== before) { this.commit(); return; }
    if (this.clearGhost()) this.render(); else this.scheduleLayout();
    if (this.focused) notifyCursor(this);
  }

  /* ------------------------------------------------------------ events */
  private wire(): void {
    const input = this.input;
    input.addEventListener('focus', () => { this.focused = true; active = this; this.dom.classList.add('focused'); this.opts.onFocus?.(); this.scheduleLayout(); notifyFocus(); mathKbdFocus(this); });
    input.addEventListener('blur', () => {
      this.focused = false; if (active === this) active = null; this.altM = false; this.deadHat = false; this.dom.classList.remove('focused');
      // a command typed last (\gamma with nothing after it) becomes its symbol when the formula is left, not at the next keystroke
      const closed = this.cursor.macroModeClose();
      this.overlay.replaceChildren();
      if (this.peers.length) this.scheduleLayout();   // others' cursors stay
      if (closed) this.commit(); else if (this.clearGhost()) this.render();
      // held by a popup (the link box): the cursor and selection stay, drawn as they are, until endHold
      if (this.held) this.scheduleLayout(); else this.opts.onBlur?.();
      notifyFocus();
      if (!this.held) mathKbdFocus(null);
    });
    input.addEventListener('keydown', ev => { if (this.input.inputMode === 'none') noteHardwareKey(ev); this.keydown(ev); });
    // the element only ever holds an open composition: no other edit of the browser's (insertParagraph,
    // formatBold, historyUndo …) may touch it — the keys are the field's (keydown)
    input.addEventListener('beforeinput', ev => {
      if (ev.inputType === 'insertCompositionText') return;
      ev.preventDefault();
      if (ev.inputType === 'insertText') this.typed(ev.data ?? '');
    });
    // Dead keys (^ ` ´ ~ on German/French/… layouts) arrive as a composition: the text is taken once,
    // at compositionend; `input` events fired while composing must be ignored (the flag is on the
    // event — checking it on the element used to insert ^ twice: x^2 became a double superscript).
    // A dead ^ in math means superscript, as in LyX — and immediately, at the keypress itself: the
    // composition the browser opens for it is taken over at compositionupdate (waiting for
    // compositionend used to show nothing until the next key was typed). compositionend then types
    // only what was composed onto the ^ (â → a, into the superscript); other accents are kept
    // whole (é stays é), as is everything in text mode.
    input.addEventListener('compositionupdate', ev => {
      if (this.deadHat || ev.data !== '^' || this.cursor.mode !== 'math' || this.readOnly) return;
      this.deadHat = true;
      this.typed('^');
    });
    input.addEventListener('compositionend', ev => {
      input.textContent = '';
      const data = ev.data ?? '';
      if (this.deadHat) {
        this.deadHat = false;
        const rest = data.normalize('NFD').replace(/\u0302/g, '').replace(/^\^/, '').normalize('NFC');
        if (rest) this.typed(rest);
        return;
      }
      this.typed(this.cursor.mode === 'math' ? data.normalize('NFD').replace(/(.)\u0302/g, '^$1').normalize('NFC') : data);
    });
    // macOS Chrome fires the composition's final input event with isComposing already false
    // (inputType insertCompositionText) before compositionend — it must not be typed a second time.
    input.addEventListener('input', ev => { const ie = ev as InputEvent; if (ie.isComposing || ie.inputType === 'insertCompositionText') return; const v = input.textContent; if (v) { input.textContent = ''; this.typed(v); } });
    // (a copy or cut event cancelled without data empties the clipboard: with nothing selected the copy
    // is the whole formula — a click on a formula puts the cursor in it — and a cut does nothing)
    input.addEventListener('copy', ev => {
      if (!ev.clipboardData) return;
      if (this.cursor.selection) ev.clipboardData.setData('text/plain', this.cursor.grabSelection());
      else if (this.isEmpty()) return;
      else if (this.opts.onCopyWhole) this.opts.onCopyWhole(ev.clipboardData);
      else ev.clipboardData.setData('text/plain', this.latex);
      ev.preventDefault();
    });
    input.addEventListener('cut', ev => { if (!this.cursor.selection || this.readOnly) return; ev.preventDefault(); ev.clipboardData?.setData('text/plain', this.cursor.grabSelection()); this.snapshot('cut'); this.cursor.eraseSelection(); this.commit(); });
    input.addEventListener('paste', ev => { ev.preventDefault(); if (this.readOnly) return; const t = ev.clipboardData?.getData('text/plain') ?? ''; if (!t) return; this.snapshot('paste'); this.cursor.paste(stripMathDelims(t)); this.commit(); });
    // mouse (InsetMathNest::lfunMousePress / Motion / Release)
    this.dom.addEventListener('mousedown', ev => this.press(ev));
    const move = (ev: MouseEvent) => this.motion(ev);
    const up = () => this.release();
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    this.windowListeners.push(['mousemove', move], ['mouseup', up]);
    this.content.addEventListener('pointermove', ev => { const a = insetAt(this.geometry(), this.hull, ev.clientX, ev.clientY); if (a !== this.hoverAtom) { this.hoverAtom = a; this.scheduleLayout(); } });
    this.content.addEventListener('pointerleave', () => { if (this.hoverAtom) { this.hoverAtom = null; this.scheduleLayout(); } });
    // the field re-lays out when its box moves
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => { this.geom = null; this.scheduleLayout(); }).observe(this.dom);
  }

  /**
   * lfunMousePress: the cursor goes to the point (editXY: the nearest cell, the closest position,
   * down into the inset under the pointer), then behind the next inset when the pointer is nearer
   * to its right edge (moveToClosestEdge); Shift extends the selection from the anchor with the
   * clicked inset taken whole (setCursorSelectionTo); a double click selects the cell, a triple
   * click all cells of the inset (LFUN_MOUSE_DOUBLE / TRIPLE). No drag-and-drop of a selection: a
   * press always places the cursor, a drag always selects.
   */
  private press(ev: MouseEvent): void {
    // a right (or middle) button: nothing of the browser's own — no caret moved into the formula's DOM, no
    // focus change — so the document's selection (a selected equation, say) is still there for the menu
    if (ev.button !== 0) { ev.preventDefault(); return; }
    if (ev.shiftKey && !this.focused && this.opts.onShiftClick) { ev.preventDefault(); this.opts.onShiftClick(ev); return; }
    ev.preventDefault();
    const old = this.cursor.clone();
    // mouseSetCursor closes an unfinished \command at the old cursor before it moves; the boxes
    // are measured on what is rendered, so re-render when that changed the formula
    const before = this.latex;
    this.cursor.macroModeClose();
    if (this.latex !== before) this.render();
    const g = this.geometry();
    const s = editXY(g, this.hull, ev.clientX, ev.clientY);
    moveToClosestEdge(g, s, ev.clientX);
    const c = this.cursor;
    c.xTarget = null;
    if (ev.shiftKey) { if (!c.anchor) c.resetAnchor(); c.setCursorSelectionTo(s); }
    else {
      c.slices = s; c.clearSelection(); c.resetAnchor();
      if (ev.detail === 2) { c.pos = 0; c.resetAnchor(); c.pos = c.lastpos; c.setSelection(); }
      else if (ev.detail === 3) { c.idx = 0; c.pos = 0; c.resetAnchor(); c.idx = c.lastidx; c.pos = c.lastpos; c.setSelection(); }
    }
    this.dragAnchor = c.anchor ? c.anchor.map(x => ({ ...x })) : c.clone();
    this.dragging = true;
    this.focusInput();
    this.moved(old);
  }

  /** the pointer is outside the formula's box (with a little slack: LyX's hull margins) */
  private outside(ev: MouseEvent): boolean {
    const r = this.dom.getBoundingClientRect();
    return ev.clientX < r.left - 4 || ev.clientX > r.right + 4 || ev.clientY < r.top - 6 || ev.clientY > r.bottom + 6;
  }

  /**
   * lfunMouseMotion: the cursor of the point, popped out of any inset that is not on the anchor's
   * chain (or deeper than the anchor) — that inset is taken whole at its closest edge — and the
   * selection between the anchor and it. Outside the formula the surrounding text carries on with
   * the formula taken whole (the motion is undispatched here in LyX), until the pointer returns.
   */
  private motion(ev: MouseEvent): void {
    if (!this.dragging) return;
    const anchor = this.dragAnchor;
    if (!anchor) return;
    if (this.opts.onDragOut && this.outside(ev)) {
      this.dragging = false;
      this.cursor.clearSelection();
      this.scheduleLayout();
      this.opts.onDragOut(ev, mv => this.reenter(mv));
      return;
    }
    const g = this.geometry();
    const s = partOfAnchor(anchor, editXY(g, this.hull, ev.clientX, ev.clientY));
    moveToClosestEdge(g, s, ev.clientX);
    if (this.pathOf(s).join() === this.pathOf(this.cursor.slices).join()) return;   // no move: no update
    this.cursor.slices = s;
    this.cursor.anchor = anchor.map(x => ({ ...x }));
    this.cursor.setSelection();
    this.scheduleLayout();
    if (this.focused) notifyCursor(this);
  }

  /** the drag that left the formula came back: it goes on inside, from the same anchor */
  private reenter(ev: MouseEvent): boolean {
    if (!this.dragAnchor || this.outside(ev)) return false;
    this.cursor.slices = this.dragAnchor.map(x => ({ ...x }));
    this.cursor.anchor = this.dragAnchor.map(x => ({ ...x }));
    this.dragging = true;
    this.focusInput();
    this.motion(ev);
    this.scheduleLayout();
    return true;
  }

  /** lfunMouseRelease: a drag that did not move leaves no selection */
  private release(): void {
    if (!this.dragging) return;
    this.dragging = false;
    if (this.cursor.selection && this.cursor.anchor && this.pathOf(this.cursor.anchor).join() === this.pathOf(this.cursor.slices).join()) this.cursor.clearSelection();
    this.scheduleLayout();
  }

  /** Space at the top level is a TeX space from now on, not "leave the formula" (a formula from the toolbar or a menu) */
  typeAsTex(): void { this.texTyped = true; }

  private typed(text: string): void {
    if (this.readOnly || !text) return;
    let keep = false;
    for (const ch of text) {
      if (this.altM) { this.altM = false; if (this.altMKey(ch)) continue; }
      if (ch === '$' && this.dollarKey()) return;
      // typing what the suggestion starts with keeps the rest of it on show
      const g = this.ghost;
      keep = !!g && ch !== '\\' && ch !== ' ' && g.startsWith(ch) && g.length > 1;
      // an operator, relation, script, brace or command starts a new undo step: ⌘Z takes back "+c", not "a+b+c"
      if (!/[\p{L}\p{N}]/u.test(ch)) this.lastEdit = { kind: '', time: 0 };
      this.snapshot('type');
      const ok = this.cursor.interpretChar(ch);
      if (keep) this.ghost = g!.slice(1).replace(/^\s+/, '');
      // in a formula opened by typing `$` the closing `$` leaves it, as in LaTeX: Space at its top
      // level is a TeX space (ignored), not LyX's "leave the inset" — `$r \ll d$` types as written;
      // so in one typed as TeX (`\omega_0 = \sqrt{k/m}` after Ctrl+M): → or Esc leave it
      if (ch === '\\' || ch === '{' || ch === '}') this.texTyped = true;
      if (!ok && ch === ' ' && (this.dollar || this.texTyped)) continue;
      if (!ok) { this.commit(); this.opts.onMoveOut?.('forward', { insertSpace: ch === ' ' }); return; }
    }
    this.commit(keep);
  }

  /** `$` typed into a formula that was opened with `$`: close it, or (still empty, inline) make it a display formula. */
  private dollarKey(): boolean {
    if (!this.dollar) return false;
    if (this.isEmpty()) {
      if (!this.display && this.dollar === '$') { this.dollar = '$$'; this.opts.onCommand?.('$$'); return true; }
      return true;   // a third $ in an empty display formula: nothing to do
    }
    this.commit();
    this.opts.onMoveOut?.('forward', {});
    return true;
  }

  private altMKey(k: string): boolean {
    const c = this.cursor;
    const ins = MATH_ALT_M[k];
    if (ins) { this.snapshot('altm'); this.insertLatex(ins); this.commit(); return true; }
    if (k === 'x') { this.snapshot('script'); c.script(false); this.commit(); return true; }
    if (k === 'e') { this.snapshot('script'); c.script(true); this.commit(); return true; }
    if (k === 'm') { this.execute('text'); return true; }
    if (k === 'N') { this.execute('numberLineToggle'); return true; }   // LyX M-m N: math-number-line-toggle
    if (k === 'n' || k === 'd' || k === 't') { this.opts.onCommand?.(k); return true; }
    return false;
  }

  private keydown(ev: KeyboardEvent): void {
    // Keys pressed while a dead-key / IME composition is open (keyCode 229) belong to the
    // composition: acting on Enter / Escape / the arrows here used to move the caret out of the
    // formula before the composition committed — the ^ then landed in the surrounding text.
    if (ev.isComposing || ev.keyCode === 229) { ev.stopPropagation(); return; }
    const mod = /Mac/.test(navigator.platform) ? ev.metaKey : ev.ctrlKey;
    const c = this.cursor;
    const old = c.clone();
    const handled = () => { ev.preventDefault(); ev.stopPropagation(); };
    const move = (f: () => boolean, dir: MoveOutDirection, dissolveEmpty = false) => {
      c.selHandle(ev.shiftKey);
      // LyX: an arrow while a command name is being typed (\alpha) only closes it — shown as its symbol at once
      if (c.macroModeClose()) { this.commit(); handled(); return; }
      if (!f()) {
        if (!ev.shiftKey) { const dissolve = dissolveEmpty && this.isEmpty(); this.commit(); this.opts.onMoveOut?.(dir, { dissolve }); }
        // LyX: selecting past the edge pops the cursor out — the selection continues in the
        // document with the formula taken whole (selBegin/selEnd normalize to the inset)
        else if (this.opts.onSelectOut) { c.clearSelection(); this.commit(); this.opts.onSelectOut(dir); }
      }
      else this.moved(old);
      handled();
    };
    if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown' && !ev.key.startsWith('Shift') && !ev.key.startsWith('Control') && !ev.key.startsWith('Meta') && !ev.key.startsWith('Alt')) c.xTarget = null;
    if (ev.altKey && !mod && ev.key.toLowerCase() === 'm') { this.altM = true; handled(); return; }
    if (this.altM && !ev.ctrlKey && !ev.metaKey && ev.key.length === 1) { this.altM = false; if (this.altMKey(ev.key)) { handled(); return; } }
    switch (ev.key) {
      case 'ArrowRight': move(() => c.mathForward(mod), 'forward', true); return;
      case 'ArrowLeft': move(() => c.mathBackward(mod), 'backward', true); return;
      case 'ArrowUp': case 'ArrowDown': {
        // Cursor::upDownInMath keeps an x target across vertical moves, so the cursor stays in its column
        if (c.xTarget === null) c.xTarget = this.caretRect(c.owner, c.idx, c.pos)?.x ?? null;
        const x = c.xTarget;
        // a display formula broken into lines: up and down go from line to line of the cell first
        const cg = c.inMacroMode() ? null : this.geometry().cell(c.owner, c.idx);
        const line = cg ? lineOf(cg, c.pos) + (ev.key === 'ArrowUp' ? -1 : 1) : -1;
        if (cg && x !== null && line >= 0 && line < cg.lines.length) {
          c.selHandle(ev.shiftKey);
          c.pos = x2pos(cg, x, undefined, line);
          this.moved(old);
          c.xTarget = x;
          handled();
          return;
        }
        move(() => c.upDown(ev.key === 'ArrowUp'), ev.key === 'ArrowUp' ? 'upward' : 'downward');
        c.xTarget = x;
        return;
      }
      // LyX (InsetMathNest LFUN_LINE_END → FINISHED_FORWARD): at the end of a script or a fraction's part
      // End leaves that one, not the whole formula — it took the formula's next keys ("+1" after
      // mc^2) into the paragraph below
      case 'Home': move(() => c.lineBegin() || c.popBackward(), 'backward'); return;
      case 'End': move(() => c.lineEnd() || c.popForward(), 'forward'); return;
      case 'Tab': {
        handled();
        if (this.ghost && !c.inMacroMode() && !this.readOnly) {
          // accept the autocomplete suggestion as it stands
          const g = this.ghost; this.ghost = null;
          this.snapshot('complete');
          c.insertCell(parseCell(g, this.macros, c.mode));
          this.commit();
          return;
        }
        if (c.inMacroMode() && !this.readOnly) {
          // LyX: Tab completes the command name being typed; a complete name is inserted. A name that is
          // already a valid command sorts first among its own completions in LyX, so Tab finalizes it as
          // typed (\bar, not \baro; \leq, not \leqq) — only an incomplete name takes the suggestion.
          const p = c.activeMacro()!;
          this.snapshot('complete');
          if (p.hint && !isKnownCommand(p.n.slice(1), this.macros)) { p.n += p.hint; this.commit(); return; }
          c.finishMacro(); this.commit(); return;
        }
        if (ev.shiftKey) c.cellBackward(); else c.cellForward(); this.moved(old); return;
      }
      case 'Escape': if (this.ghost) { this.clearGhost(); this.render(); handled(); return; } if (c.selection) { c.clearSelection(); this.scheduleLayout(); } else if (c.inMacroMode()) { c.macroModeClose(!c.macroNameKnown()); this.commit(); } else { this.commit(); this.opts.onMoveOut?.('forward', {}); } handled(); return;
      case 'Enter': if (this.readOnly) return; handled(); if (c.inMacroMode()) { this.snapshot('macro'); c.finishMacro(); this.commit(); return; } if (mod || ev.shiftKey || this.display) { this.snapshot('newline'); c.newline(); this.commit(); } else { this.commit(); this.opts.onMoveOut?.('forward', {}); } return;
      case 'Backspace': if (this.readOnly) return; handled(); this.snapshot('delete'); if (!c.backspace()) { const dissolve = this.isEmpty(); this.commit(); this.opts.onMoveOut?.('backward', { dissolve, putBack: dissolve && this.dollar ? this.dollar : undefined }); return; } this.commit(); return;
      case 'Delete': if (this.readOnly) return; handled(); this.snapshot('delete'); if (!c.erase()) { const dissolve = this.isEmpty(); this.commit(); this.opts.onMoveOut?.('forward', { dissolve }); return; } this.commit(); return;
      default: break;
    }
    if (mod && !ev.altKey) {
      switch (ev.key.toLowerCase()) {
        case 'a': c.selectAll(); this.scheduleLayout(); handled(); return;
        case 'z': if (ev.shiftKey) this.redo(); else this.undo(); handled(); return;
        case 'y': this.redo(); handled(); return;
        case 'l': if (!this.readOnly) { this.snapshot('type'); c.interpretChar('\\'); this.commit(); } handled(); return;
        case 'm': if (!this.readOnly) this.execute(ev.shiftKey ? 'newline' : 'text'); handled(); return;
        case ' ': if (!this.readOnly) { this.snapshot('type'); c.insertAtom({ t: 'space', n: ',' }); this.commit(); } handled(); return;
        case 'b': if (!this.readOnly) this.execute('font', c.mode === 'text' ? 'textbf' : 'mathbf'); handled(); return;
        case 'e': if (!this.readOnly) this.execute('font', c.mode === 'text' ? 'emph' : 'mathcal'); handled(); return;
        // ⌘K / Ctrl+K: a link over the selection (editor/links.ts); ⌘J / Ctrl+J: rewrite with AI
        case 'k': if (!this.readOnly && editorContext.mathLink) { handled(); editorContext.mathLink(this); } return;
        case 'j': if (!this.readOnly && getPrefs().aiRewrite && editorContext.aiRewriteMath) { handled(); editorContext.aiRewriteMath(this); } return;
        default: return;   // Ctrl+S etc. bubble to the editor
      }
    }
    // printable characters arrive through beforeinput; stop other keys from reaching ProseMirror
    if (ev.key.length === 1) ev.stopPropagation();
  }
}

function escapeHtml(s: string): string { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;'); }

/** InsetMath::marker: fractions, grids and macros are marked in all four corners (MARKER2), other insets below */
function markerKind(a: Atom): 'lower' | 'both' { return a.t === 'frac' || a.t === 'grid' || a.t === 'macro' ? 'both' : 'lower'; }

/**
 * Puts the ghost text into the TeX source at the end of the cell `lm-c<id>` (as
 * `\htmlClass{lm-ghost}{…}`, which the caret measurement skips): the suggestion is rendered
 * with the formula's own metrics and macros, exactly as it will look once inserted.
 */
export function injectGhost(latex: string, cellId: number, ghost: string, textMode: boolean): string {
  const open = `\\htmlClass{lm-c${cellId}}{`;
  const i = latex.indexOf(open);
  if (i < 0) return latex;
  let depth = 1, j = i + open.length;
  for (; j < latex.length && depth > 0; j++) {
    const ch = latex[j];
    if (ch === '\\') { j++; continue; }
    if (ch === '{') depth++; else if (ch === '}') depth--;
  }
  if (depth !== 0) return latex;
  const close = j - 1;
  const body = textMode ? ghost.replace(/[{}\\]/g, '') : ghost;
  return latex.slice(0, close) + `\\htmlClass{lm-ghost}{${body}}` + latex.slice(close);
}

/** Bounding boxes of the rows of a hull in a rendered container (union of each row's cell boxes). */
export function rowRectsOf(hull: Hull, cells: CellRef[], container: HTMLElement): DOMRect[] {
  const out: DOMRect[] = [];
  for (let r = 0; r < hull.rows.length; r++) {
    let box: DOMRect | null = null;
    for (let c = 0; c < hull.ncols; c++) {
      const ref = cells.find(x => x.owner === hull && x.idx === r * hull.ncols + c);
      // (a cell broken into lines has a box per line)
      for (const el of ref ? Array.from(container.querySelectorAll(`.lm-c${ref.id}`)) : []) {
        const rr = el.getBoundingClientRect();
        if (!rr.height) continue;
        box = box ? new DOMRect(Math.min(box.left, rr.left), Math.min(box.top, rr.top), Math.max(box.right, rr.right) - Math.min(box.left, rr.left), Math.max(box.bottom, rr.bottom) - Math.min(box.top, rr.top)) : rr;
      }
    }
    out.push(box ?? new DOMRect(0, 0, 0, 0));
  }
  return out;
}

/**
 * A formula that is not typeset: its source in red (lm-error), or greyed while the font is still on
 * its way (lm-pending, `error` null). Why it failed is the hover title — and what render_document
 * (the VS Code extension's agents/render.ts) reports.
 */
function errorMarkup(latex: string, error: string | null): string {
  if (error === null) return `<span class="lm-error lm-pending">${escapeHtml(latex)}</span>`;
  const why = escapeHtml(error).replace(/"/g, '&quot;');
  return `<span class="lm-error" title="${why}" data-error="${why}">${escapeHtml(latex)}</span>`;
}

/**
 * Static rendering of a formula (no editing) into `el` — the same source as the field, so it looks
 * identical. `onRetry`: called when it should be rendered again (font data or an image's shape
 * arrived after this rendering had to do without). `width`: as FieldOptions.width.
 */
export function renderStaticInto(el: HTMLElement, latex: string, display: boolean, macros: MacroTable, imageContext?: MathImageContext, onRetry?: () => void, width?: number): void {
  let r: ReturnType<typeof renderMath> | null = null;
  let parseError: string | null = null;
  try {
    const hull = parseFormula(latex, macros);
    const { latex: src } = renderHullSource(hull, macros);
    r = renderMath(src, { display, width: display ? width : undefined, macros: mathjaxMacros(macros), image: mathImageResolver(imageContext) });
  } catch (e) { parseError = e instanceof Error ? e.message : String(e); }
  if (r?.node) { el.replaceChildren(r.node); maskImageGlyphs(el); }
  else el.innerHTML = errorMarkup(latex, r && !r.error ? null : r?.error ?? parseError ?? 'not typeset');
  if (r?.retry && onRetry) void r.retry.then(onRetry);
  // not typeset (a command MathJax does not know, a TeX error): reported once it is on the screen (typesetreports.ts); still loading: not yet
  if (!r?.retry) noteTypeset(el, r?.undefinedCommands.length || r?.error || parseError ? { undefinedCommands: r?.undefinedCommands, error: r?.error ?? parseError, parse: !r, display } : null);
}

/** Static rendering of a formula as markup (see renderStaticInto). */
export function renderStaticHtml(latex: string, display: boolean, macros: MacroTable, imageContext?: MathImageContext, onRetry?: () => void): string {
  const el = document.createElement('span');
  renderStaticInto(el, latex, display, macros, imageContext, onRetry);
  return el.innerHTML;
}

export { writeCellLatex, numberedType };
