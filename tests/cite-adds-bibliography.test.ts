/**
 * A citation inserted into a document without a bibliography printed [?] in the PDF while the editor
 * showed "[Vaswani and Shazeer 2017]". The citation dialog's Insert now adds a BibTeX bibliography of
 * the cited entries' .bib files at the end of the document, in the same step (one undo takes both).
 */
import { describe, it, expect } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { history, undo } from 'prosemirror-history';
import { schema } from '@overlyx/core';
import { insertCiteWithBibliography, hasBibliography } from '../packages/client/src/editor/commands';

const par = (text: string, layout = 'Standard', content?: any[]) => schema.nodes.paragraph.create({ layout }, content ?? (text ? [schema.text(text)] : []));
const bibtex = (files: string) => schema.nodes.command.create({ cmd: 'bibtex', params: JSON.stringify(['LatexCommand bibtex', 'btprint "btPrintCited"', `bibfiles "${files}"`, 'options "plain"', 'encoding "default"', '']) });

function stateOf(children: any[]) {
  const doc = schema.nodes.doc.create(null, children);
  let s = EditorState.create({ doc, plugins: [history()] });
  return s.apply(s.tr.setSelection(TextSelection.create(s.doc, 1 + 'Attention'.length)));
}
const run = (s: EditorState, bib: { files: string[]; style: string } | null) => {
  let added = false;
  insertCiteWithBibliography(['vaswani2017'], 'cite', '', '', bib, () => { added = true; })(s, tr => { s = s.apply(tr); });
  return { s, added };
};
const commands = (s: EditorState) => { const out: string[] = []; s.doc.descendants(n => { if (n.type.name === 'command') out.push(`${n.attrs.cmd}:${JSON.parse(n.attrs.params).find((p: string) => /^(key|bibfiles|options) /.test(p))}`); return true; }); return out; };

describe('the citation dialog adds a bibliography where there is none', () => {
  it('the citation and \\bibliography at the end, in one undoable step', () => {
    const s0 = stateOf([par('Attention is all you need.'), par('The end.')]);
    const { s, added } = run(s0, { files: ['cited'], style: 'plain' });
    expect(added).toBe(true);
    expect(commands(s)).toEqual(['citation:key "vaswani2017"', 'bibtex:bibfiles "cited"']);
    expect(s.doc.lastChild!.attrs.layout).toBe('Standard');
    expect(s.doc.childCount).toBe(3);
    let back = s;
    undo(s, tr => { back = s.apply(tr); });
    expect(back.doc.eq(s0.doc)).toBe(true);
  });
  it('into an empty last paragraph; several files', () => {
    const { s } = run(stateOf([par('Attention is all you need.'), par('')]), { files: ['refs', 'cited'], style: 'plainnat' });
    expect(s.doc.childCount).toBe(2);
    expect(commands(s)).toEqual(['citation:key "vaswani2017"', 'bibtex:bibfiles "refs,cited"']);
    expect(JSON.parse(s.doc.lastChild!.firstChild!.attrs.params)).toContain('options "plainnat"');
  });
  it('not where the document has a bibliography — a BibTeX inset, a thebibliography list, or one in TeX code', () => {
    const ert = schema.nodes.inset.create({ name: 'ERT', arg: '', status: 'open' }, [par('\\bibliography{refs}', 'Plain Layout')]);
    for (const tail of [par('', 'Standard', [bibtex('refs')]), par('Knuth 1984', 'Bibliography'), par('', 'Standard', [ert])]) {
      const s0 = stateOf([par('Attention is all you need.'), tail]);
      expect(hasBibliography(s0.doc)).toBe(true);
      const { s, added } = run(s0, { files: ['cited'], style: 'plain' });
      expect(added).toBe(false);
      expect(s.doc.childCount).toBe(2);
    }
  });
  it('nothing to add without a file (a child document, keys typed by hand): the citation alone', () => {
    const { s, added } = run(stateOf([par('Attention is all you need.')]), null);
    expect(added).toBe(false);
    expect(commands(s)).toEqual(['citation:key "vaswani2017"']);
  });
});
