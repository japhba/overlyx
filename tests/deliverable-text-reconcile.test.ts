// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applySource, applyPatches, guard } from '../packages/client/src/deliverable/runtime/reconcile.ts';
import { parseSource, sourcePatch } from '../packages/core/src/html/source.ts';
import { state, srcOf, pathOf } from '../packages/client/src/deliverable/runtime/env.ts';
import { svgCanvasSource } from '../packages/client/src/deliverable/svgSource';
import { readFileSync } from 'node:fs';
const wrap = (body: string) => `<html><head></head><body><section class="slide">${body}</section></body></html>`;
function open(body: string) {
  state.src = null; state.version = null; guard.editing = null;
  const html = wrap(body);
  document.documentElement.innerHTML = new DOMParser().parseFromString(html, 'text/html').documentElement.innerHTML;
  applySource(html, 1);
  const box = document.querySelector('p')!;
  guard.editing = box; box.innerHTML += ' LOCAL-DRAFT';
  return box;
}
afterEach(() => { delete window.__OL; });
beforeEach(() => { (window as any).happyDOM.settings.disableJavaScriptFileLoading = true; });
describe('active text target identity', () => {
  it('loads an SVG into the empty drawing frame on the first host version', () => {
    state.src = null; state.version = null; guard.editing = null;
    const html = readFileSync('packages/client/src/deliverable/svg-frame.html', 'utf8');
    document.documentElement.innerHTML = new DOMParser().parseFromString(html, 'text/html').documentElement.innerHTML;
    const boot = document.querySelector('script[data-ol-runtime]')!.textContent!;
    new Function(boot)();
    document.dispatchEvent(new Event('DOMContentLoaded'));
    expect(window.__OL?.source).toContain('class="slide"');
    expect(window.__OL?.source).not.toContain('runtime.js');
    applySource(svgCanvasSource('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><path d="M10 10L40 40"/></svg>'), 1);
    expect(document.querySelector('.slide svg path')?.getAttribute('d')).toBe('M10 10L40 40');
    expect((document.querySelector('.slide') as HTMLElement).style.width).toBe('640px');
  });
  it('renders a newer cached first version while preserving script-generated unsourced content', () => {
    state.src = null; guard.editing = null;
    const served = wrap('<p>Server baseline.</p><div id="chart"></div>');
    window.__OL = { source: served };
    document.documentElement.innerHTML = new DOMParser().parseFromString(served, 'text/html').documentElement.innerHTML;
    document.getElementById('chart')!.innerHTML = '<svg data-drawn="1"></svg>';
    applySource(served.replace('Server baseline.', 'Server baseline. OFFLINE-DRAFT'), 1);
    expect(document.querySelector('p')!.textContent).toBe('Server baseline. OFFLINE-DRAFT');
    expect(document.querySelector('svg[data-drawn]')).not.toBeNull();
  });
  it('does not turn a removed active box into its edited neighbour', () => {
    const box = open('<p>First box.</p><p>Other box.</p>');
    applySource(wrap('<p>Other box. REMOTE</p>'), 2);
    expect(box.isConnected).toBe(false);
    expect(document.querySelector('p')!.textContent).toBe('Other box. REMOTE');
    expect(pathOf(box)).toBeNull();
  });
  it('keeps the exact active object when another sibling is inserted or moved', () => {
    const box = open('<p>First box.</p><p>Other box.</p>');
    applySource(wrap('<p>Other box.</p><h2>New</h2><p>First box.</p>'), 2);
    expect(box.isConnected).toBe(true);
    expect(box.textContent).toContain('LOCAL-DRAFT');
    expect(pathOf(box)).toEqual([1, 0, 2]);
  });
  it('keeps the active DOM and updates its source for same-object remote words', () => {
    const box = open('<p>First box.</p><p>Other box.</p>');
    applySource(wrap('<p>First box. REMOTE</p><p>Other box.</p>'), 2);
    expect(box.isConnected).toBe(true);
    expect(box.textContent).toBe('First box. LOCAL-DRAFT');
    expect(srcOf.get(box)!.textContent).toBe('First box. REMOTE');
  });
  it('shows the new words of a box that holds them directly when only they change (an undo of a formula object)', () => {
    state.src = null; state.version = null; guard.editing = null;
    const v1 = wrap('<div style="position: absolute">Edited words</div><p>Other box.</p>');
    const v2 = wrap('<div style="position: absolute">First words</div><p>Other box.</p>');
    document.documentElement.innerHTML = new DOMParser().parseFromString(v1, 'text/html').documentElement.innerHTML;
    applySource(v1, 1);
    parseSource(v1);
    const patch = sourcePatch(v1, v2)!;
    // (some of the <div>'s child nodes replaced — its text node — not the whole of it)
    expect(patch.at).toBe(0);
    expect(applyPatches(1, [patch], 2)).toBe(true);
    const box = document.querySelector('div')!;
    expect(box.textContent).toBe('First words');
    expect(pathOf(box)).toEqual([1, 0, 0]);
    expect(document.querySelector('p')!.textContent).toBe('Other box.');
  });
});
