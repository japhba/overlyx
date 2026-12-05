// @vitest-environment happy-dom
/**
 * Backspace at the start of an inset's text changed nothing (one of the places behind the usage
 * statistics' "Backspace unchanged" in the text). In an empty inset — a footnote, a caption, a TeX code box just inserted — it
 * now takes the inset away, as LyX's Backspace there dissolves it; a non-empty one, a comment thread
 * and anything while suggesting stay as they were.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { schema } from '@overlyx/core';
import { chordPlugin, lyxKeymap } from '../packages/client/src/editor/keymap';
import { editorContext } from '../packages/client/src/editor/context';

const par = (text: string, layout = 'Standard') => schema.nodes.paragraph.create({ layout }, text ? [schema.text(text)] : []);
const inset = (name: string, arg: string, text: string) => schema.nodes.inset.create({ name, arg, status: 'open' }, [par(text, 'Plain Layout')]);

function backspaceIn(ins: any) {
  const doc = schema.nodes.doc.create(null, [schema.nodes.paragraph.create({ layout: 'Standard' }, [schema.text('Text'), ins, schema.text(' more.')])]);
  let state = EditorState.create({ doc, plugins: [chordPlugin(), lyxKeymap()] });
  // the caret at the start of the inset's paragraph: after "Text", the inset's open, its paragraph's open
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1 + 4 + 2)));
  const view = new EditorView(document.createElement('div'), { state });
  view.someProp('handleKeyDown', f => f(view, new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })));
  const out = { insets: 0, text: view.state.doc.textContent, caret: view.state.selection.from };
  view.state.doc.descendants(n => { if (n.type.name === 'inset') out.insets++; return true; });
  view.destroy();
  return out;
}

describe('Backspace at the start of an inset', () => {
  afterEach(() => { editorContext.trackChanges = false; });
  it('an empty footnote goes, the caret where it was', () => {
    expect(backspaceIn(inset('Foot', '', ''))).toEqual({ insets: 0, text: 'Text more.', caret: 5 });
  });
  it('an empty TeX code box too', () => {
    expect(backspaceIn(inset('ERT', '', '')).insets).toBe(0);
  });
  it('a footnote with text, an empty comment thread, or while suggesting: it stays', () => {
    expect(backspaceIn(inset('Foot', '', 'note')).insets).toBe(1);
    expect(backspaceIn(inset('Note', 'Comment', '')).insets).toBe(1);
    editorContext.trackChanges = true;
    expect(backspaceIn(inset('Foot', '', '')).insets).toBe(1);
  });
});
