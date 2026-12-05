// @vitest-environment happy-dom
/**
 * Cross-references in the Modern interface read as the PDF prints them (round 3 of the document
 * survey, 5 Dec): the numbering walk (editor/plugins/numbering.ts) records what each label names —
 * LaTeX's \@currentlabel where it stands — and puts it on the references; editor/refdisplay.ts makes
 * the text the reference's command and package print. A figure inserted above renumbers them at
 * once; typing elsewhere maps the decorations (no walk a keystroke).
 */
import { expect, it, describe } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import type { DecorationSet } from 'prosemirror-view';
import { schema } from '@overlyx/core';
import { numberingPlugin, numberingKey, documentNumbers, setDocumentNumbering } from '../packages/client/src/editor/plugins/numbering';
import { editorContext } from '../packages/client/src/editor/context';
import { referenceDisplay, refStyleOf, targetName, type LabelTarget } from '../packages/client/src/editor/refdisplay';

const par = (layout: string, text = '', depth = 0, ...more: any[]) => schema.nodes.paragraph.create({ layout, depth }, [...(text ? [schema.text(text)] : []), ...more]);
const label = (name: string) => schema.nodes.command.create({ cmd: 'label', params: JSON.stringify(['LatexCommand label', `name "${name}"`]) });
const ref = (name: string, cmd = 'ref', extra: string[] = []) => schema.nodes.command.create({ cmd: 'ref', params: JSON.stringify([`LatexCommand ${cmd}`, `reference "${name}"`, ...extra]) });
const caption = (text: string, ...more: any[]) => schema.nodes.inset.create({ name: 'Caption', arg: 'Standard', params: '[]' }, [par('Plain Layout', text, 0, ...more)]);
const float = (arg: string, text: string, lab: string) => schema.nodes.inset.create({ name: 'Float', arg, params: '[]', status: 'open' }, [par('Plain Layout', 'picture'), par('Plain Layout', '', 0, caption(text, label(lab)))]);
const display = (latex: string) => schema.nodes.math_display.create({ latex });

const stateOf = (doc: any) => EditorState.create({ doc, plugins: [numberingPlugin()] });
/** what each reference's decoration says its labels name */
const refTargets = (s: EditorState): Record<string, LabelTarget>[] => {
  const out: { from: number; t: Record<string, LabelTarget> }[] = [];
  (numberingKey.getState(s) as DecorationSet).find().forEach(d => { const r = (d.spec as any)?.olRef; if (r) out.push({ from: d.from, t: JSON.parse(r).t }); });
  return out.sort((a, b) => a.from - b.from).map(o => o.t);
};
const shown = (s: EditorState): string[] => {
  const texts: string[] = [];
  const decos = (numberingKey.getState(s) as DecorationSet).find();
  s.doc.descendants((n, pos) => {
    if (n.type.name !== 'command' || n.attrs.cmd !== 'ref') return;
    const d = decos.find(x => x.from === pos && (x.spec as any)?.olRef);
    const info = JSON.parse((d!.spec as any).olRef);
    texts.push(referenceDisplay(JSON.parse(n.attrs.params), info.t, JSON.parse(info.s)).text);
  });
  return texts;
};

describe('what a reference prints', () => {
  const labels = new Map<string, LabelTarget>([
    ['fig:cost', { counter: 'figure', num: '1', title: 'Cost' }],
    ['fig:b', { counter: 'figure', num: '2', title: 'B' }],
    ['eq:loss', { counter: 'equation', num: '2', title: '' }],
    ['sec:method', { counter: 'subsection', num: '3.1', title: 'Method' }],
    ['thm:main', { counter: 'theorem', num: '2', title: '' }],
  ]);
  const show = (name: string, cmd: string, extra: string[] = [], style = refStyleOf([])) =>
    referenceDisplay([`LatexCommand ${cmd}`, `reference "${name}"`, ...extra], labels, style).text;
  it('\\ref the bare number, \\eqref in parentheses, \\pageref a page mark, \\nameref the title', () => {
    expect(show('fig:cost', 'ref')).toBe('1');
    expect(show('sec:method', 'ref')).toBe('3.1');
    expect(show('eq:loss', 'eqref')).toBe('(2)');
    expect(show('fig:cost', 'pageref')).toBe('#');
    expect(show('sec:method', 'nameref')).toBe('Method');
  });
  it('formatted references name what they point at, as their package prints it', () => {
    // .tex documents write editor-made formatted references with prettyref (its \newrefformat by prefix)
    expect(show('fig:cost', 'formatted')).toBe('Figure 1');
    expect(show('eq:loss', 'formatted')).toBe('(2)');
    expect(show('thm:main', 'formatted')).toBe('Theorem 2');
    // \autoref (hyperref's names), \cref / \Cref (cleveref's defaults), refstyle
    expect(show('fig:cost', 'formatted', ['package "hyperref"'])).toBe('Figure 1');
    expect(show('sec:method', 'formatted', ['package "hyperref"'])).toBe('subsection 3.1');
    expect(show('eq:loss', 'formatted', ['package "hyperref"'])).toBe('Equation 2');
    expect(show('fig:cost', 'formatted', ['package "cleveref"'])).toBe('fig. 1');
    expect(show('fig:cost', 'formatted', ['package "cleveref"', 'caps "true"'])).toBe('Figure 1');
    expect(show('eq:loss', 'formatted', ['package "cleveref"', 'caps "true"'])).toBe('Equation (2)');
    expect(show('sec:method', 'formatted', ['package "cleveref"'], refStyleOf(['\\usepackage[capitalise]{cleveref}']))).toBe('Section 3.1');
    expect(show('fig:cost', 'formatted', ['package "cleveref"'], refStyleOf(['\\usepackage[capitalise]{cleveref}']))).toBe('Fig. 1');
    expect(show('tab:none', 'vref')).toBe('??');
    expect(referenceDisplay(['LatexCommand vref', 'reference "fig:cost"'], labels, refStyleOf(['\\crossref_package cleveref'])).text).toBe('fig. 1 on page #');
    expect(show('fig:cost,fig:b', 'formatted', ['package "cleveref"'])).toBe('figs. 1 and 2');
    expect(show('sec:method', 'formatted', ['package "refstyle"', 'caps "true"'])).toBe('Section 3.1');
  });
  it('a label found nowhere prints ??; one in another file shows its label', () => {
    expect(referenceDisplay(['LatexCommand ref', 'reference "fig:none"'], labels)).toMatchObject({ text: '??', missing: true });
    expect(referenceDisplay(['LatexCommand formatted', 'reference "fig:none"'], labels)).toMatchObject({ text: '??', missing: true });
    expect(referenceDisplay(['LatexCommand ref', 'reference "app:proof"'], labels, undefined, l => l === 'app:proof' ? 'appendix.tex' : null))
      .toEqual({ text: 'app:proof', missing: false, elsewhere: [{ label: 'app:proof', file: 'appendix.tex' }], uncertain: false });
  });
});

describe('the numbering walk knows what each label names', () => {
  editorContext.meta = null;
  const doc = () => schema.nodes.doc.create(null, [
    par('Section', 'Introduction', 0, label('sec:intro')),
    par('Standard', 'See ', 0, ref('fig:cost', 'formatted'), schema.text(', '), ref('eq:b', 'eqref'), schema.text(', '), ref('sec:m'), schema.text(', '), ref('it:two'), schema.text(', '), ref('thm:t', 'formatted'), schema.text(', '), ref('tab:n', 'formatted'), schema.text(' and '), ref('nope')),
    par('Standard', 'Text', 0, float('figure', 'Cost', 'fig:cost')),
    par('Standard', '', 0, display('\\begin{align}a&=b\\label{eq:a}\\\\c&=d\\nonumber\\\\e&=f\\label{eq:b}\\end{align}')),
    par('Section', 'Method'),
    par('Subsection', 'Setup', 0, label('sec:m')),
    par('Enumerate', 'one'),
    par('Enumerate', 'two', 0, label('it:two')),
    par('Theorem', 'A claim', 0, label('thm:t')),
    par('Standard', 'More', 0, float('table', 'Numbers', 'tab:n')),
  ]);
  it('sections, figures, equation rows, items, theorems, tables — and ?? for a missing label', () => {
    expect(shown(stateOf(doc()))).toEqual(['Figure 1', '(2)', '2.1', '2', 'Theorem 1', 'Table 1', '??']);
  });
  it('a figure inserted above renumbers the references at once', () => {
    let s = stateOf(doc());
    const at = s.doc.child(0).nodeSize + 1;   // the start of the second paragraph's text
    s = s.apply(s.tr.insert(at, float('figure', 'New', 'fig:new')));
    expect(shown(s)[0]).toBe('Figure 2');
    // a fresh walk agrees
    expect(refTargets(s)).toEqual(refTargets(stateOf(s.doc)));
  });
  it('typing elsewhere maps the decorations (no new walk), and a reference typed in is resolved', () => {
    let s = stateOf(doc());
    const before = (numberingKey.getState(s) as DecorationSet).find().filter(d => (d.spec as any)?.olRef);
    const end = s.doc.child(0).nodeSize + s.doc.child(1).nodeSize - 1;
    s = s.apply(s.tr.setSelection(TextSelection.create(s.doc, end)).insertText(' more'));
    const after = (numberingKey.getState(s) as DecorationSet).find().filter(d => (d.spec as any)?.olRef);
    expect(after.map(d => d.spec)).toEqual(before.map(d => d.spec));
    s = s.apply(s.tr.insert(s.tr.selection.from, ref('sec:intro', 'formatted')));
    expect(shown(s)).toEqual(['Figure 1', '(2)', '2.1', '2', 'Theorem 1', 'Table 1', '??', 'Section 1']);
  });
  it('the cross-reference dialog names the targets as the editor numbers them, an unlabelled formula by its number', () => {
    const d = schema.nodes.doc.create(null, [...doc().content.content, par('Standard', '', 0, display('\\begin{equation}x=1\\end{equation}'))]);
    const { labels, displays } = documentNumbers(d);
    expect(['fig:cost', 'eq:b', 'sec:m', 'it:two', 'thm:t', 'tab:n'].map(l => targetName(labels.get(l)!))).toEqual(['Figure 1', 'Equation (2)', 'Subsection 2.1', 'Item 2', 'Theorem 1', 'Table 1']);
    expect(displays.get(d.lastChild!.firstChild!)).toEqual(['3']);
  });
  it('a float\'s panels (subcaption\'s subfigure): captions (a), (b), their labels "1a", "1b", the float\'s own "Figure 1"', () => {
    const ert = (t: string) => schema.nodes.inset.create({ name: 'ERT', arg: '', params: '[]', status: 'collapsed' }, [par('Plain Layout', t)]);
    const panels = schema.nodes.inset.create({ name: 'Float', arg: 'figure', params: '[]', status: 'open' }, [
      par('Plain Layout', '', 0, ert('\\begin{subfigure}{0.48\\textwidth}'), caption('Memory.', label('fig:mem')), ert('\\end{subfigure}\\hfill'), ert('\\begin{subfigure}{0.48\\textwidth}'), caption('Ablation.', label('fig:abl')), ert('\\end{subfigure}')),
      par('Plain Layout', '', 0, caption('Both.', label('fig:both'))),
    ]);
    const d = schema.nodes.doc.create(null, [par('Standard', '', 0, panels), par('Standard', 'See ', 0, ref('fig:mem'), ref('fig:abl', 'formatted', ['package "cleveref"', 'caps "true"']), ref('fig:both', 'formatted'))]);
    const s = stateOf(d);
    expect(shown(s)).toEqual(['1a', 'Figure 1b', 'Figure 1']);
    const captions = (numberingKey.getState(s) as DecorationSet).find().map(x => (x as any).type.attrs['data-caption-label']).filter(Boolean);
    expect(captions).toEqual(['(a)', '(b)', 'Figure 1:']);
  });
});

describe('numbers as the PDF prints them (round 4)', () => {
  const tableFloat = (text: string, lab: string) => schema.nodes.inset.create({ name: 'Float', arg: 'table', params: '[]', status: 'open' }, [par('Plain Layout', '', 0, caption(text, label(lab)))]);
  const algo = (lab: string) => schema.nodes.inset.create({ name: 'Float', arg: 'algorithm', params: '[]', status: 'open' }, [par('Plain Layout', '', 0, caption('Search.', label(lab)))]);
  const longtable = (lab: string) => {
    const cell = (...c: any[]) => schema.nodes.table_cell.create(null, [par('Plain Layout', '', 0, ...c)]);
    const row = (...cells: any[]) => schema.nodes.table_row.create(null, cells);
    return schema.nodes.table.create({ features: JSON.stringify([['islongtable', 'true']]) }, [row(cell(caption('Every run.', label(lab)))), row(cell(schema.text('a')))]);
  };
  const captions = (s: EditorState) => (numberingKey.getState(s) as DecorationSet).find().map(x => (x as any).type.attrs['data-caption-label']).filter(Boolean);
  const header = (cls: string, ...pre: string[]) => [`\\textclass ${cls}`, '\\begin_preamble', ...pre, '\\end_preamble'];
  it('a longtable\'s caption is a table\'s (it was "Figure 1"), an algorithm float is numbered', () => {
    setDocumentNumbering(header('article'));
    const d = schema.nodes.doc.create(null, [par('Standard', '', 0, tableFloat('First.', 'tab:a')), par('Standard', '', 0, longtable('tab:sweep')), par('Standard', '', 0, algo('alg:s')),
      par('Standard', 'See ', 0, ref('tab:sweep', 'formatted', ['package "cleveref"', 'caps "true"']), ref('alg:s', 'formatted', ['package "cleveref"', 'caps "true"']))]);
    const s = stateOf(d);
    expect(captions(s)).toEqual(['Table 1:', 'Table 2:', 'Algorithm 1:']);
    expect(shown(s)).toEqual(['Table 2', 'Algorithm 1']);
  });
  it('book/report number figures and equations by chapter; \\numberwithin; \\newtheorem\'s shared and per-section counters', () => {
    editorContext.meta = { layouts: [{ name: 'Theorem', latexName: 'theorem' }, { name: 'Lemma', latexName: 'lemma' }, { name: 'Assumption', latexName: 'assumption' }] } as never;
    setDocumentNumbering(header('book'));
    let d = schema.nodes.doc.create(null, [par('Chapter', 'One'), par('Standard', '', 0, float('figure', 'A', 'fig:a')), par('Chapter', 'Two'), par('Standard', '', 0, float('figure', 'B', 'fig:b')),
      par('Standard', '', 0, display('\\begin{equation}x\\label{eq:x}\\end{equation}')), par('Standard', 'See ', 0, ref('fig:b'), ref('eq:x', 'eqref'))]);
    expect(shown(stateOf(d))).toEqual(['2.1', '(2.1)']);
    setDocumentNumbering(header('article', '\\numberwithin{equation}{section}', '\\newtheorem{theorem}{Theorem}[section]', '\\newtheorem{lemma}[theorem]{Lemma}', '\\newtheorem{assumption}{Assumption}'));
    d = schema.nodes.doc.create(null, [par('Section', 'One'), par('Section', 'Two'), par('Standard', '', 0, display('\\begin{equation}x\\label{eq:y}\\end{equation}')),
      par('Theorem', 'T', 0, label('thm:t')), par('Lemma', 'L', 0, label('lem:l')), par('Assumption', 'A', 0, label('as:a')), par('Section', 'Three'), par('Theorem', 'U', 0, label('thm:u')),
      par('Standard', 'See ', 0, ref('eq:y', 'eqref'), ref('thm:t'), ref('lem:l'), ref('as:a'), ref('thm:u'))]);
    expect(shown(stateOf(d))).toEqual(['(2.1)', '2.1', '2.2', '1', '3.1']);
    editorContext.meta = null;
    setDocumentNumbering(header('article'));
  });
  it('\\tag gives the number; subequations are (1a), (1b); a class that formats its sections (IEEEtran) is not claimed', () => {
    setDocumentNumbering(header('article'));
    const ert = (t: string) => schema.nodes.inset.create({ name: 'ERT', arg: '', params: '[]', status: 'collapsed' }, [par('Plain Layout', t)]);
    let d = schema.nodes.doc.create(null, [par('Standard', '', 0, display('\\begin{equation}x\\tag{A}\\label{eq:t}\\end{equation}')), par('Standard', '', 0, ert('\\begin{subequations}')),
      par('Standard', '', 0, display('\\begin{align}a&=b\\label{eq:s1}\\\\c&=d\\label{eq:s2}\\end{align}')), par('Standard', '', 0, ert('\\end{subequations}')),
      par('Standard', 'See ', 0, ref('eq:t', 'eqref'), ref('eq:s1', 'eqref'), ref('eq:s2'))]);
    expect(shown(stateOf(d))).toEqual(['(A)', '(1a)', '1b']);
    setDocumentNumbering(header('IEEEtran'));
    d = schema.nodes.doc.create(null, [par('Section', 'Intro', 0, label('sec:i')), par('Standard', 'See ', 0, ref('sec:i', 'formatted', ['package "cleveref"', 'caps "true"']))]);
    expect(shown(stateOf(d))).toEqual(['Section sec:i']);
    setDocumentNumbering(header('article'));
  });
  it('in a child document the captions, theorems and formulas show "#" where the master\'s count decides (the editor\'s own count was wrong)', () => {
    setDocumentNumbering(header('article'));
    editorContext.meta = { master: 'u/p/main.tex', layouts: [] } as never;
    const d = schema.nodes.doc.create(null, [par('Section', 'Proofs'), par('Theorem', 'T', 0, label('thm:bound')), par('Standard', '', 0, tableFloat('Every run.', 'tab:sweep')), par('Standard', '', 0, display('\\begin{equation}x\\end{equation}'))]);
    const all = (numberingKey.getState(stateOf(d)) as DecorationSet).find().map(x => (x as any).type.attrs);
    expect(all.map(a => a['data-label']).filter(x => x !== undefined)).toEqual(['', 'Theorem #.']);
    expect(all.map(a => a['data-caption-label']).filter(Boolean)).toEqual(['Table #:']);
    expect(all.map(a => a['data-eqnum']).filter(Boolean)).toEqual(['(#)']);
    editorContext.meta = null;
  });
  it('a label in raw TeX (a listing\'s [label=…]) is known but not numbered; \\autoref names a shared counter', () => {
    setDocumentNumbering(header('article', '\\newtheorem{theorem}{Theorem}', '\\newtheorem{lemma}[theorem]{Lemma}'));
    editorContext.meta = { layouts: [{ name: 'Theorem', latexName: 'theorem' }, { name: 'Lemma', latexName: 'lemma' }] } as never;
    const ert = (t: string) => schema.nodes.inset.create({ name: 'ERT', arg: '', params: '[]', status: 'collapsed' }, [par('Plain Layout', t)]);
    const d = schema.nodes.doc.create(null, [par('Standard', '', 0, ert('\\begin{lstlisting}[caption={A listing.},label={lst:a}]')), par('Theorem', 'T'), par('Lemma', 'L', 0, label('lem:x')),
      par('Standard', 'See ', 0, ref('lst:a'), ref('lst:a', 'formatted', ['package "cleveref"']), ref('lem:x', 'formatted', ['package "hyperref"']), ref('lem:x', 'formatted', ['package "cleveref"']))]);
    expect(shown(stateOf(d))).toEqual(['lst:a', 'lst:a', 'Theorem 2', 'lemma 2']);
    editorContext.meta = null;
    setDocumentNumbering(header('article'));
  });
  it('in a child document the numbers are its master\'s count, not the editor\'s: the label stands in', () => {
    const labels = new Map<string, LabelTarget>([['thm:bound', { counter: 'theorem', num: '1', title: '' }]]);
    expect(referenceDisplay(['LatexCommand formatted', 'reference "thm:bound"', 'package "cleveref"'], labels, refStyleOf([]), undefined, true)).toMatchObject({ text: 'theorem thm:bound', uncertain: true });
  });
});

