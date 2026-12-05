// @vitest-environment happy-dom
/**
 * Without the margin, the comment thread that holds the cursor opens as a card under its chip
 * (commentui's cm-active; plugins/margin.ts places it: cm-placed) and closes once the cursor leaves.
 * Whether a card is open is read from the editor's states — it was a query of the whole editor's DOM
 * on every keystroke and caret move (3 ms each in a long paper).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { schema, commentHeader } from '@overlyx/core';
import { commentUiPlugin } from '../packages/client/src/editor/plugins/commentui';
import { marginPlugin } from '../packages/client/src/editor/plugins/margin';
import { editorNodeViews } from '../packages/client/src/editor/assembly';

let frames: (() => void)[] = [];
const flush = () => { while (frames.length) frames.splice(0).forEach(f => f()); };
const realRaf = globalThis.requestAnimationFrame;

describe('the open comment card without a margin', () => {
  beforeEach(() => { frames = []; (globalThis as any).requestAnimationFrame = (f: () => void) => { frames.push(f); return frames.length; }; });
  afterEach(() => { (globalThis as any).requestAnimationFrame = realRaf; });

  it('is placed while the cursor is in its thread and put back when it leaves', () => {
    const par = (layout: string, text: string) => schema.nodes.paragraph.create({ layout }, [schema.text(text)]);
    const thread = schema.nodes.inset.create({ name: 'Note', arg: 'Comment', status: 'open' }, [par('Plain Layout', commentHeader('Bob', '2026-10-10 12:00', false, [])), par('Plain Layout', 'Looks right.')]);
    const doc = schema.nodes.doc.create(null, [schema.nodes.paragraph.create({ layout: 'Standard' }, [schema.text('Some text'), thread, schema.text(' after.')])]);
    const host = document.createElement('div');
    document.body.append(host);
    const view = new EditorView(host, { state: EditorState.create({ doc, plugins: [commentUiPlugin(), marginPlugin(false)] }), nodeViews: editorNodeViews() });
    flush();
    const card = () => view.dom.querySelector('.lyx-inset-note-comment')!;
    expect(card()).toBeTruthy();
    let inThread = -1;
    view.state.doc.descendants((n, p) => { if (inThread < 0 && n.isText && n.text === 'Looks right.') inThread = p + 2; return inThread < 0; });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, inThread)));
    flush();
    expect(card().classList.contains('cm-active')).toBe(true);
    expect(card().classList.contains('cm-placed')).toBe(true);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));
    flush();
    expect(card().classList.contains('cm-active')).toBe(false);
    expect(card().classList.contains('cm-placed')).toBe(false);
    view.destroy();
    host.remove();
  });
});
