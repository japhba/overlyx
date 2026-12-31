import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { parse as parseCookie } from 'cookie';
import type { Request, Response, NextFunction, Router } from 'express';
import express from 'express';
import { db, pickColor, type UserRow } from './db.ts';
import { config, JWT_SECRET } from './config.ts';
import { adoptGuest, bindInvitations, isInvited } from './access.ts';
import { notifySignup } from './mailer.ts';
import { tidy } from '@overlyx/core/agentname.ts';
import { isDriveCallback, finishConnect } from './gdocs/google.ts';
import type { AccessScope } from './tokenAuth.ts';
import { sessionGeneration, sessionEnded, endSession, bumpSessionGeneration } from './sessiongen.ts';
import { addressKey } from './ratelimit.ts';

export interface SessionUser {
  id: number; username: string; name: string; color: string; isAdmin: boolean; avatar?: string | null; email?: string | null;
  /** a temporary account: came in through a share link without signing in (createGuest) */
  guest?: boolean;
  /** signed in with a credential narrowed to some projects / read only (tokenAuth.ts); access.ts applies it */
  scope?: AccessScope;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384 }).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

/** what a password is checked against where there is none (no such user, a Google account): the same work, so the time taken does not tell which */
const NO_PASSWORD = `scrypt$${'0'.repeat(32)}$${'0'.repeat(128)}`;

/**
 * Whether `password` is the one `stored` (hashPassword's form) was made from. Off the event loop
 * (crypto.scrypt, ~50 ms of the thread pool — scryptSync held every editor that long per attempt),
 * and as slow for a missing or unusable `stored` as for a real one.
 */
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const usable = !!stored && stored.split('$')[0] === 'scrypt';
  const [, salt, hash] = (usable ? stored! : NO_PASSWORD).split('$');
  const test = await new Promise<Buffer>((resolve, reject) => crypto.scrypt(password, salt, 64, { N: 16384 }, (e, key) => (e ? reject(e) : resolve(key))));
  const ref = Buffer.from(hash, 'hex');
  return usable && test.length === ref.length && crypto.timingSafeEqual(test, ref);
}

/** Generate a strong random password (letters, digits, symbols; 20 chars). */
export function generatePassword(len = 20): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_!@#%+=';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

export function createUser(username: string, displayName: string, password: string | null, opts: { email?: string; googleSub?: string; isAdmin?: boolean; avatar?: string } = {}): UserRow {
  const stmt = db.prepare('INSERT INTO users (username, display_name, password_hash, color, email, google_sub, is_admin, created_at, avatar_url) VALUES (?,?,?,?,?,?,?,?,?)');
  const info = stmt.run(username, displayName, password ? hashPassword(password) : null, pickColor(), opts.email ?? null, opts.googleSub ?? null, opts.isAdmin ? 1 : 0, Date.now(), opts.avatar ?? null);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid) as UserRow;
}

/** Anonymous visitors get a face and a name (Google Docs' "Anonymous Capybara"). */
const GUEST_ANIMALS = ['Aardvark', 'Badger', 'Capybara', 'Dolphin', 'Elk', 'Fox', 'Gecko', 'Heron', 'Ibis', 'Jackal', 'Koala', 'Lemur', 'Marmot', 'Narwhal', 'Otter', 'Panda', 'Quokka', 'Raccoon', 'Seal', 'Tapir', 'Urchin', 'Vole', 'Wombat', 'Yak', 'Zebra'];

/**
 * A guest: the temporary account of somebody who opened a share link without signing in. No
 * password, no e-mail; it lives as long as its session cookie and vanishes when the visitor signs
 * in (access.ts adoptGuest moves what the link granted to the real account) or is pruned. A name
 * the visitor gave on the invitation is shown as "Ada Lovelace (guest)" — nobody vouches for it —
 * and without one they are "Anonymous Otter".
 */
export function createGuest(name?: string | null): UserRow {
  const given = tidy(name ?? '').slice(0, 60).trim();
  const animal = GUEST_ANIMALS[crypto.randomInt(GUEST_ANIMALS.length)];
  for (;;) {
    const username = 'guest-' + crypto.randomBytes(5).toString('hex');
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) continue;
    const info = db.prepare('INSERT INTO users (username, display_name, password_hash, color, email, google_sub, is_admin, is_guest, created_at) VALUES (?,?,?,?,?,?,0,1,?)')
      .run(username, given ? `${given} (guest)` : 'Anonymous ' + animal, null, pickColor(), null, null, Date.now());
    return db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid) as UserRow;
  }
}

export function toSessionUser(u: UserRow): SessionUser {
  // the profile picture is served through our own origin (see /api/users/:id/avatar): third-party
  // image hosts get blocked by privacy extensions / referrer rules, and it works offline this way
  return { id: u.id, username: u.username, name: u.display_name, color: u.color, isAdmin: !!u.is_admin, avatar: u.avatar_url ? `/api/users/${u.id}/avatar` : null, email: u.email, ...(u.is_guest ? { guest: true } : {}) };
}

/** a new session's id: one browser's sign-in, kept by every renewal of its cookie (sessiongen.ts endSession) */
const newSessionId = () => crypto.randomBytes(16).toString('base64url');
/** the session each signed-in user object came with (not a field of the user: that goes to the browser in /api/auth/me) */
const sessions = new WeakMap<SessionUser, string>();
/** the session (sid) a request's or a socket's user came in with; none for a cookie from before session ids */
export function sessionOf(u: SessionUser | null | undefined): string | undefined { return u ? sessions.get(u) : undefined; }

export function signSession(u: SessionUser, sid = newSessionId()): string {
  // (`gen`: the account's session generation — a password change moves it on and signs older cookies out, sessiongen.ts;
  // `sid`: this browser's session — signing out there ends it alone)
  const gen = sessionGeneration(u.id);
  return jwt.sign({ sub: String(u.id), username: u.username, ...(gen ? { gen } : {}), sid }, JWT_SECRET, { expiresIn: `${config.sessionDays}d` });
}

/** the account of a valid session cookie, when the cookie was issued (seconds since the epoch), and its session */
function verifySession(token: string | undefined): { user: SessionUser; issuedAt: number; sid?: string } | null {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }) as { sub: string; gen?: number; iat?: number; sid?: unknown };
    const sid = typeof payload.sid === 'string' ? payload.sid : undefined;
    if (sid && sessionEnded(sid)) return null;
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(payload.sub)) as UserRow | undefined;
    if (!row || (payload.gen ?? 0) !== sessionGeneration(row.id)) return null;
    const user = toSessionUser(row);
    if (sid) sessions.set(user, sid);
    return { user, issuedAt: payload.iat ?? 0, sid };
  } catch {
    return null;
  }
}

export function userFromToken(token: string | undefined): SessionUser | null {
  return verifySession(token)?.user ?? null;
}

export function userFromCookieHeader(cookieHeader: string | undefined): SessionUser | null {
  if (!cookieHeader) return null;
  const c = parseCookie(cookieHeader);
  return userFromToken(c.ol_session);
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { user?: SessionUser } }
}

/** a session cookie older than this is issued again when the app uses it */
const RENEW_AFTER_S = 24 * 3600;

/**
 * The signed-in account of a request. A session the app is using is renewed — a new cookie, valid
 * `sessionDays` from now, once a day on the app's own requests (`/api/…`, never a static file a cache
 * could keep) — so a session ends `sessionDays` after it was last used, not after the sign-in (until
 * 28 Nov 2026 everybody was signed out mid-work a month after signing in, however much they used it).
 * A password change still ends it: the renewed cookie carries the same session generation — and the
 * same session id, so that signing out ends the renewed cookie and every copy of the old one alike (a
 * cookie from before session ids gets one at its next request). A guest's is not renewed: a guest
 * lasts `sessionDays` from coming in, when access.ts pruneGuests deletes it at the next start
 * (renewed, it was deleted mid-work at the first deploy after a month).
 */
export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  const session = req.headers.cookie ? verifySession(parseCookie(req.headers.cookie).ol_session) : null;
  req.user = session?.user;
  if (session && !session.user.guest && req.path.startsWith('/api/') && (!session.sid || Date.now() / 1000 - session.issuedAt > RENEW_AFTER_S)) {
    const sid = session.sid ?? newSessionId();
    sessions.set(session.user, sid);
    setSessionCookie(req, res, session.user, sid);
  }
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) { res.status(401).json({ error: 'not authenticated' }); return; }
  next();
}

/** `sid`: the session it renews (else a new one: a sign-in) */
export function setSessionCookie(req: Request, res: Response, u: SessionUser, sid?: string): void {
  res.cookie('ol_session', signSession(u, sid), {
    httpOnly: true, sameSite: 'lax', secure: config.publicUrl.startsWith('https') || req.secure,
    maxAge: config.sessionDays * 24 * 3600 * 1000, path: '/',
  });
}

/**
 * Settings ▸ Account ▸ Sign out everywhere else: every session of the account ends — its cookies, their
 * copies and renewals, what they hold open (sessiongen.ts bumpSessionGeneration, as a password change
 * does) — and this browser gets a cookie of the new generation, so it stays signed in (its editors are
 * closed with the rest and connect again with it). For an account that signs in with Google, which has
 * no password to change, the only way to end a session it no longer controls. Git / CLI / MCP
 * credentials are not sessions: they stay until revoked (Settings ▸ Connections).
 */
export function signOutElsewhere(req: Request, res: Response): void {
  bumpSessionGeneration(req.user!.id);
  setSessionCookie(req, res, req.user!);
}

/**
 * Where to go after a sign-in: a location hash (`#/owner/project/doc.tex`) the client asked to return
 * to. Anything else is dropped — a hash never leaves our origin, so this is not an open redirect.
 */
function safeNext(x: unknown): string {
  const s = typeof x === 'string' ? x : '';
  return /^#\/[^\s<>"'`\\]{0,1500}$/.test(s) ? s : '';
}

/* ------------------------------------------------------------------ routes */

const loginAttempts = new Map<string, { n: number; until: number }>();

export interface AuthHooks {
  /** a guest signed in: these projects were re-attributed to the account, the guest's connections must reconnect */
  onGuestLeaving?: (guestId: number) => void;
  onGuestAdopted?: (projects: string[], guestId: number) => void;
}

export function authRouter(hooks: AuthHooks = {}): Router {
  const r = express.Router();
  /** the signed-in visitor was a guest until now: the account takes over what the guest had */
  const adopt = (req: Request, row: UserRow) => {
    if (!req.user?.guest) return;
    hooks.onGuestLeaving?.(req.user.id);
    const moved = adoptGuest(req.user, row.id);
    if (moved.length) hooks.onGuestAdopted?.(moved, req.user.id);
  };

  r.post('/login', express.json(), async (req, res, next) => {
    try {
      const { username, password } = req.body ?? {};
      const ip = addressKey(req.ip);
      if (loginAttempts.size > 5000) { const now = Date.now(); for (const [k, v] of loginAttempts) if (v.until < now) loginAttempts.delete(k); }
      const la = loginAttempts.get(ip);
      if (la && la.n >= 8 && Date.now() < la.until) { res.status(429).json({ error: 'too many attempts, try again later' }); return; }
      // counted before the password is checked (that takes a while: attempts sent at once must not all get past the limit); a good one clears it
      const cur = la ?? { n: 0, until: 0 };
      cur.n++; cur.until = Date.now() + 10 * 60 * 1000;
      loginAttempts.set(ip, cur);
      const row = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username ?? '').trim().toLowerCase()) as UserRow | undefined;
      // (checked against nothing, with the same work, when there is no such user)
      const ok = await verifyPassword(String(password ?? ''), row?.password_hash ?? null);
      if (!row || !ok) {
        res.status(401).json({ error: 'invalid credentials' });
        return;
      }
      loginAttempts.delete(ip);
      bindInvitations(row.id, row.email);
      adopt(req, row);
      const u = toSessionUser(row);
      setSessionCookie(req, res, u);
      res.json({ user: u });
    } catch (e) { next(e); }
  });

  r.post('/logout', (req, res) => {
    // this browser's session ends on the server too: a copy of its cookie signs nobody in any more
    // (sessiongen.ts endSession — the account's other browsers stay signed in)
    const sid = sessionOf(req.user);
    if (req.user && sid) endSession(req.user.id, sid, Date.now() + config.sessionDays * 24 * 3600 * 1000);
    res.clearCookie('ol_session', { path: '/' });
    res.json({ ok: true });
  });

  r.get('/me', (req, res) => {
    res.json({ user: req.user ?? null, google: !!config.google.clientId, signup: config.signup });
  });

  // --- Google OAuth (active when GOOGLE_CLIENT_ID/SECRET are configured)
  r.get('/google', (req, res) => {
    if (!config.google.clientId) { res.status(404).send('Google login not configured'); return; }
    const state = crypto.randomBytes(16).toString('hex');
    res.cookie('ol_oauth_state', state, { httpOnly: true, sameSite: 'lax', maxAge: 600000, path: '/' });
    // ?next=#/owner/project/doc.tex: back to the document afterwards (a guest saving a shared project, a deep link)
    const next = safeNext(req.query.next);
    if (next) res.cookie('ol_oauth_next', next, { httpOnly: true, sameSite: 'lax', maxAge: 600000, path: '/' });
    else res.clearCookie('ol_oauth_next', { path: '/' });
    const redirect = redirectUri(req);
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('client_id', config.google.clientId);
    url.searchParams.set('redirect_uri', redirect);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'openid email profile');
    url.searchParams.set('state', state);
    res.redirect(url.toString());
  });

  r.get('/google/callback', async (req, res) => {
    try {
      const cookies = parseCookie(req.headers.cookie ?? '');
      // connecting Google Drive (the Google Docs sync) comes back through the sign-in's redirect address
      if (isDriveCallback(req.query.state, cookies as Record<string, string>)) { await finishConnect(req, res, cookies as Record<string, string>); return; }
      if (!req.query.state || req.query.state !== cookies.ol_oauth_state) { res.status(400).send('bad state'); return; }
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: String(req.query.code), client_id: config.google.clientId, client_secret: config.google.clientSecret,
          redirect_uri: redirectUri(req), grant_type: 'authorization_code',
        }),
      });
      const tok = await tokenRes.json() as { id_token?: string; access_token?: string };
      if (!tok.access_token) { res.status(401).send('google auth failed'); return; }
      const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: 'Bearer ' + tok.access_token } });
      const info = await infoRes.json() as { sub: string; email?: string; name?: string; email_verified?: boolean; picture?: string };
      const email = info.email && info.email_verified !== false ? info.email.trim().toLowerCase() : undefined;
      let row = db.prepare('SELECT * FROM users WHERE google_sub = ?').get(info.sub) as UserRow | undefined;
      if (!row && email) row = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(email) as UserRow | undefined;
      if (!row) {
        // Anyone with a Google account may sign in (they only ever see their own and shared projects,
        // like Google Docs) — unless the instance is invitation-only.
        if (config.signup === 'invited' && !isInvited(email)) {
          res.status(403).type('html').send(`<p style="font:14px sans-serif;margin:40px">This OverLyX instance is invitation-only. Ask a project owner to share a project with <b>${escapeHtml(email ?? 'your Google account')}</b>, then sign in again.</p><p style="font:14px sans-serif;margin:40px"><a href="/">Back</a></p>`);
          return;
        }
        const base = (email ?? 'google_' + info.sub).split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '') || 'user';
        let username = base; let k = 1;
        while (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) username = `${base}${k++}`;
        row = createUser(username, info.name ?? username, null, { email, googleSub: info.sub, avatar: info.picture });
        notifySignup({ name: row.display_name, username: row.username, email: row.email }, (db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c);
      } else if (!row.google_sub) {
        db.prepare('UPDATE users SET google_sub = ? WHERE id = ?').run(info.sub, row.id);
      }
      if (email && !row.email) { db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email, row.id); row.email = email; }
      // the instance owner is an administrator; invitations addressed to this e-mail now belong to the account
      if (config.ownerEmail && row.email?.toLowerCase() === config.ownerEmail && !row.is_admin) { db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(row.id); row.is_admin = 1; }
      bindInvitations(row.id, row.email);
      adopt(req, row);
      // keep the profile picture fresh on every sign-in
      if (info.picture !== undefined && info.picture !== row.avatar_url) {
        db.prepare('UPDATE users SET avatar_url = ? WHERE id = ?').run(info.picture ?? null, row.id);
        row = db.prepare('SELECT * FROM users WHERE id = ?').get(row.id) as UserRow;
      }
      setSessionCookie(req, res, toSessionUser(row));
      res.clearCookie('ol_oauth_next', { path: '/' });
      res.redirect('/' + safeNext(cookies.ol_oauth_next));
    } catch (e) {
      res.status(500).send('google auth error: ' + String(e));
    }
  });

  return r;
}

function escapeHtml(s: string): string { return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!)); }

function redirectUri(req: Request): string {
  const base = config.publicUrl || `${req.protocol}://${req.get('host')}`;
  return base.replace(/\/$/, '') + '/api/auth/google/callback';
}
