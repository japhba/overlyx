/**
 * Node views for leaf insets: graphics (rendered to PNG by the server), command insets
 * (label / ref / cite / href / include / bibtex / toc ...), and generic leaves.
 */
import type { Node as PMNode } from 'prosemirror-model';
import type { Decoration, EditorView, NodeView } from 'prosemirror-view';
import { paramMap, unquote, linkHasMath, linkShownText, linkTextParts, todayText } from '@overlyx/core';
import { isMarkdownDoc } from '../markdown';
import { getPrefs, subscribePrefs } from '../../prefs';
import { noteGraphicsVersion, subscribeProjectEvents, sameGraphicsFile } from '../../projectevents';
import { editorContext, figureCandidates, figureFile, figureUrl, onMetaChange, resolveDocPath, viewDocDir, viewDocId, viewProject } from '../context';
import { linkTooltip, LINK_CLICK } from '../links';
import { registerRef } from '../refpreview';
import { applyChangeAttrs } from '../plugins/changes';
import { classifyImage, type FigureKind } from '../figureinvert';
import { dropFigure, loadFigure, whenDark } from '../figureload';
import { editSvgFile } from '../svgEditorEvents';
import { canMakePlaceholder, draftOfFigure, finalOf, isFigureDraft } from '@overlyx/core';
import { drawDraft, showFigureVersion } from '../figuredraft';
import { figureMissing, makePlaceholder, placeholderTarget } from '../placeholder';
import { renderTitlePreview } from './title';
import { renderStaticInto } from '../lyxmath/field';
import { macroTableFor, mathViews } from '../lyxmath/macrotable';
import { referenceDisplay, type LabelTarget, type RefStyle } from '../refdisplay';
import { onUiMode, uiMode } from '../../app/uimode';

function params(node: PMNode): Map<string, string> {
  try { return paramMap(JSON.parse(node.attrs.params || '[]')); } catch { return new Map(); }
}

export class GraphicsView implements NodeView {
  dom: HTMLElement;
  img: HTMLImageElement;
  caption: HTMLElement;
  private unsubscribeEvents: (() => void) | null = null;
  private unsubscribePrefs: (() => void) | null = null;
  private unsubscribeMeta: (() => void) | null = null;
  /** what the loaded pixels look like (see figureinvert.ts); null until loaded / unreadable */
  private kind: FigureKind | null = null;

  constructor(private node: PMNode, private view: EditorView, private getPos: () => number | undefined) {
    this.dom = document.createElement('span');
    this.dom.className = 'lyx-graphics';
    this.dom.contentEditable = 'false';
    this.img = document.createElement('img');
    this.img.draggable = false;
    // the pixels are read back for the dark-theme classification: ask for CORS so a canvas copy is
    // allowed when the images come from another origin (the VS Code extension's local bridge)
    this.img.crossOrigin = 'anonymous';
    this.img.addEventListener('load', () => { this.showMissing(null); this.kind = null; this.applyInvert(); whenDark(this.img, () => { this.kind = classifyImage(this.img); this.applyInvert(); }); });
    this.img.addEventListener('error', () => void this.checkMissing());
    this.caption = document.createElement('span');
    this.caption.className = 'graphics-caption';
    // an SVG figure: ✎ over its corner (on hover) opens the drawing in the SVG editor, as a double-click does
    this.editBtn = document.createElement('button');
    this.editBtn.type = 'button';
    this.editBtn.className = 'gfx-edit';
    this.editBtn.textContent = '✎ Edit drawing';
    this.editBtn.title = 'Edit this SVG drawing — the layout editor\'s shapes, lines, pen, text and formulas in a pop-up (or double-click the figure)';
    this.editBtn.addEventListener('mousedown', ev => { ev.preventDefault(); ev.stopPropagation(); });
    this.editBtn.addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); this.editSvg(); });
    // Draft | Final (editor/figuredraft.ts): the sketch drawn in OverLyX, or the figure itself — the document names one
    this.versions = document.createElement('span');
    this.versions.className = 'gfx-versions';
    this.versions.setAttribute('role', 'group');
    this.versions.setAttribute('aria-label', 'Figure version');
    for (const v of ['draft', 'final'] as const) {
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.v = v; b.textContent = v === 'draft' ? 'Draft' : 'Final';
      b.addEventListener('mousedown', ev => { ev.preventDefault(); ev.stopPropagation(); });
      b.addEventListener('click', ev => {
        ev.preventDefault(); ev.stopPropagation();
        const pos = this.getPos();
        if (pos !== undefined) void showFigureVersion(this.view, pos, v);
      });
      this.versions.append(b);
    }
    // no file under the name yet (a plot still to be made): said in the figure's place, with a placeholder offered (editor/placeholder.ts)
    this.missing = document.createElement('span');
    this.missing.className = 'gfx-missing';
    this.missing.hidden = true;
    this.missingText = document.createElement('span');
    this.makeBtn = document.createElement('button');
    this.makeBtn.type = 'button';
    this.makeBtn.textContent = 'Make a placeholder';
    this.makeBtn.addEventListener('mousedown', ev => { ev.preventDefault(); ev.stopPropagation(); });
    this.makeBtn.addEventListener('click', ev => { ev.preventDefault(); ev.stopPropagation(); void this.placeholder(); });
    this.missing.append(this.missingText, this.makeBtn);
    this.dom.append(this.img, this.missing, this.caption, this.versions, this.editBtn);
    this.render();
    this.dom.addEventListener('dblclick', (ev) => { ev.preventDefault(); if (this.svgRel()) this.editSvg(); else editorContext.openInsetDialog?.(this.view, this.getPos()); });
    this.watchFile();
    window.addEventListener('ol:svg-saved', this.svgSaved);
    this.unsubscribePrefs = subscribePrefs(() => this.applyInvert());
    // the metadata names the \graphicspath folders the file may be in
    this.unsubscribeMeta = onMetaChange(() => this.render());
  }

  private editBtn: HTMLButtonElement;
  private versions: HTMLElement;
  private missing: HTMLElement;
  private missingText: HTMLElement;
  private makeBtn: HTMLButtonElement;
  private fileName(): string { return unquote(params(this.node).get('filename') ?? ''); }
  /** the picture did not load: is it that there is no file? */
  private async checkMissing() {
    const src = this.img.src, file = this.fileName(), project = viewProject(this.view) || editorContext.project;
    if (!project || !file) return;
    const missing = await figureMissing(project, file, viewDocDir(this.view));
    if (this.img.src === src) this.showMissing(missing ? file : null);
  }
  /** `file` has no file (null: it is there, or being loaded) */
  private showMissing(file: string | null) {
    this.dom.toggleAttribute('data-nofile', !!file);
    this.missing.hidden = !file;
    this.img.style.display = file ? 'none' : '';
    if (!file) return;
    const target = placeholderTarget(file, viewDocDir(this.view));
    this.missingText.textContent = `No file ${file} yet`;
    this.makeBtn.hidden = !canMakePlaceholder(target);
    this.makeBtn.title = `Make a placeholder figure at ${target} — a grey frame with the file's name, so the editor and the PDF show where the figure goes. The real figure saved there replaces it.`;
  }
  private async placeholder() {
    const file = this.fileName(), project = viewProject(this.view) || editorContext.project;
    if (!project || !file || !this.view.editable) return;
    this.makeBtn.disabled = true;
    const made = await makePlaceholder(project, placeholderTarget(file, viewDocDir(this.view)));
    this.makeBtn.disabled = false;
    if (made) { noteGraphicsVersion(project, placeholderTarget(file, viewDocDir(this.view)), Date.now()); this.render(); }
  }
  /** the figure's file when it is an SVG drawing (project-relative), else null */
  private svgRel(): string | null {
    const file = params(this.node).get('filename') ?? '';
    return /\.svg$/i.test(file) ? figureFile(unquote(file), viewDocDir(this.view)) : null;
  }
  /** a draft is drawn on (the pen in hand); a final SVG figure is only edited */
  private editSvg() {
    const rel = this.svgRel(), project = viewProject(this.view) || editorContext.project;
    if (!rel || !project) return;
    if (isFigureDraft(rel)) drawDraft(project, rel, !this.view.editable); else editSvgFile(project, rel, !this.view.editable);
  }

  private svgSaved = (event: Event) => {
    const target = (event as CustomEvent<{ project: string; path: string }>).detail;
    if (target.project === viewProject(this.view) && figureCandidates(params(this.node).get('filename') ?? '', viewDocDir(this.view)).includes(target.path)) {
      noteGraphicsVersion(target.project, target.path, Date.now()); this.render();
    }
  };

  /** the file was rewritten on disk (the server watches the project): reload it */
  private watchFile() {
    const project = viewProject(this.view) || editorContext.project;
    if (!project) return;
    this.unsubscribeEvents = subscribeProjectEvents(project, ev => {
      if (ev.kind !== 'graphics') return;
      const file = params(this.node).get('filename') ?? '';
      if (!file || !figureCandidates(file, viewDocDir(this.view)).some(c => sameGraphicsFile(ev.path, c))) return;
      this.render();   // (its address carries the new version: figureUrl)
    });
  }

  /** Smart inversion adapts line art on its white base to the dark theme. */
  private applyInvert() {
    this.dom.classList.toggle('smart-invert', this.kind === 'lineart' && getPrefs().invertFigures);
  }

  private render() {
    const p = params(this.node);
    const file = p.get('filename') ?? '';
    const project = viewProject(this.view) || editorContext.project;
    const width = p.get('width');
    const scale = p.get('scale');
    const lyxscale = p.get('lyxscale');
    this.img.alt = file;
    const svg = /\.svg$/i.test(file);
    const draft = isFigureDraft(unquote(file));
    this.img.title = `${file}${draft ? ' (the draft)' : ''}\nwidth: ${width ?? 'auto'}${scale ? `, scale ${scale}%` : ''} — ${draft ? 'double-click to draw on the draft, right-click for its final version, settings or to' : svg ? 'double-click to edit the drawing, right-click for its settings or to' : 'double-click for settings, right-click to'} export as PNG`;
    this.editBtn.hidden = !svg;
    this.editBtn.textContent = draft ? '✎ Draw' : '✎ Edit drawing';
    this.editBtn.title = draft
      ? 'Draw on this draft — the pen, shapes, text and formulas in a pop-up (or double-click the figure)'
      : 'Edit this SVG drawing — the layout editor\'s shapes, lines, pen, text and formulas in a pop-up (or double-click the figure)';
    this.renderVersions(unquote(file), draft);
    if (project && file) {
      const url = figureUrl(project, file, viewDocDir(this.view), 1600);
      if (this.img.dataset.src !== url) { this.img.dataset.src = url; loadFigure(this.img, url); this.showMissing(null); }
      this.caption.textContent = '';
    } else {
      this.showMissing(null);
      dropFigure(this.img);
      this.img.removeAttribute('src');
      delete this.img.dataset.src;
      this.img.style.display = 'none';
      this.caption.textContent = file ? `[graphics: ${file}]` : '[graphics: no file]';
    }
    // approximate LyX sizing: width in col%/text% -> percentage of the editor width; scale -> relative
    let cssWidth = '';
    if (width) {
      const m = /^([\d.]+)\s*(col%|text%|page%|line%|cm|mm|in|pt|em|ex|px|%)$/.exec(width.trim());
      if (m) {
        const v = parseFloat(m[1]);
        if (m[2].endsWith('%')) cssWidth = `${v}%`;
        else if (m[2] === 'cm') cssWidth = `${v}cm`; else if (m[2] === 'mm') cssWidth = `${v}mm`; else if (m[2] === 'in') cssWidth = `${v}in`; else if (m[2] === 'pt') cssWidth = `${v}pt`; else cssWidth = `${v}${m[2]}`;
      }
    } else if (scale) {
      cssWidth = '';
      this.img.style.transform = '';
    }
    this.img.style.width = cssWidth;
    this.img.style.maxWidth = '100%';
    const shrink = lyxscale ? Math.max(10, Math.min(100, Number(lyxscale))) : 100;
    if (!cssWidth && scale) this.img.style.width = `${Math.min(100, Number(scale))}%`;
    this.missing.style.width = this.img.style.width;
    this.dom.style.setProperty('--lyxscale', String(shrink / 100));
    const rot = p.get('rotateAngle');
    this.img.style.rotate = rot ? `${-Number(rot)}deg` : '';
    applyChangeAttrs(this.dom, this.node);
  }
  /** the switch: which version shows, and whether the other is there yet (the project's file list) */
  private renderVersions(file: string, draft: boolean) {
    this.dom.toggleAttribute('data-draft', draft);
    this.versions.hidden = !file;
    if (!file) return;
    const rel = figureFile(file, viewDocDir(this.view));
    const files = new Set((editorContext.meta?.files ?? []).map(f => f.path));
    const known = !!editorContext.meta?.files;
    const has = { draft: draft || files.has(draftOfFigure(rel)), final: !draft || !!finalOf(rel, files) };
    for (const b of this.versions.querySelectorAll<HTMLButtonElement>('button')) {
      const v = b.dataset.v as 'draft' | 'final', on = (v === 'draft') === draft;
      b.setAttribute('aria-pressed', String(on));
      b.toggleAttribute('data-missing', known && !has[v]);
      b.title = on
        ? (v === 'draft' ? `Showing the draft, ${rel} — drawn in OverLyX (the PDF shows it too)` : `Showing the final figure, ${rel}`)
        : v === 'draft'
          ? (known && !has.draft ? 'Draw a draft of this figure — a sketch kept beside it as ' + draftOfFigure(rel) : 'Show the draft instead (the PDF too)')
          : (known && !has.final ? 'No final figure yet — where it goes, or upload it' : 'Show the final figure instead (the PDF too)');
    }
  }
  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.render();
    return true;
  }
  selectNode() { this.dom.classList.add('ProseMirror-selectednode'); }
  deselectNode() { this.dom.classList.remove('ProseMirror-selectednode'); }
  ignoreMutation() { return true; }
  destroy() {
    dropFigure(this.img);
    window.removeEventListener('ol:svg-saved', this.svgSaved);
    this.unsubscribeEvents?.(); this.unsubscribeEvents = null;
    this.unsubscribePrefs?.(); this.unsubscribePrefs = null;
    this.unsubscribeMeta?.(); this.unsubscribeMeta = null;
  }
}

/** the citation views on screen: their author / year text comes from the metadata's bibliography and is redrawn when it is replaced (references: the labels of the other files) */
const citationViews = new Set<CommandView>();
onMetaChange(() => { for (const v of citationViews) v.refresh(); });

/** what the numbering plugin put on a reference: the targets of its labels in this document (plugins/numbering.ts `spec.olRef`) */
function refInfoOf(decorations: readonly Decoration[] | undefined): string | null {
  for (const d of decorations ?? []) { const r = (d.spec as { olRef?: string } | undefined)?.olRef; if (r !== undefined) return r; }
  return null;
}

const REF_LABEL: Record<string, string> = { ref: 'Ref', eqref: 'EqRef', pageref: 'Page', vref: 'vRef', vpageref: 'vPage', prettyref: 'Formatted', formatted: 'Formatted', nameref: 'Name', labelonly: 'Label' };

export class CommandView implements NodeView {
  dom: HTMLElement;
  /** a reference: what its labels name (null: no numbering here — the chip) */
  private refInfo: string | null;
  private unsubscribeUi: (() => void) | null = null;

  constructor(private node: PMNode, private view: EditorView, private getPos: () => number | undefined, decorations?: readonly Decoration[]) {
    this.dom = document.createElement('span');
    this.dom.contentEditable = 'false';
    this.refInfo = refInfoOf(decorations);
    this.render();
    citationViews.add(this);
    // a reference reads as its number in Modern and as LyX's chip in Classic
    if (node.attrs.cmd === 'ref') {
      this.unsubscribeUi = onUiMode(() => this.refresh());
      // (the hint over it shows what it points at)
      registerRef(this.dom, view, () => unquote(params(this.node).get('reference')).split(',').map(s => s.trim()).filter(Boolean));
    }
    this.dom.addEventListener('dblclick', (ev) => {
      ev.preventDefault();
      // a child document opens on double-click, not a dialog — on the browser's own dblclick, which counts
      // clicks by the system's timing: ProseMirror's handleDoubleClickOn needs both presses handled within
      // 500 ms, and a busy page (WebKit on a long paper: ~1 s after the first press) never got there
      if (this.node.attrs.cmd === 'include') { const id = this.includeTarget(); if (id) editorContext.openInTab?.(id); return; }
      editorContext.openInsetDialog?.(this.view, this.getPos());
    });
  }

  /** the child document an include inset names (`<project>/<path>`), as its link's href */
  private includeTarget(): string | null {
    const project = viewProject(this.view) || editorContext.project;
    const fn = unquote(params(this.node).get('filename'));
    return project && fn ? project + '/' + resolveDocPath(fn, viewDocDir(this.view)) : null;
  }

  private render() {
    const cmd = String(this.node.attrs.cmd);
    const p = params(this.node);
    const latexCmd = p.get('LatexCommand') ?? cmd;
    this.dom.className = `lyx-command lyx-command-${cmd}`;
    let text = '';
    let title = '';
    switch (cmd) {
      case 'label':
        text = unquote(p.get('name'));
        title = 'Label: ' + text + ' (double-click to edit)';
        this.dom.classList.add('lyx-button');
        break;
      case 'ref': {
        const target = unquote(p.get('reference'));
        text = `${REF_LABEL[latexCmd] ?? latexCmd}: ${target}`;
        title = `${LINK_CLICK} to go to ${target}\nCross-reference (${latexCmd}) — double-click to edit`;
        const shown = uiMode() === 'modern' ? this.shownReference() : null;
        if (shown) {
          // Modern: what the reader will see ("Figure 1", "(2)", "??" for a label nowhere), the label on hover
          text = shown.text || target;
          title = shown.missing ? `No label “${target}” — the PDF prints ?? here (double-click to choose another)`
            : `${LINK_CLICK} to go to ${shown.text}\nCross-reference to ${target}${shown.elsewhere.length ? ` (in ${[...new Set(shown.elsewhere.map(e => e.file))].join(', ')}; the number is in the PDF)` : ''} — double-click to edit`;
          this.dom.classList.add('ol-ref');
          if (shown.missing) this.dom.classList.add('ol-ref-missing');
          if ((shown.elsewhere.length || shown.uncertain) && !shown.missing) this.dom.classList.add('ol-ref-away');
          if (shown.uncertain && !shown.missing) title = `${LINK_CLICK} to go to ${shown.text}\nCross-reference to ${target}; its number continues the master document's count (see the PDF) — double-click to edit`;
        } else this.dom.classList.add('lyx-button');
        break;
      }
      case 'citation': {
        const keys = unquote(p.get('key')).split(',').map(k => k.trim()).filter(Boolean);
        const before = unquote(p.get('before')), after = unquote(p.get('after'));
        const bib = editorContext.meta?.bib;
        const labels = keys.map(k => {
          const e = bib?.find(b => b.key === k);
          return e ? `${e.author || k}${e.year ? ' ' + e.year : ''}` : k;
        });
        const ay = editorContext.meta?.citeEngineType === 'authoryear';
        text = ay ? `(${before ? before + ' ' : ''}${labels.join('; ')}${after ? ', ' + after : ''})` : `[${labels.join('; ')}${after ? ', ' + after : ''}]`;
        if (latexCmd === 'citet' || latexCmd === 'citealt') text = labels.join('; ') + (after ? ' (' + after + ')' : '');
        if (latexCmd === 'nocite') text = 'nocite: ' + keys.join(', ');
        title = `Citation (${latexCmd}): ${keys.join(', ')}`;
        this.dom.classList.add('lyx-cite');
        // (My library's hover card finds the papers by these: library/citehover.ts)
        this.dom.dataset.citeKeys = keys.join(',');
        break;
      }
      case 'href': {
        const name = unquote(p.get('name')), target = unquote(p.get('target')), type = unquote(p.get('type'));
        // (a LaTeX name shown as its words, its formulas typeset: `\href{…}{see $x^2$}`)
        text = name ? linkShownText(name, unquote(p.get('literal')) === 'true' && !isMarkdownDoc(viewDocId(this.view))) : target;
        title = linkTooltip(type && !target.startsWith(type) ? type + target : target, viewDocId(this.view));
        this.dom.classList.add('lyx-href');
        break;
      }
      case 'include': {
        const fn = unquote(p.get('filename'));
        text = `${latexCmd === 'input' ? 'Input' : latexCmd === 'include' ? 'Include' : latexCmd}: ${fn}`;
        title = `Child document: ${fn} — double-click or ${LINK_CLICK} to open`;
        this.dom.classList.add('lyx-button', 'lyx-include');
        break;
      }
      case 'bibtex': {
        const files = unquote(p.get('bibfiles'));
        // LyX's name in the Classic interface; plain words elsewhere (Modern, the VS Code editor)
        text = document.documentElement.dataset.ui === 'classic' ? `BibTeX Generated Bibliography (${files})`
          : `References (${files.split(',').map(f => f.trim()).filter(Boolean).map(f => (f.endsWith('.bib') ? f : f + '.bib')).join(', ')})`;
        title = 'The list of the works cited, from ' + (files || 'no .bib file yet') + ' — double-click for its settings';
        this.dom.classList.add('lyx-button', 'lyx-block-button');
        break;
      }
      case 'toc':
        text = latexCmd === 'tableofcontents' ? 'Table of Contents' : latexCmd === 'listoffigures' ? 'List of Figures' : latexCmd === 'listoftables' ? 'List of Tables' : latexCmd;
        this.dom.classList.add('lyx-button', 'lyx-block-button');
        break;
      case 'index_print': text = 'Index'; this.dom.classList.add('lyx-button', 'lyx-block-button'); break;
      case 'nomenclature': text = 'Nom: ' + unquote(p.get('symbol')); this.dom.classList.add('lyx-button'); break;
      case 'nomencl_print': text = 'Nomenclature'; this.dom.classList.add('lyx-button', 'lyx-block-button'); break;
      case 'bibitem': text = '[' + (unquote(p.get('label')) || unquote(p.get('key'))) + '] '; this.dom.classList.add('lyx-bibitem'); break;
      case 'line': text = '———'; this.dom.classList.add('lyx-line'); break;
      default:
        text = cmd;
        this.dom.classList.add('lyx-button');
    }
    const child = cmd === 'include' ? this.includeTarget() : null;
    if (child) {
      const a = document.createElement('a');
      a.href = '#/' + child;
      a.textContent = text;
      a.className = 'lyx-include-link';
      a.addEventListener('click', (ev) => { if (!ev.ctrlKey && !ev.metaKey && !ev.shiftKey) ev.preventDefault(); });
      this.dom.replaceChildren(a);
    } else if (cmd === 'href' && linkHasMath(text)) {
      // the words as text, each formula drawn as formulas are
      this.dom.replaceChildren(...linkTextParts(text).map(part => {
        if ('text' in part) return document.createTextNode(part.text);
        const m = document.createElement('span');
        m.className = 'lyx-href-math';
        renderStaticInto(m, '$' + part.math + '$', false, macroTableFor(this.view, this.getPos()).table, undefined, () => this.render());
        return m;
      }));
    } else this.dom.textContent = text;
    this.dom.title = title || cmd;
    applyChangeAttrs(this.dom, this.node);   // after the className reset above
  }
  /** what a reference prints, from the numbering's targets and the other files' labels (null: none known here) */
  private shownReference() {
    if (this.refInfo === null) return null;
    try {
      const info = JSON.parse(this.refInfo) as { t: Record<string, LabelTarget>; s: string };
      const meta = editorContext.meta;
      const mine = meta?.id === viewDocId(this.view);
      const own = mine ? meta.path : null;
      const elsewhere = (label: string) => meta?.labels?.find(l => l.name === label && l.file !== own)?.file ?? null;
      // a child document (an \input chapter): its counts continue its master's — the editor's own numbers would be wrong, the label stands in
      return referenceDisplay(JSON.parse(this.node.attrs.params || '[]'), info.t, JSON.parse(info.s) as RefStyle, elsewhere, mine && !!meta?.master);
    } catch { return null; }
  }
  update(node: PMNode, decorations?: readonly Decoration[]): boolean {
    if (node.type !== this.node.type) return false;
    // the same inset (ProseMirror also asks when only the decorations around it changed): its DOM stays —
    // drawn anew between the two clicks of a double-click, a child document's link was another element
    // under the second press, and Safari sent the dblclick to the paragraph instead
    const info = refInfoOf(decorations);
    const same = node.sameMarkup(this.node) && info === this.refInfo;
    this.node = node;
    this.refInfo = info;
    if (!same) this.refresh(true);
    return true;
  }
  /** redraw a citation from the current metadata (the bibliography may know its keys now), a reference from its numbers */
  refresh(always = false) {
    if (!always && this.node.attrs.cmd !== 'citation' && this.node.attrs.cmd !== 'ref') return;
    const selected = this.dom.classList.contains('ProseMirror-selectednode');
    this.render();
    if (selected) this.dom.classList.add('ProseMirror-selectednode');
  }
  selectNode() { this.dom.classList.add('ProseMirror-selectednode'); }
  deselectNode() { this.dom.classList.remove('ProseMirror-selectednode'); }
  ignoreMutation() { return true; }
  destroy() { citationViews.delete(this); this.unsubscribeUi?.(); }
}

/** Generic leaf (VSpace, Info, External, Separator, ...) rendered as a LyX button. */
export class LeafView implements NodeView {
  dom: HTMLElement;
  private unsubscribeMeta: (() => void) | null = null;
  constructor(private node: PMNode, private view: EditorView, private getPos: () => number | undefined) {
    this.dom = document.createElement('span');
    this.dom.contentEditable = 'false';
    this.render();
    if (node.attrs.name === 'Title') {
      this.unsubscribeMeta = onMetaChange(() => this.render());
      mathViews.add(this);
    }
    this.dom.addEventListener('dblclick', (ev) => { ev.preventDefault(); editorContext.openInsetDialog?.(this.view, this.getPos()); });
  }
  private render() {
    this.renderContent();
    applyChangeAttrs(this.dom, this.node);   // after the className reset in renderContent
  }
  private renderContent() {
    const name = String(this.node.attrs.name), arg = String(this.node.attrs.arg ?? '');
    this.dom.className = `lyx-leaf lyx-leaf-${name.toLowerCase()} lyx-button`;
    const p = params(this.node);
    let text = name + (arg ? ' ' + arg : '');
    if (name === 'Title') {
      try {
        const meta = editorContext.meta;
        const paragraphs = meta?.id === viewDocId(this.view) ? meta.titlePreview ?? [] : [];
        if (!paragraphs.length) { this.dom.textContent = 'Title block'; return; }
        this.dom.className = 'lyx-leaf lyx-title-preview';
        this.dom.title = 'Title block — edit the title, author and date in the document preamble';
        renderTitlePreview(this.dom, paragraphs, (el, latex, display) => renderStaticInto(el, latex, display, macroTableFor(this.view, this.getPos()).table));
        return;
      } catch { text = 'Title block'; }
    }
    else if (name === 'Date') {
      this.dom.className = 'lyx-leaf lyx-leaf-date';
      this.dom.textContent = todayText();
      this.dom.title = '\\today — current date';
      return;
    }
    else if (name === 'VSpace') { this.renderVSpace(arg, p.get('LatexCommand') === 'vskip'); return; }
    else if (name === 'Separator') { text = arg === 'plain' ? '' : '— separator —'; if (arg === 'plain') { this.dom.classList.remove('lyx-button'); this.dom.classList.add('lyx-separator-plain'); } }
    else if (name === 'Info') text = `Info: ${p.get('type') ?? ''} ${p.get('arg') ?? ''}`;
    else if (name === 'External') text = `External: ${unquote(p.get('filename'))}`;
    else if (name === 'line') text = 'Horizontal line';
    this.dom.textContent = text;
    this.dom.title = name + (arg ? ' ' + arg : '');
  }
  /** Vertical space the way LyX draws it: the actual gap, outward arrows joined by a line
   *  (flat bars for a fill, inward for negative space) and a small brown label. */
  private renderVSpace(arg: string, vskip = false) {
    const protect = arg.endsWith('*');
    const amount = protect ? arg.slice(0, -1) : arg;
    const gui: Record<string, string> = {
      defskip: 'Default skip', smallskip: 'Small skip', medskip: 'Medium skip', bigskip: 'Big skip',
      halfline: 'Half line height', fullline: 'Line height', vfill: 'Vertical fill',
    };
    const heights: Record<string, string> = {
      defskip: '6pt', smallskip: '3pt', medskip: '6pt', bigskip: '12pt',
      halfline: '0.6em', fullline: '1.2em', vfill: '12px',
    };
    const neg = amount.startsWith('-');
    const fixed = vskip ? amount.split(/\s*(?:plus|minus)\b/)[0].replace(/[ \t]/g, '') : amount;
    const cssLen = /^[-+]?[\d.]+(pt|mm|cm|in|px|em|ex)$/.test(fixed) ? fixed.replace(/^[-+]/, '') : null;
    this.dom.className = `lyx-leaf lyx-leaf-vspace lyx-vspace${amount === 'vfill' ? ' fill' : ''}${neg ? ' neg' : ''}`;
    this.dom.style.height = heights[amount] ?? cssLen ?? '12px';
    const label = (gui[amount] ?? amount) + (protect ? ', protected' : '');
    this.dom.replaceChildren();
    const glyph = document.createElement('span'); glyph.className = 'vs-glyph';
    for (const cls of ['vs-a top', 'vs-line', 'vs-a bot']) { const i = document.createElement('i'); i.className = cls; glyph.appendChild(i); }
    const lab = document.createElement('span'); lab.className = 'vs-label'; lab.textContent = `Vertical space (${label})`;
    this.dom.append(glyph, lab);
    this.dom.title = vskip ? `\\vskip ${amount}` : `\\vspace${protect ? '*' : ''}{${amount}}`;
  }
  update(node: PMNode): boolean { if (node.type !== this.node.type || node.attrs.name !== this.node.attrs.name) return false; this.node = node; this.render(); return true; }
  refreshMacros() { if (this.node.attrs.name === 'Title') this.render(); }
  markStale() { this.refreshMacros(); }
  ignoreMutation() { return true; }
  destroy() { this.unsubscribeMeta?.(); mathViews.delete(this); }
}
