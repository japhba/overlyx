/**
 * A new document's empty body says where to type: a greyed "Start writing…" in its empty last
 * paragraph, while the document holds nothing but its title block (a new LaTeX document's Title and
 * Author, a Markdown document's first heading) — as Google Docs and Notion do. A decoration (class +
 * data attribute, drawn by styles.css' ::before), never text: nothing reaches the file, the first
 * character takes it away, and a read-only view does not show it (the CSS asks for an editable
 * editor). Recomputed only when the document changes, stopping at the first paragraph of text.
 */
import { Plugin, PluginKey, type EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';
import { HEADING_LAYOUTS } from '@overlyx/core';
import { editorContext } from '../context';

export const START_WRITING = 'Start writing…';
const startKey = new PluginKey<DecorationSet>('ol-start-writing');

/** a title block's paragraphs when the class's layouts are not known yet (LyX's InTitle layouts of the standard classes) */
const TITLE_LAYOUTS = /^(Title|Subtitle|Author|Date|Address|Institute|Institution|Affiliation|Email|Thanks|Keywords|Title Running|Author Running)$/;

function isTitle(par: PMNode, index: number, markdown: boolean): boolean {
  const layout = String(par.attrs.layout);
  if (markdown) return index === 0 && HEADING_LAYOUTS.includes(layout.replace(/\*$/, ''));
  const known = editorContext.meta?.layouts?.find(l => l.name === layout);
  return known ? !!known.inTitle : TITLE_LAYOUTS.test(layout);
}

/** the empty last paragraph of a document whose body is otherwise empty, or null */
export function emptyBodyParagraph(doc: PMNode, markdown: boolean): number | null {
  const n = doc.childCount;
  if (!n) return null;
  const last = doc.child(n - 1);
  if (last.type.name !== 'paragraph' || last.content.size || !/^(Standard|Plain Layout)$/.test(String(last.attrs.layout)) || last.attrs.depth) return null;
  let pos = 0;
  for (let i = 0; i < n - 1; i++) {
    const child = doc.child(i);
    if (child.type.name !== 'paragraph' || !isTitle(child, i, markdown)) return null;
    pos += child.nodeSize;
  }
  return pos;
}

function build(state: EditorState, markdown: boolean): DecorationSet {
  const at = emptyBodyParagraph(state.doc, markdown);
  if (at === null) return DecorationSet.empty;
  return DecorationSet.create(state.doc, [Decoration.node(at, at + state.doc.child(state.doc.childCount - 1).nodeSize, { class: 'ol-start-writing', 'data-placeholder': START_WRITING })]);
}

export function startWritingPlugin(opts: { markdown?: boolean } = {}): Plugin<DecorationSet> {
  const markdown = !!opts.markdown;
  return new Plugin<DecorationSet>({
    key: startKey,
    state: {
      init: (_c, state) => build(state, markdown),
      apply: (tr, old, _o, state) => tr.docChanged ? build(state, markdown) : old,
    },
    props: { decorations: state => startKey.getState(state) ?? null },
  });
}
