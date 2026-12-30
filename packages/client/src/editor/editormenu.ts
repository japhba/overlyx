/**
 * Right-click menu of the text editor, laid out like Google Docs': context-sensitive entries for
 * cross-references, labels, citations, hyperlinks, child documents, graphics, insets and tracked
 * changes, then Cut / Copy / Paste / Paste without formatting / Delete, Comment and Insert link
 * (⌘K), Ask agent about this (where the shell has an Agent panel), the format options, Clear
 * formatting, and OverLyX's insert / structure commands.
 */
import type { EditorView } from 'prosemirror-view';
import { NodeSelection, TextSelection, type Command } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { paramMap, unquote } from '@overlyx/core';
import type { MenuItem } from './contextmenu';
import { editorContext, viewDocDir, viewProject, viewDocId } from './context';
import { clipboardMenuItems, selectionCovers, MOD } from './clipmenu';
import * as C from './commands';
import { tableToolbarState, setColumnWidth, setTableColumnWidths } from './tablecommands';
import { fixTableColumnWidths } from './tablefit';
import { isMarkdownDoc } from './markdown';
import { TABLE_WIDTHS, type ColumnWidthChoice } from '../app/Toolbar';
import { changeAt, resolveChange, changeAuthorName } from './plugins/changes';
import { fileUrl } from '../api';
import { STANDARD_LAYOUTS, sectionLevel } from './layouts';
import { figureFile, figureUrl } from './context';
import { getPrefs, setPref } from '../prefs';
import { effectiveShortcut } from '../app/keybindings';
import { aiPromptLabel, openRewrite, rewriteEnabled, REWRITE_KEY } from './ai/rewrite';
import { followJump } from '../app/jumpback';
import { openLinkBox, openLink, hrefOf, unlinkText, LINK_KEY } from './links';
import { editSvgFile } from './svgEditorEvents';
import { insertDraftFigure, showAllFigures, figureMenuAt } from './figuredraft';
import { isFigureDraft } from '@overlyx/core';
import { addToDictionary, ignoreWord } from './spell/plugin';
import { foldMenuItems, sectionFoldState, foldedCount, itemFoldMenuItems, itemFoldState, foldedItemCount } from './plugins/fold';
import { labelIn, placeLinkItems } from './permalink';
import { emojiMenuItems } from './emoji/emojimenu';
import { openEmojiKeyboard } from './emoji/open';

const REF_TYPES: [string, string][] = [
  ['ref', '<reference>'], ['eqref', '(<reference>)'], ['pageref', '<page>'], ['vref', '<reference> on page <page>'],
  ['vpageref', 'on page <page>'], ['formatted', 'Formatted reference'], ['nameref', 'Textual reference'], ['labelonly', 'Label only'],
];

function params(node: PMNode): Map<string, string> {
  try { return paramMap(JSON.parse(node.attrs.params || '[]')); } catch { return new Map(); }
}

function setParam(view: EditorView, pos: number, node: PMNode, key: string, value: string): void {
  const lines: string[] = JSON.parse(node.attrs.params || '[]');
  const idx = lines.findIndex(l => l.replace(/^\t/, '').startsWith(key + ' '));
  const line = `${key} ${value}`;
  if (idx >= 0) lines[idx] = line; else lines.splice(Math.max(0, lines.length - 1), 0, line);
  view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, params: JSON.stringify(lines) }));
}

const isMac = /Mac/.test(navigator.platform);

export function editorContextMenu(view: EditorView, ev: MouseEvent, spelling?: { word: string; from: number; to: number; suggestions: string[] }): MenuItem[] {
  const state = view.state;
  const coords = view.posAtCoords({ left: ev.clientX, top: ev.clientY });
  let target: { node: PMNode; pos: number } | null = null;
  if (coords) {
    if (coords.inside >= 0) {
      const n = state.doc.nodeAt(coords.inside);
      if (n && n.isInline && !n.isText) target = { node: n, pos: coords.inside };
    }
    const sel = state.selection;
    if (target) {
      // a formula / inset that lies inside the selection (an equation selected whole, text dragged across
      // one): the menu acts on that selection — otherwise the node under the pointer is selected
      if (!selectionCovers(sel, target.pos, target.node.nodeSize)) view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, target.pos)));
    } else if (sel.empty || coords.pos < sel.from || coords.pos > sel.to) {
      try { view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(coords.pos)))); } catch { /* ignore */ }
    }
  }
  const items: MenuItem[] = [];
  const run = (cmd: Command) => () => { cmd(view.state, view.dispatch, view); view.focus(); };
  if (spelling) {
    const { word, from, to, suggestions } = spelling;
    items.push({ label: `“${word}” is not in the dictionary`, info: true });
    if (suggestions.length) items.push(...suggestions.map(s => ({ label: s, action: () => { view.dispatch(view.state.tr.insertText(s, from, to)); view.focus(); } })));
    else items.push({ label: 'No suggestions', disabled: true });
    items.push(
      { label: `Add “${word}” to the dictionary`, action: () => addToDictionary(word) },
      { label: `Ignore “${word}” for now`, action: () => ignoreWord(word) },
      { sep: true },
    );
  }
  const dialog = (name: string, arg?: unknown) => () => editorContext.openDialog?.(name, arg);
  const project = viewProject(view), docDir = viewDocDir(view);
  // an emoji under the pointer or in the selection: it in each emoji font (emoji/emojimenu.ts)
  if (!target) items.push(...emojiMenuItems(view, coords ? coords.pos : null));

  if (target) {
    const { node, pos } = target;
    const p = params(node);
    if (node.type.name === 'command') {
      const cmd = String(node.attrs.cmd);
      if (cmd === 'ref') {
        const name = unquote(p.get('reference'));
        const cur = p.get('LatexCommand') ?? 'ref';
        items.push(
          { label: `Cross-reference to “${name}”`, info: true },
          { label: 'Go to label', icon: 'ref', shortcut: MOD + '+click', action: () => { const label = name.split(',')[0].trim(); followJump(view, pos, `the reference to ${label}`, () => editorContext.gotoLabel?.(label, view)); } },
          { label: 'Edit cross-reference…', icon: 'edit', shortcut: 'double-click', action: dialog('ref', { pos, node }) },
          { label: 'Reference format', icon: 'format', sub: REF_TYPES.map(([k, l]) => ({ label: l, checked: cur === k, action: () => setParam(view, pos, node, 'LatexCommand', k) })) },
          { label: 'Copy label name', icon: 'copy', action: () => { void navigator.clipboard?.writeText(name); } },
          { sep: true },
        );
      } else if (cmd === 'label') {
        const name = unquote(p.get('name'));
        items.push(
          { label: `Label “${name}”`, info: true },
          { label: 'Edit label…', icon: 'edit', action: () => editorContext.openDialog?.('label', { pos }) },
          { label: 'Insert cross-reference to this label…', icon: 'ref', action: dialog('ref', { prefill: name }) },
          { label: 'Copy label name', icon: 'copy', action: () => { void navigator.clipboard?.writeText(name); } },
          { sep: true },
        );
      } else if (cmd === 'citation') {
        const keys = unquote(p.get('key'));
        items.push(
          { label: `Citation ${keys}`, info: true },
          { label: 'Edit citation…', icon: 'edit', shortcut: 'double-click', action: dialog('cite', { pos, node }) },
          { label: 'Copy BibTeX key(s)', icon: 'copy', action: () => { void navigator.clipboard?.writeText(keys); } },
          { sep: true },
        );
      } else if (cmd === 'href') {
        const { url } = hrefOf(node);
        items.push(
          { label: url, info: true },
          { label: 'Open link', icon: 'open', shortcut: MOD + '+click', action: () => openLink(url) },
          { label: 'Edit link…', icon: 'edit', shortcut: LINK_KEY, action: () => openLinkBox(view) },
          { label: 'Copy link', icon: 'copy', action: () => { void navigator.clipboard?.writeText(url); } },
          { label: 'Remove link', icon: 'unlink', action: () => unlinkText(view, pos) },
          { sep: true },
        );
      } else if (cmd === 'include') {
        const id = C.includeTarget(node, project, docDir);
        if (id) {
          items.push(
            { label: `Child document ${id.split('/').pop()}`, info: true },
            { label: 'Open', icon: 'open', shortcut: MOD + '+click', action: () => editorContext.openInTab?.(id) },
            { label: editorContext.separateDocument?.label ?? 'Open in new browser tab', icon: 'open', action: () => editorContext.separateDocument ? editorContext.separateDocument.open(id) : window.open('#/' + id, '_blank') },
            { label: 'Show master and child documents in one view', checked: editorContext.combined, action: () => editorContext.ui?.toggleCombined?.() },
            { sep: true },
          );
        }
      } else {
        items.push({ label: 'Settings…', icon: 'settings', action: dialog('inset', pos) }, { sep: true });
      }
    } else if (node.type.name === 'graphics') {
      const file = p.get('filename') ?? '';
      const rel = figureFile(file, docDir);
      const draft = isFigureDraft(unquote(file));
      const ro = !view.editable;
      items.push(
        { label: `${draft ? 'Draft' : 'Graphics'} ${file}`, info: true },
        // its two versions (figuredraft.ts): the sketch drawn in OverLyX, the figure itself — the document (and PDF) shows one
        ...figureMenuAt(view, pos),
        ...(!draft && /\.svg$/i.test(rel) ? [{ label: 'Edit the figure (SVG)…', icon: 'edit' as const, shortcut: 'double-click', action: () => editSvgFile(project, rel, ro) }] : []),
        { label: 'All figures of this document', disabled: ro, sub: [
          { label: 'Show the drafts', action: () => void showAllFigures(view, 'draft') },
          { label: 'Show the final figures', action: () => void showAllFigures(view, 'final') },
        ] },
        { sep: true },
        { label: 'Graphics settings…', icon: 'image', ...(/\.svg$/i.test(rel) ? {} : { shortcut: 'double-click' }), action: dialog('inset', pos) },
        { label: 'Open original in new browser tab', icon: 'open', action: () => window.open(fileUrl(project, rel), '_blank') },
        { label: 'Export as PNG…', icon: 'image', action: () => window.open(figureUrl(project, file, docDir, 2400) + '&download=1', '_blank') },
        { sep: true },
      );
    } else if (node.type.name === 'math_inline' || node.type.name === 'math_display') {
      // a right-click on a formula's row outside the field (its margins, a static rendering): the formula's own
      // entries (nodeviews/math.ts — numbering, label, environment, conversion), Cut / Copy / Paste follow below
      const nv = (view.nodeDOM(pos) as any)?.pmViewDesc?.spec as { formulaMenu?: () => MenuItem[] } | undefined;
      if (nv?.formulaMenu) items.push(...nv.formulaMenu(), { sep: true });
    } else if (node.type.name === 'macro') {
      items.push({ label: 'Math macro definition', info: true }, { label: 'Delete macro definition', icon: 'delete', action: () => { view.dispatch(view.state.tr.delete(pos, pos + node.nodeSize)); } }, { sep: true });
    } else if (node.type.name === 'inset') {
      pushInsetItems(view, node, pos, items);
    } else if (node.type.name === 'table') {
      items.push({ label: 'Table', info: true }, { label: 'Table settings…', icon: 'table', action: dialog('inset', pos) }, { sep: true });
    }
  }
  // enclosing inset (when not clicked on an inset itself)
  if (!target || target.node.type.name !== 'inset') {
    const parent = C.selectionParentInset(view.state);
    if (parent) pushInsetItems(view, parent.node, parent.pos, items);
  }
  // tracked change under the cursor
  const change = changeAt(view.state, view.state.selection.from);
  if (change) {
    const author = changeAuthorName(change.author);
    const when = change.time ? new Date(change.time * 1000).toLocaleString() : '';
    items.push(
      { label: `${change.type === 'deleted' ? 'Deleted' : 'Inserted'} by ${author}${when ? ' on ' + when : ''}`, info: true },
      { label: 'Accept change', icon: 'spell', action: run(resolveChange(change, true)) },
      { label: 'Reject change', icon: 'delete', action: run(resolveChange(change, false)) },
      { sep: true },
    );
  }
  // Google Docs' order: the clipboard, comment and link, the format options, then OverLyX's own commands
  const hasSel = !view.state.selection.empty;
  const prefs = getPrefs();
  const onLink = target?.node.type.name === 'command' && target.node.attrs.cmd === 'href';
  const formulaSelected = view.state.selection instanceof NodeSelection && /^math_/.test(view.state.selection.node.type.name);
  items.push(
    ...clipboardMenuItems(view),
    { sep: true },
    { label: 'Comment', icon: 'comment', shortcut: MOD + '+Alt+C', action: run(C.insertComment) },
    ...(onLink ? [] : [{ label: 'Insert link', icon: 'link', shortcut: LINK_KEY, action: () => openLinkBox(view) } as MenuItem]),
    // a figure whose draft is drawn at once (figuredraft.ts): the final figure goes beside it later
    ...(view.editable ? [{ label: 'Insert figure', icon: 'image', action: () => void insertDraftFigure(view) } as MenuItem] : []),
    ...placeLinkMenu(view, target),
    ...(rewriteEnabled() ? [{ label: aiPromptLabel(hasSel), icon: 'ai', shortcut: REWRITE_KEY, action: () => openRewrite(view) } as MenuItem] : []),
    ...(editorContext.askAgent ? [{ label: hasSel ? 'Ask agent about this…' : 'Ask agent…', icon: 'ai', action: () => editorContext.askAgent?.() } as MenuItem] : []),
    ...(hasSel && !formulaSelected ? [{ label: 'Turn into a formula', icon: 'formula', shortcut: MOD + '+M', action: () => C.insertMath(false)(view) } as MenuItem] : []),
    { sep: true },
  );
  const layouts = (editorContext.meta?.layouts?.length ? editorContext.meta.layouts : STANDARD_LAYOUTS).slice(0, 40);
  const cur = C.currentParagraph(view.state);
  const marks = view.state.selection.empty ? (view.state.storedMarks ?? view.state.selection.$from.marks()) : (view.state.selection.$from.nodeAfter?.marks ?? view.state.selection.$from.marks());
  const on = (name: string, value: string) => marks.some(m => m.type.name === name && m.attrs.value === value);
  const align = cur?.node.attrs.align ?? null;
  items.push(
    { label: 'Format options', icon: 'format', sub: [
      { label: 'Bold', shortcut: MOD + '+B', checked: on('series', 'bold'), action: run(C.fontCommands.bold) },
      { label: 'Italic', shortcut: MOD + '+I', checked: on('shape', 'italic'), action: run(C.fontCommands.italic) },
      { label: 'Underline', shortcut: MOD + '+U', checked: on('bar', 'under'), action: run(C.fontCommands.underline) },
      { label: 'Strikeout', shortcut: MOD + '+Shift+O', checked: on('strikeout', 'on'), action: run(C.fontCommands.strikeout) },
      { label: 'Emphasized', shortcut: MOD + '+E', checked: on('emph', 'on'), action: run(C.fontCommands.emph) },
      { label: 'Small caps', shortcut: MOD + '+Shift+N', checked: on('noun', 'on'), action: run(C.fontCommands.noun) },
      { label: 'Typewriter', checked: on('family', 'typewriter'), action: run(C.fontCommands.typewriter) },
      { sep: true },
      { label: 'Align left', checked: align === 'left', action: run(C.setParagraphAttrs({ align: 'left' })) },
      { label: 'Align center', checked: align === 'center', action: run(C.setParagraphAttrs({ align: 'center' })) },
      { label: 'Align right', checked: align === 'right', action: run(C.setParagraphAttrs({ align: 'right' })) },
      { label: 'Justified', checked: align === 'block', action: run(C.setParagraphAttrs({ align: 'block' })) },
      { label: 'Default alignment', checked: !align, action: run(C.setParagraphAttrs({ align: null })) },
      { sep: true },
      { label: 'Increase indent (depth)', shortcut: 'Alt+Shift+→', action: run(C.changeDepth(1)) },
      { label: 'Decrease indent (depth)', shortcut: 'Alt+Shift+←', action: run(C.changeDepth(-1)) },
      { sep: true },
      { label: 'Paragraph settings…', shortcut: MOD + '+Alt+P', action: () => editorContext.openDialog?.('paragraph') },
    ] },
    { label: 'Paragraph style', icon: 'layout', sub: layouts.map(l => ({ label: l.name, checked: cur?.node.attrs.layout === l.name, action: run(C.setLayout(l.name)) })) },
    { label: 'Clear formatting', icon: 'clearFormat', shortcut: MOD + '+\\', action: run(C.fontDefault) },
    { sep: true },
    { label: 'Insert', icon: 'insert', sub: [
      { label: 'Inline formula', shortcut: MOD + '+M', action: () => C.insertMath(false)(view) },
      { label: 'Display formula', shortcut: MOD + '+Shift+M', action: () => C.insertMath(true)(view) },
      { label: 'Numbered equation', action: () => C.insertMath(true, 'equation')(view) },
      { sep: true },
      { label: 'Link…', shortcut: LINK_KEY, action: () => openLinkBox(view) },
      { label: 'Emoji…', shortcut: MOD + '+;', action: () => openEmojiKeyboard(view) },
      { label: 'Footnote', action: run(C.insertFootnote) },
      { label: 'LyX note', action: run(C.insertNote('Note')) },
      { label: 'Comment thread', action: run(C.insertComment) },
      { sep: true },
      { label: 'Label…', action: dialog('label') },
      { label: 'Cross-reference…', action: dialog('ref') },
      { label: 'Citation…', action: dialog('cite') },
      { label: 'Graphics…', action: dialog('graphics') },
      { label: 'Table…', action: dialog('table') },
      { label: 'TeX code (ERT)', action: run(C.insertERT) },
    ] },
    ...sectionItems(view),
    ...listFoldItems(view),
    ...(C.tableContext(view.state) ? tableItems(view, run) : []),
    { label: 'Track changes', icon: 'track', sub: [
      { label: 'Track changes', checked: editorContext.trackChanges, action: () => editorContext.ui?.toggleTrackChanges() },
      { label: 'Accept all changes', action: () => editorContext.ui?.acceptAll?.() },
      { label: 'Reject all changes', action: () => editorContext.ui?.rejectAll?.() },
    ] },
    { sep: true },
    { label: 'Spell checking', checked: prefs.spellcheck, action: () => setPref('spellcheck', !prefs.spellcheck) },
    { label: 'Autocorrect typos', checked: prefs.autoCorrect, action: () => setPref('autoCorrect', !prefs.autoCorrect) },
    { label: (isMac ? '⇧' : 'Shift+') + 'right-click: the browser menu', info: true },
  );
  return items;
}

/**
 * "Copy link to this paragraph" — to the picture or table right-clicked, the selected text, else the
 * paragraph (editor/permalink.ts): by its label where it carries one (a heading's, the float a picture
 * or table is in), else by a quote of it. A formula's entry is among its own (nodeviews/math.ts).
 */
function placeLinkMenu(view: EditorView, target: { node: PMNode; pos: number } | null): MenuItem[] {
  const { doc, selection: sel } = view.state;
  const kind = target?.node.type.name ?? '';
  const OBJECTS: Record<string, string> = { math_inline: 'formula', math_display: 'formula', graphics: 'picture', table: 'table' };
  if (target && OBJECTS[kind] && !(sel.from < target.pos || sel.to > target.pos + target.node.nodeSize)) {
    if (OBJECTS[kind] === 'formula') return [];
    const { node, pos } = target;
    return placeLinkItems(view, 'this ' + OBJECTS[kind], () => {
      // its float: the caption's label
      const $p = doc.resolve(pos);
      let label: string | null = null;
      for (let d = $p.depth; !label && d > 0; d--) if ($p.node(d).type.name === 'inset') label = labelIn($p.node(d));
      return { from: pos, to: pos + node.nodeSize, label };
    });
  }
  if (!sel.empty) return placeLinkItems(view, 'the selected text', () => ({ from: sel.from, to: sel.to, label: null }));
  const par = sel.$from.parent;
  if (!par.isTextblock || !par.content.size) return [];
  return placeLinkItems(view, sectionLevel(String(par.attrs.layout ?? '')) !== null ? 'this heading' : 'this paragraph', () => ({ from: sel.$from.start(), to: sel.$from.end(), label: labelIn(par) }));
}

/**
 * in a table: wrapping the column's text on and off (an X column, or back to l / c / r), the whole
 * table's column widths (Word's AutoFit; not in markdown, whose tables have none), the settings
 */
function tableItems(view: EditorView, run: (cmd: Command) => () => void): MenuItem[] {
  const st = tableToolbarState(view.state);
  const wraps = st.colWidth === 'variable' || st.colWidth === 'fixed';
  const fit = (kind: ColumnWidthChoice) => () => { if (kind === 'fixed') fixTableColumnWidths(view); else setTableColumnWidths(kind)(view.state, view.dispatch, view); view.focus(); };
  return [
    ...(st.colWidth === 'special' || (st.multicolumnWidth && !wraps) ? [] : [{ label: 'Wrap text in this column', checked: wraps, action: run(setColumnWidth(wraps ? 'natural' : 'variable')) }]),
    ...(st.tableWidth === null || isMarkdownDoc(viewDocId(view)) ? [] : [{ label: 'Column widths', icon: 'table' as const, sub: TABLE_WIDTHS.map(([k, name]) => ({ label: name, checked: st.tableWidth === k, action: fit(k) })) }]),
    { label: 'Table settings…', icon: 'table', action: () => editorContext.openDialog?.('tablesettings') },
  ];
}

function pushInsetItems(view: EditorView, node: PMNode, pos: number, items: MenuItem[]): void {
  const name = String(node.attrs.name), arg = String(node.attrs.arg ?? '');
  const nv = (view.nodeDOM(pos) as any)?.pmViewDesc?.spec as { toggle?: () => void; reply?: () => void; toggleResolved?: () => void } | undefined;
  const isComment = name === 'Note' && arg === 'Comment';
  items.push({ label: `${name}${arg ? ' ' + arg : ''} inset`, info: true });
  if (isComment && nv?.reply) items.push({ label: 'Reply to comment', icon: 'comment', action: () => nv.reply!() }, { label: 'Resolve / reopen thread', icon: 'spell', action: () => nv.toggleResolved!() });
  items.push(
    { label: node.attrs.status === 'collapsed' ? 'Open inset' : 'Close inset', icon: 'inset', shortcut: effectiveShortcut('Edit ▸ Open/close inset', 'Ctrl+Alt+I'), action: () => { if (nv?.toggle) nv.toggle(); else C.toggleInset(view.state, view.dispatch); } },
    // (Edit ▸ Inset settings…'s key — it showed Ctrl+Alt+I, Open/close inset's, above it too)
    { label: 'Inset settings…', icon: 'settings', shortcut: effectiveShortcut('Edit ▸ Inset settings…', 'Ctrl+Alt+Shift+I'), action: () => editorContext.openInsetDialog?.(view, pos) },
    { label: 'Dissolve inset', icon: 'clearFormat', action: () => { C.dissolveInset(pos)(view.state, view.dispatch); view.focus(); } },
    { sep: true },
  );
}

/** List folding in the right-click menu (editor/plugins/fold.ts): this item's sub-items, all list items. */
function listFoldItems(view: EditorView): MenuItem[] {
  if (!itemFoldState(view.state) && !foldedItemCount(view.state)) return [];
  return [{ label: 'List items', icon: 'layout', sub: itemFoldMenuItems(view, view.state.selection.head) }];
}

/** Section folding in the right-click menu (editor/plugins/fold.ts): this section, all of its level, all. */
function sectionItems(view: EditorView): MenuItem[] {
  if (!sectionFoldState(view.state) && !foldedCount(view.state)) return [];
  return [{ label: 'Sections', icon: 'sections', sub: foldMenuItems(view, view.state.selection.head) }];
}
