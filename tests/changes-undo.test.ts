// @vitest-environment happy-dom
/**
 * ⌘Z while suggesting takes back what one did, exactly. The tracking plugin treated the undo's
 * steps as new edits: undoing a word typed over a selection put "two" back as one's own suggested
 * insertion and struck through "Xtwo" (the inverse of the struck-through original is a deletion of
 * it, which the plugin re-inserted as a deletion). An undo or redo restores what the history
 * recorded — the suggestion marks the plugin added with the edit included — so it is not tracked
 * again, as in LyX and Google Docs.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { schema } from '@overlyx/core';
import { lyxKeymap } from '../packages/client/src/editor/keymap';
import { changeTrackingPlugin } from '../packages/client/src/editor/plugins/changes';
import { editorContext } from '../packages/client/src/editor/context';
import { undoPlugin, undo, redo } from '../packages/client/src/editor/collab';

function editor(from: number, to = from): EditorView {
  const doc = schema.nodes.doc.create(null, [
    schema.nodes.paragraph.create({ layout: 'Standard' }, [schema.text('one two three')]),
    schema.nodes.paragraph.create({ layout: 'Standard' }, [schema.text('next')]),
  ]);
  let state = EditorState.create({ doc, plugins: [undoPlugin(), lyxKeymap(), changeTrackingPlugin()] });
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
  return new EditorView(document.createElement('div'), { state });
}
const press = (v: EditorView, key: string) => v.someProp('handleKeyDown', f => f(v, new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));

describe('undo and redo while suggesting', () => {
  beforeEach(() => { editorContext.trackChanges = true; editorContext.changeAuthorId = 7; });

  const cases: [string, number, number, (v: EditorView) => void][] = [
    ['a word typed over a selection', 5, 8, v => v.dispatch(v.state.tr.insertText('X'))],
    ['a word typed', 4, 4, v => v.dispatch(v.state.tr.insertText('new '))],
    ['Backspace', 8, 8, v => press(v, 'Backspace')],
    ['a selection deleted across a paragraph break', 9, 17, v => press(v, 'Backspace')],
    ['Enter', 8, 8, v => press(v, 'Enter')],
    ['Backspace at the start of a paragraph', 16, 16, v => press(v, 'Backspace')],
  ];
  for (const [what, from, to, edit] of cases) {
    it(`${what}: undo gives the text back as it was, redo the suggestion`, () => {
      const v = editor(from, to);
      const before = v.state.doc;
      edit(v);
      const after = v.state.doc;
      expect(after.eq(before), 'the edit changed something').toBe(false);
      expect(undo(v.state, v.dispatch)).toBe(true);
      expect(v.state.doc.toJSON()).toEqual(before.toJSON());
      expect(redo(v.state, v.dispatch)).toBe(true);
      expect(v.state.doc.toJSON()).toEqual(after.toJSON());
      v.destroy();
    });
  }

  it('an edit made before suggesting was switched on is undone, not suggested away', () => {
    editorContext.trackChanges = false;
    const v = editor(4);
    const before = v.state.doc;
    v.dispatch(v.state.tr.insertText('plain '));
    editorContext.trackChanges = true;
    expect(undo(v.state, v.dispatch)).toBe(true);
    expect(v.state.doc.toJSON()).toEqual(before.toJSON());
    v.destroy();
  });
});

