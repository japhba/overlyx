/**
 * An end-to-end encrypted document's socket (client e2e/socket.ts) hands the editor the relay's own
 * heartbeat and asks the relay when the editor's connection watch pings (client editor/connection.ts):
 * before, it made up a heartbeat every 10 s and ignored pings, so y-websocket's 30 s watchdog never
 * found a dead relay connection, and the browser's `offline` hint always replaced a working one.
 * The relay client and the project's keys are stand-ins here; the provider and the watch are real.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const relay = vi.hoisted(() => ({ clients: [] as { h: Record<string, (...a: unknown[]) => void>; pings: number; closed: boolean }[] }));
vi.mock('../packages/client/src/e2e/relay', () => ({
  wantsCompaction: () => false,
  RelayClient: class {
    pings = 0; closed = false; open = true;
    constructor(_p: string, _d: string, _k: unknown, readonly h: Record<string, (...a: unknown[]) => void>) { relay.clients.push(this as never); }
    ping() { this.pings++; }
    close() { this.closed = true; }
    sendUpdate() { return 1; }
    sendAwareness() {}
    sendSnapshot() {}
    hello() {}
  },
}));
vi.mock('../packages/client/src/e2e/project', () => ({
  isE2eDocId: () => true,
  openE2eProject: async () => ({ name: 'a/p', role: 'edit', key: {}, ready: Promise.resolve(), entry: () => ({ kind: 'doc', id: 'd1' }) }),
}));

import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { E2eSocket } from '../packages/client/src/e2e/socket';
import { watchConnection, PROBE_MS, type ConnectionWatch } from '../packages/client/src/editor/connection';

let provider: WebsocketProvider, watch: ConnectionWatch, win: EventTarget;
const client = () => relay.clients[relay.clients.length - 1];
beforeEach(async () => {
  vi.useFakeTimers();
  relay.clients.length = 0;
  win = new EventTarget();
  provider = new WebsocketProvider('ws://test/ws', '', new Y.Doc(), { params: { doc: 'a/p/main.tex' }, disableBc: true, connect: false, WebSocketPolyfill: E2eSocket as unknown as typeof WebSocket });
  watch = watchConnection(provider, { active: () => true, onChange: () => {} }, { window: win, document: new EventTarget(), online: () => false, visible: () => true, ticker: () => null });
  provider.connect();
  await vi.advanceTimersByTimeAsync(0);
  client().h.synced(0);
  expect(provider.wsconnected).toBe(true);
});
afterEach(() => { watch.destroy(); provider.destroy(); vi.useRealTimers(); });

describe('an encrypted document\'s connection', () => {
  it('passes the relay\'s heartbeat on and makes up none of its own, so a silent relay is found', async () => {
    const handlers = (provider as unknown as { messageHandlers: ((...a: unknown[]) => void)[] }).messageHandlers;
    const watchBeat = handlers[4];
    let beats = 0;
    handlers[4] = (...a) => { beats++; watchBeat(...a); };
    await vi.advanceTimersByTimeAsync(60000);
    expect(beats).toBe(0);   // (before: one every 10 s, whatever the relay did)
    client().h.heartbeat();
    expect(beats).toBe(1);
    // nothing heard for 30 s (lib0's clock is the real one: the watchdog's input is set back): replaced
    provider.wsLastMessageReceived = 0;
    await vi.advanceTimersByTimeAsync(3500);
    expect(relay.clients[0].closed).toBe(true);
    expect(relay.clients.length).toBeGreaterThan(1);
  });

  it('the browser says "offline": the relay is asked, and a connection that answers stays', async () => {
    win.dispatchEvent(new Event('offline'));
    expect(client().pings).toBe(1);
    client().h.heartbeat();   // the relay's answer
    await vi.advanceTimersByTimeAsync(PROBE_MS + 1);
    expect(relay.clients).toHaveLength(1);
    expect(client().closed).toBe(false);
    // no answer: replaced
    win.dispatchEvent(new Event('offline'));
    await vi.advanceTimersByTimeAsync(PROBE_MS + 400);   // (the socket lets a last batch leave for 300 ms)
    expect(relay.clients[0].closed).toBe(true);
  });
});
