/**
 * API keys shared with a project (Settings ▸ Project ▸ AI assistance): someone who can edit a project
 * lets its other editors' built-in agent run on one of their own keys (agentkeys.ts), in that project
 * only. It stands in for a missing connection: an account with a ChatGPT sign-in or any key of its own
 * uses that and never the shared one.
 *
 * The key stays where it is — sealed, with its owner's account; the others see whose it is, nothing of
 * it. agentnet.ts's proxy decides at every model request (sharedKey), from the thread the request names:
 * the share still stands, its owner can still edit the project, and so can the one asking, who is
 * signed in (a guest through a link spends nobody's credit). A thread on a shared key reads its own
 * project only (agent.ts), as the key is lent for it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { db } from './db.ts';
import { atLeast, projectRow, roleFor } from './access.ts';
import { toSessionUser, type SessionUser } from './auth.ts';
import { KEY_PROVIDERS, keyHints, isKeyProvider, type KeyProvider } from './agentkeys.ts';

// (the table: db.ts — namespaces.ts, access.ts and accounts.ts move and empty it with its project)

/** The user signed in to the Agent panel with their ChatGPT account (the sign-in file exists; asking codex would start it). */
export function codexSignedIn(userId: number): boolean {
  return config.agent.enabled && fs.existsSync(path.join(config.agentDir, 'agent-home', String(userId), 'auth.json'));
}

/** The account has a connection of its own for the built-in agent: the ChatGPT sign-in or a key. */
export const hasOwnConnection = (userId: number): boolean => codexSignedIn(userId) || Object.keys(keyHints(userId)).length > 0;

const userById = (id: number): SessionUser | null => {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Parameters<typeof toSessionUser>[0] | undefined;
  return row ? toSessionUser(row) : null;
};

export interface SharedKey { provider: KeyProvider; userId: number; name: string }

/** The keys that work in `project` for its editors: those shared by people who can edit it now — the project owner's first, then the oldest. */
function standing(project: string): SharedKey[] {
  const rows = db.prepare('SELECT s.user_id, s.provider FROM agent_key_shares s JOIN agent_keys k ON k.user_id = s.user_id AND k.provider = s.provider WHERE s.project = ? ORDER BY s.created_at, s.user_id').all(project) as { user_id: number; provider: string }[];
  const owner = projectRow(project)?.owner_id ?? null;
  const out: SharedKey[] = [];
  for (const r of rows) {
    const u = userById(r.user_id);
    if (u && isKeyProvider(r.provider) && atLeast(roleFor(u, project), 'edit')) out.push({ provider: r.provider, userId: u.id, name: u.name });
  }
  return out.sort((a, b) => Number(b.userId === owner) - Number(a.userId === owner));
}

/** The shared keys `user`'s agent runs on in `project`, one per provider — none when they have a connection of their own. */
export function sharedKeys(user: SessionUser, project: string): SharedKey[] {
  if (user.guest || !atLeast(roleFor(user, project), 'edit') || hasOwnConnection(user.id)) return [];
  const all = standing(project).filter(s => s.userId !== user.id);
  return KEY_PROVIDERS.flatMap(p => all.find(s => s.provider === p) ?? []);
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
export function keyShares(user: SessionUser, project: string): { mine: { provider: KeyProvider; hint: string; shared: boolean }[]; others: { provider: KeyProvider; name: string }[] } {
  const hints = keyHints(user.id);
  const on = new Set((db.prepare('SELECT provider FROM agent_key_shares WHERE project = ? AND user_id = ?').all(project, user.id) as { provider: string }[]).map(r => r.provider));
  return {
    mine: KEY_PROVIDERS.filter(p => hints[p]).map(p => ({ provider: p, hint: hints[p]!.hint, shared: on.has(p) })),
    others: standing(project).filter(s => s.userId !== user.id).map(({ provider, name }) => ({ provider, name })),
  };
}

export function setKeyShare(userId: number, project: string, provider: KeyProvider, shared: boolean): void {
  if (shared) db.prepare('INSERT OR IGNORE INTO agent_key_shares (project, user_id, provider, created_at) VALUES (?,?,?,?)').run(project, userId, provider, Date.now());
  else db.prepare('DELETE FROM agent_key_shares WHERE project = ? AND user_id = ? AND provider = ?').run(project, userId, provider);
}
