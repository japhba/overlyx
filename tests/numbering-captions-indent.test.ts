// @vitest-environment happy-dom
/**
 * What the numbering plugin (editor/plugins/numbering.ts) shows besides numbers (survey 5 Dec):
 *  - a caption's "Figure 1:" — the label reached the caption paragraph's ::before through
 *    attr(data-caption-label), which reads the paragraph's own attributes, so it was always empty;
 *    it goes as the custom property --caption-label (as footnotes' --fn-number);
 *  - no indentation for the paragraph after a heading, a list or a quote (LyX NextNoIndent, as LyX's
 *    screen and LaTeX's output have it) — the editor indented them beside a PDF that does not.
 */
import { expect, it } from 'vitest';
import { EditorState } from 'prosemirror-state';
import type { DecorationSet } from 'prosemirror-view';
import { schema } from '@overlyx/core';
import { numberingPlugin, numberingKey } from '../packages/client/src/editor/plugins/numbering';
import { editorContext } from '../packages/client/src/editor/context';

const par = (layout: string, text = '', depth = 0, ...more: any[]) => schema.nodes.paragraph.create({ layout, depth }, [...(text ? [schema.text(text)] : []), ...more]);
const caption = (text: string) => schema.nodes.inset.create({ name: 'Caption', arg: 'Standard', params: '[]' }, [par('Plain Layout', text)]);
const float = (arg: string, text: string) => schema.nodes.inset.create({ name: 'Float', arg, params: '[]', status: 'open' }, [par('Plain Layout', 'picture'), par('Plain Layout', '', 0, caption(text))]);
const decos = (doc: any) => (numberingKey.getState(EditorState.create({ doc, plugins: [numberingPlugin()] })) as DecorationSet).find().map(d => ({ from: d.from, attrs: (d as any).type.attrs as Record<string, string> }));

it('a caption carries its label as --caption-label for the CSS', () => {
  const doc = schema.nodes.doc.create(null, [par('Standard', 'Text', 0, float('figure', 'A plot')), par('Standard', 'More', 0, float('table', 'Numbers'))]);
  const styles = decos(doc).map(d => d.attrs.style).filter(s => s?.includes('--caption-label'));
  expect(styles).toEqual(['--caption-label:"Figure 1:"', '--caption-label:"Table 1:"']);
});

const noIndent = (doc: any) => {
  const out: string[] = [];
  const ds = decos(doc);
  doc.forEach((n: any, off: number) => { if (ds.some(d => d.from === off && /lyx-nextnoindent/.test(d.attrs.class ?? ''))) out.push(n.textContent); });
  return out;
};

it('the paragraph after a heading, a list (at its depth) or a quote is not indented; others are', () => {
  editorContext.meta = null;
  const doc = schema.nodes.doc.create(null, [
    par('Section', 'Introduction'),
    par('Standard', 'first after the heading'),
    par('Standard', 'second, indented'),
    par('Itemize', 'an item'),
    par('Standard', 'nested in the item', 1),
    par('Itemize', 'another item'),
    par('Standard', 'after the list'),
    par('Quote', 'a quote'),
    par('Standard', 'after the quote'),
    par('Subsection', 'Method'),
    par('Standard', 'after the subsection'),
  ]);
  expect(noIndent(doc)).toEqual(['first after the heading', 'after the list', 'after the quote', 'after the subsection']);
});

it('the document\'s layouts decide when known', () => {
  editorContext.meta = { layouts: [{ name: 'Section', nextNoIndent: false }, { name: 'Remark', nextNoIndent: true }] } as never;
  const doc = schema.nodes.doc.create(null, [par('Section', 'Intro'), par('Standard', 'after the heading'), par('Remark', 'r'), par('Standard', 'after the remark')]);
  expect(noIndent(doc)).toEqual(['after the remark']);
  editorContext.meta = null;
});
