/**
 * The writing area's panes (browser and VS Code): the WYSIWYG document, its LaTeX source and the PDF, side
 * by side — any one, two or all three, in any order, with draggable widths (Overleaf's split view,
 * with a third pane). The layout is kept per browser (`ol.panes`); the `raw:` prefix of a document
 * hash asks for the source pane (links and the View menu's LaTeX-source switch use it).
 *
 * Pure functions here; app/PaneSwitch.tsx is the control in the menu bar, App.tsx lays the panes out.
 */

export type PaneId = 'doc' | 'tex' | 'pdf';
export const PANES: readonly PaneId[] = ['doc', 'tex', 'pdf'];
export const PANE_LABELS: Record<PaneId, string> = { doc: 'WYSIWYM', tex: 'TeX', pdf: 'PDF' };
export const PANE_TITLES: Record<PaneId, string> = {
  doc: 'WYSIWYM — “what you see is what you mean”: the document rendered as you write it, its sections, formulas and references shown for what they mean (how the pages look is the PDF’s). LaTeX typed here becomes what it means: $…$ a formula, \\section{…} a heading, \\textbf{…}, \\cite{…}, \\ref{…} and the rest',
  tex: 'The LaTeX source of the document (Ctrl+Alt+S)',
  pdf: 'The PDF built from the document (Ctrl+R builds it)',
};
/** WYSIWYM's tooltip for a markdown document or an HTML article, which take markdown's typing rather than LaTeX's */
export const WYSIWYM_PLAIN_TITLE = 'WYSIWYM — “what you see is what you mean”: the document rendered as you write it, its headings, formulas and links shown for what they mean ($…$ opens a formula)';

export interface PaneLayout {
  /** left to right; always all three ids */
  order: PaneId[];
  shown: Record<PaneId, boolean>;
  /** relative widths (flex-grow) of the panes that are shown */
  weights: Record<PaneId, number>;
}

export const DEFAULT_WEIGHTS: Record<PaneId, number> = { doc: 1, tex: 0.8, pdf: 0.9 };
export const DEFAULT_LAYOUT: PaneLayout = { order: ['doc', 'tex', 'pdf'], shown: { doc: true, tex: false, pdf: false }, weights: { ...DEFAULT_WEIGHTS } };
const STORAGE = 'ol.panes';

export const visiblePanes = (l: PaneLayout): PaneId[] => l.order.filter(p => l.shown[p]);

/** A layout read back from storage: anything malformed falls back to the default, at least one pane is shown. */
export function normalizeLayout(v: unknown): PaneLayout {
  const d = DEFAULT_LAYOUT;
  if (!v || typeof v !== 'object') return { ...d, shown: { ...d.shown }, weights: { ...d.weights } };
  const o = v as Partial<PaneLayout>;
  const order = Array.isArray(o.order) && o.order.length === 3 && PANES.every(p => o.order!.includes(p)) ? [...o.order] as PaneId[] : [...d.order];
  const shown = { ...d.shown };
  if (o.shown && typeof o.shown === 'object') for (const p of PANES) if (typeof o.shown[p] === 'boolean') shown[p] = o.shown[p];
  if (!PANES.some(p => shown[p])) shown.doc = true;
  const weights = { ...d.weights };
  if (o.weights && typeof o.weights === 'object') for (const p of PANES) { const w = Number(o.weights[p]); if (Number.isFinite(w) && w > 0.05 && w < 20) weights[p] = w; }
  return { order, shown, weights };
}

export function loadLayout(): PaneLayout {
  try {
    const raw = localStorage.getItem(STORAGE);
    if (raw) return normalizeLayout(JSON.parse(raw));
    // an earlier build showed the PDF as a tab of the right sidebar: bring it over as a pane once
    if (localStorage.getItem('ol.right') === 'pdf') return { ...DEFAULT_LAYOUT, shown: { doc: true, tex: false, pdf: true }, weights: { ...DEFAULT_WEIGHTS } };
  } catch { /* storage unavailable */ }
  return normalizeLayout(null);
}
export function saveLayout(l: PaneLayout): void {
  try { localStorage.setItem(STORAGE, JSON.stringify(l)); } catch { /* storage unavailable */ }
}

/** Show or hide a pane; the last visible one stays (hiding it shows the WYSIWYG document instead, or does nothing when that is it). */
export function setPaneShown(l: PaneLayout, id: PaneId, on: boolean): PaneLayout {
  if (l.shown[id] === on) return l;
  const shown = { ...l.shown, [id]: on };
  if (!PANES.some(p => shown[p])) { if (id === 'doc') return l; shown.doc = true; }
  return { ...l, shown };
}
export const togglePane = (l: PaneLayout, id: PaneId): PaneLayout => setPaneShown(l, id, !l.shown[id]);
/**
 * Show or hide a pane as the screen allows: where only the first shown pane is on screen (a phone,
 * `narrow`), showing one shows it alone — added beside the document, the PDF a build asked for stayed
 * behind it, and nothing seemed to happen.
 */
export const showPaneIn = (l: PaneLayout, id: PaneId, on: boolean, narrow: boolean): PaneLayout => (on && narrow ? soloPane(l, id) : setPaneShown(l, id, on));
/** Flip a pane (a rail button, a shortcut): on a phone a pane not on screen comes onto it, the one on screen goes */
export const flipPaneIn = (l: PaneLayout, id: PaneId, narrow: boolean): PaneLayout => (narrow && visiblePanes(l)[0] !== id ? soloPane(l, id) : togglePane(l, id));

/** Only this pane. */
export function soloPane(l: PaneLayout, id: PaneId): PaneLayout {
  return { ...l, shown: { doc: id === 'doc', tex: id === 'tex', pdf: id === 'pdf' } };
}

/** Put a pane at `index` of the order (0 = leftmost). */
export function movePane(l: PaneLayout, id: PaneId, index: number): PaneLayout {
  const rest = l.order.filter(p => p !== id);
  const i = Math.max(0, Math.min(rest.length, index));
  const order = [...rest.slice(0, i), id, ...rest.slice(i)];
  return order.every((p, k) => p === l.order[k]) ? l : { ...l, order };
}

/** Swap the visible neighbours: a two-pane layout mirrored, three panes reversed. */
export function mirrorPanes(l: PaneLayout): PaneLayout {
  const vis = visiblePanes(l);
  if (vis.length < 2) return l;
  const rev = [...vis].reverse();
  let k = 0;
  return { ...l, order: l.order.map(p => (l.shown[p] ? rev[k++] : p)) };
}

/** A preset: the panes shown, left to right. */
export type Preset = PaneId[];
/** What the pane menu offers, in words: the arrangements people use (the order of the panes is the switch's business — drag a chip, or Swap sides). */
export const ARRANGEMENTS: { panes: Preset; label: string }[] = [
  { panes: ['doc'], label: 'Document only' },
  { panes: ['doc', 'pdf'], label: 'Document and PDF' },
  { panes: ['doc', 'tex'], label: 'Document and LaTeX source' },
  { panes: ['tex', 'pdf'], label: 'LaTeX source and PDF' },
  { panes: ['doc', 'tex', 'pdf'], label: 'All three' },
  { panes: ['pdf'], label: 'PDF only' },
];
/** an arrangement is on when exactly its panes are shown, in whatever order */
export const arrangementMatches = (l: PaneLayout, panes: Preset): boolean => {
  const vis = visiblePanes(l);
  return vis.length === panes.length && panes.every(p => vis.includes(p));
};
/** show exactly these panes, in the order they already stand; the hidden ones go to the end (a pane shown later then joins at the side, not between them) */
export function applyArrangement(l: PaneLayout, panes: Preset): PaneLayout {
  if (arrangementMatches(l, panes)) return l;
  const order = [...l.order.filter(p => panes.includes(p)), ...l.order.filter(p => !panes.includes(p))];
  return { ...l, order, shown: { doc: panes.includes('doc'), tex: panes.includes('tex'), pdf: panes.includes('pdf') } };
}
export function applyPreset(l: PaneLayout, preset: Preset): PaneLayout {
  const order = [...preset, ...l.order.filter(p => !preset.includes(p))];
  return { ...l, order, shown: { doc: preset.includes('doc'), tex: preset.includes('tex'), pdf: preset.includes('pdf') } };
}
export const presetMatches = (l: PaneLayout, preset: Preset): boolean => {
  const vis = visiblePanes(l);
  return vis.length === preset.length && vis.every((p, i) => p === preset[i]);
};

/**
 * A divider dragged between two visible panes: their widths change by `dx` px (the others keep
 * theirs), neither gets narrower than `min`. `widths` are the two panes' current widths in px.
 */
export function resizeBetween(l: PaneLayout, left: PaneId, right: PaneId, widths: [number, number], dx: number, min = 200): PaneLayout {
  const [wl, wr] = widths;
  const total = wl + wr;
  if (total <= 0) return l;
  const nl = Math.max(Math.min(min, total / 2), Math.min(total - Math.min(min, total / 2), wl + dx));
  const sum = l.weights[left] + l.weights[right];
  return { ...l, weights: { ...l.weights, [left]: (sum * nl) / total, [right]: (sum * (total - nl)) / total } };
}

export const resetWidths = (l: PaneLayout): PaneLayout => ({ ...l, weights: { ...DEFAULT_WEIGHTS } });

/**
 * The flex-grow of a pane among those on screen: its weight scaled so that the shown panes' factors
 * add up to their number. Flexbox hands out only that fraction of the free space when the factors
 * add up to less than 1 — the WYSIWYG pane alone with a dragged-down weight of 0.56 (or TeX alone
 * at 0.8) left the rest of the row empty, a blank column where the PDF had been.
 */
export function paneGrow(l: PaneLayout, id: PaneId, shown: readonly PaneId[]): number {
  const sum = shown.reduce((s, p) => s + l.weights[p], 0);
  return sum > 0 && shown.includes(id) ? (l.weights[id] / sum) * shown.length : 1;
}

/**
 * A link's `view=` (editor/permalink.ts): the panes the sender had on screen, left to right, in the
 * switch's words for the kind of document — `wysiwym`, `tex` / `markdown` / `html`, `pdf` / `page` —
 * with `pages` for the WYSIWYM pane on the PDF's pages (View ▸ Pages): `view=wysiwym,pdf`,
 * `view=pages`, `view=tex,pdf`, `view=html,page`.
 */
export interface LinkView { panes: PaneId[]; pages: boolean }
export type ViewKind = 'tex' | 'markdown' | 'article';
const VIEW_WORDS: Record<string, PaneId> = { wysiwym: 'doc', pages: 'doc', tex: 'tex', latex: 'tex', markdown: 'tex', html: 'tex', source: 'tex', pdf: 'pdf', page: 'pdf' };

export function viewParam(l: PaneLayout, pages: boolean, kind: ViewKind): string {
  const word = (p: PaneId) => (p === 'doc' ? (pages ? 'pages' : 'wysiwym') : p === 'tex' ? (kind === 'article' ? 'html' : kind) : kind === 'article' ? 'page' : 'pdf');
  return visiblePanes(l).map(word).join(',');
}

/** The view a link names; null when it names none (unknown words are skipped, a pane named twice counts once). */
export function parseViewParam(s: string | null | undefined): LinkView | null {
  if (!s) return null;
  const words = s.toLowerCase().split(/[\s,+]+/).filter(w => w in VIEW_WORDS);
  const panes = [...new Set(words.map(w => VIEW_WORDS[w]))];
  return panes.length ? { panes, pages: words.includes('pages') } : null;
}

/** A view in words, for a hint: "WYSIWYM and PDF". */
export function describeView(s: string): string {
  const names: Record<string, string> = { wysiwym: 'WYSIWYM', pages: 'WYSIWYM on pages', tex: 'TeX', markdown: 'Markdown', html: 'HTML', pdf: 'PDF', page: 'the page' };
  const parts = s.split(',').map(w => names[w] ?? w);
  return parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1] : parts[0] ?? '';
}
