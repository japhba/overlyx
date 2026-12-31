/**
 * What is highlighted in this editor, for the agents on this computer (shared/agentSelection.ts):
 * the document's selection, part of a formula being edited, the TeX pane's, or the PDF pane's.
 */
import type { EditorView } from 'prosemirror-view';
import { cursorContext } from '../../../client/src/app/SourcePane';
import { sliceText } from '../../../client/src/editor/cliptext';
import type { LyxMathField } from '../../../client/src/editor/lyxmath/field';
import { linesOf, SELECTION_MAX, type AgentSelection } from '../shared/agentSelection';

/** The selection in the text — or, while a formula has the cursor, what is selected in it. */
export function documentSelection(v: EditorView, field: LyxMathField | null): AgentSelection {
  const { selection, doc } = v.state;
  const math = field?.hasFocus() && v.dom.contains(document.activeElement) ? field : null;
  // (the document's selection stays where it was when a click goes into a formula: the place is the formula's)
  const host = math ? document.activeElement!.closest('.lyx-math-inline, .lyx-math-display') : null;
  const at = host ? doc.resolve(v.posAtDOM(host, 0)) : null;
  const $from = at ?? selection.$from, $to = at ?? selection.$to, from = $from.pos, to = $to.pos;
  const part = math?.cursor.selection ? math.cursor.grabSelection() : '';
  const top = (index: number) => Math.max(0, Math.min(doc.childCount - 1, index));
  return {
    // (as it is copied: formulas as $LaTeX$, references and citations as their commands, table cells by tabs)
    text: (math ? part : from === to ? '' : sliceText(selection.content()) || '(something without text)').slice(0, SELECTION_MAX),
    blocks: doc.childCount,
    from: { block: top($from.index(0)), ctx: cursorContext($from, math, null) },
    // (between two paragraphs — everything selected, a whole paragraph — the last one in it is the one before)
    to: { block: top($to.depth === 0 && to > from ? $to.index(0) - 1 : $to.index(0)), ctx: cursorContext($to, math, null) },
    ...(math ? { where: 'formula' as const } : {}),
  };
}

/** What is selected in the TeX pane or the PDF pane, where the browser's selection is now; null: neither. */
export function paneSelection(): AgentSelection | null {
  const none = { blocks: 0, from: { block: 0, ctx: null }, to: { block: 0, ctx: null } };
  const el = document.activeElement;
  if (el instanceof HTMLTextAreaElement && el.matches('.source-pane textarea.source')) {
    const { selectionStart: a, selectionEnd: b, value } = el;
    return a === b ? null : { ...none, text: value.slice(a, b).slice(0, SELECTION_MAX), placed: linesOf(value, a, b), where: 'source' };
  }
  const sel = document.getSelection();
  const node = sel && !sel.isCollapsed ? sel.anchorNode : null;
  const at = node instanceof Element ? node : node?.parentElement;
  const text = at?.closest('.pdf-text') ? sel!.toString().trim() : '';
  return text ? { ...none, text: text.slice(0, SELECTION_MAX), where: 'pdf' } : null;
}
