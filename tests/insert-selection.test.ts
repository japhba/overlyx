// @vitest-environment happy-dom
/**
 * Inserting something with a selection never throws the selection away (pre-beta findings): a
 * comment on selected text keeps the text (a thread is a point in the file, anchored after it);
 * Insert ▸ Float / Caption with a selected image wraps the image (LyX moves the selection into the
 * new inset) instead of replacing it with an empty float; a selected object stays when a label, a
 * formula or a table is inserted; a selection of several paragraphs moves into a footnote whole.
 * Enter in a caption does not split it (LyX: a caption is one paragraph).
 * On a layout page outside its text boxes nothing lands in the speaker notes or on a new page.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { EditorState, TextSelection, NodeSelection, type Command } from 'prosemirror-state';
import { CellSelection } from 'prosemirror-tables';
import type { Node as PMNode } from 'prosemirror-model';
import { schema } from '../packages/core/src/schema.ts';
import * as C from '../packages/client/src/editor/commands.ts';
import { changeTrackingPlugin, changeOf } from '../packages/client/src/editor/plugins/changes.ts';
import { editorContext } from '../packages/client/src/editor/context.ts';

const par = (...content: (PMNode | string)[]) => schema.nodes.paragraph.create({ layout: 'Standard' }, content.map(c => (typeof c === 'string' ? schema.text(c) : c)));
const plain = (...content: (PMNode | string)[]) => schema.nodes.paragraph.create({ layout: 'Plain Layout' }, content.map(c => (typeof c === 'string' ? schema.text(c) : c)));
const image = () => schema.nodes.graphics.create({ params: JSON.stringify(['\tfilename figures/plot.png', '']) });
const doc = (...pars: PMNode[]) => schema.nodes.doc.create(null, pars);

function stateOf(d: PMNode, tracking = false): EditorState {
  return EditorState.create({ doc: d, plugins: tracking ? [changeTrackingPlugin()] : [] });
}
function run(state: EditorState, cmd: Command): EditorState {
  let next = state;
  expect(cmd(state, tr => { next = state.apply(tr); })).toBe(true);
  return next;
}
/** position of the first node of a type (and optional predicate) */
function posOf(d: PMNode, type: string, test: (n: PMNode) => boolean = () => true): number {
  let at = -1;
  d.descendants((n, p) => { if (at < 0 && n.type.name === type && test(n)) at = p; return at < 0; });
  return at;
}
/** text of the document with insets shown as [Name: …] */
function shape(n: PMNode): string {
  if (n.isText) return n.text!;
  if (n.type.name === 'inset') return `[${n.attrs.name}${n.attrs.arg ? ' ' + n.attrs.arg : ''}: ${n.content.content.map(shape).join(' | ')}]`;
  if (n.type.name === 'graphics') return '<img>';
  if (n.type.name === 'command') return `<${n.attrs.cmd}>`;
  if (n.type.name === 'table') return '<table>';
  return n.content.content.map(shape).join(n.type.name === 'doc' ? ' ¶ ' : '');
}
const select = (s: EditorState, from: number, to: number) => s.apply(s.tr.setSelection(TextSelection.create(s.doc, from, to)));
const selectNode = (s: EditorState, pos: number) => s.apply(s.tr.setSelection(NodeSelection.create(s.doc, pos)));

beforeEach(() => { editorContext.trackChanges = false; editorContext.changeAuthorId = undefined; editorContext.user = { id: 1, name: 'Bob' } as never; editorContext.notify = undefined; });

describe('a comment on a selection keeps the selected text', () => {
  it('selected words: the text stays, the thread is anchored right after it, the cursor in the message', () => {
    let s = select(stateOf(doc(par('We want to minimise a function.'))), 9, 11);   // "to"
    s = run(s, C.insertComment);
    const p = s.doc.firstChild!;
    expect(p.textContent.startsWith('We want to')).toBe(true);
    expect(shape(s.doc)).toMatch(/^We want to\[Note Comment: Bob \(.*\): \| \] minimise a function\.$/);
    const $c = s.selection.$from;
    expect($c.parent.type.name).toBe('paragraph');
    expect($c.parent.content.size).toBe(0);   // the empty message paragraph
    expect($c.node($c.depth - 1).attrs.arg).toBe('Comment');
  });

  it('a selection over several paragraphs (and a formula) keeps all of them; the thread ends the last one', () => {
    const math = schema.nodes.math_display.create({ latex: '\\begin{equation}x\\label{eq:a}\\end{equation}' });
    let s = stateOf(doc(par('First sentence.'), par('Second ', math, ' end.'), par('Third.')));
    s = select(s, 1, s.doc.child(0).nodeSize + s.doc.child(1).nodeSize + 1);   // to the start of "Third."
    const before = s.doc.textContent;
    s = run(s, C.insertComment);
    expect(posOf(s.doc, 'math_display')).toBeGreaterThan(0);
    expect(s.doc.childCount).toBe(3);
    expect(shape(s.doc.child(1))).toMatch(/^Second  end\.\[Note Comment: /);
    expect(s.doc.child(2).textContent).toBe('Third.');
    expect(s.doc.textContent.startsWith(before.slice(0, 20))).toBe(true);
  });

  it('while suggesting: nothing is deleted, and the thread is no suggestion (as in Google Docs)', () => {
    editorContext.trackChanges = true; editorContext.changeAuthorId = 5;
    let s = select(stateOf(doc(par('We want to minimise.')), true), 9, 11);
    s = run(s, C.insertComment);
    let deleted = 0, inserted = 0;
    s.doc.descendants(n => { const c = changeOf(n)?.type; if (c === 'deleted') deleted++; if (c === 'inserted') inserted++; });
    expect(deleted).toBe(0);
    expect(inserted).toBe(0);
    // writing in the thread is not tracked either
    s = run(s, (st, d) => { d!(st.tr.insertText('Check this.')); return true; });
    s.doc.descendants(n => { if (changeOf(n)) inserted++; });
    expect(inserted).toBe(0);
    expect(s.doc.firstChild!.textContent.startsWith('We want to')).toBe(true);
  });
});

describe('floats and captions wrap a selected image', () => {
  it('Insert ▸ Float ▸ Figure with the image selected: the image goes into the float, the cursor into its caption', () => {
    let s = stateOf(doc(par(image())));
    s = selectNode(s, posOf(s.doc, 'graphics'));
    s = run(s, C.insertFloat('figure'));
    expect(shape(s.doc)).toBe('[Float figure: <img> | [Caption Standard: ]]');
    const $c = s.selection.$from;
    expect($c.node($c.depth - 1).attrs.name).toBe('Caption');
  });

  it('a table float puts its caption above the selected table', () => {
    const table = schema.nodes.table.create(null, schema.nodes.table_row.create(null, [schema.nodes.table_cell.create(null, plain('a'))]));
    let s = stateOf(doc(par(table)));
    s = selectNode(s, posOf(s.doc, 'table'));
    s = run(s, C.insertFloat('table'));
    expect(shape(s.doc)).toBe('[Float table: [Caption Standard: ] | <table>]');
  });

  it('selected text of a paragraph becomes the figure\'s content', () => {
    let s = select(stateOf(doc(par('A diagram here.'))), 3, 10);
    s = run(s, C.insertFloat('figure'));
    expect(shape(s.doc)).toBe('A [Float figure: diagram | [Caption Standard: ]] here.');
  });

  it('Insert ▸ Caption or a table float with the caret in a table cell is for the table, not inside the cell', () => {
    const table = () => schema.nodes.table.create(null, schema.nodes.table_row.create(null, [schema.nodes.table_cell.create(null, plain('cell'))]));
    let s = stateOf(doc(par(table())));
    const inCell = posOf(s.doc, 'paragraph', n => n.textContent === 'cell') + 3;
    s = run(select(s, inCell, inCell), C.insertCaption);
    expect(shape(s.doc)).toBe('[Float table: [Caption Standard: ] | <table>]');
    let t = stateOf(doc(par(table())));
    t = run(select(t, inCell, inCell), C.insertFloat('table'));
    expect(shape(t.doc)).toBe('[Float table: [Caption Standard: ] | <table>]');
  });

  it('Insert ▸ Caption with an image selected outside a float makes it a figure with a caption', () => {
    let s = stateOf(doc(par('Before ', image(), ' after')));
    s = selectNode(s, posOf(s.doc, 'graphics'));
    s = run(s, C.insertCaption);
    expect(shape(s.doc)).toBe('Before [Float figure: <img> | [Caption Standard: ]] after');
  });

  it('Insert ▸ Caption with the image selected inside a float adds a caption paragraph below it', () => {
    const float = schema.nodes.inset.create({ name: 'Float', arg: 'figure', params: '[]', status: 'open' }, [plain(image())]);
    let s = stateOf(doc(par(float)));
    s = selectNode(s, posOf(s.doc, 'graphics'));
    s = run(s, C.insertCaption);
    expect(shape(s.doc)).toBe('[Float figure: <img> | [Caption Standard: ]]');
    const $c = s.selection.$from;
    expect($c.node($c.depth - 1).attrs.name).toBe('Caption');
  });

  it('Insert ▸ Caption on selected text still moves the text into the caption (LyX)', () => {
    const float = schema.nodes.inset.create({ name: 'Float', arg: 'figure', params: '[]', status: 'open' }, [plain(image()), plain('A plot')]);
    let s = stateOf(doc(par(float)));
    const at = posOf(s.doc, 'paragraph', n => n.attrs.layout === 'Plain Layout' && n.textContent === 'A plot');
    s = select(s, at + 1, at + 7);
    s = run(s, C.insertCaption);
    expect(shape(s.doc)).toBe('[Float figure: <img> | [Caption Standard: A plot]]');
  });

  // survey 5 Dec: Insert ▸ Float ▸ Figure, the picture, then Insert ▸ Caption — the PDF printed "Figure 1: …" and an empty "Figure 2:"
  const floatWithItsCaption = () => {
    let s = run(select(stateOf(doc(par('Results.'))), 9, 9), C.insertFloat('figure'));   // the caret in the float's (empty) figure paragraph
    expect(shape(s.doc)).toBe('Results.[Float figure:  | [Caption Standard: ]]');
    return s;
  };
  it('Insert ▸ Caption in a float whose caption is still empty goes into that caption — no second one', () => {
    let s = floatWithItsCaption();
    s = s.apply(s.tr.insert(s.selection.from, image()));
    s = run(s, C.insertCaption);
    expect(shape(s.doc)).toBe('Results.[Float figure: <img> | [Caption Standard: ]]');
    const $c = s.selection.$from;
    expect($c.node($c.depth - 1).attrs.name).toBe('Caption');
    // with the picture selected: the same
    let t = floatWithItsCaption();
    t = t.apply(t.tr.insert(t.selection.from, image()));
    t = run(selectNode(t, posOf(t.doc, 'graphics')), C.insertCaption);
    expect(shape(t.doc)).toBe('Results.[Float figure: <img> | [Caption Standard: ]]');
  });
  it('Insert ▸ Caption on selected text in such a float moves the text into its empty caption', () => {
    let s = floatWithItsCaption();
    s = s.apply(s.tr.insert(s.selection.from, [image(), schema.text('Cost per token')]));
    const at = posOf(s.doc, 'graphics') + 1;
    s = run(select(s, at, at + 'Cost per token'.length), C.insertCaption);
    expect(shape(s.doc)).toBe('Results.[Float figure: <img> | [Caption Standard: Cost per token]]');
    expect(s.selection.$from.parent.textContent).toBe('Cost per token');
    expect(s.selection.$from.parentOffset).toBe('Cost per token'.length);
  });
});

describe('a selected object stays when something is inserted', () => {
  it('a label inserted with the image selected goes after the image', () => {
    let s = stateOf(doc(par('x ', image(), ' y')));
    s = selectNode(s, posOf(s.doc, 'graphics'));
    s = run(s, C.insertLabel('fig:a'));
    expect(shape(s.doc)).toBe('x <img><label> y');
  });

  it('a table inserted with a formula selected takes it into its first cell (LyX)', () => {
    let s = stateOf(doc(par('x ', schema.nodes.math_inline.create({ latex: 'a' }), ' y')));
    s = selectNode(s, posOf(s.doc, 'math_inline'));
    s = run(s, C.insertTable(2, 2));
    const table = s.doc.nodeAt(posOf(s.doc, 'table'))!;
    expect(table.firstChild!.firstChild!.firstChild!.firstChild!.type.name).toBe('math_inline');
    expect(shape(s.doc)).toBe('x <table> y');
  });

  it('a formula inserted with an image selected goes after the image', () => {
    let s = stateOf(doc(par('x ', image(), ' y')));
    s = selectNode(s, posOf(s.doc, 'graphics'));
    const view = { state: s, dispatch(tr: import('prosemirror-state').Transaction) { s = s.apply(tr); this.state = s; }, nodeDOM: () => null } as never;
    C.insertMath(false)(view);
    expect(posOf(s.doc, 'graphics')).toBeGreaterThan(0);
    expect(posOf(s.doc, 'math_inline')).toBeGreaterThan(posOf(s.doc, 'graphics'));
  });

  it('a footnote inserted with selected table cells keeps their text', () => {
    const cell = (t: string) => schema.nodes.table_cell.create(null, plain(t));
    const table = schema.nodes.table.create(null, schema.nodes.table_row.create(null, [cell('a1'), cell('b2')]));
    let s = stateOf(doc(par(table)));
    const first = posOf(s.doc, 'table_cell'), last = posOf(s.doc, 'table_cell', n => n.textContent === 'b2');
    s = s.apply(s.tr.setSelection(CellSelection.create(s.doc, first, last)));
    s = run(s, C.insertFootnote);
    expect(s.doc.textContent).toContain('a1');
    expect(s.doc.textContent).toContain('b2');
    expect(posOf(s.doc, 'inset', n => n.attrs.name === 'Foot')).toBeGreaterThan(0);
  });

  it('a footnote over several paragraphs takes them in whole — nothing is lost', () => {
    let s = stateOf(doc(par('One two'), par('Three'), par('Four five')));
    s = select(s, 5, s.doc.child(0).nodeSize + s.doc.child(1).nodeSize + 5);   // "two" … "Four"
    s = run(s, C.insertFootnote);
    expect(shape(s.doc)).toBe('One [Foot: two | Three | Four] five');
  });
});

describe('Enter in a caption', () => {
  it('does not split the caption paragraph (LyX: one paragraph), and says why', () => {
    const caption = schema.nodes.inset.create({ name: 'Caption', arg: 'Standard', params: '[]', status: null }, [plain('Maximum path lengths')]);
    const float = schema.nodes.inset.create({ name: 'Float', arg: 'table', params: '[]', status: 'open' }, [plain(caption), plain()]);
    let s = stateOf(doc(par(float)));
    const at = posOf(s.doc, 'paragraph', n => n.textContent === 'Maximum path lengths');
    s = select(s, at + 8, at + 8);
    const notes: string[] = [];
    editorContext.notify = m => notes.push(m);
    expect(C.paragraphBreak(s, () => { throw new Error('must not dispatch'); })).toBe(true);
    expect(C.paragraphBreakInverse(s, () => { throw new Error('must not dispatch'); })).toBe(true);
    expect(notes[0]).toMatch(/caption is a single paragraph/);
  });

  it('a footnote inside a caption still takes paragraph breaks', () => {
    const foot = schema.nodes.inset.create({ name: 'Foot', arg: '', params: '[]', status: 'open' }, [plain('note')]);
    const caption = schema.nodes.inset.create({ name: 'Caption', arg: 'Standard', params: '[]', status: null }, [plain('Cap', foot)]);
    let s = stateOf(doc(par(caption)));
    const at = posOf(s.doc, 'paragraph', n => n.textContent === 'note');
    s = select(s, at + 3, at + 3);
    let dispatched = false;
    C.paragraphBreak(s, () => { dispatched = true; });
    expect(dispatched).toBe(true);
  });
});

describe('inserting on a layout page outside its text boxes', () => {
  const page = () => schema.nodes.ol_page.create(null, [schema.nodes.ol_box.create({ x: 10, y: 10 }, [plain('Title')])]);
  it('nothing lands in the speaker notes or on a new page; the status bar asks for a text box', async () => {
    const { GapCursor } = await import('prosemirror-gapcursor');
    let s = EditorState.create({ doc: schema.nodes.doc.create(null, [page(), page()]) });
    const end = s.doc.firstChild!.nodeSize - 1;   // inside the first page, after its box
    s = s.apply(s.tr.setSelection(new GapCursor(s.doc.resolve(end))));
    const notes: string[] = [];
    editorContext.notify = m => notes.push(m);
    const before = s.doc;
    for (const cmd of [C.insertLabel('a'), C.insertFootnote, C.insertComment, C.insertFloat('figure'), C.insertTable(2, 2), C.insertCaption]) {
      expect(cmd(s, tr => { s = s.apply(tr); })).toBe(false);
    }
    // Insert ▸ Graphics places an image object instead (needs the view: layout/images.ts placeImage)
    expect(C.insertGraphics('figures/plot.png')(s, tr => { s = s.apply(tr); })).toBe(false);
    expect(s.doc.eq(before)).toBe(true);
    expect(notes.length).toBe(6);
    expect(notes[0]).toMatch(/text box/);
  });
});
