/**
 * What a cross-reference points at, for the hint over it (jumphint.ts): the formula with its number,
 * the figure or table with its caption, the theorem, the heading and how its section begins, the
 * footnote — a copy of what the editor shows there. A label in a document that is not open has only
 * the words the metadata keeps of its paragraph.
 */
import type { Node as PMNode } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import { paramMap, parseFormula, renderHullSource, unquote } from '@overlyx/core';
import { editorContext, viewDocDir, viewDocId, viewProject } from './context';
import { sectionLevel } from './layouts';
import { renderStaticInto, rowRectsOf } from './lyxmath/field';
import { macroTableFor, mathViews } from './lyxmath/macrotable';

/** the editor of each reference on the screen (nodeviews/leaf.ts) */
const refViews = new WeakMap<HTMLElement, { view: EditorView; names: () => string[] }>();
export function registerRef(dom: HTMLElement, view: EditorView, names: () => string[]): void { refViews.set(dom, { view, names }); }

const LISTS = new Set(['Itemize', 'Enumerate', 'Description', 'Labeling']);
const PLAIN = new Set(['Standard', 'Plain Layout', ...LISTS]);
/** how much is copied at most: the card shows no more */
const MAX_BLOCKS = 6;
/** a figure's height in the card, px (styles.css .ref-preview) */
const IMG_MAX = 200;

const isPar = (n: PMNode | null | undefined): n is PMNode => n?.type.name === 'paragraph';
const isHeading = (n: PMNode | null | undefined): boolean => isPar(n) && sectionLevel(n.attrs.layout) !== null;
const isLabel = (n: PMNode | null | undefined): boolean => n?.type.name === 'command' && n.attrs.cmd === 'label';
function labelName(n: PMNode): string {
  try { return unquote(paramMap(JSON.parse(n.attrs.params || '[]')).get('name')); } catch { return ''; }
}

/** The positions of the nodes that show what label `name` names (none: no such label in `doc`). */
export function previewNodes(doc: PMNode, name: string): number[] {
  let found = -1;
  doc.descendants((n, pos) => {
    if (found >= 0) return false;
    if (isLabel(n) ? labelName(n) === name : n.type.name === 'math_display' && String(n.attrs.latex).includes(`\\label{${name}}`)) found = pos;
    return found < 0;
  });
  if (found < 0) return [];
  if (doc.nodeAt(found)!.type.name === 'math_display') return [found];
  const $p = doc.resolve(found);
  for (let d = 1; d <= $p.depth; d++) {
    const n = $p.node(d);
    if (n.type.name === 'table' || (n.type.name === 'inset' && (n.attrs.name === 'Float' || n.attrs.name === 'Wrap'))) return [$p.before(d)];
  }
  // a paragraph, among its siblings
  let d = $p.depth;
  while (d > 0 && !isPar($p.node(d))) d--;
  if (!d) return [];
  const parent = $p.node(d - 1), at = $p.index(d - 1), own = $p.node(d);
  const sib = (i: number) => i >= 0 && i < parent.childCount ? parent.child(i) : null;
  let from = at, to = at;
  if (parent.type.name === 'inset' && parent.attrs.name === 'Foot') { from = 0; to = parent.childCount - 1; }
  else {
    // `\section{…}` and its `\label` on the next line: the label begins the paragraph after the heading
    let first: PMNode | null = null, other = false;
    own.forEach(c => { if (c.isText && !c.text!.trim()) return; first ??= c; if (!isLabel(c)) other = true; });
    if (isLabel(first) && sib(at - 1) && (isHeading(sib(at - 1)) || !other)) { from = at - 1; to = Math.max(from, other ? at : at - 1); }
    const start = sib(from)!, layout = start.attrs.layout as string, depth = start.attrs.depth as number;
    if (isHeading(start)) { while (to < from + 2 && isPar(sib(to + 1)) && !isHeading(sib(to + 1))) to++; }
    else if (LISTS.has(layout)) { while (isPar(sib(to + 1)) && sib(to + 1)!.attrs.depth > depth) to++; }
    else if (!PLAIN.has(layout)) {
      // a theorem: all the paragraphs of its environment, what is nested in it too
      const same = (n: PMNode | null) => isPar(n) && (n.attrs.depth > depth || (n.attrs.depth === depth && n.attrs.layout === layout));
      while (same(sib(from - 1))) from--;
      while (same(sib(to + 1))) to++;
    }
  }
  // (a long environment: from its start, unless the label is further down)
  if (at - from >= MAX_BLOCKS) from = at;
  to = Math.min(to, from + MAX_BLOCKS - 1);
  let pos = $p.start(d - 1);
  const out: number[] = [];
  for (let i = 0; i <= to; i++) { if (i >= from) out.push(pos); pos += parent.child(i).nodeSize; }
  return out;
}

/** what belongs to editing, and what a glance does not need: buttons, label chips, notes, folded boxes */
const DROP = '.inset-label, .inset-actions, .inset-anchor, .lm-input, .lm-overlay, .ProseMirror-trailingBreak, img.ProseMirror-separator, .ProseMirror-yjs-cursor, .lyx-fold-toggle, .eq-labels, .lyx-command-label, .gfx-edit, .gfx-versions, .gfx-missing button, .lyx-inset-note, .lyx-inset.collapsed';

/** A display formula set anew for the card's width (the editor's copy is laid out for its column). */
function setDisplay(box: HTMLElement, node: PMNode, view: EditorView, pos: number): () => void {
  const latex = String(node.attrs.latex), nums = (box.getAttribute('data-eqnum') ?? '').split('\n').filter(Boolean);
  const { table } = macroTableFor(view, pos), images = { project: viewProject(view), docDir: viewDocDir(view) };
  box.removeAttribute('style');
  const left = document.createElement('span'), math = document.createElement('span'), meta = document.createElement('span'), num = document.createElement('span');
  left.className = 'eq-left'; math.className = 'lyx-math-static display'; meta.className = 'eq-meta'; num.className = 'eq-number';
  num.textContent = nums.join('\n');
  meta.append(num); box.replaceChildren(left, math, meta);
  const hull = parseFormula(latex, table), oneLine = hull.rows.length === 1 && hull.ncols === 1;
  // once it is in the page: broken into lines or made smaller to fit, a number at each row's height
  const lay = () => {
    if (!box.isConnected) return;
    const room = box.clientWidth - 2 * (meta.offsetWidth + 14);
    renderStaticInto(math, latex, true, table, images, lay, oneLine ? Math.max(10, Math.floor(room / (parseFloat(getComputedStyle(math).fontSize) || 14))) : undefined);
    math.style.fontSize = '';
    const need = math.getBoundingClientRect().width, have = box.clientWidth - meta.offsetWidth - 14;
    if (need > have && have > 0) math.style.fontSize = `${Math.max(0.5, have / need)}em`;
    const rows = hull.type === 'multline' ? [] : hull.numberedRows.flatMap((v, i) => v === true ? [i] : []);
    if (nums.length < 2 || rows.length !== nums.length) return;
    num.classList.add('per-row');   // (first: they take no height of their own then)
    const rects = rowRectsOf(hull, renderHullSource(hull, table).cells, math), base = box.getBoundingClientRect();
    num.replaceChildren(...nums.map((t, k) => {
      const s = document.createElement('span'), r = rects[rows[k]];
      s.textContent = t;
      if (r) s.style.top = `${(r.top + r.bottom) / 2 - base.top}px`;
      return s;
    }));
  };
  return lay;
}

/** a copy of the node at `pos` as the editor shows it; `after`: what is to be done once it is in the page */
function copyNode(view: EditorView, pos: number, after: (() => void)[]): HTMLElement | null {
  const live = view.nodeDOM(pos), node = view.state.doc.nodeAt(pos);
  if (!(live instanceof HTMLElement) || !node) return null;
  const el = live.cloneNode(true) as HTMLElement;
  // formulas, matched with their nodes by their order (before anything is dropped)
  const all = (sel: string) => el.matches(sel) ? [el] : [...el.querySelectorAll<HTMLElement>(sel)];
  const displays = all('.lyx-math-display'), inlines = all('.lyx-math-inline');
  const nodes: Record<string, { n: PMNode; p: number }[]> = { math_display: [], math_inline: [] };
  nodes[node.type.name]?.push({ n: node, p: pos });
  node.descendants((n, p) => { nodes[n.type.name]?.push({ n, p: pos + 1 + p }); });
  if (displays.length === nodes.math_display.length) displays.forEach((d, i) => after.push(setDisplay(d, nodes.math_display[i].n, view, nodes.math_display[i].p)));
  if (inlines.length === nodes.math_inline.length) inlines.forEach((m, i) => {
    // (far from the screen a formula still shows its source: math.ts renders it when it comes near)
    const s = m.querySelector<HTMLElement>('.lyx-math-static.pending');
    if (!s) return;
    s.classList.remove('pending');
    const { n, p } = nodes.math_inline[i];
    renderStaticInto(s, `$${String(n.attrs.latex)}$`, false, macroTableFor(view, p).table, { project: viewProject(view), docDir: viewDocDir(view) });
  });
  // a figure held to the card's height narrows with it (no paper left beside it, white in the dark theme)
  for (const img of el.querySelectorAll('img')) {
    if (!img.getAttribute('src') && img.dataset.src) img.src = img.dataset.src;   // (far from the screen: not loaded yet, figureload.ts)
    const fit = () => { const w = img.naturalWidth, h = img.naturalHeight; if (w && h && img.clientWidth * h > IMG_MAX * w) img.style.width = `${IMG_MAX * w / h}px`; };
    after.push(fit); img.addEventListener('load', fit);
  }
  el.classList.remove('collapsed');
  el.querySelectorAll(DROP).forEach(x => x.remove());
  for (const x of [el, ...el.querySelectorAll<HTMLElement>('*')]) {
    x.removeAttribute('contenteditable'); x.removeAttribute('id'); x.removeAttribute('title');
    x.classList?.remove('ProseMirror-selectednode', 'lyx-fold-hidden', 'lyx-fold-closed', 'highlight');
  }
  return el;
}

/** The view that has label `name`: the reference's own, else the open editor of the file it is in. */
function find(view: EditorView, name: string): { view: EditorView; at: number[] } | null {
  const own = previewNodes(view.state.doc, name);
  if (own.length) return { view, at: own };
  const file = editorContext.meta?.labels?.find(l => l.name === name)?.file, id = file && `${viewProject(view)}/${file}`;
  if (!id) return null;
  for (const v of new Set([...mathViews].map(m => (m as unknown as { view: EditorView }).view))) {
    if (v === view || v.isDestroyed || viewDocId(v) !== id) continue;
    const at = previewNodes(v.state.doc, name);
    if (at.length) return { view: v, at };
  }
  return null;
}

/** The preview for the reference shown by `el`, and what to do once it is in the page; null: nothing to show. */
export function refPreview(el: HTMLElement): { dom: HTMLElement; settle: () => void } | null {
  const ref = refViews.get(el);
  if (!ref || ref.view.isDestroyed) return null;
  const dom = document.createElement('div'), after: (() => void)[] = [], seen = new Set<string>();
  dom.className = 'lyx-editor ref-preview';
  dom.setAttribute('aria-hidden', 'true');
  for (const name of ref.names().slice(0, 3)) {
    const t = find(ref.view, name);
    if (t) {
      for (const p of t.at) {
        // (two rows of one formula: once)
        const key = `${viewDocId(t.view)}:${p}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const c = copyNode(t.view, p, after);
        if (c) dom.append(c);
      }
      continue;
    }
    const words = editorContext.meta?.labels?.find(l => l.name === name)?.context?.trim();
    if (words && words !== '(equation)') { const p = document.createElement('div'); p.className = 'lyx-par'; p.textContent = words; dom.append(p); }
  }
  return dom.childNodes.length ? { dom, settle: () => { for (const f of after) f(); } } : null;
}
