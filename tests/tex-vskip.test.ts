// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { lyxToPmNode, pmToLyxBody } from '../packages/core/src/convert.ts';
import { walkInsets } from '../packages/core/src/lyx/ast.ts';
import { parseTex, writeTex, writeTexPreserving } from '../packages/core/src/tex/index.ts';
import { LeafView } from '../packages/client/src/editor/nodeviews/leaf.ts';

const source = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

describe('\\vskip in text', () => {
  it.each([
    ['0.3in', '0.3in'], ['-2pt', '2pt'], ['6 pt plus 2pt minus 1pt', '6pt'], ['1em plus 1fil', '1em'],
  ])('draws %s as vertical space and preserves the primitive through editing', (glue, height) => {
    const src = source(`Before.\\vskip ${glue} After.`);
    const parsed = parseTex(src);
    expect(parsed.doc.body).toHaveLength(2);
    const insets = [...walkInsets(parsed.doc.body)].map(x => x.inset);
    expect(insets).toEqual([{ type: 'Leaf', name: 'VSpace', arg: glue, params: ['LatexCommand vskip'] }]);
    const pm = lyxToPmNode(parsed.doc);
    const node = pm.child(1).firstChild!;
    const view = new LeafView(node, {} as never, () => 1);
    expect(view.dom.classList.contains('lyx-vspace')).toBe(true);
    expect(view.dom.classList.contains('neg')).toBe(glue.startsWith('-'));
    expect(view.dom.textContent).toBe(`Vertical space (${glue})`);
    expect(view.dom.style.height).toBe(height);
    expect(view.dom.title).toBe(`\\vskip ${glue}`);
    view.destroy();

    const saved = writeTex({ ...parsed.doc, body: pmToLyxBody(pm) }).text;
    expect(saved).toContain(`Before.\n\n\\vskip ${glue}\\relax\nAfter.`);
    expect(writeTex(parseTex(saved).doc).text).toBe(saved);
    expect(writeTexPreserving(parsed.doc, { base: src, parse: t => parseTex(t), write: d => writeTex(d) }).text).toBe(src);
  });

  it.each([
    '\\customskip', '2pt plus \\customskip', '2pt minus \\customskip', '{2pt}', 'missing',
    '2pt\nplus 1pt', '2pt % a glue comment\nminus 1pt', '2pt plus1\\customskip',
  ])('keeps unsupported glue %s as raw LaTeX', glue => {
    const doc = parseTex(source(`\\vskip ${glue} After.`)).doc;
    const insets = [...walkInsets(doc.body)].map(x => x.inset);
    expect(insets.some(i => i.type === 'Leaf' && i.name === 'VSpace')).toBe(false);
    expect(insets.some(i => i.type === 'Text' && i.name === 'ERT')).toBe(true);
    expect(writeTex(doc).text).toContain('\\vskip');
  });
});
