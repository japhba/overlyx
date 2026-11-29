// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { lyxToPmNode, paramMap, plainText, unquote, walkInsets } from '../packages/core/src/index.ts';
import { parseTex, writeTex, writeTexPreserving } from '../packages/core/src/tex/index.ts';
import { InsetView } from '../packages/client/src/editor/nodeviews/inset.ts';

const source = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

describe('framed text', () => {
  it.each([
    ['\\framebox{Text}', '', 'c', '\\fbox{Text}'],
    ['\\fbox{Text}', '', 'c', '\\fbox{Text}'],
    ['\\framebox[3cm]{Text}', '3cm', 'c', '\\framebox[3cm]{Text}'],
    ['\\framebox[0.5\\linewidth][r]{Text}', '50line%', 'r', '\\framebox[0.5\\linewidth][r]{Text}'],
    ['\\framebox[0pt][l]{Text}', '0pt', 'l', '\\framebox[0pt][l]{Text}'],
  ])('reads %s as an editable framed box and saves its options', (tex, width, align, written) => {
    const src = source(`Before ${tex} after.`);
    const parsed = parseTex(src);
    const insets = [...walkInsets(parsed.doc.body)].map(x => x.inset);
    expect(insets.some(i => i.type === 'Text' && i.name === 'ERT')).toBe(false);
    const boxes = insets.filter(i => i.type === 'Text' && i.name === 'Box');
    expect(boxes).toHaveLength(1);
    const box = boxes[0];
    if (box.type !== 'Text') throw new Error('Expected a text box');
    expect(box.arg).toBe('Boxed');
    expect(plainText(box.paragraphs)).toBe('Text');
    const params = paramMap(box.params);
    expect(params.get('has_inner_box')).toBe('0');
    expect(unquote(params.get('width'))).toBe(width);
    expect(unquote(params.get('hor_pos'))).toBe(align);
    const pm = lyxToPmNode(parsed.doc);
    let shown = false;
    pm.descendants(node => {
      if (node.type.name !== 'inset') return;
      const view = new InsetView(node, {} as never, () => undefined);
      expect(view.dom.classList.contains('lyx-inset-box-boxed')).toBe(true);
      expect(view.dom.classList.contains('open')).toBe(true);
      expect(view.contentDOM.contentEditable).not.toBe('false');
      shown = true;
    });
    expect(shown).toBe(true);
    const saved = writeTex(parsed.doc).text;
    expect(saved).toContain(written);
    expect(saved).toContain('after.');
    expect(writeTex(parseTex(saved).doc).text).toBe(saved);
    expect(writeTexPreserving(parsed.doc, { base: src, parse: t => parseTex(t), write: d => writeTex(d) }).text).toBe(src);
  });

  it('keeps formatted text, formulas and nested boxes as editable content', () => {
    const parsed = parseTex(source('\\framebox{A \\textbf{bold} word, $x^2$ and \\fbox{inner}}'));
    const insets = [...walkInsets(parsed.doc.body)].map(x => x.inset);
    expect(insets.filter(i => i.type === 'Text' && i.name === 'Box')).toHaveLength(2);
    expect(insets.some(i => i.type === 'Text' && i.name === 'ERT')).toBe(false);
    expect(insets.some(i => i.type === 'Formula')).toBe(true);
    const saved = writeTex(parsed.doc).text;
    expect(saved).toContain('\\textbf{bold}');
    expect(saved).toContain('\\fbox{inner}');
    expect(writeTex(parseTex(saved).doc).text).toBe(saved);
  });
});
