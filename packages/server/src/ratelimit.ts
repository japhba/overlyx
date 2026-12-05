/**
 * The server's one rate limiter: `allow(key, max, windowMs)` says whether `key` may act once more —
 * at most `max` times within any `windowMs` (a sliding window, kept in memory; a restart forgets it).
 * A key names what is limited and for whom: `search:<user id>`, `vscode-error:<address>` (`addressKey`),
 * `oauth-register` (everybody together).
 *
 * A key whose window has passed is forgotten. Keys made from an address are partly the requester's to
 * choose (one holder of a /48 has 65,536 networks of /64), so a table that only grew was a slow way to
 * fill the server's memory.
 */
import net from 'node:net';

/**
 * The requester's address as a limit counts it: an IPv6 address by its /64 — the network one home,
 * phone or rented server is given, with 2^64 addresses in it to take a fresh one from for every
 * request (each would be a new key, and every per-address limit void) — and an IPv4 address as it is,
 * also when written as IPv6 (`::ffff:192.0.2.1`).
 */
export function addressKey(ip: string | undefined | null): string {
  const a = String(ip ?? '').replace(/%.*$/, '');
  if (!net.isIPv6(a)) return a || 'x';
  // the dotted tail of an IPv4-mapped (or -embedded) address as two groups
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a);
  const hex = v4 ? a.slice(0, v4.index) + ((+v4[1] << 8) | +v4[2]).toString(16) + ':' + ((+v4[3] << 8) | +v4[4]).toString(16) : a;
  const [head, tail] = hex.split('::');
  const h = head ? head.split(':') : [], t = tail === undefined ? [] : tail ? tail.split(':') : [];
  const groups = [...h, ...Array(8 - h.length - t.length).fill('0'), ...t].map(g => parseInt(g, 16));
  if (groups.slice(0, 5).every(g => g === 0) && groups[5] === 0xffff) return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
  return groups.slice(0, 4).map(g => g.toString(16)).join(':') + '::/64';
}

const buckets = new Map<string, { times: number[]; windowMs: number }>();
/** past this many keys the table is swept of the ones whose window has passed (not more often than SWEEP_GAP_MS) */
const SWEEP_AT = 5000, SWEEP_GAP_MS = 10_000;
let sweptAt = 0;

function sweep(now: number): void {
  sweptAt = now;
  for (const [key, b] of buckets) if (!b.times.length || now - b.times[b.times.length - 1] >= b.windowMs) buckets.delete(key);
}

export function allow(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  if (buckets.size >= SWEEP_AT && now - sweptAt >= SWEEP_GAP_MS) sweep(now);
  const b = buckets.get(key);
  const times = b ? b.times.filter(t => now - t < windowMs) : [];
  const ok = times.length < max;
  if (ok) times.push(now);
  if (times.length) buckets.set(key, { times, windowMs }); else buckets.delete(key);
  return ok;
}

/** (tests) how many keys are remembered */
export function rateLimitKeys(): number { return buckets.size; }
