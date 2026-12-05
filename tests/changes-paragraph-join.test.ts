// @vitest-environment happy-dom
/**
 * Joining two paragraphs keeps the change of the break that is still there. A paragraph's
 * `endChange` is the tracked change of the break at its end; when the first paragraph takes in the
 * second, its end is the second one's break — LyX (mergeParagraph) moves the second paragraph's
 * end-of-paragraph change to the joined one. ProseMirror's join keeps the first paragraph's
 * attributes, so the change of the break just removed landed on the next break: Backspace at the
 * start of a paragraph after a suggested paragraph break left that suggestion on the following
 * break (rejecting it then joined the wrong paragraphs), and the second paragraph's own suggestion
 * was lost. Accepting a suggested deletion of a break lost the next break's suggestion the same way.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { schema } from '@overlyx/core';
import { lyxKeymap } from '../packages/client/src/editor/keymap';
import { changeTrackingPlugin, allChanges, resolveChanges } from '../packages/client/src/editor/plugins/changes';
import { editorContext } from '../packages/client/src/editor/context';
import { undoPlugin, undo, redo } from '../packages/client/src/editor/collab';

const ch = (type: 'inserted' | 'deleted', author: number) => JSON.stringify({ type, author, time: 1700000000 });

/** "one" (break: inserted by 3) "two" (break: deleted by 4) "three" */
function editor(caret: number, breaks: (string | null)[] = [ch('inserted', 3), ch('deleted', 4), null]): EditorView {
  const doc = schema.nodes.doc.create(null, ['one', 'two', 'three'].map((t, i) =>
    schema.nodes.paragraph.create({ layout: 'Standard', endChange: breaks[i] }, [schema.text(t)])));
  let state = EditorState.create({ doc, plugins: [undoPlugin(), lyxKeymap(), changeTrackingPlugin()] });
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, caret)));
  return new EditorView(document.createElement('div'), { state });
}
function press(view: EditorView, key: string): boolean {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  return !!view.someProp('handleKeyDown', f => f(view, ev));
}
/** each paragraph: [text, who and what its break is] */
const pars = (v: EditorView) => v.state.doc.content.content.map(p => {
  const c = p.attrs.endChange ? JSON.parse(p.attrs.endChange) : null;
  return [p.textContent, c ? `${c.type}:${c.author}` : null];
});

describe('joining paragraphs whose breaks are tracked changes', () => {
  beforeEach(() => { editorContext.trackChanges = false; editorContext.changeAuthorId = 7; });

  it('Backspace at the start of a paragraph: the joined paragraph ends in the second one\'s break', () => {
    const v = editor(6);   // before "two"
    expect(press(v, 'Backspace')).toBe(true);
    expect(pars(v)).toEqual([['onetwo', 'deleted:4'], ['three', null]]);
    v.destroy();
  });

  it('undo gives both breaks their changes back, redo joins them again', () => {
    const v = editor(6);
    expect(press(v, 'Backspace')).toBe(true);
    expect(undo(v.state, v.dispatch)).toBe(true);
    expect(pars(v)).toEqual([['one', 'inserted:3'], ['two', 'deleted:4'], ['three', null]]);
    expect(redo(v.state, v.dispatch)).toBe(true);
    expect(pars(v)).toEqual([['onetwo', 'deleted:4'], ['three', null]]);
    v.destroy();
  });

  it('Delete at the end of a paragraph: the same', () => {
    const v = editor(4);   // after "one"
    expect(press(v, 'Delete')).toBe(true);
    expect(pars(v)).toEqual([['onetwo', 'deleted:4'], ['three', null]]);
    v.destroy();
  });

  it('a selection across a break deleted', () => {
    const v = editor(0);
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, 3, 7)));   // "e" … "t"
    expect(press(v, 'Backspace')).toBe(true);
    expect(pars(v)).toEqual([['onwo', 'deleted:4'], ['three', null]]);
    v.destroy();
  });

  it('accepting a suggested deletion of a break keeps the next break\'s suggestion', () => {
    const v = editor(1, [ch('deleted', 3), ch('inserted', 4), null]);
    const first = allChanges(v.state.doc).find(c => c.boundary && c.from === 4)!;
    expect(resolveChanges([first], true)(v.state, v.dispatch)).toBe(true);
    expect(pars(v)).toEqual([['onetwo', 'inserted:4'], ['three', null]]);
    v.destroy();
  });

  it('accepting two suggested deletions of breaks at once: the third break keeps its own', () => {
    const v = editor(1, [ch('deleted', 3), ch('deleted', 3), ch('inserted', 5)]);
    const two = allChanges(v.state.doc).filter(c => c.boundary && c.type === 'deleted');
    expect(two).toHaveLength(2);
    expect(resolveChanges(two, true)(v.state, v.dispatch)).toBe(true);
    expect(pars(v)).toEqual([['onetwothree', 'inserted:5']]);
    v.destroy();
  });

  it('while suggesting, Backspace at the start of a paragraph strikes the break through and both changes stay put', () => {
    editorContext.trackChanges = true;
    const v = editor(6, [null, ch('deleted', 4), null]);
    expect(press(v, 'Backspace')).toBe(true);
    expect(pars(v)).toEqual([['one', 'deleted:7'], ['two', 'deleted:4'], ['three', null]]);
    v.destroy();
  });

  it('while suggesting, typing over a selection across a break keeps the second break\'s change', () => {
    editorContext.trackChanges = true;
    const v = editor(0, [null, ch('deleted', 4), null]);
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, 3, 7)));   // "e" … "t"
    v.dispatch(v.state.tr.insertText('z'));
    expect(pars(v)).toEqual([['one', 'deleted:7'], ['tzwo', 'deleted:4'], ['three', null]]);
    v.destroy();
  });
});
