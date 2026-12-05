/**
 * Accepting the deletion of a double-click-selected word left two spaces ("has  steps"): Word and
 * Google Docs take the doubled space with it. Also a rejected insertion, Accept / Reject all, before
 * punctuation and at a paragraph's start or end.
 */
import { describe, it, expect } from 'vitest';
import { EditorState } from 'prosemirror-state';
import { schema } from '@overlyx/core';
import { resolveChange, resolveChanges, acceptAllChanges, rejectAllChanges, allChanges } from '../packages/client/src/editor/plugins/changes';

const change = (type: 'inserted' | 'deleted') => schema.marks.change.create({ type, author: 1, time: 1 });
/** "has [-three-] steps." — the bracketed part marked */
function docOf(text: string, type: 'inserted' | 'deleted' = 'deleted') {
  const nodes = text.split(/\[|\]/).map((p, i) => (p ? schema.text(p, i % 2 ? [change(type)] : []) : null)).filter(n => !!n);
  return EditorState.create({ doc: schema.nodes.doc.create(null, [schema.nodes.paragraph.create({ layout: 'Standard' }, nodes)]) });
}
const after = (s: EditorState, cmd: any) => { let out = s; cmd(s, (tr: any) => { out = s.apply(tr); }); return out.doc.textContent; };
const one = (accept: boolean) => (s: EditorState, d: any) => resolveChange(allChanges(s.doc)[0], accept)(s, d);

describe('resolving a change does not leave a doubled space', () => {
  it('accepting a deleted word between two spaces', () => {
    expect(after(docOf('has [three] steps.'), one(true))).toBe('has steps.');
    expect(after(docOf('has [three] steps.'), acceptAllChanges())).toBe('has steps.');
    expect(after(docOf('has [three] steps.'), (s: EditorState, d: any) => resolveChanges(allChanges(s.doc), true)(s, d))).toBe('has steps.');
  });
  it('rejecting an inserted word', () => {
    expect(after(docOf('a [new] plan', 'inserted'), one(false))).toBe('a plan');
    expect(after(docOf('a [new] plan', 'inserted'), rejectAllChanges())).toBe('a plan');
  });
  it('before punctuation, at the end and at the start of a paragraph', () => {
    expect(after(docOf('the [three].'), one(true))).toBe('the.');
    expect(after(docOf('the end [three]'), one(true))).toBe('the end');
    expect(after(docOf('[Three] steps'), one(true))).toBe('steps');
  });
  it('a deletion across a paragraph break: one space once the paragraphs are joined', () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.paragraph.create({ layout: 'Standard', endChange: JSON.stringify({ type: 'deleted', author: 1, time: 1 }) }, [schema.text('Keep '), schema.text('gone', [change('deleted')])]),
      schema.nodes.paragraph.create({ layout: 'Standard' }, [schema.text('also', [change('deleted')]), schema.text(' rest')]),
    ]);
    expect(after(EditorState.create({ doc }), acceptAllChanges())).toBe('Keep rest');
  });
  it('a deletion that took its own space, or one inside a word, is removed as it is', () => {
    expect(after(docOf('has [three ]steps.'), one(true))).toBe('has steps.');
    expect(after(docOf('re[do]ne'), one(true))).toBe('rene');
  });
});
