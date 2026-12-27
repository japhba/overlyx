/** @vitest-environment happy-dom */
import { describe, expect, it } from 'vitest';
import { PULL_BACK, PULL_OUT, axisOf, follow, reachable, settleAt, sideStops } from '../packages/client/src/app/docpull';
import { asideWidth, notesAside } from '../packages/client/src/app/notespane';

describe('one finger on the document (app/docpull.ts)', () => {
  it('a slanted scroll is a scroll; only a clearly sideways move is a pull', () => {
    expect(axisOf(8, 5)).toBe('wait');
    expect(axisOf(14, 30)).toBe('y');
    expect(axisOf(20, 14)).toBe('y');
    expect(axisOf(-30, 10)).toBe('x');
  });
  it('stops: rest, and the margins that are there', () => {
    expect(sideStops(0, 0)).toEqual([0]);
    expect(sideStops(10, 20)).toEqual([10]);
    expect(sideStops(0, 320)).toEqual([0, 320]);
    expect(sideStops(850, 1700, true)).toEqual([0, 425, 850, 1275, 1700]);
  });
  it('a pull goes outwards, or back to rest and never past it', () => {
    const stops = sideStops(850, 1700, true);
    expect(reachable(stops, 850, 850, 1)).toEqual([1275, 1700]);
    expect(reachable(stops, 850, 850, -1)).toEqual([0, 425]);
    expect(reachable(stops, 850, 1700, -1)).toEqual([850]);
    expect(reachable(stops, 850, 1700, 1)).toEqual([]);
    expect(reachable([0], 0, 0, 1)).toEqual([]);
  });
  it('gives a little, comes off, and springs back when let go before', () => {
    expect(follow(PULL_OUT, PULL_OUT)).toBeLessThan(20);
    expect(follow(300, PULL_OUT)).toBe(300);
    expect(settleAt(850, [1275, 1700], 1, PULL_OUT - 1, PULL_OUT)).toBe(850);
    expect(settleAt(850, [1275, 1700], 1, PULL_OUT + 10, PULL_OUT)).toBe(1275);
    expect(settleAt(850, [1275, 1700], 1, 800, PULL_OUT)).toBe(1700);
    expect(settleAt(1700, [850], -1, PULL_BACK + 1, PULL_BACK)).toBe(850);
  });
  it('a pane without room for text and notes puts the notes beside it', () => {
    expect(notesAside(393)).toBe(true);
    expect(notesAside(800)).toBe(false);
    expect(asideWidth(393)).toBe(322);
  });
});
