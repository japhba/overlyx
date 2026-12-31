/**
 * API keys shared with a project (Settings ▸ Project ▸ AI assistance): someone who can edit a project
 * lets its other editors' built-in agent run on one of their own keys (agentkeys.ts), in that project
 * only. Off unless switched on: for one project (`agent_key_shares`), or for all the projects the account
 * owns (`agent_key_share_all`; also Settings ▸ User) — never by itself in other people's projects, where
 * somebody else decides who may edit: anyone could otherwise add the lender to a project of theirs and
 * spend the key. The project's owner can except single people and share links for their own keys, either
 * way (`agent_key_rules`, the Share dialog): the person's rule counts before that of the link they came
 * in through, and both before the project's.
 *
 * A shared key stands in for a missing key: someone with a key of their own for that provider uses that and
 * never the shared one. With another connection of their own (a ChatGPT sign-in, another provider's key)
 * the lent one is in the model menu beside it, never the default (client AgentModelPicker defaultModel) —
 * until 31 Dec 2026 any connection hid it, a ChatGPT sign-in that had run out included.
 *
 * The key stays where it is — sealed, with its owner's account; the others see whose it is, nothing of
 * it. agentnet.ts's proxy decides at every model request (sharedKey), from the thread the request names:
 * the share still stands, its owner can still edit the project, and so can the one asking — a guest
 * who came in through an edit link too, unless the lender left them out (`guests`). A thread on a
 * shared key reads its own project only (agent.ts), as the key is lent for it. For a guest it is the
 * only agent there is: they have no connections of their own (guests.ts, agent.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { db } from './db.ts';
import { atLeast, linksOf, projectRow, roleFor } from './access.ts';
import { toSessionUser, type SessionUser } from './auth.ts';
import { KEY_PROVIDERS, keyHints, isKeyProvider, type KeyProvider } from './agentkeys.ts';

// (the tables: db.ts — namespaces.ts, access.ts and accounts.ts move and empty it with its project)

const authFile = (userId: number) => path.join(config.agentDir, 'agent-home', String(userId), 'auth.json');
const changedAt = (file: string): number | null => { try { return fs.statSync(file).mtimeMs; } catch { return null; } };

/**
 * What codex says (on stderr) when OpenAI no longer renews a ChatGPT sign-in. It goes on calling the
 * account signed in, and every request of it fails: such a sign-in counts as none, until the file is
 * written again (a new sign-in).
 */
export const SIGN_IN_OVER = /failed to refresh.*(refresh token|log ?out and sign in)/i;
const over = new Map<number, number>();
export function signInOver(userId: number): void { const at = changedAt(authFile(userId)); if (at !== null) over.set(userId, at); }
export const isSignInOver = (userId: number): boolean => over.has(userId) && over.get(userId) === changedAt(authFile(userId));

/** The user signed in to the Agent panel with their ChatGPT account (the sign-in file exists; asking codex would start it). */
export function codexSignedIn(userId: number): boolean {
  return config.agent.enabled && fs.existsSync(authFile(userId)) && !isSignInOver(userId);
}

export const userById = (id: number): SessionUser | null => {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Parameters<typeof toSessionUser>[0] | undefined;
  return row ? toSessionUser(row) : null;
};

export interface SharedKey { provider: KeyProvider; userId: number; name: string }
/** a key somebody lends in a project: to its editors in general (`base`; `guests`: those without an account too), or only by its rules */
interface Lending extends SharedKey { base: boolean; guests: boolean; rules: Map<string, boolean> }

const userRule = (id: number) => `user:${id}`;
const linkRule = (token: string) => `link:${token}`;

/** What the account lends of its keys in `project`, by provider: to its editors in general, and by its rules. */
function lendingsOf(user: SessionUser, project: string): Lending[] {
  const owns = projectRow(project)?.owner_id === user.id;
  const rows = new Map((db.prepare('SELECT provider, guests, shared FROM agent_key_shares WHERE project = ? AND user_id = ?').all(project, user.id) as { provider: string; guests: number; shared: number | null }[]).map(r => [r.provider, r]));
  const all = new Map((owns ? db.prepare('SELECT provider, guests FROM agent_key_share_all WHERE user_id = ?').all(user.id) as { provider: string; guests: number }[] : []).map(r => [r.provider, r]));
  const rules = db.prepare('SELECT provider, who, allow FROM agent_key_rules WHERE project = ? AND user_id = ?').all(project, user.id) as { provider: string; who: string; allow: number }[];
  const has = keyHints(user.id);
  return KEY_PROVIDERS.filter(p => has[p]).map(p => {
    const here = rows.get(p), every = all.get(p);
    return {
      provider: p, userId: user.id, name: user.name,
      base: here?.shared != null ? !!here.shared : !!every,
      guests: !!(here ?? every ?? { guests: 1 }).guests,
      // (a former owner has no Share dialog to take an exception back in: only what they keep back still counts)
      rules: new Map(rules.filter(r => r.provider === p && (owns || !r.allow)).map(r => [r.who, !!r.allow])),
    };
  });
}

/** Whether the lending is for this person, who came in through the share link `link` (null: not through one). */
const isFor = (l: Lending, u: SessionUser, link: string | null): boolean =>
  l.rules.get(userRule(u.id)) ?? (link ? l.rules.get(linkRule(link)) : undefined) ?? (l.base && (!u.guest || l.guests));

const linkOf = (userId: number, project: string): string | null =>
  (db.prepare("SELECT link_token FROM project_members WHERE project = ? AND user_id = ? AND via = 'link'").get(project, userId) as { link_token: string | null } | undefined)?.link_token ?? null;

/** The keys `user` may use in `project`: lent by people who can edit it now — the project owner's first, then the oldest. */
function standing(user: SessionUser, project: string): SharedKey[] {
  const owner = projectRow(project)?.owner_id ?? null;
  const lenders = (db.prepare('SELECT user_id, MIN(created_at) AS at FROM agent_key_shares WHERE project = ? GROUP BY user_id ORDER BY at, user_id').all(project) as { user_id: number }[]).map(r => r.user_id);
  const link = linkOf(user.id, project);
  return [...new Set([...(owner === null ? [] : [owner]), ...lenders])].filter(id => id !== user.id).flatMap(id => {
    const u = userById(id);
    if (!u || !atLeast(roleFor(u, project), 'edit')) return [];
    return lendingsOf(u, project).filter(l => isFor(l, user, link)).map(({ provider, userId, name }) => ({ provider, userId, name }));
  });
}

/** The shared keys `user`'s agent can run on in `project`, one per provider they have no key of their own for. */
export function sharedKeys(user: SessionUser, project: string): SharedKey[] {
  if (!atLeast(roleFor(user, project), 'edit')) return [];
  const own = keyHints(user.id);
  const all = standing(user, project);
  return KEY_PROVIDERS.filter(p => !own[p]).flatMap(p => all.find(s => s.provider === p) ?? []);
}

export const sharedKey = (user: SessionUser, project: string, provider: KeyProvider): SharedKey | null =>
  sharedKeys(user, project).find(s => s.provider === provider) ?? null;

/** The same, for a model request (agentnet.ts): the account behind the agent's credential and the thread its request names. */
export function sharedKeyForThread(userId: number, threadKey: string | undefined, provider: KeyProvider): SharedKey | null {
  if (!threadKey) return null;
  const row = db.prepare('SELECT project FROM agent_threads WHERE mcp_key = ? AND user_id = ? AND provider = ?').get(threadKey, userId, provider) as { project: string } | undefined;
  const user = row ? userById(userId) : null;
  return row && user ? sharedKey(user, row.project, provider) : null;
}

/** whom a key of one's own is for, asked in a project: nobody, its editors, those of every project the account owns */
export type KeyShareScope = 'off' | 'project' | 'all';
export const isKeyShareScope = (x: unknown): x is KeyShareScope => x === 'off' || x === 'project' || x === 'all';

export interface KeyShares {
  /** `some`: not the project's, but lent to single people or links; `elsewhere`: off here, on in the account's other projects */
  mine: { provider: KeyProvider; hint: string; shared: boolean; scope: KeyShareScope; guests: boolean; some: boolean; elsewhere: boolean }[];
  others: { provider: KeyProvider; name: string }[];
  /** the project's owner: which people (account id) and share links (token) that can edit have a key of theirs; null for others */
  exceptions: { people: Record<number, boolean>; links: Record<string, boolean> } | null;
}

/** Settings ▸ Project ▸ AI assistance and the Share dialog: the account's keys and whom they are for, and what others share. */
export function keyShares(user: SessionUser, project: string): KeyShares {
  const hints = keyHints(user.id);
  const owns = projectRow(project)?.owner_id === user.id;
  const mine = lendingsOf(user, project);
  const every = new Set(owns ? KEY_PROVIDERS.filter(p => shareAllRow(user.id, p)) : []);
  let exceptions: KeyShares['exceptions'] = null;
  if (owns) {
    exceptions = { people: {}, links: {} };
    for (const m of db.prepare("SELECT user_id FROM project_members WHERE project = ? AND role = 'edit' AND user_id IS NOT NULL").all(project) as { user_id: number }[]) {
      const u = userById(m.user_id), link = linkOf(m.user_id, project);
      if (u) exceptions.people[u.id] = mine.some(l => isFor(l, u, link));
    }
    for (const l of linksOf(project)) if (l.role === 'edit' && !l.path) exceptions.links[l.token] = mine.some(k => k.rules.get(linkRule(l.token)) ?? k.base);
  }
  return {
    mine: mine.map(l => ({ provider: l.provider, hint: hints[l.provider]!.hint, shared: l.base, scope: !l.base ? 'off' : every.has(l.provider) ? 'all' : 'project', guests: l.guests, some: !l.base && [...l.rules.values()].includes(true), elsewhere: !l.base && every.has(l.provider) })),
    others: standing(user, project).map(({ provider, name }) => ({ provider, name })),
    exceptions,
  };
}

const shareAllRow = (userId: number, provider: KeyProvider) => db.prepare('SELECT guests FROM agent_key_share_all WHERE user_id = ? AND provider = ?').get(userId, provider) as { guests: number } | undefined;

/** Lend a key to the editors of every project the account owns, or no longer (projects it was lent to one by one keep it). */
export function setShareAll(userId: number, provider: KeyProvider, on: boolean, guests = true): void {
  if (on) db.prepare('INSERT INTO agent_key_share_all (user_id, provider, guests, created_at) VALUES (?,?,?,?) ON CONFLICT(user_id, provider) DO UPDATE SET guests = excluded.guests').run(userId, provider, guests ? 1 : 0, Date.now());
  else db.prepare('DELETE FROM agent_key_share_all WHERE user_id = ? AND provider = ?').run(userId, provider);
}

/**
 * Whom the account's key is for, said in one project. 'off' where all the account's projects have it
 * keeps it from this one only; 'project' where they have it takes it from the others; 'all' is for the
 * project's owner (the caller checks).
 */
export function setKeyShare(userId: number, project: string, provider: KeyProvider, scope: KeyShareScope, guests = true): void {
  const put = (shared: 0 | 1 | null) => db.prepare('INSERT INTO agent_key_shares (project, user_id, provider, created_at, guests, shared) VALUES (?,?,?,?,?,?) ON CONFLICT(project, user_id, provider) DO UPDATE SET guests = excluded.guests, shared = excluded.shared').run(project, userId, provider, Date.now(), guests ? 1 : 0, shared);
  const drop = () => db.prepare('DELETE FROM agent_key_shares WHERE project = ? AND user_id = ? AND provider = ?').run(project, userId, provider);
  db.transaction(() => {
    const every = projectRow(project)?.owner_id === userId ? shareAllRow(userId, provider) : undefined;
    if (scope === 'off') {
      if (every) put(0); else drop();
      // (nobody: the people and links it was lent to in particular included)
      db.prepare('DELETE FROM agent_key_rules WHERE project = ? AND user_id = ? AND provider = ? AND allow = 1').run(project, userId, provider);
    } else if (scope === 'project') {
      if (every) setShareAll(userId, provider, false);
      put(1);
    } else {
      if (!every) setShareAll(userId, provider, true, guests);
      // (guests: the setting of all projects, or this one's own)
      if (every && !!every.guests !== guests) put(null); else drop();
    }
  })();
}

/** The project's owner lends their keys to one person or share link of it, or keeps them from it (the Share dialog). */
export function setKeyRule(owner: SessionUser, project: string, to: { user: SessionUser } | { link: string }, on: boolean): void {
  const who = 'user' in to ? userRule(to.user.id) : linkRule(to.link);
  const put = (provider: KeyProvider, allow: boolean) => db.prepare('INSERT OR REPLACE INTO agent_key_rules (project, user_id, provider, who, allow) VALUES (?,?,?,?,?)').run(project, owner.id, provider, who, allow ? 1 : 0);
  db.transaction(() => {
    // (every provider: a key added or shared later is not for them either)
    if (!on) { for (const p of KEY_PROVIDERS) put(p, false); return; }
    db.prepare('DELETE FROM agent_key_rules WHERE project = ? AND user_id = ? AND who = ?').run(project, owner.id, who);
    const mine = lendingsOf(owner, project);
    const has = (l: Lending) => ('user' in to ? isFor(l, to.user, linkOf(to.user.id, project)) : l.base);
    if (mine.some(has)) return;
    // the keys the project has, or else all of them
    const shared = mine.filter(l => l.base);
    for (const l of shared.length ? shared : mine) put(l.provider, true);
  })();
}

/** Settings ▸ User ▸ AI assistance: each key of the account, whether all its projects have it, and the projects where it is otherwise. */
export interface KeySharing { provider: KeyProvider; hint: string; all: boolean; guests: boolean; /** lent there one by one */ projects: string[]; /** kept from these although all have it */ except: string[] }
export function keySharing(user: SessionUser): KeySharing[] {
  const hints = keyHints(user.id);
  const rows = db.prepare('SELECT project, provider, shared FROM agent_key_shares WHERE user_id = ? AND shared IS NOT NULL ORDER BY project').all(user.id) as { project: string; provider: string; shared: number }[];
  return KEY_PROVIDERS.filter(p => hints[p]).map(p => {
    const every = shareAllRow(user.id, p);
    const of = (shared: number) => rows.filter(r => r.provider === p && r.shared === shared && (projectRow(r.project)?.owner_id === user.id ? shared === (every ? 0 : 1) : shared === 1)).map(r => r.project);
    return { provider: p, hint: hints[p]!.hint, all: !!every, guests: every ? !!every.guests : true, projects: of(1), except: of(0) };
  });
}
