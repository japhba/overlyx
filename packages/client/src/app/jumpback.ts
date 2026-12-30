/**
 * The way back from a click-jump: ⌘/Ctrl+click on a cross-reference, a link to a file of the project
 * or a child document (editor/assembly.ts), or "Go to label", remembers the place clicked, and the
 * status bar shows "↩ Back" beside the page count (StatusBar.tsx JumpBackChip) while it is of use. It leaves
 *  - when used (after several jumps in a row it steps back one at a time),
 *  - when the place comes into view again by scrolling, or Navigate ▸ Back returned to it,
 *  - after IDLE_MS without scrolling or typing (not while the pointer is on it).
 * A jump that did not leave the screen shows none. In step with the navigation history (navhistory.ts):
 * the chip's Back is its Back, so Forward goes to the target again.
 */
import { TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { editorContext, viewDocId } from '../editor/context';
import { cursorToSave, restoredCursorPos } from '../editor/cursormemory';
import { markPlace } from '../editor/permalink';
import { navHistory, type NavLocation } from './navhistory';

export const IDLE_MS = 90_000;
const MAX = 20;

interface Origin {
  view: EditorView;
  /** the reference or link clicked */
  el: HTMLElement | null;
  loc: NavLocation;
  /** what was clicked, for the tooltip */
  what: string;
  /** where it stood below the scroller's top edge: Back puts it there again */
  offset: number;
  /** the jump left the document (its editor may still be on the screen while the other one loads) */
  elsewhere: boolean;
  /** the navigation history has been elsewhere since (so its return here is one) */
  away: boolean;
}

/** a place in another window's editor (VS Code: every file has a webview of its own): `remote` goes there */
interface Remote { what: string; remote: () => void }
const isRemote = (o: Origin | Remote): o is Remote => 'remote' in o;

let stack: (Origin | Remote)[] = [];
/** the jump being followed right now, and whether its target opens in an editor of its own (`leaveByJump`) */
let following: Origin | null = null;
/** the place left for another window's editor, until its Back comes (`returnToJump`) */
let parked: Origin | null = null;
let held = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let raf = 0;
let showElsewhere: ((loc: NavLocation) => void) | null = null;
const listeners = new Set<() => void>();
const top = (): Origin | Remote | undefined => stack[stack.length - 1];

export const jumpBackTarget = (): { what: string } | null => top() ?? null;
export function subscribeJumpBack(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; }
/** how the shell shows a place of a document that is not open any more (App.tsx; VS Code opens other files in tabs of their own) */
export function setJumpBackOpener(open: ((loc: NavLocation) => void) | null): void { showElsewhere = open; }
/** the pointer is on the chip: it stays */
export function holdJumpBack(on: boolean): void { held = on; restartClock(); }

function changed(): void { restartClock(); for (const l of listeners) l(); }
function restartClock(): void {
  clearTimeout(timer);
  if (stack.length && !held) timer = setTimeout(() => { stack = []; changed(); }, IDLE_MS);
}

const scrollerOf = (view: EditorView) => view.dom.closest<HTMLElement>('.editor-scroll');
const alive = (o: Origin) => !o.view.isDestroyed && o.view.dom.isConnected;
function inView(o: Origin): boolean {
  if (o.elsewhere || !alive(o) || !o.el?.isConnected) return false;
  const r = o.el.getBoundingClientRect(), s = scrollerOf(o.view)?.getBoundingClientRect();
  return (r.width > 0 || r.height > 0) && r.bottom > Math.max(0, s?.top ?? 0) && r.top < Math.min(innerHeight, s?.bottom ?? innerHeight);
}
/** the places seen again need no way back */
function dropSeen(): void {
  raf = 0;
  const n = stack.length;
  for (let o = top(); o && !isRemote(o) && (inView(o) || (!alive(o) && !showElsewhere)); o = top()) stack.pop();
  if (stack.length !== n) changed();
}

let installed = false;
function install(): void {
  if (installed) return;
  installed = true;
  addEventListener('scroll', () => {
    if (!stack.length) return;
    restartClock();
    if (!raf) raf = requestAnimationFrame(dropSeen);
  }, { capture: true, passive: true });
  addEventListener('keydown', () => { if (stack.length) restartClock(); }, true);
  navHistory.subscribe(() => {
    const o = top(), at = navHistory.current();
    if (!o || isRemote(o) || !at) return;
    const here = at.docId === o.loc.docId && at.cursor?.pos === o.loc.cursor?.pos;
    if (!here) o.away = true;
    else if (o.away) { stack.pop(); changed(); }
  });
}

/** Follow the reference or link at `pos` of `view` (`go` does it), keeping the way back to it. */
export function followJump(view: EditorView, pos: number, what: string, go: () => void): void {
  install();
  // the cursor to the place clicked: what Back (the history's too) returns to
  try { view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos), -1)).setMeta('addToHistory', false)); } catch { /* no place for a cursor there */ }
  const dom = view.nodeDOM(pos), el = dom instanceof HTMLElement ? dom : null;
  const origin: Origin = {
    view, el, what, away: false, elsewhere: false,
    loc: { docId: viewDocId(view), cursor: cursorToSave(view.state) },
    offset: el ? el.getBoundingClientRect().top - (scrollerOf(view)?.getBoundingClientRect().top ?? 0) : 0,
  };
  const selection = view.state.selection, hash = location.hash;
  following = origin;
  try { go(); } finally { following = null; }
  // (nowhere to go — an unknown label, a file opened in another tab: nothing to come back from)
  if (view.state.selection.eq(selection) && (editorContext.activeView ?? view) === view && location.hash === hash) return;
  origin.elsewhere = location.hash !== hash;
  const at = navHistory.current();
  origin.away = !!at && !(at.docId === origin.loc.docId && at.cursor?.pos === origin.loc.cursor?.pos);
  // once the target is on the screen: is the place clicked still there too?
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (inView(origin)) return;
    stack = [...stack.slice(1 - MAX), origin];
    changed();
  }));
}

export function jumpBack(): void {
  const o = stack.pop();
  if (!o) return;
  held = false;   // (the chip goes from under the pointer: no pointerleave)
  if (isRemote(o)) o.remote(); else restore(o);
  changed();
}

/** A shell whose files open in editors of their own (VS Code) is about to open the target of a click-jump: what was clicked, for that editor's chip; undefined when no jump is being followed. */
export function leaveByJump(): string | undefined {
  if (!following) return undefined;
  parked = following;
  return following.what;
}
/** This editor was opened by a click-jump in another one: `go` returns there. */
export function offerJumpBack(what: string, go: () => void): void {
  install();
  stack = [...stack.slice(1 - MAX), { what, remote: go }];
  changed();
}
/** The way back was taken in the other editor: the place left, once this one is on the screen again. */
export function returnToJump(): void {
  const o = parked;
  parked = null;
  if (!o || !alive(o)) return;
  let tries = 120;
  const when = () => { if (o.view.dom.getBoundingClientRect().height > 0) restore(o); else if (tries-- > 0) requestAnimationFrame(when); };
  requestAnimationFrame(when);
}

function restore(o: Origin): void {
  const prev = navHistory.previous();
  const step = !!prev && prev.docId === o.loc.docId && prev.cursor?.pos === o.loc.cursor?.pos;
  if (step) navHistory.back();
  if (o.elsewhere || !alive(o)) showElsewhere?.(o.loc);
  else {
    const { view } = o, doc = view.state.doc;
    let pos = -1;
    if (o.el?.isConnected) { try { pos = view.posAtDOM(o.el, 0); } catch { /* drawn anew */ } }
    if (pos < 0) pos = o.loc.cursor ? restoredCursorPos(doc, o.loc.cursor) : 0;
    const show = () => view.dispatch(view.state.tr.setSelection(TextSelection.near(doc.resolve(Math.min(pos, doc.content.size)), -1)).scrollIntoView().setMeta('addToHistory', false));
    try { if (step) show(); else navHistory.jump(show); } catch { /* not a valid place any more */ }
    navHistory.restored();
    view.focus();
    // the reference where it stood on the screen, and marked: the eye finds it at once
    const settle = () => {
      const s = scrollerOf(view);
      if (s && o.el?.isConnected) s.scrollTop += o.el.getBoundingClientRect().top - s.getBoundingClientRect().top - o.offset;
    };
    settle();
    requestAnimationFrame(() => {
      settle();   // (formulas on the way may have been typeset only now)
      if (o.el?.isConnected) markPlace(() => (o.el!.isConnected ? [...o.el!.getClientRects()] : []), () => scrollerOf(view)?.getBoundingClientRect() ?? null);
    });
  }
}
