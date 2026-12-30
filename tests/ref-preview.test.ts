// @vitest-environment happy-dom
/** What the hint over a cross-reference shows (editor/refpreview.ts): the nodes a label names. */
import { expect, it } from 'vitest';
import { schema } from '@overlyx/core';
import { previewNodes } from '../packages/client/src/editor/refpreview';

const par = (layout: string, text = '', depth = 0, ...more: any[]) => schema.nodes.paragraph.create({ layout, depth }, [...(text ? [schema.text(text)] : []), ...more]);
const label = (name: string) => schema.nodes.command.create({ cmd: 'label', params: JSON.stringify(['LatexCommand label', `name "${name}"`]) });
const inset = (name: string, arg: string, ...pars: any[]) => schema.nodes.inset.create({ name, arg, params: '[]', status: 'open' }, pars);
const docOf = (...pars: any[]) => schema.nodes.doc.create(null, pars);
const shown = (doc: any, name: string) => previewNodes(doc, name).map(p => { const n = doc.nodeAt(p)!; return n.type.name === 'paragraph' ? n.textContent : n.type.name === 'inset' ? n.attrs.name : n.type.name; });

it('a formula alone, a float whole, a footnote\'s text', () => {
  const doc = docOf(
    par('Standard', 'before', 0, schema.nodes.math_display.create({ latex: '\\begin{equation}x\\label{eq:a}\\end{equation}' })),
    par('Standard', '', 0, inset('Float', 'figure', par('Plain Layout', 'picture'), par('Plain Layout', '', 0, inset('Caption', 'Standard', par('Plain Layout', 'cap', 0, label('fig:a')))))),
    par('Standard', 'text', 0, inset('Foot', '', par('Plain Layout', 'note', 0, label('fn:a')))),
  );
  expect(shown(doc, 'eq:a')).toEqual(['math_display']);
  expect(shown(doc, 'fig:a')).toEqual(['Float']);
  expect(shown(doc, 'fn:a')).toEqual(['note']);
  expect(shown(doc, 'nowhere')).toEqual([]);
});

it('a heading with the start of its section, its label in it or on the next line', () => {
  const doc = docOf(par('Section', 'One', 0, label('s1')), par('Standard', 'a'), par('Standard', 'b'), par('Standard', 'c'),
    par('Section', 'Two'), par('Standard', '', 0, label('s2'), schema.text('begins')), par('Subsection', 'Three', 0, label('s3')), par('Subsection', 'Four'));
  expect(shown(doc, 's1')).toEqual(['One', 'a', 'b']);
  expect(shown(doc, 's2')).toEqual(['Two', 'begins']);
  expect(shown(doc, 's3')).toEqual(['Three']);
});

it('all of a theorem, one list item, one paragraph', () => {
  const doc = docOf(par('Standard', 'x'), par('Theorem', 'T1', 0, label('t')), par('Enumerate', 'in it', 1), par('Theorem', 'T2'), par('Proof', 'p'),
    par('Enumerate', 'i1', 0, label('i')), par('Standard', 'i1 more', 1), par('Enumerate', 'i2'), par('Standard', 'last', 0, label('p')));
  expect(shown(doc, 't')).toEqual(['T1', 'in it', 'T2']);
  expect(shown(doc, 'i')).toEqual(['i1', 'i1 more']);
  expect(shown(doc, 'p')).toEqual(['last']);
});
