// @vitest-environment happy-dom
/**
 * The web client's pane layout (app/panes.ts) and what the PDF pane / status bar say about the PDF
 * (app/pdfstatus.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, render } from 'preact';
import { useState } from 'preact/hooks';
import { act } from 'preact/test-utils';
import { PaneSwitch } from '../packages/client/src/app/PaneSwitch';
import { PaneDividers } from '../packages/client/src/app/PaneDividers';
import { DEFAULT_LAYOUT, ARRANGEMENTS, applyArrangement, arrangementMatches, applyPreset, describeView, loadLayout, mirrorPanes, movePane, normalizeLayout, paneGrow, parseViewParam, presetMatches, resizeBetween, saveLayout, setPaneShown, soloPane, togglePane, viewParam, visiblePanes, showPaneIn, flipPaneIn } from '../packages/client/src/app/panes';
import { formatAge, pdfStatus } from '../packages/client/src/app/pdfstatus';

beforeEach(() => localStorage.clear());

describe('shared pane controls', () => {
  let root: HTMLDivElement;
  let current = normalizeLayout(null);
  const committed = vi.fn();
  const chip = (id: string) => root.querySelector<HTMLButtonElement>(`[data-pane-chip="${id}"]`)!;
  const pane = (id: string) => root.querySelector<HTMLTextAreaElement>(`[data-pane="${id}"]`)!;
  const pointer = (target: EventTarget, type: string, x: number) => act(() => {
    target.dispatchEvent(new PointerEvent(type, { button: 0, clientX: x, pointerId: 1, bubbles: true }));
  });
  async function mount() {
    function Workspace() {
      const [layout, setLayout] = useState(() => normalizeLayout(null));
      current = layout;
      return h('div', {}, h(PaneSwitch, { layout, onChange: setLayout }),
        h('div', { class: 'editor-column panes' },
          ...layout.order.slice().sort().map(id => h('textarea', { key: id, 'data-pane': id,
            style: { order: 2 * layout.order.indexOf(id), display: layout.shown[id] ? '' : 'none' } })),
          h(PaneDividers, { layout, onChange: setLayout, onResizeEnd: committed })));
    }
    committed.mockClear();
    root = document.createElement('div'); document.body.append(root);
    await act(() => render(h(Workspace, {}), root));
    for (const id of ['doc', 'tex', 'pdf']) {
      vi.spyOn(chip(id), 'getBoundingClientRect').mockImplementation(() => new DOMRect(current.order.indexOf(id) * 60, 0, 58, 24));
      vi.spyOn(pane(id), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 500));
    }
  }
  afterEach(async () => {
    if (root) { await act(() => render(null, root)); root.remove(); }
    vi.restoreAllMocks();
  });

  it('shows all three, moves PDF before the document, and keeps drafts when hiding or moving panes', async () => {
    await mount();
    await act(() => chip('tex').click());
    await act(() => chip('pdf').click());
    expect(visiblePanes(current)).toEqual(['doc', 'tex', 'pdf']);
    const source = pane('tex'); source.value = 'unfinished source draft';
    await pointer(chip('pdf'), 'pointerdown', 149);
    await pointer(window, 'pointermove', 0);
    await pointer(window, 'pointerup', 0);
    // A drag suppresses the browser's trailing click until the next event turn.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(visiblePanes(current)).toEqual(['pdf', 'doc', 'tex']);
    expect(pane('pdf').style.order).toBe('0');
    expect(pane('tex')).toBe(source);
    await act(() => chip('tex').click());
    expect(pane('tex').style.display).toBe('none');
    await act(() => chip('tex').click());
    expect(pane('tex').value).toBe('unfinished source draft');
    await act(() => chip('doc').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    expect(visiblePanes(current)).toEqual(['doc']);
    expect(root.querySelectorAll('.pane-grip')).toHaveLength(0);
  });

  it('resizes only the neighbouring panes and releases a cancelled or unmounted drag', async () => {
    await mount();
    await act(() => chip('tex').click());
    await act(() => chip('pdf').click());
    const before = current.weights;
    await pointer(root.querySelector('.pane-grip')!, 'pointerdown', 400);
    await pointer(window, 'pointermove', 500);
    expect(current.weights.doc / current.weights.tex).toBeCloseTo(500 / 300);
    expect(current.weights.pdf).toBe(before.pdf);
    await pointer(window, 'pointercancel', 500);
    expect(document.documentElement.classList.contains('pane-resizing')).toBe(false);
    expect(committed).toHaveBeenLastCalledWith(current);
    await pointer(root.querySelector('.pane-grip')!, 'pointerdown', 400);
    await act(() => render(null, root));
    expect(document.documentElement.classList.contains('pane-resizing')).toBe(false);
    const last = current;
    await pointer(window, 'pointermove', 1000);
    expect(current).toBe(last);
  });
});

describe('pane layout', () => {
  it('shows the WYSIWYG document alone by default', () => {
    expect(visiblePanes(loadLayout())).toEqual(['doc']);
  });
  it('toggles panes; the last one never disappears (the source toggled off alone falls back to the document)', () => {
    let l = togglePane(DEFAULT_LAYOUT, 'pdf');
    expect(visiblePanes(l)).toEqual(['doc', 'pdf']);
    l = togglePane(l, 'doc');
    expect(visiblePanes(l)).toEqual(['pdf']);
    expect(visiblePanes(togglePane(l, 'pdf'))).toEqual(['doc']);
    const docOnly = DEFAULT_LAYOUT;
    expect(togglePane(docOnly, 'doc')).toBe(docOnly);
    expect(visiblePanes(soloPane(togglePane(l, 'tex'), 'tex'))).toEqual(['tex']);
    expect(setPaneShown(l, 'pdf', true)).toBe(l);
  });
  it('on a phone (one pane on screen) a pane shown or flipped on comes onto the screen — the PDF built stayed behind the document', () => {
    const shownFirst = (l: ReturnType<typeof loadLayout>) => visiblePanes(l)[0];
    expect(shownFirst(showPaneIn(DEFAULT_LAYOUT, 'pdf', true, true))).toBe('pdf');
    expect(shownFirst(showPaneIn(DEFAULT_LAYOUT, 'pdf', true, false))).toBe('doc');   // side by side on a wide screen
    const pdfOnly = showPaneIn(DEFAULT_LAYOUT, 'pdf', true, true);
    expect(visiblePanes(showPaneIn(pdfOnly, 'pdf', false, true))).toEqual(['doc']);  // ✕ on the PDF: back to the text
    expect(shownFirst(flipPaneIn(DEFAULT_LAYOUT, 'tex', true))).toBe('tex');
    expect(visiblePanes(flipPaneIn(flipPaneIn(DEFAULT_LAYOUT, 'tex', true), 'tex', true))).toEqual(['doc']);
    expect(visiblePanes(flipPaneIn(DEFAULT_LAYOUT, 'tex', false))).toEqual(['doc', 'tex']);
  });
  it('moves a pane to any place and mirrors the visible ones', () => {
    const all = applyPreset(DEFAULT_LAYOUT, ['doc', 'tex', 'pdf']);
    expect(movePane(all, 'pdf', 0).order).toEqual(['pdf', 'doc', 'tex']);
    expect(movePane(all, 'doc', 5).order).toEqual(['tex', 'pdf', 'doc']);
    expect(movePane(all, 'doc', 0)).toBe(all);
    expect(mirrorPanes(all).order).toEqual(['pdf', 'tex', 'doc']);
    // mirroring two panes leaves the hidden one where it is
    const two = applyPreset(DEFAULT_LAYOUT, ['doc', 'pdf']);
    const m = mirrorPanes(two);
    expect(visiblePanes(m)).toEqual(['pdf', 'doc']);
    expect(m.shown.tex).toBe(false);
  });
  it('the pane menu names its arrangements; picking one keeps the order of the panes already shown', () => {
    expect(ARRANGEMENTS.map(a => a.label)).toContain('Document and PDF');
    expect(new Set(ARRANGEMENTS.map(a => [...a.panes].sort().join('|'))).size).toBe(ARRANGEMENTS.length);
    for (const a of ARRANGEMENTS) expect(arrangementMatches(applyArrangement(DEFAULT_LAYOUT, a.panes), a.panes)).toBe(true);
    const swapped = applyPreset(DEFAULT_LAYOUT, ['pdf', 'doc']);
    expect(arrangementMatches(swapped, ['doc', 'pdf'])).toBe(true);
    expect(applyArrangement(swapped, ['doc', 'pdf'])).toBe(swapped);
    expect(visiblePanes(applyArrangement(swapped, ['doc', 'tex', 'pdf']))).toEqual(['pdf', 'doc', 'tex']);
  });
  it('a dragged divider moves width between its two panes, never below the minimum', () => {
    const l = applyPreset(DEFAULT_LAYOUT, ['doc', 'pdf']);
    const r = resizeBetween(l, 'doc', 'pdf', [600, 600], -200);
    expect(r.weights.doc / (r.weights.doc + r.weights.pdf)).toBeCloseTo(400 / 1200, 5);
    const clamped = resizeBetween(l, 'doc', 'pdf', [600, 600], -1000);
    expect(clamped.weights.doc / (clamped.weights.doc + clamped.weights.pdf)).toBeCloseTo(200 / 1200, 5);
    expect(r.weights.tex).toBe(l.weights.tex);
  });
  it('the panes on screen always fill the row: their grow factors add up to their number, in the ratio of their widths', () => {
    // a divider dragged towards the document, then the PDF closed: the document alone must take the whole row
    const dragged = resizeBetween(applyPreset(DEFAULT_LAYOUT, ['doc', 'pdf']), 'doc', 'pdf', [600, 600], -300);
    expect(dragged.weights.doc).toBeLessThan(1);
    const alone = setPaneShown(dragged, 'pdf', false);
    expect(paneGrow(alone, 'doc', visiblePanes(alone))).toBe(1);
    // TeX or the PDF alone (default weights 0.8 / 0.9)
    expect(paneGrow(DEFAULT_LAYOUT, 'tex', ['tex'])).toBe(1);
    expect(paneGrow(DEFAULT_LAYOUT, 'pdf', ['pdf'])).toBe(1);
    // side by side: the sum is the count, the ratio the weights'
    const g = (['doc', 'pdf'] as const).map(p => paneGrow(dragged, p, ['doc', 'pdf']));
    expect(g[0] + g[1]).toBeCloseTo(2, 10);
    expect(g[0] / g[1]).toBeCloseTo(dragged.weights.doc / dragged.weights.pdf, 10);
    const three = (['doc', 'tex', 'pdf'] as const).map(p => paneGrow(DEFAULT_LAYOUT, p, ['doc', 'tex', 'pdf']));
    expect(three.reduce((a, b) => a + b)).toBeCloseTo(3, 10);
  });
  it('is kept in the browser; a damaged value falls back to the default; an old PDF sidebar tab becomes the PDF pane', () => {
    const l = applyPreset(DEFAULT_LAYOUT, ['pdf', 'tex']);
    saveLayout(l);
    expect(loadLayout()).toEqual(l);
    expect(normalizeLayout({ order: ['doc', 'doc', 'pdf'], shown: { doc: false, tex: false, pdf: false }, weights: { doc: -3 } })).toEqual(DEFAULT_LAYOUT);
    localStorage.clear();
    localStorage.setItem('ol.right', 'pdf');
    expect(visiblePanes(loadLayout())).toEqual(['doc', 'pdf']);
  });
});

describe('PDF status', () => {
  const T = 1_800_000_000_000;
  it('counts in whole minutes', () => {
    expect([3000, 59000, 60000, 125000, 59 * 60000 + 59000, 2 * 3600e3 + 5, 3 * 86400e3].map(formatAge)).toEqual(['just now', 'just now', '1 min', '2 min', '59 min', '2 h', '3 days']);
  });
  it('is current, outdated after a later save, and says so for errors, builds and no PDF', () => {
    const base = { url: '/pdf?t=1', busy: false, ok: true, pdfAt: T - 120000, skew: 0 };
    expect(pdfStatus(base, T - 130000, T)).toMatchObject({ kind: 'current', label: '✓ built 2 min ago', short: 'PDF 2 min old' });
    expect(pdfStatus(base, T - 60000, T)).toMatchObject({ kind: 'outdated', label: '✓ built 2 min ago · outdated' });
    expect(pdfStatus({ ...base, ok: false }, 0, T).kind).toBe('error');
    expect(pdfStatus({ ...base, busy: true }, 0, T)).toMatchObject({ kind: 'building', label: 'building… · last PDF 2 min ago' });
    expect(pdfStatus({ ...base, ok: false }, 0, T)).toMatchObject({ label: '✗ errors · last PDF 2 min ago', short: 'PDF ✗ errors' });
    expect(pdfStatus({ ...base, pdfAt: T - 30000 }, T - 10000, T)).toMatchObject({ kind: 'outdated', label: '✓ built just now · outdated', short: 'PDF just built · outdated' });
    expect(pdfStatus({ url: null, busy: false, ok: null }, 0, T).kind).toBe('none');
    expect(pdfStatus({ url: null, busy: false, ok: false }, 0, T).kind).toBe('error');
    expect(pdfStatus({ ...base, pdfAt: T - 1000 }, 0, T).short).toBe('PDF just built');
  });
  it('measures the age on the server clock (a browser clock that is off does not matter)', () => {
    // the browser runs 10 minutes behind the server: its "now" is T - 600 s
    const st = pdfStatus({ url: '/pdf', busy: false, ok: true, pdfAt: T - 180000, skew: 600000 }, 0, T - 600000);
    expect(st.label).toBe('✓ built 3 min ago');
  });
});

describe('projects by recency (the start screen)', async () => {
  const { sortByRecency, recencyLabel, projectRecency } = await import('../packages/client/src/app/recency');
  const T = 1_800_000_000_000;
  const f = (mtime: number, kind: 'doc' | 'dir' = 'doc') => ({ path: 'x', name: 'x', size: 1, mtime, kind });
  const a = { name: 'a', files: [f(T - 5 * 86400e3)], lastOpened: T - 3600e3 };            // opened an hour ago
  const b = { name: 'b', files: [f(T - 120e3), f(T, 'dir')], lastOpened: null };           // a file changed 2 min ago (a directory's time does not count)
  const c = { name: 'c', title: 'Aardvark', files: [], lastOpened: null };                  // never touched
  const d = { name: 'd', title: 'Zebra', files: [], lastOpened: null };
  it('puts the most recently opened or changed first, untouched ones by title', () => {
    expect(sortByRecency([c, a, d, b]).map(p => p.name)).toEqual(['b', 'a', 'c', 'd']);
    expect(projectRecency(b)).toBe(T - 120e3);
  });
  it('says what put a project there', () => {
    expect(recencyLabel(a, T)).toBe('opened 1 h ago');
    expect(recencyLabel(b, T)).toBe('changed 2 min ago');
    expect(recencyLabel(c, T)).toBe('');
  });
});

describe('a link\'s view (view=)', () => {
  it('names the shown panes left to right in the switch\'s words, and reads them back', () => {
    const l = applyPreset(DEFAULT_LAYOUT, ['pdf', 'doc']);
    expect(viewParam(l, false, 'tex')).toBe('pdf,wysiwym');
    expect(viewParam(l, true, 'tex')).toBe('pdf,pages');
    expect(viewParam(applyPreset(DEFAULT_LAYOUT, ['doc', 'tex', 'pdf']), false, 'article')).toBe('wysiwym,html,page');
    expect(viewParam(applyPreset(DEFAULT_LAYOUT, ['tex']), false, 'markdown')).toBe('markdown');
    expect(parseViewParam('pdf,pages')).toEqual({ panes: ['pdf', 'doc'], pages: true });
    expect(parseViewParam('wysiwym,html,page')).toEqual({ panes: ['doc', 'tex', 'pdf'], pages: false });
    expect(parseViewParam('nonsense')).toBeNull();
    expect(parseViewParam(null)).toBeNull();
    expect(describeView('pages,pdf')).toBe('WYSIWYM on pages and PDF');
  });
});
