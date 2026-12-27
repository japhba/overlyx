// @vitest-environment happy-dom
/** The passages of the agent's speech bubbles (editor/ai/ask.ts): they follow the text, and one is tinted while its bubble is open. */
import { describe, it, expect } from 'vitest';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { schema } from '../packages/core/src/schema.ts';
import { askMark, askPlugin, onAskUpdate, removeAskMark, setAskMark } from '../packages/client/src/editor/ai/ask.ts';

const make = () => {
  const doc = schema.node('doc', null, [schema.node('paragraph', { layout: 'Standard' }, [schema.text('one two three')])]);
  return new EditorView(document.body.appendChild(document.createElement('div')), { state: EditorState.create({ doc, plugins: [askPlugin()] }) });
};
const textOf = (v: EditorView, id: string) => { const m = askMark(v.state, id)!; return v.state.doc.textBetween(m.from, m.to); };

describe('a passage asked about', () => {
  it('stays the same words while text around it changes, and is tinted while open', () => {
    const v = make();
    setAskMark(v, { id: 'a', from: 5, to: 8, open: true });
    expect(v.dom.querySelector('.ask-passage')?.textContent).toBe('two');
    v.dispatch(v.state.tr.insertText('zero ', 1));
    v.dispatch(v.state.tr.insertText('!', v.state.doc.content.size - 1));
    expect(textOf(v, 'a')).toBe('two');
    setAskMark(v, { ...askMark(v.state, 'a')!, open: false });
    expect(v.dom.querySelector('.ask-passage')).toBeNull();
    v.destroy();
  });

  it('collapses to a place when it is deleted, tells its listeners, and goes with its bubble', () => {
    const v = make();
    setAskMark(v, { id: 'a', from: 5, to: 8, open: true });
    let told = 0;
    const off = onAskUpdate(() => told++);
    v.dispatch(v.state.tr.delete(4, 9));
    const m = askMark(v.state, 'a')!;
    expect([m.from, m.to]).toEqual([4, 4]);
    expect(told).toBe(1);
    removeAskMark(v, 'a');
    expect(askMark(v.state, 'a')).toBeUndefined();
    v.dispatch(v.state.tr.insertText('x', 1));
    expect(told).toBe(2);   // (no bubbles: nobody is told)
    off(); v.destroy();
  });
});
