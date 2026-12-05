// @vitest-environment happy-dom
/**
 * Section numbers, list labels, footnote / equation / caption numbers and comment headers
 * (plugins/numbering.ts) were built for the whole document on every keystroke — 32 ms a key in a
 * 680-paragraph paper. Text typed, deleted or formatted inside a paragraph whose layout, insets,
 * tables and displayed formulas stay as they were changes no counter: the decorations are mapped.
 * Whatever is mapped must equal what a build gives.
 */
import { describe, it, expect } from 'vitest';
import { EditorState, TextSelection, type Transaction } from 'prosemirror-state';
import type { DecorationSet } from 'prosemirror-view';
import { schema } from '@overlyx/core';
import { numberingPlugin, numberingKey } from '../packages/client/src/editor/plugins/numbering';

const par = (layout: string, ...content: any[]) => schema.nodes.paragraph.create({ layout }, content);
const foot = (text: string) => schema.nodes.inset.create({ name: 'Foot', arg: '', status: 'open' }, [par('Plain Layout', schema.text(text))]);

function start(): EditorState {
  const doc = schema.nodes.doc.create(null, [
    par('Section', schema.text('Intro')),
    par('Standard', schema.text('Some text'), foot('a note'), schema.text(' and more'), schema.nodes.math_display.create({ latex: '\\begin{equation}\nx\n\\end{equation}' }), schema.text(' after.')),
    par('Enumerate', schema.text('first')),
    par('Enumerate', schema.text('second')),
    par('Section', schema.text('Next')),
    par('Standard', schema.text('end'), foot('another')),
  ]);
  return EditorState.create({ doc, plugins: [numberingPlugin()] });
}
/** each decoration: where, and what it says */
const shown = (set: DecorationSet) => set.find().map(d => ({ from: d.from, to: d.to, attrs: (d as any).type.attrs as Record<string, string> })).sort((a, b) => a.from - b.from || a.to - b.to);
const labels = (s: EditorState) => shown(numberingKey.getState(s)!).map(d => d.attrs['data-label']).filter(Boolean);
const fresh = (s: EditorState) => shown(numberingKey.getState(EditorState.create({ doc: s.doc, plugins: [numberingPlugin()] }))!);
const at = (s: EditorState, needle: string) => { let pos = -1; s.doc.descendants((n, p) => { if (pos < 0 && n.isText && n.text!.includes(needle)) pos = p + n.text!.indexOf(needle); return pos < 0; }); return pos; };
/** the heading's decoration: its attributes object (kept when the set is mapped, new when built) */
const headingAttrs = (s: EditorState) => (numberingKey.getState(s)!.find(0, 1)[0] as any).type.attrs;

describe('numbering decorations', () => {
  it('are mapped, not built, for text typed, deleted and formatted in a paragraph — and equal a build', () => {
    let s = start();
    const before = headingAttrs(s);
    const steps: ((s: EditorState) => Transaction)[] = [
      s => s.tr.insertText('X', at(s, 'text')),                                    // before a footnote and a formula, same paragraph
      s => s.tr.insertText('Y', at(s, ' after.')),                                 // after them
      s => s.tr.delete(at(s, 'more'), at(s, 'more') + 2),
      s => s.tr.addMark(at(s, 'first'), at(s, 'first') + 3, schema.marks.series.create({ value: 'bold' })),
      s => s.tr.insertText('Z', at(s, 'second') + 6),
    ];
    for (const step of steps) {
      s = s.apply(step(s));
      expect(shown(numberingKey.getState(s)!)).toEqual(fresh(s));
    }
    expect(headingAttrs(s)).toBe(before);
  });

  it('are built again when a counter can change: a list item split, a footnote edited, a heading\'s layout', () => {
    let s = start();
    s = s.apply(s.tr.split(at(s, 'first') + 5));                      // a third item
    expect(shown(numberingKey.getState(s)!)).toEqual(fresh(s));
    expect(labels(s)).toEqual(['1', '1.', '2.', '3.', '2']);
    s = s.apply(s.tr.insertText('!', at(s, 'a note')));               // inside the footnote
    expect(shown(numberingKey.getState(s)!)).toEqual(fresh(s));
    s = s.apply(s.tr.setNodeMarkup(0, undefined, { ...s.doc.firstChild!.attrs, layout: 'Standard' }));
    expect(shown(numberingKey.getState(s)!)).toEqual(fresh(s));
    expect(labels(s)).toEqual(['1.', '2.', '3.', '1']);   // "Next" is section 1 now
    s = s.apply(s.tr.setSelection(TextSelection.create(s.doc, 3)));
    expect(shown(numberingKey.getState(s)!)).toEqual(fresh(s));
  });
});
