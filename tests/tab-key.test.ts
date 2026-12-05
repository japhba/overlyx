// @vitest-environment happy-dom
/**
 * Tab in the text keeps the keyboard there (LyX site.bind: cell-forward; tab-insert; outline-in;
 * depth-increment — and else nothing, said once in the status bar). It used to fall through to the
 * browser outside tables and lists: the focus went to a toolbar button and the words typed next were
 * lost. Esc, then Tab (or Shift+Tab) still leaves the text, for keyboard users.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { schema } from '@overlyx/core';
import { chordPlugin, lyxKeymap, escapeTabPlugin } from '../packages/client/src/editor/keymap';
import { editorContext } from '../packages/client/src/editor/context';

const par = (layout: string, text: string, depth = 0) => schema.nodes.paragraph.create({ layout, depth }, text ? [schema.text(text)] : []);

function editor(children: any[], cursorIn: string) {
  const doc = schema.nodes.doc.create(null, children);
  let at = -1;
  doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(cursorIn)) at = pos + n.text!.indexOf(cursorIn) + 1; });
  let state = EditorState.create({ doc, plugins: [escapeTabPlugin(), chordPlugin(), lyxKeymap()] });
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, at)));
  const host = document.createElement('div');
  document.body.append(host);
  const view = new EditorView(host, { state });
  const press = (key: string, shiftKey = false) => !!view.someProp('handleKeyDown', f => f(view, new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })));
  const layouts = () => { const out: string[] = []; view.state.doc.forEach(n => out.push(`${n.attrs.layout}:${n.attrs.depth}`)); return out; };
  return { view, press, layouts };
}

describe('Tab in the text', () => {
  let notify: ReturnType<typeof vi.fn>;
  beforeEach(() => { notify = vi.fn(); editorContext.notify = notify; });

  it('in an ordinary paragraph: stays in the text, changes nothing, says once how to leave', () => {
    const e = editor([par('Standard', 'First paragraph.'), par('Standard', 'Second one.')], 'Second');
    const before = e.view.state.doc;
    expect(e.press('Tab')).toBe(true);
    expect(e.press('Tab', true)).toBe(true);
    expect(e.view.state.doc.eq(before)).toBe(true);
    expect(e.press('Tab')).toBe(true);
    expect(notify.mock.calls.filter(c => /Esc, then Tab/.test(c[0])).length).toBe(1);
  });

  it('Esc, then Tab / Shift+Tab: the browser\'s own Tab (out of the text); any other key in between cancels it', () => {
    const e = editor([par('Standard', 'Some text.')], 'text');
    e.press('Escape');
    expect(e.press('Tab')).toBe(false);
    expect(e.press('Tab')).toBe(true);          // only the next Tab
    e.press('Escape');
    e.press('Shift');
    expect(e.press('Tab', true)).toBe(false);
    e.press('Escape');
    e.press('a');
    expect(e.press('Tab')).toBe(true);
  });

  it('in a heading: the section one level down, its sub-headings with it; Shift+Tab back up', () => {
    const e = editor([par('Section', 'Method'), par('Standard', 'Body.'), par('Subsection', 'Details'), par('Section', 'Results')], 'Method');
    expect(e.press('Tab')).toBe(true);
    expect(e.layouts()).toEqual(['Subsection:0', 'Standard:0', 'Subsubsection:0', 'Section:0']);
    expect(e.press('Tab', true)).toBe(true);
    expect(e.layouts()).toEqual(['Section:0', 'Standard:0', 'Subsection:0', 'Section:0']);
  });

  it('after a list item: the paragraph nests into it (depth-increment); Shift+Tab out again', () => {
    const e = editor([par('Itemize', 'an item'), par('Standard', 'more about it')], 'more');
    expect(e.press('Tab')).toBe(true);
    expect(e.layouts()).toEqual(['Itemize:0', 'Standard:1']);
    expect(e.press('Tab', true)).toBe(true);
    expect(e.layouts()).toEqual(['Itemize:0', 'Standard:0']);
  });

  it('in TeX code: a tab character; Shift+Tab takes it back', () => {
    const ert = schema.nodes.inset.create({ name: 'ERT', arg: '', status: 'open' }, [par('Plain Layout', 'code')]);
    const e = editor([schema.nodes.paragraph.create({ layout: 'Standard' }, [schema.text('x '), ert])], 'code');
    expect(e.press('Tab')).toBe(true);
    expect(e.view.state.doc.textContent).toBe('x c\tode');
    expect(e.press('Tab', true)).toBe(true);
    expect(e.view.state.doc.textContent).toBe('x code');
  });
});
