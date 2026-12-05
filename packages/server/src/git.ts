/**
 * Every project is a git repository that can be cloned, pulled and pushed from a local machine:
 *
 *  - the project directory *is* the working tree (`git init` in place, a `.gitignore` for build
 *    products and LyX backups, an initial commit) — desktop LyX, OverLyX and git all work on the
 *    same files;
 *  - OverLyX **commits its own writes** automatically: five minutes after the last change, at most
 *    half an hour apart while editing goes on (`OVERLYX_GIT_COMMIT_MS`, `…_MAX_WAIT`), and always
 *    right before a clone / fetch / push is served (not a synced clone's fetch, sync.ts), so the
 *    remote is never behind what the editor shows. Commits are attributed to the people who edited;
 *  - the repository is served over **smart HTTP** at `/git/<owner>/<name>.git` by `git http-backend`
 *    (a remote from before namespaces, `/git/<name>.git`, keeps working: namespaces.ts aliases),
 *    with HTTP Basic authentication (username + OverLyX password, or either kind of *access token* —
 *    Google accounts have no password) and the project's roles: viewers may fetch, editors and the
 *    owner may push;
 *  - a **push updates the working tree** (`receive.denyCurrentBranch = updateInstead` with a
 *    `push-to-checkout` hook that keeps uncommitted changes in files the push does not touch); the
 *    file watcher then merges the new content into the open documents like any external save.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import express, { type Request, type Response } from 'express';
import { isProjectKey, projectShortName } from '@overlyx/core';
import { config } from './config.ts';
import { isE2eProject } from './e2e/store.ts';
import { projectRoom, noteWritten } from './projectsize.ts';
import { db, type UserRow } from './db.ts';
import { projectDir, listProjects } from './projects.ts';
import { manager, fileWrittenListeners } from './docs.ts';
import { verifyPassword, toSessionUser, type SessionUser } from './auth.ts';
import { roleFor, atLeast, logAccess, accessibleProjects, scopeRefusal, isPublic, isRole, createLink, addMember, addFolderMember, groupLanding } from './access.ts';
import { createOwnedProject } from './projectCreate.ts';
import { buildIncluding, buildErrors, errorLocations, lastBuild } from './export.ts';
import { canonicalProject } from './namespaces.ts';
import { verifyAccessToken } from './tokenAuth.ts';
import { accountPrefs, setAccountPrefs } from './accountprefs.ts';
import { PANEL_AGENT } from './agentwork.ts';
import { sendFileAt } from './confined.ts';
import { sealer } from './sealed.ts';
import { googleFontRoutes } from './googlefonts.ts';
import { myFontRoutes } from './myfonts.ts';
import { addressKey } from './ratelimit.ts';

const execFileP = promisify(execFile);


/** Files git should never track in a LyX project: LaTeX build products, LyX backups, our temp files. */
export const DEFAULT_GITIGNORE = `# OverLyX: LaTeX build products
*.aux
*.bbl
*.blg
*.log
*.out
*.toc
*.lof
*.lot
*.loa
*.lol
*.nav
*.snm
*.vrb
*.fls
*.fdb_latexmk
*.synctex.gz
*.synctex(busy)
*.run.xml
*.bcf
*.xdv
*.dvi
*-blx.bib
*.spl
*.idx
*.ind
*.ilg
*.glo
*.gls
*.glg
_build/
svg-inkscape/
# LyX backups, autosaves and emergency files
*.lyx~
*~
\\#*\\#
*.emergency
*.autosave
*.lyx#
# OverLyX
*.overlyx-tmp
.DS_Store
# Scripts next to the paper (plots, checks) and editor / OS leftovers
__pycache__/
*.pyc
.ipynb_checkpoints/
Thumbs.db
*.swp
`;

/**
 * Bring a `.gitignore` that OverLyX wrote (recognisable by its first line) up to the current
 * DEFAULT_GITIGNORE: patterns added since are appended, the user's own additions stay. A
 * `.gitignore` the user wrote or pushed is left alone. Returns true when the file changed.
 */
export function upgradeGitignore(dir: string): boolean {
  const file = path.join(dir, '.gitignore');
  let current: string;
  try { current = fs.readFileSync(file, 'utf8'); } catch { return false; }
  const header = DEFAULT_GITIGNORE.split('\n')[0];
  if (!current.startsWith(header)) return false;
  const have = new Set(current.split('\n').map(l => l.trim()));
  const missing = DEFAULT_GITIGNORE.split('\n').filter(l => l.trim() && !l.startsWith('#') && !have.has(l.trim()));
  if (!missing.length) return false;
  fs.writeFileSync(file, current.replace(/\s*$/, '\n') + '# OverLyX: added later\n' + missing.join('\n') + '\n', 'utf8');
  return true;
}

/** Installed as .git/hooks/push-to-checkout: a push to the checked-out branch updates the working tree. */
const PUSH_TO_CHECKOUT_HOOK = `#!/bin/sh
# Installed by OverLyX. A push to the checked-out branch updates the working tree and index
# (receive.denyCurrentBranch = updateInstead); unlike git's default, uncommitted changes in files
# the push does not touch are kept (OverLyX commits them a moment later). See githooks(5).
git update-index -q --refresh
if ! git rev-parse --verify HEAD >/dev/null 2>&1; then
  exec git read-tree -u -m "$1"
fi
exec git read-tree -u -m HEAD "$1"
`;

function gitHome(): string {
  const home = path.join(config.dataDir, 'git-home');
  fs.mkdirSync(home, { recursive: true });
  return home;
}

/**
 * Environment for every git we run: the projects may belong to another user (rsynced from a
 * laptop) — `safe.directory=*` — and nothing from the server account's own git configuration
 * (credential helpers, identities, hooks) must leak in.
 */
export function gitEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: gitHome(),
    LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8',
    GIT_TERMINAL_PROMPT: '0',
    // Command-level config (highest priority, overrides any repository .git/config): the projects
    // hold user-editable files, so a repo's own config must never make git run code as the server
    // user. hooksPath → nowhere disables every hook (pre-commit, post-receive, …); fsmonitor=false
    // stops core.fsmonitor from launching a program on status/add. safe.directory=* because the
    // projects may be owned by another account (rsynced from a laptop). symlinks=false: a link in a
    // commit (pushed, cloned from Overleaf, restored from a version) is checked out as a plain file.
    GIT_CONFIG_COUNT: '4',
    GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '*',
    GIT_CONFIG_KEY_1: 'core.hooksPath', GIT_CONFIG_VALUE_1: '/dev/null',
    GIT_CONFIG_KEY_2: 'core.fsmonitor', GIT_CONFIG_VALUE_2: 'false',
    GIT_CONFIG_KEY_3: 'core.symlinks', GIT_CONFIG_VALUE_3: 'false',
    ...extra,
  };
}

export async function git(project: string, args: string[], opts: { env?: Record<string, string>; maxBuffer?: number } = {}): Promise<string> {
  const { stdout } = await execFileP('git', ['-C', projectDir(project), ...args], { env: gitEnv(opts.env), maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024 });
  return stdout;
}

export function hasRepo(project: string): boolean {
  try { return fs.existsSync(path.join(projectDir(project), '.git')); } catch { return false; }
}

/* ------------------------------------------------------------ per-project lock */

const locks = new Map<string, Promise<unknown>>();

/** Run `fn` when no other git operation on `project` is running (commits and pushes must not interleave). */
export async function withRepoLock<T>(project: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(project) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  locks.set(project, run);
  try { return await run; }
  finally { if (locks.get(project) === run) locks.delete(project); }
}

/* --------------------------------------------------------------- repositories */

/** projects whose repository configuration was checked in this process */
const prepared = new Set<string>();

function hostName(): string {
  try { return config.publicUrl ? new URL(config.publicUrl).host : 'overlyx.local'; } catch { return 'overlyx.local'; }
}

/** Identity OverLyX commits with (as committer; the author is the person who edited when known). */
export function serverIdentity(): { name: string; email: string } {
  return { name: 'OverLyX', email: `overlyx@${hostName()}` };
}

/**
 * The address a person's commits carry: `<username>@users.noreply.<server>`, never their account
 * email — that would show to everyone who can clone the project, and GitHub refuses pushes of
 * commits that expose an address its owner keeps private.
 */
export function commitEmail(username: string): string {
  return `${username}@users.noreply.${hostName()}`;
}

/**
 * Make sure the project directory is a git repository configured for us: created (normally with a
 * `.gitignore` and an initial commit) if it is none yet; an existing repository is left alone
 * apart from the two settings a push into a checked-out branch needs. `initialCommit: false` is
 * for a CLI-created remote that must accept an unrelated existing history's first push.
 */
export async function ensureRepo(project: string, opts: { initialCommit?: boolean } = {}): Promise<void> {
  if (!config.git) return;
  if (!isProjectKey(project)) throw new Error('bad project name');
  const dir = projectDir(project);
  if (!fs.existsSync(dir)) throw new Error('project not found');
  // an end-to-end encrypted project has nothing the server could commit (e2e/store.ts)
  if (isE2eProject(project)) return;
  // prepared in this process — unless the project was deleted and created again under the same name meanwhile
  if (prepared.has(project)) { if (fs.existsSync(path.join(dir, '.git'))) return; prepared.delete(project); }
  await withRepoLock(project, async () => {
    if (prepared.has(project)) return;
    const fresh = !fs.existsSync(path.join(dir, '.git'));
    if (fresh) {
      await git(project, ['init', '-q', '-b', 'main']);
      const ignore = path.join(dir, '.gitignore');
      if (opts.initialCommit !== false && !fs.existsSync(ignore)) fs.writeFileSync(ignore, DEFAULT_GITIGNORE, 'utf8');
    } else if (upgradeGitignore(dir)) {
      console.log(`[git] "${project}": .gitignore brought up to date`);
    }
    // a push into the checked-out branch updates the working tree; symlinks are checked out as
    // plain files (a pushed link must not point our file routes outside the project)
    await git(project, ['config', 'receive.denyCurrentBranch', 'updateInstead']);
    await git(project, ['config', 'core.symlinks', 'false']);
    await git(project, ['config', 'core.quotepath', 'false']);
    const hooks = path.join(dir, '.git', 'hooks');
    fs.mkdirSync(hooks, { recursive: true });
    const hook = path.join(hooks, 'push-to-checkout');
    if (!fs.existsSync(hook)) fs.writeFileSync(hook, PUSH_TO_CHECKOUT_HOOK, { mode: 0o755 });
    prepared.add(project);
    if (fresh && opts.initialCommit !== false) {
      const n = await commitLocked(project, { message: `Import "${projectShortName(project)}" into OverLyX` });
      console.log(`[git] initialised repository for "${project}"${n ? ' (initial commit)' : ''}`);
    } else if (fresh) {
      console.log(`[git] initialised empty repository for "${project}"`);
    }
  });
}

/** Initialise the repositories of all projects that have none yet (startup, new directories). */
export async function ensureAllRepos(): Promise<void> {
  if (!config.git) return;
  for (const p of listProjects()) {
    if (prepared.has(p.name)) continue;
    try { await ensureRepo(p.name); } catch (e) { console.error(`[git] cannot initialise "${p.name}":`, e); }
  }
}

/* -------------------------------------------------------------------- commits */

interface Pending { editors: Set<number>; timer: NodeJS.Timeout | null; since: number }

/** called after OverLyX made a commit (sync.ts: the clones' branches follow) */
export const commitListeners = new Set<(project: string) => void>();
const pending = new Map<string, Pending>();

function editorsOf(ids: Iterable<number>): { name: string; email: string; username: string }[] {
  const out: { name: string; email: string; username: string }[] = [];
  for (const id of ids) {
    const u = db.prepare('SELECT username, display_name FROM users WHERE id = ?').get(id) as { username: string; display_name: string } | undefined;
    if (u) out.push({ name: u.display_name, username: u.username, email: commitEmail(u.username) });
  }
  return out;
}

/** Commit everything that changed in the working tree. Returns true when a commit was made. */
async function commitLocked(project: string, opts: { message?: string; editors?: Iterable<number> } = {}): Promise<boolean> {
  if (!hasRepo(project)) return false;
  await git(project, ['add', '-A', '--', '.']);
  const changed = (await git(project, ['diff', '--cached', '--name-only', '-z'])).split('\0').filter(Boolean);
  if (!changed.length) return false;
  const people = editorsOf(opts.editors ?? []);
  const self = serverIdentity();
  const author = people[0] ?? self;
  let message = opts.message;
  if (!message) {
    const names = changed.slice(0, 3).map(f => path.basename(f));
    message = `Update ${names.join(', ')}${changed.length > 3 ? ` and ${changed.length - 3} more` : ''}`;
    message += '\n\n' + (people.length ? `Edited in OverLyX by ${people.map(p => p.name).join(', ')}` : 'Written by OverLyX') + `\n\nFiles:\n${changed.map(f => '  ' + f).join('\n')}\n`;
  }
  await git(project, ['commit', '-q', '--no-verify', '-m', message, '--author', `${author.name} <${author.email}>`], {
    env: { GIT_COMMITTER_NAME: self.name, GIT_COMMITTER_EMAIL: self.email },
  });
  for (const l of commitListeners) l(project);
  return true;
}

/** The people who edited since the last commit; the pending timer is dropped. */
function takeEditors(project: string, extra?: number | null): Set<number> {
  const p = pending.get(project);
  const editors = new Set<number>(p?.editors ?? []);
  if (extra != null) editors.add(extra);
  if (p) { if (p.timer) clearTimeout(p.timer); pending.delete(project); }
  return editors;
}

/** A commit failed: keep its editors for the next attempt. */
function keepEditors(project: string, editors: Set<number>): void {
  const again = pending.get(project) ?? { editors: new Set<number>(), timer: null, since: Date.now() };
  for (const id of editors) again.editors.add(id);
  pending.set(project, again);
}

/** Commit the project's pending changes now (after writing what the editors hold). */
export async function commitProject(project: string, opts: { message?: string; by?: number } = {}): Promise<boolean> {
  if (!config.git) return false;
  await ensureRepo(project);
  await manager.saveProject(project);
  return withRepoLock(project, async () => {
    const editors = takeEditors(project, opts.by);
    try { return await commitLocked(project, { message: opts.message, editors }); }
    catch (e) { keepEditors(project, editors); throw e; }
  });
}

/**
 * Something changed in the project (a document was written, a file uploaded, a text file saved):
 * commit a while after the last change — with a maximum wait, so that continuous editing still
 * produces commits.
 */
export function touchProject(project: string, userIds?: number[] | number | null): void {
  if (!config.git) return;
  let p = pending.get(project);
  if (!p) { p = { editors: new Set(), timer: null, since: Date.now() }; pending.set(project, p); }
  for (const id of userIds == null ? [] : Array.isArray(userIds) ? userIds : [userIds]) p.editors.add(id);
  if (p.timer) clearTimeout(p.timer);
  const delay = Math.max(1000, Math.min(config.gitCommitMs, p.since + config.gitCommitMaxWaitMs - Date.now()));
  p.timer = setTimeout(() => { p!.timer = null; commitProject(project).catch(e => console.error(`[git] auto-commit of "${project}" failed:`, e)); }, delay);
}

/** Commit every project with pending changes (shutdown). */
export async function flushCommits(): Promise<void> {
  for (const project of [...pending.keys()]) {
    try { await commitProject(project); } catch (e) { console.error(`[git] commit of "${project}" failed:`, e); }
  }
}

if (config.git) {
  fileWrittenListeners.add((project, userIds) => touchProject(project, userIds));
}

/* ----------------------------------------------------------------------- info */

export interface CommitInfo { hash: string; author: string; date: number; message: string }
export interface RepoInfo { branch: string; commits: CommitInfo[]; pending: number; pendingFiles: string[]; head: string | null }

export async function repoInfo(project: string, limit = 12): Promise<RepoInfo> {
  await ensureRepo(project);
  await manager.saveProject(project);
  const branch = (await git(project, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => 'main')).trim();
  const log = await git(project, ['log', `-n${limit}`, '--format=%H%x1f%an%x1f%at%x1f%s']).catch(() => '');
  const commits: CommitInfo[] = log.split('\n').filter(Boolean).map(l => {
    const [hash, author, at, message] = l.split('\x1f');
    return { hash, author, date: Number(at) * 1000, message };
  });
  const status = (await git(project, ['status', '--porcelain', '-z', '--untracked-files=all'])).split('\0').filter(Boolean);
  const pendingFiles = status.map(l => l.slice(3));
  return { branch, commits, pending: pendingFiles.length, pendingFiles: pendingFiles.slice(0, 50), head: commits[0]?.hash ?? null };
}

/** The commit the checked-out branch points at, read from the ref files (no git process). */
function readHead(dir: string): string | null {
  try {
    const gitDir = path.join(dir, '.git');
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (/^[0-9a-f]{40,64}$/.test(head)) return head;
    const ref = /^ref: (refs\/[^\s]+)$/.exec(head)?.[1];
    if (!ref || ref.includes('..')) return null;
    try { return fs.readFileSync(path.join(gitDir, ref), 'utf8').trim() || null; }
    catch {
      const packed = fs.readFileSync(path.join(gitDir, 'packed-refs'), 'utf8');
      return new RegExp(`^([0-9a-f]{40,64}) ${ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm').exec(packed)?.[1] ?? null;
    }
  } catch { return null; }
}

/**
 * Step back: the whole project as it was at `hash` (a commit of its history), as a new commit on
 * top — nothing is rewritten, so the restore itself can be undone the same way. What people edited
 * meanwhile is committed first (it stays in the history). Files the commit did not have are
 * removed, ignored files (build products) are left alone; open documents take the restored files
 * over like any external change.
 */
export async function restoreProject(project: string, hash: string, by: number | null): Promise<{ restored: boolean; head: string | null; files: string[] }> {
  if (!/^[0-9a-f]{7,64}$/.test(hash)) throw new Error('not a commit');
  await ensureRepo(project);
  await manager.saveProject(project);
  const result = await withRepoLock(project, async () => {
    const editors = takeEditors(project);
    try { await commitLocked(project, { editors }); } catch (e) { keepEditors(project, editors); throw e; }
    const full = (await git(project, ['rev-parse', '--verify', '--quiet', `${hash}^{commit}`]).catch(() => '')).trim();
    if (!full) throw new Error(`no commit ${hash} in this project`);
    const ancestor = await git(project, ['merge-base', '--is-ancestor', full, 'HEAD']).then(() => true, () => false);
    if (!ancestor) throw new Error(`${hash} is not in this project's history`);
    const subject = (await git(project, ['log', '-1', '--format=%s', full])).trim();
    const files = (await git(project, ['diff', '--name-only', '-z', 'HEAD', full])).split('\0').filter(Boolean);
    if (!files.length) return { restored: false, files };
    // index and working tree as the commit had them (tracked files it lacks are removed)
    await git(project, ['read-tree', '-u', '--reset', full]);
    const who = editorsOf(by == null ? [] : [by])[0];
    await git(project, ['commit', '-q', '--no-verify', '-m', `Restore the project to ${full.slice(0, 7)} (“${subject.slice(0, 120)}”)\n\nFiles:\n${files.map(f => '  ' + f).join('\n')}\n`,
      ...(who ? ['--author', `${who.name} <${who.email}>`] : [])], { env: { GIT_COMMITTER_NAME: serverIdentity().name, GIT_COMMITTER_EMAIL: serverIdentity().email } });
    return { restored: true, files };
  });
  // open documents: take the restored text over now rather than when the watcher gets to it
  if (result.restored) for (const [id, doc] of manager.docs) if (id.startsWith(project + '/')) { try { await doc.absorbExternalChangeAsync(); } catch (e) { console.error(`[git] ${id}: reload after restore failed:`, e); } }
  if (result.restored) console.log(`[git] "${project}" restored to ${hash.slice(0, 7)} (${result.files.length} files)`);
  return { ...result, head: readHead(projectDir(project)) };
}

/** The clone URL of a project as seen from outside. */
export function cloneUrl(req: Request, project: string): string {
  const base = (config.publicUrl || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  return `${base}/git/${project.split('/').map(encodeURIComponent).join('/')}.git`;
}

/* --------------------------------------------------------------------- tokens */

export interface TokenRow { id: number; user_id: number; name: string; token_hash: string; token_plain: string | null; created_at: number; last_used_at: number | null }

function hashToken(token: string): string { return crypto.createHash('sha256').update(token).digest('hex'); }

// the token kept for copying again (allowRecopyTokens) is sealed (sealed.ts)
const kept = sealer('account-tokens');
kept.reseal('git_tokens', 'token_plain', 'plain');

/**
 * Create or rotate the account's one manually-managed access token. Rotation is atomic and
 * invalidates the previous token everywhere (Git, CLI and MCP).
 */
export function createToken(userId: number, name: string, storePlain = false): { id: number; token: string } {
  const token = 'olx_' + crypto.randomBytes(24).toString('base64url');
  const info = db.transaction(() => {
    db.prepare('DELETE FROM git_tokens WHERE user_id = ?').run(userId);
    return db.prepare('INSERT INTO git_tokens (user_id, name, token_hash, token_plain, created_at) VALUES (?,?,?,?,?)')
      .run(userId, name.trim().slice(0, 60) || 'Account access token', hashToken(token), storePlain ? kept.seal(token) : null, Date.now());
  })();
  return { id: Number(info.lastInsertRowid), token };
}

/** The user's single account token; with `includeSecrets`, its kept plaintext is returned. */
export function listTokens(userId: number, includeSecrets = false): { id: number; name: string; created_at: number; last_used_at: number | null; token?: string }[] {
  const rows = db.prepare('SELECT id, name, created_at, last_used_at, token_plain FROM git_tokens WHERE user_id = ? ORDER BY created_at DESC').all(userId) as { id: number; name: string; created_at: number; last_used_at: number | null; token_plain: string | null }[];
  return rows.map(({ token_plain, ...r }) => {
    const token = includeSecrets && token_plain ? kept.open(token_plain) : null;
    return token ? { ...r, token } : r;
  });
}

export function deleteToken(userId: number, id: number): boolean {
  return db.prepare('DELETE FROM git_tokens WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}

/** an access token (tokenAuth.ts), never tried as a password */
const isToken = (secret: string) => secret.startsWith('olx_') || secret.startsWith('olxmcp_');

/**
 * The account behind HTTP Basic credentials: `secret` is either kind of access token belonging to
 * that user (a cheap hash), or their OverLyX password (scrypt, off the event loop).
 */
export async function userForCredentials(username: string, secret: string): Promise<SessionUser | null> {
  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username.trim().toLowerCase()) as UserRow | undefined;
  if (!secret) return null;
  const account = row && !row.is_guest ? row : null;
  // a password: checked against nothing, with the same work, when there is no such account (the time does not tell)
  if (!isToken(secret)) return (await verifyPassword(secret, account?.password_hash ?? null)) && account ? signedIn(account) : null;
  if (!account) return null;
  const token = verifyAccessToken(secret);
  // the Agent panel's credential is narrowed per thread on /mcp only (agent.ts panelThreadScope): here it would be the whole account
  return token && token.userId === account.id && token.name !== PANEL_AGENT ? { ...signedIn(account), ...(token.scope ? { scope: token.scope } : {}) } : null;
}
// an administrator's temporary grant on somebody else's project holds in the browser only, where
// it was asked for and is logged — never through git, the CLI or a sync (access.ts adminGrantActive)
const signedIn = (row: UserRow): SessionUser => ({ ...toSessionUser(row), isAdmin: false });

/* ------------------------------------------------------------------ smart HTTP */

const failures = new Map<string, { n: number; until: number }>();

function basicCredentials(req: Request): { username: string; secret: string } | null {
  const h = req.headers.authorization ?? '';
  const m = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(h);
  if (!m) return null;
  const dec = Buffer.from(m[1], 'base64').toString('utf8');
  const i = dec.indexOf(':');
  if (i < 0) return null;
  return { username: dec.slice(0, i), secret: dec.slice(i + 1) };
}

function unauthorized(res: Response, msg = 'Authentication required: your OverLyX username and any access token (File ▸ Git repository…) or your password'): void {
  res.setHeader('WWW-Authenticate', 'Basic realm="OverLyX", charset="UTF-8"');
  res.status(401).type('text').send(msg + '\n');
}

const SERVICES = new Set(['git-upload-pack', 'git-receive-pack']);

/**
 * `/git/<project>.git/...` — the smart HTTP protocol served by `git http-backend` (a CGI program:
 * environment in, headers + body out). Only the smart endpoints are exposed (`info/refs?service=`,
 * `git-upload-pack`, `git-receive-pack`); the dumb protocol (`objects/…`) is not.
 */
export function gitRouter(): express.Router {
  const r = express.Router();
  // A tiny, Basic-authenticated API used by the CLI. Keeping it beside smart HTTP means the same
  // access token, rate limiting and account/project permissions cover both repository creation and
  // the push that follows it.
  r.get('/api/user', async (req, res) => {
    const user = await authenticateBasic(req, res);
    if (user) res.json({ user: { username: user.username, name: user.name, email: user.email }, ...(user.scope ? { scope: user.scope } : {}) });
  });
  r.get('/api/projects', async (req, res) => {
    const user = await authenticateBasic(req, res);
    if (!user) return;
    res.json({ projects: accessibleProjects(user, { files: false }).map(p => ({ name: p.name, title: p.title, role: p.role })) });
  });
  r.post('/api/projects', express.json({ limit: '32kb' }), (req, res) => { void createCliProject(req, res); });
  // the server's build of a document, its PDF, and a restore of the whole project to an earlier
  // commit (`overlyx build` / `overlyx restore`; the MCP connector has the same as tools)
  r.post('/api/build', express.json({ limit: '32kb' }), (req, res) => { void cliBuild(req, res); });
  r.get('/api/pdf', (req, res) => { void cliPdf(req, res); });
  r.post('/api/restore', express.json({ limit: '32kb' }), (req, res) => { void cliRestore(req, res); });
  // a share link to the project or one folder of it, or sharing either with a person (`overlyx share`; the owner's)
  r.post('/api/share', express.json({ limit: '32kb' }), (req, res) => { void cliShare(req, res); });
  // the VS Code extension's editors: Google fonts and the account's My fonts (googlefonts.ts,
  // myfonts.ts), the same routes as the web app's /api/fonts, with the CLI's sign-in
  const fonts = express.Router();
  fonts.use(async (req, res, next) => { const user = await authenticateBasic(req, res); if (!user) return; req.user = user; next(); });
  fonts.use(googleFontRoutes(), myFontRoutes());
  r.use('/api', (req, res, next) => { if (req.path.startsWith('/fonts/')) fonts(req, res, next); else next(); });
  // …and the account's settings (accountprefs.ts: fonts, text styles, spell checking …), as the web app's /api/prefs
  r.get('/api/prefs', async (req, res) => { const user = await authenticateBasic(req, res); if (user) res.json({ prefs: accountPrefs(user.id) }); });
  r.put('/api/prefs', express.json({ limit: '1mb' }), async (req, res) => {
    const user = await authenticateBasic(req, res);
    if (!user) return;
    if (user.scope?.readonly) { res.status(403).json({ error: 'This sign-in is read only' }); return; }
    res.json({ prefs: setAccountPrefs(user.id, req.body?.set, req.body?.onlyNew === true) });
  });
  r.all(/.*/, (req, res) => { void handle(req, res); });
  return r;
}

export async function authenticateBasic(req: Request, res: Response): Promise<SessionUser | null> {
  if (!config.git) { res.status(404).type('text').send('git access is disabled on this server\n'); return null; }
  const ip = addressKey(req.ip);
  const f = failures.get(ip);
  if (f && f.n >= 10 && Date.now() < f.until) { res.status(429).type('text').send('too many failed attempts, try again later\n'); return null; }
  const creds = basicCredentials(req);
  if (!creds) { unauthorized(res); return null; }
  const fail = () => {
    const cur = failures.get(ip) ?? { n: 0, until: 0 };
    cur.n++; cur.until = Date.now() + 10 * 60 * 1000; failures.set(ip, cur);
    if (failures.size > 5000) { const now = Date.now(); for (const [k, v] of failures) if (v.until < now) failures.delete(k); }
  };
  // a password is counted before it is checked (that takes a while: attempts sent at once must not all
  // get past the limit); a good one clears it. Tokens are checked at once, counted when they fail.
  const password = !isToken(creds.secret);
  if (password) fail();
  const user = await userForCredentials(creds.username, creds.secret);
  if (!user) {
    if (!password) fail();
    unauthorized(res, 'Invalid username or token/password');
    return null;
  }
  failures.delete(ip);
  return user;
}

async function createCliProject(req: Request, res: Response): Promise<void> {
  const user = await authenticateBasic(req, res);
  if (!user) return;
  const narrowed = scopeRefusal(user, null, 'create');
  if (narrowed) { res.status(403).json({ error: narrowed }); return; }
  try {
    const name = String(req.body?.name ?? '').trim();
    const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 200) || null : null;
    const key = createOwnedProject(name, user.id, { title }).name;
    // No synthetic .gitignore/commit: an existing local repository can push HEAD:main without
    // merging unrelated histories. Its own .gitignore, if any, arrives in that first push.
    await ensureRepo(key, { initialCommit: false });
    res.status(201).json({ project: { name: key, title, role: 'owner' }, url: cloneUrl(req, key), username: user.username });
  } catch (e) {
    const message = (e as Error).message ?? String(e);
    res.status(/already exists/.test(message) ? 409 : 400).json({ error: message });
  }
}

/** The project and document a CLI request names (`project` = `<owner>/<name>` or an alias, `path` project-relative), with the caller's role checked. */
export function cliTarget(req: Request, res: Response, user: SessionUser, need: 'view' | 'edit', withPath: boolean): { project: string; path: string } | null {
  const src = req.method === 'GET' ? req.query : req.body ?? {};
  let project: string;
  try { project = canonicalProject(String(src.project ?? '')); } catch { res.status(400).json({ error: 'bad project name' }); return null; }
  const role = isProjectKey(project) && fs.existsSync(projectDir(project)) && !isE2eProject(project) ? roleFor(user, project) : null;
  if (!role) { res.status(404).json({ error: scopeRefusal(user, project, need) ?? `no project "${String(src.project ?? '')}" (or no access to it)` }); return null; }
  if (!atLeast(role, need)) { res.status(403).json({ error: scopeRefusal(user, project, need) ?? `You can only view "${project}"` }); return null; }
  const rel = String(src.path ?? '').replace(/^\.?\/+/, '');
  if (withPath && (!rel || rel.split('/').some(s => s === '..' || s === ''))) { res.status(400).json({ error: 'path must name a document of the project, e.g. main.tex' }); return null; }
  return { project, path: rel };
}

const BUILD_LOG_TAIL = 8000;

/** Compile a document as the editor's PDF button does and answer with the outcome (waits up to `wait` seconds). */
async function cliBuild(req: Request, res: Response): Promise<void> {
  const user = await authenticateBasic(req, res);
  if (!user) return;
  const t = cliTarget(req, res, user, 'view', true);
  if (!t) return;
  const id = `${t.project}/${t.path}`;
  try {
    await manager.open(id);   // validates the path
    // a push a moment ago: its files may not have reached the open documents yet (the watcher waits for writes to settle)
    for (const [docId, doc] of manager.docs) if (docId.startsWith(t.project + '/')) { try { await doc.absorbExternalChangeAsync(); } catch { /* the watcher retries */ } }
  } catch (e) { res.status(404).json({ error: (e as Error).message }); return; }
  logAccess(t.project, user.id, 'build', t.path);
  const previous = (lastBuild(id)?.status as 'ok' | 'error' | undefined) ?? null;
  const wait = Math.max(5, Math.min(600, Number(req.body?.wait) || 180));
  let timer: NodeJS.Timeout | undefined;
  const result = await Promise.race([
    buildIncluding(id, `${user.name} (CLI)`, Date.now()),
    new Promise<null>(r => { timer = setTimeout(() => r(null), wait * 1000); }),
  ]);
  clearTimeout(timer);
  if (!result) { res.status(202).json({ ok: null, running: true, note: `still building after ${wait}s` }); return; }
  res.json({
    ok: result.ok, warnings: result.warnings, pdf: !!result.pdfPath, previous_build: previous,
    ...(result.ok ? {} : { errors: buildErrors(result.log, 10), locations: errorLocations(result.log).slice(0, 20) }),
    log_tail: result.log.length > BUILD_LOG_TAIL ? '…' + result.log.slice(-BUILD_LOG_TAIL) : result.log,
  });
}

async function cliPdf(req: Request, res: Response): Promise<void> {
  const user = await authenticateBasic(req, res);
  if (!user) return;
  const t = cliTarget(req, res, user, 'view', true);
  if (!t) return;
  const b = lastBuild(`${t.project}/${t.path}`);
  if (!b?.pdf_path || !sendFileAt(res.type('application/pdf'), path.resolve(b.pdf_path))) { res.removeHeader('Content-Type'); res.status(404).json({ error: 'no PDF yet — run overlyx build first' }); return; }
}

async function cliRestore(req: Request, res: Response): Promise<void> {
  const user = await authenticateBasic(req, res);
  if (!user) return;
  const t = cliTarget(req, res, user, 'edit', false);
  if (!t) return;
  try {
    const r = await restoreProject(t.project, String(req.body?.commit ?? ''), user.id);
    logAccess(t.project, user.id, 'git-push', `restore ${String(req.body?.commit ?? '').slice(0, 12)}`);
    res.json(r);
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
}

/**
 * Share the project, or (`path`) one folder or file of it alone (access.ts, foldershares.ts): with `with` (a
 * username or e-mail address) that person, else a new share link with `role` — answered with the
 * address to send (the link's, with its token).
 */
async function cliShare(req: Request, res: Response): Promise<void> {
  const user = await authenticateBasic(req, res);
  if (!user) return;
  const t = cliTarget(req, res, user, 'view', false);
  if (!t) return;
  if (roleFor(user, t.project) !== 'owner') { res.status(403).json({ error: scopeRefusal(user, t.project, 'edit') ?? `only the owner of "${t.project}" can share it` }); return; }
  const role = req.body?.role ?? 'view';
  if (!isRole(role)) { res.status(400).json({ error: 'role must be view or edit' }); return; }
  const folder = t.path.replace(/\/+$/, '') || null;
  const seg = (s: string) => s.split('/').map(encodeURIComponent).join('/');
  const base = `${(config.publicUrl || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '')}/#/${seg(t.project)}`;
  // (a link lands in the folder, or on the file, by itself; a person is sent to a folder's first tab, or the path)
  const address = folder ? `${base}/${seg(groupLanding(t.project, folder) ?? folder)}` : base;
  const what = folder ? folder : 'the project';
  try {
    const who = typeof req.body?.with === 'string' ? req.body.with.trim() : '';
    if (who) {
      const m = folder ? addFolderMember(t.project, folder, who, role, user) : addMember(t.project, who, role, user);
      logAccess(t.project, user.id, 'share', `shared ${what} with ${who} as ${role === 'edit' ? 'editor' : 'viewer'} (CLI)`);
      res.json({ project: t.project, path: 'path' in m ? m.path : null, role, with: who, url: address });
      return;
    }
    const link = createLink(t.project, role, user, folder);
    logAccess(t.project, user.id, 'share', `made a share link for ${role === 'edit' ? 'editors' : 'viewers'}${link.path ? ` of ${link.path}` : ''} (CLI)`);
    res.json({ project: t.project, path: link.path, role, url: `${folder ? `${base}/${seg(folder)}` : base}?share=${link.token}` });
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
}

async function handle(req: Request, res: Response): Promise<void> {
  if (!config.git) { res.status(404).type('text').send('git access is disabled on this server\n'); return; }
  const m = /^\/([^/]+?(?:\/[^/]+?)?)(?:\.git)?\/(info\/refs|git-upload-pack|git-receive-pack)$/.exec(req.path);
  if (!m) { res.status(404).type('text').send('not found — clone with: git clone <server>/git/<owner>/<project>.git\n'); return; }
  let project: string;
  // `<owner>/<name>`, or a name the project had before (the flat layout, another owner)
  try { project = canonicalProject(m[1].split('/').map(decodeURIComponent).join('/')); } catch { res.status(400).end(); return; }
  const endpoint = m[2];
  const service = endpoint === 'info/refs' ? String(req.query.service ?? '') : endpoint;
  if (!SERVICES.has(service)) { res.status(403).type('text').send('only the smart HTTP protocol is supported (git >= 1.6.6)\n'); return; }
  if (endpoint !== 'info/refs' && req.method !== 'POST') { res.status(405).end(); return; }
  if (endpoint === 'info/refs' && req.method !== 'GET') { res.status(405).end(); return; }

  // --- who: anybody may clone and pull a public project without credentials (a push still asks for them)
  const ip = req.ip ?? 'x';
  const write = service === 'git-receive-pack';
  const anonymous = !write && !req.headers.authorization && isPublic(project);
  const user = anonymous ? null : await authenticateBasic(req, res);
  if (!user && !anonymous) return;

  // --- what they may do
  if (!isProjectKey(project) || !fs.existsSync(projectDir(project)) || isE2eProject(project)) { res.status(404).type('text').send(`no project "${project}"${isE2eProject(project) ? ' (it is end-to-end encrypted: it cannot be cloned)' : ''}\n`); return; }
  const role = user ? roleFor(user, project) : 'view';
  if (!atLeast(role, write ? 'edit' : 'view')) {
    const narrowed = user && scopeRefusal(user, project, write ? 'edit' : 'view');
    res.status(403).type('text').send(narrowed ? `OverLyX: ${narrowed}\n` : role ? `You can only view "${project}" — pushing needs editor access\n` : `You do not have access to "${project}"\n`);
    return;
  }
  // the owner's activity log: one entry per person and direction (info/refs precedes every fetch and push)
  if (endpoint !== 'info/refs') logAccess(project, user?.id ?? null, write ? 'git-push' : 'git-fetch');
  const who = user?.username ?? 'anonymous';

  // --- the repository, up to date with the editors
  try {
    await ensureRepo(project);
    await manager.saveProject(project);
  } catch (e) { res.status(500).type('text').send(String(e) + '\n'); return; }

  const serve = () => new Promise<void>(resolve => {
    const env = gitEnv({
      GIT_PROJECT_ROOT: config.projectsDir,
      GIT_HTTP_EXPORT_ALL: '1',
      PATH_INFO: `/${project}/${endpoint}`,
      REQUEST_METHOD: req.method,
      QUERY_STRING: req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?') + 1) : '',
      CONTENT_TYPE: req.headers['content-type'] ?? '',
      REMOTE_USER: who,
      REMOTE_ADDR: ip,
      GIT_COMMITTER_NAME: user?.name ?? who,
      GIT_COMMITTER_EMAIL: commitEmail(who),
      // a push brings at most what still fits into the project (projectsize.ts): git refuses a larger
      // pack ("pack exceeds maximum allowed size"); a full project still takes small ones (deletions, fixes)
      ...(write ? { GIT_CONFIG_COUNT: '5', GIT_CONFIG_KEY_4: 'receive.maxInputSize', GIT_CONFIG_VALUE_4: String(Math.max(projectRoom(project), 256 * 1024)) } : {}),
    });
    if (req.headers['content-length']) env.CONTENT_LENGTH = String(req.headers['content-length']);
    if (req.headers['content-encoding']) env.HTTP_CONTENT_ENCODING = String(req.headers['content-encoding']);
    const child = spawn('git', ['http-backend'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', d => { stderr += String(d); });
    child.on('error', e => { console.error('[git] http-backend failed to start:', e); if (!res.headersSent) res.status(500).end(); resolve(); });
    // CGI output: header lines, an empty line, the body
    let head = Buffer.alloc(0);
    let headerDone = false;
    child.stdout.on('data', (chunk: Buffer) => {
      if (headerDone) { res.write(chunk); return; }
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) return;
      headerDone = true;
      let status = 200;
      for (const line of head.subarray(0, end).toString('utf8').split('\r\n')) {
        const i = line.indexOf(':');
        if (i < 0) continue;
        const name = line.slice(0, i).trim(), value = line.slice(i + 1).trim();
        if (name.toLowerCase() === 'status') status = Number(value.split(' ')[0]) || 200;
        else res.setHeader(name, value);
      }
      res.status(status);
      const rest = head.subarray(end + 4);
      if (rest.length) res.write(rest);
    });
    child.stdout.on('end', () => {
      if (res.writableEnded) return;   // a failed start answered already: a write after the end emits 'error'
      if (!headerDone) { if (!res.headersSent) res.status(500); res.write(head); }
      res.end();
    });
    child.on('close', code => {
      if (code) console.error(`[git] http-backend exited with ${code} for ${who} ${service} ${project}: ${stderr.trim()}`);
      else if (write && endpoint === 'git-receive-pack') console.log(`[git] ${who} pushed to "${project}"`);
      if (write) noteWritten(project, null);
      if (stderr && !code && /error|fatal|rejected/i.test(stderr)) console.warn(`[git] ${service} ${project}: ${stderr.trim()}`);
      resolve();
    });
    req.on('aborted', () => { try { child.kill(); } catch { /* ignore */ } });
    // git may stop reading early (a pack over receive.maxInputSize): the rest of the upload goes nowhere
    child.stdin.on('error', () => { req.unpipe(child.stdin); req.resume(); });
    req.pipe(child.stdin);
  });

  if (write) {
    // a push and a commit must not interleave: commit what is pending, then let receive-pack update the tree
    await withRepoLock(project, async () => {
      const editors = takeEditors(project);
      try { await commitLocked(project, { editors }); } catch (e) { keepEditors(project, editors); console.error('[git] commit before push failed:', e); }
      await serve();
    });
  } else {
    // a fetch only reads: commit pending changes first (locked), then serve outside the lock — not
    // for a synced clone following the branch (`overlyx sync`: it has the files already, and a commit
    // per sync would flood the history; OverLyX commits on its own schedule)
    if (req.get('x-overlyx-sync') !== '1') {
      try { await commitProject(project); } catch (e) { console.error('[git] commit before fetch failed:', e); }
    }
    await serve();
  }
}
