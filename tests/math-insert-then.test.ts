// @vitest-environment happy-dom
/**
 * Alt+M F (LyX: a fraction) opens a formula and puts a fraction in it. The fraction used to follow
 * 30 ms later, into whichever formula had the keyboard then (`setTimeout` → `activeMathField()`); the
 * field takes the keyboard on the next frame, and under load the timer came first and the fraction
 * was lost. It now goes into the new formula's own field as soon as that has the keyboard
 * (`insertMath`'s `then`, run by the node view) — the math toolbar's buttons pressed in the text
 * (`mathExecutor`) go the same way.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { schema } from '@overlyx/core';
import { chordPlugin, lyxKeymap } from '../packages/client/src/editor/keymap';
import { editorNodeViews } from '../packages/client/src/editor/assembly';

let frames: (() => void)[] = [];
const flushFrames = () => { while (frames.length) frames.splice(0).forEach(f => f()); };
const realRaf = globalThis.requestAnimationFrame;

describe('Alt+M F', () => {
  beforeEach(() => { frames = []; (globalThis as any).requestAnimationFrame = (f: () => void) => { frames.push(f); return frames.length; }; });
  afterEach(() => { (globalThis as any).requestAnimationFrame = realRaf; });

  it('puts the fraction into the new formula on the frame its field takes the keyboard, with no timer', () => {
    const doc = schema.nodes.doc.create(null, [schema.nodes.paragraph.create({ layout: 'Standard' }, [schema.text('x ')])]);
    let state = EditorState.create({ doc, plugins: [chordPlugin(), lyxKeymap()] });
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3)));
    const host = document.createElement('div');
    document.body.append(host);
    const view = new EditorView(host, { state, nodeViews: editorNodeViews() });
    const press = (key: string, altKey = false) => view.someProp('handleKeyDown', f => f(view, new KeyboardEvent('keydown', { key, altKey, bubbles: true, cancelable: true })));
    expect(press('m', true)).toBe(true);
    expect(press('f')).toBe(true);
    flushFrames();
    const math = view.state.doc.firstChild!.lastChild!;
    expect(math.type.name).toBe('math_inline');
    expect(math.attrs.latex).toMatch(/^\\frac\{\s*\}\{\s*\}$/);
    view.destroy();
    host.remove();
  });
});
