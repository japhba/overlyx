/**
 * API keys shared with a project (Settings ▸ Project ▸ AI assistance): someone who can edit a project
 * lets its other editors' built-in agent run on one of their own keys (agentkeys.ts), in that project
 * only. It stands in for a missing key: someone with a key of their own for that provider uses that and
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
import { atLeast, projectRow, roleFor } from './access.ts';
import { toSessionUser, type SessionUser } from './auth.ts';
import { KEY_PROVIDERS, keyHints, isKeyProvider, type KeyProvider } from './agentkeys.ts';

// (the table: db.ts — namespaces.ts, access.ts and accounts.ts move and empty it with its project)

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

const userById = (id: number): SessionUser | null => {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Parameters<typeof toSessionUser>[0] | undefined;
  return row ? toSessionUser(row) : null;
};

export interface SharedKey { provider: KeyProvider; userId: number; name: string; /** lent to guests (no account, in through an edit link) too */ guests: boolean }

/** The keys that work in `project` for its editors: those shared by people who can edit it now — the project owner's first, then the oldest. */
function standing(project: string): SharedKey[] {
  const rows = db.prepare('SELECT s.user_id, s.provider, s.guests FROM agent_key_shares s JOIN agent_keys k ON k.user_id = s.user_id AND k.provider = s.provider WHERE s.project = ? ORDER BY s.created_at, s.user_id').all(project) as { user_id: number; provider: string; guests: number }[];
  const owner = projectRow(project)?.owner_id ?? null;
  const out: SharedKey[] = [];
  for (const r of rows) {
    const u = userById(r.user_id);
    if (u && isKeyProvider(r.provider) && atLeast(roleFor(u, project), 'edit')) out.push({ provider: r.provider, userId: u.id, name: u.name, guests: !!r.guests });
  }
  return out.sort((a, b) => Number(b.userId === owner) - Number(a.userId === owner));
}

/** The shared keys `user`'s agent can run on in `project`, one per provider they have no key of their own for. */
export function sharedKeys(user: SessionUser, project: string): SharedKey[] {
  if (!atLeast(roleFor(user, project), 'edit')) return [];
  const own = keyHints(user.id);
  const all = standing(project).filter(s => s.userId !== user.id && (!user.guest || s.guests));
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

/** Settings ▸ Project ▸ AI assistance: the account's keys and which are shared with the project, and what others share there. */
export function keyShares(user: SessionUser, project: string): { mine: { provider: KeyProvider; hint: string; shared: boolean; guests: boolean }[]; others: { provider: KeyProvider; name: string }[] } {
  const hints = keyHints(user.id);
  const on = new Map((db.prepare('SELECT provider, guests FROM agent_key_shares WHERE project = ? AND user_id = ?').all(project, user.id) as { provider: string; guests: number }[]).map(r => [r.provider, !!r.guests]));
  return {
    mine: KEY_PROVIDERS.filter(p => hints[p]).map(p => ({ provider: p, hint: hints[p]!.hint, shared: on.has(p), guests: on.get(p) ?? true })),
    others: standing(project).filter(s => s.userId !== user.id).map(({ provider, name }) => ({ provider, name })),
  };
}

export function setKeyShare(userId: number, project: string, provider: KeyProvider, shared: boolean, guests = true): void {
  if (shared) db.prepare('INSERT INTO agent_key_shares (project, user_id, provider, created_at, guests) VALUES (?,?,?,?,?) ON CONFLICT(project, user_id, provider) DO UPDATE SET guests = excluded.guests').run(project, userId, provider, Date.now(), guests ? 1 : 0);
  else db.prepare('DELETE FROM agent_key_shares WHERE project = ? AND user_id = ? AND provider = ?').run(project, userId, provider);
}
