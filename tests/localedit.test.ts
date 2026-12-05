// @vitest-environment happy-dom
/**
 * Decorations that follow the document's structure — folds, comment reactions, the ¶ of tracked
 * breaks, the macro definitions formulas see — are mapped over edits inside a paragraph that keep
 * what they read (plugins/localedit.ts) instead of being built for the whole document on every
 * keystroke. Mapped must equal built, after typing and after structural edits alike.
 */
import { describe, it, expect } from 'vitest';
import { EditorState, type Transaction } from 'prosemirror-state';
import type { DecorationSet } from 'prosemirror-view';
import { schema, commentHeader } from '@overlyx/core';
import { foldPlugin, foldKey } from '../packages/client/src/editor/plugins/fold';
import { reactionsPlugin, reactionsKey } from '../packages/client/src/editor/plugins/reactions';
import { changeTrackingPlugin, changesKey } from '../packages/client/src/editor/plugins/changes';
import { macroDefsPlugin } from '../packages/client/src/editor/macrodefs';
import { setInlineMacroDefs, macroTableFor } from '../packages/client/src/editor/lyxmath/macrotable';
import { onlyWithinParagraphs } from '../packages/client/src/editor/plugins/localedit';

const par = (layout: string, content: any[] = [], attrs: Record<string, unknown> = {}) => schema.nodes.paragraph.create({ layout, ...attrs }, content);
const thread = schema.nodes.inset.create({ name: 'Note', arg: 'Comment', status: 'open' }, [
  par('Plain Layout', [schema.text(commentHeader('Bob', '2026-10-10 12:00', false, [{ key: 'Yes', who: ['Ada'] }]))]),
  par('Plain Layout', [schema.text('Looks right.')]),
]);
const macro = schema.nodes.macro.create({ lines: JSON.stringify(['\\newcommand{\\bh}{\\mathbf{h}}']) });
const inserted = JSON.stringify({ type: 'inserted', author: 3, time: 1700000000 });

function doc() {
  return schema.nodes.doc.create(null, [
    par('Section', [schema.text('Intro')]),
    par('Standard', [schema.text('Text with a thread'), thread, schema.text(' and more.')], { endChange: inserted }),
    par('Standard', [schema.text('A definition '), macro, schema.text(' here.')]),
    par('Itemize', [schema.text('item')]),
    par('Itemize', [schema.text('sub')], { depth: 1 }),
    par('Section', [schema.text('Next')]),
    par('Standard', [schema.text('end')]),
  ]);
}
const at = (s: EditorState, needle: string) => { let pos = -1; s.doc.descendants((n, p) => { if (pos < 0 && n.isText && n.text!.includes(needle)) pos = p + n.text!.indexOf(needle); return pos < 0; }); return pos; };
/** where each decoration is, and which it is (widgets by key, the rest by attributes) */
const shown = (set: DecorationSet | null | undefined) => (set?.find() ?? []).map(d => `${d.from}-${d.to}:${(d as any).type.spec?.key ?? JSON.stringify((d as any).type.attrs)}`).sort();

describe('decorations mapped over edits inside a paragraph', () => {
  const plugins = () => [foldPlugin(), reactionsPlugin(), changeTrackingPlugin()];
  const sets = (s: EditorState) => [shown(foldKey.getState(s)!.decos), shown(reactionsKey.getState(s)), shown(changesKey.getState(s))];
  const fresh = (s: EditorState) => sets(EditorState.create({ doc: s.doc, plugins: plugins() }));

  it('equal a build after typing, deleting, formatting — and after structural edits', () => {
    let s = EditorState.create({ doc: doc(), plugins: plugins() });
    /** [what, the edit, whether it stays inside one top-level paragraph] */
    const edits: [string, (s: EditorState) => Transaction, boolean][] = [
      ['typed before a thread', s => s.tr.insertText('X', at(s, 'with')), true],
      ['typed after it', s => s.tr.insertText('Y', at(s, ' and more')), true],
      ['typed at the end of a paragraph with a tracked break', s => s.tr.insertText('Z', at(s, ' and more') + 10), true],
      ['deleted in a heading', s => s.tr.delete(at(s, 'Intro'), at(s, 'Intro') + 2), true],
      ['bold in a list item', s => s.tr.addMark(at(s, 'item'), at(s, 'item') + 2, schema.marks.series.create({ value: 'bold' })), true],
      ['typed in the thread (inside a paragraph, but the reactions read it)', s => s.tr.insertText('!', at(s, 'Looks')), true],
      ['a heading made text', s => s.tr.setNodeMarkup(0, undefined, { ...s.doc.firstChild!.attrs, layout: 'Standard' }), false],
      ['a paragraph split', s => s.tr.split(at(s, 'end') + 1), false],
    ];
    for (const [what, edit, local] of edits) {
      const tr = edit(s);
      expect(onlyWithinParagraphs(tr, () => true), what).toBe(local);
      s = s.apply(tr);
      expect(sets(s), what).toEqual(fresh(s));
    }
  });

  it('a formula macro defined in the text moves with it, and still applies after it', () => {
    let s = EditorState.create({ doc: doc(), plugins: [] });
    const view = { state: s } as any;
    s = EditorState.create({ doc: s.doc, plugins: [macroDefsPlugin(() => view)] });
    // first change: the definitions are read from the document
    s = s.apply(s.tr.insertText('a', at(s, 'end')));
    const defPos = () => { let p = -1; s.doc.descendants((n, pos) => { if (n.type.name === 'macro') p = pos; return p < 0; }); return p; };
    expect(macroTableFor(view, defPos() + 1).table.bh).toBeTruthy();
    // typing before it: moved, not read again
    s = s.apply(s.tr.insertText('more words ', at(s, 'Intro')));
    expect(macroTableFor(view, defPos()).table.bh, 'not before the definition').toBeUndefined();
    expect(macroTableFor(view, defPos() + 1).table.bh, 'after it').toBeTruthy();
    setInlineMacroDefs(view, []);
  });
});
