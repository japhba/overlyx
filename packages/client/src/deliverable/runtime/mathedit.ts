/**
 * Formulas in a text being retyped are edited with LyX's formula editor. While edit.ts retypes a
 * text, each \( \), \[ \] or $$ $$ of it is a "chip": the typeset formula, one character for the
 * text around it (contenteditable=false). A click on a chip, an arrow key into it or Ctrl+M (a new
 * one) opens LyX's math field over it in the editor: DeliverableEditor lays a LyxMathField exactly
 * over the chip — same font (MathJax's New Computer Modern), same size, same baseline, growing from
 * the same side — and once it is drawn (`mathShown`) the field has the formula. As long as nothing
 * was changed the chip stays what is seen (`keep`: the field shows its cursor only): the page draws a
 * formula as outlines and the field as text, which a browser sets on whole pixels, so the field's
 * own drawing sat a fraction of a pixel off and the formula seemed to move when it was clicked and
 * back when it was left. With the first change the field draws the formula (`mathShown` again,
 * without `keep`) and the chip is hidden, keeping the room the formula takes. The field sends the
 * formula back as it changes (`mathSet`: the chip typeset again, so the text around it reflows)
 * and when it is left (`mathDone`: the chip shown, then `mathClose` takes the field away — never a
 * moment without the formula). Written back as text the formula keeps the source it had, unless
 * it was changed.
 */
import type { MathBox, KeyPress } from '../protocol';
import { post } from './env';
import { typeset, untypeset } from './math';
import { refreshCites } from './cite';
import { citeRegExp, hasCite } from '@overlyx/core/html/refs.ts';
import { bufferedTextHtml } from '../recovery';

/**
 * What a retyped text shows as chips: formulas (\( \), \[ \], $$ $$, environments — equation,
 * align … — edited with LyX's formula editor) and, uneditable, references (\ref, \eqref: their
 * numbers) and citations (\cite …: their labels, cite.ts).
 */
const CHIP_RE = new RegExp(String.raw`\\\(([\s\S]*?)\\\)|\\\[([\s\S]*?)\\\]|\$\$([\s\S]*?)\$\$|(\\begin\{([A-Za-z]+\*?)\}[\s\S]*?\\end\{\5\})|(\\(?:eq)?ref\{[^}]*\})|(` + citeRegExp().source + ')', 'g');
const CHIPPED = /\\\(|\\\[|\$\$|\\begin\{[A-Za-z]+\*?\}|\\(?:eq)?ref\{/;
/** `env`: the formula is an environment, written as it is */
const DELIMS: Record<string, [string, string]> = { '(': ['\\(', '\\)'], '[': ['\\[', '\\]'], '$$': ['$$', '$$'], env: ['', ''] };
const isEnv = (tex: string) => /^\\begin\{([A-Za-z]+\*?)\}[\s\S]*\\end\{\1\}$/.test(tex.trim());

let seq = 0;
/** the chip whose formula is open in the editor */
let open: HTMLElement | null = null;
let openedAt = 0;
/** Keep both native and host-returned prose behind the same caret handoff. */
let closing: { id: number; finish: (stopping?: boolean) => void } | null = null;

export const isChip = (n: Node | null | undefined): n is HTMLElement => n instanceof HTMLElement && n.classList.contains('ol-mathchip');

function chip(tex: string, delim: string, src: string | null): HTMLElement {
  const c = document.createElement('span');
  c.className = 'ol-mathchip ol-tex';
  c.contentEditable = 'false';
  c.dataset.olChip = String(++seq);
  c.dataset.olTex = tex;
  c.dataset.olDelim = delim;
  if (src !== null) { c.dataset.olSrc = src; c.dataset.olSrcTex = tex; }
  const [a, b] = DELIMS[delim];
  c.textContent = a + tex + b;
  return c;
}

/** a reference or citation as an uneditable chip: MathJax numbers a reference, cite.ts labels a citation */
function refChip(src: string): HTMLElement {
  const c = document.createElement('span');
  c.contentEditable = 'false';
  c.dataset.olSrc = src;
  if (hasCite(src)) { c.className = 'ol-refchip ol-citechip'; c.setAttribute('data-ol-cite', src); c.textContent = '…'; }
  else { c.className = 'ol-refchip ol-tex'; c.textContent = src; }
  return c;
}

/** the formulas, references and citations of a text (its source markup, just put in) made chips at once, typeset when `ready` resolves */
export function chipify(el: HTMLElement): { chips: HTMLElement[]; ready: Promise<void> } {
  const chips: HTMLElement[] = [];
  const refs: HTMLElement[] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: n => (n.parentElement?.closest('script, style, code, pre, textarea') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (CHIPPED.test(n.nodeValue ?? '') || hasCite(n.nodeValue ?? '')) texts.push(n as Text);
  for (const t of texts) {
    const s = t.nodeValue ?? '';
    const frag = document.createDocumentFragment();
    let last = 0, found = 0;
    for (const m of s.matchAll(CHIP_RE)) {
      found++;
      if (m.index! > last) frag.append(s.slice(last, m.index));
      if (m[6] !== undefined || m[7] !== undefined) {
        const r = refChip(m[0]);
        refs.push(r);
        frag.append(r);
      } else {
        const env = m[4] !== undefined;
        const delim = m[1] !== undefined ? '(' : m[2] !== undefined ? '[' : env ? 'env' : '$$';
        const c = chip(env ? m[4] : (m[1] ?? m[2] ?? m[3]).trim(), delim, m[0]);
        chips.push(c);
        frag.append(c);
      }
      last = m.index! + m[0].length;
    }
    if (!found) continue;
    if (last < s.length) frag.append(s.slice(last));
    t.replaceWith(frag);
  }
  if (refs.some(r => r.classList.contains('ol-citechip'))) refreshCites();
  const tex = [...chips, ...refs.filter(r => !r.classList.contains('ol-citechip'))];
  return { chips, ready: tex.length ? typeset(tex) : Promise.resolve() };
}

/** a reference or citation put at the caret of the text being retyped (the toolbar's pickers) */
export function insertRefChip(editing: HTMLElement, src: string): void {
  // Native End/Home can leave the caret inside an atomic citation/reference.
  // Picker insertion must use its boundary, or unchip would discard a nested chip.
  recoverChipCaret(editing, 'after');
  const c = refChip(src);
  const sel = getSelection();
  let r = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
  if (!r || !editing.contains(r.startContainer)) { r = document.createRange(); r.selectNodeContents(editing); r.collapse(false); }
  r.deleteContents();
  r.insertNode(c);
  r.setStartAfter(c); r.collapse(true);
  sel?.removeAllRanges(); sel?.addRange(r);
  if (c.classList.contains('ol-citechip')) refreshCites(); else void typeset([c]);
}

/** a chip as text again: its source as written, or the formula as it is now */
export function chipText(c: HTMLElement): string {
  if (c.classList.contains('ol-refchip')) return c.dataset.olSrc ?? '';
  const tex = c.dataset.olTex ?? '';
  // A newly drawn Formula already has an empty TeX placeholder in the source.
  // Keep it in the initial before snapshot: dropping it would make a later
  // incremental edit append its real formula beside a supposedly remote one.
  // doneChip removes an empty chip when editing finishes; a nonempty original
  // cleared by its author must still serialize as empty, never resurrected.
  if (!tex.trim()) return c.dataset.olSrcTex === '' ? c.dataset.olSrc ?? '' : '';
  if (c.dataset.olSrc !== undefined && c.dataset.olSrcTex === tex) return c.dataset.olSrc;
  if (c.dataset.olDelim === 'env') return tex.trim();
  const [a, b] = DELIMS[c.dataset.olDelim ?? '('] ?? DELIMS['('];
  return c.dataset.olDelim === '(' ? `${a}${tex}${b}` : `${a} ${tex} ${b}`;
}

/** the chips of a copy of the text (cleanHtml) put back as text */
export function unchip(root: HTMLElement): void {
  for (const c of Array.from(root.querySelectorAll<HTMLElement>('.ol-mathchip, .ol-refchip'))) {
    // the no-break space a browser types beside an uneditable element is a space
    const p = c.previousSibling, n = c.nextSibling;
    if (p?.nodeType === Node.TEXT_NODE && p.nodeValue?.endsWith('\u00a0')) p.nodeValue = p.nodeValue.slice(0, -1) + ' ';
    if (n?.nodeType === Node.TEXT_NODE && n.nodeValue?.startsWith('\u00a0')) n.nodeValue = ' ' + n.nodeValue.slice(1);
    c.replaceWith(document.createTextNode(chipText(c)));
  }
}

const chipById = (id: number): HTMLElement | null => document.querySelector<HTMLElement>(`.ol-mathchip[data-ol-chip="${id}"]`);

/** MathJax's em per ex of the text (1 / its font's x-height), read off a formula it drew */
let emPerEx = 1 / 0.442;

/** where the chip's formula is drawn: its box, baseline, em and the side it grows from */
function boxOf(c: HTMLElement): MathBox {
  const cont = c.querySelector<HTMLElement>('mjx-container');
  const svg = cont?.querySelector<SVGSVGElement>(':scope > svg') ?? null;
  const s = getComputedStyle(c);
  // (a numbered equation's SVG is as wide as its line, its viewBox kept in data-mjx-viewBox)
  const vbAttr = svg?.getAttribute('data-mjx-viewBox')?.split(/[\s,]+/).map(Number);
  const vb = svg?.viewBox?.baseVal?.height ? svg.viewBox.baseVal : vbAttr && vbAttr.length === 4 ? { y: vbAttr[1], height: vbAttr[3] } : null;
  let r: DOMRect, em: number, baseline: number;
  if (svg && vb && vb.height && svg.getBoundingClientRect().height) {
    // (the viewBox is in thousandths of the math font's em, its y = 0 the baseline)
    const r0 = svg.getBoundingClientRect();
    em = r0.height * 1000 / vb.height;
    baseline = r0.top - vb.y / vb.height * r0.height;
    // an inline formula is in pieces where its line may break (MathJax's inline breaks): all of them on its first line
    let x0 = r0.left, x1 = r0.right, y0 = r0.top, y1 = r0.bottom;
    for (const p of Array.from(cont!.children)) {
      const pr = p.getBoundingClientRect();
      if (p === svg || !pr.width || pr.top >= r0.bottom || pr.bottom <= r0.top) continue;
      x0 = Math.min(x0, pr.left); x1 = Math.max(x1, pr.right); y0 = Math.min(y0, pr.top); y1 = Math.max(y1, pr.bottom);
    }
    r = new DOMRect(x0, y0, x1 - x0, y1 - y0);
    const ex = parseFloat(svg.getAttribute('height') ?? '');
    if (ex > 0) emPerEx = ex * 1000 / vb.height;
  } else {
    // an empty formula: its baseline and the text's x-height from a mark beside it
    r = c.getBoundingClientRect();
    const m = document.createElement('span');
    m.setAttribute('data-ol-runtime', '');
    m.style.cssText = 'display:inline-block;width:0;height:1ex;vertical-align:baseline;padding:0;border:0;margin:0';
    c.after(m);
    const mr = m.getBoundingClientRect();
    m.remove();
    baseline = mr.bottom;
    em = (mr.height || parseFloat(s.fontSize) * 0.45) * emPerEx;
  }
  // a displayed formula is centred in its line by MathJax; an inline one goes with its line
  const ta = getComputedStyle(cont && c.dataset.olDelim !== '(' ? cont : c).textAlign;
  const rtl = s.direction === 'rtl';
  const align = /center/.test(ta) ? 'center' : ta === 'right' || (ta === 'end' && !rtl) || (ta === 'start' && rtl) ? 'right' : 'left';
  return { rect: { x: r.left, y: r.top, w: r.width, h: r.height }, baseline, em, align };
}

/** the editor opens LyX's formula editor on the chip (`at`: a click there, frame client px) */
export function openChip(c: HTMLElement, at: { x: number; y: number } | null, where: 'start' | 'end' = 'end', dollar?: '$' | '$$'): void {
  // Even reopening the same chip must settle the previous close first: its
  // later render must not close the new field or reset the new caret.
  closing?.finish();
  if (open && open !== c) closeChip();
  open = c;
  openedAt = performance.now();
  held = [];
  post({ ol: 'mathEdit', id: Number(c.dataset.olChip), tex: c.dataset.olTex ?? '', display: c.dataset.olDelim !== '(', box: boxOf(c), color: getComputedStyle(c).color, at, where, dollar });
}

export const keyPress = (e: KeyboardEvent): KeyPress => ({ key: e.key, shift: e.shiftKey || undefined, ctrl: e.ctrlKey || undefined, alt: e.altKey || undefined, meta: e.metaKey || undefined });
export const isModifierKey = (e: KeyboardEvent) => e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta' || e.key === 'AltGraph' || e.key === 'CapsLock';

/** keys typed while the chip was opening (LyX's formula editor had not the keyboard yet) */
let held: KeyPress[] = [];
export function holdKey(k: KeyPress): void { held.push(k); }

/**
 * Keys typed in the text while the formula is being left (the editor gave the keyboard back, its
 * mathDone not here yet): typed once the caret is beside the formula again.
 */
let after: KeyPress[] = [];
let afterTimer: ReturnType<typeof setTimeout> | null = null;
export function holdAfter(k: KeyPress): void {
  after.push(k);
  if (!afterTimer) afterTimer = setTimeout(() => {
    afterTimer = null;
    // A slow MathJax render is not permission to type at the old math caret.
    if (!closing) flushAfter();
  }, 600);
}
/** Host-returned keys join native keys rather than a separate Promise queue. */
export function holdIfLeaving(keys: KeyPress[]): boolean {
  if (!closing) return false;
  for (const key of keys) holdAfter(key);
  return true;
}
function takeAfter(): KeyPress[] {
  if (afterTimer) { clearTimeout(afterTimer); afterTimer = null; }
  const keys = after;
  after = [];
  return keys;
}
/** A click or new retyping explicitly settles the old caret before moving it. */
export function flushAfter(): void {
  if (closing) { closing.finish(); return; }
  typeKeysHere(takeAfter(), chipHooks.stop);
}
/** edit.ts's end of retyping (an Escape typed ahead) */
export const chipHooks = { stop: () => {} };

/**
 * Enter at the caret is a line break, not a paragraph: the text being retyped is a heading or a
 * paragraph (a title, a subtitle) and the caret is in no list item — as the Enter key itself does
 * there (edit.ts onKeyDown). A paragraph inside would make the box a <div>: the title lost its look.
 */
function breaksLine(): boolean {
  const n = getSelection()?.anchorNode;
  const el = n ? (n.nodeType === Node.ELEMENT_NODE ? n as Element : n.parentElement) : null;
  const box = el?.closest('[data-ol-editing]');
  return !!box && /^(p|h[1-6])$/.test(box.localName) && !el!.closest('li');
}

/** keys typed ahead, applied to the text being retyped at its caret (what they would have done there) */
export function typeKeysHere(keys: KeyPress[], stop?: () => void): void {
  const sel = getSelection();
  for (const k of keys) {
    if (k.ctrl || k.meta) continue;
    if (k.text !== undefined) document.execCommand('insertText', false, k.text);
    else if (k.key.length === 1 && !k.alt) document.execCommand('insertText', false, k.key);
    else if (k.key === 'Backspace') document.execCommand('delete');
    else if (k.key === 'Delete') document.execCommand('forwardDelete');
    else if (k.key === 'Enter') document.execCommand(k.shift || breaksLine() ? 'insertLineBreak' : 'insertParagraph');
    else if (k.key === 'ArrowLeft' || k.key === 'ArrowRight') sel?.modify(k.shift ? 'extend' : 'move', k.key === 'ArrowLeft' ? 'backward' : 'forward', 'character');
    else if (k.key === 'Escape') { stop?.(); return; }
  }
}

/**
 * The editor drew its field over the chip: the formula is the field's from here (`data-ol-mathediting`),
 * the keys typed meanwhile handed over. `keep`: the field shows only its cursor and the chip stays
 * seen under it (`data-ol-mathkept`, answered with `kept`); without it the chip is hidden, keeping its room.
 */
export function shownChip(id: number, keep = false): void {
  const c = chipById(id);
  const ours = !!c && c === open;
  if (ours) {
    c.setAttribute('data-ol-mathediting', '');
    c.toggleAttribute('data-ol-mathkept', keep);
  }
  post({ ol: 'mathKeys', id, keys: ours ? held : [], kept: (ours && keep) || undefined });
  held = [];
}

/** the formula open in the editor changed: the chip follows (hidden, it keeps the formula's room) */
export async function setChip(id: number, tex: string): Promise<void> {
  const c = chipById(id);
  if (!c) return;
  await render(c, tex);
  if (open === c) post({ ol: 'mathRect', id, box: boxOf(c) });
}

async function render(c: HTMLElement, tex: string): Promise<void> {
  if (c.dataset.olTex === tex && c.querySelector('mjx-container')) return;
  c.dataset.olTex = tex;
  // numbered in LyX's formula editor (Alt+M N, a label): an environment; numbering taken off: \[ \] again
  if (c.dataset.olDelim !== '(') c.dataset.olDelim = isEnv(tex) ? 'env' : c.dataset.olDelim === 'env' ? '[' : c.dataset.olDelim;
  untypeset([c]);
  const [a, b] = DELIMS[c.dataset.olDelim ?? '('] ?? DELIMS['('];
  c.textContent = a + tex + b;
  if (tex.trim()) await typeset([c]);
  else c.textContent = '';
}

/**
 * The formula editor left the formula: the chip shown again (gone when the formula was emptied),
 * the caret beside it on the side it was left by. Returns whether the chip is still there.
 */
export function doneChip(id: number, tex: string, dir: 'forward' | 'backward' | null, editing: HTMLElement | null, putBack = '', rest: KeyPress[] = []): Promise<boolean> {
  if ((closing && closing.id !== id) || (open && Number(open.dataset.olChip) !== id)) {
    // A delayed reply from the old field cannot finish the current field's job.
    const html = bufferedTextHtml(rest);
    if (html) post({ ol: 'recoveredText', html, reason: 'The formula changed before its following text arrived. Your text was kept here.' });
    post({ ol: 'mathClose', id });
    return Promise.resolve(true);
  }
  closing?.finish();
  const c = chipById(id);
  if (!c) {
    const keys = open && Number(open.dataset.olChip) === id ? [...rest, ...takeAfter()] : rest;
    if (open && Number(open.dataset.olChip) === id) open = null;
    const html = bufferedTextHtml(keys);
    if (html) post({ ol: 'recoveredText', html, reason: 'The formula was removed before its following text arrived. Your text was kept here.' });
    post({ ol: 'mathClose', id });
    return Promise.resolve(false);
  }
  // These keys were already typed in the host before it returned focus. Send
  // them with mathDone so a later native Escape cannot overtake a second message.
  after.unshift(...rest);
  const keep = !!tex.trim();
  let handoffDone!: (keep: boolean) => void;
  const handoff = new Promise<boolean>(resolve => { handoffDone = resolve; });
  let settled = false;
  const job = { id, finish(stopping = false) {
    if (settled) return;
    // Clear the barrier before replay: Escape may end retyping recursively.
    settled = true;
    if (closing === job) closing = null;
    if (open === c) open = null;
    c.removeAttribute('data-ol-mathediting');
    c.removeAttribute('data-ol-mathkept');
    post({ ol: 'mathClose', id });
    // This is the caret handoff, not the rendering promise. A click can finish
    // it while MathJax is still busy: subsequent host keys must not be stranded.
    handoffDone(keep);
    const keys = takeAfter();
    if (!editing || !editing.isConnected || !editing.contains(c)) {
      if (!keep) c.remove();
      const html = bufferedTextHtml(keys);
      if (html) post({ ol: 'recoveredText', html, reason: 'The text box closed before the formula finished. Your following text was kept here.' });
      return;
    }
    editing.focus({ preventScroll: true });
    const sel = getSelection();
    if (dir || !keep) {
      const r = document.createRange();
      if (keep && dir === 'forward') r.setStartAfter(c); else r.setStartBefore(c);
      r.collapse(true);
      if (!keep && putBack) {
        // Backspace in the empty formula `$` opened: restore the typed dollar.
        const t = document.createTextNode(putBack);
        const p = c.previousSibling;
        if (p?.nodeType === Node.TEXT_NODE && p.nodeValue?.endsWith('\u00a0')) p.nodeValue = p.nodeValue.slice(0, -1) + ' ';
        c.replaceWith(t);
        r.setStart(t, putBack.length); r.collapse(true);
      } else if (!keep) c.remove();
      sel?.removeAllRanges();
      sel?.addRange(r);
    }
    // closeChip is already inside stopText: an ahead Escape must not reenter it.
    typeKeysHere(keys, stopping ? undefined : chipHooks.stop);
  } };
  closing = job;
  void render(c, tex).then(() => job.finish(), () => {
    // Keep the editable source visible and the input path usable even if an
    // unexpected renderer failure escapes MathJax's ordinary parse fallback.
    c.removeAttribute('data-ol-texwait');
    for (const child of c.querySelectorAll('[data-ol-texwait]')) child.removeAttribute('data-ol-texwait');
    console.warn('Formula rendering failed; the editable TeX was retained.');
    job.finish();
  });
  return handoff;
}

/** the chip open in the editor: closed without its answer (the retyping ended) */
export function closeChip(): void {
  if (closing) { closing.finish(true); return; }
  if (!open) return;
  open.removeAttribute('data-ol-mathediting');
  open.removeAttribute('data-ol-mathkept');
  open = null;
  post({ ol: 'mathClose' });
}

export function openChipEl(): HTMLElement | null { return open && open.isConnected ? open : null; }
/** a formula opened that LyX's formula editor has not taken yet (keys typed meanwhile are the formula's) */
export function chipOpening(): boolean { return !closing && !!open && open.isConnected && !open.hasAttribute('data-ol-mathediting') && performance.now() - openedAt < 1500; }

/** where the open chip is now (the page scrolled, the text reflowed) */
export function trackChip(): void {
  if (open && open.isConnected) post({ ol: 'mathRect', id: Number(open.dataset.olChip), box: boxOf(open) });
}

/** a new (empty) formula at the caret of the text being retyped, opened at once (`dollar`: by typing `$`) */
export function insertChip(editing: HTMLElement, display: boolean, dollar?: '$' | '$$'): void {
  const c = chip('', display ? '[' : '(', null);
  const sel = getSelection();
  let r = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
  if (!r || !editing.contains(r.startContainer)) { r = document.createRange(); r.selectNodeContents(editing); r.collapse(false); }
  r.deleteContents();
  r.insertNode(c);
  r.setStartAfter(c); r.collapse(true);
  sel?.removeAllRanges(); sel?.addRange(r);
  openChip(c, null, 'end', dollar);
}

/** `$$` typed: the open (empty, inline) formula made a displayed one, opened again */
export function displayChip(id: number): void {
  closing?.finish();
  const c = chipById(id);
  if (!c || c !== open || c.dataset.olDelim !== '(') return;
  const d = chip('', '[', null);
  c.replaceWith(d);
  open = null;
  const r = document.createRange();
  r.setStartAfter(d); r.collapse(true);
  const sel = getSelection();
  sel?.removeAllRanges(); sel?.addRange(r);
  openChip(d, null, 'end', '$$');
}

/** the chip just before / after a collapsed caret (an arrow key goes into it) */
export function chipBeside(dir: 'before' | 'after'): HTMLElement | null {
  const sel = getSelection();
  if (!sel || !sel.isCollapsed || !sel.rangeCount) return null;
  const n = sel.anchorNode, o = sel.anchorOffset;
  if (!n) return null;
  let sib: Node | null;
  if (n.nodeType === Node.TEXT_NODE) {
    const len = (n.nodeValue ?? '').length;
    if (dir === 'before' ? o > 0 : o < len) return null;
    sib = dir === 'before' ? n.previousSibling : n.nextSibling;
  } else sib = n.childNodes[dir === 'before' ? o - 1 : o] ?? null;
  while (sib && sib.nodeType === Node.TEXT_NODE && !sib.nodeValue) sib = dir === 'before' ? sib.previousSibling : sib.nextSibling;
  return isChip(sib) ? sib : null;
}

/**
 * Firefox can put a collapsed End/Home caret inside a generated SVG descendant of a
 * noneditable chip. Typing there has no input event and silently loses the key. Move
 * only that invalid caret to the chip boundary before the next native editing action;
 * ordinary prose selections and a chip opened in the formula editor are unchanged.
 */
export function recoverChipCaret(editing: HTMLElement, side: 'before' | 'after'): boolean {
  const sel = getSelection();
  if (!sel?.isCollapsed || !sel.rangeCount || !sel.anchorNode) return false;
  const node = sel.anchorNode;
  const el = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
  const c = el?.closest<HTMLElement>('.ol-mathchip, .ol-refchip');
  if (!c || !c.isConnected || !editing.contains(c)) return false;
  const range = document.createRange();
  if (side === 'before') range.setStartBefore(c); else range.setStartAfter(c);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
}

export const CHIP_CSS = `.ol-mathchip { cursor: pointer !important; border-radius: 3px; -webkit-user-select: all; user-select: all; }
  .ol-mathchip:hover { background: rgba(47,111,222,.10); }
  .ol-mathchip[data-ol-mathediting]:hover { background: none; }
  .ol-mathchip[data-ol-mathediting]:not([data-ol-mathkept]) { visibility: hidden; }
  .ol-mathchip:empty::before { content: '\\2026'; opacity: .5; }
  .ol-mathchip[data-ol-mathediting] g[data-labels] { visibility: visible; }
  .ol-refchip { border-radius: 3px; -webkit-user-select: all; user-select: all; box-shadow: inset 0 -1px 0 rgba(47,111,222,.45); }`;
