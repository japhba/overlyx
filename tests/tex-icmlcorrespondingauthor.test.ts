// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { lyxToPmNode, plainText, walkInsets } from '../packages/core/src/index.ts';
import { parseTex, writeTex, writeTexPreserving } from '../packages/core/src/tex/index.ts';
import { InsetView } from '../packages/client/src/editor/nodeviews/inset.ts';
import { argumentLabel } from '../packages/client/src/editor/layouts.ts';

const source = (body: string, preamble = '') =>
  `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`;
const authors = (text: string) => [...walkInsets(parseTex(text).doc.body)].map(x => x.inset)
  .filter(i => i.type === 'Text' && i.name === 'Flex' && i.arg === 'ICML Corresponding Author');

describe('ICML corresponding authors in text', () => {
  it('renders an editable name and email and preserves both arguments', () => {
    const src = source(String.raw`\icmlcorrespondingauthor{Alex \textbf{Example}}{contact\_one@example.invalid} Next.`);
    const parsed = parseTex(src);
    const [author] = authors(src);
    if (author?.type !== 'Text') throw new Error('Expected a corresponding author inset');
    const name = author.paragraphs[0].items.filter(i => i.kind === 'text');
    expect(name.map(i => i.text).join('')).toBe('Alex Example');
    expect(name.some(i => i.font.series === 'bold')).toBe(true);
    const email = author.paragraphs[0].items.find(i => i.kind === 'inset');
    if (email?.kind !== 'inset' || email.inset.type !== 'Text') throw new Error('Expected email argument');
    expect(email.inset.name).toBe('Argument');
    expect(email.inset.arg).toBe('post:1');
    expect(plainText(email.inset.paragraphs)).toBe('contact_one@example.invalid');
    expect(argumentLabel('inset:ICML Corresponding Author', 'post:1')).toBe('Email');
    expect([...walkInsets(parsed.doc.body)].some(x => x.inset.type === 'Text' && x.inset.name === 'ERT')).toBe(false);

    let shown = 0;
    lyxToPmNode(parsed.doc).descendants(node => {
      if (node.type.name !== 'inset') return;
      const view = new InsetView(node, {} as never, () => undefined);
      if (node.attrs.name === 'Flex') expect(view.label.textContent).toBe('ICML Corresponding Author');
      expect(view.dom.classList.contains('open')).toBe(true);
      expect(view.contentDOM.contentEditable).not.toBe('false');
      shown++;
    });
    expect(shown).toBe(2);
    const saved = writeTex(parsed.doc).text;
    expect(saved).toContain(String.raw`\icmlcorrespondingauthor{Alex \textbf{Example}}{contact\_one@example.invalid} Next.`);
    expect(writeTex(parseTex(saved).doc).text).toBe(saved);
    expect(writeTexPreserving(parsed.doc, { base: src, parse: t => parseTex(t), write: d => writeTex(d) }).text).toBe(src);
  });

  it('keeps multiple corresponding authors and empty arguments', () => {
    const src = source(String.raw`\icmlcorrespondingauthor{Alex Example}{}
\icmlcorrespondingauthor{}{contact@example.invalid}`);
    expect(authors(src)).toHaveLength(2);
    const saved = writeTex(parseTex(src).doc).text;
    expect(saved).toContain(String.raw`\icmlcorrespondingauthor{Alex Example}{}`);
    expect(saved).toContain(String.raw`\icmlcorrespondingauthor{}{contact@example.invalid}`);
    expect(writeTex(parseTex(saved).doc).text).toBe(saved);
  });

  it('preserves a document-defined command with the same name', () => {
    const src = source(String.raw`\icmlcorrespondingauthor{Custom}`, String.raw`\newcommand{\icmlcorrespondingauthor}[1]{#1}`);
    expect(authors(src)).toHaveLength(0);
    expect(writeTex(parseTex(src).doc).text).toContain(String.raw`\icmlcorrespondingauthor{Custom}`);
  });
});
