/**
 * Server-sent event streams that outlive a deploy (client eventstream.ts): the browser's EventSource
 * gives up for good on an answer that is not 200 — the proxy's 502 during a restart — so a stream
 * that was open is opened again on a back-off, and says it missed events; one that never opened
 * (no access, not for guests) is not asked again.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

class FakeSource {
  static all: FakeSource[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) { FakeSource.all.push(this); }
  close() { this.closed = true; this.readyState = 2; }
  // the server's side
  open() { this.readyState = 1; this.onopen?.(); }
  send(data: string) { this.onmessage?.({ data } as MessageEvent); }
  /** the connection dropped: the browser reconnects by itself */
  drop() { this.readyState = 0; this.onerror?.(); }
  /** an answer that is not 200 (the proxy's 502): the browser gives up */
  refuse() { this.readyState = 2; this.onerror?.(); }
}
const last = () => FakeSource.all[FakeSource.all.length - 1];

let win: EventTarget, doc: EventTarget & { visibilityState: string };
beforeEach(() => {
  vi.useFakeTimers();
  FakeSource.all = [];
  win = new EventTarget();
  doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('EventSource', FakeSource);
  vi.stubGlobal('addEventListener', win.addEventListener.bind(win));
  vi.stubGlobal('removeEventListener', win.removeEventListener.bind(win));
  vi.stubGlobal('document', doc);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const { liveStream, RETRY_FIRST_MS, RETRY_MAX_MS } = await import('../packages/client/src/eventstream.ts');

describe('a live event stream', () => {
  it('a stream the proxy refused during a restart is opened again, 1 s, 2 s … 30 s apart, and says it missed events', () => {
    const got: string[] = [], opens: boolean[] = [];
    const stream = liveStream('/api/projects/p/events', { message: e => got.push(e.data), open: again => opens.push(again) });
    last().open(); last().send('a');
    expect(stream.open).toBe(true);
    last().refuse();
    expect(stream.open).toBe(false);   // the server went away, the browser's reconnection met the 502
    expect(FakeSource.all).toHaveLength(1);
    const gaps: number[] = [];
    let since = 0;
    for (let t = 0; t < 4 * RETRY_MAX_MS; t += 100) {
      vi.advanceTimersByTime(100); since += 100;
      if (FakeSource.all.length > gaps.length + 1) { gaps.push(since); since = 0; if (gaps.length < 7) last().refuse(); }
    }
    expect(gaps.slice(0, 7)).toEqual([1000, 2000, 4000, 8000, 16000, RETRY_MAX_MS, RETRY_MAX_MS]);
    last().open(); last().send('b');
    expect(got).toEqual(['a', 'b']);
    expect(opens).toEqual([false, true]);
    stream.close();
    expect(last().closed).toBe(true);
    vi.advanceTimersByTime(RETRY_MAX_MS * 2);
    expect(FakeSource.all.length).toBe(gaps.length + 1);
  });

  it('the browser\'s own reconnection after a dropped connection counts as a gap too, and nothing more is done', () => {
    const opens: boolean[] = [];
    liveStream('/x', { message: () => {}, open: again => opens.push(again) });
    last().open(); last().drop(); last().open();
    expect(opens).toEqual([false, true]);
    expect(FakeSource.all).toHaveLength(1);
  });

  it('a stream that never opened (no access, a guest) is not asked again', () => {
    liveStream('/x', { message: () => {} });
    last().refuse();
    vi.advanceTimersByTime(RETRY_MAX_MS * 3);
    expect(FakeSource.all).toHaveLength(1);
  });

  it('the network or the tab back: opened again at once, without waiting out the back-off', () => {
    liveStream('/x', { message: () => {} });
    last().open(); last().refuse();
    vi.advanceTimersByTime(RETRY_FIRST_MS); last().refuse();   // now 2 s to wait
    expect(FakeSource.all).toHaveLength(2);
    win.dispatchEvent(new Event('online'));
    expect(FakeSource.all).toHaveLength(3);
    last().refuse();
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(FakeSource.all).toHaveLength(4);
  });
});
