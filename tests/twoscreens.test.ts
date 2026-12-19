// @vitest-environment happy-dom
/**
 * Two screens of one person, Dec 2026:
 * - presenting in two windows of one browser (the presenter view and its audience window): the
 *   presenter's state goes straight from one to the other (app/presentshare.ts sharePresent, a
 *   BroadcastChannel), the awareness only at once for moves and strokes, else at most every NET_MS;
 * - the offer to go where the other device is (app/JumpOffer.tsx): when it is somewhere else, and
 *   what it says;
 * - a picture copied as PNG (editor/picturepng.ts): the size it is drawn at;
 * - two devices linked directly (app/presentrtc.ts): what goes on the channel — the strokes only when
 *   they changed, long messages in parts.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { sharePresent, watchPresenters, NET_MS, PRESENT_FIELD, type PresentState, type PresenterState } from '../packages/client/src/app/presentshare';
import { elsewhere, offerText } from '../packages/client/src/app/JumpOffer';
import { pictureSize } from '../packages/client/src/editor/picturepng';
import { framed, outgoing, incoming, newWire, CHUNK } from '../packages/client/src/app/presentrtc';

const state = (x: number, iv = 1, slide = 0): PresentState => ({
  v: 1, id: 'scr1', at: { slide, step: 1, n: 3, linked: true, t0: 1 }, iv, ink: {}, gone: [], live: null,
  laser: { k: String(slide), n: 0, pts: `${x},10`, held: false },
});
const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));

describe('presenting in two windows of one browser', () => {
  const made: Awareness[] = [];
  const screen = (user = 'ada') => { const aw = new Awareness(new Y.Doc()); aw.setLocalStateField('user', { username: user }); made.push(aw); return aw; };
  afterEach(() => { while (made.length) made.pop()!.destroy(); vi.useRealTimers(); });

  it('a laser move reaches the other window at once, without waiting for the awareness', async () => {
    const key = 'ada/talk/deck-' + Math.random().toString(36).slice(2);
    const a = screen(), b = screen();
    const seen: PresenterState[][] = [];
    const off = watchPresenters(b, peers => seen.push(peers), key);
    sharePresent(a, key, state(10));
    sharePresent(a, key, state(20));   // (within NET_MS: the awareness waits, the lane does not)
    await tick(5);
    const last = seen[seen.length - 1];
    expect(last).toHaveLength(1);
    expect(last[0].client).toBe(a.clientID);
    expect(last[0].mine).toBe(true);
    expect((last[0].state as PresentState).laser?.pts).toBe('20,10');
    // the awareness of the presenting window: the first state at once, the second NET_MS later
    expect((a.getLocalState()?.[PRESENT_FIELD] as PresentState).laser?.pts).toBe('10,10');
    await tick(NET_MS + 20);
    expect((a.getLocalState()?.[PRESENT_FIELD] as PresentState).laser?.pts).toBe('20,10');
    off();
  });

  it('a slide turned or a stroke ended goes into the awareness at once', () => {
    const a = screen();
    sharePresent(a, null, state(10, 1, 0));
    sharePresent(a, null, state(10, 1, 1));
    expect((a.getLocalState()?.[PRESENT_FIELD] as PresentState).at.slide).toBe(1);
    sharePresent(a, null, state(10, 2, 1));
    expect((a.getLocalState()?.[PRESENT_FIELD] as PresentState).iv).toBe(2);
    sharePresent(a, null, null);
    expect(a.getLocalState()?.[PRESENT_FIELD]).toBeNull();
  });

  it('a window that stops presenting is gone from the other at once', async () => {
    const key = 'ada/talk/deck-' + Math.random().toString(36).slice(2);
    const a = screen(), b = screen();
    let peers: PresenterState[] = [];
    const off = watchPresenters(b, p => { peers = p; }, key);
    sharePresent(a, key, state(10));
    await tick(5);
    expect(peers).toHaveLength(1);
    sharePresent(a, key, null);
    await tick(5);
    expect(peers).toHaveLength(0);
    off();
  });
});

describe('going where the other device is', () => {
  it('offers another file, another slide, a place a screen or more away', () => {
    expect(elsewhere({ doc: 'ada/thesis/intro.tex' }, { doc: 'ada/thesis/methods.tex' })).toBe(true);
    expect(elsewhere({ doc: 'ada/thesis/intro.tex' }, { doc: null })).toBe(true);
    expect(elsewhere({ doc: 'ada/talk/deck.html', slide: 6 }, { doc: 'ada/talk/deck.html', slide: 2 })).toBe(true);
    expect(elsewhere({ doc: 'ada/talk/deck.html', slide: 2 }, { doc: 'raw:ada/talk/deck.html', slide: 2 })).toBe(false);
    expect(elsewhere({ doc: 'ada/thesis/intro.tex', top: 5000 }, { doc: 'ada/thesis/intro.tex', top: 200 })).toBe(true);
    expect(elsewhere({ doc: 'ada/thesis/intro.tex', top: 400 }, { doc: 'ada/thesis/intro.tex', top: 200 })).toBe(false);
  });

  it('says the device, the file, the slide, and the project when it is another', () => {
    const o = { c: 'x', name: 'iPad', project: 'ada/talk', doc: 'ada/talk/slides/deck.html', slide: 6, ago: 1000 };
    expect(offerText(o, { doc: 'ada/talk/notes.md' }, 'Mac')).toEqual({ who: 'Your iPad', file: 'deck.html', where: 'slide 7' });
    expect(offerText(o, { doc: 'ada/thesis/intro.tex' }, 'Mac')).toEqual({ who: 'Your iPad', file: 'deck.html', where: 'slide 7, in talk' });
    expect(offerText({ ...o, name: 'Mac', slide: undefined }, { doc: null }, 'Mac')).toEqual({ who: 'Your other Mac', file: 'deck.html', where: 'in talk' });
  });
});

describe('a picture as PNG', () => {
  it('keeps a raster picture its own size, draws a vector one crisp, within 4096 px', () => {
    expect(pictureSize({ w: 800, h: 600 }, { w: 400, h: 300 }, false, 2)).toEqual({ w: 800, h: 600 });
    expect(pictureSize({ w: 100, h: 50 }, { w: 400, h: 200 }, true, 2)).toEqual({ w: 1600, h: 800 });
    expect(pictureSize({ w: 9000, h: 3000 }, { w: 900, h: 300 }, false)).toEqual({ w: 4096, h: 1365 });
    expect(pictureSize({ w: 0, h: 0 }, { w: 300, h: 150 }, true, 1)).toEqual({ w: 600, h: 300 });
    expect(pictureSize({ w: 0, h: 0 }, { w: 0, h: 0 }, true)).toEqual({ w: 0, h: 0 });
  });
});

describe('two devices linked directly', () => {
  it('sends the strokes when they changed, else the rest, and the receiver puts them back', () => {
    const out = newWire(), into = newWire();
    const a = state(10, 1), b = state(20, 1), c = { ...state(30, 2), ink: { s0: ['p.1;0;#000000;2;0,0,4,4'] } };
    const go = (s: PresentState | null) => framed(outgoing(out, s)).map(t => incoming(into, t)).pop();
    expect(go(a)).toEqual(a);
    const t2 = outgoing(newWire(), b);
    expect(t2).toContain('"ink"');
    const lean = outgoing(out, b);
    expect(lean).not.toContain('"ink"');
    expect(incoming(into, lean)).toEqual(b);
    expect(go(c)).toEqual(c);   // (its iv changed: whole)
    expect(go(null)).toBeNull();
    // the rest without strokes this side never had: nothing
    expect(incoming(newWire(), lean)).toBeUndefined();
  });

  it('a long message goes in parts and comes back whole; a part out of turn is dropped', () => {
    const big = { ...state(1, 3), ink: { s0: Array.from({ length: 900 }, (_, i) => `p.${i.toString(36)};0;#112233;2;${'1,1,'.repeat(10)}0,0`) } };
    const parts = framed(outgoing(newWire(), big));
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every(p => p.length <= CHUNK + 12)).toBe(true);
    const w = newWire();
    const got = parts.map(p => incoming(w, p));
    expect(got.slice(0, -1).every(g => g === undefined)).toBe(true);
    expect(got[got.length - 1]).toEqual(big);
    const w2 = newWire();
    expect(incoming(w2, parts[1])).toBeUndefined();
    expect(incoming(w2, parts[parts.length - 1])).toBeUndefined();
  });
});
