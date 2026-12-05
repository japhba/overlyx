// The cross-reference dialog's targets (editor/references.ts): a numbered list's items are offered as
// list items with an item: label — they were called "theorem" and labelled thm:… (survey 5 Dec).
import { expect, it } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { lyxToPmNode, pmToLyxBody } from '../packages/core/src/index.ts';
import { parseTex, writeTex } from '../packages/core/src/tex/index.ts';
import { editorContext } from '../packages/client/src/editor/context.ts';
import { referenceTargets, referenceTransaction } from '../packages/client/src/editor/references.ts';

// what the server sends in the document's metadata (core describeLayouts) for these layouts
const LAYOUTS = [
  { name: 'Section', tocLevel: 1, isNumbered: true, labelType: 'Static' },
  { name: 'Enumerate', isNumbered: true, labelType: 'Enumerate' },
  { name: 'Itemize', isNumbered: false, labelType: 'Itemize' },
  { name: 'Theorem', isNumbered: true, labelType: 'Static' },
];

const doc = () => lyxToPmNode(parseTex(String.raw`\section{Method}

Steps:
\begin{enumerate}
\item Split the document.
\item Merge the results.
\end{enumerate}
\begin{itemize}
\item A bullet.
\end{itemize}
Write here.`).doc);

it('names a numbered list item a list item (not a theorem) and leaves bullets out', () => {
  for (const layouts of [LAYOUTS, []]) {
    const kinds = referenceTargets(doc(), layouts).map(t => `${t.kind}: ${t.title}`);
    expect(kinds).toContain('list item: Split the document.');
    expect(kinds).toContain('list item: Merge the results.');
    expect(kinds.some(k => k.includes('A bullet'))).toBe(false);
  }
});

it('a reference to a list item labels the item with item:', () => {
  editorContext.trackChanges = false;
  const parsed = parseTex(String.raw`\begin{enumerate}
\item Split the document.
\item Merge the results.
\end{enumerate}

Write here.`);
  let state = EditorState.create({ doc: lyxToPmNode(parsed.doc) });
  state = state.apply(state.tr.setSelection(TextSelection.atEnd(state.doc)));
  const targets = referenceTargets(state.doc, LAYOUTS);
  const target = targets.find(t => t.title === 'Merge the results.')!;
  state = state.apply(referenceTransaction(state, target.key, 'ref', { targets }));
  const text = writeTex({ ...parsed.doc, body: pmToLyxBody(state.doc.toJSON()) }).text;
  expect(text).toContain('\\item Merge the results.\\label{item:merge-the-results}');
  expect(text).toContain('\\ref{item:merge-the-results}');
});
