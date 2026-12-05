// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { lyxToPmNode, walkInsets } from '../packages/core/src/index.ts';
import { parseTex, writeTex, writeTexPreserving } from '../packages/core/src/tex/index.ts';
import { InsetView } from '../packages/client/src/editor/nodeviews/inset.ts';

const source = (body: string, preamble = '') =>
  `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`;
const titles = (text: string) => [...walkInsets(parseTex(text).doc.body)].map(x => x.inset)
  .filter(i => i.type === 'Text' && i.name === 'Flex' && i.arg === 'ICML Title');

describe('ICML titles in text', () => {
  it('renders an editable title with formatting and math, preserving the ICML command', () => {
    const src = source(String.raw`\icmltitle{A \textbf{study} of $x^2$} Next.`);
    const parsed = parseTex(src);
    const [title] = titles(src);
    if (title?.type !== 'Text') throw new Error('Expected a title inset');
    const text = title.paragraphs[0].items.filter(i => i.kind === 'text');
    expect(text.map(i => i.text).join('')).toBe('A study of ');
    expect(text.some(i => i.text === 'study' && i.font.series === 'bold')).toBe(true);
    expect([...walkInsets(title.paragraphs)].some(x => x.inset.type === 'Formula' && x.inset.inline)).toBe(true);
    expect([...walkInsets(parsed.doc.body)].some(x => x.inset.type === 'Text' && x.inset.name === 'ERT')).toBe(false);

    let shown = false;
    lyxToPmNode(parsed.doc).descendants(node => {
      if (node.type.name !== 'inset' || node.attrs.name !== 'Flex') return;
      const view = new InsetView(node, {} as never, () => undefined);
      expect(view.label.textContent).toBe('ICML Title');
      expect(view.dom.classList.contains('open')).toBe(true);
      expect(view.contentDOM.contentEditable).not.toBe('false');
      shown = true;
    });
    expect(shown).toBe(true);
    const saved = writeTex(parsed.doc).text;
    expect(saved).toContain(String.raw`\icmltitle{A \textbf{study} of $x^2$} Next.`);
    expect(saved).not.toContain(String.raw`\maketitle`);
    expect(writeTex(parseTex(saved).doc).text).toBe(saved);
    expect(writeTexPreserving(parsed.doc, { base: src, parse: t => parseTex(t), write: d => writeTex(d) }).text).toBe(src);

    const editable = [...walkInsets(parsed.doc.body)].map(x => x.inset)
      .find(i => i.type === 'Text' && i.name === 'Flex' && i.arg === 'ICML Title');
    if (editable?.type !== 'Text') throw new Error('Expected an editable title');
    editable.paragraphs[0].items = [{ kind: 'text', text: 'Revised title', font: {} }];
    expect(writeTex(parsed.doc).text).toContain(String.raw`\icmltitle{Revised title} Next.`);
  });

  it('keeps empty titles', () => {
    const src = source(String.raw`\icmltitle{}`);
    expect(titles(src)).toHaveLength(1);
    const saved = writeTex(parseTex(src).doc).text;
    expect(saved).toContain(String.raw`\icmltitle{}`);
    expect(writeTex(parseTex(saved).doc).text).toBe(saved);
  });

  it('is a title when the conference style in the project defines the command (as every ICML paper ships icml20xx.sty)', () => {
    const sty = String.raw`\ProvidesPackage{icml2026}\newcommand{\icmltitle}[1]{{\LARGE #1}}\newcommand{\icmlauthor}[2]{#1}`;
    const src = source(String.raw`\icmltitle{From the style} \icmlauthor{Ada Example}{uni}`, String.raw`\usepackage{icml2026}`);
    const doc = parseTex(src, { readFile: (f: string) => (f === 'icml2026.sty' ? sty : undefined) }).doc;
    const flex = [...walkInsets(doc.body)].map(x => x.inset).filter(i => i.type === 'Text' && i.name === 'Flex').map(i => (i as { arg: string }).arg);
    expect(flex).toEqual(['ICML Title', 'ICML Author']);
    expect(writeTexPreserving(doc, { base: src, parse: t => parseTex(t), write: d => writeTex(d) }).text).toBe(src);
  });

  it('preserves a document-defined command with the same name', () => {
    const src = source(String.raw`\icmltitle{Custom}`, String.raw`\newcommand{\icmltitle}[1]{#1}`);
    expect(titles(src)).toHaveLength(0);
    expect(writeTex(parseTex(src).doc).text).toContain(String.raw`\icmltitle{Custom}`);
  });
});
