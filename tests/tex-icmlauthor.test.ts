// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { lyxToPmNode, plainText, walkInsets } from '../packages/core/src/index.ts';
import { parseTex, writeTex, writeTexPreserving } from '../packages/core/src/tex/index.ts';
import { InsetView } from '../packages/client/src/editor/nodeviews/inset.ts';
import { argumentLabel } from '../packages/client/src/editor/layouts.ts';

const source = (body: string, preamble = '') =>
  `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`;
const authors = (text: string) => [...walkInsets(parseTex(text).doc.body)].map(x => x.inset)
  .filter(i => i.type === 'Text' && i.name === 'Flex' && i.arg === 'ICML Author');

describe('ICML authors in text', () => {
  it('renders an editable author name and keeps the trailing affiliation keys', () => {
    const src = source(String.raw`\icmlauthor{Alex \textbf{Example}}{equal,institute} Next.`);
    const parsed = parseTex(src);
    const [author] = authors(src);
    if (author?.type !== 'Text') throw new Error('Expected an author inset');
    const name = author.paragraphs[0].items.filter(i => i.kind === 'text');
    expect(name.map(i => i.text).join('')).toBe('Alex Example');
    expect(name.some(i => i.font.series === 'bold')).toBe(true);
    const affiliation = author.paragraphs[0].items.find(i => i.kind === 'inset');
    if (affiliation?.kind !== 'inset' || affiliation.inset.type !== 'Text') throw new Error('Expected affiliation argument');
    expect(affiliation.inset.name).toBe('Argument');
    expect(affiliation.inset.arg).toBe('post:1');
    expect(plainText(affiliation.inset.paragraphs)).toBe('equal,institute');
    expect(argumentLabel('inset:ICML Author', 'post:1')).toBe('Affiliations');
    expect([...walkInsets(parsed.doc.body)].some(x => x.inset.type === 'Text' && x.inset.name === 'ERT')).toBe(false);

    const pm = lyxToPmNode(parsed.doc);
    let shown = false;
    pm.descendants(node => {
      if (node.type.name !== 'inset' || node.attrs.name !== 'Flex') return;
      const view = new InsetView(node, {} as never, () => undefined);
      expect(view.label.textContent).toBe('ICML Author');
      expect(view.dom.classList.contains('open')).toBe(true);
      expect(view.contentDOM.contentEditable).not.toBe('false');
      shown = true;
    });
    expect(shown).toBe(true);
    const saved = writeTex(parsed.doc).text;
    expect(saved).toContain(String.raw`\icmlauthor{Alex \textbf{Example}}{equal,institute} Next.`);
    expect(writeTex(parseTex(saved).doc).text).toBe(saved);
    expect(writeTexPreserving(parsed.doc, { base: src, parse: t => parseTex(t), write: d => writeTex(d) }).text).toBe(src);
  });

  it('keeps multiple authors and empty affiliation arguments inside the author list', () => {
    const src = source(String.raw`\begin{icmlauthorlist}
\icmlauthor{Alex Example}{institute}
\icmlauthor{Morgan Sample}{}
\end{icmlauthorlist}`);
    expect(authors(src)).toHaveLength(2);
    const saved = writeTex(parseTex(src).doc).text;
    expect(saved).toContain(String.raw`\icmlauthor{Alex Example}{institute}`);
    expect(saved).toContain(String.raw`\icmlauthor{Morgan Sample}{}`);
    expect(saved).toContain(String.raw`\begin{icmlauthorlist}`);
    expect(saved).toContain(String.raw`\end{icmlauthorlist}`);
    expect(writeTex(parseTex(saved).doc).text).toBe(saved);
  });

  it('leaves a document-defined command of the same name as raw LaTeX', () => {
    const src = source(String.raw`\icmlauthor{Custom}`, String.raw`\newcommand{\icmlauthor}[1]{#1}`);
    expect(authors(src)).toHaveLength(0);
    expect(writeTex(parseTex(src).doc).text).toContain(String.raw`\icmlauthor{Custom}`);
  });
});
