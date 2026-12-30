/**
 * The editor assembly shared by every OverLyX front end — the web client's createEditor
 * (editor.ts: a Yjs document synced with the server) and the VS Code webview's createLocalEditor
 * (packages/vscode/src/webview/localEditor.ts: a local Y.Doc fed from the .tex file). It holds
 * the ProseMirror plugins in their order, the node views, the view props (clicks, paste, drop,
 * context menu, keyboard) and the DOM wiring of a view. A front end adds only what differs: how
 * the document is synced and what happens on selection changes.
 *
 * Anything that belongs to editing itself goes here, not into one of the front ends: a plugin or a
 * handler added to one shell only is exactly the divergence this file exists to prevent
 * (tests/parity.test.ts checks that neither front end assembles an editor of its own).
 */
import { undoGroupsPlugin } from './plugins/undogroups';
import { Plugin, NodeSelection, TextSelection, type EditorState, type Transaction } from 'prosemirror-state';
import type { EditorView, EditorProps, NodeView } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';
import { gapCursor } from 'prosemirror-gapcursor';
import { dropCursor } from 'prosemirror-dropcursor';
import { tableEditing } from 'prosemirror-tables';
import { ySyncPluginKey } from './collab';
import { unquote, paramMap, projectOfDoc, docDirOf } from '@overlyx/core';
import { lyxKeymap, chordPlugin, escapeTabPlugin } from './keymap';
import { numberingPlugin } from './plugins/numbering';
import { bulletsPlugin } from './plugins/bullets';
import { startWritingPlugin } from './plugins/startwriting';
import { foldPlugin } from './plugins/fold';
import { listDragPlugin } from './plugins/listdrag';
import { marginPlugin } from './plugins/margin';
import { pagesPlugin } from './plugins/pages';
import { commentUiPlugin, hiddenThreadsPlugin } from './plugins/commentui';
import { commentGuardPlugin } from './plugins/commentguard';
import { reactionsPlugin } from './plugins/reactions';
import { changeTrackingPlugin, changesFilterPlugin, changeAuthorName } from './plugins/changes';
import { changeActionsPlugin } from './plugins/changeactions';
import { scrollMarksPlugin } from './plugins/scrollmarks';
import { mergeReviewPlugin, type MergeSource } from './plugins/mergereview';
import { fontCarryPlugin } from './plugins/fontcarry';
import { insetCaretPlugin } from './plugins/insetcaret';
import { envFocusPlugin } from './plugins/envfocus';
import { wideTablesPlugin } from './plugins/widetables';
import { fontFacesPlugin } from './plugins/fontfaces';
import { tabularxPlugin } from './plugins/tabularx';
import { dragSelectPlugin } from './plugins/dragselect';
import { findPlugin } from './plugins/find';
import { mirrorCaretPlugin } from './plugins/mirrorcaret';
import { markdownRulesPlugin } from './plugins/mdrules';
import { typedTexPlugin } from './plugins/typedtex';
import { markdownPlugins, isMarkdownDoc, looksLikeMarkdown, pasteMarkdown } from './markdown';
import { pasteTargetsPlugin, pasteLatex, pasteBlocksIntoEmpty } from './plugins/paste';
import { autocorrectPlugin } from './spell/autocorrect';
import { arrowsPlugin } from './plugins/arrows';
import { mathOccurrencesPlugin } from './plugins/mathoccurrences';
import { macroUsagePlugin } from './plugins/macrousage';
import { spellPlugin, misspelledAt, spellSuggest } from './spell/plugin';
import { aiRewritePlugin } from './ai/rewrite';
import { askPlugin } from './ai/ask';
import { aiCompletePlugin } from './ai/complete';
import { macroDefsPlugin } from './macrodefs';
import { usagePlugin, awaitOutcome } from './plugins/usage';
import { linksPlugin, installLinks, openLink, openLinkBox, pasteLinkOverSelection, projectLink } from './links';
import { followJump } from '../app/jumpback';
import { MathInlineView, MathDisplayView, MacroView } from './nodeviews/math';
import { InsetView } from './nodeviews/inset';
import { HtmlBlockView } from './nodeviews/htmlblock';
import { isArticleDoc } from '../articlekinds';
import { GraphicsView, CommandView, LeafView } from './nodeviews/leaf';
import { editorContext, viewDocDir, viewDocId, viewProject } from './context';
import { imageFiles, insertImageFiles, isSvgMarkup, looksLikeImageFileName, svgFile } from './imagepaste';
import { clipboardText, sourceCopyPlugin } from './clipsource';
import { clipboardSerializer, isCodeHtml } from './cliphtml';
import { pictureCopyPlugin, ownPictureCopy } from './pictureclip';
import { showContextMenu } from './contextmenu';
import { editorContextMenu } from './editormenu';
import { includeTarget, insertMath, splitParagraph } from './commands';
import { LAYOUT_NODE_VIEWS } from './layout/nodeviews';
import { layoutPlugin, layoutKey } from './layout/controller';
import { layoutPaste, layoutDrop } from './layout/images';
import { layoutContextMenu } from './layout/menu';

/**
 * A node view that throws (a malformed attribute that arrived over the wire, a rendering bug) must
 * not take the whole editor down: it is replaced by a marker that shows the error, and an `update`
 * that throws makes ProseMirror re-create the view instead of propagating.
 */
export function guarded(node: PMNode, make: () => NodeView): NodeView {
  let v: NodeView;
  try { v = make(); }
  catch (e) {
    console.error(`node view for ${node.type.name} failed`, e, node.toJSON());
    const dom = document.createElement(node.isInline ? 'span' : 'div');
    dom.className = 'lyx-broken';
    dom.title = `This ${node.type.name} could not be displayed: ${String(e)}`;
    dom.textContent = `⚠ ${node.type.name}`;
    dom.contentEditable = 'false';
    return { dom, update: () => false };
  }
  const update = v.update?.bind(v);
  if (update) v.update = (n, decos, inner) => { try { return update(n, decos, inner); } catch (e) { console.error(`node view update for ${node.type.name} failed`, e); return false; } };
  return v;
}

/** The node views of the LyX schema (formulas, macros, insets, graphics, commands, leaves). */
export function editorNodeViews(): NonNullable<EditorProps['nodeViews']> {
  return {
    math_inline: (node, view, getPos, decorations) => guarded(node, () => new MathInlineView(node, view, getPos as () => number | undefined, decorations)),
    math_display: (node, view, getPos, decorations) => guarded(node, () => new MathDisplayView(node, view, getPos as () => number | undefined, decorations)),
    macro: (node, view, getPos) => guarded(node, () => new MacroView(node, view, getPos as () => number | undefined)),
    // (a raw inset alone in an article's paragraph is an HTML block, shown running: nodeviews/htmlblock.ts)
    inset: (node, view, getPos) => guarded(node, () => (node.attrs.name === 'ERT' ? new HtmlBlockView(node, view, getPos as () => number | undefined) : new InsetView(node, view, getPos as () => number | undefined))),
    graphics: (node, view, getPos) => guarded(node, () => new GraphicsView(node, view, getPos as () => number | undefined)),
    command: (node, view, getPos, decorations) => guarded(node, () => new CommandView(node, view, getPos as () => number | undefined, decorations)),
    leaf: (node, view, getPos) => guarded(node, () => new LeafView(node, view, getPos as () => number | undefined)),
    // layout documents: pages of positioned objects (editor/layout)
    ...Object.fromEntries(Object.entries(LAYOUT_NODE_VIEWS).map(([name, make]) => [name, (node: PMNode, view: EditorView, getPos: () => number | undefined) => guarded(node, () => make(node, view, getPos as () => number | undefined))])),
  };
}

/** The editable element's attributes; the browser's spell checker only when it is the chosen engine (two sets of underlines otherwise). */
export function editorAttributes(child: boolean, p: { spellcheck: boolean; spellEngine: string; showResolvedComments?: boolean }): Record<string, string> {
  // show-resolved: resolved comment threads keep a marker in the text and their (faded) cards (View ▸ Resolved comments)
  return { class: 'lyx-editor' + (child ? ' lyx-editor-child' : '') + (p.showResolvedComments ? ' show-resolved' : ''), spellcheck: p.spellcheck && p.spellEngine === 'browser' ? 'true' : 'false' };
}

export interface AssemblyOptions {
  /** how the document is synced: the front end's sync, cursor and undo plugins (editor/collab.ts), in that order (they come first) */
  sync: Plugin[];
  marginMode: boolean;
  /** margin ink — only where a collaboration awareness carries the strokes (the web client's master editor) */
  ink?: Plugin | null;
  /** the view once it exists (macro definitions are registered per view) */
  getView: () => EditorView | null;
  /** every state update that moved the selection or changed the document */
  onUpdate?: (view: EditorView, info: { docChanged: boolean; selectionChanged: boolean }) => void;
  /** a markdown document (editor/markdown.ts: markdown's editing primitives, only what markdown can hold) */
  markdown?: boolean;
  /** an HTML article (core html/article.ts): markdown's typing, what an article can hold */
  article?: boolean;
  /** offline merges laid out for review (server offlinemerge.ts) — where the front end syncs through the server */
  merges?: MergeSource | null;
}

/** The ProseMirror plugins of an OverLyX editor, in the order the key bindings depend on. */
export function assemblePlugins(o: AssemblyOptions): Plugin[] {
  installLinks();   // ⌘K and the link bubble inside formulas, ⌘/Ctrl+click on their links
  return [
    ...o.sync,
    escapeTabPlugin(),      // Esc, then Tab: out of the text (before anything that takes an Escape)
    undoGroupsPlugin(),     // undo steps per word / kind of edit, not per half-second of activity
    // AI preview / ghost text come first: their Tab / Escape must win over the LyX bindings and table navigation
    aiRewritePlugin(),
    askPlugin(),   // passages with a question to the agent beside them (app/AskBubble.tsx)
    aiCompletePlugin(),
    spellPlugin(),
    markdownRulesPlugin(),   // `- ` / `1. ` / `# ` at a paragraph start, before autocorrect looks at the space
    // `\textbf{…}`, `\section{…}`, `\cite{…}`, `\alpha`, `\begin{figure}` … typed in a LaTeX document's text become what they mean
    typedTexPlugin({ displayMath: (view, env) => insertMath(true, env, { texSpaces: true, typed: true })(view) }),
    ...(o.markdown || o.article ? markdownPlugins({ article: !!o.article }) : []),   // `**bold**`, ``` + Enter …; markdown's blocks and marks only (before the LyX keymap)
    autocorrectPlugin(),
    arrowsPlugin(),   // -> → and <- ←, --> ⟶, <-- ⟵ as they are typed; ⌘Z or Backspace right after gives the characters back (before the keymap's Backspace)
    chordPlugin(),
    layoutPlugin(),   // layout documents: object selection, handles, drawing tools (before the keymap and the mouse selection)
    foldPlugin(),   // section folding (before the keymap: ↑ / ↓ beside a fold skip the hidden text)
    listDragPlugin(),   // list items move by drag and drop, with their sub-items (the grip left of the bullet)
    commentUiPlugin(),   // the thread under the cursor opens; Ctrl+Enter leaves it (before the keymap); empty messages go when it is left
    hiddenThreadsPlugin(),   // resolved threads are not in the text (unless shown): the caret steps over them (before the keymap)
    commentGuardPlugin(),   // other people's comment messages are theirs: this editor's own edits leave them alone
    reactionsPlugin(),   // emoji / Yes / No reactions under comment messages, and the ☺ picker
    lyxKeymap(),
    fontCarryPlugin(),
    insetCaretPlugin(),
    dragSelectPlugin(),
    gapCursor(),
    dropCursor({ color: '#3b6ea5' }),
    tableEditing(),
    envFocusPlugin(),
    wideTablesPlugin(),   // tables alone on their line: centred, a wide one spills into both margins
    fontFacesPlugin(),    // fonts by name the document uses: loaded into the page
    tabularxPlugin(),   // X columns (variable width) share what the other columns leave of the table width
    numberingPlugin(),
    bulletsPlugin(),   // itemize bullets are drawn as discs the size of the font's own bullet (styles.css): measured per font
    startWritingPlugin({ markdown: o.markdown || o.article }),   // "Start writing…" in a new document's empty body
    marginPlugin(o.marginMode),
    pagesPlugin(),   // View ▸ Pages: the last build's page breaks and sheets (the shell supplies them: setPageBreaks)
    ...(o.ink ? [o.ink] : []),
    changeTrackingPlugin(),
    changesFilterPlugin(),
    changeActionsPlugin(),   // ✓ / ✗ with the author and date over the tracked change under the pointer or the caret
    scrollMarksPlugin(),   // comments and tracked changes marked along the pane's scroll bar, a click goes there
    mergeReviewPlugin(o.merges),   // the card that goes through what offline edits and the live text changed differently
    findPlugin(),
    mathOccurrencesPlugin(),   // a symbol selected in a formula: the same symbol in the other formulas, a lighter shade
    macroUsagePlugin(),   // commands only shown as TeX code (unknown in formulas, TeX-code boxes): their names counted, anonymously
    pasteTargetsPlugin(),
    sourceCopyPlugin(),   // a selection made in a .tex / .md document: the writer that copies it as LaTeX / markdown loads (clipsource.ts)
    pictureCopyPlugin(),   // Ctrl/⌘+C on a figure (a layout page's picture): the picture itself on the clipboard too, as PNG
    linksPlugin(),   // the bubble under a hyperlink, the selection shown while the link box is open
    mirrorCaretPlugin(),
    macroDefsPlugin(o.getView),
    new Plugin({
      view: () => ({
        update: (view, prev: EditorState) => {
          const docChanged = prev.doc !== view.state.doc;
          // a layout document's object selection and tool count as selection changes (the toolbars follow them)
          const selectionChanged = !prev.selection.eq(view.state.selection) || layoutKey.getState(prev) !== layoutKey.getState(view.state);
          if (docChanged || selectionChanged) o.onUpdate?.(view, { docChanged, selectionChanged });
        },
      }),
    }),
    usagePlugin(),   // last: a key nothing above handled is an unanswered request (usage statistics)
  ];
}

export interface ViewPropsOptions {
  docId: string;
  onFocus?: (view: EditorView) => void;
  /** a viewer of a shared project: nothing typed, pasted or dropped may change the document */
  viewOnly?: () => boolean;
}

/**
 * Publish the DOM selection to ProseMirror before it can act on a stale one. Native arrow
 * movement precedes `selectionchange`; the same goes for a remote update or a decoration-only
 * transaction dispatched between a mouse click and the browser's (asynchronous) event.
 */
/**
 * Firefox moves the caret *into* an uneditable widget at the start of a line — Home on a heading put it
 * in the heading's fold toggle (plugins/fold.ts) — where ProseMirror ignores it: its selection stayed
 * where it had been, so Shift+End selected nothing and Delete joined the heading with the next
 * paragraph. The caret is put beside the widget, in the text (`extend`: Shift held, the selection's
 * anchor stays).
 */
export function caretOutOfWidget(view: EditorView, extend: boolean): void {
  const dom = view.dom.ownerDocument.getSelection();
  const node = dom?.focusNode;
  const el = node instanceof Element ? node : node?.parentElement;
  let widget: Element | null | undefined = el;
  while (widget && widget !== view.dom && !(widget as unknown as { pmViewDesc?: { widget?: unknown } }).pmViewDesc?.widget) widget = widget.parentElement;
  if (!widget || widget === view.dom || !view.dom.contains(widget)) return;
  let pos: number;
  try { pos = view.posAtDOM(widget, 0); } catch { return; }
  const { state } = view;
  const anchor = extend ? state.selection.anchor : pos;
  try { view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, anchor, pos))); } catch { /* not a text position */ }
}

export function flushDomSelection(view: EditorView | null | undefined): void {
  try { (view as unknown as { domObserver?: { flush(): void } } | null)?.domObserver?.flush(); } catch { /* the view is closing */ }
}

/**
 * Decoration-only transactions (the cursor plugin re-renders the remote cursors from a setTimeout
 * after every awareness change) make ProseMirror write its *state* selection back into the DOM.
 * Right after a mouse click the DOM selection is ahead of the state (the browser's
 * `selectionchange` event has not been processed yet), so the click would be lost: read the
 * DOM selection first and re-create the transaction on the fresh state. Viewers cannot edit (the
 * server drops their updates anyway).
 */
export function dispatchTransactionProp(getView: () => EditorView, viewOnly: () => boolean): (tr: Transaction) => void {
  let flushing = false;
  return (tr: Transaction) => {
    const view = getView();
    // Awareness callbacks can outlive a view replaced by a live update.
    if (view.isDestroyed) return;
    if (viewOnly() && tr.docChanged && !tr.getMeta(ySyncPluginKey)) return;
    if (!flushing && !tr.docChanged && tr.selectionSet === false && tr.selection.eq(view.state.selection)) {
      flushing = true;
      const before = view.state;
      try { flushDomSelection(view); } finally { flushing = false; }
      if (view.state !== before) {
        const fresh = view.state.tr;
        for (const [k, v] of Object.entries((tr as unknown as { meta: Record<string, unknown> }).meta)) fresh.setMeta(k, v);
        tr = fresh;
      }
    }
    view.updateState(view.state.apply(tr));
  };
}

/**
 * The view props every OverLyX editor shares: node views, the text/plain clipboard, double-click
 * and Ctrl+click on references, links and child documents, the context menu (with spelling
 * suggestions), paste (images, SVG markup, LaTeX parsed into structure, plain text as paragraphs)
 * and dropped image files.
 */
/**
 * How near the scroller's edges ProseMirror's own scrolling (the caret kept in view while typing,
 * ↑ / ↓, a jump to a place found in the PDF) may bring a line: the scroll-padding the editor's
 * scroller declares in CSS — the sticky ruler's room above, the docked toolbars' below — which the
 * browser's scrolling keeps too; plus ProseMirror's usual 5 px. With 5 px alone a line scrolled up to
 * went under the ruler. (Getters: PM reads the margin at every scroll, and the padding follows the
 * ruler's and the toolbars' CSS.)
 */
function scrollPadding(side: 'top' | 'bottom'): number {
  const scroller = editorContext.activeView?.dom.closest<HTMLElement>('.editor-scroll');
  const px = scroller ? parseFloat(getComputedStyle(scroller)[side === 'top' ? 'scrollPaddingTop' : 'scrollPaddingBottom']) : NaN;
  return (Number.isFinite(px) ? px : 0) + 5;
}
const scrollMargin = { get top() { return scrollPadding('top'); }, get bottom() { return scrollPadding('bottom'); }, left: 5, right: 5 };

export function editorViewProps(o: ViewPropsOptions): Pick<EditorProps, 'nodeViews' | 'clipboardTextSerializer' | 'clipboardSerializer' | 'handleDoubleClickOn' | 'handleClickOn' | 'handleDOMEvents' | 'handlePaste' | 'handleDrop' | 'scrollMargin'> {
  const viewOnly = () => o.viewOnly?.() ?? false;
  return {
    scrollMargin,
    nodeViews: editorNodeViews(),
    // text/plain for the clipboard: a .tex document's LaTeX, a markdown document's markdown (clipsource.ts);
    // elsewhere plain text with formulas as $…$, references as \ref{…}, … (cliptext.ts)
    clipboardTextSerializer: clipboardText,
    // text/html: an inset's paragraphs (a comment, a note, a footnote, a table's cells) stay inside it (see cliphtml.ts)
    clipboardSerializer: clipboardSerializer(),
    handleDoubleClickOn(view, _pos, node, nodePos) {
      // a child document: opened by its node view on the browser's dblclick (nodeviews/leaf.ts CommandView)
      if (node.type.name === 'command' && node.attrs.cmd === 'include') return true;
      // a hyperlink: the link box, to change its address or text (as ⌘K on it)
      if (node.type.name === 'command' && node.attrs.cmd === 'href') {
        if (view.editable) { view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, nodePos))); openLinkBox(view); }
        return true;
      }
      if (node.type.name === 'command' && (node.attrs.cmd === 'ref' || node.attrs.cmd === 'citation')) {
        editorContext.openDialog?.(node.attrs.cmd === 'ref' ? 'ref' : 'cite', { pos: nodePos, node });
        return true;
      }
      return false;
    },
    handleClickOn(view, _pos, node, nodePos, event) {
      // a click on a formula's row — its margins, or a statically rendered formula (touch devices: no hover
      // to upgrade it) — enters the formula; a right-click is left to ProseMirror, which selects the formula
      // whole for the menu that follows (editormenu.ts: the formula's entries, Cut / Copy / Paste)
      if (node.type.name === 'math_inline' || node.type.name === 'math_display') {
        if (event.button !== 0) return false;
        const nv = (view.nodeDOM(nodePos) as any)?.pmViewDesc?.spec;
        if (nv?.ensureField) { const mf = nv.ensureField(); requestAnimationFrame(() => mf.focus()); return true; }
        return false;
      }
      // Ctrl/Cmd+click: follow cross-references, hyperlinks (\url{…} too) and child documents
      if (!(event.metaKey || event.ctrlKey)) return false;
      if (node.type.name === 'inset' && node.attrs.name === 'Flex' && node.attrs.arg === 'URL') { openLink(node.textContent.trim(), viewDocId(view)); return true; }
      if (node.type.name !== 'command') return false;
      let p: Map<string, string>;
      try { p = paramMap(JSON.parse(node.attrs.params || '[]')); } catch { return false; }
      const cmd = node.attrs.cmd as string;
      // (inside the project: with the way back in the status bar, app/jumpback.ts)
      if (cmd === 'ref') { const name = unquote(p.get('reference')).split(',')[0].trim(); followJump(view, nodePos, `the reference to ${name}`, () => editorContext.gotoLabel?.(name, view)); return true; }
      if (cmd === 'href') { const t = unquote(p.get('target')), type = unquote(p.get('type')); const to = type && !t.startsWith(type) ? type + t : t, id = viewDocId(view); if (projectLink(to, id) !== null) followJump(view, nodePos, `the link to ${t}`, () => openLink(to, id)); else openLink(to, id); return true; }
      if (cmd === 'include') { const id = includeTarget(node, viewProject(view), viewDocDir(view)); if (id) followJump(view, nodePos, `the link to ${id.split('/').pop()}`, () => editorContext.openInTab?.(id)); return true; }
      return false;
    },
    handleDOMEvents: {
      ...(o.onFocus ? { focus(view: EditorView) { editorContext.activeView = view; o.onFocus!(view); return false; } } : {}),
      keyup(view, event) {
        // Native arrow movement precedes selectionchange; publish its final position
        // before source mirroring or a decoration update can use the previous caret.
        // (not after Ctrl+Alt+← / ⌥⌘←, which navigate: the caret is where the jump put it)
        if (/^(Arrow|Home$|End$|Page)/.test(event.key)) { if (!(event.altKey && (event.ctrlKey || event.metaKey))) caretOutOfWidget(view, event.shiftKey); flushDomSelection(view); }
        return false;
      },
      contextmenu(view, ev) {
        // (a formula field shows its own menu and stops the event before it gets here — nodeviews/math.ts)
        if (ev.shiftKey) return false;                  // Shift+right-click: the browser's own menu
        if (layoutContextMenu(view, ev)) return true;   // an object or the empty page of a layout document
        ev.preventDefault();
        // a misspelt word under the pointer: fetch the suggestions first (a few ms), then the menu
        const coords = view.posAtCoords({ left: ev.clientX, top: ev.clientY });
        const bad = coords ? misspelledAt(view.state, coords.pos) : null;
        if (bad) {
          const { clientX, clientY } = ev;
          void spellSuggest(bad.word).then(list => { showContextMenu(clientX, clientY, editorContextMenu(view, ev, { ...bad, suggestions: list })); });
        } else showContextMenu(ev.clientX, ev.clientY, editorContextMenu(view, ev));
        return true;
      },
    },
    handlePaste(view, event, slice) {
      // a picture copied here (pictureclip.ts): what was copied — the figure, not its PNG as a new file
      const own = event.clipboardData ? ownPictureCopy(event.clipboardData.getData('text/plain')) : null;
      if (own !== null && imageFiles(event.clipboardData).length) { if (!viewOnly()) view.pasteHTML(own); return true; }
      // a layout document: images become image objects on the page (editor/layout/images.ts)
      if (!viewOnly() && layoutPaste(view, event)) return true;
      // an image on the clipboard (a screenshot, a copied image file): upload it, insert a graphics inset
      const images = imageFiles(event.clipboardData);
      if (images.length) {
        if (!viewOnly()) void awaitOutcome(view, insertImageFiles(view, images));
        return true;
      }
      const text = event.clipboardData?.getData('text/plain');
      // (objects or words copied on a slide: their text, its formulas' TeX — parsed below as formulas)
      const html = event.clipboardData?.getData('text/html')?.replace(/^[\s\S]*<!--overlyx-(?:objects|tex)\b[\s\S]*$/, '');
      // SVG markup on the text clipboard ("Copy as SVG" in drawing tools): an image, not text
      if (text && !viewOnly() && isSvgMarkup(text)) { void awaitOutcome(view, insertImageFiles(view, [svgFile(text)])); return true; }
      // an address pasted over selected text: the text becomes a link to it (Google Docs)
      if (text && !viewOnly() && pasteLinkOverSelection(view, text)) return true;
      /** plain text without LaTeX: LyX semantics (blank line = new paragraph, no HTML structure) */
      const plainPaste = () => {
        const paras = text!.replace(/\r\n/g, '\n').split(/\n{2,}/);
        if (paras.length === 1) { view.dispatch(view.state.tr.insertText(text!.replace(/\n/g, ' '))); return; }
        let tr = view.state.tr.deleteSelection();
        paras.forEach((p, i) => {
          if (i > 0) tr = splitParagraph(tr, tr.selection.from);
          tr = tr.insertText(p.replace(/\n/g, ' '));
        });
        view.dispatch(tr);
      };
      // highlighted source code beside the text (copied in VS Code, a code block): LaTeX / markdown in it is parsed as below
      const codeHtml = !!html && !!text && isCodeHtml(html);
      if (text && (!html || codeHtml)) {
        // just an image file's name: Safari (and Firefox on macOS) deliver only that for a file
        // copied in the Finder — paste it as text, but say how to get the image itself in
        if (!html && looksLikeImageFileName(text)) {
          plainPaste();
          editorContext.notify?.('Only the file’s name was on the clipboard — to insert the image, drag the file into the text (or copy it in Chrome)');
          return true;
        }
        // a markdown document: markdown pasted as text arrives as structure
        if (!viewOnly() && (isMarkdownDoc(view.dom.dataset.docId ?? o.docId) || isArticleDoc(view.dom.dataset.docId ?? o.docId)) && looksLikeMarkdown(text)) {
          void awaitOutcome(view, pasteMarkdown(view, text));
          return true;
        }
        // pasted LaTeX (a \command, $…$, \[ …) is parsed on the server against this document's own
        // preamble and inserted as real structure — sections, formulas, citations, lists
        if (!viewOnly() && /\\[a-zA-Z]+|\\\[|\\\(|\$[^$\n][^$]*\$/.test(text)) {
          void awaitOutcome(view, pasteLatex(view, view.dom.dataset.docId ?? o.docId, text));
          return true;
        }
        // (other code: its lines, as ProseMirror reads the HTML — below)
        if (!codeHtml) { plainPaste(); return true; }
      }
      // blocks into an empty paragraph: they replace it (a pasted heading stays one)
      if (!viewOnly() && pasteBlocksIntoEmpty(view, slice)) return true;
      return false;
    },
    // files dragged in from the computer: images are uploaded and inserted where they were dropped
    handleDrop(view, event, _slice, moved) {
      if (moved || !event.dataTransfer?.files.length) return false;   // internal drags and text drops: ProseMirror's own handling
      if (viewOnly()) return true;
      if (layoutDrop(view, event)) return true;   // onto a layout page: image objects where they were dropped
      const images = imageFiles(event.dataTransfer);
      if (!images.length) { editorContext.notify?.('Only images can be dropped into the text — other files go into the file browser', 'error'); return true; }
      const pos = view.posAtCoords({ left: event.clientX, top: event.clientY });
      void awaitOutcome(view, insertImageFiles(view, images, pos ? pos.pos : null));
      return true;
    },
  };
}

/** "Inserted by Jane Doe on 3/2/2026, 10:12" for a tracked change. */
export function describeChange(type: string | undefined, authorId: number, time: number): string {
  const author = changeAuthorName(authorId);
  const when = time ? new Date(time * 1000).toLocaleString() : '';
  return `${type === 'deleted' ? 'Deleted' : 'Inserted'} by ${author}${when ? ' on ' + when : ''}`;
}

/**
 * Wire a freshly created view's DOM: which document it shows (child editors in the combined view
 * differ from the workspace document), the author/date tooltip of change-tracked text and nodes
 * (`data-changed`, see changeDomAttrs in the schema), and the guard against the double-click that
 * opened this document (child link, file browser) landing in the new editor and opening a dialog
 * for whatever node now sits under the pointer.
 */
/**
 * view.focus() leaves every scroll position as it was (what ProseMirror asks for with preventScroll).
 * WebKit (Safari) reveals the editor's previous DOM selection when the editor gets the focus back,
 * preventScroll or not: a click on a child document's link, which takes the focus, scrolled the page
 * to wherever the caret had been — the second click of the double-click then hit another paragraph.
 */
export function keepScrollOnFocus(view: EditorView): void {
  const focus = view.focus.bind(view);
  view.focus = () => {
    const kept: [Element, number, number][] = [];
    for (let el: Element | null = view.dom.parentElement; el; el = el.parentElement) kept.push([el, el.scrollTop, el.scrollLeft]);
    const root = document.scrollingElement;
    if (root && !kept.some(k => k[0] === root)) kept.push([root, root.scrollTop, root.scrollLeft]);
    focus();
    for (const [el, top, left] of kept) if (el.scrollTop !== top || el.scrollLeft !== left) { el.scrollTop = top; el.scrollLeft = left; }
  };
}

export function installEditorDom(view: EditorView, docId: string): void {
  keepScrollOnFocus(view);
  const createdAt = performance.now();
  view.dom.addEventListener('dblclick', (ev) => { if (performance.now() - createdAt < 600) { ev.stopPropagation(); ev.preventDefault(); } }, true);
  view.dom.dataset.docId = docId;
  // an HTML article: the page's look (editor/article.ts sets its properties once the meta is in)
  view.dom.classList.toggle('ol-article', isArticleDoc(docId));
  view.dom.dataset.project = projectOfDoc(docId);
  view.dom.dataset.docDir = docDirOf(docId);
  view.dom.addEventListener('mouseover', (ev) => {
    const el = (ev.target as HTMLElement).closest?.('.lyx-change, .lyx-inset[data-change]') as HTMLElement | null;
    if (!el || el.title) return;
    el.title = describeChange(el.dataset.change ?? el.dataset.changed, Number(el.dataset.author), Number(el.dataset.time));
  });
}
