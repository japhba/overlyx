// @vitest-environment happy-dom
/**
 * A new document's empty body shows a greyed "Start writing…" (editor/plugins/startwriting.ts; round 3
 * of the document survey): only in the empty last paragraph of a document that holds nothing but its
 * title block, as a decoration (nothing in the document), gone at the first character.
 */
import { expect, it } from 'vitest';
import { EditorState } from 'prosemirror-state';
import { schema } from '@overlyx/core';
import { emptyBodyParagraph, startWritingPlugin } from '../packages/client/src/editor/plugins/startwriting';
import { editorContext } from '../packages/client/src/editor/context';

const par = (layout: string, text = '') => schema.nodes.paragraph.create({ layout, depth: 0 }, text ? [schema.text(text)] : []);
const doc = (...ps: any[]) => schema.nodes.doc.create(null, ps);

it('a new LaTeX document (title, author, an empty paragraph), a blank one, a new Markdown one', () => {
  editorContext.meta = null;
  const tex = doc(par('Title', 'Survey paper'), par('Author', 'Admin'), par('Standard'));
  expect(emptyBodyParagraph(tex, false)).toBe(tex.child(0).nodeSize + tex.child(1).nodeSize);
  expect(emptyBodyParagraph(doc(par('Standard')), false)).toBe(0);
  expect(emptyBodyParagraph(doc(par('Section', 'Notes'), par('Standard')), true)).not.toBeNull();
});

it('not once there is text, nor in an empty paragraph after some, nor after a heading of a LaTeX document', () => {
  editorContext.meta = null;
  expect(emptyBodyParagraph(doc(par('Title', 'T'), par('Standard', 'x')), false)).toBeNull();
  expect(emptyBodyParagraph(doc(par('Title', 'T'), par('Standard', 'Some text.'), par('Standard')), false)).toBeNull();
  expect(emptyBodyParagraph(doc(par('Section', 'Intro'), par('Standard')), false)).toBeNull();
  expect(emptyBodyParagraph(doc(par('Section', 'A'), par('Section', 'B'), par('Standard')), true)).toBeNull();
  expect(emptyBodyParagraph(doc(par('Title', 'T'), par('Section')), false)).toBeNull();
});

it('the class\'s title block when its layouts are known; the decoration comes and goes with the text', () => {
  editorContext.meta = { layouts: [{ name: 'ICML Title', inTitle: true }, { name: 'Title', inTitle: true }] } as never;
  expect(emptyBodyParagraph(doc(par('ICML Title', 'T'), par('Standard')), false)).not.toBeNull();
  editorContext.meta = null;
  let s = EditorState.create({ doc: doc(par('Title', 'T'), par('Standard')), plugins: [startWritingPlugin()] });
  const shown = (st: EditorState) => (st.plugins[0].getState(st) as any).find().map((d: any) => d.type.attrs['data-placeholder']);
  expect(shown(s)).toEqual(['Start writing…']);
  const end = s.doc.content.size - 1;
  s = s.apply(s.tr.insertText('H', end));
  expect(shown(s)).toEqual([]);
  expect(s.doc.textContent).toBe('TH');
});
