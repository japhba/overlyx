/**
 * Two devices of one account presenting the same document — a laptop and an iPad, the PC at the
 * lectern and a Mac — hand each other the presenting state directly, over a WebRTC data channel,
 * beside the document's awareness, which goes to the server and back (the user, 19 Dec 2026: "have
 * mouse sync more quickly between monitors … maybe some bluetooth might make that possible?" —
 * Bluetooth is not open to web pages; a direct connection between two browsers is).
 *
 * - With whom: the document's other clients signed in as this one, presenting it, on another device
 *   (a browser's own windows have their BroadcastChannel: presentshare.ts), that can (`presentRtc` in
 *   their awareness, set while presenting: a hash of the device's id, so two windows of one browser
 *   know each other). Of two, the one with the lower awareness client id offers.
 * - The offer and the answer go through the server (ws.ts MSG_RTC), from one connection to another of
 *   the same account only, so a device's addresses go to no one else. No STUN or TURN server: each
 *   side's own addresses (host candidates; browsers give them as mDNS names), gathered before the
 *   offer or the answer goes, so no candidates trickle after it — two devices on one network. A pair
 *   that cannot reach each other (another network, a network that keeps its devices apart) tries again
 *   after RETRY_MS and is meanwhile as before: the awareness carries everything.
 * - What: every state shared (sharePresent), on one ordered, reliable channel; the strokes (`ink`,
 *   `gone`) only when they changed since the last state the channel took (`id`, `iv`), the receiver
 *   takes them from that one. A message over CHUNK characters goes in parts. While the channel is
 *   behind (over HIGH bytes waiting) states are skipped, not queued: the next one that goes is whole.
 * - The receiver hands each state to watchPresenters as a window's BroadcastChannel state (fresh for
 *   a few seconds, then the awareness's counts again); a link that goes forgets its state at once.
 */
import type { Awareness } from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';

/** the y-websocket message the server relays between two connections of one account (server ws.ts) */
export const MSG_RTC = 10;
/** the awareness field of a screen presenting that can link: its device's mark */
export const RTC_FIELD = 'presentRtc';
/** a message's most characters in one part, the most parts */
export const CHUNK = 16_000;
const MAX_PARTS = 40;
/** the bytes waiting on a channel beyond which states are skipped */
const HIGH = 256 * 1024;
/** how long a link may take to open, the gathering of a side's addresses (ms) */
const OPEN_MS = 12_000;
const GATHER_MS = 2_500;
/** the waits before offering again after a link failed (ms) */
export const RETRY_MS = [3_000, 10_000, 30_000, 60_000];
const MAX_LINKS = 6;
const SDP_MAX = 24_000;

/* ------------------------------------------------------------------ the server's relay */

interface Signal { send(to: number, text: string): boolean }
const signals = new WeakMap<Awareness, Signal>();
const engines = new WeakMap<Awareness, RtcLinks>();

/** a y-websocket provider, as far as the relay needs it */
export interface SignalProvider {
  awareness: Awareness;
  ws: WebSocket | null;
  wsconnected: boolean;
}

/** The relay for a document's provider (its awareness's screens may link): its handler of MSG_RTC, the sender. */
export function presentSignalling(provider: SignalProvider): void {
  const aw = provider.awareness;
  const handlers = (provider as unknown as { messageHandlers: unknown[] }).messageHandlers;
  handlers[MSG_RTC] = (_enc: unknown, dec: decoding.Decoder) => {
    const to = decoding.readVarUint(dec), from = decoding.readVarUint(dec), text = decoding.readVarString(dec);
    if (to === aw.clientID) engines.get(aw)?.receive(from, text);
  };
  signals.set(aw, {
    send(to, text) {
      const ws = provider.ws;
      if (!provider.wsconnected || !ws || ws.readyState !== 1) return false;
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_RTC);
      encoding.writeVarUint(enc, to);
      encoding.writeVarUint(enc, aw.clientID);
      encoding.writeVarString(enc, text);
      try { ws.send(encoding.toUint8Array(enc)); return true; } catch { return false; }
    },
  });
}

/** whether this awareness's screen can link to others (the browser has WebRTC, its provider the relay) */
export const canLink = (aw: Awareness): boolean => typeof RTCPeerConnection === 'function' && signals.has(aw);

/** this browser's id (tandem.ts keeps it: the same for its windows), else this page's */
let pageId: string | null = null;
export function browserId(): string {
  try {
    const v = localStorage.getItem('ol.deviceId');
    if (v && /^[A-Za-z0-9_-]{6,40}$/.test(v)) return v;
  } catch { /* no storage */ }
  return (pageId ??= Math.random().toString(36).slice(2, 14));
}

/* ------------------------------------------------------------------ the messages */

/** a message as it goes on the channel: whole, or in parts "~i/n|…" */
export function framed(text: string): string[] {
  if (text.length <= CHUNK) return [text];
  const n = Math.ceil(text.length / CHUNK);
  if (n > MAX_PARTS) return [];
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(`~${i}/${n}|` + text.slice(i * CHUNK, (i + 1) * CHUNK));
  return out;
}

/** a presenter's state, as far as the links look at it (presentshare.ts PresentState) */
export interface Shared { id: unknown; iv: unknown; ink?: unknown; gone?: unknown }

/** What one side keeps of the other: what it sent last (`sent`), what came last whole (`base`), the parts of a message coming. */
export interface Wire { sent: string | null; base: { id: unknown; iv: unknown; ink: unknown; gone: unknown } | null; parts: string[] | null }
export const newWire = (): Wire => ({ sent: null, base: null, parts: null });

/** a state to send: whole when its strokes changed since the one sent before, else without them */
export function outgoing(w: Wire, state: Shared | null): string {
  if (!state) { w.sent = null; return '{"s":null}'; }
  const key = `${String(state.id)}:${String(state.iv)}`;
  const same = w.sent === key;
  w.sent = key;
  if (!same) return JSON.stringify({ s: state });
  const { ink: _ink, gone: _gone, ...rest } = state;
  return JSON.stringify({ s: rest, same: 1 });
}

/**
 * A message that came: the state it brings (null: the screen stopped presenting), undefined while
 * parts are still to come or when it is none (or leaves out strokes this side does not have).
 */
export function incoming(w: Wire, raw: unknown): Shared | null | undefined {
  if (typeof raw !== 'string') return undefined;
  let text = raw;
  if (text.charCodeAt(0) === 126) {   // "~": a part
    const m = /^~(\d{1,3})\/(\d{1,3})\|/.exec(text);
    const i = m ? Number(m[1]) : -1, n = m ? Number(m[2]) : 0;
    if (i === 0) w.parts = [];
    if (!m || !w.parts || i !== w.parts.length || i >= n || n > MAX_PARTS) { w.parts = null; return undefined; }
    w.parts.push(text.slice(m[0].length));
    if (i < n - 1) return undefined;
    text = w.parts.join('');
    w.parts = null;
  }
  let m: { s?: unknown; same?: unknown } | null;
  try { m = JSON.parse(text) as typeof m; } catch { return undefined; }
  if (!m || typeof m !== 'object' || !('s' in m)) return undefined;
  if (m.s === null) { w.base = null; return null; }
  const s = m.s as Shared;
  if (!s || typeof s !== 'object' || Array.isArray(s)) return undefined;
  if (m.same === 1) {
    const b = w.base;
    if (!b || b.id !== s.id || b.iv !== s.iv) return undefined;
    return { ...s, ink: b.ink, gone: b.gone };
  }
  w.base = { id: s.id, iv: s.iv, ink: s.ink, gone: s.gone };
  return s;
}

/* ------------------------------------------------------------------ the links */

export interface RtcHooks {
  /** this device's mark (RTC_FIELD) */
  device: string;
  /** the account an awareness state is signed in as */
  user(st: unknown): string | null;
  /** whether an awareness state presents the document */
  presenting(st: unknown): boolean;
  /** a state that came from another device (null: it stopped presenting) */
  got(client: number, state: unknown): void;
  /** a link gone: what came over it no longer counts */
  lost(client: number): void;
}

interface Link extends Wire {
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** the other screen said it stopped presenting: its link closing is no failure */
  ended: boolean;
}

/** a side's own addresses gathered (or GATHER_MS past) */
const gathered = (pc: RTCPeerConnection): Promise<void> => new Promise(resolve => {
  if (pc.iceGatheringState === 'complete') { resolve(); return; }
  const done = () => { clearTimeout(t); pc.removeEventListener('icegatheringstatechange', check); resolve(); };
  const check = () => { if (pc.iceGatheringState === 'complete') done(); };
  const t = setTimeout(done, GATHER_MS);
  pc.addEventListener('icegatheringstatechange', check);
});

/** The direct links of one document's screen (its awareness) to its account's screens on other devices. */
export class RtcLinks {
  private links = new Map<number, Link>();
  private on = false;
  /** the state shared last: the first to go on a link that opens */
  private last: Shared | null = null;
  private retry = new Map<number, { n: number; until: number }>();
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly scan = () => this.update();

  constructor(private readonly aw: Awareness, private readonly hooks: RtcHooks) {
    engines.set(aw, this);
    aw.on('destroy', () => this.stop());
  }

  /** the number of links open (for the probes) */
  get open(): number { let n = 0; for (const l of this.links.values()) if (l.dc?.readyState === 'open') n++; return n; }

  /** This screen's state, on every link open; the first starts linking, null ends it. */
  share(state: Shared | null): void {
    this.last = state;
    if (state && !this.on) {
      this.on = true;
      try { this.aw.setLocalStateField(RTC_FIELD, this.hooks.device); } catch { /* closing */ }
      this.aw.on('change', this.scan);
      this.update();
    }
    for (const l of this.links.values()) this.send(l, state);
    if (!state && this.on) {
      this.on = false;
      this.aw.off('change', this.scan);
      clearTimeout(this.retryTimer);
      try { this.aw.setLocalStateField(RTC_FIELD, null); } catch { /* closing */ }
      // (the last message on its way first)
      setTimeout(() => { if (!this.on) this.closeAll(); }, 400);
    }
  }

  stop(): void {
    this.on = false;
    this.aw.off('change', this.scan);
    clearTimeout(this.retryTimer);
    this.closeAll();
  }

  /** the screens to link with: by client */
  private wanted(): Set<number> {
    const out = new Set<number>();
    const me = this.hooks.user(this.aw.getLocalState());
    if (!me) return out;
    this.aw.getStates().forEach((st, c) => {
      if (c === this.aw.clientID || !st) return;
      const mark = (st as Record<string, unknown>)[RTC_FIELD];
      if (typeof mark === 'string' && mark !== this.hooks.device && this.hooks.presenting(st) && this.hooks.user(st) === me) out.add(c);
    });
    return out;
  }

  /** links to screens no longer wanted closed; to new ones offered (by the lower client id), unless waiting after a failure */
  private update(): void {
    if (!this.on) return;
    const want = this.wanted(), now = Date.now();
    for (const c of [...this.links.keys()]) if (!want.has(c)) this.drop(c);
    for (const c of [...this.retry.keys()]) if (!want.has(c)) this.retry.delete(c);
    let next = Infinity;
    for (const c of want) {
      if (this.links.has(c) || this.aw.clientID > c) continue;
      if (this.links.size >= MAX_LINKS) break;
      const r = this.retry.get(c);
      if (r && r.until > now) { next = Math.min(next, r.until); continue; }
      this.dial(c);
    }
    clearTimeout(this.retryTimer);
    this.retryTimer = next < Infinity ? setTimeout(this.scan, next - now + 50) : undefined;
  }

  private link(c: number): Link {
    this.drop(c);
    const pc = new RTCPeerConnection({ iceServers: [] });
    const l: Link = { pc, dc: null, timer: undefined, ended: false, ...newWire() };
    this.links.set(c, l);
    l.timer = setTimeout(() => this.fail(c, l), OPEN_MS);
    pc.onconnectionstatechange = () => {
      if (this.links.get(c) !== l) return;
      const s = pc.connectionState;
      if (s === 'failed' || s === 'closed') this.fail(c, l);
      else if (s === 'disconnected') this.hooks.lost(c);   // (the awareness counts until it is back)
    };
    return l;
  }

  private wire(c: number, l: Link, dc: RTCDataChannel): void {
    l.dc = dc;
    dc.onopen = () => {
      if (this.links.get(c) !== l) return;
      clearTimeout(l.timer);
      this.retry.delete(c);
      l.sent = null;
      if (this.last) this.send(l, this.last);
    };
    dc.onclose = () => this.fail(c, l);
    dc.onmessage = (e: MessageEvent) => {
      if (this.links.get(c) !== l) return;
      const s = incoming(l, e.data);
      if (s === undefined) return;
      l.ended = s === null;
      this.hooks.got(c, s);
    };
  }

  private dial(c: number): void {
    const l = this.link(c);
    this.wire(c, l, l.pc.createDataChannel('present', { ordered: true }));
    void (async () => {
      try {
        await l.pc.setLocalDescription(await l.pc.createOffer());
        await gathered(l.pc);
        if (this.links.get(c) !== l) return;
        const sdp = l.pc.localDescription?.sdp;
        if (!sdp || !signals.get(this.aw)?.send(c, JSON.stringify({ t: 'offer', sdp }))) this.fail(c, l);
      } catch { this.fail(c, l); }
    })();
  }

  /** an offer or an answer from another screen of this account (the server's relay) */
  receive(from: number, text: string): void {
    if (!this.on || text.length > SDP_MAX + 64) return;
    let m: { t?: unknown; sdp?: unknown } | null;
    try { m = JSON.parse(text) as typeof m; } catch { return; }
    if (!m || typeof m.sdp !== 'string' || m.sdp.length > SDP_MAX || !this.wanted().has(from)) return;
    const sdp = m.sdp;
    if (m.t === 'offer' && this.aw.clientID > from) {
      if (!this.links.has(from) && this.links.size >= MAX_LINKS) return;
      const l = this.link(from);
      l.pc.ondatachannel = e => { if (this.links.get(from) === l) this.wire(from, l, e.channel); };
      void (async () => {
        try {
          await l.pc.setRemoteDescription({ type: 'offer', sdp });
          await l.pc.setLocalDescription(await l.pc.createAnswer());
          await gathered(l.pc);
          if (this.links.get(from) !== l) return;
          const answer = l.pc.localDescription?.sdp;
          if (!answer || !signals.get(this.aw)?.send(from, JSON.stringify({ t: 'answer', sdp: answer }))) this.fail(from, l);
        } catch { this.fail(from, l); }
      })();
    } else if (m.t === 'answer') {
      const l = this.links.get(from);
      if (l && l.pc.signalingState === 'have-local-offer') l.pc.setRemoteDescription({ type: 'answer', sdp }).catch(() => this.fail(from, l));
    }
  }

  private send(l: Link, state: Shared | null): void {
    const dc = l.dc;
    if (!dc || dc.readyState !== 'open') return;
    if (state && dc.bufferedAmount > HIGH) return;   // behind: skipped (`sent` unchanged, so the next goes whole if it must)
    try { for (const part of framed(outgoing(l, state))) dc.send(part); } catch { l.sent = null; }
  }

  /** a link that failed: closed, and offered again after a while (unless its screen said it stopped) */
  private fail(c: number, l: Link): void {
    if (this.links.get(c) !== l) return;
    const ended = l.ended;
    this.drop(c);
    if (!this.on || ended) return;
    const r = this.retry.get(c), n = r ? r.n + 1 : 0;
    this.retry.set(c, { n, until: Date.now() + RETRY_MS[Math.min(n, RETRY_MS.length - 1)] });
    this.update();
  }

  private drop(c: number): void {
    const l = this.links.get(c);
    if (!l) return;
    this.links.delete(c);
    clearTimeout(l.timer);
    l.pc.onconnectionstatechange = null;
    l.pc.ondatachannel = null;
    if (l.dc) { l.dc.onopen = null; l.dc.onclose = null; l.dc.onmessage = null; }
    try { l.pc.close(); } catch { /* closed */ }
    this.hooks.lost(c);
  }

  private closeAll(): void { for (const c of [...this.links.keys()]) this.drop(c); }
}
