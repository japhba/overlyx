// @vitest-environment happy-dom
/**
 * A formula opened by typing `$` is typed as LaTeX (MathCursorHost.typingTex): `^`, `_` and a
 * command's argument typed without `{` take ONE token, as in TeX — `$O(n^2)$` gave `O(n^{2)})` and
 * `$x^2+y^2$` nested the second square in the first, silently, in the editor and the PDF (LyX's rule:
 * the cursor stays in the box until → or Space). Formulas opened with Ctrl+M, the toolbar or a click
 * keep LyX's rule (no host flag).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { schema } from '@overlyx/core';
import { parseFormula, writeFormula, MathCursor } from '../packages/core/src/math';
import { chordPlugin, lyxKeymap } from '../packages/client/src/editor/keymap';
import { editorNodeViews } from '../packages/client/src/editor/assembly';
import { activeMathField } from '../packages/client/src/editor/lyxmath/field';

function typed(s: string, tex = true) {
  const h = parseFormula('$$', {});
  const c = new MathCursor(h, {}, tex ? { typingTex: () => true } : {});
  c.idx = c.lastidx; c.pos = c.lastpos;
  // "\b" is Backspace
  for (const ch of s) { if (ch === '\b') c.backspace(); else c.interpretChar(ch); }
  return { latex: writeFormula(c.hull).slice(1, -1), depth: c.depth, c };
}

describe('typed as LaTeX: a script or argument without braces takes one token', () => {
  // typed → written; every row ends back at the formula's own level
  const table: [string, string][] = [
    ['O(n^2)', 'O(n^{2})'],
    ['x^2+y^2', 'x^{2}+y^{2}'],
    ['x^\\alpha y', 'x^{\\alpha}y'],
    ['x^\\alpha+1', 'x^{\\alpha}+1'],
    ['x^\\alpha_0', 'x^{\\alpha}_{0}'],
    ['x^{ab}c', 'x^{ab}c'],
    ['x_i^2', 'x^{2}_{i}'],
    ['e^-x', 'e^{-}x'],                          // TeX: the minus is the token
    ['x^12', 'x^{1}2'],                          // TeX: x¹2
    ['a_{ij}', 'a_{ij}'],
    ['x^ 2', 'x^{2}'],                           // TeX skips the space
    ['x^\\frac12', 'x^{\\frac{1}{2}}'],          // the command with the arguments it takes
    ['x^\\frac12+1', 'x^{\\frac{1}{2}}+1'],
    ['x^\\mathrm{T}y', 'x^{\\mathrm{T}}y'],
    ["x'^2", "x'^{2}"],
    ['x^2^3', 'x^{2^{3}}'],                      // TeX: "Double superscript"; read as Word's linear input does
    ['\\frac12', '\\frac{1}{2}'],
    ['\\frac 1 2', '\\frac{1}{2}'],
    ['\\frac {a}{b}', '\\frac{a}{b}'],
    ['\\frac{a}2+1', '\\frac{a}{2}+1'],
    ['\\mathbb R^n', '\\mathbb{R}^{n}'],
    ['\\hat x+1', '\\hat{x}+1'],
    ['\\sqrt2x', '\\sqrt{2}x'],
    ['\\sqrt[3]{x}+1', '\\sqrt[3]{x}+1'],
    ['\\overset{a}{b}', '\\overset{a}{b}'],
  ];
  for (const [input, out] of table) {
    it(`${input} → ${out}`, () => {
      const r = typed(input);
      expect(r.latex.replace(/\s+/g, '')).toBe(out);
      expect(r.depth).toBe(1);
    });
  }
});

describe('Backspace after the cursor left a script by itself', () => {
  it('takes back the token and waits for another: x^2 ⌫ 3 → x^3', () => {
    let r = typed('x^2\b');
    expect(r.latex).toBe('x^{}');
    expect(r.depth).toBe(2);
    r = typed('x^2\b3+');
    expect(r.latex).toBe('x^{3}+');
    expect(r.depth).toBe(1);
  });
  it('a second Backspace removes the empty script and keeps x', () => {
    const r = typed('x^2\b\b');
    expect(r.latex).toBe('x');
    expect(r.depth).toBe(1);
  });
  it('walks back over what was typed after it', () => {
    const r = typed('x^2+\b\b');
    expect(r.latex).toBe('x^{}');
    expect(r.depth).toBe(2);
  });
  it('a command\'s last argument: x^\\frac12 ⌫ 3 → x^{\\frac{1}{3}}', () => {
    let r = typed('x^\\frac12\b');
    expect(r.latex).toBe('x^{\\frac{1}{}}');
    r = typed('x^\\frac12\b3+');
    expect(r.latex).toBe('x^{\\frac{1}{3}}+');
    expect(r.depth).toBe(1);
  });
  it('a group closed with }: back in front of the }, which closes it again', () => {
    let r = typed('x^{ab}\b');
    expect(r.latex).toBe('x^{a}');
    r = typed('x^{ab}\bc}d');
    expect(r.latex).toBe('x^{ac}d');
    expect(r.depth).toBe(1);
  });
});

describe("LyX's rule where the formula is not typed as LaTeX (Ctrl+M, the toolbar, a click)", () => {
  it('the cursor stays in the script', () => {
    expect(typed('O(n^2)', false).latex).toBe('O(n^{2)}');
    expect(typed('x^2+y', false).latex).toBe('x^{2+y}');
  });
  it('Backspace in an empty script keeps its nucleus (it took x with it)', () => {
    const r = typed('x^\b', false);
    expect(r.latex).toBe('x');
    expect(r.depth).toBe(1);
    expect(typed('a+x_\b', false).latex).toBe('a+x');
  });
  it('arguments typed in braces go where TeX puts them: \\overset{top}{base}', () => {
    expect(typed('\\overset{a}{b}', false).latex).toBe('\\overset{a}{b}');
  });
});

describe('in the editor: $ opens a formula typed as LaTeX, Ctrl+M one with LyX\'s rule', () => {
  let frames: (() => void)[] = [];
  const realRaf = globalThis.requestAnimationFrame;
  beforeEach(() => { frames = []; (globalThis as any).requestAnimationFrame = (f: () => void) => { frames.push(f); return frames.length; }; });
  const open: (() => void)[] = [];
  afterEach(() => { open.splice(0).forEach(f => f()); (globalThis as any).requestAnimationFrame = realRaf; vi.restoreAllMocks(); });
  const flush = () => { while (frames.length) frames.splice(0).forEach(f => f()); };

  function editor() {
    const doc = schema.nodes.doc.create(null, [schema.nodes.paragraph.create({ layout: 'Standard' }, [schema.text('cost ')])]);
    let state = EditorState.create({ doc, plugins: [chordPlugin(), lyxKeymap()] });
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 6)));
    const host = document.createElement('div');
    document.body.append(host);
    const view = new EditorView(host, { state, nodeViews: editorNodeViews() });
    const key = (k: string, mods: { ctrlKey?: boolean } = {}) => {
      const f = activeMathField();
      const ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods });
      if (f) (f.dom.querySelector('.lm-input') as HTMLElement).dispatchEvent(ev);
      else view.someProp('handleKeyDown', h => h(view, ev));
      flush();
    };
    const type = (text: string) => {
      for (const ch of text) {
        const f = activeMathField();
        if (!f) { view.someProp('handleTextInput', h => h(view, view.state.selection.from, view.state.selection.to, ch)) || view.dispatch(view.state.tr.insertText(ch)); }
        else (f.dom.querySelector('.lm-input') as HTMLElement).dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: ch, bubbles: true, cancelable: true }));
        flush();
      }
    };
    const latex = () => { let l = ''; view.state.doc.descendants(n => { if (n.type.name === 'math_inline') l = n.attrs.latex; }); return l; };
    open.push(() => { view.destroy(); host.remove(); });
    return { view, key, type, latex };
  }

  it('$O(n^2)$ is O(n^{2}) — the ) and what follows stay at the base', () => {
    const e = editor();
    e.key('$'); flush();
    expect(activeMathField()).not.toBeNull();
    e.type('O(n^2)');
    expect(e.latex()).toBe('O(n^{2})');
  });

  it('undo after a pause between ^ and its token leaves the cursor waiting for a token, not trapped in the script', () => {
    const e = editor();
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    e.key('$'); flush();
    e.type('x^');
    now += 2000;            // a pause: the token is its own undo step
    e.type('2');
    expect(e.latex()).toBe('x^{2}');
    e.key('z', { ctrlKey: true });
    expect(e.latex()).toBe('x^{}');
    e.type('3+1');
    expect(e.latex()).toBe('x^{3}+1');
  });

  it('Ctrl+M keeps LyX\'s rule: the cursor stays in the script', () => {
    const e = editor();
    e.key('m', { ctrlKey: true }); flush();
    expect(activeMathField()).not.toBeNull();
    e.type('x^2+1');
    expect(e.latex()).toBe('x^{2+1}');
  });
});
