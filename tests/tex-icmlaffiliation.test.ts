// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { lyxToPmNode, plainText, walkInsets } from '../packages/core/src/index.ts';
import { parseTex, writeTex, writeTexPreserving } from '../packages/core/src/tex/index.ts';
import { InsetView } from '../packages/client/src/editor/nodeviews/inset.ts';
import { argumentLabel } from '../packages/client/src/editor/layouts.ts';

const source = (body: string, preamble = '') =>
  `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`;
const affiliations = (text: string) => [...walkInsets(parseTex(text).doc.body)].map(x => x.inset)
  .filter(i => i.type === 'Text' && i.name === 'Flex' && i.arg === 'ICML Affiliation');

describe('ICML affiliations in text', () => {
  it('renders editable institution text and preserves its preceding key', () => {
    const src = source(String.raw`\icmlaffiliation{institute}{Department of \textbf{Examples}} Next.`);
    const parsed = parseTex(src);
    const [affiliation] = affiliations(src);
    if (affiliation?.type !== 'Text') throw new Error('Expected an affiliation inset');
    const text = affiliation.paragraphs[0].items.filter(i => i.kind === 'text');
    expect(text.map(i => i.text).join('')).toBe('Department of Examples');
    expect(text.some(i => i.font.series === 'bold')).toBe(true);
    const key = affiliation.paragraphs[0].items[0];
    if (key?.kind !== 'inset' || key.inset.type !== 'Text') throw new Error('Expected key argument');
    expect(key.inset.name).toBe('Argument');
    expect(key.inset.arg).toBe('1');
    expect(plainText(key.inset.paragraphs)).toBe('institute');
    expect(argumentLabel('inset:ICML Affiliation', '1')).toBe('Affiliation key');
    expect([...walkInsets(parsed.doc.body)].some(x => x.inset.type === 'Text' && x.inset.name === 'ERT')).toBe(false);

    let shown = false;
    lyxToPmNode(parsed.doc).descendants(node => {
      if (node.type.name !== 'inset' || node.attrs.name !== 'Flex') return;
      const view = new InsetView(node, {} as never, () => undefined);
      expect(view.label.textContent).toBe('ICML Affiliation');
      expect(view.dom.classList.contains('open')).toBe(true);
      expect(view.contentDOM.contentEditable).not.toBe('false');
      shown = true;
    });
    expect(shown).toBe(true);
    const saved = writeTex(parsed.doc).text;
    expect(saved).toContain(String.raw`\icmlaffiliation{institute}{Department of \textbf{Examples}} Next.`);
    expect(writeTex(parseTex(saved).doc).text).toBe(saved);
    expect(writeTexPreserving(parsed.doc, { base: src, parse: t => parseTex(t), write: d => writeTex(d) }).text).toBe(src);
  });

  it('keeps separate affiliations and empty arguments', () => {
    const src = source(String.raw`\icmlaffiliation{first}{First Institute}
\icmlaffiliation{}{Second Institute}
\icmlaffiliation{empty}{}`);
    expect(affiliations(src)).toHaveLength(3);
    const saved = writeTex(parseTex(src).doc).text;
    expect(saved).toContain(String.raw`\icmlaffiliation{first}{First Institute}`);
    expect(saved).toContain(String.raw`\icmlaffiliation{}{Second Institute}`);
    expect(saved).toContain(String.raw`\icmlaffiliation{empty}{}`);
    expect(writeTex(parseTex(saved).doc).text).toBe(saved);
  });

  it('preserves a document-defined command with the same name', () => {
    const src = source(String.raw`\icmlaffiliation{Custom}`, String.raw`\newcommand{\icmlaffiliation}[1]{#1}`);
    expect(affiliations(src)).toHaveLength(0);
    expect(writeTex(parseTex(src).doc).text).toContain(String.raw`\icmlaffiliation{Custom}`);
  });
});
