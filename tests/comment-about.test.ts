// @vitest-environment happy-dom
/**
 * The Comments panel quotes what each comment is on (round 3 of the document survey): its card said
 * who and what, not where — with two threads on one page a person could not tell them apart without
 * clicking each. commentops.ts commentedText: the end of the text before the thread in its paragraph.
 */
import { expect, it } from 'vitest';
import { schema } from '@overlyx/core';
import { commentedText } from '../packages/client/src/editor/commentops';

const par = (...content: any[]) => schema.nodes.paragraph.create({ layout: 'Standard', depth: 0 }, content);
const thread = () => schema.nodes.inset.create({ name: 'Note', arg: 'Comment', params: '[]', status: 'open' }, [par(schema.text('Admin (2026-12-05 15:48):')), par(schema.text('Which three?'))]);

it('the words before the thread, a formula as its TeX, cut at a word with … in front', () => {
  const doc = schema.nodes.doc.create(null, [
    par(schema.text('We compare'), thread(), schema.text(' three models.')),
    par(schema.text('The loss is '), schema.nodes.math_inline.create({ latex: 'L=\\sum_i \\ell_i' }), thread()),
    par(schema.text('A long sentence that goes on and on before it reaches the words commented on here'), thread()),
  ]);
  const at: number[] = [];
  doc.descendants((n, pos) => { if (n.type.name === 'inset') at.push(pos); return n.type.name !== 'inset'; });
  expect(at.map(p => commentedText(doc, p))).toEqual(['We compare', 'The loss is L=\\sum_i \\ell_i', '…before it reaches the words commented on here']);
});
