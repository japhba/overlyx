/**
 * A server-sent event stream that outlives a restart of the server. The browser's EventSource
 * reconnects by itself after a network error, but an HTTP answer other than 200 ends it for good —
 * and the proxy in front of the server answers 502 / 503 for the ~20 s of each deploy's restart,
 * which is when the browser's reconnection arrives. So every open tab's streams (a project's file,
 * figure and settings events, Tandem, the agents' panels) went silent at every deploy until the page
 * was reloaded.
 *
 * Here a stream that was open and ended so is opened again: 1 s, 2 s, 4 s … 30 s apart, at once when
 * the network or the tab comes back or this tab is signed in again. A stream that never opened was
 * answered (no access, not for guests, too many screens): it is not asked again. `open(again)` says
 * when the stream (re)opened — `again` after a gap, whoever reconnected, in which events were missed.
 */
import { SIGNED_IN_EVENT } from './editor/refusal';

export const RETRY_FIRST_MS = 1000, RETRY_MAX_MS = 30000;

export interface StreamHandlers {
  message(ev: MessageEvent): void;
  open?(again: boolean): void;
}

export interface LiveStream {
  /** the stream is open now (the server knows this listener) */
  readonly open: boolean;
  close(): void;
}

/** Listen to `url` until `close()`. */
export function liveStream(url: string, on: StreamHandlers): LiveStream {
  let es: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let wait = RETRY_FIRST_MS, opened = false, lost = false, stopped = false;
  const start = () => {
    timer = null;
    if (stopped) return;
    const s = es = new EventSource(url);
    s.onmessage = (ev) => on.message(ev);
    s.onopen = () => {
      const again = opened && lost;
      opened = true; lost = false; wait = RETRY_FIRST_MS;
      on.open?.(again);
    };
    s.onerror = () => {
      lost = true;
      // CONNECTING: the browser tries again by itself; CLOSED: it has given up (an answer that was not 200)
      if (es !== s || s.readyState !== 2) return;
      s.close(); es = null;
      if (!opened) return;
      timer = setTimeout(start, wait);
      wait = Math.min(wait * 2, RETRY_MAX_MS);
    };
  };
  const now = () => { if (!stopped && !es && timer) { clearTimeout(timer); start(); } };
  const onVisible = () => { if (document.visibilityState === 'visible') now(); };
  addEventListener('online', now);
  addEventListener(SIGNED_IN_EVENT, now);
  document.addEventListener('visibilitychange', onVisible);
  start();
  return {
    get open() { return es?.readyState === 1; },
    close() {
      stopped = true;
      if (timer) clearTimeout(timer);
      es?.close(); es = null;
      removeEventListener('online', now);
      removeEventListener(SIGNED_IN_EVENT, now);
      document.removeEventListener('visibilitychange', onVisible);
    },
  };
}
