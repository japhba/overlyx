import { useEffect, useLayoutEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import { LibraryCiteRows, AddHitToLibrary } from '../library/CiteLibrary';
import { formatShortcut } from './shortcuts';
import type { ComponentChildren } from 'preact';
import type { DocMeta, ProjectFile, BibItem } from '../api';
import type { GraphicsOpts, TableChanges } from '../editor/commands';
import type { ColumnWidthKind } from '../editor/tablecommands';
import { api } from '../api';
import type { LitHit, BibAddResult, ZoteroStatus } from '../api';
import { ZoteroConnect } from './ZoteroConnect';
import type { Node as PMNode } from 'prosemirror-model';
import { paramMap, unquote, moduleWarnings, markEditedSettings, columnWidthLength } from '@overlyx/core';
import { figureUrl, resolveDocPath, toDocRel as docRelPath } from '../editor/context';
import { offerPlaceholder } from '../editor/placeholder';
import type { EditorView } from 'prosemirror-view';
import { referenceTargets, type ReferenceOptions } from '../editor/references';
import { targetName, type LabelTarget } from '../editor/refdisplay';
import { editorContext } from '../editor/context';
import { diffLines } from './diff';
import { recordUsage, dialogKey } from '../usage';
import { DOCUMENT_FONT_SETS, matchFontSet, fontSetValues, fontValues, editorFace, type DocumentFontSet } from '../fonts/catalog';
import { FontChooser } from './FontPicker';
import { parseFace } from '@overlyx/core';
import { useUiMode } from './uimode';


export function Dialog({ title, onClose, children, buttons, wide, restoreFocus }: { title: string; onClose: () => void; children: ComponentChildren; buttons?: ComponentChildren; wide?: boolean; restoreFocus?: () => boolean }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const restoreFocusRef = useRef(restoreFocus);
  restoreFocusRef.current = restoreFocus;
  // usage statistics: the dialog's kind, whether its primary button was used, how long it was open (usage.ts)
  const usage = useRef({ key: dialogKey(title), opened: performance.now(), applied: false });
  useEffect(() => () => { const u = usage.current; recordUsage('dialog', u.key, { ok: u.applied, dt: performance.now() - u.opened, where: 'dialog' }); }, []);
  const noteUse = (t: HTMLElement | null) => {
    if (boxRef.current?.querySelector(':scope > .buttons button.primary')) return;   // (its primary button says it)
    if (t && !t.closest('button, [role="menuitem"], [role="option"], input[type="checkbox"], input[type="radio"]')) return;
    if (t?.closest('[role="tab"], [aria-haspopup], [aria-expanded], summary')) return;   // (finding one's way: tabs, pop-ups, folds)
    usage.current.applied = true;
  };
  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const box = boxRef.current!;
    const controls = () => [...box.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')].filter(el => !el.closest('[hidden]') && el.getClientRects().length > 0);
    const focusFirst = () => (box.querySelector<HTMLElement>('[autofocus]') ?? controls()[0] ?? box).focus();
    // only the frontmost dialog takes keys and keeps the focus: a confirmation opened over this one
    // (uiConfirm over the Share dialog) gets Escape and the focus — two traps pulling the focus back
    // and forth overflowed the stack, and Escape closed the dialog underneath
    const frontmost = () => [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].at(-1) === box;
    const k = (e: KeyboardEvent) => {
      if (!frontmost()) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeRef.current(); }
      else if (e.key === 'Tab') {
        const list = controls(), first = list[0], last = list.at(-1);
        if (!first) { e.preventDefault(); box.focus(); }
        else if (e.shiftKey && (document.activeElement === first || document.activeElement === box)) { e.preventDefault(); last!.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    // focus stays in the dialog — except when an action of the dialog hands it back to where it came
    // from (Insert ▸ Table runs its command and focuses the editor, then closes): pulling it back here
    // made the editor regain focus through a plain .focus() at close, and the browser put the caret at
    // the start of the document instead of in the new table
    const contain = (e: FocusEvent) => { const t = e.target as Node; if (frontmost() && !box.contains(t) && !(previous && previous.contains(t))) focusFirst(); };
    document.addEventListener('keydown', k, true);
    document.addEventListener('focusin', contain);
    focusFirst();
    return () => {
      document.removeEventListener('keydown', k, true);
      document.removeEventListener('focusin', contain);
      const now = document.activeElement;
      if (restoreFocusRef.current?.() !== false && previous?.isConnected && !(now && previous.contains(now))) previous.focus();
    };
  }, []);
  return (
    <div class="dialog-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div class={'dialog' + (wide ? ' wide' : '')} ref={boxRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <h2 id={titleId}>{title}</h2>
        {/* (a dialog that applies its changes at once — Settings, Share — has no primary button: it counts as
            applied when something in it was changed or pressed, not when it was only looked through) */}
        <div class="body" onChangeCapture={() => noteUse(null)} onClickCapture={e => noteUse(e.target as HTMLElement)}>{children}</div>
        <div class="buttons" onClickCapture={e => { if ((e.target as HTMLElement).closest?.('button.primary')) usage.current.applied = true; }}>{buttons}<button class="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

const Row = ({ label, children }: { label: string; children: ComponentChildren }) => {
  const id = useId(), ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const control = ref.current?.querySelector<HTMLElement>('input, select, textarea');
    if (control) { if (!control.id) control.id = id; ref.current!.querySelector('label')!.htmlFor = control.id; }
  });
  return <div class="row" ref={ref}><label>{label}</label>{children}</div>;
};

/* ------------------------------------------------------------- graphics */
export function GraphicsDialog({ meta, project, docDir = '', initial, onInsert, onClose }: { meta: DocMeta | null; project: string; docDir?: string; initial?: GraphicsOpts & { filename: string }; onInsert: (filename: string, o: GraphicsOpts) => void; onClose: () => void }) {
  const [filename, setFilename] = useState(initial?.filename ?? '');
  const [o, setO] = useState<GraphicsOpts>(() => (initial ? { ...initial } : { width: '100col%' }));
  const set = (k: keyof GraphicsOpts, v: string | boolean) => setO(prev => ({ ...prev, [k]: v }));
  const [tab, setTab] = useState<'graphics' | 'clip' | 'latex'>('graphics');
  // file names are stored relative to the document's directory (as LyX does)
  const toDocRel = (projectRel: string) => docRelPath(projectRel, docDir);
  const toProjectRel = (docRel: string) => resolveDocPath(docRel, docDir);
  const [files, setFiles] = useState<ProjectFile[]>(meta?.files.filter(f => f.kind === 'image') ?? []);
  const upload = () => {
    const input = document.createElement('input'); input.type = 'file'; input.accept = 'image/*,.pdf,.eps,.svg';
    input.onchange = async () => {
      const f = input.files?.[0]; if (!f) return;
      const path = 'figures/' + f.name;
      const projPath = toProjectRel(path);
      await api.upload(project, projPath, f);
      // an upload replacing an image of the same name is one entry in the list, not two
      setFiles([...files.filter(x => x.path !== projPath), { path: projPath, name: f.name, size: f.size, mtime: Date.now(), kind: 'image' }]);
      setFilename(path);
    };
    input.click();
  };
  const text = (k: keyof GraphicsOpts, placeholder = '') => <input type="text" value={String(o[k] ?? '')} onInput={e => set(k, (e.target as HTMLInputElement).value)} placeholder={placeholder} />;
  const check = (k: keyof GraphicsOpts) => <input type="checkbox" checked={!!o[k]} onChange={e => set(k, (e.target as HTMLInputElement).checked)} />;
  return (
    <Dialog title="Graphics" onClose={onClose} wide buttons={<button class="btn primary" disabled={!filename} onClick={() => { onInsert(filename, o); onClose(); void offerPlaceholder(project, filename, docDir); }}>{initial ? 'Apply' : 'Insert'}</button>}>
      <Row label="File"><input type="text" value={filename} onInput={e => setFilename((e.target as HTMLInputElement).value)} placeholder="figures/plot.pdf" /><button class="small-btn" onClick={upload}>Upload…</button></Row>
      <div class="list" style="max-height:140px">
        {files.map(f => <div key={f.path} class={toDocRel(f.path) === filename ? 'sel' : ''} onClick={() => setFilename(toDocRel(f.path))}>{f.path}</div>)}
        {!files.length && <div class="sub">No image files in this project yet — upload one.</div>}
      </div>
      {filename && <img src={figureUrl(project, filename, docDir, 600)} style="max-height:140px;max-width:100%;object-fit:contain;border:1px solid #ddd" alt="" />}
      <div class="panel-tabs">
        <button class={tab === 'graphics' ? 'active' : ''} onClick={() => setTab('graphics')}>Graphics</button>
        <button class={tab === 'clip' ? 'active' : ''} onClick={() => setTab('clip')}>Clipping</button>
        <button class={tab === 'latex' ? 'active' : ''} onClick={() => setTab('latex')}>LaTeX and LyX options</button>
      </div>
      {tab === 'graphics' && <>
        <Row label="Scale on screen (%)">{text('lyxscale', 'e.g. 50 (display size in the editor)')}</Row>
        <Row label="Scale (%)">{text('scale', 'e.g. 50 — output scaling')}</Row>
        <Row label="Width">{text('width', 'e.g. 100col%, 0.5text%, 8cm (empty = natural)')}</Row>
        <Row label="Height">{text('height', 'e.g. 5cm, 30theight%')}</Row>
        <Row label="Maintain aspect ratio">{check('keepAspectRatio')}</Row>
        <Row label="Rotation angle">{text('rotateAngle', 'degrees, e.g. 90')}<select value={o.rotateOrigin ?? 'center'} onChange={e => set('rotateOrigin', (e.target as HTMLSelectElement).value)}>{['center', 'leftTop', 'leftBottom', 'leftBaseline', 'centerTop', 'centerBottom', 'centerBaseline', 'rightTop', 'rightBottom', 'rightBaseline'].map(v => <option key={v} value={v}>{v}</option>)}</select></Row>
        <Row label="Scale before rotation">{check('scaleBeforeRotation')}</Row>
        <div class="sub" style="color:#777;font-size:11px">LyX units: <code>col%</code> = column width, <code>text%</code> = text width, <code>page%</code>, <code>line%</code>, <code>theight%</code>, or absolute lengths (cm, in, pt).</div>
      </>}
      {tab === 'clip' && <>
        <Row label="Clip to bounding box">{check('clip')}</Row>
        <Row label="Bounding box">{text('BoundingBox', 'llx lly urx ury, e.g. 0bp 0bp 200bp 100bp')}</Row>
        <div class="sub" style="color:#777;font-size:11px">Empty bounding box: the one stored in the file.</div>
      </>}
      {tab === 'latex' && <>
        <Row label="Draft mode">{check('draft')}<span class="sub">only a frame is printed</span></Row>
        <Row label="LaTeX options">{text('special', 'extra \\includegraphics options, e.g. angle=45')}</Row>
        <Row label="Group">{text('groupId', 'graphics group name')}</Row>
      </>}
    </Dialog>
  );
}

/* ------------------------------------------------------------ paragraph */
export interface ParagraphSettings { align: string | null; spacing: string | null; noindent: boolean; labelwidthstring: string | null }
export function ParagraphDialog({ initial, indentSeparation, onApply, onClose }: { initial: ParagraphSettings; indentSeparation: boolean; onApply: (s: ParagraphSettings) => void; onClose: () => void }) {
  const [align, setAlign] = useState(initial.align ?? '');
  const sp = initial.spacing ?? '';
  const [spacing, setSpacing] = useState(sp.startsWith('other') ? 'other' : sp);
  const [spacingValue, setSpacingValue] = useState(sp.startsWith('other') ? sp.slice(6).trim() : '1.5');
  const [noindent, setNoindent] = useState(initial.noindent);
  const [labelwidth, setLabelwidth] = useState(initial.labelwidthstring ?? '');
  const apply = () => {
    onApply({ align: align || null, spacing: spacing === 'other' ? `other ${spacingValue || '1.5'}` : spacing || null, noindent, labelwidthstring: labelwidth || null });
    onClose();
  };
  return (
    <Dialog title="Paragraph Settings" onClose={onClose} buttons={<button class="btn primary" onClick={apply}>Apply</button>}>
      <Row label="Alignment"><select value={align} onChange={e => setAlign((e.target as HTMLSelectElement).value)}>{[['', 'Default (layout)'], ['block', 'Justified'], ['left', 'Left'], ['center', 'Center'], ['right', 'Right']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Row>
      <Row label="Line spacing"><select value={spacing} onChange={e => setSpacing((e.target as HTMLSelectElement).value)}>{[['', 'Default (document)'], ['single', 'Single'], ['onehalf', 'One and a half'], ['double', 'Double'], ['other', 'Custom']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        {spacing === 'other' && <input type="text" value={spacingValue} onInput={e => setSpacingValue((e.target as HTMLInputElement).value)} style="width:5em" />}</Row>
      <Row label={indentSeparation ? 'Indent paragraph' : 'No indentation'}>{indentSeparation
        ? <input type="checkbox" checked={!noindent} onChange={e => setNoindent(!(e.target as HTMLInputElement).checked)} />
        : <input type="checkbox" checked={noindent} onChange={e => setNoindent((e.target as HTMLInputElement).checked)} />}</Row>
      <Row label="Label width"><input type="text" value={labelwidth} onInput={e => setLabelwidth((e.target as HTMLInputElement).value)} placeholder="longest label (for lists / description)" /></Row>
    </Dialog>
  );
}

/* ---------------------------------------------------------------- table */
export function TableDialog({ onInsert, onClose }: { onInsert: (rows: number, cols: number) => void; onClose: () => void }) {
  const [rows, setRows] = useState(3), [cols, setCols] = useState(3);
  const ok = () => { onInsert(Math.max(1, rows || 3), Math.max(1, cols || 3)); onClose(); };
  // (Ctrl+Alt+T, Enter: the table — Enter in a field inserts, as the Label dialog's does; the number typed replaces the one shown)
  const enter = (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } };
  return (
    <Dialog title="Insert Table" onClose={onClose} buttons={<button class="btn primary" onClick={ok}>Insert</button>}>
      <Row label="Rows"><input type="number" min={1} max={100} value={rows} autofocus onFocus={e => e.currentTarget.select()} onKeyDown={enter} onInput={e => setRows(Number((e.target as HTMLInputElement).value))} /></Row>
      <Row label="Columns"><input type="number" min={1} max={30} value={cols} onFocus={e => e.currentTarget.select()} onKeyDown={enter} onInput={e => setCols(Number((e.target as HTMLInputElement).value))} /></Row>
    </Dialog>
  );
}

/* ---------------------------------------------------------------- label */
export function LabelDialog({ initial, editing, refCount = 0, existing = [], onInsert, onRemove, onClose }: { initial: string; editing?: boolean; refCount?: number; existing?: string[]; onInsert: (name: string) => void; onRemove?: () => void; onClose: () => void }) {
  const [name, setName] = useState(initial);
  const trimmed = name.trim();
  const dup = editing ? existing.includes(trimmed) && trimmed !== initial : existing.includes(trimmed);
  const canRemove = !!(editing && onRemove);
  // an emptied name removes the label (so select-all + Backspace + Enter deletes it, as users expect)
  const ok = () => {
    if (!trimmed) { if (canRemove) { onRemove!(); onClose(); } return; }
    if (!dup) { onInsert(trimmed); onClose(); }
  };
  return (
    <Dialog title={editing ? 'Label Settings' : 'Label'} onClose={onClose} buttons={<>
      {canRemove && <button class="btn" onClick={() => { onRemove!(); onClose(); }}>Remove label</button>}
      <button class="btn primary" disabled={(!trimmed && !canRemove) || dup} onClick={ok}>{!trimmed && canRemove ? 'Remove' : editing ? 'Apply' : 'OK'}</button>
    </>}>
      <Row label="Label"><input type="text" autofocus value={name} onInput={e => setName((e.target as HTMLInputElement).value)} onKeyDown={e => { if (e.key === 'Enter') ok(); }} /></Row>
      {dup && <div style="color:#b00020;font-size:11px">A label named “{trimmed}” already exists.</div>}
      {editing && refCount > 0 && <div style="color:#777;font-size:11px">Used by {refCount} cross-reference{refCount === 1 ? '' : 's'} — renaming updates {refCount === 1 ? 'it' : 'them'} automatically.</div>}
      {editing && refCount === 0 && <div style="color:#777;font-size:11px">Not referenced yet.</div>}
      <div style="color:#777;font-size:11px">Conventions: sec:, subsec:, fig:, tab:, eq:, alg: … (used by formatted references).</div>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ ref */
export function RefDialog({ labels, useRefstyle, view, initial, onInsert, onClose }: { labels: { name: string; context: string; file?: string }[]; useRefstyle: boolean; view?: EditorView; initial?: { name: string; kind: string; tuple?: 'list' | 'range'; caps?: boolean }; onInsert: (name: string, kind: string, options: ReferenceOptions) => void; onClose: () => void }) {
  const [targets] = useState(() => view ? referenceTargets(view.state.doc, editorContext.meta?.layouts ?? []) : []);
  // what each label names and each displayed formula's number, as the editor numbers them (one walk; loaded on use: this file is imported where there is no editor)
  const [numbers, setNumbers] = useState<{ labels: Map<string, LabelTarget>; displays: Map<unknown, string[]> } | null>(null);
  useEffect(() => { if (view) void import('../editor/plugins/numbering').then(m => setNumbers(m.documentNumbers(view.state.doc))).catch(() => undefined); }, []);
  const named = (label: string) => { const t = numbers?.labels.get(label); return t ? targetName(t) : ''; };
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState(initial?.name ?? '');
  const [kind, setKind] = useState(initial?.kind ?? 'ref');
  const [multiple, setMultiple] = useState(!!initial?.name.includes(','));
  const [tuple, setTuple] = useState<'list' | 'range'>(initial?.tuple ?? 'list');
  const [caps, setCaps] = useState(!!initial?.caps);
  const [error, setError] = useState('');
  const names = selected.split(',').map(n => n.trim()).filter(Boolean);
  // (a displayed formula as its number — "Equation (2)" — not its TeX, which goes under it)
  const entries = [...labels.map(l => ({ key: l.name, title: [named(l.name), l.context === '(equation)' ? '' : l.context].filter(Boolean).join(' · ') || l.context, detail: l.name + (l.file ? ' — ' + l.file : '') })),
    ...targets.filter(t => !t.label).map(t => {
      if (t.kind !== 'equation') return { key: t.key, title: t.title, detail: t.kind + ' · create label automatically' };
      const nums = numbers?.displays.get(t.node);
      return { key: t.key, title: nums ? `Equation (${nums[0]})` : 'Unnumbered equation', detail: `${t.title.replace(/^\\\[|\\\]$/g, '').trim().slice(0, 60)} · create label automatically` };
    })];
  const list = entries.filter(e => (e.title + ' ' + e.detail).toLowerCase().includes(q.toLowerCase()));
  const choose = (key: string) => setSelected(multiple ? (names.includes(key) ? names.filter(n => n !== key) : [...names, key]).join(',') : key);
  const apply = () => {
    try { onInsert(selected, kind, { tuple, caps, targets, reserved: labels.map(l => l.name) }); onClose(); }
    catch (e) { setError((e as Error).message); }
  };
  const kinds = [['ref', 'Number'], ['eqref', 'Equation number in parentheses'], ['pageref', 'Page number'], ['vref', 'Number and page'], ['vpageref', 'Page with relative location'], ['cref', 'Formatted reference (cleveref)'], ['formatted', useRefstyle ? 'Formatted reference (refstyle)' : 'Formatted reference (document style)'], ['nameref', 'Target text'], ['labelonly', 'Label only']];
  return <Dialog title="Cross-reference" onClose={onClose} wide buttons={<button class="btn primary" disabled={!names.length || (tuple === 'range' && names.length !== 2)} onClick={apply}>{initial ? 'Apply' : 'Insert'}</button>}>
    <Row label="Filter"><input type="text" autofocus value={q} onInput={e => setQ(e.currentTarget.value)} placeholder="Section, figure, table, theorem, equation or label" /></Row>
    <label><input type="checkbox" checked={multiple} onChange={e => { setMultiple(e.currentTarget.checked); if (!e.currentTarget.checked) { setSelected(names[0] ?? ''); setTuple('list'); } }} /> Select multiple targets</label>
    <div class="list reference-list" role="group" aria-label="Reference targets">
      {list.map(e => <button type="button" key={e.key} class={names.includes(e.key) ? 'sel' : ''} aria-pressed={names.includes(e.key)} onClick={() => choose(e.key)}><strong>{e.title || e.detail}</strong><span class="sub">{e.detail}</span></button>)}
      {!list.length && <div class="sub">No matching targets. Add a heading, captioned float, equation or label.</div>}
    </div>
    <Row label="Selected"><span>{names.map(n => entries.find(e => e.key === n)?.title || n).join('; ') || 'Choose a target above'}</span></Row>
    <Row label="Label names"><input type="text" value={selected} onInput={e => setSelected(e.currentTarget.value)} placeholder="Or enter existing labels, separated by commas" /></Row>
    <Row label="Format"><select value={kind} onChange={e => setKind(e.currentTarget.value)}>{kinds.map(([k, title]) => <option key={k} value={k}>{title}</option>)}</select></Row>
    {multiple && <Row label="Combination"><select value={tuple} onChange={e => { setTuple(e.currentTarget.value as 'list' | 'range'); if (e.currentTarget.value === 'range') setKind('cref'); }}><option value="list">List of targets</option><option value="range">Range (choose two endpoints)</option></select></Row>}
    {(kind === 'cref' || kind === 'formatted') && <label><input type="checkbox" checked={caps} onChange={e => setCaps(e.currentTarget.checked)} /> Capitalize the reference</label>}
    {error && <div class="err" role="alert">{error}</div>}
  </Dialog>;
}

/* ----------------------------------------------------------------- cite */
export function CiteDialog({ meta, docId, project, initial, onInsert, onAdded, onClose, search, restoreFocusOnInsert = true }: {
  meta: DocMeta | null; docId?: string; project?: string; initial?: { keys: string[]; cmd: string; before: string; after: string };
  /** the bibliography is only searched on the server, its size unknown (a slide deck: every .bib file of the project) */
  search?: boolean;
  /** a queued canvas command takes focus when delivered; cancellation still restores it */
  restoreFocusOnInsert?: boolean;
  onInsert: (keys: string[], cmd: string, before: string, after: string, entries: BibItem[]) => void;
  /** a paper was added to the project's cited.bib (the caller updates the bibliography inset and its metadata) */
  onAdded?: (r: BibAddResult) => void; onClose: () => void;
}) {
  const inserted = useRef(false);
  const [tab, setTab] = useState<'project' | 'online'>('project');
  const [q, setQ] = useState('');
  const [keys, setKeys] = useState<string[]>(initial?.keys ?? []);
  // a command the engine has: \citep is natbib's, biblatex's parenthetical citation is \parencite
  const [cmd, setCmd] = useState(initial?.cmd ?? (meta?.citeEngine === 'natbib' ? 'citep' : meta?.citeEngine === 'biblatex' ? 'parencite' : 'cite'));
  const [before, setBefore] = useState(initial?.before ?? ''), [after, setAfter] = useState(initial?.after ?? '');
  const [added, setAdded] = useState<BibItem[]>([]);
  // (an entry just added is in the metadata too once it is reread: listed once)
  const local = useMemo(() => { const seen = new Set<string>(); return [...added, ...(meta?.bib ?? [])].filter(e => !seen.has(e.key) && !!seen.add(e.key)); }, [meta, added]);
  const total = (meta?.bibTotal ?? (meta?.bib ?? []).length) + added.length;
  const remote = !!search || total > local.length;    // large bibliography: search on the server
  const [hits, setHits] = useState<BibItem[]>([]);
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    if (!remote || !docId || tab !== 'project') return;
    setSearching(true);
    const t = setTimeout(() => { api.bibSearch(docId, q, 200).then(r => setHits(r.entries)).catch(() => setHits([])).finally(() => setSearching(false)); }, q ? 200 : 0);
    return () => clearTimeout(t);
  }, [q, remote, docId, tab]);
  const known = useMemo(() => { const m = new Map<string, BibItem>(); for (const e of [...local, ...hits]) m.set(e.key, e); return m; }, [local, hits]);
  const list = useMemo(() => {
    const ql = q.toLowerCase().split(/\s+/).filter(Boolean);
    const match = (e: BibItem) => ql.every(t => e.key.toLowerCase().includes(t) || e.author.toLowerCase().includes(t) || e.year.includes(t) || e.title.toLowerCase().includes(t));
    if (remote) {
      // cited entries first (they are what the author usually wants again), then the search results
      const citedHits = local.filter(match);
      const rest = hits.filter(e => !citedHits.some(c => c.key === e.key));
      return [...citedHits, ...rest].slice(0, 300);
    }
    if (!ql.length) return local.slice(0, 200);
    return local.filter(match).slice(0, 200);
  }, [q, local, hits, remote]);
  const toggle = (k: string) => setKeys(keys.includes(k) ? keys.filter(x => x !== k) : [...keys, k]);
  const cmds = meta?.citeEngine === 'natbib' ? ['citep', 'citet', 'citealp', 'citealt', 'citeauthor', 'citeyear', 'citeyearpar', 'nocite'] : meta?.citeEngine === 'biblatex' ? ['cite', 'parencite', 'textcite', 'autocite', 'citeauthor', 'citeyear', 'nocite'] : ['cite', 'nocite'];
  const insert = () => { onInsert(keys, cmd, before, after, keys.map(k => known.get(k)).filter((e): e is BibItem => !!e)); inserted.current = true; onClose(); };

  // --- find online (OpenAlex, DBLP, doi.org; a paper's link; the account's Zotero library) and paste from Google Scholar
  const [oq, setOq] = useState('');
  const [ohits, setOhits] = useState<LitHit[]>([]);
  const [osearching, setOsearching] = useState(false);
  const [oerror, setOerror] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addedIds, setAddedIds] = useState<Map<string, string>>(new Map());
  const [paste, setPaste] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [sources, setSources] = useState<string[]>([]);
  const [zotero, setZotero] = useState<ZoteroStatus | null>(null);
  useEffect(() => { if (tab === 'online' && !sources.length) api.literatureSources().then(r => { setSources(r.sources); setZotero(r.zotero ?? null); }).catch(() => {}); }, [tab]);
  useEffect(() => {
    if (tab !== 'online') return;
    const t = oq.trim();
    if (t.length < 3) { setOhits([]); setOerror(null); return; }
    setOsearching(true); setOerror(null);
    const h = setTimeout(() => { api.literatureSearch(t).then(r => { setOhits(r.hits); setOerror(r.warnings?.length ? r.warnings.join(' · ') : null); }).catch(e => { setOhits([]); setOerror((e as Error).message); }).finally(() => setOsearching(false)); }, 450);
    return () => clearTimeout(h);
  }, [oq, tab, zotero?.connected]);
  const took = (r: BibAddResult) => {
    setAdded(a => (a.some(e => e.key === r.key) ? a : [r.entry, ...a]));
    setKeys(k => (k.includes(r.key) ? k : [...k, r.key]));
    setStatus(r.existed ? `Already in the project as [${r.key}] (${r.file}) — selected` : `Added [${r.key}] to ${r.file} — selected`);
    onAdded?.(r);
  };
  const cite = async (h: LitHit) => {
    if (!project) return;
    setBusyId(h.id); setStatus(null);
    try { const r = await api.bibAdd(project, { hit: h, doc: docId }); setAddedIds(m => new Map(m).set(h.id, r.key)); took(r); }
    catch (e) { setStatus('Could not add: ' + (e as Error).message); }
    finally { setBusyId(null); }
  };
  const addPasted = async () => {
    if (!project || !paste.trim()) return;
    setBusyId('paste'); setStatus(null);
    try { const r = await api.bibAdd(project, { bibtex: paste, doc: docId }); took(r); setPaste(''); }
    catch (e) { setStatus('Could not add: ' + (e as Error).message); }
    finally { setBusyId(null); }
  };
  const scholarUrl = `https://scholar.google.com/scholar?q=${encodeURIComponent(oq.trim())}`;
  const authorsOf = (h: LitHit) => (h.authors.length > 3 ? h.authors.slice(0, 3).join(', ') + ' et al.' : h.authors.join(', '));

  return (
    <Dialog title="Citation" onClose={onClose} restoreFocus={() => restoreFocusOnInsert || !inserted.current} wide buttons={<button class="btn primary" disabled={!keys.length} onClick={insert} data-cite-insert>{initial ? 'Apply' : 'Insert'}</button>}>
      <div class="dlg-tabs">
        <button class={tab === 'project' ? 'active' : ''} onClick={() => setTab('project')}>In this project</button>
        <button class={tab === 'online' ? 'active' : ''} onClick={() => setTab('online')} data-cite-online disabled={!project}>Find online / paste BibTeX</button>
      </div>
      {tab === 'project' ? (
        <>
          <Row label="Search"><input type="text" autofocus value={q} onInput={e => setQ((e.target as HTMLInputElement).value)} placeholder="author, year, title, key" /><span class="sub" style="color:#888;font-size:11px;white-space:nowrap">{searching ? 'searching…' : search ? `${list.length} found` : `${total} ${total === 1 ? 'entry' : 'entries'}`}</span></Row>
          <div class="list" style="max-height:320px">
            {project && <LibraryCiteRows q={q} project={project} docId={docId} have={[...known.values()]} onTook={took} onError={m => setStatus('Could not add: ' + m)} />}
            {keys.filter(k => !list.some(e => e.key === k)).map(k => <div key={'sel-' + k} class="sel" onClick={() => toggle(k)}><b>{known.get(k)?.author || k}</b> <span class="sub">[{k}] (selected)</span></div>)}
            {list.map(e => <div key={e.key} class={keys.includes(e.key) ? 'sel' : ''} onClick={() => toggle(e.key)}><b>{e.author || e.key}</b> {e.year} <span class="sub">— {e.title}</span> <span class="sub">[{e.key}]</span></div>)}
            {(search ? !searching && !list.length : !total) && <div class="sub">{search && q ? 'Nothing found in the project\u2019s .bib files' : 'No bibliography entries yet'} — find the paper online (tab above) or add a .bib file to the project.</div>}
            {remote && !search && !q && total > local.length && <div class="sub" style="padding:4px 6px;color:#888">Type to search all {total} entries; the cited ones are listed first.</div>}
          </div>
          {status && <div class="sub">{status}</div>}
        </>
      ) : (
        <>
          <Row label="Find"><input type="text" autofocus value={oq} onInput={e => setOq((e.target as HTMLInputElement).value)} placeholder="title, authors, DOI, arXiv id — or a paper’s link" data-cite-query /><span class="sub" style="color:#888;font-size:11px;white-space:nowrap">{osearching ? 'searching…' : [...(zotero?.connected ? ['Zotero'] : []), ...sources].join(' · ') || '…'}</span></Row>
          <div class="list lit-list" style="max-height:260px" data-cite-hits>
            {ohits.map(h => (
              <div key={h.id} class="lit-hit" onClick={() => { if (!busyId && !addedIds.has(h.id)) void cite(h); }}>
                <div class="lit-main">
                  <b>{h.title}</b>
                  <div class="sub">{h.note && <span class={'lit-tag' + (h.sources.includes('zotero') ? ' zotero' : '')}>{h.note}</span>}{authorsOf(h)}{h.year ? ` · ${h.year}` : ''}{h.venue ? ` · ${h.venue}` : ''}{h.citations != null ? ` · cited by ${h.citations}` : ''}{h.arxiv ? ` · arXiv:${h.arxiv}` : ''}</div>
                </div>
                <AddHitToLibrary hit={h} /><button class="small-btn" disabled={busyId === h.id || addedIds.has(h.id)} onClick={ev => { ev.stopPropagation(); void cite(h); }}>{addedIds.has(h.id) ? `✓ ${addedIds.get(h.id)}` : busyId === h.id ? 'Adding…' : 'Cite'}</button>
              </div>
            ))}
            {oerror && <div class="sub" style="color:#b00;padding:4px 6px" data-cite-error>⚠ {oerror}</div>}
            {!ohits.length && !osearching && oq.trim().length >= 3 && !oerror && <div class="sub" style="padding:4px 6px">Nothing found — try the Google Scholar link and paste the BibTeX below.</div>}
            {oq.trim().length < 3 && <div class="sub" style="padding:4px 6px;color:#888">Type a title or author names, a DOI, an arXiv id or a PMID — or paste a paper’s link: arXiv, OpenReview, bioRxiv, PubMed, the ACL Anthology, DBLP, a journal’s or a conference’s page. Picking a result adds its BibTeX to <code>cited.bib</code> in this project and selects it.{sources.length > 0 && !sources.includes('Google Scholar') && !sources.includes('Semantic Scholar') && <> Relevance is best with a Semantic Scholar or SerpApi key on the server (see README ▸ Secrets).</>}</div>}
          </div>
          {zotero && !zotero.connected && <div class="lit-zotero"><ZoteroConnect compact status={zotero} onChange={setZotero} /></div>}
          <div class="row" style="justify-content:space-between">
            <span class="sub"><a href={scholarUrl} target="_blank" rel="noopener">Search Google Scholar ↗</a> — there: <i>Cite ▸ BibTeX</i>, then paste it here:</span>
          </div>
          <textarea rows={4} value={paste} onInput={e => setPaste((e.target as HTMLTextAreaElement).value)} placeholder={'@article{key,\n  title = {…}, author = {…}, year = {…}\n}'} data-cite-paste style="min-height:70px" />
          <div class="row" style="justify-content:space-between">
            <span class="sub" data-cite-status>{status}</span>
            <button class="btn" disabled={!paste.trim() || busyId === 'paste'} onClick={() => void addPasted()} data-cite-add-paste>{busyId === 'paste' ? 'Adding…' : 'Add to cited.bib'}</button>
          </div>
        </>
      )}
      <Row label="Selected"><span data-cite-selected>{keys.join(', ') || <span class="sub">none</span>}</span></Row>
      <Row label="Style"><select value={cmd} onChange={e => setCmd((e.target as HTMLSelectElement).value)}>{cmds.map(c => <option key={c} value={c}>\{c}</option>)}</select></Row>
      <Row label="Text before"><input type="text" value={before} onInput={e => setBefore((e.target as HTMLInputElement).value)} /></Row>
      <Row label="Text after"><input type="text" value={after} onInput={e => setAfter((e.target as HTMLInputElement).value)} placeholder="e.g. p. 12" /></Row>
    </Dialog>
  );
}

/* ----------------------------------------------------------------- href */
export function HrefDialog({ initial, onInsert, onClose }: { initial?: { target: string; name: string }; onInsert: (target: string, name: string) => void; onClose: () => void }) {
  const [target, setTarget] = useState(initial?.target ?? 'https://');
  const [name, setName] = useState(initial?.name ?? '');
  return (
    <Dialog title="Hyperlink" onClose={onClose} buttons={<button class="btn primary" disabled={!target} onClick={() => { onInsert(target, name); onClose(); }}>OK</button>}>
      <Row label="Target"><input type="text" autofocus value={target} onInput={e => setTarget((e.target as HTMLInputElement).value)} /></Row>
      <Row label="Name"><input type="text" value={name} onInput={e => setName((e.target as HTMLInputElement).value)} placeholder="(optional link text)" /></Row>
    </Dialog>
  );
}

/* ------------------------------------------------------------- settings */
const CLASSES = ['article', 'report', 'book', 'scrartcl', 'scrreprt', 'scrbook', 'amsart', 'amsbook', 'revtex4-2', 'revtex4-1', 'IEEEtran', 'elsarticle', 'llncs', 'beamer', 'letter', 'memoir', 'extarticle', 'acmart'];
export function SettingsDialog({ docId, meta, headerLines, onSaved, onClose, tab: tab0 }: { docId: string; meta: DocMeta | null; headerLines: string[]; onSaved: () => void; onClose: () => void; tab?: string }) {
  const get = (k: string) => headerLines.find(l => l.startsWith('\\' + k + ' '))?.slice(k.length + 2) ?? '';
  const preStart = headerLines.indexOf('\\begin_preamble'), preEnd = headerLines.indexOf('\\end_preamble');
  // a single map of header values edited by the tabs; only keys that changed are written back
  const KEYS = ['textclass', 'language', 'paperfontsize', 'papersize', 'cite_engine', 'cite_engine_type', 'biblio_style', 'use_hyperref', 'tracking_changes', 'output_changes',
    'paperorientation', 'use_geometry', 'paperwidth', 'paperheight', 'leftmargin', 'topmargin', 'rightmargin', 'bottommargin', 'headheight', 'headsep', 'footskip', 'columnsep', 'papercolumns', 'papersides',
    'paragraph_separation', 'defskip', 'spacing', 'justification', 'is_math_indent', 'math_numbering_side', 'quotes_style', 'secnumdepth', 'tocdepth', 'float_placement', 'float_alignment',
    'font_roman', 'font_sans', 'font_typewriter', 'font_math', 'font_default_family', 'use_microtype', 'font_sc', 'font_roman_osf', 'font_sf_scale', 'font_tt_scale', 'use_non_tex_fonts',
    'pdf_title', 'pdf_author', 'pdf_subject', 'pdf_keywords', 'pdf_bookmarks', 'pdf_bookmarksnumbered', 'pdf_bookmarksopen', 'pdf_breaklinks', 'pdf_pdfborder', 'pdf_colorlinks', 'pdf_backref', 'pdf_pdfusetitle', 'pdf_quoted_options',
    'suppress_date', 'use_refstyle', 'use_minted', 'use_lineno', 'index_command', 'paperpagestyle', 'html_math_output'] as const;
  const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries(KEYS.map(k => [k, get(k)])));
  const touched = useRef(new Set<string>());
  const set = (k: string, val: string) => { touched.current.add(k); setV(prev => ({ ...prev, [k]: val })); };
  const [options, setOptions] = useState(get('options'));
  const [preamble, setPreamble] = useState(preStart >= 0 ? headerLines.slice(preStart + 1, preEnd).join('\n') : '');
  const [modules, setModules] = useState((() => { const s = headerLines.indexOf('\\begin_modules'), e = headerLines.indexOf('\\end_modules'); return s >= 0 ? headerLines.slice(s + 1, e).join(', ') : ''; })());
  // branches: \branch NAME … \end_branch blocks (kept verbatim apart from \selected)
  const parseBranches = () => {
    const out: { name: string; selected: boolean; lines: string[] }[] = [];
    for (let i = 0; i < headerLines.length; i++) {
      if (!headerLines[i].startsWith('\\branch ')) continue;
      const j = headerLines.indexOf('\\end_branch', i);
      const lines = headerLines.slice(i + 1, j);
      out.push({ name: headerLines[i].slice(8), selected: lines.some(l => l === '\\selected 1'), lines });
      i = j;
    }
    return out;
  };
  const [branches, setBranches] = useState(parseBranches);
  const [newBranch, setNewBranch] = useState('');
  const [moduleQuery, setModuleQuery] = useState('');
  const moduleIds = modules.split(',').map(m => m.trim()).filter(Boolean);
  const moduleIssues = meta?.availableModules ? moduleWarnings(moduleIds, meta.availableModules) : [];
  const [raw, setRaw] = useState(false);
  const [rawText, setRawText] = useState(headerLines.join('\n'));
  type Tab = 'general' | 'page' | 'text' | 'numbering' | 'fonts' | 'branches' | 'pdf' | 'preamble' | 'raw' | 'advanced';
  // (LyX's own notions — modules, branches, the raw header — only in the Classic interface's tab row;
  // Modern keeps them under Advanced)
  const classic = useUiMode() === 'classic';
  const [tab, setTab] = useState<Tab>(() => (['general', 'page', 'text', 'numbering', 'fonts', 'branches', 'pdf', 'preamble', 'raw'].includes(tab0 ?? '') ? (!classic && tab0 === 'branches' ? 'advanced' : tab0 as Tab) : 'general'));
  const save = async () => {
    if (tab === 'raw' || raw) { await api.setHeader(docId, { headerLines: rawText.split('\n') }); onSaved(); onClose(); return; }
    const lines = [...headerLines];
    const findKey = (k: string) => lines.findIndex(l => l === '\\' + k || l.startsWith('\\' + k + ' '));
    /** insert a missing key before the first of the `before` keys that exists (LyX's header order), else after \textclass */
    const insertAt = (k: string, before: string[]) => { for (const b of before) { const i = findKey(b); if (i >= 0) return i; } return findKey('textclass') + 1; };
    const ORDER: Record<string, string[]> = {
      options: ['use_default_options'], paperorientation: ['suppress_date'], use_geometry: ['use_package'],
      paperwidth: ['paperheight', 'leftmargin', 'topmargin', 'rightmargin', 'bottommargin', 'headheight', 'headsep', 'footskip', 'columnsep', 'secnumdepth'],
      paperheight: ['leftmargin', 'topmargin', 'rightmargin', 'bottommargin', 'headheight', 'headsep', 'footskip', 'columnsep', 'secnumdepth'],
      leftmargin: ['topmargin', 'rightmargin', 'bottommargin', 'headheight', 'headsep', 'footskip', 'columnsep', 'secnumdepth'],
      topmargin: ['rightmargin', 'bottommargin', 'headheight', 'headsep', 'footskip', 'columnsep', 'secnumdepth'],
      rightmargin: ['bottommargin', 'headheight', 'headsep', 'footskip', 'columnsep', 'secnumdepth'],
      bottommargin: ['headheight', 'headsep', 'footskip', 'columnsep', 'secnumdepth'], headheight: ['headsep', 'footskip', 'columnsep', 'secnumdepth'],
      headsep: ['footskip', 'columnsep', 'secnumdepth'], footskip: ['columnsep', 'secnumdepth'], columnsep: ['secnumdepth'],
      defskip: ['is_math_indent', 'math_numbering_side', 'quotes_style'], float_placement: ['float_alignment', 'paperfontsize'], float_alignment: ['paperfontsize'],
      pdf_title: ['pdf_author', 'pdf_subject', 'pdf_keywords', 'pdf_bookmarks'], pdf_author: ['pdf_subject', 'pdf_keywords', 'pdf_bookmarks'], pdf_subject: ['pdf_keywords', 'pdf_bookmarks'], pdf_keywords: ['pdf_bookmarks'],
      pdf_quoted_options: ['papersize'], use_lineno: ['use_indices'], papersides: ['paperpagestyle'],
    };
    const setL = (k: string, val: string) => {
      const i = findKey(k);
      if (val === '' && !['options', 'paperwidth', 'paperheight', 'leftmargin', 'topmargin', 'rightmargin', 'bottommargin', 'headheight', 'headsep', 'footskip', 'columnsep', 'pdf_title', 'pdf_author', 'pdf_subject', 'pdf_keywords', 'pdf_quoted_options', 'defskip'].includes(k)) return;
      if (val === '') { if (i >= 0) lines.splice(i, 1); return; }
      if (i >= 0) lines[i] = `\\${k} ${val}`; else lines.splice(insertAt(k, ORDER[k] ?? []), 0, `\\${k} ${val}`);
    };
    for (const k of KEYS) if (v[k] !== get(k)) setL(k, v[k]);
    // margins are only meaningful with geometry; LyX drops them otherwise
    if (v.use_geometry !== 'true') for (const k of ['leftmargin', 'topmargin', 'rightmargin', 'bottommargin', 'headheight', 'headsep', 'footskip', 'columnsep', 'paperwidth', 'paperheight']) if (get(k) && v[k] === get(k)) { /* keep as is */ }
    if (options.trim()) { setL('options', options.trim()); setL('use_default_options', 'false'); } else setL('options', '');
    const mods = modules.split(',').map(s => s.trim()).filter(Boolean);
    const ms = lines.indexOf('\\begin_modules'), me = lines.indexOf('\\end_modules');
    if (ms >= 0) lines.splice(ms, me - ms + 1);
    if (mods.length) { const ti = lines.findIndex(l => l.startsWith('\\use_default_options')); lines.splice(ti + 1, 0, '\\begin_modules', ...mods, '\\end_modules'); }
    // branches: rewrite all blocks in place (LyX writes them before the \index blocks)
    let first = lines.findIndex(l => l.startsWith('\\branch '));
    while (true) { const i = lines.findIndex(l => l.startsWith('\\branch ')); if (i < 0) break; const j = lines.indexOf('\\end_branch', i); lines.splice(i, j - i + 1); }
    if (first < 0) { first = lines.findIndex(l => l.startsWith('\\index ')); if (first < 0) first = findKey('secnumdepth'); }
    const blocks = branches.flatMap(b => ['\\branch ' + b.name, ...b.lines.map(l => (l.startsWith('\\selected') ? `\\selected ${b.selected ? 1 : 0}` : l)), '\\end_branch']);
    if (blocks.length) lines.splice(first, 0, ...blocks);
    await api.setHeader(docId, { headerLines: markEditedSettings(headerLines, lines, [...touched.current]), preamble });
    onSaved(); onClose();
  };
  const text = (k: string, placeholder = '', style = '') => <input type="text" value={v[k] ?? ''} onInput={e => set(k, (e.target as HTMLInputElement).value)} placeholder={placeholder} style={style} />;
  const sel = (k: string, opts: (string | [string, string])[]) => <select value={v[k] ?? ''} onChange={e => set(k, (e.target as HTMLSelectElement).value)}>{opts.map(o => { const [val, label] = Array.isArray(o) ? o : [o, o]; return <option key={val} value={val}>{label}</option>; })}</select>;
  const bool = (k: string) => <input type="checkbox" checked={v[k] === 'true'} onChange={e => set(k, String((e.target as HTMLInputElement).checked))} />;
  const TABS: [Tab, string][] = classic
    ? [['general', 'Class & options'], ['page', 'Page'], ['text', 'Text layout'], ['numbering', 'Numbering & floats'], ['fonts', 'Fonts'], ['pdf', 'PDF'], ['branches', 'Branches'], ['preamble', 'LaTeX preamble'], ['raw', 'Raw settings']]
    : [['general', 'Class & options'], ['page', 'Page'], ['text', 'Text layout'], ['numbering', 'Numbering & floats'], ['fonts', 'Fonts'], ['pdf', 'PDF'], ['preamble', 'LaTeX preamble'], ['advanced', 'Advanced']];
  const tabOn = (t: Tab) => tab === t || (!classic && t === 'advanced' && (tab === 'branches' || tab === 'raw'));
  const modulesBody = <>
    <Row label="Modules"><input type="text" value={modules} onInput={e => setModules((e.target as HTMLInputElement).value)} placeholder="e.g. theorems-ams, customHeadersFooters" /></Row>
    <details><summary>Choose modules</summary>
      <input type="search" aria-label="Search modules" value={moduleQuery} onInput={e => setModuleQuery(e.currentTarget.value)} placeholder="Search by name or description" />
      <div class="list reference-list" style="max-height:200px">{(meta?.availableModules ?? []).filter(m => (m.title + ' ' + m.id + ' ' + m.description).toLowerCase().includes(moduleQuery.toLowerCase())).map(m => <button type="button" key={m.id} class={moduleIds.includes(m.id) ? 'sel' : ''} aria-pressed={moduleIds.includes(m.id)} onClick={() => setModules(moduleIds.includes(m.id) ? moduleIds.filter(id => id !== m.id).join(', ') : [...moduleIds, m.id].join(', '))}><strong>{m.title}</strong><span class="sub">{m.description}</span></button>)}</div>
    </details>
    {moduleIssues.map(issue => <div class="err" role="status" key={issue}>{issue}</div>)}
  </>;
  const branchesBody = <>
    <div class="list" style="max-height:220px">
      {branches.map((b, i) => <div key={b.name} style="display:flex;gap:8px;align-items:center">
        <input type="checkbox" checked={b.selected} onChange={e => setBranches(bs => bs.map((x, j) => (j === i ? { ...x, selected: (e.target as HTMLInputElement).checked } : x)))} />
        <b style="flex:1">{b.name}</b><span class="sub">{b.selected ? 'activated' : 'not activated'}</span>
        <button class="small-btn" onClick={() => setBranches(bs => bs.filter((_, j) => j !== i))}>Remove</button>
      </div>)}
      {!branches.length && <div class="sub">No branches defined. Text in a branch inset is only output when the branch is activated.</div>}
    </div>
    <Row label="New branch"><input type="text" value={newBranch} onInput={e => setNewBranch((e.target as HTMLInputElement).value)} placeholder="name" />
      <button class="small-btn" disabled={!newBranch.trim() || branches.some(b => b.name === newBranch.trim())} onClick={() => { setBranches([...branches, { name: newBranch.trim(), selected: true, lines: ['\\selected 1', '\\filename_suffix 0', '\\color #faf0e6 #faf0e6'] }]); setNewBranch(''); }}>Add</button></Row>
  </>;
  const geometry = v.use_geometry === 'true';
  const fontFields = { font_roman: v.font_roman, font_sans: v.font_sans, font_typewriter: v.font_typewriter, font_math: v.font_math, font_sf_scale: v.font_sf_scale };
  const fontSet = matchFontSet(fontFields);
  const nonTex = v.use_non_tex_fonts === 'true';
  const romanByName = fontValues(v.font_roman)[1] ?? '';
  const byName = nonTex && romanByName && romanByName !== 'default' ? romanByName : '';
  // a font set, a font by name (non-TeX fonts: \setmainfont, built with LuaLaTeX, which finds a Google font by name), or LaTeX names of the document's own
  const custom = !byName && (nonTex || !fontSet);
  const pickSet = (s: DocumentFontSet) => { for (const [k, fv] of Object.entries(fontSetValues(s, fontFields))) set(k, fv); if (nonTex) set('use_non_tex_fonts', 'false'); };
  const pickByName = (family: string) => { set('use_non_tex_fonts', 'true'); set('font_roman', `"${fontValues(v.font_roman)[0] || 'default'}" "${family}"`); };
  return (
    <Dialog title="Document Settings" onClose={onClose} wide buttons={<button class="btn primary" onClick={save}>Apply</button>}>
      <div class="hint">Changes here apply to the PDF and take precedence over matching settings in your preamble. Your preamble remains editable.</div>
      <div class="panel-tabs" style="flex-wrap:wrap">
        {TABS.map(([t, l]) => <button key={t} class={tabOn(t) ? 'active' : ''} data-docsettings-tab={t} onClick={() => { setTab(t); if (t === 'raw') setRaw(true); }}>{l}</button>)}
      </div>
      {tab === 'general' && <>
        <Row label="Document class"><input type="text" list="ol-classes" value={v.textclass} onInput={e => set('textclass', (e.target as HTMLInputElement).value)} /><datalist id="ol-classes">{CLASSES.map(c => <option key={c} value={c} />)}</datalist></Row>
        <Row label="Class options"><input type="text" value={options} onInput={e => setOptions((e.target as HTMLInputElement).value)} placeholder="e.g. prx,amsmath,superscriptaddress" /></Row>
        {classic ? modulesBody : moduleIssues.map(issue => <div class="err" role="status" key={issue}>{issue} (Advanced ▸ Modules)</div>)}
        <Row label="Language">{text('language')}</Row>
        <Row label="Citation engine">{sel('cite_engine', ['basic', 'natbib', 'biblatex', 'jurabib'])}{sel('cite_engine_type', ['default', 'authoryear', 'numerical'])}</Row>
        <Row label="Bibliography style">{text('biblio_style')}</Row>
        <Row label="Hyperref">{bool('use_hyperref')}</Row>
        <Row label="Track changes">{bool('tracking_changes')} <span class="sub">show changes in output</span> {bool('output_changes')}</Row>
        <Row label="Suppress date">{bool('suppress_date')}</Row>
      </>}
      {tab === 'page' && <>
        <Row label="Paper size">{sel('papersize', ['default', 'custom', 'a3', 'a4', 'a5', 'b4', 'b5', 'letter', 'legal', 'executive'])}</Row>
        {v.papersize === 'custom' && <Row label="Custom size">{text('paperwidth', 'width, e.g. 21cm', 'width:8em')}{text('paperheight', 'height, e.g. 29.7cm', 'width:8em')}</Row>}
        <Row label="Orientation">{sel('paperorientation', ['portrait', 'landscape'])}</Row>
        <Row label="Two-sided">{sel('papersides', [['1', 'Single-sided'], ['2', 'Double-sided']])}</Row>
        <Row label="Columns">{sel('papercolumns', [['1', 'One'], ['2', 'Two']])}{v.papercolumns === '2' && text('columnsep', 'column separation, e.g. 1cm', 'width:10em')}</Row>
        <Row label="Page style">{sel('paperpagestyle', ['default', 'empty', 'plain', 'headings', 'fancy'])}</Row>
        <Row label="Custom margins">{bool('use_geometry')}<span class="sub">(geometry package)</span></Row>
        {geometry && <>
          <Row label="Top / bottom">{text('topmargin', 'e.g. 2.5cm', 'width:7em')}{text('bottommargin', 'e.g. 2.5cm', 'width:7em')}</Row>
          <Row label="Inner / outer">{text('leftmargin', 'e.g. 2.5cm', 'width:7em')}{text('rightmargin', 'e.g. 2.5cm', 'width:7em')}</Row>
          <Row label="Head height / sep">{text('headheight', '', 'width:7em')}{text('headsep', '', 'width:7em')}</Row>
          <Row label="Foot skip">{text('footskip', '', 'width:7em')}</Row>
        </>}
      </>}
      {tab === 'text' && <>
        <Row label="Paragraph separation">{sel('paragraph_separation', [['indent', 'Indentation'], ['skip', 'Vertical space']])}
          {v.paragraph_separation === 'skip' && sel('defskip', ['smallskip', 'medskip', 'bigskip', 'halfline', 'fullline'])}</Row>
        <Row label="Line spacing">{sel('spacing', [['single', 'Single'], ['onehalf', 'One and a half'], ['double', 'Double']])}</Row>
        <Row label="Justification">{sel('justification', [['true', 'Justified'], ['false', 'Ragged right'], ['default', 'Default']])}</Row>
        <Row label="Quote style">{sel('quotes_style', ['english', 'swedish', 'german', 'polish', 'swiss', 'danish', 'plain', 'british', 'swedishg', 'french', 'frenchin', 'russian', 'cjk', 'cjkangle', 'hungarian', 'hebrew'])}</Row>
        <Row label="Math indentation">{sel('is_math_indent', [['0', 'Centered formulas'], ['1', 'Indented formulas']])}</Row>
        <Row label="Equation numbers">{sel('math_numbering_side', ['default', 'left', 'right'])}</Row>
        <Row label="Line numbers">{bool('use_lineno')}</Row>
      </>}
      {tab === 'numbering' && <>
        <Row label="Numbering depth">{sel('secnumdepth', [['-2', 'none'], ['-1', 'part'], ['0', 'chapter'], ['1', 'section'], ['2', 'subsection'], ['3', 'subsubsection'], ['4', 'paragraph'], ['5', 'subparagraph']])}</Row>
        <Row label="Table of contents depth">{sel('tocdepth', [['-2', 'none'], ['-1', 'part'], ['0', 'chapter'], ['1', 'section'], ['2', 'subsection'], ['3', 'subsubsection'], ['4', 'paragraph'], ['5', 'subparagraph']])}</Row>
        <Row label="Float placement">{sel('float_placement', [['class', 'Class default'], ['h', 'Here if possible'], ['H', 'Here definitely'], ['t', 'Top of page'], ['b', 'Bottom of page'], ['p', 'Page of floats'], ['htbp', 'htbp'], ['tbp', 'tbp'], ['!htbp', '!htbp']])}</Row>
        <Row label="Float alignment">{sel('float_alignment', ['class', 'document', 'left', 'center', 'right'])}</Row>
        <Row label="Reference style">{bool('use_refstyle')}<span class="sub">refstyle (\\eqref, \\secref …) instead of prettyref</span></Row>
      </>}
      {tab === 'fonts' && <>
        <Row label="Text font"><FontChooser label={byName || (custom ? 'Custom — see LaTeX details' : fontSet!.label)} face={byName ? parseFace(byName) : null} labelFont={!byName && fontSet ? editorFace(fontSet.face).text : undefined}
          sections={[{ title: 'LaTeX’s font sets', note: 'Each with the math font made for it.', items: DOCUMENT_FONT_SETS.map(s => ({ key: s.id, label: s.label, hint: s.hint, fontFamily: editorFace(s.face).text, active: !nonTex && fontSet?.id === s.id, pick: () => pickSet(s) })) }]}
          onPick={pickByName} title="The document's text font" data={{ 'data-font-set': byName ? 'name:' + byName : fontSet?.id ?? '' }} /></Row>
        <div class="sub">A font set brings the math font drawn for it; a Google font (★ My fonts first, or any by its name) is set with LuaLaTeX. The headings, sizes and colours of the text: Document ▸ Text styles. Your own editor’s font: Settings ▸ Fonts (“As in the document” follows this).</div>
        <Row label="Base size">{sel('paperfontsize', ['default', '8', '9', '10', '11', '12', '14', '17', '20'])}</Row>
        <Row label="Microtype">{bool('use_microtype')}</Row>
        <details class="ds-latex" open={custom}>
          <summary>LaTeX details — the fonts by their LaTeX names, sans serif, typewriter, math, scaling</summary>
          <Row label="Non-TeX fonts">{bool('use_non_tex_fonts')}<span class="sub">(XeTeX/LuaTeX: fonts by name)</span></Row>
          <Row label="Roman">{text('font_roman', '"default" "default" — LaTeX name, non-TeX name')}</Row>
          <Row label="Sans serif">{text('font_sans', '"default" "default"')}</Row>
          <Row label="Typewriter">{text('font_typewriter', '"default" "default"')}</Row>
          <Row label="Math">{text('font_math', '"auto" "auto"')}</Row>
          <Row label="Default family">{sel('font_default_family', ['default', 'rmdefault', 'sfdefault', 'ttdefault'])}</Row>
          <Row label="Sans / typewriter scale">{text('font_sf_scale', '100 100', 'width:7em')}{text('font_tt_scale', '100 100', 'width:7em')}</Row>
        </details>
      </>}
      {tab === 'branches' && branchesBody}
      {tab === 'advanced' && <>
        <h4>Modules</h4>
        <div class="hint">Extra features of the document class — theorem environments, custom headers and footers — as LyX names them.</div>
        {modulesBody}
        <h4>Branches</h4>
        <div class="hint">Parts of the text that go into the PDF only while their branch is on: a version for reviewers, a long and a short one.</div>
        {branchesBody}
        <h4>Raw settings</h4>
        <div class="hint">Every setting of the document as it is written at the top of the file, to edit by hand.</div>
        <div><button type="button" class="btn small" data-docsettings-raw onClick={() => { setTab('raw'); setRaw(true); }}>Edit the raw settings…</button></div>
      </>}
      {tab === 'pdf' && <>
        <Row label="Use title & author">{bool('pdf_pdfusetitle')}</Row>
        <Row label="Title">{text('pdf_title', '(quoted as LyX writes it, e.g. "My title")')}</Row>
        <Row label="Author">{text('pdf_author')}</Row>
        <Row label="Subject">{text('pdf_subject')}</Row>
        <Row label="Keywords">{text('pdf_keywords')}</Row>
        <Row label="Bookmarks">{bool('pdf_bookmarks')} <span class="sub">numbered</span> {bool('pdf_bookmarksnumbered')} <span class="sub">open</span> {bool('pdf_bookmarksopen')}</Row>
        <Row label="Links">
          <span class="sub">break across lines</span> {bool('pdf_breaklinks')} <span class="sub">border</span> {bool('pdf_pdfborder')} <span class="sub">colour</span> {bool('pdf_colorlinks')} <span class="sub">back references</span> {bool('pdf_backref')}
        </Row>
        <Row label="Extra hyperref options">{text('pdf_quoted_options', 'e.g. linkcolor=blue')}</Row>
      </>}
      {tab === 'preamble' && <textarea style="min-height:360px" value={preamble} onInput={e => setPreamble((e.target as HTMLTextAreaElement).value)} spellcheck={false} />}
      {tab === 'raw' && <textarea style="min-height:420px" value={rawText} onInput={e => setRawText((e.target as HTMLTextAreaElement).value)} spellcheck={false} />}
      {meta && <div style="color:#777;font-size:11px">Macros available: {meta.macroList.length} · Bibliography entries: {meta.bib.length}{classic ? ` · Layouts: ${meta.layouts?.length ?? 'n/a'}` : ''}</div>}
    </Dialog>
  );
}

/* ---------------------------------------------------------- table settings */
export interface TableSettingsInitial { cell: Map<string, string>; column: Map<string, string>; row: Map<string, string>; table: Map<string, string>; rowIndex: number; colIndex: number; nrows: number; ncols: number }
export function TableSettingsDialog({ initial, onApply, onClose }: { initial: TableSettingsInitial; onApply: (ch: TableChanges) => void; onClose: () => void }) {
  type Tab = 'cell' | 'column' | 'row' | 'table';
  const [tab, setTab] = useState<Tab>('cell');
  const mk = (m: Map<string, string>) => Object.fromEntries([...m.entries()]);
  const [cell, setCell] = useState<Record<string, string>>(mk(initial.cell));
  const [column, setColumn] = useState<Record<string, string>>(mk(initial.column));
  const [row, setRow] = useState<Record<string, string>>(mk(initial.row));
  const [table, setTable] = useState<Record<string, string>>(mk(initial.table));
  // LyX's column width type (GuiTabular columnTypeCO): natural l/c/r, variable X, fixed p{…}
  const [colKind, setColKind] = useState<ColumnWidthKind>(() => { const w = initial.column.get('width'); return w && parseFloat(w) !== 0 ? 'fixed' : initial.column.get('varwidth') === 'true' ? 'variable' : 'natural'; });
  const pickColKind = (k: ColumnWidthKind) => { setColKind(k); setColumn(p => ({ ...p, varwidth: k === 'variable' ? 'true' : '', width: k === 'fixed' ? (p.width || '5cm') : '' })); };
  const diff = (before: Map<string, string>, after: Record<string, string>): [string, string | null][] => {
    const out: [string, string | null][] = [];
    for (const [k, val] of Object.entries(after)) if (before.get(k) !== val) out.push([k, val === '' ? null : val]);
    for (const k of before.keys()) if (!(k in after)) out.push([k, null]);
    return out;
  };
  // a width typed as "30%" or "0.3\linewidth" is stored as the LyX length (30col%, 30line%)
  const lengths = (st: Record<string, string>, ...keys: string[]) => { const out = { ...st }; for (const k of keys) if (out[k]) out[k] = columnWidthLength(out[k]) ?? out[k]; return out; };
  const apply = () => { onApply({ cell: diff(initial.cell, lengths(cell, 'width')), column: diff(initial.column, lengths(column, 'width')), row: diff(initial.row, row), table: diff(initial.table, lengths(table, 'tabularwidth')) }); onClose(); };
  const field = (st: Record<string, string>, setSt: (f: (p: Record<string, string>) => Record<string, string>) => void) => ({
    sel: (k: string, opts: (string | [string, string])[]) => <select value={st[k] ?? ''} onChange={e => { const val = (e.target as HTMLSelectElement).value; setSt(p => ({ ...p, [k]: val })); }}>{opts.map(o => { const [val, label] = Array.isArray(o) ? o : [o, o]; return <option key={val} value={val}>{label}</option>; })}</select>,
    bool: (k: string) => <input type="checkbox" checked={st[k] === 'true'} onChange={e => { const c = (e.target as HTMLInputElement).checked; setSt(p => ({ ...p, [k]: c ? 'true' : '' })); }} />,
    text: (k: string, placeholder = '') => <input type="text" value={st[k] ?? ''} onInput={e => { const val = (e.target as HTMLInputElement).value; setSt(p => ({ ...p, [k]: val })); }} placeholder={placeholder} />,
  });
  const c = field(cell, setCell), col = field(column, setColumn), r = field(row, setRow), t = field(table, setTable);
  const H_ALIGN: [string, string][] = [['', 'Column default'], ['left', 'Left'], ['center', 'Center'], ['right', 'Right'], ['block', 'Justified'], ['decimal', 'At decimal separator']];
  const V_ALIGN: [string, string][] = [['', 'Column default'], ['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']];
  return (
    <Dialog title={`Table Settings — row ${initial.rowIndex + 1} of ${initial.nrows}, column ${initial.colIndex + 1} of ${initial.ncols}`} onClose={onClose} wide buttons={<button class="btn primary" onClick={apply}>Apply</button>}>
      <div class="panel-tabs">{(['cell', 'column', 'row', 'table'] as Tab[]).map(x => <button key={x} class={tab === x ? 'active' : ''} onClick={() => setTab(x)}>{x === 'cell' ? 'This cell' : x === 'column' ? 'This column' : x === 'row' ? 'This row' : 'Table'}</button>)}</div>
      {tab === 'cell' && <>
        <Row label="Horizontal alignment">{c.sel('alignment', H_ALIGN)}</Row>
        <Row label="Vertical alignment">{c.sel('valignment', V_ALIGN)}</Row>
        <Row label="Width">{c.text('width', 'e.g. 3cm, 20col% (fixed-width cell = paragraph)')}</Row>
        <Row label="Rotate">{c.sel('rotate', [['', 'No'], ['90', '90°'], ['-90', '−90°'], ['180', '180°']])}</Row>
        <Row label="Borders"><span class="sub">top</span> {c.bool('topline')} <span class="sub">bottom</span> {c.bool('bottomline')} <span class="sub">left</span> {c.bool('leftline')} <span class="sub">right</span> {c.bool('rightline')}</Row>
        <div class="sub" style="color:#777;font-size:11px">Multi-column / multi-row cells: Edit ▸ Table ▸ Merge cells.</div>
      </>}
      {tab === 'column' && <>
        <Row label="Horizontal alignment">{col.sel('alignment', H_ALIGN.slice(1))}</Row>
        <Row label="Vertical alignment">{col.sel('valignment', V_ALIGN.slice(1))}</Row>
        <Row label="Width"><select value={colKind} onChange={e => pickColKind((e.target as HTMLSelectElement).value as ColumnWidthKind)}>
          <option value="natural">Natural (l c r): as wide as its text</option>
          <option value="variable">Variable (X): wraps, sharing the table width</option>
          <option value="fixed">Fixed (p{'{…}'}): wraps at</option>
        </select>{colKind === 'fixed' && col.text('width', 'e.g. 3cm, 30%, 0.4\\linewidth')}</Row>
        <Row label="LaTeX column spec">{col.text('special', 'e.g. p{3cm} or >{\\raggedright}X (overrides the above)')}</Row>
      </>}
      {tab === 'row' && <>
        <Row label="Lines"><span class="sub">top</span> {r.bool('topline')} <span class="sub">bottom</span> {r.bool('bottomline')} <span class="sub">(all cells of the row)</span></Row>
        <Row label="Space above">{r.text('topspace', 'e.g. 3mm or default')}</Row>
        <Row label="Space below">{r.text('bottomspace', 'e.g. 3mm or default')}</Row>
        <Row label="Interline space">{r.text('interlinespace', 'e.g. 2mm or default')}</Row>
        {table.islongtable === 'true' && <>
          <Row label="Long table header">{r.bool('endfirsthead')} <span class="sub">first page</span> {r.bool('endhead')} <span class="sub">every page</span></Row>
          <Row label="Long table footer">{r.bool('endfoot')} <span class="sub">every page</span> {r.bool('endlastfoot')} <span class="sub">last page</span></Row>
          <Row label="Page break after">{r.bool('newpage')}</Row>
          <Row label="Caption row">{r.bool('caption')}</Row>
        </>}
      </>}
      {tab === 'table' && <>
        <Row label="Vertical alignment">{t.sel('tabularvalignment', [['', 'Middle (default)'], ['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']])}</Row>
        <Row label="Table width">{t.text('tabularwidth', 'e.g. 100col% (X columns fill it; empty: the text width)')}</Row>
        <Row label="Rotate">{t.sel('rotate', [['', 'No'], ['90', '90°'], ['-90', '−90°']])}</Row>
        <Row label="Booktabs style">{t.bool('booktabs')}</Row>
        <Row label="Long table">{t.bool('islongtable')} <span class="sub">(multi-page)</span>{table.islongtable === 'true' && t.sel('longtabularalignment', ['center', 'left', 'right'])}</Row>
      </>}
    </Dialog>
  );
}

/* ------------------------------------------------------------- math insert */
const DELIMS: [string, string][] = [['(', ')'], ['[', ']'], ['\\{', '\\}'], ['|', '|'], ['\\|', '\\|'], ['\\langle', '\\rangle'], ['\\lfloor', '\\rfloor'], ['\\lceil', '\\rceil'], ['.', '.']];
const DELIM_LABEL: Record<string, string> = { '(': '(', ')': ')', '[': '[', ']': ']', '\\{': '{', '\\}': '}', '|': '|', '\\|': '‖', '\\langle': '⟨', '\\rangle': '⟩', '\\lfloor': '⌊', '\\rfloor': '⌋', '\\lceil': '⌈', '\\rceil': '⌉', '.': '(none)' };
export function DelimiterDialog({ onInsert, onClose }: { onInsert: (latex: string) => void; onClose: () => void }) {
  const [left, setLeft] = useState('(');
  const [right, setRight] = useState(')');
  const [matched, setMatched] = useState(true);
  const [size, setSize] = useState('');
  const latex = size ? `${size}l${left} #0 ${size}r${right}` : `\\left${left} #0 \\right${right}`;
  const pickLeft = (l: string) => { setLeft(l); if (matched) setRight(DELIMS.find(d => d[0] === l)?.[1] ?? l); };
  return (
    <Dialog title="Math Delimiters" onClose={onClose} buttons={<button class="btn primary" onClick={() => { onInsert(latex); onClose(); }}>Insert</button>}>
      <Row label="Left"><div style="display:flex;gap:4px;flex-wrap:wrap">{DELIMS.map(d => <button key={d[0]} class={'small-btn' + (left === d[0] ? ' active' : '')} onClick={() => pickLeft(d[0])}>{DELIM_LABEL[d[0]]}</button>)}</div></Row>
      <Row label="Right"><div style="display:flex;gap:4px;flex-wrap:wrap">{DELIMS.map(d => <button key={d[1]} class={'small-btn' + (right === d[1] ? ' active' : '')} onClick={() => { setRight(d[1]); setMatched(false); }}>{DELIM_LABEL[d[1]]}</button>)}</div></Row>
      <Row label="Keep matched"><input type="checkbox" checked={matched} onChange={e => { setMatched((e.target as HTMLInputElement).checked); if ((e.target as HTMLInputElement).checked) setRight(DELIMS.find(d => d[0] === left)?.[1] ?? left); }} /></Row>
      <Row label="Size"><select value={size} onChange={e => setSize((e.target as HTMLSelectElement).value)}>{[['', 'Variable (\\left … \\right)'], ['\\big', 'big'], ['\\Big', 'Big'], ['\\bigg', 'bigg'], ['\\Bigg', 'Bigg']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Row>
      <div class="sub" style="color:#777;font-size:11px"><code>{latex.replace(' #0 ', ' … ')}</code></div>
    </Dialog>
  );
}

export function MatrixDialog({ onInsert, onClose }: { onInsert: (latex: string) => void; onClose: () => void }) {
  const [rows, setRows] = useState(2);
  const [cols, setCols] = useState(2);
  const [kind, setKind] = useState('pmatrix');
  const [halign, setHalign] = useState('c');
  const body = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => (r === 0 && c === 0 ? '#0' : '#?')).join(' & ')).join('\\\\ ');
  const latex = kind === 'array' ? `\\begin{array}{${halign.repeat(cols)}}${body}\\end{array}` : kind === 'cases' ? `\\begin{cases}${body}\\end{cases}` : `\\begin{${kind}}${body}\\end{${kind}}`;
  return (
    <Dialog title="Math Matrix" onClose={onClose} buttons={<button class="btn primary" onClick={() => { onInsert(latex); onClose(); }}>Insert</button>}>
      <Row label="Rows × columns"><input type="number" min={1} max={20} value={rows} onInput={e => setRows(Math.max(1, Number((e.target as HTMLInputElement).value) || 1))} style="width:4em" /> × <input type="number" min={1} max={20} value={cols} onInput={e => setCols(Math.max(1, Number((e.target as HTMLInputElement).value) || 1))} style="width:4em" /></Row>
      <Row label="Decoration"><select value={kind} onChange={e => setKind((e.target as HTMLSelectElement).value)}>{[['matrix', 'None'], ['pmatrix', '( ) parentheses'], ['bmatrix', '[ ] brackets'], ['Bmatrix', '{ } braces'], ['vmatrix', '| | bars'], ['Vmatrix', '‖ ‖ double bars'], ['cases', 'cases'], ['array', 'array (alignment below)']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Row>
      {kind === 'array' && <Row label="Horizontal alignment"><select value={halign} onChange={e => setHalign((e.target as HTMLSelectElement).value)}>{[['l', 'Left'], ['c', 'Center'], ['r', 'Right']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Row>}
      <div class="sub" style="color:#777;font-size:11px">Move between cells with Tab / arrow keys.</div>
    </Dialog>
  );
}

/* --------------------------------------------------------- inset settings */
export function InsetDialog({ node, onApply, onClose }: { node: PMNode; onApply: (attrs: Record<string, unknown>) => void; onClose: () => void }) {
  const type = node.type.name;
  const [params, setParams] = useState<string>(() => { try { return (JSON.parse(node.attrs.params ?? '[]') as string[]).join('\n'); } catch { return ''; } });
  const [arg, setArg] = useState(String(node.attrs.arg ?? node.attrs.cmd ?? ''));
  const apply = () => {
    const lines = params.split('\n').filter(l => l.trim() !== '');   // an empty textarea is no parameter line
    const attrs: Record<string, unknown> = { params: JSON.stringify(lines) };
    if (type === 'inset') attrs.arg = arg;
    if (type === 'command') attrs.cmd = arg;
    if (type === 'leaf') attrs.arg = arg;
    onApply(attrs); onClose();
  };
  const noteTypes = ['Note', 'Comment', 'Greyedout'];
  const floatParams = type === 'inset' && node.attrs.name === 'Float';
  const pm = paramMap(params.split('\n'));
  const setP = (k: string, v: string) => {
    const lines = params.split('\n').filter(l => l.trim());
    const i = lines.findIndex(l => l.replace(/^\t/, '').startsWith(k + ' '));
    if (i >= 0) lines[i] = `${k} ${v}`; else lines.push(`${k} ${v}`);
    setParams(lines.join('\n'));
  };
  return (
    <Dialog title={`${type === 'inset' ? node.attrs.name : type} settings`} onClose={onClose} buttons={<button class="btn primary" onClick={apply}>Apply</button>}>
      {type === 'inset' && node.attrs.name === 'Note' && <Row label="Note type"><select value={arg} onChange={e => setArg((e.target as HTMLSelectElement).value)}>{noteTypes.map(t => <option key={t} value={t}>{t}</option>)}</select></Row>}
      {type === 'inset' && node.attrs.name === 'Box' && <Row label="Box type"><select value={arg} onChange={e => setArg((e.target as HTMLSelectElement).value)}>{['Frameless', 'Boxed', 'Shadowbox', 'Doublebox', 'ovalbox', 'Ovalbox'].map(t => <option key={t} value={t}>{t}</option>)}</select></Row>}
      {type === 'inset' && (node.attrs.name === 'Flex' || node.attrs.name === 'Branch' || node.attrs.name === 'Argument') && <Row label={node.attrs.name}><input type="text" value={arg} onInput={e => setArg((e.target as HTMLInputElement).value)} /></Row>}
      {floatParams && <>
        <Row label="Float type"><select value={arg} onChange={e => setArg((e.target as HTMLSelectElement).value)}>{['figure', 'table', 'algorithm'].map(t => <option key={t} value={t}>{t}</option>)}</select></Row>
        <Row label="Placement"><select value={pm.get('placement') ?? 'document'} onChange={e => setP('placement', (e.target as HTMLSelectElement).value)}>{['document', 'H', 'h', 't', 'b', 'p', 'htbp', 'tbp'].map(t => <option key={t} value={t}>{t}</option>)}</select></Row>
        <Row label="Alignment"><select value={pm.get('alignment') ?? 'document'} onChange={e => setP('alignment', (e.target as HTMLSelectElement).value)}>{['document', 'left', 'center', 'right'].map(t => <option key={t} value={t}>{t}</option>)}</select></Row>
        <Row label="Wide (two columns)"><input type="checkbox" checked={pm.get('wide') === 'true'} onChange={e => setP('wide', String((e.target as HTMLInputElement).checked))} /></Row>
        <Row label="Sideways"><input type="checkbox" checked={pm.get('sideways') === 'true'} onChange={e => setP('sideways', String((e.target as HTMLInputElement).checked))} /></Row>
      </>}
      {type === 'command' && <Row label="Command"><input type="text" value={arg} onInput={e => setArg((e.target as HTMLInputElement).value)} /></Row>}
      <Row label="Parameters"><textarea value={params} onInput={e => setParams((e.target as HTMLTextAreaElement).value)} spellcheck={false} style="min-height:120px" /></Row>
      <div style="color:#777;font-size:11px">Parameters are stored exactly as LyX writes them (one <code>key value</code> per line).</div>
    </Dialog>
  );
}

export function commandParams(node: PMNode): Map<string, string> {
  try { return paramMap(JSON.parse(node.attrs.params || '[]')); } catch { return new Map(); }
}

/* ------------------------------------------------------------------ help */
/** the shortcut reference (Help ▸ Keyboard shortcuts, and searchable from the Help menu) */
export const HELP_ROWS: [string, string][] = [
    ['Ctrl+M / Ctrl+Shift+M', 'Inline / display formula (Alt+M n: numbered equation)'],
    ['Alt+M t a / t m / t g', 'Display formula: align / multline / gather'],
    ['Alt+M f, s, x, e, (, [', 'In math: fraction, root, subscript, superscript, delimiters'],
    ['Alt+M n', 'In math: toggle equation numbering'],
    ['Esc', 'Leave formula / inset'],
    ['Ctrl+0 … Ctrl+6', 'Heading level: Part, Chapter, Section, Subsection, Subsubsection, Paragraph, Subparagraph (LyX\u2019s Alt+P digits; in markdown Ctrl+2 … Ctrl+6 = Heading 1 … Heading 5)'],
    ['Ctrl+Alt+0 … Ctrl+Alt+6', 'The unnumbered heading (Part*, Chapter*, Section*, …)'],
    ['Alt+P s/1/2/3/4/i/e/d/q/t/a', 'Layout: Standard/Chapter/Section/Subsection/…/Itemize/Enumerate/Description/Quote/Title/Abstract'],
    ['Alt+P *2', 'Unnumbered section (Section*)'],
    ['- ␣, 1. ␣, # ␣ at a paragraph start', 'Bullet list, numbered list, heading (markdown-style, like Google Docs; Backspace puts the marker back)'],
    ['! ␣, !! ␣, !!! ␣ … at a paragraph start', 'Unnumbered headings, at the same levels as #, ##, ### …; Backspace restores the marker'],
    ['Alt+Shift+→ / ←', 'Increase / decrease list depth'],
    ['Tab / Shift+Tab', 'Table: next / previous cell; list: deeper / shallower; heading: one level down / up with its subsections; TeX code: a tab — the keyboard stays in the text'],
    ['Esc, then Tab', 'Leave the text for the toolbars and panes (Shift+Tab: backwards)'],
    ['Alt+↑ / ↓', 'Move paragraph up / down'],
    ['Alt+A l/r/c/j, i', 'Paragraph alignment; toggle indent'],
    ['Alt+S t/s/n/l/h', 'Font size tiny/small/normal/large/huge'],
    ['Ctrl+E, Ctrl+I, Ctrl+B, Ctrl+U', 'Emphasis, italic, bold, underline'],
    ['Ctrl+Shift+O, Ctrl+Shift+N', 'Strikeout, noun (small caps); typewriter: Edit ▸ Text style (give it a shortcut in the palette)'],
    ['Ctrl+Alt+D, Ctrl+\\', 'Reset font (clear formatting)'],
    ['Ctrl+K', 'Link: over the selected text, or change the link at the cursor — also inside formulas (an address pasted over selected text links it too)'],
    ['Ctrl+J', 'Ask or rewrite with AI (when switched on: Tools ▸ AI assistance)'],
    ['Ctrl+;', 'Emoji keyboard (Insert ▸ Emoji…): variants to the right, search by name, Make an emoji…'],
    ['Ctrl+L', 'TeX code (ERT); in a formula: start a \\command'],
    ['Ctrl+Alt+P', 'Paragraph settings'],
    ['Ctrl+Alt+F / Ctrl+Alt+M / Ctrl+Alt+Shift+N', 'Footnote / margin note / LyX note'],
    ['Ctrl+Alt+C', 'New comment thread'],
    ['Ctrl+Shift+C, Ctrl+Shift+I, Ctrl+Alt+L', 'Citation, cross-reference, label'],
    ['Ctrl+Shift+G, Ctrl+Alt+T', 'Graphics, table'],
    ['Ctrl+Alt+I, Ctrl+Alt+Shift+I', 'Open/close inset, inset settings'],
    ['Ctrl+Space, Ctrl+Enter', 'Protected space, line break'],
    ['Alt+- / Alt+Shift+-', 'Em dash — / en dash – (on a Mac ⌥⇧- stays the system’s em dash)'],
    ['Ctrl+A', 'Select inset content (again: whole document)'],
    ['Ctrl+S / Ctrl+R / Ctrl+F', 'Write the file now (everything is saved automatically anyway) / view PDF / find & replace'],
    ['Ctrl+Shift+E', 'Track changes'],
    ['Ctrl+Alt+O', 'Outline pane'],
    ['Ctrl+Alt+← / Ctrl+Alt+→', 'Back / forward through the places you were (after following a reference, the outline, a tab switch)'],
    ['Ctrl+Z / Ctrl+Y', 'Undo / redo (per user)'],
    ['Ctrl++ / Ctrl+-', 'Zoom the text (the interface keeps its size); reset: View ▸ Reset zoom'],
    ['Ctrl+Alt++ / Ctrl+Alt+-', 'Wider / narrower text column'],
    ['Ctrl+Alt+S', 'Source pane below the text'],
    ['Ctrl+Shift+P (or F1)', 'Command palette: search the menus and shortcuts, set your own shortcuts'],
    ['F5 / Shift+F5', 'Layout documents: present from the first / the current page (→ next step, ← back, B black, L laser, S presenter view, G every page, Esc end)'],
    ['V, T, R, E, L, A, B, P, N, C', 'Layout documents: select, text box, rectangle, ellipse, line, arrow, Bézier pen, pencil, nodes, crop'],
    ['Ctrl+G / Ctrl+Shift+G', 'Layout documents: group / ungroup the selected objects'],
    ['Ctrl+] / Ctrl+[', 'Layout documents: bring forward / send backward (with Shift: to the front / the back)'],
    ['Ctrl+D', 'Layout documents: duplicate the selected objects'],
    ['Arrows (Shift / Alt)', 'Layout documents: nudge the selection by 1 mm (10 mm / 0.1 mm)'],
];

/**
 * The keys of slides, posters and web pages (the canvas editor, deliverable/): its tools, objects,
 * slides and presenting — what Help ▸ Keyboard shortcuts shows while one is open (it listed the
 * documents' keys and the LaTeX layout documents' there: E was the ellipse, not the eraser).
 */
export const DECK_HELP_ROWS: [string, string][] = [
  ['V, T, R, O, L, A, B', 'Tools: select, text box (click: a label, drag: wrapping text), rectangle, ellipse, line, arrow, Bézier path'],
  ['P, E, S', 'Draw: pen, eraser, lasso (stroke after stroke until Esc)'],
  ['One finger held, the pen draws', 'Touch screens: a lasso instead of ink while a finger rests on the screen; lift the finger and the pen draws again'],
  ['N', 'Edit the points of the selected shape (a double click on a path does too)'],
  ['Double-click, Enter, or just type', 'Type in the selected text box or shape; Esc ends typing'],
  ['Esc', 'Back to the Select tool; out of a group, a level up; nothing selected'],
  ['Ctrl+B, Ctrl+I, Ctrl+U', 'While typing: bold, italic, underline'],
  ['Ctrl+K', 'While typing: link over the selected words — with shapes selected: combine their paths (Ctrl+Shift+K: break apart)'],
  ['Ctrl+;', 'While typing: the emoji keyboard (Insert ▸ Emoji…)'],
  ['Ctrl+M, Ctrl+Shift+M, $', 'While typing: a formula, a displayed formula ($ typed opens one too)'],
  ['Ctrl+Shift+C, Ctrl+Shift+I', 'While typing: citation, cross-reference'],
  ['Tab / Shift+Tab', 'While typing in a list: the item a level deeper / back'],
  ['Alt+↑ / ↓', 'While typing in a list: the item up / down'],
  ['Tab / Shift+Tab, arrows', 'In a table: the next / previous cell (Tab in the last cell adds a row); an arrow at a cell’s edge goes to the cell beside it'],
  ['Ctrl+Shift+. / Ctrl+Shift+,', 'Larger / smaller text'],
  ['Ctrl+Shift+L / E / R / J', 'Align the text left / centre / right / justified'],
  ['Ctrl+\\', 'Clear the text formatting'],
  ['Arrows (Shift)', 'Nudge the selection by 1 px (10 px)'],
  ['Shift+click, drag on nothing', 'Select one more; a box round several'],
  ['Ctrl+click', 'Select an object inside a group, or a part of a drawing'],
  ['Alt+drag', 'Drag a copy'],
  ['Shift while drawing or turning', 'Lines in 45° steps, rotation in 15° steps'],
  ['Ctrl+D, Delete', 'Duplicate, delete the selection'],
  ['Ctrl+A', 'Select everything on the slide'],
  ['Ctrl+G / Ctrl+Shift+G', 'Group / ungroup'],
  ['Ctrl+↑ / Ctrl+↓', 'Bring forward / send backward (with Shift: to the front / the back)'],
  ['Ctrl+L', 'Simplify the selected path'],
  ['Ctrl+Alt+M', 'Comment on the selection, the selected words or the slide'],
  ['Ctrl+M', 'New slide after this one, like it — after a title slide, Title and body (not while typing)'],
  ['Page Down / Page Up', 'Next / previous slide'],
  ['In the slide list: ↑ ↓, Home, End', 'After a click on a slide there: go from slide to slide'],
  ['In the slide list: Shift+click, Ctrl+click, Shift+↑ / ↓, Ctrl+A', 'Select several slides: a range, one more or one less, all of them (Esc: the slide shown alone)'],
  ['In the slide list: Enter', 'New slide after the slide shown (as Ctrl+M)'],
  ['In the slide list: Delete, Ctrl+D, Ctrl+↑ / ↓', 'Delete the selected slides, duplicate them, move them up / down (drag moves them too)'],
  ['In the slide list: Ctrl+C / Ctrl+X / Ctrl+V', 'Copy or cut the selected slides; paste them after the slide shown — in another deck too'],
  ['Slide sorter (View menu, ⊞ above the slides)', 'All slides in a grid: the slide list’s keys and drag; double-click or Enter opens a slide, Esc goes back'],
  ['Ctrl+F / Ctrl+H', 'Find on all slides and in the speaker notes / find and replace (Enter: next, Shift+Enter: previous)'],
  ['Ctrl+0, Ctrl+=, Ctrl+-', 'Fit the slide, zoom in, zoom out (Ctrl+wheel or a pinch zooms too)'],
  ['Ctrl+Z / Ctrl+Y', 'Undo / redo'],
  ['F5 / Shift+F5', 'Present from the start / from this slide'],
  ['→ Space click, ←', 'Presenting: on, back (through a slide’s steps first)'],
  ['Home / End, a number then Enter', 'Presenting: the first / last slide, that slide'],
  ['S, L, B or ., W or ,', 'Presenting: presenter view (timer, notes, next slide), laser pointer, black screen, white screen'],
  ['Ctrl+wheel or a pinch, 0', 'Presenting: zoom in, back to the whole slide'],
  ['G, − or a pinch out', 'Presenting: every slide on a grid (arrows and Enter, or a click, go to one; Esc back)'],
  ['Ctrl+Shift+P (or F1)', 'Command palette: search the menus and shortcuts'],
];

/** LyX's words in the documents' rows, and what the Modern interface calls the same things (its menus: documentMenus.ts `plain`) */
const MODERN_HELP_WORDS: [string, string][] = [
  [' (LyX\u2019s Alt+P digits; ', ' ('],
  ['Layout: Standard/', 'Paragraph style: Normal text/'],
  ['TeX code (ERT);', 'LaTeX code;'],
  ['margin note / LyX note', 'margin note / note (not printed)'],
];
/** the documents' rows as an interface names things: LyX's words in Classic (and VS Code), plain ones in Modern */
export function helpRows(modern: boolean): [string, string][] {
  if (!modern) return HELP_ROWS;
  return HELP_ROWS.map(([k, v]) => [k, MODERN_HELP_WORDS.reduce((t, [a, b]) => t.replace(a, b), v)]);
}

export function HelpDialog({ onClose, deck, modern = false }: { onClose: () => void; deck?: boolean; /** the Modern interface: plain words, not LyX's */ modern?: boolean }) {
  const rows = (r: [string, string][]) => <table class="help-table"><tbody>{r.map(([k, v]) => <tr key={k}><td>{formatShortcut(k)}</td><td>{v}</td></tr>)}</tbody></table>;
  if (deck) return <Dialog title="Keyboard shortcuts — slides, posters and web pages" onClose={onClose} wide>{rows(DECK_HELP_ROWS)}</Dialog>;
  return (
    <Dialog title={modern ? 'Keyboard shortcuts' : 'Keyboard shortcuts (LyX bindings)'} onClose={onClose} wide>
      {rows(helpRows(modern))}
    </Dialog>
  );
}

export function TexDialog({ tex, onClose }: { tex: string; onClose: () => void }) {
  return (
    <Dialog title="Generated LaTeX" onClose={onClose} wide buttons={<button class="btn" onClick={() => navigator.clipboard.writeText(tex)}>Copy</button>}>
      <textarea style="min-height:60vh;width:70vw" value={tex} readOnly spellcheck={false} />
    </Dialog>
  );
}

export function MacrosDialog({ meta, onClose }: { meta: DocMeta | null; onClose: () => void }) {
  return (
    <Dialog title="Math macros in this document" onClose={onClose} wide>
      <div class="list" style="max-height:60vh">
        {(meta?.macroList ?? []).map(m => <div key={m.name + m.source}><code>\{m.name}{m.args ? `[${m.args}]` : ''}</code> → <code>{m.display ? `${m.display}  (display of ${m.def})` : m.def}</code> <span class="sub">{m.source}</span></div>)}
        {!meta?.macroList.length && <div class="sub">No macros found.</div>}
      </div>
    </Dialog>
  );
}

/* ------------------------------------------------------------ child document
 *
 * Insert ▸ Child document… (and the Insert toolbar's matching button): a thesis/report built from
 * chapter files needs to pick an *existing* one or start a new one — a free-text file name guessed
 * wrong and silently landed the `\include` on an unrelated file (persona-p7 F1). "New child
 * document…" writes the file empty, so it opens as a bare fragment (no preamble — a non-empty
 * `\documentclass` document is rejected by the save validator, "Found 0 \begin{document}…",
 * persona-p7 F2) ready to `\include`/`\input` into this one.
 */
export function ChildDocDialog({ meta, project, docDir, onInsert, onClose }: {
  meta: DocMeta | null; project: string; docDir: string;
  onInsert: (filename: string, kind: 'include' | 'input') => void;
  onClose: () => void;
}) {
  const candidates = (meta?.files ?? []).filter(f => f.kind === 'doc' && f.path !== meta?.path);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<'include' | 'input'>('include');
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('chapter1.tex');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const list = candidates.filter(f => f.path.toLowerCase().includes(q.toLowerCase()));
  const pick = (path: string) => { onInsert(docRelPath(path, docDir), kind); onClose(); };
  const createNew = async () => {
    const rel = newName.trim().replace(/^\/+/, '');
    if (!rel) return;
    if (!/\.tex$/i.test(rel)) { setError('The file name must end in .tex'); return; }
    if (meta?.files.some(f => f.path === rel)) { setError('A file with that name already exists.'); return; }
    setBusy(true); setError('');
    try { await api.writeText(project, rel, ''); onInsert(docRelPath(rel, docDir), kind); onClose(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <Dialog title="Child Document" onClose={onClose}
      buttons={creating && <>
        <button type="button" class="btn" onClick={() => { setCreating(false); setError(''); }}>Back to the list</button>
        <button type="button" class="btn primary" disabled={busy || !newName.trim()} onClick={() => void createNew()}>Create and Insert</button>
      </>}>
      <Row label="Command">
        <select value={kind} onChange={e => setKind(e.currentTarget.value as 'include' | 'input')}>
          <option value="include">\include (its own page, like a chapter)</option>
          <option value="input">\input (inline, no page break)</option>
        </select>
      </Row>
      {!creating ? (
        <>
          <Row label="Filter"><input type="text" autofocus value={q} onInput={e => setQ(e.currentTarget.value)} placeholder="Search the project's documents" /></Row>
          <div class="list reference-list" role="group" aria-label="Project documents">
            {list.map(f => <button type="button" key={f.path} onClick={() => pick(f.path)}>{f.path}</button>)}
            {!list.length && <div class="sub">{candidates.length ? 'No match.' : "No other documents in this project yet."}</div>}
          </div>
          <button type="button" class="btn" onClick={() => setCreating(true)}>+ New child document…</button>
        </>
      ) : (
        <>
          <Row label="New file name"><input type="text" autofocus value={newName} onInput={e => setNewName(e.currentTarget.value)} onKeyDown={e => { if (e.key === 'Enter') void createNew(); }} /></Row>
          <div class="sub">Created empty: a bare fragment with no preamble of its own, ready to be {kind === 'include' ? 'included' : 'input'} here. Open it from the files panel to write its content.</div>
          {error && <div class="err" role="alert">{error}</div>}
        </>
      )}
    </Dialog>
  );
}

/* ------------------------------------------------------------- generic prompt / confirm / alert
 *
 * A themed, async replacement for the browser's native `window.prompt`/`confirm`/`alert`: same
 * shell as every other dialog (Dialog above), so Escape cancels, Enter accepts, focus is trapped
 * and returned, and the usage statistics record it as a "dialog" event like any other (Dialog's
 * own effect, keyed by `title`). One `<DialogHost/>` renders whichever request is pending; mounted
 * once by each shell (App.tsx's Workspace, the VS Code webview's EditorShell) since both can ask.
 */
type UiDialogRequest =
  | { id: number; kind: 'alert'; title: string; message: string; resolve: () => void }
  | { id: number; kind: 'confirm'; title: string; message: string; okLabel?: string; danger?: boolean; check?: { label: string; checked: boolean }; resolve: (ok: boolean, checked?: boolean) => void }
  | { id: number; kind: 'prompt'; title: string; message?: string; value: string; placeholder?: string; okLabel?: string; validate?: (v: string) => string | null; resolve: (v: string | null) => void };

let uiDialogSeq = 0;
let uiDialogRequest: UiDialogRequest | null = null;
const uiDialogListeners = new Set<() => void>();
function setUiDialogRequest(r: UiDialogRequest | null) { uiDialogRequest = r; uiDialogListeners.forEach(l => l()); }

/** A themed replacement for `window.alert`. Resolves once the user dismisses it. */
export function uiAlert(title: string, message: string): Promise<void> {
  return new Promise(resolve => setUiDialogRequest({ id: ++uiDialogSeq, kind: 'alert', title, message, resolve }));
}
/** A themed replacement for `window.confirm`. `danger` styles the primary button for a destructive action. */
export function uiConfirm(title: string, message: string, opts: { okLabel?: string; danger?: boolean } = {}): Promise<boolean> {
  return new Promise(resolve => setUiDialogRequest({ id: ++uiDialogSeq, kind: 'confirm', title, message, ...opts, resolve }));
}
/** `uiConfirm` with a checkbox under the message: what it was set to on OK, `null` on cancel. */
export function uiConfirmCheck(title: string, message: string, check: { label: string; checked: boolean }, opts: { okLabel?: string } = {}): Promise<boolean | null> {
  return new Promise(resolve => setUiDialogRequest({ id: ++uiDialogSeq, kind: 'confirm', title, message, check, ...opts, resolve: (ok, checked) => resolve(ok ? !!checked : null) }));
}
/**
 * A themed replacement for `window.prompt`. `value` is pre-filled and pre-selected; resolves with
 * `null` on cancel, like the native dialog. `validate` (if given) disables OK and shows its message
 * while the trimmed value fails it.
 */
export function uiPrompt(title: string, message: string | undefined, value = '', opts: { placeholder?: string; okLabel?: string; validate?: (v: string) => string | null } = {}): Promise<string | null> {
  return new Promise(resolve => setUiDialogRequest({ id: ++uiDialogSeq, kind: 'prompt', title, message, value, ...opts, resolve }));
}

/** Renders the pending `uiPrompt`/`uiConfirm`/`uiAlert` request, if any. Mount once per shell. */
export function DialogHost() {
  const [, bump] = useState(0);
  useEffect(() => {
    const l = () => bump(n => n + 1);
    uiDialogListeners.add(l);
    return () => { uiDialogListeners.delete(l); };
  }, []);
  return uiDialogRequest ? <UiDialogBody key={uiDialogRequest.id} req={uiDialogRequest} /> : null;
}

function UiDialogBody({ req }: { req: UiDialogRequest }) {
  const [value, setValue] = useState(req.kind === 'prompt' ? req.value : '');
  const [checked, setChecked] = useState(req.kind === 'confirm' && !!req.check?.checked);
  const inputRef = useRef<HTMLInputElement>(null);
  const trimmed = value.trim();
  const error = req.kind === 'prompt' ? req.validate?.(trimmed) ?? null : null;
  const finish = (result?: string | boolean) => {
    setUiDialogRequest(null);
    if (req.kind === 'alert') req.resolve();
    else if (req.kind === 'confirm') req.resolve(result === true, checked);
    else req.resolve(typeof result === 'string' ? result : null);
  };
  const cancel = () => finish(req.kind === 'prompt' ? undefined : false);
  if (req.kind === 'alert') {
    return (
      <Dialog title={req.title} onClose={() => finish()} buttons={<button class="btn primary" autofocus onClick={() => finish()}>OK</button>}>
        <p style="white-space:pre-wrap">{req.message}</p>
      </Dialog>
    );
  }
  if (req.kind === 'confirm') {
    return (
      <Dialog title={req.title} onClose={cancel} buttons={<button class={'btn primary' + (req.danger ? ' danger' : '')} autofocus onClick={() => finish(true)}>{req.okLabel ?? 'OK'}</button>}>
        <p style="white-space:pre-wrap">{req.message}</p>
        {req.check && <label class="row" data-ui-check><input type="checkbox" checked={checked} onChange={e => setChecked((e.target as HTMLInputElement).checked)} /> {req.check.label}</label>}
      </Dialog>
    );
  }
  return (
    <Dialog title={req.title} onClose={cancel} buttons={<button class="btn primary" disabled={!!error} onClick={() => finish(trimmed)}>{req.okLabel ?? 'OK'}</button>}>
      {req.message && <p style="white-space:pre-wrap">{req.message}</p>}
      <input ref={inputRef} type="text" autofocus value={value} placeholder={req.placeholder}
        onFocus={() => inputRef.current?.select()}
        onInput={e => setValue((e.target as HTMLInputElement).value)}
        onKeyDown={e => { if (e.key === 'Enter' && !error) { e.preventDefault(); finish(trimmed); } }} />
      {error && <div class="err" role="alert">{error}</div>}
    </Dialog>
  );
}

/* ------------------------------------------------------------- AI repair (merge editor) */
type AiRepairState =
  | { status: 'loading' }
  | { status: 'ready' | 'applying'; original: string; proposed: string }
  | { status: 'error'; message: string }
  | { status: 'applied' };

export function AiRepairDialog({ docId, onClose, onApplied }: { docId: string; onClose: () => void; onApplied: () => void }) {
  const [state, setState] = useState<AiRepairState>({ status: 'loading' });
  useEffect(() => {
    let cancelled = false;
    api.aiRepair(docId)
      .then(r => { if (!cancelled) setState({ status: 'ready', original: r.original, proposed: r.proposed }); })
      .catch(e => { if (!cancelled) setState({ status: 'error', message: String((e as Error).message ?? e) }); });
    return () => { cancelled = true; };
  }, [docId]);

  const apply = async () => {
    if (state.status !== 'ready') return;
    const { original, proposed } = state;
    setState({ status: 'applying', original, proposed });
    try { await api.applyAiRepair(docId, original, proposed); setState({ status: 'applied' }); onApplied(); }
    catch (e) { setState({ status: 'error', message: String((e as Error).message ?? e) }); }
  };

  const diff = state.status === 'ready' || state.status === 'applying' ? diffLines(state.original, state.proposed) : null;
  const changed = diff ? diff.some(l => l.type !== 'same') : false;

  return (
    <Dialog title="Escalate to AI — review the proposed repair" onClose={onClose} wide
      buttons={state.status === 'ready' && <button class="btn primary" disabled={!changed} onClick={apply}>Apply repaired version</button>}>
      {state.status === 'loading' && <div class="sub">Asking the AI model to propose a fix for this document's structural damage… this can take up to a minute.</div>}
      {state.status === 'error' && <div class="sub" style="color:var(--err,#b02020)">Could not get a repair: {state.message}</div>}
      {state.status === 'applying' && <div class="sub">Applying…</div>}
      {state.status === 'applied' && <div class="sub">Applied — the document has been updated. You can undo this from Versions if it isn't right.</div>}
      {diff && (changed ? (
        <div class="merge-diff">
          {diff.map((l, i) => (
            <div key={i} class={'merge-line merge-' + l.type}>
              <span class="merge-gutter">{l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}</span>
              <span class="merge-text">{l.text || ' '}</span>
            </div>
          ))}
        </div>
      ) : <div class="sub">The AI proposed no changes to the file content.</div>)}
    </Dialog>
  );
}

export { unquote };
