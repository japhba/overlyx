/**
 * The canvas in the editor's frame: selecting, moving, resizing, rotating, retyping and drawing
 * objects of the page, reported to the editor as operations on the text (core html/source.ts).
 * What the runtime draws (selection frames, handles, guides) lives in a shadow root on <html>, out
 * of the page's reach and out of its styles.
 *
 * A click selects an object: on a slide an element directly on it (a group's inside is reached by
 * double-clicking it, or with Ctrl / ⌘ — that press drags the object within its group, which then
 * fits around it again), on a web page the innermost block. A double click on text
 * — or on a shape: shapes take text like Google Slides' — retypes it in place (contenteditable,
 * with its TeX shown as written); Escape ends that, then goes a level up. Dragging moves what is
 * positioned (absolute, fixed, relative; on a slide also a static element, which becomes relative;
 * inside an SVG a shape gets a translate), Alt+drag moves a copy, handles resize (in the object's
 * own axes when it is rotated); as in Inkscape a click on the selected object again turns its handles
 * into rotation arrows at the corners (Shift: 15° steps) and the next click back, a double click edits
 * its points (a shape) or its text; a line's ends are dragged by themselves. Positions are written in the units the element had. Arrows nudge, Delete
 * removes, ⌘D duplicates; ⌘Z, ⌘G and the rest go to the editor, which sends arrangement commands
 * back (arrange.ts).
 *
 * Touch and pen: the canvas takes every gesture itself (touch-action: none) — a finger on an
 * object moves it, on nothing pans, held still first draws a selection box, two fingers pan, and
 * pinch-zoom once they have clearly come closer or gone further apart (gestures.ts; the editor scales
 * the frame); a pen works like the mouse. The pointer is captured, so a
 * drag that leaves the frame keeps going.
 */
import type { Path, SelItem, SelStyle, Tool, Rect, HtmlOp, ObjKind, KeyPress, InkStyle, PeerInfo, TextCaret, WordsStyle, ReliabilityEvent, ReliabilityPointer } from '../protocol';
import { ASIDE_ATTR } from '../protocol';
import { COMMENT_INK_ATTR } from '@overlyx/core/html/review.ts';
import { emojiAtPointer } from './emojipick';
import { inkOn } from '../../app/contrast';
import { MODE, post, state, srcOf, link, pathOf, liveAt, sourced, slides, slideOf, docRect, isForeign, sendLayout, penWork } from './env';
import { mapAssets, restoreMappedAssets } from '../offlineassets';
import { groupLayoutOf } from '../grouplayout';
import { guard, linkTree } from './reconcile';
import { typeset } from './math';
import { renderCites, refreshCites } from './cite';
import { arrowInput, arrowBackspace } from './arrows';
import { stepOf } from '@overlyx/core/html/refs.ts';
import { refreshView } from './view';
import { badges, isOrdering, orderClick, stopOrdering, postSequence, stepsChanged, STEPS_CSS } from './animate';
import { startCrop, isCropping, endCrop, cropNow, cropTarget, setCropAspect, redrawCrop, type CropContext } from './crop';
import { chipify, unchip, openChip, openChipEl, chipOpening, holdKey, holdAfter, holdIfLeaving, keyPress, isModifierKey, typeKeysHere, chipHooks, flushAfter, insertRefChip, shownChip, setChip, doneChip, displayChip, closeChip, trackChip, insertChip, chipBeside, recoverChipCaret, CHIP_CSS } from './mathedit';
import { initPaths, isNodeEditing, nodesAfterSource, nodesTargetOf, startNodesOrConvert, endNodes, redrawNodes, penDown, penMove, penUp, penCancelPress, penKey, penDouble, penCancel, isPenDrawing, setMenuShape } from './pathedit';
import { isSolo, showSlide, soloIndex, revealSlideOf, soloScale } from './solo';
import { inkRuns, inkPaths, chunkPaths, runsBox, freshPoint, LIVE_CHUNK, type FreePt, type InkRun, type InkCache } from './freehand';
import { penRateMeter } from '../../app/penrate';
import { pointPressure, pressed, watchForce } from './pressure';
import { scratchOut, scribbleCusps, SCRATCH_HOLD_MS, SCRATCH_HOLD_PX } from '@overlyx/core/scratchout.ts';
import { snapShape, SNAP_HOLD_MS, SNAP_LEAVE_PX, type Snapped } from '@overlyx/core/shapesnap.ts';
import { lassoTakes, cutStroke, cutOps, uncut, straightened, handwriting, letterHeight, typedHtml, colorsUsed, type Cut } from './notetools';
import { ERASER_PX } from '../deckink';
import { StrokeWatch, type InkSample } from '@overlyx/core/glitch.ts';
import { pinchFactor, pinchLock, triGesture, type PinchLock } from '../gestures';
import { offsetOf, caretBox, selectionBoxes, safeColor } from './carets';
import { postObjects } from './objects';
import { reviewOverlay, bindPins, setReviewHover, showGhost, lockDeletions, trackInput, captureCommentTarget, setLiveAt, styleAuthors, REVIEW_OVERLAY_CSS } from './review';
import { initListDrag, hoverList, notePointer, listParts, bindListGrips, listDragging, stepItem, LIST_DRAG_CSS } from './listdrag';
import { clipOf, postClip, paste, plainText } from './clip';
import { bufferedTextHtml } from '../recovery';
import { weaveMenu } from './weave';
import { initGuides, guideSlide, guideAt, guideSnaps, guideParts, startGuideDrag, moveGuideDrag, endGuideDrag, GUIDES_CSS } from './guides';
import { initGrid, gridParts, gridSnaps, rulerPointer, GRID_CSS } from './grid';
import { boxInSlide } from './place';
import { listInkBox } from './listmarkers';
import { replaceEditingHost, editingTextStyle, carryEditingTextStyle } from './editinghost';
import { textBoundary, textListItem, listItemAtStart } from './textnavigation';
import { setInlineStep } from './inlinesteps';
import { linkSelection } from './linkwords';
import { fingerHoldsLasso } from '@overlyx/core/fingerlasso.ts';
import { PH, PH_CSS, phRole, isEmptyPh, isPicturePh, primeList } from './placeholders';
import { TEXT_ANCHOR, WRAP_LINES, anchorFraction, textBoxStyle, type TextAnchor } from '../textboxes';
import { textLineCount, wrapWarning, contentRect } from './layout';
import { initTables, tableClick, tableDblClick, tableEnter, tableMenuAt, typingInCell, tableKey, cellExec, tablesAfterSource, tableInfo, tableParts, bindTableGrips, TABLE_OVERLAY_CSS } from './table';
import { anchorDots, connectorInfo, connectorsOf, objectUnder, sideAt, type ConnSide } from './connect';

const NS = 'http://www.w3.org/1999/xhtml';
let host: HTMLElement;
let root: ShadowRoot;
let layer: HTMLElement;
let scale = 1;
let tool: Tool = 'select';
/** Draw: the ink of the pen's strokes (the stroke drawn in the page while drawing; the editor writes it) */
let inkStyle: InkStyle = { color: '#1d2433', width: 4, opacity: 1 };
let selected: Element[] = [];
let peers: PeerInfo[] = [];
let editing: HTMLElement | null = null;
/** A list promotion's explicit style delta, saved once with its tag conversion. */
const promotedTextStyles = new WeakMap<HTMLElement, Record<string, string>>();
/** the selected object showing rotation arrows instead of resize handles (Inkscape: a click on the selected object switches them) */
let rotating: Element | null = null;
let editTimer: ReturnType<typeof setTimeout> | null = null;
let editStartHtml = '';
/** the cursor while dragging (the move arrows, a handle's resize arrows, rotation) */
let dragCss: HTMLStyleElement | null = null;

const TEXT_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'div', 'span', 'b', 'strong', 'i', 'em', 'u', 's', 'sub', 'sup', 'small', 'mark', 'a', 'br', 'ul', 'ol', 'li', 'blockquote', 'code', 'q', 'cite', 'abbr', 'time', 'label', 'font', 'section', 'article', 'header', 'footer', 'figcaption', 'dt', 'dd', 'dl', 'td', 'th', 'caption', 'big', 'del', 'ins', 'kbd', 'var', 'samp', 'strike']);
const REPLACED = new Set(['img', 'svg', 'video', 'canvas', 'iframe', 'object', 'embed', 'picture', 'audio']);
const SVG_SHAPES = new Set(['rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'text', 'tspan', 'g', 'use', 'image']);
/**
 * The four-way arrows over an object a drag moves, and while it moves — drawn, not the system's `move`
 * cursor, which some browsers (Safari, Chrome on macOS) show as a hand or not at all.
 */
const MOVE_SVG = `<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'><path d='M12 1.5l3.6 4h-2.4v5.3h5.3V8.4l4 3.6-4 3.6v-2.4h-5.3v5.3h2.4l-3.6 4-3.6-4h2.4v-5.3H5.5v2.4L1.5 12l4-3.6v2.4h5.3V5.5H8.4z' fill='black' stroke='white' stroke-width='1.2' stroke-linejoin='round'/></svg>`;
export const MOVE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(MOVE_SVG).replace(/'/g, '%27')}") 12 12, move`;
/** the eraser's cursor: the circle it rubs out with */
const ERASER_CURSOR = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle cx="10" cy="10" r="7" fill="white" fill-opacity="0.6" stroke="black" stroke-width="1.2"/></svg>')}") 10 10, cell`;
const ROT_CURSOR = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'%3E%3Cpath d='M18 7a8 8 0 1 0 2 6' fill='none' stroke='white' stroke-width='4'/%3E%3Cpath d='M18 7a8 8 0 1 0 2 6' fill='none' stroke='black' stroke-width='1.6'/%3E%3Cpath d='M14 3l5 4-6 2z' fill='black' stroke='white' stroke-width='.8'/%3E%3C/svg%3E") 12 12, grab`;

export function startEditing(): void {
  host = document.createElementNS(NS, 'ol-overlay') as HTMLElement;
  host.setAttribute('data-ol-runtime', '');
  host.style.cssText = 'all:initial;position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;display:block;';
  root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
    :host { all: initial; }
    .layer { position: absolute; left: 0; top: 0; pointer-events: none; font: 12px sans-serif; }
    .frame { position: absolute; border: 1.5px solid #2f6fde; box-sizing: border-box; pointer-events: none; transform-origin: 50% 50%; }
    .frame.peer { border-style: dashed; }
    .frame.editing { border-color: #e8a33d; }
    .frame.locked { border-style: dotted; border-color: #8a93a6; }
    .frame.ctx { border-style: dashed; border-color: rgba(47,111,222,.6); }
    .frame.wrap { border-style: dashed; border-color: #b36b00; }
    .wrap-label { position: absolute; color: #754600; background: #fff1c9; font: calc(11px * var(--s))/1.3 sans-serif; white-space: nowrap; pointer-events: none; }
    .hover { position: absolute; outline: 1px solid rgba(47,111,222,.55); pointer-events: none; transform-origin: 50% 50%; }
    .handle { position: absolute; width: var(--h); height: var(--h); margin: calc(var(--h) / -2) 0 0 calc(var(--h) / -2); background: #fff; border: 1.5px solid #2f6fde; box-sizing: border-box; border-radius: 2px; pointer-events: auto; touch-action: none; }
    .handle.end { border-radius: 50%; width: calc(var(--h) * 1.25); height: calc(var(--h) * 1.25); margin: calc(var(--h) * -0.625) 0 0 calc(var(--h) * -0.625); cursor: ${MOVE_CURSOR}; }
    .handle.rot4 { width: calc(var(--h) * 2); height: calc(var(--h) * 2); margin: calc(var(--h) * -1) 0 0 calc(var(--h) * -1); border: 0; border-radius: 0; background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cg fill='none' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4.5 15A8.5 8.5 0 0 1 19.5 15M2 12.5l2.5 3 3-1.8M22 12.5l-2.5 3-3-1.8' stroke='white' stroke-width='5'/%3E%3Cpath d='M4.5 15A8.5 8.5 0 0 1 19.5 15M2 12.5l2.5 3 3-1.8M22 12.5l-2.5 3-3-1.8' stroke='%232f6fde' stroke-width='2'/%3E%3C/g%3E%3C/svg%3E") center / contain no-repeat; cursor: ${ROT_CURSOR}; }
    .rot-centre { position: absolute; width: calc(var(--h) * 1.4); height: calc(var(--h) * 1.4); margin: calc(var(--h) * -0.7) 0 0 calc(var(--h) * -0.7); pointer-events: none;
      background: linear-gradient(#2f6fde, #2f6fde) center / 1.5px 100% no-repeat, linear-gradient(#2f6fde, #2f6fde) center / 100% 1.5px no-repeat; opacity: .8; }
    .lock { position: absolute; transform: translate(-100%, -100%); font-size: calc(12px * var(--s)); line-height: 1; pointer-events: none; }
    .guide { position: absolute; background: #e8467c; pointer-events: none; }
    ${GUIDES_CSS}
    ${GRID_CSS}
    .draw { position: absolute; border: 1.5px dashed #2f6fde; background: rgba(47,111,222,.08); pointer-events: none; }
    .drop { position: absolute; border: 3px dashed #2f6fde; background: rgba(47,111,222,.10); pointer-events: none; box-sizing: border-box; }
    .tag { position: absolute; transform: translateY(calc(-100% - 3px * var(--s))); background: #2f6fde; color: #fff; padding: calc(1px * var(--s)) calc(6px * var(--s)); border-radius: calc(3px * var(--s)); white-space: nowrap; pointer-events: none; font: 600 calc(10.5px * var(--s)) / 1.35 sans-serif; letter-spacing: .02em; }
    .tag.editing { background: #e8a33d; }
    .tag.locked { background: #8a93a6; }
    ${STEPS_CSS}
    ${REVIEW_OVERLAY_CSS}
    ${LIST_DRAG_CSS}
    ${TABLE_OVERLAY_CSS}
    .peer-tag { position: absolute; transform: translateY(-100%); color: #fff; padding: 1px 5px; border-radius: 3px 3px 0 0; white-space: nowrap; pointer-events: none; font-size: calc(11px * var(--s)); }
    .psel { position: absolute; opacity: .28; pointer-events: none; }
    .pcaret { position: absolute; width: calc(2px * var(--s)); margin-left: calc(-1px * var(--s)); pointer-events: none; }
    .pflag { position: absolute; left: calc(-1px * var(--s)); bottom: 100%; padding: 0 calc(4px * var(--s)); border-radius: calc(3px * var(--s)) calc(3px * var(--s)) calc(3px * var(--s)) 0; white-space: nowrap; pointer-events: none; font: 600 calc(10px * var(--s)) / 1.3 sans-serif; }
    svg.ink { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; }
  </style><div class="layer"></div>`;
  layer = root.querySelector('.layer') as HTMLElement;
  document.documentElement.appendChild(host);
  initPaths({ root, scale: () => scale });
  initGuides({ scale: () => scale, commit: ops => commit(ops), draw });
  initGrid({ scale: () => scale, draw });
  // a list's items dragged into another order (listdrag.ts): the text being retyped, else the one box selected
  initListDrag({
    scale: () => scale,
    box: () => {
      const el = editing ?? (selected.length === 1 ? selected[0] : null);
      return el instanceof HTMLElement && el.isConnected && !isLocked(el) && (el.localName === 'ul' || el.localName === 'ol' || !!el.querySelector('li')) ? el : null;
    },
    editing: () => editing,
    draw,
    edited: scheduleCommit,
    commit: ops => commit(ops),
  });
  setLiveAt(liveAt);
  // tables: their cells typed in, rows and columns, borders dragged (table.ts)
  initTables({ editing: () => editing, beginText, stopText, commit, selection, setSelection, report, draw, isLocked, scale: () => scale, capture: e => grab(e, true), visibleSlide: visibleSlideEl });
  const css = document.createElement('style');
  css.setAttribute('data-ol-runtime', '');
  css.textContent = `[data-ol-editing] { outline: none !important; cursor: text !important; caret-color: auto; }
    html.ol-edit, html.ol-edit body { touch-action: none; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
    html.ol-edit svg, html.ol-edit svg *, html.ol-edit img { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }   /* (drawings and pictures: never the iPad's selection or its callout) */
    html.ol-edit [data-ol-editing], html.ol-edit [data-ol-editing] * { -webkit-user-select: text; user-select: text; }
    html.ol-tool-draw, html.ol-tool-draw * { cursor: crosshair !important; }
    html.ol-tool-erase, html.ol-tool-erase * { cursor: ${ERASER_CURSOR} !important; }
    html.ol-dragging, html.ol-dragging * { user-select: none !important; }
    html.ol-over-obj, html.ol-over-obj * { cursor: ${MOVE_CURSOR} !important; }
    html.ol-on-guide-x, html.ol-on-guide-x * { cursor: col-resize !important; }
    html.ol-on-guide-y, html.ol-on-guide-y * { cursor: row-resize !important; }
    html.ol-edit a { cursor: default; }
    ${CHIP_CSS}
    ${PH_CSS}`;
  document.head.appendChild(css);
  dragCss = document.createElement('style');
  dragCss.setAttribute('data-ol-runtime', '');
  document.head.appendChild(dragCss);
  document.documentElement.classList.add('ol-edit');

  addEventListener('pointerdown', onPointerDown, true);
  addEventListener('pointermove', onHover, true);
  addEventListener('pointerup', onTouchUp, true);
  addEventListener('pointercancel', onTouchUp, true);
  addEventListener('lostpointercapture', onTouchUp, true);
  addEventListener('blur', onWindowBlur);
  addEventListener('click', swallow, true);
  addEventListener('dblclick', onDblClick, true);
  addEventListener('contextmenu', onContextMenu, true);
  addEventListener('keydown', onKeyDown, true);
  addEventListener('copy', onCopy, true);
  addEventListener('cut', onCut, true);
  addEventListener('paste', onPaste, true);
  addEventListener('dragover', onDragOver, true);
  addEventListener('dragleave', onDragLeave, true);
  addEventListener('drop', onDrop, true);
  addEventListener('wheel', onWheel, { capture: true, passive: false });
  // Safari's trackpad pinch
  addEventListener('gesturestart', onGesture as EventListener, { capture: true, passive: false } as AddEventListenerOptions);
  addEventListener('gesturechange', onGesture as EventListener, { capture: true, passive: false } as AddEventListenerOptions);
  addEventListener('submit', e => e.preventDefault(), true);
  // where the caret is in the text being retyped, for the others; the words selected, for the quick menu
  document.addEventListener('selectionchange', caretMoved);
  document.addEventListener('selectionchange', wordsMoved);
  addEventListener('pointerdown', chooseWords, true);
  addEventListener('scroll', () => {
    // one slide on the canvas: the editor pans the frame, the page never scrolls (a focus could scroll it)
    if (isSolo() && (scrollX || scrollY)) { scrollTo(0, 0); return; }
    draw(); post({ ol: 'scroll', y: scrollY }); visibleSlide(); trackChip();
  }, { passive: true });
  addEventListener('resize', () => { draw(); sendLayout(); refreshView(); trackChip(); });
  new ResizeObserver(() => { draw(); refreshView(); trackChip(); }).observe(document.documentElement);
}

/* ------------------------------------------------------------------ messages from the editor */

export function setScale(s: number, anchor?: { docY: number; screenY: number }): void {
  scale = s > 0 ? s : 1;
  soloScale(scale);
  // zoomed about a point: that point of the page stays where it is on the screen
  if (anchor && !isSolo()) scrollTo({ top: Math.max(0, anchor.docY - anchor.screenY / scale) });
  draw();
  redrawCrop();
  redrawNodes();
}
/** the pen took the pen itself (InkStyle.penInks) and the editor has not said so yet: a Select it sends meanwhile is from before */
let penInksPending = false;
/** the pen took the pen itself with Draw not open: Select again once its stroke is done (the Draw row stays folded) */
let penTook = false;
/** `held`: Draw is open in the editor — the tool stays in hand */
export function setTool(t: Tool, style?: InkStyle, held = false): void {
  if (penInksPending && t === 'select') { if (style) inkStyle = style; return; }
  if (t === 'pen') penInksPending = false;
  if (held) penTook = false;
  if (t !== tool && drag) cancelDrag();
  const was = tool;
  tool = t;
  if (style) inkStyle = style;
  // the lasso's colour filter offers the colours used on the slide
  if (t === 'lasso' && was !== 'lasso') postSlideColors();
  document.documentElement.classList.toggle('ol-tool-draw', t !== 'select' && t !== 'eraser');
  document.documentElement.classList.toggle('ol-tool-erase', t === 'eraser');
  if (t !== 'bezier') {
    penCancel();
    clearBezierPointer();
  }
  if (t !== 'select') { stopText(); if (isCropping()) endCrop(true); endNodes(); }
  // drawing: stroke after stroke on top of the slide, nothing selected in between (GoodNotes)
  if ((t === 'pen' || t === 'eraser') && selected.length) { selected = []; report(); draw(); }
}

/* ------------------------------------------------------------------ crop (runtime/crop.ts: modal while it lasts) */

function cropCtx(): CropContext {
  return {
    root,
    scale: () => scale,
    srcOf: e => srcOf.get(e),
    pathOf,
    commit: ops => commit(ops),
    onEnd: () => { post({ ol: 'cropping', path: null }); draw(); },
  };
}
export function cropAt(path: Path, how: { aspect?: number | null; shape?: 'rect' | 'circle' } = {}): void {
  const el = liveAt(path);
  if (!el || !cropTarget(el)) return;
  stopText();
  selected = [el];
  report();
  if (startCrop(el, cropCtx(), how)) post({ ol: 'cropping', path });
  draw();
}
export function cropPreset(path: Path, how: { aspect: number | null; shape?: 'rect' | 'circle'; reset?: boolean }): void {
  const el = liveAt(path);
  if (el) cropNow(el, cropCtx(), how);
}
export { setCropAspect, endCrop };
export function setPeers(p: PeerInfo[]): void { peers = p; draw(); }

/* ------------------------------------------------------------------ the caret, for the others */

let caretTimer: ReturnType<typeof setTimeout> | null = null;
let caretSent = '';
let drawSoon = 0;

/** this person's caret (and selected words) in the text being retyped — or the formula open in it, taken whole */
function localCaret(): TextCaret | null {
  if (!editing) return null;
  const path = pathOf(editing);
  if (!path) return null;
  const open = editing.querySelector('.ol-mathchip[data-ol-mathediting]');
  if (open?.parentNode) {
    const at = offsetOf(editing, open.parentNode, Array.prototype.indexOf.call(open.parentNode.childNodes, open));
    return { path, anchor: at, head: at + 1 };
  }
  const sel = getSelection();
  if (!sel || !sel.rangeCount || !sel.anchorNode || !sel.focusNode || !editing.contains(sel.anchorNode) || !editing.contains(sel.focusNode)) return null;
  return { path, anchor: offsetOf(editing, sel.anchorNode, sel.anchorOffset), head: offsetOf(editing, sel.focusNode, sel.focusOffset) };
}

/** the caret to the editor (the others' awareness) now, unless it is where it was last sent */
function sendCaret(): void {
  if (caretTimer) { clearTimeout(caretTimer); caretTimer = null; }
  const c = localCaret();
  const k = c ? JSON.stringify(c) : '';
  if (k === caretSent) return;
  caretSent = k;
  post({ ol: 'caret', caret: c });
}

/**
 * The caret moved: sent at most every 80 ms — and while typed text waits to be committed, with that
 * commit (scheduleCommit), so that the others get the text before the caret placed in it.
 */
function caretMoved(): void {
  if (MODE !== 'edit' || !editing || caretTimer) return;
  caretTimer = setTimeout(() => { caretTimer = null; if (!editTimer) sendCaret(); }, 80);
}

/* ------------------------------------------------------------------ the selected words, for the quick menu */

let wordsFrame = 0;
let wordsSent = '';
/** the pointer is down in the text being retyped: words are being chosen */
let choosingWords = false;

/** the words selected changed (or moved: typed, restyled): told once a frame at most */
function wordsMoved(): void {
  if (MODE !== 'edit' || wordsFrame) return;
  wordsFrame = requestAnimationFrame(() => { wordsFrame = 0; sendWords(); });
}

/** the box of the words selected in the text being retyped (at whatever depth it sits) and how the first look */
function sendWords(): void {
  const sel = getSelection();
  const r = editing && !choosingWords && sel && sel.rangeCount && !sel.isCollapsed && sel.anchorNode && sel.focusNode && editing.contains(sel.anchorNode) && editing.contains(sel.focusNode) ? sel.getRangeAt(0) : null;
  const b = r?.getBoundingClientRect();
  const rect: Rect | null = b && (b.width || b.height) ? { x: Math.round(b.left + scrollX), y: Math.round(b.top + scrollY), w: Math.round(b.width), h: Math.round(b.height) } : null;
  const style = rect && r ? wordsStyle(r) : undefined;
  const k = JSON.stringify([rect, style, choosingWords]);
  if (k === wordsSent) return;
  wordsSent = k;
  post({ ol: 'words', rect, ...(style ? { style } : {}), ...(choosingWords ? { choosing: true } : {}) });
}

/** how the first selected letter looks (an underline is drawn by an element around it: not inherited) */
function wordsStyle(r: Range): WordsStyle | undefined {
  const w = document.createTreeWalker(r.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  let t: Node | null = r.commonAncestorContainer.nodeType === 3 ? r.commonAncestorContainer : w.nextNode();
  for (; t; t = w.nextNode()) {
    if (!r.intersectsNode(t) || !(t as Text).data.trim()) continue;
    if (t === r.startContainer && r.startOffset >= (t as Text).length) continue;
    break;
  }
  const el = t?.parentElement;
  if (!el || !editing?.contains(el)) return undefined;
  const c = getComputedStyle(el);
  let deco = c.textDecorationLine;
  for (let x: Element | null = el; x && x !== editing.parentElement && deco === 'none'; x = x.parentElement) deco = getComputedStyle(x).textDecorationLine;
  return { fontSize: c.fontSize, fontFamily: c.fontFamily, fontWeight: c.fontWeight, fontStyle: c.fontStyle, textDecoration: deco, color: c.color };
}

/** words chosen with the pointer: the quick menu steps aside until it is lifted */
function chooseWords(e: PointerEvent): void {
  if (!editing || !editing.contains(e.target as Node)) return;
  choosingWords = true;
  sendWords();
  addEventListener('pointerup', chosenWords, true);
  addEventListener('pointercancel', chosenWords, true);
}
function chosenWords(): void {
  removeEventListener('pointerup', chosenWords, true);
  removeEventListener('pointercancel', chosenWords, true);
  choosingWords = false;
  wordsMoved();
}

/** others' carets in the text being retyped here follow what is typed */
function redrawSoon(): void {
  if (drawSoon || !peers.some(p => p.caret)) return;
  drawSoon = requestAnimationFrame(() => { drawSoon = 0; draw(); });
}

/** the others' carets as last drawn (page px; `window.__ol.peerCarets()`, for tests) */
let drawnCarets: { name: string; x: number; y: number; h: number; selected: number }[] = [];
export function peerCarets(): typeof drawnCarets { return drawnCarets; }

/** a caret of another person: the words they selected, the bar and their name over it (page px) */
function peerCaret(el: Element, p: PeerInfo): string {
  const c = p.caret!;
  const color = safeColor(p.color);
  const out: string[] = [];
  const sel = selectionBoxes(el, c.anchor, c.head);
  for (const b of sel) out.push(`<div class="psel" style="left:${b.x + scrollX}px;top:${b.y + scrollY}px;width:${b.w}px;height:${b.h}px;background:${color}"></div>`);
  const at = caretBox(el, c.head);
  if (at) drawnCarets.push({ name: p.name, x: at.x + scrollX, y: at.top + scrollY, h: at.h, selected: sel.length });
  if (at) out.push(`<div class="pcaret" data-ol-peer-caret style="left:${at.x + scrollX}px;top:${at.top + scrollY}px;height:${at.h}px;background:${color}"><div class="pflag" style="background:${color};color:${inkOn(color)}">${esc(p.name)}</div></div>`);
  return out.join('');
}

/** drawn: it takes room on the page (not on a slide hidden by the one-slide canvas) */
const shown = (el: Element): boolean => el.getClientRects().length > 0;

export function selectPaths(paths: Path[]): void {
  selected = paths.map(liveAt).filter((e): e is Element => !!e && inTheme(e));
  if (revealSlideOf(selected[0] ?? null)) afterReveal();
  report();
  draw();
}

/** another slide is shown now: what belonged to the one before goes, the editor learns the new layout */
function afterReveal(): void {
  hoverEl = null;
  requestAnimationFrame(() => { sendLayout(); draw(); });
}

/** Ctrl+A: every object of the slide (of the selection's slide, else the one shown) */
export function selectAllOnSlide(): void {
  if (editing || state.kind === 'page') return;
  const s = selected[0]?.isConnected ? slideOf(selected[0]) : visibleSlideEl();
  if (s) { selected = objectsOn(s); report(); draw(); }
}

/** the selection, for the arrangement commands (arrange.ts) */
export function selection(): Element[] { return selected.filter(e => e.isConnected); }
export function setSelection(els: Element[]): void { selected = els; report(); draw(); }

/** Use the current canvas selection, also when host shortcuts arrive before its selection reply. */
export function removeSelected(): void {
  if (editing || isCropping() || isNodeEditing()) return;
  const free = selected.filter(s => !isLocked(s));
  const paths = free.map(pathOf).filter((p): p is Path => !!p);
  if (!paths.length) return;
  const refit = refitGroups(free, new Set(free));
  // (their connectors go with them: connect.ts)
  for (const c of connectorsOf(free)) if (!paths.some(p => p.join() === c.join())) paths.push(c);
  selected = selected.filter(isLocked);
  report();
  commit([...refit, { t: 'remove', paths }]);
}

/**
 * The lasso's Convert, on the selected strokes: `shapes` straightens each into the shape it was meant
 * to be (those that are none stay); `notes` / `formula` sends their lines to the editor, which has
 * them read and answers with what to type (inkTyped).
 */
export function inkConvert(as: 'shapes' | 'notes' | 'formula'): void {
  const strokes = selected.filter(el => el.isConnected && kindOf(el) === 'ink' && !isLocked(el));
  if (!strokes.length) return;
  if (as === 'shapes') {
    const ops = strokes.map(el => straightened(el, scale)).filter((o): o is HtmlOp => !!o);
    if (ops.length) commit(ops, { select: 'keep' });
    post({ ol: 'inkConverted', as, count: ops.length, of: strokes.length });
    return;
  }
  const hw = handwriting(strokes);
  if (!hw) return;
  const r = (n: number) => Math.round(n * 10) / 10;
  post({ ol: 'inkRead', as, lines: hw.lines.map(l => l.map(([x, y]) => [r(x), r(y)] as [number, number])), rect: { x: hw.box.x - scrollX, y: hw.box.y - scrollY, w: hw.box.w, h: hw.box.h } });
}

/** what the editor had the handwriting read as: the selected strokes give way to it — a text box or a formula where they were, selected */
export function inkTyped(text: string, as: 'notes' | 'formula'): void {
  const strokes = selected.filter(el => el.isConnected && kindOf(el) === 'ink' && !isLocked(el));
  const hw = handwriting(strokes);
  const slide = strokes.length ? slideOf(strokes[0]) : null;
  const parent = slide ?? (state.kind === 'page' ? document.body : null);
  const paths = strokes.map(pathOf).filter((p): p is Path => !!p);
  const pp = parent && (parent === document.body ? [] as Path : pathOf(parent));
  if (!hw || !parent || !pp || !paths.length || !text.trim()) return;
  // in the slide's own px
  const [x0, y0] = slide ? slidePoint(slide, hw.box.x, hw.box.y) : [hw.box.x, hw.box.y];
  const [x1, y1] = slide ? slidePoint(slide, hw.box.x + hw.box.w, hw.box.y + hw.box.h) : [hw.box.x + hw.box.w, hw.box.y + hw.box.h];
  const k = hw.box.w ? (x1 - x0) / hw.box.w : 1;
  const html = typedHtml(text.trim(), as, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, letterHeight(hw.lines) * k, hw.color);
  // where the last of the strokes on the slide itself was, the strokes before it gone
  const own = paths.filter(p => p.length === pp.length + 1 && pp.every((v, i) => p[i] === v)).map(p => p[p.length - 1]);
  const index = own.length ? Math.max(...own) + 1 : parent.children.length;
  const at = index - own.filter(i => i < index).length;
  commit([{ t: 'remove', paths }, { t: 'insert', parent: pp, index, html }], { select: [[...pp, at]] });
}

/** after a new version of the text: the selection found again, the frame redrawn */
export function afterSource(): void {
  inkArrived();
  if (themeView) { markLayout(); layoutPlaced(); }
  if (tool === 'lasso') postSlideColors();
  selected = selected.map(e => (e.isConnected ? e : null)).filter((e): e is Element => !!e && !!pathOf(e));
  if (editing && !editing.isConnected) {
    // A coauthor removed the object while it held a local draft. Preserve that
    // draft explicitly rather than leave a detached editor or silently lose it.
    const html = cleanHtml(editing);
    if (html.trim()) post({ ol: 'recoveredText', html, reason: 'The text box was removed while you were editing it.' });
    if (editTimer) { clearTimeout(editTimer); editTimer = null; }
    editing = null; guard.editing = null;
    post({ ol: 'textPending', on: false });
    post({ ol: 'editing', path: null });
  }
  stepsChanged();
  styleAuthors();
  report();
  draw();
  nodesAfterSource();
  tablesAfterSource();
}

/**
 * The keys typed between drawing a text box and its retyping starting — the box has to go through
 * the text and come back first —, typed into the frame or passed on by the editor (typeKeys): typed
 * into the new box once it is retyped, in the order they came.
 */
let drawAhead: KeyPress[] | null = null;
let drawAheadTimer: ReturnType<typeof setTimeout> | null = null;
let drawInput: HTMLTextAreaElement | null = null;
let drawComposing = false;
let drawEdit: { path: Path; selectAll: boolean; math: boolean } | null = null;
function clearDrawInput(): void {
  drawInput?.remove(); drawInput = null; drawComposing = false; drawEdit = null;
}
function rememberDrawKeys(keys: KeyPress[]): void {
  if (!drawAhead) return;
  drawAhead.push(...keys);
  post({ ol: 'textPending', on: true, html: bufferedTextHtml(drawAhead) });
}
function drawInputExpired(force = false): void {
  if (!drawAhead) return;
  if (drawComposing && !force) { drawAheadTimer = setTimeout(drawInputExpired, 500); return; }
  const html = bufferedTextHtml(drawComposing && drawInput?.value ? [...drawAhead, { key: '', text: drawInput.value }] : drawAhead);
  if (html) post({ ol: 'recoveredText', html, reason: 'The new text box could not finish opening. Your text was kept here.' });
  post({ ol: 'textPending', on: false });
  drawAhead = null; drawAheadTimer = null; clearDrawInput();
}
function expectNewText(): void {
  if (drawAhead?.length || drawComposing) drawInputExpired(true);
  drawAhead = [];
  clearDrawInput();
  if (drawAheadTimer) clearTimeout(drawAheadTimer);
  drawAheadTimer = setTimeout(drawInputExpired, 4000);
  // Pointer handling suppresses the browser's normal focus change. Keep the
  // whole initial keystroke stream in this frame before the asynchronous draw
  // reply creates the editable box; otherwise its first letter can reach a
  // toolbar shortcut in the parent and later letters can overtake queued ones.
  // Unicode insertion and IME input have no printable keydown. A real editable
  // receiver keeps those events available while the new object travels to the host.
  const input = document.createElement('textarea');
  input.setAttribute('aria-label', 'New text box');
  input.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
  input.addEventListener('beforeinput', event => {
    if (!drawAhead || drawComposing || !event.data || !event.inputType.startsWith('insert')) return;
    event.preventDefault(); rememberDrawKeys([{ key: '', text: event.data }]);
  });
  input.addEventListener('paste', event => {
    if (!drawAhead) return;
    const pasted = event.clipboardData?.getData('text/plain');
    if (pasted === undefined) return;
    event.preventDefault(); event.stopPropagation(); rememberDrawKeys([{ key: '', text: pasted }]);
  });
  input.addEventListener('compositionstart', () => { drawComposing = true; });
  input.addEventListener('input', () => {
    if (drawComposing && drawAhead) post({ ol: 'textPending', on: true, html: bufferedTextHtml([...drawAhead, { key: '', text: input.value }]) });
  });
  input.addEventListener('compositionend', event => {
    drawComposing = false;
    if (drawAhead && event.data) rememberDrawKeys([{ key: '', text: event.data }]);
    input.value = '';
    const pending = drawEdit;
    if (pending) editTextAt(pending.path, pending.selectAll, pending.math);
  });
  drawInput = input; root.append(input); input.focus({ preventScroll: true });
}

export function editTextAt(path: Path, selectAll = false, math = false): void {
  if (drawInput && drawComposing) { drawEdit = { path, selectAll, math }; return; }
  const el = liveAt(path);
  if (!el) return;
  if (revealSlideOf(el)) afterReveal();
  selected = [el];
  report();
  if (canType(el)) beginText(el as HTMLElement, null, selectAll && !math, math);
  // keys typed while the new box was on its way (runtime drawAhead)
  if (drawAhead && editing === el) {
    const keys = drawAhead;
    drawAhead = null;
    clearDrawInput();
    if (drawAheadTimer) { clearTimeout(drawAheadTimer); drawAheadTimer = null; }
    if (keys.length) typeKeysHere(keys, stopText);
  }
  draw();
}

/* ------------------------------------------------------------------ formulas (runtime/mathedit.ts) */

export function mathShown(id: number, keep?: boolean): void { shownChip(id, !!keep); sendCaret(); }
export function mathSet(id: number, tex: string): void { void setChip(id, tex).then(() => { if (editing) scheduleCommit(); }); }
export function mathDisplay(id: number): void { displayChip(id); }
/** the formula left last: text typed after it waits for the caret to be beside it */
let leaving: Promise<unknown> = Promise.resolve();
chipHooks.stop = () => stopText();
export function typeKeys(keys: KeyPress[]): void {
  // a text box is on its way: the keys wait for it
  if (drawAhead && !editing) { rememberDrawKeys(keys); return; }
  if (holdIfLeaving(keys)) return;
  void leaving.then(() => { if (editing && keys.length) { editing.focus({ preventScroll: true }); typeKeysHere(keys, stopText); } });
}
export function mathDone(id: number, tex: string, dir: 'forward' | 'backward' | null, putBack?: string, keys?: KeyPress[]): void {
  const chip = openChipEl();
  // A delayed answer belongs to its original formula, never whichever empty
  // text box happens to be editing when this message reaches the frame.
  const el = chip && Number(chip.dataset.olChip) === id && editing?.contains(chip) ? editing : null;
  leaving = doneChip(id, tex, dir, el, putBack, keys).then(kept => {
    if (!el || editing !== el) return;
    // the formula emptied and nothing else left in its box: the box goes too (as an empty formula in LyX)
    if (!kept && !cleanHtml(el).replace(/<[^>]*>|&nbsp;|\s/g, '')) {
      const path = pathOf(el);
      stopText();
      if (path) { selected = []; report(); commit([{ t: 'remove', paths: [path] }]); }
      return;
    }
    scheduleCommit();
    draw();
  });
}
export function insertMath(display: boolean): void { if (editing) insertChip(editing, display); }
/** a citation or reference at the caret of the text being retyped (the toolbar's pickers) */
export function insertRef(src: string): void { if (!editing) return; editing.focus({ preventScroll: true }); insertRefChip(editing, src); scheduleCommit(); }

/** a formatting command on the text being retyped (bold, foreColor, fontName …; fontSize: a span with that size, a CSS length) */
export function exec(command: string, value?: string): void {
  if (!editing) return;
  editing.focus();
  // (a table's cell: the alignment is the cell's — table.ts)
  if (cellExec(command)) return;
  if (command === 'inlineStep') { if (setInlineStep(editing, getSelection(), Number(value))) scheduleCommit(); return; }
  // a link keeps the formulas in its words, and one under the caret gets the new address (linkwords.ts)
  if (command === 'createLink' && value && linkSelection(editing, value)) { scheduleCommit(); return; }
  else if (command === 'fontSize' && value) styleRun('font-size', value);
  // a typographic property on the selected words (Text ▸ Typography): "property:value"
  else if (command === 'style' && value && TYPOGRAPHY.has(value.slice(0, value.indexOf(':')))) styleRun(value.slice(0, value.indexOf(':')), value.slice(value.indexOf(':') + 1));
  else if (command === 'lineHeight' && value) { editing.style.setProperty('line-height', value); scheduleCommit(); return; }
  else if (command === 'superscript' || command === 'subscript') {
    // as elements, not styles: <sup> / <sub> are smaller as well as raised — the span with vertical-align
    // the browser writes otherwise keeps the letters' size (and is no superscript to a screen reader)
    try { document.execCommand('styleWithCSS', false, 'false'); } catch { /* old browsers */ }
    document.execCommand(command);
    try { document.execCommand('styleWithCSS', false, 'true'); } catch { /* old browsers */ }
  }
  else {
    const listCommand = command === 'insertUnorderedList' || command === 'insertOrderedList';
    // items whose bullet Backspace took off (list-style-type: none): the list's button gives it back
    if (listCommand && bulletBack(editing, command === 'insertUnorderedList' ? 'ul' : 'ol')) { scheduleCommit(); return; }
    const originalTag = editing.localName;
    // Firefox rejects a list inside a P/H1 editing host. A DIV is a valid block host;
    // the existing incremental commit records that source-tag conversion with the list.
    const promoted = listCommand && PHRASING_BOXES.has(originalTag);
    const originalStyle = editing.getAttribute('style');
    if (promoted) {
      const beforeStyle = editingTextStyle(editing);
      replaceTextHost('div');
      const carried = carryEditingTextStyle(editing!, beforeStyle);
      if (Object.keys(carried).length) promotedTextStyles.set(editing!, carried);
    }
    document.execCommand(command, false, value);
    // A changed innerHTML alone is not success: native commands can normalize inline
    // markup without making a list. Without a real list, restore the original host.
    if (promoted && !editing!.querySelector('ul, ol')) {
      promotedTextStyles.delete(editing!);
      replaceTextHost(originalTag);
      if (originalStyle === null) editing!.removeAttribute('style');
      else editing!.setAttribute('style', originalStyle);
    }
  }
  scheduleCommit();
}

/** the items at the caret or in the selection that are in a `tag` list but show no bullet get it back; true if any did */
function bulletBack(root: HTMLElement, tag: 'ul' | 'ol'): boolean {
  const sel = getSelection();
  if (!sel?.rangeCount) return false;
  const range = sel.getRangeAt(0);
  const items = range.collapsed ? [textListItem(root, sel.anchorNode)] : Array.from(root.querySelectorAll('li')).filter(li => range.intersectsNode(li));
  const bare = items.filter((li): li is HTMLLIElement => li?.style.listStyleType === 'none' && li.parentElement?.localName === tag);
  for (const li of bare) { li.style.removeProperty('list-style-type'); if (!li.getAttribute('style')) li.removeAttribute('style'); }
  return bare.length > 0;
}

/** Keep the editor/source pairing and listeners when a list needs a block-capable host. */
function replaceTextHost(tag: string): void {
  const old = editing!;
  const src = srcOf.get(old);
  old.removeEventListener('input', onTextInput);
  old.removeEventListener('beforeinput', onBeforeInput);
  old.removeEventListener('paste', pastePlain);
  const next = replaceEditingHost(old, tag);
  if (src) link(next, src);
  editing = next;
  guard.editing = next;
  selected = selected.map(el => el === old ? next : el);
  if (rotating === old) rotating = next;
  if (hoverEl === old) hoverEl = next;
  next.addEventListener('input', onTextInput);
  next.addEventListener('beforeinput', onBeforeInput);
  next.addEventListener('paste', pastePlain);
}

/** the selected part of the text being retyped wrapped in a span with one style (inner ones of that style dropped) */
const TYPOGRAPHY = new Set(['font-weight', 'font-stretch', 'letter-spacing', 'font-variant-caps', 'font-variant-numeric', 'font-variant-ligatures']);
function styleRun(prop: string, value: string): void {
  const sel = getSelection();
  if (!editing || !sel || !sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  if (range.collapsed || !editing.contains(range.commonAncestorContainer)) { editing.style.setProperty(prop, value); return; }
  const span = document.createElement('span');
  span.style.setProperty(prop, value);
  span.appendChild(range.extractContents());
  for (const d of Array.from(span.querySelectorAll<HTMLElement>('[style]'))) {
    d.style.removeProperty(prop);
    if (!d.getAttribute('style')) d.removeAttribute('style');
    if (d.localName === 'span' && !d.attributes.length) d.replaceWith(...Array.from(d.childNodes));
  }
  range.insertNode(span);
  sel.removeAllRanges();
  const r = document.createRange();
  r.selectNodeContents(span);
  sel.addRange(r);
}

/* ------------------------------------------------------------------ what can be done with an element */

export function cs(el: Element): CSSStyleDeclaration { return getComputedStyle(el); }

/** its text can be retyped in place: only text and simple text markup inside */
export function isTextual(el: Element): boolean {
  if (REPLACED.has(el.localName) || el.classList.contains('slide') || el === document.body) return false;
  const src = srcOf.get(el);
  if (!src || isGroup(el)) return false;
  if (!(src.textContent ?? '').trim()) return false;
  for (const d of Array.from(src.querySelectorAll('*'))) if (!TEXT_TAGS.has(d.localName)) return false;
  return TEXT_TAGS.has(src.localName);
}

/** text can be typed into it: a text box, or a shape with nothing but text in it (an empty one too) */
export function canType(el: Element): boolean {
  // (a list of references is made by the runtime from the citations: cite.ts; a picture placeholder takes a picture)
  if (el.classList.contains('ol-bibliography') || isPicturePh(el)) return false;
  if (isTextual(el)) return true;
  if (!(el instanceof HTMLElement) || REPLACED.has(el.localName) || el.classList.contains('slide') || el === document.body || el.classList.contains('ol-crop')) return false;
  const src = srcOf.get(el);
  if (!src || src.children.length || !TEXT_TAGS.has(src.localName)) return false;
  return !!slideOf(el) || el.offsetHeight > 0;
}

/**
 * A group: what Group makes (`.ol-group`), or any box holding nothing but positioned objects — it is
 * selected, moved and resized as one; Ctrl / ⌘ + click or a double click reaches its objects.
 */
export function isGroup(el: Element): boolean {
  if (!(el instanceof HTMLElement) || REPLACED.has(el.localName) || el.classList.contains('slide') || el === document.body || el.classList.contains('ol-crop')) return false;
  if (el.classList.contains('ol-group')) return true;
  const src = srcOf.get(el);
  if (!src || src.children.length < 2 || Array.from(src.childNodes).some(n => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim())) return false;
  const kids = Array.from(el.children).filter(k => srcOf.has(k));
  return kids.length > 1 && kids.every(k => { const p = cs(k).position; return p === 'absolute' || p === 'fixed'; });
}

/** a group's objects, positioned in it (those of the groups in it too, with `deep`) */
export function membersOf(g: Element, deep = false): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const k of Array.from(g.children)) {
    if (!srcOf.has(k) || isForeign(k)) continue;
    const p = cs(k).position;
    if (p !== 'absolute' && p !== 'fixed') continue;
    out.push(k as HTMLElement);
    if (deep && isGroup(k)) out.push(...membersOf(k, true));
  }
  return out;
}

/** the group an object is in (null: it is on the slide itself) */
export function groupOf(el: Element): HTMLElement | null {
  const p = el.parentElement;
  return p && isGroup(p) ? p : null;
}

/** an element inside an inline SVG (moved by a translate, painted by its attributes) */
export function isSvgPart(el: Element): el is SVGGraphicsElement {
  return el instanceof SVGElement && el.localName !== 'svg' && !!(el as SVGGraphicsElement).ownerSVGElement && srcOf.has(el);
}

export function isLocked(el: Element): boolean { return el.hasAttribute('data-ol-locked'); }

export function movable(el: Element): boolean {
  if (isSvgPart(el)) return SVG_SHAPES.has(el.localName);
  // (a connector goes where its objects are: connect.ts)
  if (el.hasAttribute('data-ol-connector')) return false;
  if (inGroupLayout(el)) return false;
  const p = cs(el).position;
  if (p === 'absolute' || p === 'fixed' || p === 'relative') return true;
  return state.kind !== 'page' && !!slideOf(el) && el !== slideOf(el);
}

/** Flow items can be selected and resized, but their container owns their positions. */
function inGroupLayout(el: Element): boolean {
  const parent = el.parentElement;
  return !!parent && parent.classList.contains('ol-group') && cs(parent).display === 'flex' && ['static', 'relative'].includes(cs(el).position);
}

export function fixedHeight(el: Element): boolean {
  if (REPLACED.has(el.localName) || el.classList.contains('ol-crop')) return true;
  const src = srcOf.get(el);
  const height = /(?:^|;)\s*height\s*:([^;]*)/i.exec(src?.getAttribute('style') ?? '')?.[1].trim();
  if (height && !/^auto(?:\s*!important)?$/i.test(height)) return true;
  return !(el.textContent ?? '').trim();
}

/** the one straight line an SVG of ours is (two ends to drag) */
export function lineOf(el: Element): SVGLineElement | null {
  if (el.localName !== 'svg') return null;
  const shapes = Array.from(el.querySelectorAll('line, polyline, polygon, path, rect, circle, ellipse, text')).filter(s => !s.closest('defs, marker, symbol'));
  return shapes.length === 1 && shapes[0].localName === 'line' ? shapes[0] as SVGLineElement : null;
}

/** an SVG drawn with the pen: Draw's ink (an outline, filled), or open paths only, no fill */
export function isStrokeArt(el: Element): boolean {
  if (el.localName !== 'svg') return false;
  if (el.classList.contains('ol-ink')) return true;
  const shapes = Array.from(el.querySelectorAll('path, polyline')).filter(s => !s.closest('defs, marker, symbol'));
  return shapes.length > 0 && shapes.length === el.querySelectorAll('path, polyline, polygon, rect, circle, ellipse, line, text').length && shapes.every(s => (s.getAttribute('fill') ?? cs(s).fill) === 'none');
}

export function kindOf(el: Element): ObjKind {
  if (el.localName === 'img' || (el.classList.contains('ol-crop') && el.querySelector('img'))) return 'image';
  if (el.localName === 'table') return 'table';
  if (isSvgPart(el)) return 'svgpart';
  if (el.localName === 'svg' && el.classList.contains('ol-ink')) return 'ink';
  if (el.localName === 'svg') return lineOf(el) || isStrokeArt(el) ? 'line' : 'svg';
  if (REPLACED.has(el.localName)) return 'other';
  if (isGroup(el)) return 'group';
  const c = cs(el);
  const painted = c.backgroundColor !== 'rgba(0, 0, 0, 0)' || c.backgroundImage !== 'none' || (c.borderTopStyle !== 'none' && parseFloat(c.borderTopWidth) > 0);
  const src = srcOf.get(el);
  // A text box can contain inline TeX without becoming a Formula object. Only classify it as a
  // formula when removing the complete math expressions leaves no ordinary text behind.
  const sourceText = src?.textContent ?? '';
  const withoutMath = sourceText
    .replace(/\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$\$[\s\S]*?\$\$|\$(?:\\.|[^$])+\$/g, '')
    .replace(/\\begin\{[^}]+\}[\s\S]*?\\end\{[^}]+\}/g, '')
    .trim();
  if (src && !withoutMath && /\\\[|\\\(|\$\$|\$[^$]+\$|\\begin\{/.test(sourceText) && !painted && isTextual(el)) return 'formula';
  if (isTextual(el)) return painted ? 'shape' : 'text';
  if (canType(el)) return 'shape';
  if (src && src.children.length) return 'group';
  return 'other';
}

/** degrees clockwise of the CSS `rotate` property */
export function angleOf(el: Element): number {
  const v = cs(el).rotate;
  if (!v || v === 'none') return 0;
  const m = /(-?[\d.]+)(deg|rad|turn|grad)?/.exec(v);
  if (!m) return 0;
  const n = Number(m[1]);
  return m[2] === 'rad' ? n * 180 / Math.PI : m[2] === 'turn' ? n * 360 : m[2] === 'grad' ? n * 0.9 : n;
}

function flipsOf(el: Element): { x: boolean; y: boolean } {
  const v = cs(el).scale;
  if (!v || v === 'none') return { x: false, y: false };
  const [a, b] = v.split(/\s+/).map(Number);
  return { x: a < 0, y: (b ?? a) < 0 };
}

/** an object's own box: its centre (document px), its size before rotation, its angle */
export interface Box { cx: number; cy: number; w: number; h: number; a: number }

export function boxOf(el: Element): Box {
  if (isSvgPart(el)) { const p = partBox(el); if (p) return p.box; }
  const r = docRect(el);
  const a = el instanceof HTMLElement || el.localName === 'svg' ? angleOf(el) : 0;
  if (!a) return { cx: r.x + r.w / 2, cy: r.y + r.h / 2, w: r.w, h: r.h, a: 0 };
  const he = el as HTMLElement;
  const w = he.offsetWidth ?? el.clientWidth, h = he.offsetHeight ?? el.clientHeight;
  return { cx: r.x + r.w / 2, cy: r.y + r.h / 2, w: w || r.w, h: h || r.h, a };
}

/** Selection ink includes list markers; manipulation handles keep the source element's true CSS box. */
function selectionBoxOf(el: Element): Box {
  return listInkBox(el, boxOf(el));
}

/* ------------------------------------------------------------------ a part of a drawing: its own transform */

/**
 * A part's transform as translate(p) rotate(a) scale(sx sy) translate(−c), as Inkscape and the
 * favicon's letters write it: c the centre of its own box (getBBox, before the transform), p where
 * that centre lands in its parent's units, a in radians. A transform with a skew has none.
 */
export interface PartForm { p: [number, number]; a: number; sx: number; sy: number; c: [number, number] }

/** a matrix as turn × scale (sy < 0: mirrored), or null when it skews */
function turnScale(m: { a: number; b: number; c: number; d: number }): { a: number; sx: number; sy: number } | null {
  const sx = Math.hypot(m.a, m.b);
  if (!sx) return null;
  const a = Math.atan2(m.b, m.a), sy = (m.a * m.d - m.b * m.c) / sx;
  if (!sy || Math.hypot(m.c + Math.sin(a) * sy, m.d - Math.cos(a) * sy) > 1e-3 * Math.abs(sy)) return null;
  return { a, sx, sy };
}

function partForm(el: SVGGraphicsElement): PartForm | null {
  let bb: DOMRect;
  try { bb = el.getBBox(); } catch { return null; }
  const t = el.transform?.baseVal.consolidate();
  const m = t ? t.matrix : new DOMMatrix();
  const ts = turnScale(m);
  if (!ts) return null;
  const c: [number, number] = [bb.x + bb.width / 2, bb.y + bb.height / 2];
  return { p: [m.a * c[0] + m.c * c[1] + m.e, m.b * c[0] + m.d * c[1] + m.f], c, ...ts };
}

/** the part's parent's units → document px */
function parentToDoc(el: Element): DOMMatrix | null {
  const m = (el.parentNode as SVGGraphicsElement | null)?.getScreenCTM?.();
  return m ? new DOMMatrix().translate(scrollX, scrollY).multiply(DOMMatrix.fromMatrix(m)) : null;
}

/** a part of a drawing as a box of its own on the page (turned with it), and what makes it: null when it cannot be resized and turned so */
export function partBox(el: Element): { box: Box; form: PartForm; P: DOMMatrix } | null {
  if (!isSvgPart(el) || !SVG_SHAPES.has(el.localName) || el.localName === 'tspan') return null;
  const form = partForm(el);
  const P = form && parentToDoc(el);
  if (!form || !P) return null;
  const T = new DOMMatrix([Math.cos(form.a) * form.sx, Math.sin(form.a) * form.sx, -Math.sin(form.a) * form.sy, Math.cos(form.a) * form.sy, 0, 0]);
  const L = turnScale(P.multiply(T));
  if (!L) return null;
  let bb: DOMRect;
  try { bb = el.getBBox(); } catch { return null; }
  // the box as it is seen: with half the outline outside the shape's geometry (Inkscape's visual box)
  const c = cs(el), sw = el.localName !== 'g' && c.stroke && c.stroke !== 'none' ? parseFloat(c.strokeWidth) || 0 : 0;
  const ctr = P.transformPoint(new DOMPoint(form.p[0], form.p[1]));
  return { box: { cx: ctr.x, cy: ctr.y, w: L.sx * (bb.width + sw), h: Math.abs(L.sy) * (bb.height + sw), a: L.a * 180 / Math.PI }, form, P };
}

const fix = (n: number, k: number) => String(Math.round(n * 10 ** k) / 10 ** k || 0);
const sig = (n: number) => String(Number(n.toPrecision(5)));

/** a part's form as its transform attribute (null: none needed) */
export function formText(f: PartForm): string | null {
  const turned = Math.abs(f.a) >= 1e-5, scaled = Math.abs(f.sx - 1) >= 1e-6 || Math.abs(f.sy - 1) >= 1e-6;
  if (!turned && !scaled) {
    const tx = f.p[0] - f.c[0], ty = f.p[1] - f.c[1];
    return Math.abs(tx) < 5e-4 && Math.abs(ty) < 5e-4 ? null : `translate(${fix(tx, 3)} ${fix(ty, 3)})`;
  }
  const out = [`translate(${fix(f.p[0], 3)} ${fix(f.p[1], 3)})`];
  if (turned) out.push(`rotate(${fix(f.a * 180 / Math.PI, 2)})`);
  if (scaled) out.push(Math.abs(f.sx - f.sy) < 1e-9 ? `scale(${sig(f.sx)})` : `scale(${sig(f.sx)} ${sig(f.sy)})`);
  if (Math.abs(f.c[0]) >= 5e-4 || Math.abs(f.c[1]) >= 5e-4) out.push(`translate(${fix(-f.c[0], 3)} ${fix(-f.c[1], 3)})`);
  return out.join(' ');
}

function setForm(el: Element, f: PartForm): void {
  const t = formText(f);
  if (t) el.setAttribute('transform', t); else el.removeAttribute('transform');
}

/** the edit turning a part of a drawing by `deg` (clockwise on the page) about its centre, or null */
export function turnPartOp(el: Element, deg: number | 'reset'): HtmlOp | null {
  const pb = partBox(el), path = pathOf(el);
  if (!pb || !path) return null;
  const flip = pb.P.a * pb.P.d - pb.P.b * pb.P.c < 0 ? -1 : 1;
  const f = { ...pb.form, a: deg === 'reset' ? 0 : pb.form.a + flip * deg * Math.PI / 180 };
  return { t: 'attr', path, name: 'transform', value: formText(f) };
}

const rot = (x: number, y: number, deg: number): [number, number] => {
  const t = deg * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
  return [x * c - y * s, x * s + y * c];
};

/**
 * A drawing's empty area — its <svg> box where none of its shapes is painted, nor a few px around
 * (a thin line is still easy to take) — is nothing to a click: the selection goes, as beside the slide
 * (Inkscape's). A drawing with a background or a border of its own is its box. `x`, `y`: client px.
 */
function blankOfDrawing(t: Element, x: number, y: number): boolean {
  if (!(t instanceof SVGSVGElement) || !srcOf.has(t)) return false;
  const c = cs(t);
  if (c.backgroundColor !== 'rgba(0, 0, 0, 0)' || c.backgroundImage !== 'none' || parseFloat(c.borderTopWidth) > 0 || c.boxShadow !== 'none') return false;
  const r = 5 / scale, q = r * Math.SQRT1_2;
  for (const [dx, dy] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r], [q, q], [-q, q], [q, -q], [-q, -q]]) {
    // (what is painted inside it comes before it)
    for (const h of document.elementsFromPoint(x + dx, y + dy)) { if (h === t) break; if (t.contains(h)) return false; }
  }
  return true;
}

/**
 * The SVG editor's drawing (svgSource.ts SVG_FILE_ROOT) is the page, as Inkscape's canvas is: what a
 * click takes is the object in it, in its layer (Inkscape's layers are no objects), never the drawing.
 */
function svgFileOf(el: Element): Element | null { return el.closest('svg[data-ol-svgfile]'); }
const isLayer = (el: Element | null): boolean => el?.localName === 'g' && el.getAttribute('inkscape:groupmode') === 'layer';
const layerLocked = (el: Element): boolean => isLocked(el) || el.getAttribute('sodipodi:insensitive') === 'true';
function fileObject(el: Element, root: Element): Element | null {
  for (let e: Element | null = el; e && e !== root; e = e.parentElement) {
    const p = e.parentElement;
    if (!isLayer(e) && (p === root || isLayer(p))) {
      for (let l = p; l && l !== root; l = l.parentElement) if (layerLocked(l)) return null;
      return srcOf.has(e) && SVG_SHAPES.has(e.localName) && e.localName !== 'tspan' ? e : null;
    }
  }
  return null;
}
/**
 * The theme view (the editor's Edit theme, Google Slides' theme builder): the objects on every slide
 * (the editor's deckmaster.ts, `data-ol-master` on a slide's object) are the canvas; the slide's own
 * are dimmed and let the pointer through — a click, a marquee, Ctrl+A, the Objects pane take none of
 * them. What is added, changed and deleted there the editor puts on every slide. The layout's objects
 * (deckmaster layoutGroups: a slide's title placed by the stylesheet, a box in the same place on several
 * slides — PowerPoint's master placeholders) are taken too, outlined: moved and resized there, the
 * editor changes all of their kind; their words are their slide's, not typed there.
 */
let themeView = false;
let themeCss: HTMLStyleElement | null = null;
/** the layout's objects (paths of the text the editor last said, LAYOUT_ATTR on them while shown) */
let layoutPaths: Path[] = [];
const LAYOUT_ATTR = 'data-ol-layout-obj';
export function setThemeView(on: boolean, layout?: Path[]): void {
  themeView = on;
  if (layout || !on) layoutPaths = on ? layout ?? [] : [];
  if (on && !themeCss) {
    themeCss = document.createElement('style');
    themeCss.setAttribute('data-ol-runtime', '');
    themeCss.textContent = `html[data-ol-theme-view] .slide > :not([data-ol-master]):not([data-ol-runtime]):not([${LAYOUT_ATTR}]) { opacity: .14 !important; filter: grayscale(1) !important; pointer-events: none !important; }
html[data-ol-theme-view] .slide > [${LAYOUT_ATTR}] { outline: 1.5px dashed rgba(26, 115, 232, .7) !important; outline-offset: 2px; }`;
    (document.head ?? document.documentElement).appendChild(themeCss);
  }
  document.documentElement.toggleAttribute('data-ol-theme-view', on);
  markLayout();
  const kept = selected.filter(inTheme);
  if (kept.length !== selected.length || (editing && !inTheme(editing))) { if (editing) stopText(); selected = kept; report(); }
  draw();
}
/** the layout's objects marked again (after a new version of the text, or of the paths) */
function markLayout(): void {
  for (const el of Array.from(document.querySelectorAll(`[${LAYOUT_ATTR}]`))) el.removeAttribute(LAYOUT_ATTR);
  if (!themeView) return;
  for (const p of layoutPaths) { const el = liveAt(p); if (el && slideOf(el) && el.parentElement === slideOf(el)) el.setAttribute(LAYOUT_ATTR, ''); }
}
/** a slide's object of the layout, in the theme view (or what is in one) */
function inLayout(el: Element): boolean {
  if (!themeView) return false;
  const s = slideOf(el);
  for (let e: Element | null = el; e && e !== s; e = e.parentElement) if (e.parentElement === s) return e.hasAttribute(LAYOUT_ATTR);
  return false;
}
/**
 * The layout's objects where their text puts them: a title moved in the theme view kept the place it
 * was dragged to in its own style (the page's, not its text's) while the editor wrote it into the
 * stylesheet's rule — that style left as the text has it, it follows the rule (and an undo).
 */
function layoutPlaced(): void {
  if (!themeView || drag) return;
  for (const el of Array.from(document.querySelectorAll(`[${LAYOUT_ATTR}]`))) {
    const src = srcOf.get(el), st = (el as HTMLElement).style;
    if (!src || !st || el === editing) continue;
    const want = (src as HTMLElement).style;
    for (const p of ['left', 'top', 'right', 'bottom', 'width', 'height', 'rotate']) {
      const v = want?.getPropertyValue(p) ?? '';
      if (st.getPropertyValue(p) === v) continue;
      if (v) st.setProperty(p, v, want.getPropertyPriority(p)); else st.removeProperty(p);
    }
    if (!el.getAttribute('style')) el.removeAttribute('style');
  }
}
/** what the theme view lets be taken: an object on every slide or of the layout, or what is in one (off the slides: anything) */
function inTheme(el: Element): boolean {
  if (!themeView) return true;
  const s = slideOf(el);
  if (!s) return true;
  for (let e: Element | null = el; e && e !== s; e = e.parentElement) if (e.parentElement === s) return (srcOf.get(e) ?? e).hasAttribute('data-ol-master') || e.hasAttribute(LAYOUT_ATTR);
  return false;
}

/** the objects of a slide (Ctrl+A, a marquee): those of the SVG editor's drawing, in its open layers */
export function objectsOn(slide: Element): Element[] {
  const out: Element[] = [];
  const take = (p: Element, file: boolean) => {
    for (const k of Array.from(p.children)) {
      if (!srcOf.has(k) || isForeign(k) || k.classList.contains('notes') || (!file && !inTheme(k))) continue;
      if (!file && k.hasAttribute('data-ol-svgfile')) take(k, true);
      else if (!file) out.push(k);
      else if (isLayer(k)) { if (!layerLocked(k) && cs(k).display !== 'none') take(k, true); }
      else if (SVG_SHAPES.has(k.localName) && k.localName !== 'tspan') out.push(k);
    }
  };
  take(slide, false);
  return out;
}

/** the object a pointer at `target` selects (see the header); `at`: where (client px) — a drawing's empty area is nothing there */
function objectFor(target: Element, deep: boolean, at?: { x: number; y: number }): Element | null {
  if (at && blankOfDrawing(target, at.x, at.y)) return null;
  const el = sourced(target);
  if (!el || el === document.body || el === document.documentElement || el.localName === 'head' || !inTheme(el)) return null;
  if (deep) return memberAt(el) ?? objectFor(target, false);
  // inside the selection's group: the child of that group
  const scope = selected.length === 1 ? selected[0].parentElement ?? (selected[0].parentNode as Element | null) : null;
  const file = svgFileOf(el);
  if (scope && scope.contains(el) && !scope.classList?.contains('slide') && scope !== document.body && !(file && (scope === file || isLayer(scope)))) {
    for (let e: Element | null = el; e; e = e.parentElement ?? (e.parentNode as Element | null)) if ((e.parentElement ?? e.parentNode) === scope) return e;
  }
  const slide = slideOf(el);
  if (slide) {
    if (el === slide) return null;
    if (file) return fileObject(el, file);
    for (let e: Element | null = el; e; e = e.parentElement) if (e.parentElement === slide) return sourced(e);
    return null;
  }
  // a web page: the innermost block (or picture)
  for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
    if (!srcOf.has(e)) continue;
    const d = cs(e).display;
    if (REPLACED.has(e.localName) || (d !== 'inline' && d !== 'contents')) return e;
  }
  return el;
}

/**
 * Ctrl / ⌘ + click: the object of a group under the pointer — the innermost group's, so it is moved
 * within its group straight away (Inkscape's Ctrl+click selects it, but a Ctrl+drag there only
 * moves along an axis) — or, outside groups, the part of a drawing. Ctrl+click on that object again:
 * the part of the drawing it is.
 */
function memberAt(el: Element): Element | null {
  let part: Element | null = null;
  for (let e: Element | null = el; e && e !== document.body && !e.classList?.contains('slide'); e = e.parentElement ?? (e.parentNode as Element | null)) {
    if (!srcOf.has(e)) continue;
    if (isSvgPart(e)) { part ??= e; continue; }
    if (groupOf(e)) return part && selected.length === 1 && selected[0] === e ? part : e;
  }
  return part;
}

/* ------------------------------------------------------------------ the selection as the editor sees it */

function label(el: Element): string {
  const t = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (t) return t.slice(0, 40);
  return el.localName === 'img' || el.classList.contains('ol-crop') ? 'Picture' : el.localName === 'svg' ? 'Drawing' : 'Shape';
}

/** the shape an SVG's paint is read from: the element itself, or the first shape in it */
function paintTarget(el: Element): Element {
  if (el.localName !== 'svg') return el;
  return Array.from(el.querySelectorAll('rect, circle, ellipse, polygon, path, polyline, line, text')).find(s => !s.closest('defs, marker, symbol, clipPath, mask')) ?? el;
}

const dashOf = (style: string, array: string): SelStyle['dash'] => {
  if (style === 'none') return 'none';
  if (style === 'dotted') return 'dotted';
  if (style === 'dashed') return 'dashed';
  if (array && array !== 'none') { const n = array.split(/[\s,]+/).map(parseFloat); return n[0] <= 2 ? 'dotted' : 'dashed'; }
  return 'solid';
};

/** CSS px of the slide per user unit of an SVG shape: its stroke widths are in user units, the toolbar's in points */
export function userScale(el: Element): number {
  // (the shapes the toolbar draws keep their outline's width however they are stretched: it is in CSS px)
  if ((el.getAttribute('vector-effect') ?? cs(el).getPropertyValue('vector-effect')) === 'non-scaling-stroke') return 1;
  const m = (el as SVGGraphicsElement).getScreenCTM?.();
  if (!m) return 1;
  const s = slideOf(el);
  const k = s && s.offsetWidth ? s.getBoundingClientRect().width / s.offsetWidth : 1;
  return Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) / k || 1;
}

const LENGTH_PX: Record<string, number> = { px: 1, pt: 4 / 3, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 };

/**
 * A length the element's own style attribute gives (the first of `props` it has), in CSS px — read
 * from the source because Chrome's computed border widths are snapped to device pixels (1 pt read
 * back as ¾ pt).
 */
export function declaredPx(el: Element, props: string[]): number | null {
  const style = srcOf.get(el)?.getAttribute('style') ?? '';
  for (const p of props) {
    const m = new RegExp(`(?:^|;)\\s*${p}\\s*:([^;]*)`, 'i').exec(style);
    const len = m && /(-?[\d.]+)(px|pt|pc|mm|cm|in)\b/i.exec(m[1]);
    if (len) return Number(len[1]) * LENGTH_PX[len[2].toLowerCase()];
  }
  return null;
}

function styleOf(el: Element): SelStyle {
  const c = cs(el);
  const fl = flipsOf(el);
  const svgish = el.localName === 'svg' || isSvgPart(el);
  let fill: string | null = null, stroke: string | null = null, strokeWidth = 0, dash: SelStyle['dash'] = 'none';
  let arrowStart = false, arrowEnd = false;
  if (svgish) {
    const t = paintTarget(el);
    const tc = cs(t);
    fill = tc.fill && tc.fill !== 'none' ? tc.fill : null;
    stroke = tc.stroke && tc.stroke !== 'none' ? tc.stroke : null;
    strokeWidth = stroke ? (parseFloat(tc.strokeWidth) || 1) * userScale(t) : 0;
    dash = stroke ? dashOf('solid', tc.strokeDasharray) : 'none';
    arrowStart = !!t.getAttribute('marker-start');
    arrowEnd = el.hasAttribute('data-ol-connector') ? connectorInfo(el).head : !!t.getAttribute('marker-end');
  } else {
    fill = c.backgroundColor !== 'rgba(0, 0, 0, 0)' ? c.backgroundColor : null;
    const bw = parseFloat(c.borderTopWidth) > 0 ? declaredPx(el, ['border-top-width', 'border-width', 'border-top', 'border']) ?? parseFloat(c.borderTopWidth) : 0;
    stroke = c.borderTopStyle !== 'none' && bw > 0 ? c.borderTopColor : null;
    strokeWidth = stroke ? bw : 0;
    dash = stroke ? dashOf(c.borderTopStyle, '') : 'none';
  }
  return {
    fontSize: c.fontSize, fontFamily: c.fontFamily, fontWeight: c.fontWeight, fontStyle: c.fontStyle, textDecoration: c.textDecorationLine,
    color: c.color, background: c.backgroundColor, textAlign: c.textAlign, borderRadius: c.borderTopLeftRadius, opacity: c.opacity,
    border: `${c.borderTopWidth} ${c.borderTopStyle} ${c.borderTopColor}`,
    fill, stroke, strokeWidth, dash, rotate: isSvgPart(el) ? Math.round((partBox(el)?.form.a ?? 0) * 1800 / Math.PI) / 10 : angleOf(el), flipX: fl.x, flipY: fl.y,
    shadow: c.boxShadow !== 'none' || (c.filter ?? '').includes('drop-shadow'), arrowStart, arrowEnd, lineHeight: c.lineHeight,
    fontStretch: c.fontStretch, letterSpacing: c.letterSpacing, fontVariantCaps: c.fontVariantCaps, fontVariantNumeric: c.fontVariantNumeric, fontVariantLigatures: c.fontVariantLigatures,
  };
}

function pictureSrc(el: Element): string | undefined {
  const img = el.localName === 'img' ? el : el.querySelector('img');
  const s = img ? srcOf.get(img) : null;
  return s?.getAttribute('src') ?? undefined;
}

function item(el: Element): SelItem | null {
  const path = pathOf(el);
  if (!path) return null;
  const s = slideOf(el);
  const kind = kindOf(el);
  return {
    path, tag: el.localName, label: label(el), rect: docRect(el), movable: movable(el), text: isTextual(el), fixedHeight: fixedHeight(el), style: styleOf(el),
    slide: s ? slides().indexOf(s) : -1,
    kind, locked: isLocked(el), cropped: el.classList.contains('ol-crop'), canText: canType(el),
    src: kind === 'image' ? pictureSrc(el) : undefined,
    ...((kind === 'text' || kind === 'formula') && state.kind !== 'page' && !inGroupLayout(el) ? {
      textBox: (el as HTMLElement).style.width === 'max-content' ? (el.getAttribute(TEXT_ANCHOR) || 'left') as TextAnchor : 'fixed' as const,
      ...(looseBox(el, kind) ? { loose: true } : {}),
    } : {}),
    list: listOf(el),
    ...(state.kind !== 'page' && boxInSlide(el) ? { box: boxInSlide(el)! } : {}),
    ...(phRole(el) ? { ph: { role: phRole(el)!, empty: isEmptyPh(el) } } : {}),
    ...(masterKey(el) ? { master: masterKey(el)! } : {}),
    ...(el.hasAttribute('data-ol-qr') ? { qr: el.getAttribute('data-ol-qr')! } : {}),
    ...(el.hasAttribute('data-ol-connector') ? { connector: connectorInfo(el) } : {}),
    ...(kind === 'group' ? { layout: groupLayoutOf(el, cs(el)) ?? { direction: 'free', gap: 24, align: 'center', equal: false } } : {}),
    ...(kind === 'table' ? { table: tableInfo(el) ?? undefined } : {}),
  };
}

/** a box's padding and border (client px across and down) */
function boxEdges(el: Element, k: number): { l: number; r: number; t: number; b: number } {
  const c = cs(el), n = (v: string) => parseFloat(v) || 0;
  return { l: (n(c.paddingLeft) + n(c.borderLeftWidth)) * k, r: (n(c.paddingRight) + n(c.borderRightWidth)) * k, t: (n(c.paddingTop) + n(c.borderTopWidth)) * k, b: (n(c.paddingBottom) + n(c.borderBottomWidth)) * k };
}

/**
 * A text box or a formula bigger than what it shows: a formula in a box as wide as a line of text, a
 * line of text in a wider box, a box given a height of its own (the quick menu's Fit). Wrapped text
 * fills its width anyway; a layout's placeholders keep the layout's size.
 */
function looseBox(el: Element, kind: ObjKind): boolean {
  if (!(el instanceof HTMLElement) || isLocked(el) || phRole(el) || !movable(el)) return false;
  const c = contentRect(el);
  if (!c) return false;
  const k = docScale(el), r = el.getBoundingClientRect(), e = boxEdges(el, k);
  const slackX = r.width - e.l - e.r - c.width, slackY = r.height - e.t - e.b - c.height;
  const room = (kind === 'formula' ? 6 : 24) * k;
  return (slackX > room && (kind === 'formula' || textLineCount(el) <= 1)) || (fixedHeight(el) && slackY > room);
}

const px2 = (v: number) => `${Math.round(v * 100) / 100}px`;

/**
 * The selected text boxes and formulas fitted to what they show (the quick menu's Fit): a formula or
 * a line of text gets its content's width and keeps following it (auto width, anchored on the side it
 * is aligned to), wrapped text keeps its lines in a box as wide as its widest, a height of its own
 * goes — and what is in the box stays where it was on the slide.
 */
export function fitBoxes(): void {
  if (state.kind === 'page') return;
  stopText();
  const ops: HtmlOp[] = [];
  const fitted: Element[] = [];
  for (const el of selected) {
    const path = pathOf(el), kind = kindOf(el);
    if (!path || !(el instanceof HTMLElement) || isLocked(el) || (kind !== 'text' && kind !== 'formula') || inGroupLayout(el) || !movable(el)) continue;
    const before = contentRect(el);
    if (!before) continue;
    const k = docScale(el), c = cs(el);
    const set: Record<string, string | null> = {};
    let anchor: TextAnchor | null = null;
    if (kind === 'formula' || textLineCount(el) <= 1) {
      anchor = c.textAlign === 'center' ? 'center' : c.textAlign === 'right' || c.textAlign === 'end' ? 'right' : 'left';
      Object.assign(set, textBoxStyle(el, anchor));
    } else {
      const r = el.getBoundingClientRect(), e = boxEdges(el, k);
      const shrink = (r.width - e.l - e.r - before.width) / k;
      if (shrink > 0.5 && Number.isFinite(parseFloat(c.width))) set.width = px2(parseFloat(c.width) - shrink);
    }
    if (fixedHeight(el) && el.style.height) set.height = null;
    for (const [p, v] of Object.entries(set)) { if (v === null) el.style.removeProperty(p); else el.style.setProperty(p, v); }
    // (what it shows, back where it was: the box moved round it)
    const after = contentRect(el);
    if (after) {
      const now = cs(el);
      for (const [p, d] of [['left', (before.left - after.left) / k], ['top', (before.top - after.top) / k]] as const) {
        const v = parseFloat(now.getPropertyValue(p));
        if (Math.abs(d) > 0.01 && Number.isFinite(v)) { set[p] = px2(v + d); el.style.setProperty(p, set[p]!); }
      }
    }
    if (!Object.keys(set).length) continue;
    ops.push({ t: 'style', path, set });
    if (anchor) {
      el.setAttribute(TEXT_ANCHOR, anchor); el.removeAttribute(WRAP_LINES);
      ops.push({ t: 'attr', path, name: TEXT_ANCHOR, value: anchor }, { t: 'attr', path, name: WRAP_LINES, value: null });
    }
    fitted.push(el);
  }
  if (ops.length) commit([...ops, ...refitGroups(fitted)]);
  draw();
}

/** Resizing accepts the present line count as the author's intended layout. */
function rememberTextLines(el: Element): HtmlOp | null {
  const path = pathOf(el);
  if (!path || !isTextual(el) || state.kind === 'page') return null;
  const value = String(Math.max(1, textLineCount(el)));
  el.setAttribute(WRAP_LINES, value);
  return { t: 'attr', path, name: WRAP_LINES, value };
}

export function setTextBox(anchor: TextAnchor | 'fixed'): void {
  if (!['left', 'center', 'right', 'fixed'].includes(anchor) || state.kind === 'page') return;
  stopText();
  const ops: HtmlOp[] = [];
  for (const el of selected) {
    const path = pathOf(el);
    if (!path || !(el instanceof HTMLElement) || isLocked(el) || !['text', 'formula'].includes(kindOf(el)) || inGroupLayout(el)) continue;
    const set = textBoxStyle(el, anchor);
    for (const [p, value] of Object.entries(set)) el.style.setProperty(p, value);
    if (anchor === 'fixed') el.removeAttribute(TEXT_ANCHOR); else el.setAttribute(TEXT_ANCHOR, anchor);
    ops.push({ t: 'style', path, set }, { t: 'attr', path, name: TEXT_ANCHOR, value: anchor === 'fixed' ? null : anchor });
    if (anchor === 'fixed') { const op = rememberTextLines(el); if (op) ops.push(op); }
    else { el.removeAttribute(WRAP_LINES); ops.push({ t: 'attr', path, name: WRAP_LINES, value: null }); }
  }
  if (ops.length) commit([...ops, ...refitGroups(selected)]);
  draw();
}

/** an object on every slide (the editor's deckmaster.ts): its key */
const masterKey = (el: Element): string | null => (slideOf(el) && el.parentElement === slideOf(el) ? (srcOf.get(el) ?? el).getAttribute('data-ol-master') : null) || null;

/** the list an object is, or the one list it holds (its items can appear one by one) */
function listOf(el: Element): SelItem['list'] {
  const l = el.localName === 'ul' || el.localName === 'ol' ? el : el.querySelectorAll(':scope > ul, :scope > ol').length === 1 ? el.querySelector(':scope > ul, :scope > ol') : null;
  const p = l && pathOf(l);
  return p ? { path: p, steps: l!.hasAttribute('data-steps') ? stepOf(l!.getAttribute('data-steps')) : null } : undefined;
}

export function report(): void {
  if (state.version === null) return;
  // the original of a changed object, faintly where it was (review.ts)
  showGhost(selected.length === 1 && !editing ? selected[0] : null);
  // the other objects on the selection's slide, where they are: the editor's quick menu keeps off them (QuickBar.tsx) —
  // not off a line's or a connector's box, which is mostly empty
  const s = selected.length ? slideOf(selected[0]) : null;
  const around: Rect[] = [];
  if (s) for (const k of s.children) {
    if (around.length >= 100 || !pathOf(k) || selected.some(e => e === k || k.contains(e) || e.contains(k)) || kindOf(k) === 'line') continue;
    const r = docRect(k);
    if (r.w > 0 && r.h > 0) around.push(r);
  }
  post({ ol: 'selection', version: state.version, items: selected.map(item).filter((x): x is SelItem => !!x), ...(s ? { around } : {}) });
  // what Ctrl+C copies, ready for the editor (the keyboard is mostly there)
  postClip(editing ? [] : selected);
  // (the Animation pane and the Objects pane follow the selection's slide)
  postSequence();
  postObjects();
}

/* ------------------------------------------------------------------ drawing */

let hoverEl: Element | null = null;
/** a line tool held: the object under the pointer and the connection point a line would take (connect.ts) */
let conn: { el: Element; side: ConnSide } | null = null;
function connHover(cx: number, cy: number, px: number, py: number, redraw = true): void {
  const el = objectUnder(cx, cy, t => objectFor(t, false));
  const next = el ? { el, side: sideAt(el, px, py) } : null;
  if (next?.el === conn?.el && next?.side === conn?.side) return;
  conn = next;
  if (redraw) draw();
}
let guides: { axis: 'x' | 'y'; at: number; from: number; to: number }[] = [];
let drawBox: Rect | null = null;
let dropBox: Rect | null = null;

const frameAt = (cls: string, b: Box, extra = '') =>
  `<div class="${cls}" style="left:${b.cx - b.w / 2}px;top:${b.cy - b.h / 2}px;width:${b.w}px;height:${b.h}px;${b.a ? `transform:rotate(${b.a}deg);` : ''}${extra}"></div>`;

/** where a handle of a box is: (fx, fy) in 0…1 of its own axes */
const handleAt = (b: Box, fx: number, fy: number): [number, number] => {
  const [x, y] = rot((fx - 0.5) * b.w, (fy - 0.5) * b.h, b.a);
  return [b.cx + x, b.cy + y];
};

/** a resize handle `h` px big: on the box's edge, off it when the box is too small to keep its middle free to drag (a marker, a dot: Inkscape's handles are outside) */
const handleOut = (b: Box, fx: number, fy: number, h: number): [number, number] => {
  const ox = Math.max(0, h - b.w / 2) * (fx - 0.5) * 2, oy = Math.max(0, h - b.h / 2) * (fy - 0.5) * 2;
  const [x, y] = rot((fx - 0.5) * b.w + ox, (fy - 0.5) * b.h + oy, b.a);
  return [b.cx + x, b.cy + y];
};

/** the four corners of a (rotated) box */
const cornersOf = (b: Box): [number, number][] => [handleAt(b, 0, 0), handleAt(b, 1, 0), handleAt(b, 0, 1), handleAt(b, 1, 1)];

const SVG_PART_NAMES: Record<string, string> = { path: 'path', rect: 'rectangle', circle: 'circle', ellipse: 'ellipse', line: 'line', polyline: 'polyline', polygon: 'polygon', text: 'text', tspan: 'text', g: 'group', use: 'symbol', image: 'picture' };
const KIND_NAMES: Record<ObjKind, [string, string]> = {
  text: ['Text', 'texts'], shape: ['Shape', 'shapes'], line: ['Line', 'lines'], image: ['Picture', 'pictures'], svg: ['SVG', 'SVGs'],
  svgpart: ['SVG part', 'SVG parts'], group: ['Group', 'groups'], formula: ['Formula', 'formulas'], ink: ['Ink', 'strokes'], table: ['Table', 'tables'], other: ['Object', 'objects'],
};
const OTHER_NAMES: Record<string, string> = { video: 'Video', audio: 'Audio', canvas: 'Canvas', iframe: 'Embedded page', object: 'Embedded object', embed: 'Embedded object', table: 'Table' };

/** what is selected, in a word or two: "SVG", "SVG ▸ path", "Picture", "3 shapes", "2 objects" (the toolbar's sections are named the same) */
export function selectionLabel(els: Element[]): string {
  if (!els.length) return '';
  const kinds = els.map(kindOf);
  if (els.length > 1) {
    const k = kinds[0];
    return kinds.every(x => x === k) ? `${els.length} ${KIND_NAMES[k][1]}` : `${els.length} objects`;
  }
  const el = els[0], k = kinds[0];
  // (named objects by their names: data-ol-name, or a drawing's part by its id)
  const own = el.getAttribute('data-ol-name') ?? (k === 'svgpart' ? el.id : '');
  if (k === 'svgpart') return `SVG ▸ ${own || (SVG_PART_NAMES[el.localName] ?? el.localName)}`;
  const name = k === 'line' && el.localName === 'svg' && !lineOf(el) ? 'Drawing' : k === 'other' ? OTHER_NAMES[el.localName] ?? 'Object' : KIND_NAMES[k][0];
  const named = (own ? `${name} · ${own}` : name) + (masterKey(el) ? ' · on every slide' : '');
  // an object of a group: where it is
  return groupOf(el) ? `Group ▸ ${named}` : named;
}

/** a word for what an element is (the Objects pane's), "Path", "Group", "Text" */
export function kindWord(el: Element): string {
  if (el.hasAttribute('data-ol-qr')) return 'QR code';
  if (el.hasAttribute('data-ol-connector')) return 'Connector';
  const k = kindOf(el);
  if (k === 'svgpart') { const n = isLayer(el) ? 'layer' : SVG_PART_NAMES[el.localName] ?? el.localName; return n[0].toUpperCase() + n.slice(1); }
  if (k === 'line' && el.localName === 'svg' && !lineOf(el)) return 'Drawing';
  if (k === 'other') return OTHER_NAMES[el.localName] ?? 'Object';
  return KIND_NAMES[k][0];
}

const RESIZE_CURSORS = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'];
const HANDLE_ANGLE: Record<string, number> = { e: 0, se: 45, s: 90, sw: 135, w: 180, nw: 225, n: 270, ne: 315 };
const cursorFor = (h: string, a: number) => RESIZE_CURSORS[(((Math.round((HANDLE_ANGLE[h] + a) / 45) % 4) + 4) % 4)];

/** a line's two ends (document px) */
function lineEnds(line: SVGLineElement): [[number, number], [number, number]] | null {
  const m = line.getScreenCTM();
  if (!m) return null;
  const p = (x: number, y: number): [number, number] => [m.a * x + m.c * y + m.e + scrollX, m.b * x + m.d * y + m.f + scrollY];
  return [p(line.x1.baseVal.value, line.y1.baseVal.value), p(line.x2.baseVal.value, line.y2.baseVal.value)];
}

export function draw(): void {
  if (!layer) return;
  // the four-way arrows over an object a drag would move (not over the text being retyped)
  const over = !!hoverEl && hoverEl.isConnected && !editing && !drag && tool === 'select' && movable(hoverEl) && !isLocked(hoverEl) && !isCropping() && !isNodeEditing();
  document.documentElement.classList.toggle('ol-over-obj', over);
  if (isCropping() || isNodeEditing()) { layer.innerHTML = ''; return; }
  const h = 8 / scale;
  layer.style.setProperty('--h', `${h}px`);
  layer.style.setProperty('--s', String(1 / scale));
  const parts: string[] = [];
  const bw = 1.5 / scale;
  // the grid (grid.ts), under everything else
  if (state.kind !== 'page') parts.push(gridParts(guideSlide(null)));
  if (state.kind !== 'page') {
    const scope = isSolo() ? slides()[soloIndex()] : document.body;
    for (const el of Array.from(scope?.querySelectorAll(`[${WRAP_LINES}]`) ?? [])) {
      // (not the box being typed in: its lines are the typist's — commitText accepts them — and measuring it
      // sets styles on what is being typed, which the browser's editing kept as an empty style="" saved with the text)
      if (!shown(el) || isForeign(el) || el.closest('[data-ol-runtime], .notes, template') || (editing && (el === editing || el.contains(editing) || editing.contains(el)))) continue;
      const lines = wrapWarning(el);
      if (!lines) continue;
      const b = boxOf(el), [x, y] = handleAt(b, 0, 1);
      parts.push(frameAt('frame wrap', b, `border-width:${bw}px`));
      parts.push(`<div class="wrap-label" style="left:${x}px;top:${y}px">Wraps to ${lines} lines</div>`);
    }
  }
  // (the box a click will select: a list's with its bullets, as the selection frame — the outline under the pointer was the bare box, the frame jumped left on the click)
  if (hoverEl && !selected.includes(hoverEl) && hoverEl.isConnected && !editing) parts.push(frameAt('hover', selectionBoxOf(hoverEl), `outline-width:${1 / scale}px`));
  drawnCarets = [];
  for (const p of peers) {
    const color = safeColor(p.color);
    // the text they retype: their caret carries the name
    const typing = p.caret ? liveAt(p.caret.path) : null;
    for (const path of p.paths) {
      const el = liveAt(path);
      if (!el || !shown(el)) continue;
      const r = docRect(el);
      parts.push(`<div class="frame peer" data-ol-peer="${esc(p.name)}" style="left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px;border-color:${color};border-width:${bw}px"></div>`);
      if (el !== typing) parts.push(`<div class="peer-tag" style="left:${r.x}px;top:${r.y}px;background:${color};color:${inkOn(color)}">${esc(p.name)}</div>`);
    }
    if (typing && shown(typing)) parts.push(peerCaret(typing, p));
  }
  // suggestions and comment pins (review.ts): on the slide shown, on a web page all
  const rv = reviewOverlay(isSolo() ? slides()[soloIndex()] ?? null : null, boxOf, selected);
  parts.push(rv.under);
  // the steps objects appear and disappear at when presenting (beamer's overlays), as PowerPoint numbers its animations (animate.ts)
  if (!editing) parts.push(badges());
  // the objects of one group selected: the group's box, dashed (where a click on the others stays)
  const ctx = selected.length && !editing ? groupOf(selected[0]) : null;
  if (ctx && selected.every(el => groupOf(el) === ctx)) parts.push(frameAt('frame ctx', boxOf(ctx), `border-width:${bw}px`));
  for (const el of selected) {
    if (!el.isConnected) continue;
    const b = selectionBoxOf(el);
    const locked = isLocked(el);
    parts.push(frameAt(`frame${el === editing ? ' editing' : ''}${locked ? ' locked' : ''}`, b, `border-width:${bw}px`));
    if (locked) { const [x, y] = handleAt(b, 1, 0); parts.push(`<div class="lock" style="left:${x}px;top:${y}px">🔒</div>`); }
  }
  // what is selected, in a word, at its top left corner (the toolbar's section is named the same)
  const live = selected.filter(e => e.isConnected);
  if (live.length && !(drag?.moved && drag.kind !== 'marquee')) {
    let x = Infinity, y = Infinity;
    for (const el of live) { const c = cornersOf(selectionBoxOf(el)); for (const [cx, cy] of c) { x = Math.min(x, cx); y = Math.min(y, cy); } }
    const cls = live.some(e => e === editing) ? ' editing' : live.every(isLocked) ? ' locked' : '';
    parts.push(`<div class="tag${cls}" data-ol-kind style="left:${x}px;top:${y}px">${esc(selectionLabel(live))}</div>`);
  }
  // the selected table's cell typed in, its borders to drag (table.ts)
  parts.push(tableParts());
  if (rotating && !(selected.length === 1 && selected[0] === rotating && !editing)) rotating = null;
  if (selected.length === 1 && !editing && selected[0].isConnected && !isLocked(selected[0]) && !drag?.moved) {
    const el = selected[0];
    const line = lineOf(el);
    const ends = line ? lineEnds(line) : null;
    if (ends) {
      ends.forEach(([x, y], i) => parts.push(`<div class="handle end" data-h="p${i}" style="left:${x}px;top:${y}px;border-width:${bw}px"></div>`));
    } else {
      const b = boxOf(el);
      const fixed = fixedHeight(el) || isSvgPart(el);
      const hs: [string, number, number][] = [['nw', 0, 0], ['ne', 1, 0], ['sw', 0, 1], ['se', 1, 1], ['w', 0, 0.5], ['e', 1, 0.5]];
      if (fixed) hs.push(['n', 0.5, 0], ['s', 0.5, 1]);
      if (rotating === el && rotatable(el)) {
        // the second click: a rotation arrow off each corner (any of them turns it about its centre), the centre marked
        const off = 9 / scale;
        for (const [k, fx, fy, a] of [['nw', 0, 0, -45], ['ne', 1, 0, 45], ['se', 1, 1, 135], ['sw', 0, 1, -135]] as [string, number, number, number][]) {
          const [x, y] = handleAt(b, fx, fy);
          const [ox, oy] = rot((fx - 0.5) * 2 * off * Math.SQRT1_2, (fy - 0.5) * 2 * off * Math.SQRT1_2, b.a);
          parts.push(`<div class="handle rot4" data-h="rot" data-corner="${k}" style="left:${x + ox}px;top:${y + oy}px;transform:rotate(${a + b.a}deg)"></div>`);
        }
        parts.push(`<div class="rot-centre" style="left:${b.cx}px;top:${b.cy}px"></div>`);
      } else if (!isSvgPart(el) || partBox(el)) for (const [k, fx, fy] of hs) { const [x, y] = handleOut(b, fx, fy, h); parts.push(`<div class="handle" data-h="${k}" style="left:${x}px;top:${y}px;cursor:${cursorFor(k, b.a)};border-width:${bw}px"></div>`); }
    }
  }
  // several selected (a lasso's catch): the box round them, its corners resizing them together and an arrow above turning them
  const many = !drag?.moved ? manyMovable() : null;
  if (many) {
    const u = union(many.map(docRect)), b: Box = { cx: u.x + u.w / 2, cy: u.y + u.h / 2, w: u.w, h: u.h, a: 0 };
    parts.push(frameAt('frame ctx', b, `border-width:${bw}px`));
    for (const [k, fx, fy] of [['mnw', 0, 0], ['mne', 1, 0], ['msw', 0, 1], ['mse', 1, 1]] as [string, number, number][]) { const [x, y] = handleOut(b, fx, fy, h); parts.push(`<div class="handle" data-h="${k}" style="left:${x}px;top:${y}px;cursor:${cursorFor(k.slice(1), 0)};border-width:${bw}px"></div>`); }
    parts.push(`<div class="handle rot4" data-h="mrot" title="Turn" style="left:${b.cx}px;top:${u.y - 16 / scale}px"></div>`);
  }
  // the lasso's loop as it is drawn
  if (drag && drag.kind === 'lasso' && drag.pts && drag.pts.length > 1) {
    const d = 'M' + drag.pts.map(([x, y]) => `${Math.round(x * 10) / 10} ${Math.round(y * 10) / 10}`).join('L') + 'Z';
    parts.push(`<svg class="ink" width="1" height="1"><path d="${d}" fill="rgba(47,111,222,.07)" stroke="#2f6fde" stroke-width="${1.5 / scale}" stroke-dasharray="${5 / scale} ${4 / scale}" stroke-linejoin="round"/></svg>`);
  }
  // the guides one places (guides.ts), under the snapping lines of a drag
  parts.push(guideParts(guideSlide(null)));
  for (const g of guides) {
    parts.push(g.axis === 'x'
      ? `<div class="guide" style="left:${g.at}px;top:${g.from}px;width:${1 / scale}px;height:${g.to - g.from}px"></div>`
      : `<div class="guide" style="left:${g.from}px;top:${g.at}px;width:${g.to - g.from}px;height:${1 / scale}px"></div>`);
  }
  if (drawBox) parts.push(`<div class="draw" style="left:${drawBox.x}px;top:${drawBox.y}px;width:${drawBox.w}px;height:${drawBox.h}px;border-width:${bw}px"></div>`);
  if (dropBox) parts.push(`<div class="drop" style="left:${dropBox.x}px;top:${dropBox.y}px;width:${dropBox.w}px;height:${dropBox.h}px;border-width:${3 / scale}px"></div>`);
  // (Draw's strokes are drawn in the page itself, as they will stay: startInk)
  // a line tool held: the connection points of the object under the pointer (connect.ts)
  if ((tool === 'line' || tool === 'arrow') && conn && conn.el.isConnected) parts.push(anchorDots(conn.el, scale, conn.side));
  if (drag && drag.kind === 'draw' && (tool === 'line' || tool === 'arrow') && drag.pts && drag.moved) {
    const d = `M${drag.pts[0][0]} ${drag.pts[0][1]}L${drag.pts[drag.pts.length - 1][0]} ${drag.pts[drag.pts.length - 1][1]}`;
    parts.push(`<svg class="ink" width="1" height="1"><path d="${d}" fill="none" stroke="#2f6fde" stroke-width="${3 / scale}" stroke-linecap="round" stroke-linejoin="round"/></svg>`);
  }
  // a list's grips (listdrag.ts) — not while the box itself is dragged
  if (!drag || listDragging()) parts.push(listParts());
  // the comment pins over everything (they are pressed)
  parts.push(rv.pins);
  layer.innerHTML = parts.join('');
  bindListGrips(layer);
  bindTableGrips(layer);
  for (const hd of Array.from(layer.querySelectorAll('.handle'))) hd.addEventListener('pointerdown', e => onHandleDown(e as PointerEvent, (hd as HTMLElement).dataset.h!), true);
  bindPins(layer, el => { if (editing) stopText(); selected = [el]; report(); draw(); });
}

/** rotated by its round handle: a box on a slide, a picture, a drawing (not the flow of a web page) */
function rotatable(el: Element): boolean {
  if (isSvgPart(el)) return !!partBox(el);
  if (!movable(el) || el.localName === 'table') return false;
  return el instanceof HTMLElement || el.localName === 'svg';
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);



/* ------------------------------------------------------------------ pointer */

function swallow(e: MouseEvent): void {
  if (editing && editing.contains(e.target as Node)) return;
  // links and buttons of the page do nothing while editing it
  e.preventDefault();
  e.stopPropagation();
}

function onHover(e: PointerEvent): void {
  if (isCropping() || isNodeEditing() || listDragging()) return;
  if (hoverList(e, host)) draw();
  if (isPenDrawing() && e.pointerType !== 'touch') { penMove(e); return; }
  if (e.pointerType === 'touch') { onTouchMove(e); return; }
  rulerPointer(e.pageX, e.pageY);
  if (drag || editing) return;
  if (tool === 'line' || tool === 'arrow') { connHover(e.clientX, e.clientY, e.pageX, e.pageY); return; }
  const t = e.target as Element;
  // right on a guide: its own cursor (a press takes it before the object under it)
  const onGuide = tool === 'select' && !isOrdering() ? guideAt(guideSlide(t), e.pageX, e.pageY, 4) : null;
  const html = document.documentElement;
  html.classList.toggle('ol-on-guide-x', onGuide?.g.axis === 'x');
  html.classList.toggle('ol-on-guide-y', onGuide?.g.axis === 'y');
  const el = !onGuide && (tool === 'select' || isOrdering()) && t && !isForeign(t) ? objectFor(t, e.ctrlKey || e.metaKey, { x: e.clientX, y: e.clientY }) : null;
  if (el !== hoverEl) { hoverEl = el; setReviewHover(el); draw(); }
}

interface DragEl {
  el: HTMLElement; r0: Rect; left0: number; top0: number; w0: number; h0: number; inline: Map<string, string>; transform0: string | null; angle: number;
  /** a cropped picture's own picture (resized with its frame) */
  inner?: { img: HTMLElement; l: number; t: number; w: number };
  /** a group's objects (those of the groups in it too), scaled with it when it is resized */
  members?: DragEl[];
  /** a part of a drawing moved, resized and turned through its transform (partBox) */
  part?: { box: Box; form: PartForm; P: DOMMatrix; Pinv: DOMMatrix; flip: number };
}
interface Drag {
  kind: 'move' | 'resize' | 'rotate' | 'end' | 'draw' | 'pen' | 'erase' | 'marquee' | 'pan' | 'guide' | 'lasso';
  /** the eraser's strokes so far (hidden until the release removes them) */
  erased?: Element[];
  /** the precise eraser's: the paths it cut, as they were */
  cut?: Cut;
  /** several objects resized or turned together: their box (document px) */
  multi?: Rect;
  x0: number; y0: number;
  els: DragEl[];
  handle?: string;
  slide?: HTMLElement | null;
  moved: boolean;
  /** Alt+drag: a copy is moved, the original stays */
  copy?: boolean;
  /** the object pressed on (a click without a drag on one of several selected selects it alone) */
  clicked?: Element;
  /** the press was on the object that was already the only one selected: a click switches its handles (Inkscape) */
  again?: boolean;
  /** a finger's pan begun on an object not selected: a tap selects it */
  tap?: Element;
  /** the editor was told that something is being dragged (its quick menu steps aside) */
  told?: boolean;
  pts?: [number, number][];
  /** the rotation drag's centre and starting angles */
  rot?: { cx: number; cy: number; a0: number; p0: number };
  last?: { x: number; y: number };
  /** the pointer's last place on the screen (a finger's pan: the frame's own px change as the slide moves) */
  ls?: { x: number; y: number };
  pointerId?: number;
  pointerType?: string;
  /** when it began (performance.now()): a finger's tap is quick */
  t0?: number;
  hold?: ReturnType<typeof setTimeout>;
}
let drag: Drag | null = null;
/** Synthetic pointercancel used to end an interrupted gesture; it is not a browser cancellation. */
let endingInterruptedDrag = false;

/**
 * The pointer kept by the page while it is held (a drag leaving the frame keeps going) — captured by
 * the element pressed, not by <html>: a capturing element becomes the target of the click and the
 * double click that follow, and those must still land on the object (double-click to retype it).
 */
function grab(e: PointerEvent, stable = false): void {
  const t = e.composedPath()[0];
  // Handles are rebuilt on every redraw. Capture their drag on the permanent
  // overlay host so removing a handle does not cancel a real pointer gesture.
  // Ordinary object clicks still capture their object for subsequent double-clicks.
  const el = stable ? host : t instanceof Element ? t : document.documentElement;
  try { el.setPointerCapture(e.pointerId); } catch { /* not capturable (synthetic) */ }
}

/** (x, y) (document px) within the box round what is selected, or a few screen px from it */
function insideSelection(x: number, y: number): boolean {
  const live = selected.filter(e => e.isConnected);
  if (!live.length) return false;
  const u = union(live.map(docRect)), m = 6 / scale;
  return x >= u.x - m && x <= u.x + u.w + m && y >= u.y - m && y <= u.y + u.h + m;
}

/** the colours used on the slide shown (or the page), for the lasso's colour filter */
function postSlideColors(): void {
  const scope = isSolo() ? slides()[soloIndex()] : state.kind === 'page' ? document.body : slides()[0];
  post({ ol: 'slideColors', colors: scope ? colorsUsed(scope) : [] });
}

/** the lasso let go: what its loop took (of the kinds and colours its settings let it take) is selected; a tap selects what is under it */
function endLasso(d: Drag, e: PointerEvent): void {
  const scope = d.slide ?? (state.kind === 'page' ? document.body : null);
  if (d.moved && d.pts && d.pts.length > 4 && scope) {
    const objs = scope === document.body ? Array.from(scope.children).filter(c => srcOf.has(c) && !isForeign(c) && !c.classList.contains('notes')) : objectsOn(scope);
    const took = objs.filter(el => lassoTakes(el, d.pts!, inkStyle.lasso, scale));
    selected = e.shiftKey ? [...new Set([...selected, ...took])] : took;
    report();
  } else if (!d.moved) {
    const el = objectFor(e.target as Element, false, { x: e.clientX, y: e.clientY });
    if (e.shiftKey) { if (el) selected = selected.includes(el) ? selected.filter(s => s !== el) : [...selected, el]; }
    else selected = el ? [el] : [];
    report();
  }
  draw();
}

function onPointerDown(e: PointerEvent): void {
  post({ ol: 'pressed' });
  if (isCropping() || isNodeEditing() || listDragging()) return;
  notePointer(e);
  // keys typed after leaving a formula, before this press: theirs first
  flushAfter();
  if (e.pointerType === 'pen') penLands(e);
  if (e.pointerType === 'touch') {
    // the hand resting on the screen while the Pencil writes: not a finger (palm rejection)
    if (isPalm(e)) { ignorePalmContact(e.pointerId); e.preventDefault(); e.stopPropagation(); return; }
    const now = performance.now();
    // three fingers come down together; one coming down well after two others is the hand
    if (touches.size === 2 && !tri && fingersPan() && now - Math.min(...[...touches.values()].map(t => t.t0 ?? now)) > 250) { ignorePalmContact(e.pointerId); e.preventDefault(); e.stopPropagation(); return; }
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.screenX, sy: e.screenY, t0: now, x0: e.screenX, y0: e.screenY });
    if (touches.size >= 3 || tri) { e.preventDefault(); e.stopPropagation(); if (!tri) startTri(); return; }
    if (touches.size >= 2) { e.preventDefault(); e.stopPropagation(); startPinch(); return; }
  }
  // (a pen's eraser end presses button 5)
  const eraserEnd = e.pointerType === 'pen' && (e.buttons & 32) !== 0;
  if (e.button !== 0 && !eraserEnd) return;
  const t = e.target as Element;
  if (t === host) return;   // a handle (in the shadow root) handles itself
  if (editing) {
    const chipEl = t.closest?.('.ol-mathchip') as HTMLElement | null;
    // a formula of the text: LyX's formula editor, the cursor where it was clicked
    if (chipEl && editing.contains(chipEl)) { e.preventDefault(); e.stopPropagation(); openChip(chipEl, { x: e.clientX, y: e.clientY }); return; }
    if (editing.contains(t)) return;   // a click inside the text being retyped: the caret's
    stopText();
  }
  e.preventDefault();
  e.stopPropagation();
  // the Animation pane's click-in-order mode: the object clicked comes on the next click (Shift: the
  // same click as the one before; Ctrl / ⌘: the part of a drawing under the pointer) — animate.ts
  if (isOrdering()) { const el = objectFor(t, e.ctrlKey || e.metaKey); if (el && slideOf(el)) orderClick(el, e.shiftKey); return; }
  // the Bézier pen: a node per press (pathedit.ts)
  if (tool === 'bezier') {
    penDown(e, el => slideOf(el));
    bezierPointerId = e.pointerId;
    addEventListener('pointerup', penUpOnce, true);
    addEventListener('pointercancel', penUpOnce, true);
    addEventListener('lostpointercapture', penUpOnce, true);
    return;
  }
  grab(e);
  const x = e.pageX, y = e.pageY;
  const base = { x0: x, y0: y, els: [], moved: false, pointerId: e.pointerId, pointerType: e.pointerType, t0: performance.now(), last: { x: e.clientX, y: e.clientY }, ls: { x: e.screenX, y: e.screenY } };
  // the pen's eraser end erases while it is turned round, whatever the tool (Li et al. 2005: the fewest mode errors)
  if (eraserEnd) {
    drag = { ...base, kind: 'erase', slide: slideOf(t), erased: [] };
    eraseAt(e, drag);
    capture();
    return;
  }
  // a pen (the Pencil, a stylus) draws the moment it touches the slide, with no Draw to turn on first
  // (Apple's HIG; Office and Keynote do so): fingers and the mouse select and move. The editor shows
  // the Draw row; the pen's settings can make the pen select instead.
  if (e.pointerType === 'pen' && tool === 'select' && inkStyle.penInks) {
    setTool('pen');
    penInksPending = true;
    penTook = true;
    post({ ol: 'penInks' });
  }
  // a finger of the other hand resting on the screen: the Pencil draws a lasso, not ink (core/fingerlasso.ts)
  const fingerLasso = lassoFinger !== null && e.pointerType === 'pen' && (tool === 'pen' || tool === 'eraser');
  // drawing with a Pencil: fingers move the slide, they do not draw (GoodNotes)
  if ((tool === 'pen' || tool === 'eraser') && e.pointerType === 'touch' && fingersPan()) {
    drag = { ...base, kind: 'pan', slide: slideOf(t) };
    capture();
    return;
  }
  if (tool === 'pen' && !fingerLasso) {
    // (on the canvas beside the slide: the slide's, drawn beside it)
    const slide = slideOf(t) ?? besideSlide();
    drag = { ...base, kind: 'pen', slide, pts: [[x, y]] };
    startInk(e, slide);
    capture();
    return;
  }
  if (tool === 'eraser' && !fingerLasso) {
    drag = { ...base, kind: 'erase', slide: slideOf(t), erased: [] };
    eraseAt(e, drag);
    capture();
    return;
  }
  // the lasso (Draw): a loop round things selects them; a press inside what it took moves that (GoodNotes)
  if (tool === 'lasso' || fingerLasso) {
    if (e.pointerType === 'touch' && fingersPan()) {
      drag = { ...base, kind: 'pan', slide: slideOf(t) };
      capture();
      return;
    }
    if (selected.length && !e.shiftKey && insideSelection(x, y)) {
      drag = { ...base, kind: 'move', els: selected.filter(s => movable(s) && !isLocked(s)).map(s => start(s as HTMLElement)), copy: e.altKey };
      capture();
      return;
    }
    if (!e.shiftKey && selected.length) { selected = []; report(); }
    drag = { ...base, kind: 'lasso', slide: slideOf(t) ?? (isSolo() ? slides()[soloIndex()] ?? null : null), pts: [[x, y]] };
    draw();
    capture();
    return;
  }
  if (tool !== 'select') {
    const slide = slideOf(t);
    drag = { ...base, kind: 'draw', slide, pts: [[x, y]] };
    capture();
    return;
  }
  // right on a guide (guides.ts): it moves — Alt / Ctrl: a copy —, dragged off the slide it goes
  const onGuide = !e.shiftKey ? guideAt(guideSlide(t), x, y, e.pointerType === 'touch' ? 10 : 4) : null;
  if (onGuide) {
    drag = { ...base, kind: 'guide' };
    startGuideDrag(onGuide.slide, onGuide.g, e.altKey || e.ctrlKey || e.metaKey, x, y);
    capture();
    return;
  }
  const el = objectFor(t, e.ctrlKey || e.metaKey, { x: e.clientX, y: e.clientY });
  if (!el) {
    if (e.pointerType === 'touch') {
      // a finger on nothing pans; held still for a moment it draws a selection box instead
      drag = { ...base, kind: 'pan', slide: slideOf(t) };
      drag.hold = setTimeout(() => { if (drag && drag.kind === 'pan' && !drag.moved) { drag.kind = 'marquee'; selected = []; report(); draw(); } }, 450);
      capture();
      return;
    }
    if (!e.shiftKey) { selected = []; report(); }
    drag = { ...base, kind: 'marquee', slide: slideOf(t) };
    draw();
    capture();
    return;
  }
  if (e.shiftKey) {
    selected = selected.includes(el) ? selected.filter(s => s !== el) : [...selected, el];
    report(); draw();
    return;
  }
  // a finger on an object that is not selected moves the slide — swiped sideways, to the next one — as
  // in Keynote on an iPad (slides are mostly covered by their objects): a tap selects the object, and
  // held still for a moment it is picked up and moves with the finger
  if (e.pointerType === 'touch' && !selected.includes(el)) {
    const d: Drag = { ...base, kind: 'pan', slide: slideOf(t), tap: el };
    d.hold = setTimeout(() => {
      if (drag !== d || d.moved) return;
      selected = [el]; report(); draw();
      drag = { ...base, kind: 'move', els: selected.filter(s => movable(s) && !isLocked(s)).map(s => start(s as HTMLElement)), clicked: el, again: false };
    }, 450);
    drag = d;
    capture();
    return;
  }
  const again = selected.length === 1 && selected[0] === el;
  if (!selected.includes(el)) { selected = [el]; report(); }
  draw();
  const els = selected.filter(s => movable(s) && !isLocked(s)).map(s => start(s as HTMLElement));
  drag = { ...base, kind: 'move', els, copy: e.altKey, clicked: el, again };
  capture();
}

export function start(el: HTMLElement): DragEl {
  const c = cs(el);
  const r0 = docRect(el);
  const inline = new Map<string, string>();
  for (const p of ['left', 'top', 'right', 'bottom', 'width', 'height', 'position', 'rotate']) inline.set(p, el.style?.getPropertyValue(p) ?? '');
  const left0 = parseFloat(c.left), top0 = parseFloat(c.top);
  const he = el as HTMLElement;
  return {
    el, r0, left0: Number.isFinite(left0) ? left0 : 0, top0: Number.isFinite(top0) ? top0 : 0,
    w0: angleOf(el) ? he.offsetWidth ?? r0.w : parseFloat(c.width) || r0.w, h0: angleOf(el) ? he.offsetHeight ?? r0.h : parseFloat(c.height) || r0.h,
    inline, transform0: isSvgPart(el) ? el.getAttribute('transform') : null, angle: angleOf(el),
    inner: innerPicture(el), part: partDrag(el),
  };
}

function partDrag(el: Element): DragEl['part'] {
  const pb = isSvgPart(el) ? partBox(el) : null;
  if (!pb) return undefined;
  return { ...pb, Pinv: pb.P.inverse(), flip: pb.P.a * pb.P.d - pb.P.b * pb.P.c < 0 ? -1 : 1 };
}

function innerPicture(el: Element): DragEl['inner'] {
  if (!el.classList.contains('ol-crop')) return undefined;
  const img = Array.from(el.children).find(k => k.localName === 'img') as HTMLElement | undefined;
  if (!img) return undefined;
  const c = cs(img);
  return { img, l: parseFloat(c.left) || 0, t: parseFloat(c.top) || 0, w: parseFloat(c.width) || img.offsetWidth };
}

/** a live change undone (a drag given up: a second finger came) */
export function revertLive(d: DragEl): void {
  for (const m of d.members ?? []) revertLive(m);
  if (isSvgPart(d.el)) { if (d.transform0 === null) d.el.removeAttribute('transform'); else d.el.setAttribute('transform', d.transform0); return; }
  for (const [p, v] of d.inline) { if (v) d.el.style.setProperty(p, v); else d.el.style.removeProperty(p); }
  if (!d.el.getAttribute('style')) d.el.removeAttribute('style');
}

/** what a resize or a turn of several objects at once moves: those on the slide, positioned, not locked, not parts of a drawing */
function manyMovable(): Element[] | null {
  const live = selected.filter(e => e.isConnected);
  if (live.length < 2 || editing || live.some(el => isLocked(el) || isSvgPart(el) || !movable(el) || cs(el).position !== 'absolute')) return null;
  return live;
}

/** a handle of the box round several selected objects: resized together (its corners) or turned about its centre */
function onManyHandleDown(e: PointerEvent, handle: string): void {
  const live = manyMovable();
  if (e.button !== 0 || !live) return;
  e.preventDefault();
  e.stopPropagation();
  grab(e, true);
  const els = live.map(el => { const d = start(el as HTMLElement); if (isGroup(el) && cs(el).display !== 'flex') d.members = membersOf(el, true).map(start); return d; });
  const u = union(els.map(d => d.r0));
  const base = { x0: e.pageX, y0: e.pageY, els, handle, moved: false, pointerId: e.pointerId, pointerType: e.pointerType, multi: u };
  if (handle === 'mrot') {
    const cx = u.x + u.w / 2, cy = u.y + u.h / 2;
    drag = { ...base, kind: 'rotate', rot: { cx, cy, a0: 0, p0: Math.atan2(e.pageY - cy, e.pageX - cx) * 180 / Math.PI } };
  } else drag = { ...base, kind: 'resize' };
  capture();
}

/** document px per CSS px of what an object is positioned in (a slide shown smaller than its size) */
function docScale(el: Element): number {
  const s = slideOf(el);
  return s && s.offsetWidth ? docRect(s).w / s.offsetWidth : 1;
}

/**
 * Several objects resized at once by a corner of their box: scaled about the opposite corner, all
 * keeping their shape (Shift: stretched), each staying where it was in the box — as GoodNotes
 * resizes what the lasso took. A group's objects grow with it.
 */
function resizeMany(d: Drag, dx: number, dy: number, free: boolean): void {
  const u = d.multi!, h = d.handle!.slice(1);
  const ax = h.includes('w') ? u.x + u.w : u.x, ay = h.includes('n') ? u.y + u.h : u.y;
  let kx = Math.max(0.05, (u.w + (h.includes('e') ? dx : -dx)) / (u.w || 1));
  let ky = Math.max(0.05, (u.h + (h.includes('s') ? dy : -dy)) / (u.h || 1));
  if (!free) { const k = Math.max(0.05, (kx * u.w * u.w + ky * u.h * u.h) / (u.w * u.w + u.h * u.h || 1)); kx = ky = k; }
  for (const m of d.els) {
    const k = docScale(m.el), r = m.r0, st = m.el.style;
    const w = m.w0 * kx, fixed = fixedHeight(m.el), hh = m.h0 * ky;
    st.setProperty('width', `${w}px`);
    if (fixed) st.setProperty('height', `${hh}px`);
    // its centre where the scaling takes it (a text's top: its height follows its text)
    const cx = ax + (r.x + r.w / 2 - ax) * kx;
    st.setProperty('left', `${m.left0 + (cx - (r.x + r.w / 2)) / k + (anchorFraction(m.el) - 0.5) * (w - m.w0)}px`);
    if (fixed) { const cy = ay + (r.y + r.h / 2 - ay) * ky; st.setProperty('top', `${m.top0 + (cy - (r.y + r.h / 2)) / k - (hh - m.h0) / 2}px`); }
    else st.setProperty('top', `${m.top0 + (ay + (r.y - ay) * ky - r.y) / k}px`);
    for (const g of m.members ?? []) {
      const gs = g.el.style;
      gs.setProperty('left', `${g.left0 * kx}px`);
      gs.setProperty('top', `${g.top0 * ky}px`);
      gs.setProperty('width', `${g.w0 * kx}px`);
      if (fixedHeight(g.el)) gs.setProperty('height', `${g.h0 * ky}px`);
    }
  }
}

/** several objects turned at once about the centre of their box, each turning with it (Shift: 15° steps) */
function rotateMany(d: Drag, e: PointerEvent): void {
  const r = d.rot!;
  let a = Math.atan2(e.pageY - r.cy, e.pageX - r.cx) * 180 / Math.PI - r.p0;
  a = ((a % 360) + 540) % 360 - 180;
  if (e.shiftKey) a = Math.round(a / 15) * 15;
  const t = a * Math.PI / 180, cos = Math.cos(t), sin = Math.sin(t);
  for (const m of d.els) {
    const k = docScale(m.el);
    const ox = m.r0.x + m.r0.w / 2 - r.cx, oy = m.r0.y + m.r0.h / 2 - r.cy;
    const nx = ox * cos - oy * sin, ny = ox * sin + oy * cos;
    m.el.style.setProperty('left', `${m.left0 + (nx - ox) / k}px`);
    m.el.style.setProperty('top', `${m.top0 + (ny - oy) / k}px`);
    const na = ((m.angle + a) % 360 + 540) % 360 - 180;
    m.el.style.setProperty('rotate', `${Math.round(na * 10) / 10}deg`);
  }
}

function onHandleDown(e: PointerEvent, handle: string): void {
  if (handle[0] === 'm' && selected.length > 1) { onManyHandleDown(e, handle); return; }
  if (e.button !== 0 || selected.length !== 1) return;
  e.preventDefault();
  e.stopPropagation();
  grab(e, true);
  const el = selected[0] as HTMLElement;
  const base = { x0: e.pageX, y0: e.pageY, els: [start(el)], handle, moved: false, pointerId: e.pointerId, pointerType: e.pointerType };
  if (handle === 'rot') {
    const b = boxOf(el);
    drag = { ...base, kind: 'rotate', rot: { cx: b.cx, cy: b.cy, a0: b.a, p0: Math.atan2(e.pageY - b.cy, e.pageX - b.cx) * 180 / Math.PI } };
  } else if (handle === 'p0' || handle === 'p1') {
    drag = { ...base, kind: 'end' };
  } else {
    // a group: its objects grow and shrink with it (PowerPoint's)
    if (isGroup(el) && cs(el).display !== 'flex') base.els[0].members = membersOf(el, true).map(start);
    drag = { ...base, kind: 'resize' };
  }
  capture();
}

/**
 * The groups the objects `els` are in, fitted to their objects again after these moved, changed
 * size or are going (`gone`): the group's box around what is in it, its objects' positions in it
 * shifted to match — nothing moves on the slide. As edits to commit after the objects' own (live
 * too, so a group around the group fits next). A group turned or flipped keeps its box.
 */
export function refitGroups(els: Element[], gone: Set<Element> = new Set()): HtmlOp[] {
  const ops: HtmlOp[] = [];
  const todo = [...new Set(els.map(groupOf).filter((g): g is HTMLElement => !!g && !gone.has(g)))];
  const done = new Set<Element>();
  while (todo.length) {
    const g = todo.shift()!;
    if (done.has(g)) continue;
    done.add(g);
    const outer = groupOf(g);
    if (outer && !gone.has(outer)) todo.push(outer);
    const c = cs(g);
    // CSS layouts keep their own box and recompute gaps as their items change.
    if (g.classList.contains('ol-group') && c.display === 'flex') continue;
    if (angleOf(g) || (c.scale && c.scale !== 'none') || c.transform !== 'none') continue;
    const ms = membersOf(g).filter(m => !gone.has(m));
    if (!ms.length || ms.length !== Array.from(g.children).filter(k => srcOf.has(k) && !gone.has(k) && !isForeign(k)).length) continue;
    const rs = ms.map(m => { const r = docRect(m); const [x0, y0] = slidePoint(g, r.x, r.y), [x1, y1] = slidePoint(g, r.x + r.w, r.y + r.h); return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }; });
    const u = union(rs);
    if (Math.abs(u.x) < 0.5 && Math.abs(u.y) < 0.5 && Math.abs(u.w - g.offsetWidth) < 0.5 && Math.abs(u.h - g.offsetHeight) < 0.5) continue;
    for (const m of ms) {
      const d = start(m);
      if (Math.abs(u.x) >= 0.5) m.style.setProperty('left', `${d.left0 - u.x}px`);
      if (Math.abs(u.y) >= 0.5) m.style.setProperty('top', `${d.top0 - u.y}px`);
      const op = styleOp(d);
      if (op) ops.push(op);
    }
    const d = start(g);
    g.style.setProperty('left', `${d.left0 + u.x}px`);
    g.style.setProperty('top', `${d.top0 + u.y}px`);
    g.style.setProperty('width', `${u.w}px`);
    g.style.setProperty('height', `${u.h}px`);
    const op = styleOp(d);
    if (op) ops.push(op);
  }
  return ops;
}

function capture(): void {
  addEventListener('pointermove', onDragMove, true);
  addEventListener('pointerup', onDragEnd, true);
  addEventListener('pointercancel', onDragEnd, true);
  addEventListener('lostpointercapture', onDragEnd, true);
}

function release(): void {
  removeEventListener('pointermove', onDragMove, true);
  removeEventListener('pointerup', onDragEnd, true);
  removeEventListener('pointercancel', onDragEnd, true);
  removeEventListener('lostpointercapture', onDragEnd, true);
  document.documentElement.classList.remove('ol-dragging');
  if (dragCss) dragCss.textContent = '';
}

const SNAP = 6;

/** where a moved box snaps: the slide's edges and middle, the other objects' edges and middles, the guides */
function snap(r: Rect, skip: Set<Element>, slide: HTMLElement | null, axisMoves: { x: boolean; y: boolean }): { dx: number; dy: number } {
  guides = [];
  if (!slide) return { dx: 0, dy: 0 };
  const t = SNAP / scale;
  const sr = docRect(slide);
  const xs: number[] = [sr.x, sr.x + sr.w / 2, sr.x + sr.w];
  const ys: number[] = [sr.y, sr.y + sr.h / 2, sr.y + sr.h];
  for (const c of Array.from(slide.children)) {
    if (skip.has(c) || isForeign(c) || !srcOf.has(c)) continue;
    const q = docRect(c);
    if (!q.w || !q.h) continue;
    xs.push(q.x, q.x + q.w / 2, q.x + q.w);
    ys.push(q.y, q.y + q.h / 2, q.y + q.h);
  }
  // the guides shown (guides.ts)
  const ug = guideSnaps(slide);
  xs.push(...ug.xs);
  ys.push(...ug.ys);
  // the grid's lines, with Snap to grid (grid.ts)
  const gs = gridSnaps(slide, r);
  xs.push(...gs.xs);
  ys.push(...gs.ys);
  let dx = 0, dy = 0, bx = t + 1, by = t + 1, gx: number | null = null, gy: number | null = null;
  if (axisMoves.x) for (const v of [r.x, r.x + r.w / 2, r.x + r.w]) for (const s of xs) { const d = s - v; if (Math.abs(d) < bx) { bx = Math.abs(d); dx = d; gx = s; } }
  if (axisMoves.y) for (const v of [r.y, r.y + r.h / 2, r.y + r.h]) for (const s of ys) { const d = s - v; if (Math.abs(d) < by) { by = Math.abs(d); dy = d; gy = s; } }
  if (bx > t) { dx = 0; gx = null; }
  if (by > t) { dy = 0; gy = null; }
  if (gx !== null) guides.push({ axis: 'x', at: gx, from: sr.y, to: sr.y + sr.h });
  if (gy !== null) guides.push({ axis: 'y', at: gy, from: sr.x, to: sr.x + sr.w });
  return { dx, dy };
}

function onDragMove(e: PointerEvent): void {
  if (!drag || (drag.pointerId !== undefined && e.pointerId !== drag.pointerId)) return;
  if (pinch) return;
  if (drag.kind === 'erase') { eraseAt(e, drag); return; }
  if (drag.kind === 'pen') { if (Math.hypot(e.pageX - drag.x0, e.pageY - drag.y0) * scale >= 1) drag.moved = true; moveInk(e); return; }
  if (drag.kind === 'lasso') {
    const p = drag.pts!;
    for (const ev of e.getCoalescedEvents?.() ?? [e]) {
      const q = p[p.length - 1];
      if (Math.hypot(ev.pageX - q[0], ev.pageY - q[1]) * scale >= 3) { p.push([ev.pageX, ev.pageY]); drag.moved = true; }
    }
    draw();
    return;
  }
  // (a guide follows the pointer from the start: it does not wait for the few px a drag needs; Ctrl / ⌘ held: no snapping)
  if (drag.kind === 'guide') { drag.moved = true; moveGuideDrag(e.pageX, e.pageY, e.ctrlKey || e.metaKey); return; }
  const dx = e.pageX - drag.x0, dy = e.pageY - drag.y0;
  if (!drag.moved && Math.hypot(dx, dy) * scale < (drag.pointerType === 'touch' ? 6 : 3)) return;
  if (!drag.moved) {
    drag.moved = true;
    if (drag.hold) clearTimeout(drag.hold);
    if (drag.kind === 'move' || drag.kind === 'resize' || drag.kind === 'rotate' || drag.kind === 'end') { drag.told = true; post({ ol: 'dragging', on: true }); }
    if (drag.kind !== 'pan') {
      document.documentElement.classList.add('ol-dragging');
      // the cursor of what is dragged stays on wherever the pointer goes (Safari keeps the cursor it had at the press)
      const b = drag.kind === 'resize' && drag.els[0] ? boxOf(drag.els[0].el) : null;
      const cur = drag.kind === 'move' || drag.kind === 'end' ? MOVE_CURSOR : drag.kind === 'rotate' ? ROT_CURSOR : b && drag.handle ? cursorFor(drag.multi ? drag.handle.slice(1) : drag.handle, drag.multi ? 0 : b.a) : drag.kind === 'draw' ? 'crosshair' : '';
      if (dragCss && cur) dragCss.textContent = `html.ol-dragging, html.ol-dragging * { cursor: ${cur} !important; }`;
    }
  }
  if (drag.kind === 'pan') {
    // in the screen's px: the frame moves under the finger, its own px would take back each step the step before made
    const last = drag.last ?? { x: e.clientX, y: e.clientY }, ls = drag.ls ?? { x: e.screenX, y: e.screenY };
    if (isSolo()) post({ ol: 'pan', dx: e.screenX - ls.x, dy: e.screenY - ls.y, finger: true, screen: true });
    else scrollBy(0, last.y - e.clientY);
    if (!isSolo() && ls.x !== e.screenX) post({ ol: 'pan', dx: e.screenX - ls.x, screen: true });
    drag.last = { x: e.clientX, y: e.clientY };
    drag.ls = { x: e.screenX, y: e.screenY };
    return;
  }
  if (drag.kind === 'draw' || drag.kind === 'marquee') {
    drawBox = { x: Math.min(drag.x0, e.pageX), y: Math.min(drag.y0, e.pageY), w: Math.abs(dx), h: Math.abs(dy) };
    if (drag.kind === 'draw' && (tool === 'line' || tool === 'arrow')) {
      let ex = e.pageX, ey = e.pageY;
      // Shift: horizontal, vertical or at 45°
      if (e.shiftKey) { const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), l = Math.hypot(dx, dy); ex = drag.x0 + Math.cos(a) * l; ey = drag.y0 + Math.sin(a) * l; }
      drag.pts = [[drag.x0, drag.y0], [ex, ey]];
      drawBox = null;
      connHover(ex - scrollX, ey - scrollY, ex, ey, false);
    } else if (drag.kind === 'draw' && e.shiftKey && tool !== 'text' && tool !== 'formula') { const m = Math.max(drawBox.w, drawBox.h); drawBox = { x: drag.x0 + (dx < 0 ? -m : 0), y: drag.y0 + (dy < 0 ? -m : 0), w: m, h: m }; }
    draw();
    return;
  }
  if (drag.kind === 'move') {
    let ddx = dx, ddy = dy;
    if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) ddy = 0; else ddx = 0; }
    if (!e.ctrlKey && !e.metaKey && drag.els.length) {
      const u = union(drag.els.map(d => d.r0));
      const s = snap({ ...u, x: u.x + ddx, y: u.y + ddy }, new Set(drag.els.map(d => d.el)), slideOf(drag.els[0].el), { x: true, y: true });
      ddx += s.dx; ddy += s.dy;
    } else guides = [];
    for (const d of drag.els) placeLive(d, ddx, ddy);
  } else if (drag.kind === 'resize' && drag.multi) {
    resizeMany(drag, dx, dy, e.shiftKey);
  } else if (drag.kind === 'resize') {
    const d = drag.els[0];
    resizeLive(d, drag.handle!, dx, dy, e.shiftKey || d.el.localName === 'img' || d.el.classList.contains('ol-crop') || d.el.hasAttribute('data-ol-qr') || !!d.members, e.ctrlKey || e.metaKey);
  } else if (drag.kind === 'rotate' && drag.multi) {
    rotateMany(drag, e);
  } else if (drag.kind === 'rotate') {
    const r = drag.rot!;
    let a = r.a0 + Math.atan2(e.pageY - r.cy, e.pageX - r.cx) * 180 / Math.PI - r.p0;
    a = ((a % 360) + 540) % 360 - 180;
    if (e.shiftKey) a = Math.round(a / 15) * 15;
    else for (const k of [-180, -90, 0, 90, 180]) if (Math.abs(a - k) < 3) a = k;
    if (Math.abs(a) === 180) a = 180;
    const pd = drag.els[0].part;
    if (pd) setForm(drag.els[0].el, { ...pd.form, a: pd.form.a + pd.flip * (a - r.a0) * Math.PI / 180 });
    else drag.els[0].el.style.setProperty('rotate', a ? `${Math.round(a * 10) / 10}deg` : '0deg');
  } else if (drag.kind === 'end') {
    const line = lineOf(drag.els[0].el);
    if (line) {
      const m = line.getScreenCTM();
      if (m) {
        const inv = m.inverse();
        const cx = e.clientX, cy = e.clientY;
        const ux = inv.a * cx + inv.c * cy + inv.e, uy = inv.b * cx + inv.d * cy + inv.f;
        line.setAttribute(drag.handle === 'p0' ? 'x1' : 'x2', String(Math.round(ux * 10) / 10));
        line.setAttribute(drag.handle === 'p0' ? 'y1' : 'y2', String(Math.round(uy * 10) / 10));
      }
    }
  }
  draw();
}

export function union(rs: Rect[]): Rect {
  const x = Math.min(...rs.map(r => r.x)), y = Math.min(...rs.map(r => r.y));
  return { x, y, w: Math.max(...rs.map(r => r.x + r.w)) - x, h: Math.max(...rs.map(r => r.y + r.h)) - y };
}

/** moved by (dx, dy) document px, live */
export function placeLive(d: DragEl, dx: number, dy: number): void {
  if (d.part) {
    const m = d.part.Pinv, f = d.part.form;
    setForm(d.el, { ...f, p: [f.p[0] + m.a * dx + m.c * dy, f.p[1] + m.b * dx + m.d * dy] });
    return;
  }
  if (isSvgPart(d.el)) {
    // in the coordinates of the shape's parent: a translate before what it had
    const parent = d.el.parentNode as SVGGraphicsElement;
    const m = parent?.getScreenCTM?.();
    if (!m) return;
    const inv = m.inverse();
    const ux = inv.a * dx + inv.c * dy, uy = inv.b * dx + inv.d * dy;
    const t = `translate(${Math.round(ux * 100) / 100} ${Math.round(uy * 100) / 100})`;
    d.el.setAttribute('transform', d.transform0 ? `${t} ${d.transform0}` : t);
    return;
  }
  const st = d.el.style;
  if (cs(d.el).position === 'static' && !d.inline.get('position')) st.setProperty('position', 'relative');
  const relStatic = st.getPropertyValue('position') === 'relative' && !d.inline.get('position');
  const l0 = relStatic ? 0 : d.left0, t0 = relStatic ? 0 : d.top0;
  st.setProperty('left', `${l0 + dx}px`);
  st.setProperty('top', `${t0 + dy}px`);
}

/** a part of a drawing resized by a handle: scaled in its own axes, the opposite side where it was */
function resizePart(d: DragEl, h: string, dx: number, dy: number, keepRatio: boolean): void {
  const { box: b, form: f, Pinv } = d.part!;
  guides = [];
  const [ldx, ldy] = b.a ? rot(dx, dy, -b.a) : [dx, dy];
  let w = b.w, hh = b.h;
  if (h.includes('e')) w = b.w + ldx;
  if (h.includes('w')) w = b.w - ldx;
  if (h.includes('s')) hh = b.h + ldy;
  if (h.includes('n')) hh = b.h - ldy;
  if (keepRatio && h.length === 2 && b.w > 0 && b.h > 0) hh = w * (b.h / b.w);
  const min = 2 / scale;
  w = Math.max(min, w); hh = Math.max(min, hh);
  const kx = b.w > 0 ? w / b.w : 1, ky = b.h > 0 ? hh / b.h : 1;
  const sx = h.includes('e') ? 1 : h.includes('w') ? -1 : 0, sy = h.includes('s') ? 1 : h.includes('n') ? -1 : 0;
  const [ox, oy] = rot(sx * (w - b.w) / 2, sy * (hh - b.h) / 2, b.a);
  const c = Pinv.transformPoint(new DOMPoint(b.cx + ox, b.cy + oy));
  setForm(d.el, { ...f, sx: f.sx * kx, sy: f.sy * ky, p: [c.x, c.y] });
}

export function resizeLive(d: DragEl, h: string, dx: number, dy: number, keepRatio: boolean, noSnap: boolean): void {
  if (d.part) { resizePart(d, h, dx, dy, keepRatio); return; }
  // a rotated box: the drag in its own axes; the opposite side stays where it is on the page
  const a = d.angle;
  const [ldx, ldy] = a ? rot(dx, dy, -a) : [dx, dy];
  let w = d.w0, hh = d.h0;
  if (h.includes('e')) w = d.w0 + ldx;
  if (h.includes('w')) w = d.w0 - ldx;
  if (h.includes('s')) hh = d.h0 + ldy;
  if (h.includes('n')) hh = d.h0 - ldy;
  if (keepRatio && h.length === 2 && d.w0 > 0 && d.h0 > 0) hh = w * (d.h0 / d.w0);
  w = Math.max(4, w); hh = Math.max(4, hh);
  let l: number, t: number;
  if (!a) {
    l = h.includes('w') ? d.left0 + (d.w0 - w) : d.left0;
    t = h.includes('n') ? d.top0 + (d.h0 - hh) : d.top0;
    if (!noSnap) {
      const r = { x: d.r0.x + (l - d.left0), y: d.r0.y + (t - d.top0), w: w + (d.r0.w - d.w0), h: hh + (d.r0.h - d.h0) };
      const s = snap(r, new Set([d.el]), slideOf(d.el), { x: true, y: true });
      if (h.includes('e')) w += s.dx; else if (h.includes('w')) { w -= s.dx; l += s.dx; }
      if (h.includes('s')) hh += s.dy; else if (h.includes('n')) { hh -= s.dy; t += s.dy; }
    } else guides = [];
  } else {
    guides = [];
    const sx = h.includes('e') ? 1 : h.includes('w') ? -1 : 0, sy = h.includes('s') ? 1 : h.includes('n') ? -1 : 0;
    const [cx, cy] = rot(sx * (w - d.w0) / 2, sy * (hh - d.h0) / 2, a);
    l = d.left0 + cx - (w - d.w0) / 2;
    t = d.top0 + cy - (hh - d.h0) / 2;
  }
  const st = d.el.style;
  st.setProperty('width', `${w}px`);
  // Percentage translate anchors move when width changes. Compensate so the opposite resize
  // handle stays still; moving the object later still keeps its intrinsic width untouched.
  l += anchorFraction(d.el) * (w - d.w0);
  if (fixedHeight(d.el) || h === 'n' || h === 's') st.setProperty('height', `${hh}px`);
  if (d.inner && d.w0 > 0) {
    // a cropped picture grows with its frame (what shows of it stays the same)
    const k = w / d.w0;
    d.inner.img.style.setProperty('left', `${d.inner.l * k}px`);
    d.inner.img.style.setProperty('top', `${d.inner.t * k}px`);
    d.inner.img.style.setProperty('width', `${d.inner.w * k}px`);
  }
  if (d.members && d.w0 > 0 && d.h0 > 0) {
    const kx = w / d.w0, ky = fixedHeight(d.el) || h === 'n' || h === 's' ? hh / d.h0 : 1;
    for (const m of d.members) {
      const ms = m.el.style;
      ms.setProperty('left', `${m.left0 * kx}px`);
      ms.setProperty('top', `${m.top0 * ky}px`);
      ms.setProperty('width', `${m.w0 * kx}px`);
      if (fixedHeight(m.el)) ms.setProperty('height', `${m.h0 * ky}px`);
    }
  }
  const pos = cs(d.el).position;
  if (pos !== 'static' && !inGroupLayout(d.el) && (h.includes('w') || h.includes('n') || a || anchorFraction(d.el))) { st.setProperty('left', `${l}px`); st.setProperty('top', `${t}px`); }
}

function onDragEnd(e: PointerEvent): void {
  const owner = drag;
  // The capture-phase handler only belongs to a drag while its owner is active.
  // In particular, an unrelated/stale cancellation must not create telemetry.
  if (!owner || owner.pointerId === undefined || e.pointerId !== owner.pointerId) return;
  const canceled = e.type !== 'pointerup';
  if (canceled && !endingInterruptedDrag) {
    postGestureReliability(e.type === 'lostpointercapture' ? 'gesture.capture-lost' : 'gesture.cancelled', owner.pointerType);
  }
  release();
  const d = drag;
  drag = null;
  guides = [];
  if (!d) return;
  if (d.hold) clearTimeout(d.hold);
  if (d.told) post({ ol: 'dragging', on: false });
  if (d.kind === 'guide') { endGuideDrag(canceled || state.version === null); return; }
  if (d.kind === 'pan') {
    if (d.moved && isSolo()) post({ ol: 'panEnd', cancel: canceled });
    // drawing, a finger's tap (fingers move the slide, only the pen draws): the editor shows its bars, or puts them away
    if (!d.moved && !canceled && d.pointerType === 'touch' && (tool === 'pen' || tool === 'eraser' || tool === 'lasso') && isSolo() && performance.now() - (d.t0 ?? 0) < 400) post({ ol: 'fingerTap' });
    // a tap on nothing: the selection goes; on an object: that one is selected — an empty placeholder takes the caret (Google Slides')
    if (!d.moved && !e.shiftKey && !canceled) {
      selected = d.tap ? [d.tap] : []; report();
      if (d.tap && isEmptyPh(d.tap) && !isPicturePh(d.tap) && !isLocked(d.tap) && tapPlaceholder(d.tap, e)) return;
    }
    draw();
    return;
  }
  if (d.kind === 'lasso') { if (!canceled) endLasso(d, e); else draw(); return; }
  if (d.kind === 'erase') {
    const gone = d.erased ?? [];
    if (canceled || state.version === null) { for (const el of gone) (el as HTMLElement | SVGElement).style.visibility = ''; if (d.cut) uncut(d.cut); return; }
    // one change for the whole rub (one undo brings them all back): what it cut of strokes, the strokes it took whole
    if (d.cut) for (const p of [...d.cut.keys()]) if (gone.some(g => g.contains(p))) d.cut.delete(p);
    const ops = d.cut ? cutOps(d.cut) : [];
    const paths = gone.map(pathOf).filter((p): p is Path => !!p);
    const rm = ops.find(o => o.t === 'remove');
    if (rm && rm.t === 'remove') rm.paths.push(...paths); else if (paths.length) ops.push({ t: 'remove', paths });
    if (ops.length) commit(ops);
    // back to the pen after erasing (GoodNotes' auto-deselect), with the eraser in hand (not the pen's other end)
    if (tool === 'eraser' && inkStyle.eraser?.back && (ops.length || d.moved)) { setTool('pen'); post({ ol: 'toolBack', tool: 'pen' }); }
    return;
  }
  if (d.kind === 'pen') { if (canceled) dropInk(); else endInk(e); return; }
  if (canceled) { for (const x of d.els) revertLive(x); drawBox = null; draw(); return; }
  if (d.kind === 'draw') {
    const box = drawBox;
    drawBox = null;
    draw();
    finishDraw(d, box, e);
    return;
  }
  if (d.kind === 'marquee') {
    const box = drawBox;
    drawBox = null;
    const scope = d.slide ?? (state.kind !== 'page' ? null : document.body);
    if (box && d.moved && scope) {
      const inside = (scope === document.body ? Array.from(scope.children).filter(c => srcOf.has(c) && !isForeign(c) && !c.classList.contains('notes')) : objectsOn(scope)).filter(c => { const r = docRect(c); return r.w && r.h && r.x < box.x + box.w && r.x + r.w > box.x && r.y < box.y + box.h && r.y + r.h > box.y; });
      selected = e.shiftKey ? [...new Set([...selected, ...inside])] : inside;
      report();
    }
    draw();
    return;
  }
  if (!d.moved) {
    // a click in a table: its cell is typed in (a drag moves the table) — table.ts
    if (d.kind === 'move' && d.clicked && selected.length === 1 && !e.shiftKey && tool === 'select' && tableClick(d.clicked, e)) return;
    // a click on an empty placeholder: the caret in it (a picture's, clicked again: a picture for it)
    if (d.kind === 'move' && d.clicked && selected.length === 1 && !e.shiftKey && isEmptyPh(d.clicked) && !isLocked(d.clicked)
      && (!isPicturePh(d.clicked) || d.again) && tapPlaceholder(d.clicked, e)) return;
    // a click on one of several selected objects: that one alone (PowerPoint's); a drag would have moved them all
    if (d.kind === 'move' && d.clicked && selected.length > 1 && !e.shiftKey) { selected = [d.clicked]; report(); }
    // a click on the object already selected: resize handles ⇄ rotation arrows (Inkscape)
    else if (d.kind === 'move' && d.again && d.clicked && !e.shiftKey && rotatable(d.clicked) && !lineOf(d.clicked) && !isLocked(d.clicked)) rotating = rotating === d.clicked ? null : d.clicked;
    draw();
    return;
  }
  if (d.kind === 'rotate' && d.multi) {
    const ops: HtmlOp[] = [];
    for (const x of d.els) {
      const op = styleOp(x);
      if (op) ops.push(op);
      const path = pathOf(x.el), a = parseFloat(x.el.style.getPropertyValue('rotate')) || 0;
      if (path) ops.push({ t: 'style', path, set: { rotate: a ? `${Math.round(a * 10) / 10}deg` : null } });
    }
    commit([...ops, ...refitGroups(d.els.map(x => x.el))]);
    draw();
    return;
  }
  if (d.kind === 'rotate' && d.els[0]?.part) {
    const op = styleOp(d.els[0]);
    if (op) commit([op]);
    draw();
    return;
  }
  if (d.kind === 'rotate') {
    const x = d.els[0];
    const v = x.el.style.getPropertyValue('rotate');
    const a = parseFloat(v) || 0;
    const path = pathOf(x.el);
    if (path) commit([{ t: 'style', path, set: { rotate: a ? `${Math.round(a * 10) / 10}deg` : null } }, ...refitGroups([x.el])]);
    draw();
    return;
  }
  if (d.kind === 'end') {
    const op = lineOp(d.els[0].el);
    if (op) commit([op, ...refitGroups([d.els[0].el])]);
    draw();
    return;
  }
  if (d.copy && d.kind === 'move') { commitCopies(d.els); draw(); return; }
  const ops: HtmlOp[] = [];
  for (const x of d.els) {
    const op = styleOp(x);
    if (op) ops.push(op);
    const aside = asideOp(x.el);
    if (aside) ops.push(aside);
    if (d.kind === 'resize' && x.inner) {
      const ip = pathOf(x.inner.img);
      const ist = x.inner.img.style;
      if (ip) ops.push({ t: 'style', path: ip, set: { left: `${Math.round(parseFloat(ist.left))}px`, top: `${Math.round(parseFloat(ist.top))}px`, width: `${Math.round(parseFloat(ist.width))}px` } });
    }
    for (const m of x.members ?? []) { const op = styleOp(m); if (op) ops.push(op); }
    if (d.kind === 'resize') for (const el of [x.el, ...(x.members ?? []).map(m => m.el)]) {
      const op = rememberTextLines(el); if (op) ops.push(op);
    }
  }
  // an object of a group moved or resized: the group fits around its objects again
  commit([...ops, ...refitGroups(d.els.map(x => x.el))]);
  draw();
}

/** the canvas beside the slide shown (solo.ts, a deck's): what is drawn there is that slide's */
function besideSlide(): HTMLElement | null {
  return isSolo() && state.kind === 'deck' ? slides()[soloIndex()] ?? null : null;
}

/**
 * An object of the slide shown moved wholly beside it, or back onto it: marked so (ASIDE_ATTR) — what
 * lies beside a slide is never presented, printed or in the thumbnails (PowerPoint's pasteboard).
 */
function asideOp(el: Element): HtmlOp | null {
  const slide = besideSlide();
  if (!slide || el.parentElement !== slide) return null;
  const s = slide.getBoundingClientRect(), r = el.getBoundingClientRect();
  const beside = r.right <= s.left || r.left >= s.right || r.bottom <= s.top || r.top >= s.bottom;
  const path = pathOf(el);
  if (!path || beside === el.hasAttribute(ASIDE_ATTR)) return null;
  return { t: 'attr', path, name: ASIDE_ATTR, value: beside ? '' : null };
}

/** A tool switch or lost window focus ends the in-flight gesture as a cancellation. */
function cancelDrag(): void {
  if (!drag) return;
  const pointerType = drag.pointerType;
  const wasEndingInterrupted = endingInterruptedDrag;
  endingInterruptedDrag = true;
  try { onDragEnd(new PointerEvent('pointercancel', { pointerId: drag.pointerId ?? -1 })); }
  finally { endingInterruptedDrag = wasEndingInterrupted; }
  postGestureReliability('gesture.interrupted', pointerType);
}

/** Alt+drag: copies where the drag ended, the originals back where they were */
function commitCopies(els: DragEl[]): void {
  const byParent: { path: Path; html: string }[] = [];
  for (const x of els) {
    const op = styleOp(x);
    revertLive(x);
    const path = pathOf(x.el);
    const src = srcOf.get(x.el);
    if (!path || !src || !op || op.t !== 'style' && op.t !== 'attr') continue;
    const copy = src.cloneNode(true) as Element;
    copy.removeAttribute('id');
    if (op.t === 'style') for (const [k, v] of Object.entries(op.set)) { const st = (copy as HTMLElement).style; if (v === null) st.removeProperty(k); else st.setProperty(k, v); }
    else if (op.value === null) copy.removeAttribute(op.name); else copy.setAttribute(op.name, op.value);
    byParent.push({ path, html: copy.outerHTML });
  }
  if (!byParent.length) return;
  byParent.sort((a, b) => a.path[a.path.length - 1] - b.path[b.path.length - 1]);
  const ops: HtmlOp[] = byParent.map(c => ({ t: 'insert', parent: c.path.slice(0, -1), index: c.path[c.path.length - 1] + 1, html: c.html }));
  // where the copies end up: each after its original, the earlier copies shifting the later ones
  const sel: Path[] = byParent.map((c, k) => [...c.path.slice(0, -1), c.path[c.path.length - 1] + 1 + k]);
  commit(ops, { select: sel });
}

/** a line whose end was dragged, written anew: its box around both ends, the ends in it */
function lineOp(svg: HTMLElement): HtmlOp | null {
  const line = lineOf(svg);
  const path = pathOf(svg);
  const src = srcOf.get(svg);
  const ends = line && lineEnds(line);
  if (!line || !path || !src || !ends) return null;
  const parent = containerOf(svg);
  const loc = ends.map(([x, y]) => slidePoint(parent, x, y));
  const minX = Math.min(loc[0][0], loc[1][0]), minY = Math.min(loc[0][1], loc[1][1]);
  const W = Math.max(1, Math.round(Math.abs(loc[0][0] - loc[1][0]))), H = Math.max(1, Math.round(Math.abs(loc[0][1] - loc[1][1])));
  const copy = src.cloneNode(true) as Element;
  const st = (copy as unknown as HTMLElement).style;
  st.setProperty('left', `${Math.round(minX)}px`); st.setProperty('top', `${Math.round(minY)}px`);
  st.setProperty('width', `${W}px`); st.setProperty('height', `${H}px`);
  if (!st.getPropertyValue('overflow')) st.setProperty('overflow', 'visible');
  copy.setAttribute('viewBox', `0 0 ${W} ${H}`);
  copy.removeAttribute('width'); copy.removeAttribute('height');
  const sl = Array.from(copy.querySelectorAll('line')).find(l => !l.closest('defs, marker, symbol'));
  if (!sl) return null;
  const r1 = (n: number) => String(Math.round(n * 10) / 10);
  sl.setAttribute('x1', r1(loc[0][0] - minX)); sl.setAttribute('y1', r1(loc[0][1] - minY));
  sl.setAttribute('x2', r1(loc[1][0] - minX)); sl.setAttribute('y2', r1(loc[1][1] - minY));
  return { t: 'outer', path, html: copy.outerHTML };
}

/* ------------------------------------------------------------------ touch: panning and pinching */

const touches = new Map<number, { x: number; y: number; sx: number; sy: number; t0?: number; x0?: number; y0?: number }>();
let pinch: { d: number; mx: number; my: number; smx: number; smy: number } | null = null;
/** a web page's pinch: where it began, how far it has zoomed, pan or zoom (gestures.ts) */
let pinch0: { d: number; smx: number; smy: number; f: number; lock: PinchLock } | null = null;

/** the two fingers' distance (on the screen) and middle (in the frame and on the screen) */
function touchGeom(): { d: number; mx: number; my: number; smx: number; smy: number } | null {
  const ps = [...touches.values()];
  if (ps.length < 2) return null;
  const [a, b] = ps;
  return { d: Math.hypot(a.sx - b.sx, a.sy - b.sy) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, smx: (a.sx + b.sx) / 2, smy: (a.sy + b.sy) / 2 };
}

/** a drag the first finger began is given up (a second finger came) */
function dropDrag(): void {
  if (!drag) return;
  postGestureReliability('gesture.interrupted', drag.pointerType);
  if (drag.kind === 'pen') dropInk();
  for (const x of drag.els) revertLive(x);
  if (drag.kind === 'erase') for (const el of drag.erased ?? []) (el as HTMLElement | SVGElement).style.visibility = '';
  if (drag.hold) clearTimeout(drag.hold);
  if (drag.told) post({ ol: 'dragging', on: false });
  if (drag.kind === 'pan' && drag.moved) post({ ol: 'panEnd', cancel: true });
  release(); drag = null; drawBox = null; guides = []; draw();
}

function onWindowBlur(): void {
  const interruptedPointer = drag?.pointerType;
  const interruptedTouch = touches.size > 0 || pinch !== null || tri !== null;
  cancelDrag();
  if (interruptedTouch && interruptedPointer !== 'touch') postGestureReliability('gesture.interrupted', 'touch');
  if (bezierPointerId !== null) { clearBezierPointer(); penCancelPress(); }
  if (penOn !== null) { penOn = null; penOffAt = performance.now(); post({ ol: 'penDown', down: false }); }
  if (pinch) { if (isSolo()) post({ ol: 'pinch', phase: 'cancel', pts: [] }); pinch = null; pinch0 = null; }
  tri = null; touches.clear(); palms.clear();
}

/** the two fingers of a pinch: in the frame's px and on the screen */
const pinchPts = () => [...touches.values()].slice(0, 2).map(p => ({ x: p.x, y: p.y, sx: p.sx, sy: p.sy }));

/** two fingers tapped together undo (GoodNotes'): when the second came down, where both were (screen px), whether either moved */
let twoTap: { t0: number; at: Map<number, { sx: number; sy: number }>; moved: boolean } | null = null;

function startPinch(): void {
  dropDrag();
  const ts = [...touches.values()];
  twoTap = ts.length === 2 && Math.abs((ts[0].t0 ?? 0) - (ts[1].t0 ?? 0)) < 150 ? { t0: performance.now(), at: new Map([...touches].map(([id, p]) => [id, { sx: p.sx, sy: p.sy }])), moved: false } : null;
  pinch = touchGeom();
  pinch0 = pinch && { d: pinch.d, smx: pinch.smx, smy: pinch.smy, f: 1, lock: pinchLock() };
  // one slide: the editor zooms and moves it, from where the fingers were at the start (absolute — no step undoes the last)
  if (pinch && isSolo()) post({ ol: 'pinch', phase: 'start', pts: pinchPts() });
}

function onTouchMove(e: PointerEvent): void {
  if (!touches.has(e.pointerId)) return;
  touches.set(e.pointerId, { ...touches.get(e.pointerId)!, x: e.clientX, y: e.clientY, sx: e.screenX, sy: e.screenY });
  if (twoTap && !twoTap.moved) { const o = twoTap.at.get(e.pointerId); if (o && Math.hypot(e.screenX - o.sx, e.screenY - o.sy) > 10) twoTap.moved = true; }
  if (tri) { moveTri(); return; }
  if (!pinch) return;
  if (isSolo()) { post({ ol: 'pinch', phase: 'move', pts: pinchPts() }); return; }
  const g = touchGeom();
  if (!g) return;
  // a web page: step by step, measured on the screen (the frame's px change with each step); a pan zooms not at all
  const z = pinch0 ? pinchFactor(pinch0.lock, pinch0.d, g.d, Math.hypot(g.smx - pinch0.smx, g.smy - pinch0.smy)) : 1;
  const f = pinch0 ? z / pinch0.f : 1;
  if (Math.abs(f - 1) > 0.002) { post({ ol: 'zoom', factor: f, clientX: g.mx, clientY: g.my, pageY: g.my + scrollY }); if (pinch0) pinch0.f = z; }
  scrollBy(0, (pinch.smy - g.smy) / scale);
  if (g.smx !== pinch.smx) post({ ol: 'pan', dx: g.smx - pinch.smx, screen: true });
  pinch = g;
}

function onTouchUp(e: PointerEvent): void {
  if (e.pointerType === 'pen' && e.pointerId === penOn) { penOn = null; penOffAt = performance.now(); post({ ol: 'penDown', down: false }); }
  if (e.pointerType !== 'touch') return;
  palms.delete(e.pointerId);
  if (e.pointerId === lassoFinger) lassoFinger = null;   // the finger lifted: the pen inks again
  // Implicit capture loss after a normal lift is not a new interruption.
  if (!touches.has(e.pointerId)) return;
  if (e.type !== 'pointerup') {
    // A drag's later-registered capture handler reports the same terminal event.
    // Touch-only pinch/tri contacts have no drag owner, so this handler reports them.
    if (!(drag && drag.pointerId === e.pointerId && drag.pointerType === e.pointerType)) {
      postGestureReliability(e.type === 'lostpointercapture' ? 'gesture.capture-lost' : 'gesture.cancelled', e.pointerType);
    }
    // Interruption discards every contact. In particular, the last cancellation
    // must not turn a partial pinch into a committed zoom or a three-finger Undo.
    if (pinch && isSolo()) post({ ol: 'pinch', phase: 'cancel', pts: [] });
    touches.clear();
    pinch = null; pinch0 = null; tri = null; twoTap = null;
    return;
  }
  touches.delete(e.pointerId);
  if (tri) { if (!touches.size) endTri(); return; }
  // both fingers up again at once, neither having moved: undo
  if (twoTap && !touches.size) { const g = twoTap; twoTap = null; if (!g.moved && performance.now() - g.t0 < 320) post({ ol: 'history', redo: false }); }
  if (touches.size < 2 && pinch) {
    if (isSolo()) post({ ol: 'pinch', phase: 'end', pts: [] });
    pinch = null; pinch0 = null;
  }
}

/* ------------------------------------------------------------------ three fingers: undo, redo */

/** three fingers down: where their middle was (screen px), when, how far it went */
let tri: { t0: number; x0: number; y0: number; x: number; y: number } | null = null;
const triMid = () => { const ps = [...touches.values()]; return { x: ps.reduce((a, p) => a + p.sx, 0) / ps.length, y: ps.reduce((a, p) => a + p.sy, 0) / ps.length }; };

function startTri(): void {
  dropDrag();
  if (pinch) postGestureReliability('gesture.interrupted', 'touch');
  if (pinch && isSolo()) post({ ol: 'pinch', phase: 'cancel', pts: [] });
  pinch = null; pinch0 = null;
  const m = triMid();
  twoTap = null;
  tri = { t0: performance.now(), x0: m.x, y0: m.y, x: m.x, y: m.y };
}

function moveTri(): void {
  // (the middle of all three: when one lifts first, the others' middle is not where the hand went)
  if (!tri || touches.size < 3) return;
  const m = triMid();
  tri.x = m.x; tri.y = m.y;
}

/** all fingers up: undo or redo (gestures.ts triGesture) */
function endTri(): void {
  const g = tri;
  tri = null;
  if (!g) return;
  const h = triGesture(g.x - g.x0, g.y - g.y0, performance.now() - g.t0);
  if (h) post({ ol: 'history', redo: h === 'redo' });
}

/* ------------------------------------------------------------------ Draw: the stroke as it is drawn */

/** a Pencil drew here: fingers move the slide from now on, they do not draw */
let penSeen = false;
/** fingers move the slide, only the pen draws: as the editor says (a Pencil has drawn in this browser, `fingers` in the pen's settings), else once one has here */
const fingersPan = () => inkStyle.fingers === 'pan' || (inkStyle.fingers !== 'draw' && penSeen);

/**
 * Palm rejection (GoodNotes'): the hand resting on the screen while the Pencil writes makes touches
 * too — often two or three, which pinched (and dropped the stroke) or undid. A touch is the palm's
 * when it comes down while the pen is on the screen or just after it lifts, or is as broad as a palm;
 * those already down when the pen lands are taken for the palm then, and what they began is undone
 * (a pinch put back, a pull let go). The palm's touches count for nothing until they lift.
 */
let penOn: number | null = null, penOffAt = -1e9;
const palms = new Set<number>();
const PALM_AFTER = 400;

type GestureReliabilityEvent = Extract<ReliabilityEvent, 'gesture.cancelled' | 'gesture.capture-lost' | 'gesture.interrupted' | 'gesture.palm-ignored'>;

/** The only reliability payload this opaque runtime sends: a fixed event and finite pointer class. */
function postGestureReliability(event: GestureReliabilityEvent, pointerType?: string): void {
  const pointer: ReliabilityPointer = pointerType === 'touch' || pointerType === 'pen' || pointerType === 'mouse' ? pointerType : 'none';
  post({ ol: 'reliability', event, pointer });
}

/** Record one ignored touch per active pointer contact; repeated downs cannot inflate the count. */
function ignorePalmContact(pointerId: number): void {
  if (palms.has(pointerId)) return;
  palms.add(pointerId);
  postGestureReliability('gesture.palm-ignored', 'touch');
}

/**
 * How broad a contact is the palm's, not a finger's (px on the screen, as far as the page can tell):
 * a fingertip on an iPad is some 40–65 pt across, more in CSS px with the interface zoomed out — the
 * old 46 took the user's fingers for the palm (the user, 25 Oct 2026: "swiping between slides still
 * doesn't work"); the side of a hand is twice as broad. Whether WebKit's width inside the scaled frame
 * is the page's px or the screen's is not known: the smaller reading counts, a palm missed being the
 * lesser harm (the pen landing still takes the touches down then for the palm's).
 */
const PALM_W = 110;

function isPalm(e: PointerEvent): boolean {
  if (penOn !== null || performance.now() - penOffAt < PALM_AFTER) return true;
  // (a contact as broad as a palm, where the browser says how broad: the iPad's)
  const w = Math.max(e.width || 0, e.height || 0);
  if (!fingersPan() || w * Math.min(1, scale) <= PALM_W) return false;
  // (said, anonymously: how broad the touches taken for the palm are on the real screens)
  post({ ol: 'palm', contact: Math.round(w), contactH: Math.round(Math.min(e.width || 0, e.height || 0)), scale: Math.round(scale * 100) / 100 });
  return true;
}

/** the finger resting on the screen that makes the Pencil's strokes lassos, until it lifts (core/fingerlasso.ts) */
let lassoFinger: number | null = null;

function penLands(e: PointerEvent): void {
  if (!penSeen) { penSeen = true; post({ ol: 'pencil' }); }
  penOn = e.pointerId;
  post({ ol: 'penDown', down: true });
  if (!touches.size) return;
  // one finger resting since before the pen came down — not the palm (broad, or with the pen), not two (a pinch)
  if (lassoFinger === null && touches.size === 1 && fingersPan() && (tool === 'pen' || tool === 'eraser') && !tri && !pinch) {
    const [id, c] = [...touches.entries()][0];
    if (fingerHoldsLasso([{ x0: c.x0 ?? c.sx, y0: c.y0 ?? c.sy, x: c.sx, y: c.sy, t0: c.t0 ?? 0 }], performance.now())) lassoFinger = id;
  }
  if (drag?.pointerType !== 'touch') postGestureReliability('gesture.interrupted', 'touch');
  for (const id of touches.keys()) ignorePalmContact(id);
  touches.clear();
  tri = null; twoTap = null;
  if (pinch) { if (isSolo()) post({ ol: 'pinch', phase: 'cancel', pts: [] }); pinch = null; pinch0 = null; }
  if (drag && drag.pointerType === 'touch') dropDrag();
}

/**
 * The stroke being drawn: in the page itself, where it will stay and as it will look (freehand.ts) —
 * the pen's points (`t`: the time of the last) and whether they all came in whole px. (Not where the
 * browser expects the pen next: drawn ahead of the pen, the line drew back when it lifted.)
 */
let ink: {
  slide: HTMLElement | null; pts: FreePt[]; client: [number, number][]; pressure: boolean; svg: SVGSVGElement; g: SVGGElement; frame: number; t: number; whole: boolean;
  /** the frame's px per px of the slide (a poster fitted smaller: less than 1) */
  k: number;
  /** the pointer's kind and its first point's pressure (a trackpad's counts once it changes, pressure.ts) */
  kind: string; p0: number;
  /** scratch-out (core/scratchout.ts): where and since when the pen rests, when the scribble was last judged, the strokes it could erase */
  rest: { x: number; y: number; t: number; timer: ReturnType<typeof setTimeout> | null }; judged: number; cands: { el: Element; pts: [number, number][] }[] | null;
  /** where those were looked for (client px: the scribble's box, widened), and each stroke's points once sampled */
  near: Rect | null; sampled: Map<Element, [number, number][]>;
  /** on a touch screen: its points as the screen had them, for a point far off (core glitch.ts; the editor reports it) */
  watch: StrokeWatch | null;
  /** draw and hold (core/shapesnap.ts): the timer of the pen at rest, the shape it became */
  snapTimer: ReturnType<typeof setTimeout> | null; snapped: Snapped | null;
  /** what the last frame made of the stroke (freehand.ts InkCache): only its end is worked out again */
  cache: InkCache;
  /** a pen's: its moves and the page's frames a second (app/penrate.ts; the editor tells an iPad held to 60 Hz how to change it) */
  rate: ReturnType<typeof penRateMeter> | null;
  /** page px → the slide's, as the slide lay when the stroke began (asked at every move, it made the page lay itself out again) */
  at: (x: number, y: number) => [number, number];
  /** what its paths were set to last (setInkPaths) */
  shown: { w: number; d: string }[];
  /** shown by the editor over the frame while it is drawn (liveInkHost): its number there; 0: in the page */
  live: number;
} | null = null;
/**
 * The editor shows the stroke being drawn over the frame, on the one slide shown, until the pen lifts
 * (DeliverableEditor liveInk): a layer of its own on the editor's canvas, each frame painting the
 * stroke alone. In the page, every frame painted again the strokes under it — on a slide full of
 * handwriting the iPad fell behind the Pencil —; a layer of its own in the page made the whole page a
 * layer, which Safari shows at its own resolution, scaled by the zoom: pixelated (the user, 29 Oct 2026).
 */
let liveHost = false, liveIds = 0;
export function setLiveInkHost(): void { liveHost = true; }
/** the editor's stroke goes once the page shows it (painted: two frames on — or 150 ms on, a frame's frames held back) */
function liveEnd(id: number): void {
  if (!id) return;
  let sent = false;
  const send = () => { if (!sent) { sent = true; post({ ol: 'liveInk', id, end: true }); } };
  requestAnimationFrame(() => requestAnimationFrame(send));
  setTimeout(send, 150);
}
/** strokes drawn and sent to the editor, shown until the page has them (`count`: that many strokes the slide will have then) */
const sentInk: { svg: SVGSVGElement; slide: HTMLElement | null; count: number; timer: ReturnType<typeof setTimeout> }[] = [];
const SVG_NS = 'http://www.w3.org/2000/svg';
const inkCount = (slide: HTMLElement | null) => (slide ?? document.body).querySelectorAll(':scope > svg.ol-ink:not([data-ol-runtime])').length;

function inkPoint(e: PointerEvent, slide: HTMLElement | null): FreePt {
  const [x, y] = ink?.slide === slide ? ink.at(e.pageX, e.pageY) : slide ? slidePoint(slide, e.pageX, e.pageY) : [e.pageX, e.pageY];
  // (a pen's 0: not known — its first and last events; freehand.ts takes the nearest known)
  return [x, y, pointPressure(e)];
}
// (a force click while drawing: no Look Up)
watchForce(() => ink !== null);

const wholePx = (e: PointerEvent) => Number.isInteger(e.clientX) && Number.isInteger(e.clientY);

function startInk(e: PointerEvent, slide: HTMLElement | null): void {
  dropInk();
  penWork.down = true;
  const svg = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
  svg.setAttribute('data-ol-runtime', '');
  svg.setAttribute('class', 'ol-ink');
  svg.setAttribute('aria-hidden', 'true');
  // (the comment pen's: its glow, as the page will show it — review.ts)
  if (inkStyle.comment) svg.setAttribute(COMMENT_INK_ATTR, '');
  const hl = inkStyle.opacity < 1;
  svg.setAttribute('style', `position: absolute; left: 0; top: 0; width: 1px; height: 1px; overflow: visible; pointer-events: none${hl ? '; mix-blend-mode: multiply' : ''}`);
  const g = document.createElementNS(SVG_NS, 'g') as SVGGElement;
  const paint = inkPaint();
  for (const [k, v] of Object.entries(paint)) g.setAttribute(k, v);
  svg.append(g);
  // (shown by the editor while it is drawn, put in the page as the pen lifts: liveHost)
  const live = liveHost && isSolo() ? ++liveIds : 0, o = slideOrigin(slide);
  if (live) post({ ol: 'liveInk', id: live, at: [o.x, o.y], k: o.k, hl, paint });
  else (slide ?? document.body).append(svg);
  ink = { slide, live, at: (x, y) => [(x - o.x) / o.k, (y - o.y) / o.k], shown: [], pts: [inkPoint(e, slide)], client: [[e.clientX, e.clientY]], pressure: e.pointerType === 'pen', svg, g, frame: 0, t: e.timeStamp, whole: wholePx(e), k: docScale(slide ?? document.body), kind: e.pointerType, p0: pointPressure(e),
    rest: { x: e.clientX, y: e.clientY, t: performance.now(), timer: null }, judged: 0, cands: null, near: null, sampled: new Map(), snapTimer: null, snapped: null, cache: {}, rate: e.pointerType === 'pen' ? penRateMeter(e.timeStamp) : null,
    watch: navigator.maxTouchPoints > 0 ? new StrokeWatch('deck', e.pointerType, { w: innerWidth, h: innerHeight }) : null };
  ink.watch?.add(e.clientX, e.clientY, e.timeStamp, 'down', scrollX, scrollY);
  paintInk(true);
}

/** the paint of the stroke's runs, as the page will have it (sourceops.ts objectHtml) */
function inkPaint(): Record<string, string> {
  const a: Record<string, string> = { fill: 'none', stroke: inkStyle.color, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
  if (inkStyle.opacity < 1) a['stroke-opacity'] = String(Math.round(inkStyle.opacity * 100) / 100);
  // (the comment pen's: the editor's copy glows too — DeliverableEditor liveInk)
  if (inkStyle.comment) a['data-comment'] = '1';
  return a;
}

/** the pen moved: every point it passed (the coalesced events), drawn at the next frame */
function moveInk(e: PointerEvent): void {
  if (!ink) return;
  ink.rate?.move();
  const evs = e.getCoalescedEvents?.() ?? [];
  for (const ev of evs.length ? evs : [e]) takeInk(ev, evs.length ? 'coalesced' : 'move');
  // snapped into a shape: it stays while the pen rests; moving on (it only paused, at a corner say) takes the stroke back as drawn
  if (ink.snapped) {
    if (Math.hypot(e.clientX - ink.rest.x, e.clientY - ink.rest.y) * scale <= SNAP_LEAVE_PX) return;
    ink.snapped = null;
  }
  if (!ink.frame) ink.frame = requestAnimationFrame(() => { if (ink) { ink.frame = 0; paintInk(false); } });
  // what the scribble would erase fades as it goes (every ~80 ms); resting the pen asks for it (scratch
  // and hold) — or, over nothing to erase, makes the stroke the shape it was meant to be (draw and hold)
  const now = performance.now(), r = ink.rest;
  if (Math.hypot(e.clientX - r.x, e.clientY - r.y) * scale > SCRATCH_HOLD_PX) {
    if (r.timer) clearTimeout(r.timer);
    if (ink.snapTimer) clearTimeout(ink.snapTimer);
    ink.rest = { x: e.clientX, y: e.clientY, t: now, timer: scribbles() ? setTimeout(() => judgeScratch(true), SCRATCH_HOLD_MS) : null };
    ink.snapTimer = inkStyle.snap !== false ? setTimeout(holdSnap, SNAP_HOLD_MS) : null;
  }
  if (scribbles() && now - ink.judged > 80) judgeScratch(false);
}

/** the pen rested at the end of its stroke: the stroke becomes the shape it was meant to be (core/shapesnap.ts) — not over strokes the scribble would erase */
function holdSnap(): void {
  if (!ink || ink.snapped) return;
  ink.snapTimer = null;
  if (scribbles() && scratchTargets(true).length) return;
  const s = snapShape(ink.pts, { zoom: docScale(ink.slide ?? document.body) * scale });
  if (!s) return;
  ink.snapped = s;
  if (ink.frame) { cancelAnimationFrame(ink.frame); ink.frame = 0; }
  fadeScratch([]);
  setInkPaths(inkPaths(snappedRuns()));
}

/** the snapped shape as the runs of the stroke: one, in the pen's width (the highlighter's straight band) */
const snappedRuns = (): InkRun[] => (ink?.snapped ? [{ w: inkStyle.width, pts: ink.snapped.pts }] : []);

/** scribbling over strokes erases them: on, and the pen (not the highlighter) in hand */
const scribbles = () => inkStyle.scribble !== false && inkStyle.opacity >= 1;

/**
 * The strokes on the scribble's slide it could erase — Draw's, and open unfilled paths, as the eraser
 * takes —, each line sampled every ~3 screen px in the frame's client px (the scribble's). Only Draw's
 * strokes that reach `near` (the scribble's box, widened: scratchOut looks no further): sampling every
 * stroke on a slide full of handwriting stalled the pen, the more so in Safari. Each sampled once
 * (`sampled`) while the scribble goes on.
 */
function scratchCandidates(slide: HTMLElement | null, near: Rect, sampled: Map<Element, [number, number][]>): { el: Element; pts: [number, number][] }[] {
  const out: { el: Element; pts: [number, number][] }[] = [];
  for (const el of Array.from((slide ?? document.body).children)) {
    if (el.localName !== 'svg' || el.hasAttribute('data-ol-runtime') || !srcOf.has(el) || isLocked(el) || !isStrokeArt(el)) continue;
    // (a stroke's <svg> is its box; other drawings may draw beyond theirs)
    if (el.classList.contains('ol-ink')) {
      const r = el.getBoundingClientRect();
      if (r.right < near.x || r.left > near.x + near.w || r.bottom < near.y || r.top > near.y + near.h) continue;
    }
    let pts = sampled.get(el);
    if (!pts) {
      pts = [];
      for (const g of Array.from(el.querySelectorAll('path, polyline'))) {
        const geo = g as SVGGeometryElement, m = geo.getScreenCTM();
        if (!m) continue;
        let len = 0;
        try { len = geo.getTotalLength(); } catch { continue; }
        const n = Math.min(600, Math.max(2, Math.ceil((len * Math.hypot(m.a, m.b) * scale) / 3)));
        for (let i = 0; i <= n; i++) { const q = geo.getPointAtLength((len * i) / n).matrixTransform(m); pts.push([q.x, q.y]); }
      }
      sampled.set(el, pts);
    }
    if (pts.length) out.push({ el, pts });
  }
  return out;
}

/** the box of points (client px) */
function ptsBox(pts: [number, number][]): Rect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** the strokes faded because the scribble would erase them, with the opacity each had */
const scratchFaded = new Map<Element, string>();
function fadeScratch(els: Element[]): void {
  for (const [el, was] of [...scratchFaded]) if (!els.includes(el)) { (el as SVGElement).style.opacity = was; scratchFaded.delete(el); }
  for (const el of els) if (!scratchFaded.has(el)) { scratchFaded.set(el, (el as SVGElement).style.opacity); (el as SVGElement).style.opacity = '0.3'; }
  // the scribble itself grey while it is one (Fluid Inking's feedback)
  const stroke = els.length ? '#8a9099' : inkStyle.color;
  if (ink && ink.g.getAttribute('stroke') !== stroke) {
    ink.g.setAttribute('stroke', stroke);
    if (ink.live) post({ ol: 'liveInk', id: ink.live, paint: { stroke } });
  }
}

/** what the scribble drawn so far would erase (`hold`: the pen rests at its end) */
function scratchTargets(hold: boolean): Element[] {
  if (!ink || !scribbles() || ink.client.length < 12) return [];
  // (the strokes it could erase only once it is shaped as a scribble: sampling every stroke on the slide
  // took long enough, a moment into every stroke, to make the line stall under the pen)
  if (!ink.cands && !scribbleCusps(ink.client, { zoom: scale, width: inkStyle.width, hold })) return [];
  // (the strokes near it, looked for again once it goes beyond where they were: scratchOut's reach is the
  // width and 4 px on screen past the scribble's box, and the dots and tails of what it erases around
  // that — a letter or so —, a margin of 64 px holds that)
  const b = ptsBox(ink.client), reach = 64 + inkStyle.width * Math.max(1, scale) + 4 / scale, n = ink.near;
  if (!ink.cands || !n || b.x - reach < n.x || b.y - reach < n.y || b.x + b.w + reach > n.x + n.w || b.y + b.h + reach > n.y + n.h) {
    ink.near = { x: b.x - 2 * reach, y: b.y - 2 * reach, w: b.w + 4 * reach, h: b.h + 4 * reach };
    ink.cands = scratchCandidates(ink.slide, ink.near, ink.sampled);
  }
  if (!ink.cands.length) return [];
  const hits = scratchOut(ink.client, ink.cands.map(c => c.pts), { zoom: scale, width: inkStyle.width, hold });
  return hits ? hits.map(i => ink!.cands![i].el) : [];
}
function judgeScratch(hold: boolean): void {
  if (!ink) return;
  ink.judged = performance.now();
  fadeScratch(scratchTargets(hold));
}

/** a point the pen passed — unless it gave it before (freehand.ts freshPoint: Safari's coalesced events) */
function takeInk(ev: PointerEvent, sample: InkSample): void {
  if (!ink) return;
  const p = inkPoint(ev, ink.slide);
  if (!freshPoint(ink.pts, ink.t, ev.timeStamp, p)) return;
  ink.t = ev.timeStamp;
  ink.whole &&= wholePx(ev);
  ink.pts.push(p);
  if (!ink.pressure && pressed(ink.kind, ink.p0, p[2])) ink.pressure = true;
  ink.client.push([ev.clientX, ev.clientY]);
  ink.watch?.add(ev.clientX, ev.clientY, ev.timeStamp, sample, scrollX, scrollY);
}

/**
 * The stroke as runs of one width (freehand.ts): while it is drawn, in chunks — the paths of those
 * drawn already stay as they are, and only the end is painted again —; at the lift, a path for each
 * width as the page will have it.
 */
function paintInk(final: boolean): InkRun[] {
  const runs = inkRunsNow(final, final ? 0 : LIVE_CHUNK);
  setInkPaths(final ? inkPaths(runs) : chunkPaths(runs));
  return runs;
}
function inkRunsNow(final: boolean, chunk = 0): InkRun[] {
  if (!ink) return [];
  // (whole px are the frame's: 1/k px of the slide; the stabilization is in screen px, scale·k of them a px of the slide)
  // (a pen's: ink where it pressed, freehand.ts NibOpts.lift)
  return inkRuns(ink.pts, { width: inkStyle.width, highlighter: inkStyle.opacity < 1, pressure: ink.pressure, zoom: scale * ink.k, coarse: ink.whole && ink.pts.length > 4 ? 1 / ink.k : false, nib: ink.kind === 'pen' ? { ...inkStyle.nib, lift: true } : inkStyle.nib, final, chunk, ...(final ? {} : { cache: ink.cache }) });
}
/** the live stroke's paths made these (those that did not change left alone: compared with what they were last set to, not read back from the page) */
function setInkPaths(paths: { w: number; d: string }[]): void {
  if (!ink) return;
  const kids = ink.g.children, was = ink.shown;
  let from = kids.length > paths.length ? paths.length : -1;
  paths.forEach((p, i) => {
    let el = kids[i];
    if (!el) { el = document.createElementNS(SVG_NS, 'path'); ink!.g.append(el); was[i] = { w: NaN, d: '' }; }
    if (was[i].d !== p.d) el.setAttribute('d', p.d);
    if (was[i].w !== p.w) el.setAttribute('stroke-width', String(p.w));
    if ((was[i].d !== p.d || was[i].w !== p.w) && (from < 0 || i < from)) from = i;
    was[i] = p;
  });
  while (kids.length > paths.length) kids[kids.length - 1].remove();
  was.length = paths.length;
  // (the editor's copy: what changed)
  if (ink.live && from >= 0) post({ ol: 'liveInk', id: ink.live, from, paths: paths.slice(from), n: paths.length });
}

/** the pen lifted: the stroke drawn to its end, sent; it stays shown until the page has it */
function endInk(e: PointerEvent): void {
  if (!ink) return;
  penWork.down = false; penWork.at = performance.now();
  if (ink.frame) cancelAnimationFrame(ink.frame);
  // where it lifted, if not where it last was — with the pressure it had (a Pencil lifting reports none)
  const up = inkPoint(e, ink.slide), last = ink.pts[ink.pts.length - 1];
  if (e.timeStamp >= ink.t && Math.hypot(up[0] - last[0], up[1] - last[1]) > 0.5) { ink.pts.push([up[0], up[1], last[2]]); ink.watch?.add(e.clientX, e.clientY, e.timeStamp, 'up', scrollX, scrollY); }
  const glitch = ink.watch?.end();
  if (glitch) post({ ol: 'glitch', fields: glitch });
  const rate = ink.rate?.end(e.timeStamp);
  if (rate) post({ ol: 'penRate', ...rate });
  // a scribble over strokes erases them (core/scratchout.ts; the pen resting at its end: scratch and hold)
  if (ink.rest.timer) clearTimeout(ink.rest.timer);
  if (ink.snapTimer) clearTimeout(ink.snapTimer);
  const shape = ink.snapped;
  // (never the comment pen's: hatching over a passage to mark it must not rub out what is under it)
  const gone = shape || inkStyle.comment ? [] : scratchTargets(performance.now() - ink.rest.t >= SCRATCH_HOLD_MS);
  fadeScratch([]);
  // (snapped: the stroke as drawn is written too, a step before its shape, so that Undo brings it back)
  const runs = shape ? inkRunsNow(true) : paintInk(true);
  const shapeRuns = shape ? snappedRuns() : [];
  const { slide, svg, live } = ink;
  ink = null;
  penPutAway();
  // (the editor's copy goes once the page shows the stroke, or that it went)
  liveEnd(live);
  if (state.version === null || !runs.length) { svg.remove(); return; }
  // whole px for its place, the runs moved into its own box
  const boxed = (rs: InkRun[]) => {
    const b = runsBox(rs), x = Math.floor(b.x), y = Math.floor(b.y);
    return { x, y, rect: { x, y, w: Math.max(1, Math.ceil(b.x + b.w) - x), h: Math.max(1, Math.ceil(b.y + b.h) - y) } };
  };
  const { x, y, rect } = boxed(runs);
  const snap = shape ? (() => { const sb = boxed(shapeRuns); return { kind: shape.kind, rect: sb.rect, runs: inkPaths(shapeRuns, -sb.x, -sb.y) }; })() : undefined;
  const waiting = sentInk.filter(s => s.slide === slide).length;
  const entry = { svg, slide, count: inkCount(slide) + waiting + 1, timer: setTimeout(() => { svg.remove(); const i = sentInk.indexOf(entry); if (i >= 0) sentInk.splice(i, 1); }, 4000) };
  const scratch = gone.map(pathOf).filter((p): p is Path => !!p);
  if (scratch.length) {
    // the editor adds the scribble as ink and then takes it and what it covers away, two steps: the
    // first undo brings the strokes back with the scribble as ink, in case it was drawing (OneNote)
    clearTimeout(entry.timer);
    svg.remove();
    for (const el of gone) (el as SVGElement).style.visibility = 'hidden';
  } else {
    if (live) (slide ?? document.body).append(svg);
    sentInk.push(entry);
  }
  const under = inkStyle.comment && slide ? strokeUnder(slide, rect) : [];
  post({ ol: 'draw', version: state.version, tool: 'pen', slide: slide ? pathOf(slide) : null, rect, after: null, runs: inkPaths(runs, -x, -y), ...(scratch.length ? { scratch } : {}), ...(snap ? { snap } : {}), ...(under.length ? { under } : {}) });
}

/**
 * What a comment pen's stroke is drawn over (slide px): the objects most of whose box it covers, or
 * that cover much of it — a ring round a picture, a line under a sentence (its box a little larger) —
 * not the slide's backgrounds, nor other ink
 */
function strokeUnder(slide: HTMLElement, r: Rect): Path[] {
  const o = slideOrigin(slide), pad = 12;
  const sx = r.x - pad, sy = r.y - pad, sw = r.w + 2 * pad, sh = r.h + 2 * pad;
  const sb = slide.getBoundingClientRect(), slideArea = (sb.width / o.k) * (sb.height / o.k);
  const out: Path[] = [];
  for (const el of objectsOn(slide)) {
    if (kindOf(el) === 'ink') continue;
    const b = docRect(el);
    const x = (b.x - o.x) / o.k, y = (b.y - o.y) / o.k, w = b.w / o.k, h = b.h / o.k;
    if (w * h <= 0 || w * h > 0.8 * slideArea) continue;
    const ix = Math.min(x + w, sx + sw) - Math.max(x, sx), iy = Math.min(y + h, sy + sh) - Math.max(y, sy);
    if (ix <= 0 || iy <= 0) continue;
    if (ix * iy >= 0.3 * sw * sh || ix * iy >= 0.5 * w * h) { const p = pathOf(el); if (p) out.push(p); }
    if (out.length >= 8) break;
  }
  return out;
}

/** the pen's stroke done that took the pen itself with Draw not open: Select in hand again, fingers and the mouse selecting (the editor's Draw row stays folded) */
function penPutAway(): void {
  if (!penTook) return;
  penTook = false;
  penInksPending = false;
  tool = 'select';
  document.documentElement.classList.remove('ol-tool-draw', 'ol-tool-erase');
  post({ ol: 'penInks', done: true });
}

/** the stroke being drawn given up (a second finger, a cancelled pointer) */
function dropInk(): void {
  if (!ink) return;
  penWork.down = false; penWork.at = performance.now();
  ink.rate?.end(0);
  if (ink.frame) cancelAnimationFrame(ink.frame);
  if (ink.rest.timer) clearTimeout(ink.rest.timer);
  if (ink.snapTimer) clearTimeout(ink.snapTimer);
  penPutAway();
  fadeScratch([]);
  ink.svg.remove();
  if (ink.live) post({ ol: 'liveInk', id: ink.live, end: true });
  ink = null;
}

/** a new version of the page: the strokes it has now are no longer shown twice */
function inkArrived(): void {
  for (const s of [...sentInk]) {
    if (s.svg.isConnected && inkCount(s.slide) < s.count) continue;
    clearTimeout(s.timer);
    s.svg.remove();
    sentInk.splice(sentInk.indexOf(s), 1);
  }
}

/** Ctrl / ⌘ + wheel (a trackpad pinch, as Chromium and Firefox report it) zooms; sideways scrolling pans */
function onWheel(e: WheelEvent): void {
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    post({ ol: 'zoom', factor: Math.exp(-e.deltaY * k * 0.01), clientX: e.clientX, clientY: e.clientY, pageY: e.pageY });
    return;
  }
  // one slide on the canvas: a scroll pans it (the editor lets it spring back to the middle)
  if (isSolo()) {
    e.preventDefault();
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const sx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX, sy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
    post({ ol: 'pan', dx: -sx * k, dy: -sy * k });
    return;
  }
  const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
  if (dx && Math.abs(dx) > Math.abs(e.shiftKey ? 0 : e.deltaY)) { e.preventDefault(); post({ ol: 'pan', dx: -dx }); }
}

let gestureScale = 1;
function onGesture(e: Event & { scale?: number; clientX?: number; clientY?: number; pageY?: number }): void {
  e.preventDefault();
  // (the iPad's Safari sends these for fingers too: their pointers pinch already — two zooms at once, and one without a pan's lock)
  if (touches.size) return;
  if (e.type === 'gesturestart') { gestureScale = 1; return; }
  const s = e.scale ?? 1;
  post({ ol: 'zoom', factor: s / gestureScale, clientX: e.clientX ?? innerWidth / 2, clientY: e.clientY ?? innerHeight / 2, pageY: e.pageY ?? scrollY + innerHeight / 2 });
  gestureScale = s;
}

/* ------------------------------------------------------------------ units */

/** px of the element's coordinate space → the unit the source used for it */
function inUnit(px: number, unit: string, el: HTMLElement, axis: 'x' | 'y'): string {
  const r = (n: number) => String(Math.round(n * 100) / 100);
  if (unit === 'px' || !unit) return `${Math.round(px)}px`;
  switch (unit) {
    case 'mm': return r(px * 25.4 / 96) + 'mm';
    case 'cm': return r(px * 2.54 / 96) + 'cm';
    case 'in': return r(px / 96) + 'in';
    case 'pt': return r(px * 0.75) + 'pt';
    case '%': {
      const cb = (el.offsetParent as HTMLElement | null) ?? el.parentElement;
      const size = cb ? (axis === 'x' ? cb.clientWidth : cb.clientHeight) : 0;
      return size ? r(px / size * 100) + '%' : r(px) + 'px';
    }
    case 'em': { const f = parseFloat(cs(el).fontSize) || 16; return r(px / f) + 'em'; }
    case 'rem': { const f = parseFloat(cs(document.documentElement).fontSize) || 16; return r(px / f) + 'rem'; }
    case 'vw': return r(px / innerWidth * 100) + 'vw';
    case 'vh': return r(px / innerHeight * 100) + 'vh';
    default: return r(px) + 'px';
  }
}

const unitOf = (v: string | undefined | null, fallback: string) => (v ? (/^-?[\d.]+\s*([a-z%]+)\s*$/i.exec(v.trim())?.[1]?.toLowerCase() ?? fallback) : fallback);

/** what a move or resize changed, as a style edit in the source's units (a shape in an SVG: its transform) */
export function styleOp(d: DragEl): HtmlOp | null {
  const path = pathOf(d.el);
  if (!path) return null;
  if (isSvgPart(d.el)) {
    const t = d.el.getAttribute('transform');
    return t === d.transform0 ? null : { t: 'attr', path, name: 'transform', value: t };
  }
  const src = srcOf.get(d.el)!;
  const srcStyle = new Map<string, string>();
  for (const decl of (src.getAttribute('style') ?? '').split(';')) { const i = decl.indexOf(':'); if (i > 0) srcStyle.set(decl.slice(0, i).trim().toLowerCase(), decl.slice(i + 1).trim()); }
  const set: Record<string, string | null> = {};
  const st = d.el.style;
  const sizeUnit = unitOf(srcStyle.get('width') ?? srcStyle.get('left'), 'px');
  for (const p of ['left', 'top', 'width', 'height'] as const) {
    const now = st.getPropertyValue(p);
    if (!now || now === d.inline.get(p)) continue;
    const px = parseFloat(now);
    set[p] = inUnit(px, unitOf(srcStyle.get(p), sizeUnit), d.el, p === 'left' || p === 'width' ? 'x' : 'y');
  }
  const pos = st.getPropertyValue('position');
  if (pos && pos !== d.inline.get('position')) set.position = pos;
  // positioned from the right or bottom: those give way to left / top (a width of its own stays)
  if (set.left && srcStyle.has('right')) set.right = null;
  if (set.top && srcStyle.has('bottom')) set.bottom = null;
  if (set.left && !srcStyle.has('right') && cs(d.el).right !== 'auto' && parseFloat(cs(d.el).width) !== d.w0 && !set.width) set.right = 'auto';
  if (!Object.keys(set).length) return null;
  return { t: 'style', path, set };
}

/** operations made here, to the editor (the page keeps what it shows until the text comes back) */
export function commit(ops: HtmlOp[], extra: { select?: 'inserted' | 'keep' | Path[]; then?: 'editText' } = {}): void {
  if (!ops.length || state.version === null) return;
  post({ ol: 'ops', version: state.version, ops: mergeStyles(ops), ...extra });
}

/**
 * The style edits of one element made one, the later values winning: the editor applies all of a
 * commit's edits to the same text at once, and two of one style attribute would overlap (an object
 * of a group moved, then shifted as its group fits around it).
 */
function mergeStyles(ops: HtmlOp[]): HtmlOp[] {
  const out: HtmlOp[] = [];
  const at = new Map<string, Extract<HtmlOp, { t: 'style' }>>();
  for (const op of ops) {
    if (op.t !== 'style') { out.push(op); continue; }
    const key = op.path.join('/');
    const prev = at.get(key);
    if (prev) { Object.assign(prev.set, op.set); continue; }
    const own = { ...op, set: { ...op.set } };
    at.set(key, own);
    out.push(own);
  }
  return out;
}

/** what an element's left / top are measured from: its nearest positioned ancestor (a group, the slide) */
export function containerOf(el: Element): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (p === document.body || p.classList.contains('slide') || cs(p).position !== 'static') return p as HTMLElement;
  }
  return document.body;
}

/** the slide-local point of a document point (CSS px of the slide) */
export function slidePoint(slide: HTMLElement, x: number, y: number): [number, number] {
  return slidePlacer(slide)(x, y);
}
/** slidePoint as the slide lies now (null: the page itself) */
function slidePlacer(slide: HTMLElement | null): (x: number, y: number) => [number, number] {
  const o = slideOrigin(slide);
  return (x, y) => [(x - o.x) / o.k, (y - o.y) / o.k];
}
/** where the slide's px 0,0 is on the page (page px), and the page's px per px of the slide */
function slideOrigin(slide: HTMLElement | null): { x: number; y: number; k: number } {
  if (!slide) return { x: 0, y: 0, k: 1 };
  const sr = docRect(slide);
  const k = slide.offsetWidth ? sr.w / slide.offsetWidth : 1;
  return { x: sr.x + slide.clientLeft, y: sr.y + slide.clientTop, k };
}

/* ------------------------------------------------------------------ drawing new objects */

/**
 * The eraser (Draw): the hand-drawn strokes under the pointer, as far round it as its size, go —
 * hidden at once, removed on the release; precise (its settings), only the part of Draw's strokes under
 * it goes (notetools.ts). Only strokes (open paths without a fill: the pen's, the highlighter's, an open
 * Bézier path), as GoodNotes' eraser takes them — of the highlighter alone when so set; their painted
 * line is what it must touch, not their box. A quick rub is followed all along the way it went.
 */
function eraseAt(e: PointerEvent, d: Drag): void {
  const es = inkStyle.eraser;
  const rad = (es ? ERASER_PX[es.size] : 7) / scale;
  const n = Math.max(8, Math.ceil((2 * Math.PI * rad * scale) / 6));
  const ring: [number, number][] = [[0, 0]];
  for (let i = 0; i < n; i++) ring.push([Math.cos(i * 2 * Math.PI / n) * rad, Math.sin(i * 2 * Math.PI / n) * rad]);
  if (rad * scale > 12) for (let i = 0; i < 8; i++) ring.push([Math.cos(i * Math.PI / 4) * rad / 2, Math.sin(i * Math.PI / 4) * rad / 2]);
  const from = d.last ?? { x: e.clientX, y: e.clientY };
  const steps = Math.max(1, Math.ceil(Math.hypot(e.clientX - from.x, e.clientY - from.y) / (rad / 2)));
  for (let k = 1; k <= steps; k++) {
    const cx = from.x + ((e.clientX - from.x) * k) / steps, cy = from.y + ((e.clientY - from.y) * k) / steps;
    const seen = new Set<Element>();
    for (const [dx, dy] of ring) {
      for (const hit of document.elementsFromPoint(cx + dx, cy + dy)) {
        if (!(hit instanceof SVGGeometryElement) || hit.localName === 'svg') continue;
        const obj = objectFor(hit, false);
        if (!obj || seen.has(obj) || d.erased!.includes(obj) || isLocked(obj) || !isStrokeArt(obj)) continue;
        seen.add(obj);
        if (es?.hlOnly && !isHighlight(obj)) continue;
        if (es?.precise && cutStroke(obj, cx, cy, rad, (d.cut ??= new Map()))) continue;
        (obj as HTMLElement | SVGElement).style.visibility = 'hidden';
        d.erased!.push(obj);
      }
    }
  }
  d.last = { x: e.clientX, y: e.clientY };
}

/** a highlighter's stroke (translucent, multiplied over what is under it) */
function isHighlight(el: Element): boolean {
  const g = el.querySelector('g');
  return parseFloat(g?.getAttribute('stroke-opacity') ?? g?.getAttribute('fill-opacity') ?? '1') < 1 || cs(el).mixBlendMode === 'multiply';
}

function finishDraw(d: Drag, box: Rect | null, e: PointerEvent): void {
  if (state.version === null) return;
  const slide = d.slide ?? (state.kind !== 'page' ? slideOf(document.elementFromPoint(e.clientX, e.clientY)) : null);
  const toLocal = (x: number, y: number): [number, number] => (slide ? slidePoint(slide, x, y) : [x, y]);
  let rect: Rect;
  let pts: [number, number][] | undefined;
  if ((tool === 'line' || tool === 'arrow') && d.pts && d.pts.length === 2 && d.moved) {
    // from one object to another: a connector between them (connect.ts), not a loose line
    const [[x0, y0], [x1, y1]] = d.pts;
    const a = objectUnder(x0 - scrollX, y0 - scrollY, t => objectFor(t, false)), b = objectUnder(x1 - scrollX, y1 - scrollY, t => objectFor(t, false));
    conn = null;
    const pa = a ? pathOf(a) : null, pb = b ? pathOf(b) : null;
    if (a && b && pa && pb && a !== b && a.parentElement === b.parentElement && !isLocked(a.parentElement!)) {
      post({ ol: 'connect', version: state.version, from: pa, to: pb, sides: [sideAt(a, x0, y0), sideAt(b, x1, y1)], arrow: tool === 'arrow' });
      return;
    }
    pts = d.pts.map(([x, y]) => toLocal(x, y));
    const x = Math.min(pts[0][0], pts[1][0]), y = Math.min(pts[0][1], pts[1][1]);
    rect = { x, y, w: Math.abs(pts[0][0] - pts[1][0]), h: Math.abs(pts[0][1] - pts[1][1]) };
  } else {
    const b = box && d.moved ? box : { x: d.x0, y: d.y0, w: 0, h: 0 };
    const [x, y] = toLocal(b.x, b.y);
    const k = slide && slide.offsetWidth ? docRect(slide).w / slide.offsetWidth : 1;
    rect = { x, y, w: b.w / k, h: b.h / k };
  }
  const slidePath = slide ? pathOf(slide) : null;
  const after = selected.length === 1 ? pathOf(selected[0]) : null;
  if (tool === 'text') expectNewText();
  post({ ol: 'draw', version: state.version, tool, slide: slidePath, rect, after, pts });
}

/* ------------------------------------------------------------------ files dropped on the page */

const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types ?? []).includes('Files');

function onDragOver(e: DragEvent): void {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  const t = document.elementFromPoint(e.clientX, e.clientY);
  const s = state.kind !== 'page' ? slideOf(t) ?? visibleSlideEl() : null;
  const r = s ? docRect(s) : null;
  const nb = r ?? { x: scrollX + 4, y: scrollY + 4, w: innerWidth - 8, h: innerHeight - 8 };
  if (!dropBox || dropBox.x !== nb.x || dropBox.y !== nb.y) { dropBox = nb; draw(); }
}

function onDragLeave(e: DragEvent): void {
  if (e.relatedTarget && document.documentElement.contains(e.relatedTarget as Node)) return;
  if (dropBox) { dropBox = null; draw(); }
}

function onDrop(e: DragEvent): void {
  dropBox = null;
  draw();
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.stopPropagation();
  const files = Array.from(e.dataTransfer?.files ?? []);
  if (!files.length) return;
  const t = document.elementFromPoint(e.clientX, e.clientY);
  const s = state.kind !== 'page' ? slideOf(t) ?? visibleSlideEl() : null;
  const at = s ? slidePoint(s, e.clientX + scrollX, e.clientY + scrollY) : null;
  void Promise.all(files.map(async f => ({ name: f.name, type: f.type || guessType(f.name), data: await f.arrayBuffer() }))).then(fs2 => {
    post({ ol: 'pasteFiles', files: fs2, slide: s ? pathOf(s) : null, at: at ? { x: at[0], y: at[1] } : null });
  });
}

function guessType(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return ({ svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif' } as Record<string, string>)[ext] ?? '';
}

/* ------------------------------------------------------------------ text */

let bezierPointerId: number | null = null;
function clearBezierPointer(): void {
  removeEventListener('pointerup', penUpOnce, true);
  removeEventListener('pointercancel', penUpOnce, true);
  removeEventListener('lostpointercapture', penUpOnce, true);
  bezierPointerId = null;
}
function penUpOnce(e: PointerEvent): void {
  if (bezierPointerId !== null && e.pointerId !== bezierPointerId) return;
  clearBezierPointer();
  if (e.type === 'pointerup') penUp(); else penCancelPress();
}

/** the src of a picture (or of the one in its crop frame) as the source has it, when it is an .svg file, else null (the frame shows it inlined) */
function svgSrc(el: Element): string | null {
  const src = cropTarget(el) ? pictureSrc(el) ?? '' : '';
  return /\.svg([?#]|$)/i.test(src) && !src.startsWith('data:') ? src : null;
}

function onDblClick(e: MouseEvent): void {
  if (isCropping() || isNodeEditing()) return;
  rotating = null;   // (its two clicks switched the handles twice: a double click means points or text)
  e.preventDefault();
  e.stopPropagation();
  if (isOrdering()) return;
  if (tool === 'bezier') { penDouble(); return; }
  if (tool !== 'select') return;
  const t = e.target as Element;
  if (editing && editing.contains(t)) return;
  const cur = selected.length === 1 ? selected[0] : null;
  // a picture: PowerPoint's crop (drag the picture inside its frame)
  const pic = cur && cur.contains(t) ? cur : objectFor(t, false);
  // a picture that is an SVG drawing: the documents' drawing editor, over the deck
  const svg = pic ? svgSrc(pic) : null;
  if (svg) { selected = [pic!]; report(); draw(); post({ ol: 'editSvg', src: svg }); return; }
  // a QR code: its link (qrcode.ts)
  if (pic?.hasAttribute('data-ol-qr')) { const p = pathOf(pic); selected = [pic]; report(); draw(); if (p && !isLocked(pic)) post({ ol: 'editQr', path: p }); return; }
  if (pic && cropTarget(pic) && !isLocked(pic)) { selected = [pic]; report(); if (startCrop(pic, cropCtx())) post({ ol: 'cropping', path: pathOf(pic) }); draw(); return; }
  // a drawing's text: retyped where it is (Inkscape's text tool)
  const run = svgRunAt(t);
  if (run && !isLocked(run) && !(cur && isLocked(cur))) { retypeSvgText(run); return; }
  // a path (or a drawing that is one shape): Inkscape's node editor
  const shape = cur ? nodesTargetOf(t, cur) : null;
  if (shape && !isLocked(cur!)) { startNodesOrConvert(shape); return; }
  // a table's cell (table.ts)
  if (tableDblClick(t, e)) return;
  // the selected object retyped, or its text-bearing part under the pointer
  let target: Element | null = null;
  if (cur && cur.contains(t)) {
    if (canType(cur)) target = cur;
    else {
      for (let x: Element | null = sourced(t); x && x !== cur; x = x.parentElement ?? (x.parentNode as Element | null)) if (isTextual(x)) target = x;
      if (!target) {
        // into the group (or the drawing): the child under the pointer
        for (let x: Element | null = sourced(t); x && x !== cur; x = x.parentElement ?? (x.parentNode as Element | null)) if ((x.parentElement ?? x.parentNode) === cur) { selected = [x]; report(); draw(); return; }
      }
    }
  } else {
    const el = objectFor(t, false);
    if (el) { selected = [el]; target = canType(el) ? el : null; report(); }
  }
  if (target) { selected = [target]; report(); beginText(target as HTMLElement, { x: e.clientX, y: e.clientY }); }
  draw();
}

/** the run of an SVG text under the pointer: its <tspan>, else the <text> */
function svgRunAt(t: Element): Element | null {
  const s = sourced(t);
  const run = s?.closest('tspan, text');
  return run && isSvgPart(run) && (run.textContent ?? '').trim() ? run : null;
}

let svgTyping: { el: Element; input: HTMLInputElement; before: string; away(e: Event): void } | null = null;

/**
 * An SVG text retyped in a field over it. What changed is put into the text nodes it was in, so
 * the runs (tspans: sub/superscripts, other fonts, Inkscape's lines) stay. Enter, Tab or a click
 * elsewhere keep it, Escape not.
 */
function retypeSvgText(el: Element): void {
  finishSvgText(true);
  stopText();
  const src = srcOf.get(el);
  if (!src || !pathOf(el)) return;
  selected = [el.closest('text') ?? el]; report(); draw();
  const r = docRect(el), c = cs(el);
  let k = 1;
  try { const b = (el as SVGGraphicsElement).getBBox(); k = b.width ? r.w / b.width : b.height ? r.h / b.height : 1; } catch { /* not rendered */ }
  const size = (parseFloat(c.fontSize) || 12) * k;
  const input = document.createElement('input');
  input.value = src.textContent ?? '';
  input.spellcheck = false;
  input.setAttribute('style', `position:absolute;left:${r.x - 3}px;top:${r.y + r.h / 2 - size * 0.7}px;width:${Math.max(r.w + size * 2, 60)}px;height:${size * 1.4}px;font-family:${c.fontFamily.replace(/"/g, "'")};font-size:${size}px;font-weight:${c.fontWeight};font-style:${c.fontStyle};color:${/^(rgb|#)/.test(c.fill) ? c.fill : '#000'};background:#fff;border:1.5px solid #e8a33d;border-radius:2px;padding:0 2px;margin:0;box-sizing:border-box;outline:none;pointer-events:auto`);
  const away = (e: Event) => { if (!e.composedPath().includes(input)) finishSvgText(true); };
  svgTyping = { el, input, before: input.value, away };
  addEventListener('pointerdown', away, true);
  input.addEventListener('blur', () => finishSvgText(true));
  root.appendChild(input);
  input.focus();
  input.select();
}

function svgTypingKey(e: KeyboardEvent): void {
  // (the keys are the field's: none moves or deletes the selection)
  e.stopPropagation();
  if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); finishSvgText(true); }
  else if (e.key === 'Escape') { e.preventDefault(); finishSvgText(false); }
}

function finishSvgText(keep: boolean): void {
  const t = svgTyping;
  if (!t) return;
  svgTyping = null;
  removeEventListener('pointerdown', t.away, true);
  t.input.remove();
  const next = t.input.value, old = t.before;
  const src = srcOf.get(t.el), path = t.el.isConnected ? pathOf(t.el) : null;
  if (!keep || next === old || !src || !path) return;
  // the stretch that changed, put into the text nodes it was in (what is typed into the first)
  let a = 0;
  while (a < old.length && a < next.length && old[a] === next[a]) a++;
  let b = 0;
  while (b < old.length - a && b < next.length - a && old[old.length - 1 - b] === next[next.length - 1 - b]) b++;
  const from = a, to = old.length - b, insert = next.slice(a, next.length - b);
  const copy = src.cloneNode(true) as Element;
  const walker = copy.ownerDocument.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  let at = 0, placed = false;
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const s = at, e = at + n.data.length;
    at = e;
    const lo = Math.max(from, s), hi = Math.min(to, e);
    if (!placed && from <= e) { n.data = n.data.slice(0, from - s) + insert + n.data.slice(Math.max(hi, from) - s); placed = true; }
    else if (placed && lo < hi) n.data = n.data.slice(0, lo - s) + n.data.slice(hi - s);
  }
  if (!placed) copy.textContent = next;
  commit([{ t: 'inner', path, html: copy.innerHTML, before: src.innerHTML }]);
}

/** an empty placeholder clicked or tapped: typing in it, or (a picture's) the editor asks for a picture — false: neither */
function tapPlaceholder(el: Element, e: PointerEvent): boolean {
  if (state.version === null) return false;
  if (isPicturePh(el)) { const p = pathOf(el); if (p) post({ ol: 'placeholderPicture', path: p }); draw(); return !!p; }
  if (!canType(el)) return false;
  beginText(el as HTMLElement, { x: e.clientX, y: e.clientY });
  return true;
}

function beginText(el: HTMLElement, at: { x: number; y: number } | null, selectAll = false, openMath = false): void {
  const src = srcOf.get(el);
  // (the layout's titles and boxes are moved and resized in the theme view; their words are typed on their slide)
  if (!src || inLayout(el)) return;
  flushAfter();
  stopText();
  editing = el;
  guard.editing = el;
  // the text as written, its formulas chips (typeset, edited with LyX's formula editor: mathedit.ts)
  el.innerHTML = src.innerHTML;
  if (window.__OL?.assetUrls) mapAssets(el, window.__OL.assetUrls, document.baseURI);
  // (suggested deletions keep the caret out: what is typed never goes into them)
  lockDeletions(el);
  el.classList.add('ol-notex');
  const chipping = chipify(el);
  // (an empty list placeholder: its first item to type in)
  const firstItem = primeList(el);
  el.setAttribute('data-ol-editing', '');
  el.contentEditable = 'true';
  editStartHtml = cleanHtml(el);
  try { document.execCommand('defaultParagraphSeparator', false, 'p'); document.execCommand('styleWithCSS', false, 'true'); } catch { /* old browsers */ }
  el.focus({ preventScroll: true });
  if (chipping.chips.length) {
    // the caret once the formulas have their size; a click on a formula (or a new formula object) opens it
    placeCaret(el, null, selectAll);
    void chipping.ready.then(() => {
      if (editing !== el) return;
      const hit = at ? chipping.chips.find(c => { const r = c.getBoundingClientRect(); return at.x >= r.left && at.x <= r.right && at.y >= r.top && at.y <= r.bottom; }) : undefined;
      if (hit) openChip(hit, at);
      else if (openMath) openChip(chipping.chips[0], null);
      else placeCaret(el, at, selectAll);
    });
  } else if (firstItem) {
    const r = document.createRange();
    r.setStart(firstItem, 0); r.collapse(true);
    getSelection()?.removeAllRanges(); getSelection()?.addRange(r);
  } else placeCaret(el, at, selectAll);
  el.addEventListener('input', onTextInput);
  el.addEventListener('beforeinput', onBeforeInput);
  el.addEventListener('paste', pastePlain);
  showGhost(null);
  post({ ol: 'editing', path: pathOf(el) });
  draw();
}

function placeCaret(el: HTMLElement, at: { x: number; y: number } | null, selectAll: boolean): void {
  const sel = getSelection();
  if (sel) {
    let range: Range | null = null;
    if (at && !selectAll) {
      const d = document as Document & { caretRangeFromPoint?(x: number, y: number): Range | null; caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null };
      if (d.caretPositionFromPoint) { const p = d.caretPositionFromPoint(at.x, at.y); if (p && el.contains(p.offsetNode)) { range = document.createRange(); range.setStart(p.offsetNode, p.offset); } }
      else if (d.caretRangeFromPoint) { const r = d.caretRangeFromPoint(at.x, at.y); if (r && el.contains(r.startContainer)) range = r; }
    }
    if (!range) { range = document.createRange(); range.selectNodeContents(el); if (!selectAll) range.collapse(false); }
    sel.removeAllRanges();
    sel.addRange(range);
  }
}

function pastePlain(e: ClipboardEvent): void {
  const text = e.clipboardData?.getData('text/plain');
  if (text === undefined) return;
  e.preventDefault();
  e.stopPropagation();
  document.execCommand('insertText', false, text);
}

/** typing in the retyped text: -> and the like become arrows (runtime/arrows.ts), then the commit as for any typing */
function onTextInput(e: Event): void {
  if (editing) arrowInput(e as InputEvent, editing);
  scheduleCommit();
}

/** while suggesting: deletions struck through and typing underlined as it happens (review.ts) */
function onBeforeInput(e: Event): void {
  if (editing && trackInput(e as InputEvent, editing)) scheduleCommit();
}

function scheduleCommit(): void {
  post({ ol: 'textPending', on: true, html: editing ? cleanHtml(editing) : undefined });
  if (editTimer) clearTimeout(editTimer);
  editTimer = setTimeout(() => { commitText(); sendCaret(); }, 350);
  redrawSoon();
  wordsMoved();
}

/** the retyped text's markup, cleaned of what contenteditable adds */
function cleanHtml(el: HTMLElement): string {
  const c = el.cloneNode(true) as HTMLElement;
  restoreMappedAssets(c, el);
  for (const x of Array.from(c.querySelectorAll('[data-ol-runtime]'))) x.remove();
  for (const x of Array.from(c.querySelectorAll('[data-ol-texwait]'))) x.removeAttribute('data-ol-texwait');
  // (the suggested deletions locked while retyping)
  for (const x of Array.from(c.querySelectorAll('[contenteditable]'))) x.removeAttribute('contenteditable');
  // (an empty style the browser's editing leaves on what it touched — a line break typed — is no change the person made)
  for (const x of Array.from(c.querySelectorAll('[style=""]'))) x.removeAttribute('style');
  unchip(c);
  // a trailing <br> a browser leaves in an emptied block
  let html = c.innerHTML.replace(/<br>(\s*)$/, '$1');
  if (/^\s*<br>\s*$/.test(html)) html = '';
  // the no-break spaces contenteditable puts beside typed spaces (so they would not collapse) are spaces
  html = html.replace(/&nbsp;(?= )|(?<= )&nbsp;/g, ' ').replace(/&nbsp;(?=<\/|$)/g, ' ');
  // a placeholder typed empty again (an item, a line break left): empty, its prompt shows
  if (el.hasAttribute(PH) && !(c.textContent ?? '').trim() && !c.querySelector('img, svg, video, canvas, iframe, object, embed, picture, math')) html = '';
  // and the ones beside a formula (typed next to its uneditable chip)
  html = html.replace(/(?<=\\\)|\\\]|\$\$)&nbsp;|&nbsp;(?=\\\(|\\\[|\$\$)/g, ' ');
  return html;
}

/** elements whose content is text only (no paragraphs or lists inside: the parser would push them out of the box) */
const PHRASING_BOXES = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const BLOCK_INSIDE = /<(p|div|ul|ol|li|h[1-6]|blockquote|table|pre|section|figure)[\s>]/i;

/** `final`: the retyping ends — a text box that got a list (or another block) inside becomes a div that can hold it */
function commitText(final = false): void {
  if (editTimer) { clearTimeout(editTimer); editTimer = null; }
  if (!editing) return;
  const path = pathOf(editing);
  const html = cleanHtml(editing);
  const src = srcOf.get(editing);
  // a list (or another block) in a paragraph or heading box: the box becomes a <div> with the first save
  // that has it — the parser pushes a <ul> out of a <p>, and a save before the retyping ended (a reload,
  // a closed tab) left the list at the slide's corner. The box being retyped stays as it is meanwhile
  // (reconcile's guard); its source is the <div> from then on.
  const toDiv = !!src && PHRASING_BOXES.has(src.localName) && BLOCK_INSIDE.test(html);
  if (!path) {
    if (html.trim()) post({ ol: 'recoveredText', html, reason: 'This text box is no longer in the saved document.' });
    post({ ol: 'textPending', on: false }); return;
  }
  if (html === editStartHtml && !toDiv) { post({ ol: 'textPending', on: false }); return; }
  const before = editStartHtml;
  editStartHtml = html;
  // Only this author's before→after delta is an edit. The source may already
  // contain remote words which the active contenteditable deliberately doesn't.
  const ops: HtmlOp[] = [{ t: 'inner', path, html, before, ...(toDiv ? { as: 'div' as const } : {}) }];
  // the lines the box wraps to, as the person typing sees them, are the ones it is meant to have (as after a resize,
  // rememberTextLines): only a change made elsewhere — a font, a co-author, an agent — that adds lines is marked
  if (editing.hasAttribute(WRAP_LINES)) {
    const lines = String(Math.max(1, textLineCount(editing)));
    if (lines !== editing.getAttribute(WRAP_LINES)) { editing.setAttribute(WRAP_LINES, lines); ops.push({ t: 'attr', path, name: WRAP_LINES, value: lines }); }
  }
  const promotedStyle = promotedTextStyles.get(editing);
  if (promotedStyle) {
    ops.push({ t: 'style', path, set: promotedStyle });
    promotedTextStyles.delete(editing);
  }
  // a box-wide change made while typing (the line spacing)
  const lh = editing.style.getPropertyValue('line-height');
  const srcLh = (srcOf.get(editing) as HTMLElement | undefined)?.style?.getPropertyValue('line-height') ?? '';
  if (lh && lh !== srcLh) ops.push({ t: 'style', path, set: { 'line-height': lh } });
  commit(ops);
  post({ ol: 'textPending', on: false });
}

/** end retyping: what was typed sent, the element shown as the text has it (math typeset) */
export function stopText(save = true): void {
  if (!editing) return;
  closeChip();
  if (save) commitText(true);
  else {
    if (editTimer) { clearTimeout(editTimer); editTimer = null; }
    post({ ol: 'textPending', on: false });
  }
  const el = editing;
  editing = null;
  guard.editing = null;
  el.removeEventListener('input', onTextInput);
  el.removeEventListener('beforeinput', onBeforeInput);
  el.removeEventListener('paste', pastePlain);
  el.removeAttribute('contenteditable');
  el.removeAttribute('data-ol-editing');
  el.classList.remove('ol-notex');
  if (!el.getAttribute('class')) el.removeAttribute('class');
  getSelection()?.removeAllRanges();
  // shown again from the source (the next version replaces it when the text changed)
  const src = srcOf.get(el);
  if (src && el.isConnected) {
    el.innerHTML = src.innerHTML;
    if (window.__OL?.assetUrls) mapAssets(el, window.__OL.assetUrls, document.baseURI);
    // (its elements paired with the source's: else the next version would add them again beside these)
    linkTree(el, src);
    renderCites([el]);
    refreshCites();
    void typeset([el]).then(draw);
  }
  post({ ol: 'editing', path: null });
  sendCaret();
  // (a pointer lifted outside the frame: the next text's menu does not wait for it)
  chosenWords();
  draw();
}

export function isEditingText(): boolean { return !!editing; }

/** A host-forwarded Escape follows the focused canvas context, including math, crop and nodes. */
export function escapeCanvas(shift = false): void {
  (document.activeElement ?? document).dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Escape', code: 'Escape', shiftKey: shift, bubbles: true, cancelable: true,
  }));
}

/** what a new comment is on, to the editor (the text being retyped and its selected words, the selection, the slide) */
export function newComment(): void {
  const target = captureCommentTarget(editing, selection(), visibleSlideEl());
  // Finish and release the old text/selection owner before the host focuses its comment draft.
  // The target and quote were captured above; pending text commits precede the comment message.
  stopText();
  post(target);
}

/** the caret is in code (a $ there is a dollar) */
function inCode(): boolean {
  const n = getSelection()?.anchorNode;
  const el = n ? (n.nodeType === Node.ELEMENT_NODE ? n as Element : n.parentElement) : null;
  return !!el?.closest('code, pre, kbd, samp');
}

/* ------------------------------------------------------------------ keys, clipboard, menu */

function onKeyDown(e: KeyboardEvent): void {
  if (svgTyping) { svgTypingKey(e); return; }
  if (isCropping() || isNodeEditing()) return;
  // Shadow-root focus retargets to the overlay host. A pending text receiver is
  // still a text context: composing or deleting there must never delete the old selection.
  if (drawAhead && !editing) {
    if (drawComposing || e.isComposing) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Tab') { e.preventDefault(); return; }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key.length === 1 || ['Backspace', 'Delete', 'Enter', 'ArrowLeft', 'ArrowRight'].includes(e.key))) {
      e.preventDefault(); rememberDrawKeys([keyPress(e)]); return;
    }
  }
  if (isPenDrawing() && penKey(e)) { e.preventDefault(); e.stopPropagation(); return; }
  if (isOrdering() && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stopOrdering(); return; }
  const mod = e.ctrlKey || e.metaKey;
  if (editing) {
    // a formula was just opened here and LyX's formula editor has not the keyboard yet: the keys are the formula's
    if (chipOpening() && !isModifierKey(e)) { e.preventDefault(); holdKey(keyPress(e)); return; }
    // the formula editor gave the keyboard back (it left the formula): typed once the caret is beside the formula
    if (openChipEl() && !isModifierKey(e)) { e.preventDefault(); holdAfter(keyPress(e)); return; }
    // A native End/Home can put Firefox's caret inside a noneditable MathJax SVG.
    // Recover before its next editing key; never disturb an in-progress composition.
    if (!e.isComposing && !isModifierKey(e)) recoverChipCaret(editing, e.key === 'ArrowRight' || e.key === 'Delete' || e.key === 'Home' ? 'before' : 'after');
    // In Firefox a focused live slide textbox can receive Ctrl+End without moving
    // its native caret. Honor the textbox boundary explicitly, including selection
    // extension, so subsequent typing cannot silently land inside an earlier word.
    if (mod && !e.altKey && !e.isComposing && (e.key === 'Home' || e.key === 'End')) {
      if (textBoundary(editing, e.key === 'End', e.shiftKey)) e.preventDefault();
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); stopText(); return; }
    // a table's cell: Tab and the arrows go from cell to cell (table.ts)
    if (tableKey(e)) return;
    // Alt+↑ / Alt+↓: the list item the caret is in moves up / down (as in documents)
    if (e.altKey && !mod && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && stepItem(e.key === 'ArrowUp' ? -1 : 1)) { e.preventDefault(); return; }
    // the frame has the keyboard but not the text being retyped (it was just made; a click left the focus
    // on the page): the key is the text's, not lost on the page
    if (!editing.contains(document.activeElement) && !mod && !e.altKey && (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Enter')) {
      e.preventDefault();
      editing.focus({ preventScroll: true });
      typeKeysHere([keyPress(e)], stopText);
      return;
    }
    // a comment on the text (the words selected), as in documents (Ctrl+Alt+M)
    if (mod && e.altKey && e.code === 'KeyM') { e.preventDefault(); e.stopPropagation(); newComment(); return; }
    // LyX: Ctrl+M a formula (Ctrl+Shift+M displayed), an arrow key into a formula goes into it
    if (mod && !e.altKey && e.key.toLowerCase() === 'm') { e.preventDefault(); e.stopPropagation(); insertChip(editing, e.shiftKey); return; }
    // $ typed opens a formula, as in documents ($$ a displayed one, Backspace gives the $ back)
    if (e.key === '$' && !mod && !e.altKey && !inCode()) { e.preventDefault(); insertChip(editing, false, '$'); return; }
    // Backspace right after -> became →: the typed characters back (runtime/arrows.ts)
    if (e.key === 'Backspace' && !mod && !e.altKey && !e.shiftKey && arrowBackspace(editing)) { e.preventDefault(); scheduleCommit(); return; }
    // Backspace at the start of a list item, as in Google Slides: a nested item moves out a level, an item of
    // the outermost list loses its bullet (its words stay where they are — the box is often the <ul> itself,
    // which nothing can leave); once without one, Backspace joins it to the line before (the browser's)
    if (e.key === 'Backspace' && !mod && !e.altKey && !e.shiftKey && !e.isComposing) {
      const at = listItemAtStart(editing, getSelection());
      if (at?.nested) { e.preventDefault(); exec('outdent'); return; }
      if (at && getComputedStyle(at.item).display === 'list-item' && getComputedStyle(at.item).listStyleType !== 'none') {
        e.preventDefault(); at.item.style.listStyleType = 'none'; scheduleCommit(); return;
      }
    }
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !mod && !e.shiftKey && !e.altKey) {
      const c = chipBeside(e.key === 'ArrowLeft' ? 'before' : 'after');
      if (c) { e.preventDefault(); openChip(c, null, e.key === 'ArrowLeft' ? 'end' : 'start'); return; }
    }
    // undo / redo: the retyping ends first — the box being retyped is kept as it is while new versions
    // come in (reconcile's guard), so the undone text never showed and ⌘Z seemed to do nothing
    if (mod && /^[zy]$/i.test(e.key)) { e.preventDefault(); stopText(); fwd(e); return; }
    // link, citation, cross-reference: the editor's dialogs (as in documents: Ctrl+K, Ctrl+Shift+C, Ctrl+Shift+I)
    if (mod && ((!e.shiftKey && e.key.toLowerCase() === 'k') || (e.shiftKey && /^[ci]$/i.test(e.key)) || e.key === ';')) { e.preventDefault(); commitText(); fwd(e); return; }
    if (mod && /^[bi]$/i.test(e.key)) { e.preventDefault(); exec(e.key.toLowerCase() === 'b' ? 'bold' : 'italic'); return; }
    if (mod && e.key.toLowerCase() === 'u') { e.preventDefault(); exec('underline'); return; }
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); commitText(); fwd(e); return; }
    // find and replace on the slides: the editor's bar (not the browser's find)
    if (mod && !e.altKey && /^[fh]$/i.test(e.key)) { e.preventDefault(); commitText(); fwd(e); return; }
    // Tab in a list item nests it (Shift+Tab lifts it back), as in PowerPoint; elsewhere it stays in the
    // text — the browser moved the focus out of the frame, and the next words went into the speaker notes
    if (e.key === 'Tab' && !mod && !e.altKey) {
      e.preventDefault();
      if (textListItem(editing, getSelection()?.anchorNode)) exec(e.shiftKey ? 'outdent' : 'indent');
      return;
    }
    // Enter in a text box that is a paragraph or a heading: a line break — a paragraph inside it would be
    // pushed out of the box by the parser (a stray box at the slide's corner after a reload)
    if (e.key === 'Enter' && !mod && !e.altKey && PHRASING_BOXES.has(editing.localName) && !getSelection()?.anchorNode?.parentElement?.closest('li')) {
      e.preventDefault();
      document.execCommand('insertLineBreak');
      return;
    }
    return;
  }
  const tag = (e.target as Element | null)?.localName;
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
  if (e.key === 'Escape') {
    e.preventDefault();
    // (nothing selected in the theme view: the editor leaves it)
    if (tool !== 'select' || (themeView && !selected.length)) { fwd(e); return; }
    selectParent();
    return;
  }
  const free = selected.filter(s => !isLocked(s));
  if ((e.key === 'Delete' || e.key === 'Backspace') && selected.length) {
    e.preventDefault();
    removeSelected();
    return;
  }
  if (e.key === 'Enter' && selected.length === 1 && tableEnter(selected[0])) { e.preventDefault(); return; }
  if (e.key === 'Enter' && selected.length === 1 && canType(selected[0])) { e.preventDefault(); beginText(selected[0] as HTMLElement, null, true); return; }
  if (e.key.startsWith('Arrow') && selected.length && !mod && !e.altKey) {
    e.preventDefault();
    nudge(e.key, e.shiftKey);
    return;
  }
  if (mod && e.key.toLowerCase() === 'd' && selected.length) {
    e.preventDefault();
    const paths = selected.map(pathOf).filter((p): p is Path => !!p);
    commit([{ t: 'duplicate', paths }]);
    return;
  }
  if (mod && e.key.toLowerCase() === 'a' && state.kind !== 'page') {
    e.preventDefault();
    selectAllOnSlide();
    return;
  }
  if (mod && e.altKey && e.code === 'KeyM') { e.preventDefault(); newComment(); return; }
  if (mod || e.key === 'F5' || e.key === 'Delete') { if (!['c', 'x', 'v'].includes(e.key.toLowerCase())) { e.preventDefault(); fwd(e); } return; }
  // a letter on a selected text object (or shape) starts retyping it
  if (e.key.length === 1 && !e.altKey && selected.length === 1 && canType(selected[0]) && !isLocked(selected[0])) {
    beginText(selected[0] as HTMLElement, null, true);
    return;
  }
  // one slide on the canvas: Page Down / Up go to the next / previous one (the editor's)
  if ((e.key === 'PageDown' || e.key === 'PageUp') && isSolo()) { e.preventDefault(); fwd(e); return; }
  if (e.key.length === 1 || e.key === 'F2') fwd(e);
}

/** the Objects pane's row under the pointer: its object outlined as under the pointer */
export function hoverPath(path: Path | null): void {
  const el = path ? liveAt(path) : null;
  if (el === hoverEl) return;
  hoverEl = el;
  draw();
}

/** Escape: a level up — from an object of a group (or a part of a drawing) to the group, else nothing selected */
export function selectParent(): void {
  if (editing) return;
  const p = selected.length === 1 ? selected[0].parentElement ?? (selected[0].parentNode as Element | null) : null;
  selected = p && srcOf.has(p) && !p.classList.contains('slide') && p !== document.body ? [p] : [];
  report(); draw();
}

/** an arrow key: the selection moved by 1 px (Shift: 10) */
export function nudge(key: string, shift: boolean): void {
  if (editing) return;
  const step = shift ? 10 : 1;
  const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
  const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0;
  const els = selected.filter(s => !isLocked(s) && movable(s)).map(s => start(s as HTMLElement));
  if (!els.length) return;
  for (const d of els) placeLive(d, dx, dy);
  commit([...els.map(styleOp).filter((x): x is HtmlOp => !!x), ...refitGroups(els.map(d => d.el))]);
  draw();
}

function fwd(e: KeyboardEvent): void {
  post({ ol: 'key', key: e.key, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey });
}

/* the clipboard (clip.ts): with the keyboard in the frame — mostly it is in the editor, which does the same */

/**
 * Words copied (or cut) while a text is retyped: its formulas, references and citations as their
 * TeX. The browser's own copy took a formula's drawing, which has no text — a copy of words round an
 * equation came out without it. (The HTML is marked, so a document pastes the TeX as formulas.)
 */
function copyWords(e: ClipboardEvent, cut: boolean): boolean {
  const s = getSelection();
  if (!editing || !s || s.isCollapsed || !s.rangeCount || !e.clipboardData) return false;
  const range = s.getRangeAt(0);
  if (!editing.contains(range.commonAncestorContainer)) return false;
  const box = document.createElement('div');
  box.append(range.cloneContents());
  if (!box.querySelector('.ol-mathchip, .ol-refchip')) return false;
  for (const x of Array.from(box.querySelectorAll('[data-ol-runtime]'))) x.remove();
  unchip(box);
  e.preventDefault();
  e.clipboardData.setData('text/plain', plainText(box));
  e.clipboardData.setData('text/html', `<!--overlyx-tex-->${box.innerHTML}`);
  if (cut) document.execCommand('delete');
  return true;
}

function onCopy(e: ClipboardEvent): void {
  if (drawInput && drawAhead) return;
  if (isCropping()) return;
  if (editing) { copyWords(e, false); return; }
  if (!selected.length || !e.clipboardData) return;
  const c = clipOf(selected);
  if (!c) return;
  e.preventDefault();
  e.clipboardData.setData('text/html', c.html);
  e.clipboardData.setData('text/plain', c.plain);
}

function onCut(e: ClipboardEvent): void {
  if (drawInput && drawAhead) return;
  if (isCropping()) return;
  if (editing) { copyWords(e, true); return; }
  if (!selected.length) return;
  onCopy(e);
  const paths = selected.filter(s => !isLocked(s)).map(pathOf).filter((p): p is Path => !!p);
  selected = [];
  report();
  commit([{ t: 'remove', paths }]);
}

function onPaste(e: ClipboardEvent): void {
  if (drawInput && drawAhead) return;
  if (isCropping()) return;
  if (editing || !e.clipboardData) return;
  e.preventDefault();
  const cd = e.clipboardData;
  const files = Array.from(cd.files ?? []);
  const html = cd.getData('text/html'), plain = cd.getData('text/plain');
  void Promise.all(files.map(async f => ({ name: f.name, type: f.type, data: await f.arrayBuffer() }))).then(fs2 => pasteHere({ html, plain, files: fs2 }));
}

/** a paste (into the frame, or passed on by the editor) */
export function pasteHere(d: Parameters<typeof paste>[0]): void {
  if (isCropping() || editing) return;
  paste(d);
}

function onContextMenu(e: MouseEvent): void {
  if (isCropping()) return;
  e.preventDefault();
  e.stopPropagation();
  if (editing) { const emoji = emojiAtPointer(editing, e.clientX, e.clientY); if (emoji) { post({ ol: 'contextmenu', x: e.clientX, y: e.clientY, on: 'object', emoji }); return; } }
  // (typing in a table's cell: the table's menu — rows and columns)
  if (editing && !typingInCell()) return;
  const el = objectFor(e.target as Element, e.ctrlKey || e.metaKey, { x: e.clientX, y: e.clientY });
  if (editing && (!el || !selected.includes(el))) stopText();
  if (el && !selected.includes(el)) { selected = [el]; report(); draw(); }
  tableMenuAt(el, e);
  // the shape of a drawing under the pointer: the menu's "Edit points" edits that one
  setMenuShape(el && e.target instanceof SVGElement && el.contains(e.target) ? e.target : null);
  const on = el ? 'object' : slideOf(e.target as Element) ? 'slide' : 'canvas';
  const s = slideOf(e.target as Element);
  // two shapes crossing under the pointer: the lower one can be woven over the upper one there (weave.ts)
  const woven = el ? weaveMenu(e.clientX, e.clientY, e.target as Element) : null;
  // the point of the slide (its px): a guide added there
  const sr = s ? docRect(s) : null;
  const at = s && sr && sr.w && sr.h ? { x: (e.pageX - sr.x) * (s.offsetWidth / sr.w), y: (e.pageY - sr.y) * (s.offsetHeight / sr.h) } : undefined;
  post({ ol: 'contextmenu', x: e.clientX, y: e.clientY, on, slide: s ? slides().indexOf(s) : undefined, ...(woven ? { weave: woven } : {}), ...(at ? { at } : {}) });
}

/* ------------------------------------------------------------------ the slide in view */

let lastVisible = -1;
export function visibleSlideEl(): HTMLElement | null {
  if (isSolo()) return slides()[soloIndex()] ?? null;
  const ss = slides();
  const mid = scrollY + innerHeight / 2;
  let best: HTMLElement | null = null, bd = Infinity;
  for (const s of ss) { const r = docRect(s); const d = mid < r.y ? r.y - mid : mid > r.y + r.h ? mid - r.y - r.h : 0; if (d < bd) { bd = d; best = s; } }
  return best;
}
export function visibleSlide(): void {
  if (isSolo()) { const k = soloIndex(); if (k !== lastVisible) { lastVisible = k; post({ ol: 'visible', slide: k }); postSequence(); postObjects(); } return; }
  const s = visibleSlideEl();
  const i = s ? slides().indexOf(s) : -1;
  if (i !== lastVisible) { lastVisible = i; post({ ol: 'visible', slide: i }); postSequence(); postObjects(); }
}

export function scrollToSlide(i: number, smooth = false): void {
  if (isSolo()) {
    if (!showSlide(i)) return;
    lastVisible = soloIndex();
    // what was going on on the slide before ends there
    stopText();
    if (isCropping()) endCrop(true);
    endNodes();
    hoverEl = null;
    const s = slides()[soloIndex()];
    const kept = selected.filter(el => s && s.contains(el));
    if (kept.length !== selected.length) { selected = kept; report(); }
    draw();
    sendLayout();
    postSequence();
    postObjects();
    return;
  }
  const s = slides()[i];
  if (!s) return;
  const r = docRect(s);
  scrollTo({ top: Math.max(0, r.y - Math.max(16, (innerHeight - r.h) / 2)), behavior: smooth ? 'smooth' : 'auto' });
}

void MODE;
