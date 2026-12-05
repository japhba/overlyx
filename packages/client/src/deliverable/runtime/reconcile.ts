/**
 * The page brought up to date with a new version of its text, touching only what changed: an
 * object retyped on one slide is replaced, everything else keeps its live state — typeset math,
 * what the page's scripts drew, a playing video. Elements are matched by their source; one whose
 * source is unchanged is kept as it is, one whose attributes changed keeps its children, one whose
 * own text changed (or that changed into another element) is made anew and its math typeset.
 * A change of any script reloads the page instead: scripts cannot be run twice safely.
 */
import { state, setFolderBase, srcOf, liveOf, link, isForeign, post } from './env';
import { typeset, untypeset } from './math';
import { inlineMathBreaks } from './mathconfig';
import { renderCites, refreshCites } from './cite';
import { mapAssets, setMappedAttribute, rememberMappedSource } from '../offlineassets';
import { patchContainer, type SourcePatch } from '@overlyx/core/html/source.ts';

/** the element being retyped (contenteditable): left alone until that ends */
export const guard = { editing: null as Element | null };

const parser = new DOMParser();

function kids(el: Element): Element[] {
  return Array.from(el.children).filter(c => !isForeign(c));
}

/** Pair the live page with its source (first version): the elements in order, by name; returns how many source elements found no partner. */
export function pairAll(src: Document): number {
  let missing = 0;
  const pair = (live: Element, s: Element) => {
    link(live, s);
    if (window.__OL?.assetUrls) rememberMappedSource(live, s, window.__OL.assetUrls, document.baseURI);
    const lk = kids(live);
    let j = 0;
    for (const c of Array.from(s.children)) {
      let k = j;
      while (k < lk.length && (lk[k].localName !== c.localName || srcOf.has(lk[k]))) k++;
      if (k >= lk.length) { missing++; continue; }
      pair(lk[k], c);
      j = k + 1;
    }
  };
  pair(document.documentElement, src.documentElement);
  return missing;
}

function scriptsOf(d: Document): string {
  return Array.from(d.querySelectorAll('script')).map(s => s.outerHTML).join('\n');
}

/** Take a new version of the text: true when the page was updated in place, false when it reloads. */
export function applySource(html: string, version: number): boolean {
  const next = parser.parseFromString(html, 'text/html');
  let prev = state.src;
  // The first host version can be newer than the HTML served into this frame
  // (particularly an offline cached edit). Pair the actual loaded source first
  // so that its changes are reconciled instead of labelling stale DOM as current.
  if (!prev && typeof window.__OL?.source === 'string') {
    prev = parser.parseFromString(window.__OL.source, 'text/html');
    pairAll(prev);
  }
  state.html = html;
  state.edits = [];
  state.version = version;
  if (!prev) {
    state.src = next;
    pairAll(next);
    return true;
  }
  if (scriptsOf(prev) !== scriptsOf(next) || inlineMathBreaks(prev) !== inlineMathBreaks(next)) {
    state.src = next;
    post({ ol: 'reload' });
    location.reload();
    return false;
  }
  state.src = next;
  const added: Element[] = [];
  reconcile(document.documentElement, prev.documentElement, next.documentElement, added);
  if (window.__OL?.folderBase) {
    setFolderBase(window.__OL.folderBase);
    if (window.__OL.assetUrls) mapAssets(document.documentElement, window.__OL.assetUrls, document.baseURI);
  }
  // citations at once (their numbers may have changed anywhere), formulas typeset
  renderCites(added);
  refreshCites();
  typesetting = typeset(added.filter(a => a.isConnected));
  return true;
}

/**
 * Take a new version of the text as patches of the one shown (core html/source.ts sourcePatch): only
 * the container each changes is parsed, in its place — a stroke added to a slide, an object moved on
 * it — not all of the page (half a MB on a deck with much ink, parsed and compared after every pen
 * stroke while the next one was being written). False: not patches of this version, or one the page
 * cannot take so (the editor sends all of the text then).
 */
export function applyPatches(base: number, list: SourcePatch[], version: number): boolean {
  const src = state.src;
  if (!src || state.version !== base || !list.length) return false;
  const added: Element[] = [];
  const edits: { from: number; to: number; html: string }[] = [];
  for (const p of list) {
    let box: Element | null = src.documentElement;
    for (const i of p.path) box = box?.children[i] ?? null;
    const live = box && liveOf.get(box);
    if (!box || !live?.isConnected || !patchContainer(box.localName, box.namespaceURI ?? '')) return false;
    const range = src.createRange();
    range.selectNodeContents(box);
    const frag = range.createContextualFragment(p.html);
    // the text being retyped (or a box inside it) is left as it is, as reconcile's guard leaves it: only its
    // source moves on, and stopText fills it from that. A link or bold put in a <div> text came out of
    // a partial patch as a new element appended to the live text, which the next save then wrote twice.
    const retyped = !!guard.editing && (live === guard.editing || guard.editing.contains(live));
    if (retyped) {
      if (p.at === undefined) { const next = box.cloneNode(false) as Element; next.append(frag); relink(live, box, next); box.replaceWith(next); }
      else { const olds = Array.from(box.childNodes).slice(p.at, p.at + (p.count ?? 0)); box.insertBefore(frag, olds[0] ?? box.childNodes[p.at + (p.count ?? 0)] ?? null); for (const o of olds) o.remove(); }
    } else if (p.at === undefined || ownWords(Array.from(box.childNodes).slice(p.at, p.at + (p.count ?? 0))) !== ownWords(Array.from(frag.childNodes))) {
      // its content anew: compared with what it was, child by child — also when some of its child nodes
      // are replaced and its own words are among them (a <div> holding words or a formula directly: an
      // undo of a formula object's edit changed the text, and the canvas went on showing the formula edited)
      const next = box.cloneNode(false) as Element;
      if (p.at === undefined) next.append(frag);
      else {
        const was = Array.from(box.childNodes);
        next.append(...was.slice(0, p.at).map(n => n.cloneNode(true)), frag, ...was.slice(p.at + (p.count ?? 0)).map(n => n.cloneNode(true)));
      }
      reconcile(live, box, next, added);
      box.replaceWith(next);
    } else {
      // some of its child nodes replaced (none: new ones put in) — the elements that stay what they were
      // (moved, restyled) brought up to date as they are, the rest out and in: in the page before the next
      // element of the source there (else after the last one before)
      const olds = Array.from(box.childNodes).slice(p.at, p.at + (p.count ?? 0));
      const ref = box.childNodes[p.at + (p.count ?? 0)] ?? null;
      const nodes = Array.from(frag.childNodes);
      const oldEls = olds.filter((n): n is Element => n.nodeType === 1), newEls = nodes.filter((n): n is Element => n.nodeType === 1);
      const lives = oldEls.map(o => liveOf.get(o));
      if (lives.some(l => l?.parentElement !== live)) return false;
      box.insertBefore(frag, olds[0] ?? ref);
      for (const o of olds) o.remove();
      if (oldEls.length === newEls.length && oldEls.every((o, i) => o.localName === newEls[i].localName)) {
        oldEls.forEach((o, i) => reconcile(lives[i]!, o, newEls[i], added));
      } else {
        for (const l of lives) { untypeset([l!]); l!.remove(); }
        let after: Element | null = null, before: Element | null = null;
        for (let n: ChildNode | null = ref; n && !after; n = n.nextSibling) { const l = n.nodeType === 1 ? liveOf.get(n as Element) : undefined; if (l?.parentElement === live) after = l; }
        for (let n: ChildNode | null = nodes.length ? nodes[0].previousSibling : ref ? ref.previousSibling : box.lastChild; n && !after && !before; n = n.previousSibling) { const l = n.nodeType === 1 ? liveOf.get(n as Element) : undefined; if (l?.parentElement === live) before = l; }
        for (const n of newEls) {
          const el = fresh(n);
          if (after) after.before(el); else if (before) before.after(el); else live.append(el);
          before = el;
          added.push(el);
        }
      }
    }
    // (the text itself made only when asked for, pageHtml: put together after every stroke, half a MB)
    edits.push({ from: p.from, to: p.to, html: p.html });
  }
  state.edits.push(...edits);
  state.version = version;
  renderCites(added);
  refreshCites();
  typesetting = typeset(added.filter(a => a.isConnected));
  return true;
}

let typesetting: Promise<void> = Promise.resolve();
/** settles when the formulas of the last version are typeset (formulas typeset before are at once) */
export function whenTypeset(): Promise<void> { return typesetting; }

/** the element's own text (its text nodes), the part a recursion into its children would not see */
function ownText(el: Element): string {
  let s = '';
  for (const n of Array.from(el.childNodes)) if (n.nodeType === Node.TEXT_NODE) s += n.nodeValue;
  // (the whitespace between elements changes with every element put in or taken out)
  return s.replace(/\s+/g, '');
}

/** the words of these nodes that are an element's own (its text nodes among them), as ownText reads them */
function ownWords(nodes: Node[]): string {
  return nodes.filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.nodeValue).join('').replace(/\s+/g, '');
}

/** re-point the live elements of an unchanged subtree at the new source */
function relink(live: Element, s0: Element, s1: Element): void {
  const a = [s0, ...Array.from(s0.querySelectorAll('*'))];
  const b = [s1, ...Array.from(s1.querySelectorAll('*'))];
  for (let i = 0; i < a.length && i < b.length; i++) {
    const l = liveOf.get(a[i]);
    if (l) link(l, b[i]);
  }
  if (!liveOf.get(s1)) link(live, s1);
}

/** a live element filled from its source (innerHTML) paired with it again, all the way down (its children are new nodes) */
export function linkTree(live: Element, src: Element): void {
  const a = [src, ...Array.from(src.querySelectorAll('*'))];
  const b = [live, ...Array.from(live.querySelectorAll('*'))];
  for (let i = 0; i < a.length && i < b.length; i++) if (a[i].localName === b[i].localName) {
    link(b[i], a[i]);
    if (window.__OL?.assetUrls) rememberMappedSource(b[i], a[i], window.__OL.assetUrls, document.baseURI);
  }
}

function fresh(s1: Element): Element {
  const el = document.importNode(s1, true);
  if (window.__OL?.assetUrls) mapAssets(el, window.__OL.assetUrls, document.baseURI);
  const a = [s1, ...Array.from(s1.querySelectorAll('*'))];
  const b = [el, ...Array.from(el.querySelectorAll('*'))];
  for (let i = 0; i < a.length; i++) link(b[i], a[i]);
  return el;
}

/**
 * data-ol- attributes of the source (the review's; a lock; an object's name from the Objects pane; the
 * master's — on every slide, a slide-number field, a skipped slide):
 * kept in step like any other, unlike the runtime's own data-ol- ones — a lock written to the text
 * did not hold on the canvas until the page was loaded again
 */
const SOURCE_OL = new Set(['data-ol-comments', 'data-ol-ins', 'data-ol-del', 'data-ol-chg', 'data-ol-was', 'data-ol-locked', 'data-ol-name', 'data-ol-master', 'data-ol-field', 'data-ol-skip', 'data-ol-connector', 'data-ol-frame', 'data-ol-qr', 'data-ol-borders']);
const synced = (name: string) => !name.startsWith('data-ol-') || SOURCE_OL.has(name);

function syncAttributes(live: Element, s0: Element, s1: Element): void {
  // only what the source changed: attributes the page's scripts set stay
  for (const a of Array.from(s0.attributes)) if (!s1.hasAttribute(a.name) && synced(a.name)) live.removeAttribute(a.name);
  for (const a of Array.from(s1.attributes)) if (s0.getAttribute(a.name) !== a.value && synced(a.name)) {
    const assets = window.__OL?.assetUrls;
    try {
      if (assets) setMappedAttribute(live, a.name, a.value, assets, document.baseURI);
      else live.setAttribute(a.name, a.value);
    } catch { /* an attribute name the DOM refuses */ }
  }
}

/**
 * The two source elements are the same, all the way down. (The DOM compares them where they differ:
 * their outerHTML, made for every element at every level, took most of the time a pen stroke on a deck
 * with much ink cost. A <template>'s content is no child of it: compared as markup.)
 */
function same(a: Element, b: Element): boolean {
  if (!a.isEqualNode(b)) return false;
  return a.localName !== 'template' && !a.getElementsByTagName('template').length || a.outerHTML === b.outerHTML;
}

function reconcile(live: Element, s0: Element, s1: Element, added: Element[]): Element {
  if (live === guard.editing) { relink(live, s0, s1); return live; }
  if (same(s0, s1)) { relink(live, s0, s1); return live; }
  if (s0.localName === s1.localName && live.localName === s1.localName && ownText(s0) === ownText(s1) && s1.localName !== 'template') {
    syncAttributes(live, s0, s1);
    link(live, s1);
    reconcileChildren(live, s0, s1, added);
    return live;
  }
  const el = fresh(s1);
  untypeset([live]);
  live.replaceWith(el);
  added.push(el);
  return el;
}

/**
 * match two lists of source elements: identical ones by a longest common subsequence — of what lies
 * between the identical prefix and suffix (an edit changes one or two elements: a stroke added to a
 * slide, the slide it was added to)
 */
function lcs(a: Element[], b: Element[]): [number, number][] {
  const n = a.length, m = b.length;
  const out: [number, number][] = [];
  let p = 0;
  while (p < n && p < m && same(a[p], b[p])) { out.push([p, p]); p++; }
  let q = 0;
  while (q < n - p && q < m - p && same(a[n - 1 - q], b[m - 1 - q])) q++;
  const tail: [number, number][] = [];
  for (let t = q; t > 0; t--) tail.push([n - t, m - t]);
  const n1 = n - p - q, m1 = m - p - q;
  // big lists: identical prefix and suffix only
  if (!n1 || !m1 || n1 * m1 > 250000) return [...out, ...tail];
  const eq = Array.from({ length: n1 }, (_, i) => Array.from({ length: m1 }, (_, j) => same(a[p + i], b[p + j])));
  const dp = Array.from({ length: n1 + 1 }, () => new Uint16Array(m1 + 1));
  for (let i = n1 - 1; i >= 0; i--) for (let j = m1 - 1; j >= 0; j--) dp[i][j] = eq[i][j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  let i = 0, j = 0;
  while (i < n1 && j < m1) {
    if (eq[i][j]) { out.push([p + i, p + j]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return [...out, ...tail];
}

function reconcileChildren(live: Element, s0: Element, s1: Element, added: Element[]): void {
  const a = Array.from(s0.children), b = Array.from(s1.children);
  const pairs = lcs(a, b);
  const result: (Element | null)[] = new Array(b.length).fill(null);
  const usedA = new Set<number>();
  for (const [i, j] of pairs) {
    usedA.add(i);
    const l = liveOf.get(a[i]);
    if (l && l.parentElement === live) { relink(l, a[i], b[j]); result[j] = l; }
  }
  // Exact siblings moved outside the LCS still represent the same object. Keep
  // their live state, especially an active draft, instead of removing/recreating it.
  for (let j = 0; j < b.length; j++) {
    if (result[j]) continue;
    const i = a.findIndex((old, i) => !usedA.has(i) && same(old, b[j]));
    if (i < 0) continue;
    const l = liveOf.get(a[i]);
    if (l && l.parentElement === live) { usedA.add(i); relink(l, a[i], b[j]); result[j] = l; }
  }
  // the changed ones between two matched ones: in pairs by position (same name) or anew
  const bounds = [...pairs, [a.length, b.length] as [number, number]];
  let pa = 0, pb = 0;
  for (const [ea, eb] of bounds) {
    const ga: number[] = [], gb: number[] = [];
    for (let i = pa; i < ea; i++) if (!usedA.has(i)) ga.push(i);
    for (let j = pb; j < eb; j++) if (!result[j]) gb.push(j);
    const n = Math.min(ga.length, gb.length);
    for (let k = 0; k < n; k++) {
      const s0c = a[ga[k]], s1c = b[gb[k]];
      const l = liveOf.get(s0c);
      // After an insertion/deletion, positional pairing can assign an edited
      // neighbour to the guarded object. A draft needs an unambiguous target;
      // detach it for recovery rather than write into that neighbour.
      if (l && ga.length !== gb.length && guard.editing && l.contains(guard.editing)) continue;
      if (l && l.parentElement === live) { result[gb[k]] = reconcile(l, s0c, s1c, added); usedA.add(ga[k]); }
    }
    pa = ea + 1; pb = eb + 1;
  }
  // the source's elements no longer there go
  for (let i = 0; i < a.length; i++) {
    if (usedA.has(i)) continue;
    const l = liveOf.get(a[i]);
    if (l && l.parentElement === live && !result.includes(l)) { untypeset([l]); l.remove(); }
  }
  // new ones, and everything in the source's order (the page's own elements stay where they are)
  let prev: Element | null = null;
  for (let j = 0; j < b.length; j++) {
    let el = result[j];
    if (!el) { el = fresh(b[j]); added.push(el); }
    if (prev) { if (prev.nextElementSibling !== el && el !== prev) prev.after(el); }
    else if (!el.parentElement || el.parentElement !== live) {
      const first = kids(live)[0];
      if (first) first.before(el); else live.appendChild(el);
    } else {
      // the first one: before every other element of the source
      const firstSourced = kids(live).find(k => srcOf.has(k));
      if (firstSourced && firstSourced !== el) firstSourced.before(el);
    }
    prev = el;
  }
}
