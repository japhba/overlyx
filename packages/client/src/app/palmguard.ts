/**
 * A resting hand selects nothing (the user, Dec 2026: "palm rejection is not working on safari ipad,
 * it keeps highlight-selecting text in the ui, especially in the bottom left"). Writing with the
 * Pencil, the heel of the hand lies on the screen; iPadOS passes such a touch on as a finger, and a
 * finger held still is Safari's long press — it selected the words under it: the status bar, the file
 * list, labels, a comment.
 *
 * - The interface's chrome is never text to select (styles.css: the status bar, the activity bar, the
 *   file tree, the panels' tabs; menus and toolbars already were).
 * - While a Pencil is in hand — from its touch on this page or in a slide's frame (DeliverableEditor's
 *   `penDown`) until HOLD_MS after the last — nothing but text being edited can be selected
 *   (`html.ol-pen-hand`), Safari's selection is refused as it starts, and one the hand made just
 *   before the Pencil touched is taken away.
 *
 * Fields, text areas and editable text keep their selection all the while: the Pencil's Scribble
 * writes into them, and the caret in a document stays where it is.
 */

/** how long after the Pencil's last touch the hand still counts as resting (ms) */
export const HOLD_MS = 30_000;
const EDITABLE = 'input, textarea, select, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]';
const CLASS = 'ol-pen-hand';

let on = false;
let timer: ReturnType<typeof setTimeout> | undefined;

const elementOf = (n: Node | null | undefined): Element | null => (!n ? null : n.nodeType === 1 ? n as Element : n.parentElement);
/** inside text being edited (a field, a document's text): its selection is the writer's */
export const inEditable = (n: Node | null | undefined): boolean => !!elementOf(n)?.closest(EDITABLE);

/** a selection outside editable text, taken away */
function clearStray(): void {
  const s = typeof getSelection === 'function' ? getSelection() : null;
  if (!s || s.isCollapsed || !s.rangeCount || inEditable(s.anchorNode)) return;
  s.removeAllRanges();
}

/** A Pencil touched (here or in a frame): the hand resting beside it selects nothing until HOLD_MS after. */
export function penInHand(): void {
  if (typeof document === 'undefined') return;
  clearStray();
  if (!on) { on = true; document.documentElement.classList.add(CLASS); }
  clearTimeout(timer);
  timer = setTimeout(() => { on = false; document.documentElement.classList.remove(CLASS); }, HOLD_MS);
}

export function penHandOn(): boolean { return on; }

let installed = false;
/** On a touch screen: the Pencil's touches watched, selections a resting hand begins refused. */
export function initPalmGuard(): void {
  if (installed || typeof window === 'undefined' || !((navigator.maxTouchPoints ?? 0) > 0)) return;
  installed = true;
  window.addEventListener('pointerdown', (e: PointerEvent) => { if (e.pointerType === 'pen') penInHand(); }, { capture: true, passive: true });
  // (Safari's long press: refused as it starts — else taken away as soon as it shows)
  document.addEventListener('selectstart', e => { if (on && !inEditable(e.target as Node | null)) e.preventDefault(); }, true);
  document.addEventListener('selectionchange', () => { if (on) clearStray(); });
}
