// @vitest-environment happy-dom
/**
 * Shift+Enter breaks the line inside the paragraph, as Ctrl+Enter (LyX's key) does — the key Word
 * and Google Docs writers press for it did nothing (survey 5 Dec: "plain" and "next line" glued).
 */
import { expect, it } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { schema } from '@overlyx/core';
import { lyxKeymap } from '../packages/client/src/editor/keymap';

function editor(): EditorView {
  const doc = schema.node('doc', null, [schema.node('paragraph', { layout: 'Standard' }, [schema.text('plain next')])]);
  let state = EditorState.create({ doc, plugins: [lyxKeymap()] });
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 6)));   // after "plain"
  return new EditorView(document.createElement('div'), { state });
}
const press = (view: EditorView, init: KeyboardEventInit) => !!view.someProp('handleKeyDown', f => f(view, new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })));
const shape = (v: EditorView) => v.state.doc.firstChild!.content.content.map(n => (n.isText ? n.text : `<${n.type.name} ${n.attrs.kind}>`)).join('');

it('Shift+Enter inserts a line break in the paragraph, as Ctrl+Enter does', () => {
  for (const init of [{ key: 'Enter', shiftKey: true }, { key: 'Enter', ctrlKey: true }]) {
    const v = editor();
    expect(press(v, init)).toBe(true);
    expect(v.state.doc.childCount).toBe(1);
    expect(shape(v)).toBe('plain<newline newline> next');
    v.destroy();
  }
});
