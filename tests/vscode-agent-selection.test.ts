// @vitest-environment happy-dom
/** What the VS Code editor tells agents is highlighted (packages/vscode/src/webview/agentSelection.ts). */
import { describe, it, expect } from 'vitest';
import { AllSelection, EditorState, NodeSelection, TextSelection } from 'prosemirror-state';
import { schema } from '@overlyx/core';
import { documentSelection, paneSelection } from '../packages/vscode/src/webview/agentSelection.ts';
import { placeSelection } from '../packages/vscode/src/shared/agentSelection.ts';
import { describeSelection } from '../packages/vscode/src/agents/server.ts';

const n = schema.nodes;
const ref = () => n.command.create({ cmd: 'ref', params: JSON.stringify(['LatexCommand ref', 'reference "eq:m"']) });
const doc = n.doc.create(null, [
  n.paragraph.create(null, [schema.text('One '), n.math_inline.create({ latex: 'x^2' }), schema.text(' see '), ref()]),
  n.paragraph.create(null, [schema.text('Two')]),
]);
const view = (selection: (d: typeof doc) => TextSelection | NodeSelection | AllSelection) => ({ state: EditorState.create({ doc, selection: selection(doc) }), dom: document.body }) as never;
const file = 'One $x^2$ see \\ref{eq:m}\n\nTwo\n';
const spans = [{ start: 0, end: 24 }, { start: 26, end: 29 }];

describe('the highlight handed to agents', () => {
  it('has formulas and references in it', () => {
    expect(documentSelection(view(d => TextSelection.create(d, 1, d.child(0).nodeSize - 1)), null).text).toBe('One $x^2$ see \\ref{eq:m}');
  });
  it('a reference selected by itself is no empty selection', () => {
    const at = doc.child(0).nodeSize - 2;
    const s = documentSelection(view(d => NodeSelection.create(d, at)), null);
    expect(s.text).toBe('\\ref{eq:m}');
    expect(placeSelection(file, spans, s).startLine).toBe(1);
  });
  it('everything selected is every line', () => {
    const s = documentSelection(view(d => new AllSelection(d)), null);
    expect(placeSelection(file, spans, s)).toMatchObject({ startLine: 1, endLine: 3 });
  });
  it('part of a formula is that part', () => {
    const field = { hasFocus: () => true, latex: '$x^2$', topRow: () => 0, display: false, cursor: { selection: true, grabSelection: () => 'x' } };
    document.body.innerHTML = '<span class="lyx-math-inline"><input></span>'; document.querySelector('input')!.focus();
    const v = { ...(view(d => TextSelection.create(d, d.content.size - 1)) as object), posAtDOM: () => 5 };   // the cursor of the text was elsewhere
    const s = documentSelection(v as never, field as never);
    expect(s).toMatchObject({ text: 'x', where: 'formula', from: { block: 0 }, to: { block: 0 } });
    expect(describeSelection({ file: '/p/a.tex', at: 0, text: s.text, where: s.where }, '/p', 0)).toMatchObject({ selected_text: 'x', in: expect.stringContaining('formula') });
  });
  it('the TeX pane says its own lines', () => {
    document.body.innerHTML = '<div class="source-pane"><textarea class="source"></textarea></div>';
    const ta = document.querySelector('textarea')!;
    ta.value = file; ta.focus();
    ta.setSelectionRange(3, 3); expect(paneSelection()).toBeNull();
    ta.setSelectionRange(26, 29);
    expect(paneSelection()).toMatchObject({ text: 'Two', where: 'source', placed: { startLine: 3, endLine: 3, source: 'Two' } });
  });
});
