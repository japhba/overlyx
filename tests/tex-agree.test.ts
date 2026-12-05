/**
 * The .tex reader and writer agree: what the reader makes of the author's LaTeX, the writer writes
 * back as the same LaTeX — the case of a paragraph written whole (new, split, joined, pasted, an
 * agent's edit, a patch that does not read back). One test per construct that did not.
 *   npx vitest run tests/tex-agree.test.ts
 */
import { describe, it, expect } from 'vitest';
import { parseTex, writeTex } from '../packages/core/src/tex/index.ts';
import { writeParagraphs } from '../packages/core/src/lyx/writer.ts';
import { walkInsets, plainText } from '../packages/core/src/lyx/ast.ts';
import { LYX_LAYOUTS } from './lyxlib.ts';

const opts = { layoutDir: LYX_LAYOUTS };
const doc = (body: string, pre = '', cls = 'article') => `\\documentclass{${cls}}\n${pre}\n\\begin{document}\n${body}\n\\end{document}\n`;
const bodyOf = (t: string) => t.slice(t.indexOf('\\begin{document}') + 16, t.lastIndexOf('\\end{document}')).trim();

/** parse → write → parse → write: the body written the first time, and the model and the text are fixpoints */
function roundTrip(src: string) {
  const p1 = parseTex(src, opts);
  const w1 = writeTex(p1.doc, { ...opts, fragment: p1.fragment }).text;
  const p2 = parseTex(w1, opts);
  const w2 = writeTex(p2.doc, { ...opts, fragment: p2.fragment }).text;
  expect(writeParagraphs(p2.doc.body)).toBe(writeParagraphs(p1.doc.body));
  expect(w2).toBe(w1);
  return { doc: p1.doc, text: w1, body: bodyOf(w1) };
}

describe('the author\'s LaTeX is written back as it was', () => {
  it('list options: \\begin{enumerate}[label=(\\alph*)], \\begin{itemize}[noitemsep]', () => {
    const r = roundTrip(doc('\\begin{enumerate}[label=(\\alph*)]\n\\item One\n\\item Two\n\\end{enumerate}\n\n\\begin{itemize}[noitemsep]\n\\item A\n\\end{itemize}', '\\usepackage{enumitem}'));
    expect(r.body).toContain('\\begin{enumerate}[label=(\\alph*)]\n\\item One');
    expect(r.body).toContain('\\begin{itemize}[noitemsep]\n\\item A');
  });

  it('options of commands whose layout declares none: \\footnote[3]{…}, \\title[short]{…}, braces in an option', () => {
    const r = roundTrip(doc('\\title[Short]{A long title}\n\\maketitle\n\nA\\footnote[3]{x} b.\n\n\\begin{itemize}[label={[}x{]}]\n\\item A\n\\end{itemize}'));
    expect(r.body).toContain('\\title[Short]{A long title}');
    expect(r.body).toContain('A\\footnote[3]{x} b.');
    expect(r.body).toContain('\\begin{itemize}[label={[}x{]}]');
  });

  it('a URL is literal: ~, %, #, braces and backslashes in \\url{} and \\href{}', () => {
    const urls = '\\url{http://x.org/~me/a} \\url{http://x.org/a%20b} rest \\url{http://x.org/{a}b\\c_d#e&f}';
    const r = roundTrip(doc(`See ${urls}.\n\nSee \\href{http://x.org/~me/a%20b}{my page} rest.`, '\\usepackage{hyperref}'));
    expect(r.body).toContain(`See ${urls}.`);
    expect(r.body).toContain('See \\href{http://x.org/~me/a\\%20b}{my page} rest.');
    // the editor shows the URL as it is
    const shown = [...walkInsets(r.doc.body)].filter(x => x.inset.type === 'Text' && x.inset.arg === 'URL').map(x => plainText((x.inset as { paragraphs: never }).paragraphs));
    expect(shown).toEqual(['http://x.org/~me/a', 'http://x.org/a%20b', 'http://x.org/{a}b\\c_d#e&f']);
  });

  it('formatted references keep their command: \\autoref, \\prettyref, \\secref, \\cref', () => {
    const refs = 'See \\autoref{sec:a}, \\autoref*{b}, \\prettyref{sec:a}, \\secref{a}, \\cref{sec:a} and \\ref{x}.';
    expect(roundTrip(doc(refs, '\\usepackage{hyperref}')).body).toBe(refs);
    // whatever the document's own choice for references made in the editor
    expect(roundTrip(doc(refs, '\\usepackage{hyperref}\n\\usepackage{cleveref}')).body).toBe(refs);
  });

  it('a minipage without a position is centred, as in LaTeX (not top-aligned)', () => {
    const r = roundTrip(doc('A \\begin{minipage}{3cm} x \\end{minipage} B \\begin{minipage}[t]{3cm} y \\end{minipage}'));
    const boxes = [...walkInsets(r.doc.body)].filter(x => x.inset.type === 'Text' && x.inset.name === 'Box').map(x => (x.inset as { params: string[] }).params.find(p => p.startsWith('position ')));
    expect(boxes).toEqual(['position "c"', 'position "t"']);
    expect(r.body).toContain('\\begin{minipage}[c]{3cm}');
    expect(r.body).toContain('\\begin{minipage}[t]{3cm}');
  });

  it('a definition local to a group or an environment stays local (not \\global\\long\\def), its group stays', () => {
    const src = 'A {\\renewcommand{\\arraystretch}{1.2} x} B {\\def\\x{y} F} and\n\n\\begin{table}\n\\renewcommand{\\arraystretch}{1.5}\n\\begin{tabular}{l}\na\n\\end{tabular}\n\\end{table}';
    const r = roundTrip(doc(src));
    expect(r.body).toContain('A {\\renewcommand{\\arraystretch}{1.2} x} B {\\def\\x{y} F} and');
    expect(r.body).toContain('\\begin{table}\n\\renewcommand{\\arraystretch}{1.5}');
    expect(r.body).not.toContain('\\global\\long\\def\\arraystretch');
    // a definition at the top level is still the document's math macro
    const top = parseTex(doc('A \\newcommand{\\R}{r} B {\\newcommand{\\S}{s} C}'), opts).doc;
    expect([...walkInsets(top.body)].filter(x => x.inset.type === 'FormulaMacro').map(x => (x.inset as { lines: string[] }).lines[0])).toEqual(['\\newcommand{\\R}{r}']);
  });

  it('a group around raw LaTeX keeps its braces: {\\mymacro} text, {\\setlength…}, \\frame<1>{…}', () => {
    const src = 'I use {\\mymacro} daily, {\\setlength{\\parskip}{0pt} x} y, w{a\\foo b}c and {\\small s} t, {\\it Key\\/}: x.';
    expect(roundTrip(doc(src)).body).toBe('I use {\\mymacro} daily, {\\setlength{\\parskip}{0pt} x} y, w{a\\foo b}c and {\\small s} t, \\textit{Key\\/}: x.');
  });

  it('\\begingroup … \\endgroup scopes what is declared in it, like braces', () => {
    const r = roundTrip(doc('A \\begingroup\\small small\\endgroup{} normal.\n\nB \\begingroup\\centering c\\par\\endgroup{} d.\n\nE \\begingroup\\foo e\\endgroup\\ f.'));
    // the size and the alignment end with the group
    const small = r.doc.body[0].items.filter(it => it.kind === 'text').map(it => [(it as { text: string }).text, it.font.size]);
    expect(small).toEqual([['A ', undefined], ['small', 'small'], [' normal.', undefined]]);
    expect(r.doc.body.map(p => p.params.align)).toEqual([undefined, 'center', undefined, undefined]);
    expect(r.body).toContain('A \\begingroup{\\small small}\\endgroup{} normal.');
    expect(r.body).toContain('E \\begingroup\\foo e\\endgroup\\ f.');
  });

  it('raw LaTeX that ends in a control word is never glued to the letters after it', () => {
    // (\centering, modelled as the paragraph's alignment, was what ended the control word)
    const r = roundTrip(doc('B \\mycmd\\centering c\\par'));
    expect(r.body).not.toMatch(/\\mycmdc/);
    expect(r.body).toMatch(/\\mycmd c/);
  });

  it('a tracked change inside a URL stays a tracked change', () => {
    const r = roundTrip(doc('See \\url{a\\lyxadded{Ann}{Mon Jan  5 10:00:00 2026}{x~y}b\\lyxdeleted{Ann}{Mon Jan  5 10:00:00 2026}{old}c}.'));
    expect(r.body).toContain('\\url{a\\lyxadded{Ann}{Mon Jan  5 10:00:00 2026}{x~y}b\\lyxdeleted{Ann}{Mon Jan  5 10:00:00 2026}{old}c}');
    const url = [...walkInsets(r.doc.body)].find(x => x.inset.type === 'Text' && x.inset.arg === 'URL')!.inset as { paragraphs: { items: { kind: string; text?: string; change?: { type: string } }[] }[] };
    expect(url.paragraphs[0].items.map(it => [it.text, it.change?.type])).toEqual([['a', undefined], ['x~y', 'inserted'], ['b', undefined], ['old', 'deleted'], ['c', undefined]]);
  });

  it('natbib\'s citation commands stay theirs where the class or a style file loads natbib (\\citeauthor, \\citeyearpar, revtex)', () => {
    // the conference style is not in reach of the reader (not in the project): only the commands tell
    let r = roundTrip(doc('\\citeauthor{a} (\\citeyear{a}), \\citeyearpar{b}, \\citealt{c} and \\cite{d}.', '\\usepackage{icml2026}'));
    expect(r.body).toBe('\\citeauthor{a} (\\citeyear{a}), \\citeyearpar{b}, \\citealt{c} and \\cite{d}.');
    // REVTeX has natbib built in (LyX: natbib-internal), without a package to test for
    r = roundTrip(doc('\\citeauthor{a} and \\cite{d}.', '', 'revtex4-2'));
    expect(r.body).toBe('\\citeauthor{a} and \\cite{d}.');
    expect(r.text).not.toContain('{natbib}');
    // another package that has its own \citeauthor is not taken for natbib
    const p = parseTex(doc('\\citeauthor{a}.', '\\usepackage{apacite}'), opts);
    expect(writeTex(p.doc, opts).text).not.toContain('{natbib}');
  });

  it('an optional argument that holds paragraphs is read as the text it is: \\twocolumn[…] with an abstract or a title block', () => {
    const abstract = '\\twocolumn[\n\\begin{@twocolumnfalse}\n\\maketitle\n\\begin{abstract}\nWe study things.\n\\end{abstract}\n\\end{@twocolumnfalse}\n]\n\nBody text.';
    let r = roundTrip(doc(abstract, '\\title{T}'));
    expect(r.doc.body.filter(p => p.layout === 'Abstract').map(p => plainText([p]))).toEqual(['We study things.']);
    expect(r.body).toContain('\\twocolumn[');
    expect(r.body).toContain('\\begin{abstract}\nWe study things.\n\\end{abstract}');
    expect(r.body).toMatch(/\\end\{@twocolumnfalse\}\s*\]\s+Body text\./);
    // the same with a paragraph break inside; a ] inside braces does not close the argument, as in TeX
    r = roundTrip(doc('\\twocolumn[\n\\begin{center}\nA title {with a ] in braces}\n\\end{center}\n\nThe authors\n]\nBody.'));
    expect(r.body).toContain('A title with a {]} in braces');   // (the writer's protected bracket)
    expect(r.body).toMatch(/The authors\s*\]\s*Body\./);
    const ert = [...walkInsets(r.doc.body)].map(x => x.inset).filter(i => i.type === 'Text' && i.name === 'ERT').map(i => plainText((i as { paragraphs: never }).paragraphs));
    expect(ert.some(t => t.includes('with a'))).toBe(false);
    // an optional argument of options stays as written, raw
    r = roundTrip(doc('\\mybox[width=0.5\\linewidth]{Text}'));
    expect(r.body).toBe('\\mybox[width=0.5\\linewidth]{Text}');
  });

  it('braces inside an unknown command\'s argument stay: \\affiliation{organization={Dept, University}}, \\captionsetup{font={small,it}}', () => {
    const r = roundTrip(doc('\\affiliation[a]{organization={Department of Things, Some University},city={Town}}\n\n\\mycmd{The {TeX} book} and \\captionsetup{font={small,it}}.'));
    expect(r.body).toContain('\\affiliation[a]{organization={Department of Things, Some University},city={Town}}');
    expect(r.body).toContain('\\mycmd{The {TeX} book} and \\captionsetup{font={small,it}}.');
  });

  it('a title environment kept as raw LaTeX (elsarticle\'s frontmatter) is not opened a second time around the abstract', () => {
    const src = doc('\\begin{frontmatter}\n\\title{A Title}\n\\author[a]{First Author}\n\\affiliation[a]{organization={Some University, Dept},city={Town}}\n\\begin{abstract}\nThe abstract text.\n\\end{abstract}\n\\begin{keyword}\none \\sep two\n\\end{keyword}\n\\end{frontmatter}\n\n\\section{Introduction}\nBody text.', '', 'elsarticle');
    const r = roundTrip(src);
    expect(r.body.match(/\\begin\{frontmatter\}/g)).toHaveLength(1);
    expect(r.body.match(/\\end\{frontmatter\}/g)).toHaveLength(1);
    expect(r.body).toMatch(/\\begin\{abstract\}\s*The abstract text\.\s*\\end\{abstract\}\s*\\begin\{keyword\}/);
    expect(r.body).toContain('organization={Some University, Dept}');
    expect(r.body.indexOf('\\end{frontmatter}')).toBeLessThan(r.body.indexOf('\\section{Introduction}'));
  });

  it('title commands inside a note do not open a title block that the main text then closes', () => {
    const r = roundTrip(doc('%% @note\n%% \\author{Second Author}\n%% @end\n\n\\begin{frontmatter}\n\\title{T}\n\\end{frontmatter}\n\nText.', '', 'elsarticle'));
    const live = r.body.split('\n').filter(l => !l.startsWith('%'));
    expect(live.filter(l => /\\begin\{frontmatter\}/.test(l))).toHaveLength(live.filter(l => /\\end\{frontmatter\}/.test(l)).length);
    expect(r.body).toContain('%% \\author{Second Author}');
    // nor does a note inside the title block (REVTeX's abstract) get the \maketitle, commented out
    const t = roundTrip(doc('\\title{T}\n\\author{A}\n\\begin{abstract}\nShort.\n\\begin{description}\n\\item [{Usage}] Some purposes.%\n%% @note collapsed\n%% a remark\n%% @end\n\n\\end{description}\n\\end{abstract}\n\\maketitle\n\nText.', '', 'revtex4-1'));
    expect(t.body.split('\n').filter(l => l.includes('\\maketitle'))).toEqual(['\\maketitle']);
    expect(t.body.indexOf('\\maketitle')).toBeGreaterThan(t.body.indexOf('\\end{abstract}'));
  });
});
