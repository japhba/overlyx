/**
 * The VS Code extension host's document pipeline, without VS Code: parse a .tex file in a project
 * directory, round-trip it through the ProseMirror model (what the webview edits), build the
 * metadata — all against the LyX data files bundled with the extension (dist/lyxlib), which also
 * proves the asset copy is complete.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lyxToPm, pmToLyxBody, texHeadings, lyxAuthorId, addAuthor, getAuthors, type LyxDocument, type PMJSON } from '@overlyx/core';
import { parseDocumentText, writeDocumentText, includeResolver } from '../packages/vscode/src/host/texdoc.ts';
import { buildMeta } from '../packages/vscode/src/host/meta.ts';
import { childDocuments, collectFiles, findMaster, projectDirFor } from '../packages/vscode/src/host/project.ts';
import { LYX_LAYOUTS } from './lyxlib.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const bundledLayouts = path.resolve(here, '../packages/vscode/dist/lyxlib/layouts');
const layoutDir = fs.existsSync(bundledLayouts) ? bundledLayouts : LYX_LAYOUTS;

const MAIN = `\\documentclass{article}
\\newcommand{\\RR}{\\mathbb{R}}
\\newcommand{\\XX}{\\mathbb X}
\\input{macros}
\\usepackage{graphicx}
\\begin{document}

\\section{Introduction}

Functions on $\\RR$ are studied, see \\eqref{eq:main}.

\\begin{equation}
f(x)=x^{2}\\label{eq:main}
\\end{equation}

\\input{chapter.tex}

\\end{document}
`;
const CHILD = `\\section{Details}

More text with a formula $a+b$.
`;

let root: string;
let ctx: { root: string; layoutDir: string };

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'overlyx-vscode-test-'));
  fs.writeFileSync(path.join(root, 'main.tex'), MAIN);
  fs.writeFileSync(path.join(root, 'chapter.tex'), CHILD);
  fs.writeFileSync(path.join(root, 'macros.tex'), '\\newcommand{\\doubleX}{\\mathrm{X}}\n\\global\\long\\def\\XX{\\doubleX}\n');
  fs.writeFileSync(path.join(root, 'refs.bib'), '@article{knuth84, author={Donald E. Knuth}, title={Literate Programming}, year={1984}, journal={The Computer Journal}}\n');
  // a second paper in its own subdirectory, with a child one level deeper — for projectDirFor
  fs.mkdirSync(path.join(root, 'paper2', 'sections'), { recursive: true });
  fs.writeFileSync(path.join(root, 'paper2', 'main.tex'), MAIN.replace('chapter.tex', 'sections/intro.tex'));
  fs.writeFileSync(path.join(root, 'paper2', 'sections', 'intro.tex'), CHILD);
  fs.writeFileSync(path.join(root, 'loose.tex'), CHILD);
  ctx = { root, layoutDir };
});
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

describe("projectDirFor: the open file's directory is the project", () => {
  it('a document owns its own directory — the workspace root does not matter', () => {
    expect(projectDirFor(path.join(root, 'paper2', 'main.tex'), root)).toBe(path.join(root, 'paper2'));
    expect(projectDirFor(path.join(root, 'main.tex'), root)).toBe(root);
  });
  it("a child fragment adopts its master's directory (searched upward, workspace-bounded)", () => {
    expect(projectDirFor(path.join(root, 'paper2', 'sections', 'intro.tex'), root)).toBe(path.join(root, 'paper2'));
    expect(projectDirFor(path.join(root, 'chapter.tex'), root)).toBe(root);
  });
  it('a fragment with no master anywhere stays in its own directory', () => {
    fs.mkdirSync(path.join(root, 'notes'), { recursive: true });
    fs.writeFileSync(path.join(root, 'notes', 'scratch.tex'), 'Just a fragment.\n');
    expect(projectDirFor(path.join(root, 'notes', 'scratch.tex'), root)).toBe(path.join(root, 'notes'));
    // …and without a workspace bound there is no climbing at all
    expect(projectDirFor(path.join(root, 'paper2', 'sections', 'intro.tex'))).toBe(path.join(root, 'paper2', 'sections'));
  });
});

describe('vscode host document pipeline', () => {
  it('parses, round-trips through ProseMirror and writes stably', () => {
    const r = parseDocumentText(MAIN, ctx, 'main.tex');
    expect(r.fragment).toBe(false);
    // the round the webview takes: LyX AST → PM JSON → (editing) → PM → LyX AST → .tex
    const pm = lyxToPm(r.doc) as PMJSON;
    const doc2: LyxDocument = { ...r.doc, body: pmToLyxBody(pm) };
    const w1 = writeDocumentText(doc2, ctx, 'main.tex', false, includeResolver(ctx, 'main.tex'));
    // writing what was parsed back reproduces a stable file (2nd round byte-identical)
    const r2 = parseDocumentText(w1.text, ctx, 'main.tex');
    const w2 = writeDocumentText({ ...r2.doc, body: pmToLyxBody(lyxToPm(r2.doc) as PMJSON) }, ctx, 'main.tex', false, includeResolver(ctx, 'main.tex'));
    expect(w2.text).toBe(w1.text);
    // the content survived
    expect(w1.text).toContain('\\section{Introduction}');
    expect(w1.text).toContain('\\label{eq:main}');
    expect(w1.text).toContain('\\input{chapter.tex}');
  });

  it("a change typed in the editor keeps its author's name through the .tex (not \"Unknown\")", () => {
    const r = parseDocumentText(MAIN, ctx, 'main.tex');
    const pm = lyxToPm(r.doc) as PMJSON;
    // the webview's own change (EditorShell ownAuthorId) and the header line its update carries (localEditor withOwnAuthor)
    const id = lyxAuthorId('Ada Lovelace', '');
    const text = JSON.stringify(pm).match(/"text":"([^"]{4,})"/)![1];
    const marked = JSON.parse(JSON.stringify(pm).replace(`"text":"${text}"`, `"text":"${text}","marks":[{"type":"change","attrs":{"type":"inserted","author":${id},"time":1800000000}}]`));
    const header = { lines: [...r.doc.header.lines] };
    addAuthor(header, id, 'Ada Lovelace');
    const out = writeDocumentText({ ...r.doc, body: pmToLyxBody(marked), header }, ctx, 'main.tex', false, includeResolver(ctx, 'main.tex')).text;
    expect(out).toContain('\\lyxadded{Ada Lovelace}');
    // read back, the change is still under the same id: the editor goes on extending it, the name resolves
    expect(getAuthors(parseDocumentText(out, ctx, 'main.tex').doc.header)).toContainEqual(expect.objectContaining({ id, name: 'Ada Lovelace' }));
  });

  it('classifies files and finds the master of a child', () => {
    const files = collectFiles(root);
    const main = files.find(f => f.path === 'main.tex');
    const child = files.find(f => f.path === 'chapter.tex');
    expect(main?.kind).toBe('doc');
    expect(child?.kind).toBe('doc');   // included by a document
    expect(findMaster(root, 'chapter.tex')).toBe('main.tex');
    expect(findMaster(root, 'main.tex')).toBeNull();
    // fragments nobody includes: plain LaTeX sources — unless OverLyX wrote them (settings line)
    expect(files.find(f => f.path === 'loose.tex')?.kind).toBe('tex');
    expect(files.find(f => f.path === 'macros.tex')?.kind).toBe('tex');
    fs.writeFileSync(path.join(root, 'plan.tex'), '%% overlyx-settings: {"textclass":"article"}\n\n\\section{Plan}\nNotes edited on their own.\n');
    const plan = collectFiles(root).find(f => f.path === 'plan.tex');
    expect(plan?.kind).toBe('doc');
    expect(findMaster(root, 'plan.tex')).toBeNull();
  });

  it('parses a child document with its master header', () => {
    const r = parseDocumentText(CHILD, ctx, 'chapter.tex');
    expect(r.fragment).toBe(true);
  });

  it('builds metadata: layouts, macros, labels, bibliography', () => {
    const r = parseDocumentText(MAIN, ctx, 'main.tex');
    const meta = buildMeta({ ctx, project: 'proj', relPath: 'main.tex', lyx: r.doc, isChild: false, fileText: MAIN }) as any;
    expect(meta.textclass).toBe('article');
    expect(meta.layouts, 'layouts must load from the bundled LyX lib').toBeTruthy();
    expect((meta.layouts as any[]).some(l => l.name === 'Section')).toBe(true);
    expect(Object.keys(meta.macros)).toContain('RR');
    expect(meta.macros.XX.def).toBe('\\doubleX');
    expect((meta.labels as any[]).some(l => l.name === 'eq:main')).toBe(true);
    expect((meta.bib as any[]).some(b => b.key === 'knuth84')).toBe(true);   // .bib of the project (none referenced)
    // …each entry naming its file, for the bibliography the citation dialog adds (as the server's bib index does)
    expect((meta.bib as any[]).find(b => b.key === 'knuth84').file).toBe('refs');
    expect(meta.health).toEqual([]);
  });

  it('outline headings for the tree', () => {
    const h = texHeadings(MAIN, 3);
    expect(h.some(x => x.text === 'Introduction' && x.level === 2)).toBe(true);
  });

  it('imports macros from project files and uses unsaved definitions from open editors', () => {
    const macrosPath = path.join(root, 'macros.tex');
    fs.writeFileSync(macrosPath, String.raw`\newcommand{\bx}{\boldsymbol{x}}`);
    const source = String.raw`\documentclass{article}\input{macros.tex}\begin{document}$\bx$\end{document}`;
    const r = parseDocumentText(source, ctx, 'main.tex');
    const metadata = (context = ctx) => buildMeta({ ctx: context, project: 'proj', relPath: 'main.tex', lyx: r.doc, isChild: false, fileText: source }) as any;
    expect(metadata().macros.bx).toBeDefined();
    const unsaved = metadata({ ...ctx, readText: (file: string) => file === macrosPath ? String.raw`\newcommand{\bx}{\boldsymbol{z}}` : undefined } as typeof ctx);
    expect(JSON.stringify(unsaved.macros.bx)).toContain('boldsymbol{z}');
  });
  it('reads \\input macro files and .bib files above the document\'s folder only within the readable folder', () => {
    const notes = path.join(root, 'notes');
    fs.mkdirSync(notes, { recursive: true });
    fs.writeFileSync(path.join(root, 'notation.tex'), String.raw`\newcommand{\HH}{\mathbb{H}}`);
    const source = String.raw`\documentclass{article}\input{../notation}\begin{document}$\HH$\bibliography{../refs}\end{document}`;
    const sub = { root: notes, layoutDir };
    const r = parseDocumentText(source, sub, 'note.tex');
    const metadata = (context: typeof sub & { readRoot?: string }) => buildMeta({ ctx: context, project: 'notes', relPath: 'note.tex', lyx: r.doc, isChild: false, fileText: source }) as any;
    expect(metadata(sub).macros.HH).toBeUndefined();
    const wide = metadata({ ...sub, readRoot: root });
    expect(wide.macros.HH).toBeDefined();
    expect((wide.bib as any[]).some(b => b.key === 'knuth84')).toBe(true);
  });
});

describe('childDocuments: the children of a master for the combined view', () => {
  it('lists the included files in document order, resolved against the master, existing ones only', () => {
    expect(childDocuments(root, 'main.tex')).toEqual(['chapter.tex']);
    expect(childDocuments(path.join(root, 'paper2'), 'main.tex')).toEqual(['sections/intro.tex']);
    expect(childDocuments(root, 'chapter.tex')).toEqual([]);
  });
});

describe('sameDocumentText (cosmetic saves are not external changes)', async () => {
  const { sameDocumentText, parseDocumentText: parse } = await import('../packages/vscode/src/host/texdoc.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovx-same-'));
  const ctx = { root: dir } as any;
  const text = '\\documentclass{article}\n\\begin{document}\n\nHello world.  \n\nSecond paragraph.\n\n\\end{document}\n';
  it('whitespace trimmed at line ends, a final newline or CRLF do not count', () => {
    expect(parse(text, ctx, 'a.tex').doc.body.length).toBeGreaterThan(0);
    expect(sameDocumentText(text, text.replace('.  \n', '.\n'), ctx, 'a.tex')).toBe(true);
    expect(sameDocumentText(text, text.trimEnd(), ctx, 'a.tex')).toBe(true);
    expect(sameDocumentText(text, text.replace(/\n/g, '\r\n'), ctx, 'a.tex')).toBe(true);
  });
  it('a real edit does', () => {
    expect(sameDocumentText(text, text.replace('Hello world', 'Hello'), ctx, 'a.tex')).toBe(false);
    expect(sameDocumentText(text, text.replace('Second paragraph.\n', ''), ctx, 'a.tex')).toBe(false);
  });
});
