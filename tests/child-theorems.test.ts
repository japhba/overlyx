/**
 * An \input chapter's theorems are its master's (round 4 of the document survey, 5 Dec): the master
 * declares \newtheorem{theorem}{Theorem} in its preamble, the chapter uses \begin{theorem}…; the
 * chapter's own tab read it as raw TeX around a paragraph, so a label in it named the section
 * ("\cref{thm:bound}" read "section 1", the PDF "theorem 1"). The reader now applies the master's
 * theorem declarations to a child; untouched, the child saves byte-identical, an edit writes the
 * environment back.
 */
import { expect, it } from 'vitest';
import { parseTex, writeTex, writeTexPreserving } from '../packages/core/src/tex/index.ts';

const master = String.raw`\documentclass{article}
\usepackage{amsthm}
\newtheorem{theorem}{Theorem}
\newtheorem{lemma}[theorem]{Lemma}
\begin{document}
\section{Intro}
Text.
\input{appendix}
\end{document}
`;
const child = String.raw`\section{Proofs}\label{sec:proofs}

\begin{theorem}\label{thm:bound}
  For every window the banded layer is a contraction.
\end{theorem}

See \cref{thm:bound}.
`;

it('a child document\'s \\begin{theorem} is the master\'s theorem, written back as it was', () => {
  const masterHeader = parseTex(master).doc.header.lines;
  const r = parseTex(child, { masterHeader });
  expect(r.fragment).toBe(true);
  expect(r.doc.body.map(p => p.layout)).toContain('Theorem');
  const opts = { fragment: true };
  const write = (d: typeof r.doc) => writeTex(d, opts);
  expect(writeTexPreserving(r.doc, { base: child, parse: t => parseTex(t, { masterHeader }), write }).text).toBe(child);
  const thm = r.doc.body.find(p => p.layout === 'Theorem')!;
  const t = thm.items.find(i => i.kind === 'text') as { text: string };
  t.text = t.text.replace('contraction', 'strict contraction');
  const edited = writeTexPreserving(r.doc, { base: child, parse: x => parseTex(x, { masterHeader }), write }).text;
  expect(edited).toContain('\\begin{theorem}');
  expect(edited).toContain('strict contraction');
  expect(edited).toContain('\\end{theorem}');
});
