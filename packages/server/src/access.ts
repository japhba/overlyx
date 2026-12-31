/**
 * Who may see and edit which project — a Google-Docs-like model:
 *
 *  - every project has an **owner** and lives in the owner's namespace: `<owner>/<name>`, the
 *    directory `<projects root>/<owner>/<name>` (namespaces.ts, core projectKey.ts). New projects
 *    belong to whoever created them; a directory without a row in a namespace is adopted by that
 *    namespace's account, one at the top level (created by hand) moves into the instance owner's
 *    namespace (`OVERLYX_OWNER_EMAIL`, else the first admin);
 *  - the owner **shares** it with people (by username or e-mail — an e-mail that has not signed in
 *    yet is kept as an invitation and matched on the first Google sign-in) as *viewer* or *editor*;
 *  - or makes **share links** (`createLink`), each with its own role for good: anyone who opens
 *    one joins as viewer/editor — without an account as a **guest** (a temporary account, see
 *    `adoptGuest`); turning a link off can take out who came in through it (`revokeLink`);
 *  - or shares one **folder** or **file** of it on its own, with people or by a link (`addFolderMember`,
 *    `createLink` with a path; foldershares.ts): they reach that and nothing else of the project —
 *    `roleFor` does not know them, `roleAt` lets them in to what lies inside the folder (the file);
 *  - or makes it **public** (`setPublic`): everybody may view it at its own address — without an
 *    account as a guest too — and clone it with git anonymously; editing still needs one of the
 *    above. Who opens it is noted as a hidden `via = 'public'` membership (`joinPublic`) so that it
 *    is on their project list; making it private again removes those;
 *  - administrators do **not** see everything: an administrator opens somebody else's project only through
 *    an explicit, time-limited grant ("open as administrator"), which is written to the project's activity log;
 *  - the **activity log** of a project (who opened, built, pulled, pushed, shared, and administrator
 *    access) is visible to its owner;
 *  - every account gets a personal **example project** ("Welcome to OverLyX") the first time its
 *    project list is requested.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { LLANGLE_PREAMBLE, isProjectKey, splitProjectKey } from '@overlyx/core';
import { db, type FolderMemberRow, type MemberRow, type ProjectRow, type UserRow } from './db.ts';
import { config } from './config.ts';
import type { SessionUser } from './auth.ts';
import { listProjects, namespaces, resolveProjectPath, type Project } from './projects.ts';
import { staysInside } from './projectfiles.ts';
import { folderRows, folderRowsOf, mergeFolders, sharePath, withinPath } from './foldershares.ts';
import { canonicalProject, freeKey, moveFlatProjects, moveProject } from './namespaces.ts';
import { LATER_POSTERS } from './starterupdates.ts';

export type Role = 'owner' | 'edit' | 'view';
const RANK: Record<Role, number> = { view: 1, edit: 2, owner: 3 };
export function atLeast(role: Role | null | undefined, min: Role): boolean { return !!role && RANK[role] >= RANK[min]; }
export function isRole(x: unknown): x is 'view' | 'edit' { return x === 'view' || x === 'edit'; }

export function projectRow(name: string): ProjectRow | undefined {
  return db.prepare('SELECT * FROM projects WHERE name = ?').get(name) as ProjectRow | undefined;
}

export function registerProject(name: string, ownerId: number | null, opts: { title?: string | null; kind?: string } = {}): ProjectRow {
  db.prepare('INSERT OR IGNORE INTO projects (name, title, owner_id, kind, created_at) VALUES (?,?,?,?,?)')
    .run(name, opts.title ?? null, ownerId, opts.kind ?? 'project', Date.now());
  return projectRow(name)!;
}

/** The instance owner (OVERLYX_OWNER_EMAIL, matched against e-mail or username), else the first admin. */
export function defaultOwner(): UserRow | undefined {
  if (config.ownerEmail) {
    const u = db.prepare('SELECT * FROM users WHERE lower(email) = ? OR username = ? ORDER BY id LIMIT 1').get(config.ownerEmail, config.ownerEmail) as UserRow | undefined;
    if (u) return u;
  }
  return db.prepare('SELECT * FROM users WHERE is_admin = 1 ORDER BY id LIMIT 1').get() as UserRow | undefined;
}

/**
 * Give every project directory that has no row yet an owner: the account whose namespace it is in.
 * Directories at the top level (created by hand, or of the flat layout from before namespaces) move
 * into their owner's namespace first — the instance owner's, when no row names one. Cheap; run on
 * every listing.
 */
export function adoptProjects(): void {
  moveFlatProjects(defaultOwner()?.username ?? null);
  if (!fs.existsSync(config.projectsDir)) return;
  const known = new Set((db.prepare('SELECT name FROM projects').all() as { name: string }[]).map(r => r.name));
  const users = namespaces();
  for (const ns of fs.readdirSync(config.projectsDir, { withFileTypes: true })) {
    if (!ns.isDirectory() || !users.has(ns.name)) continue;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(path.join(config.projectsDir, ns.name), { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const key = `${ns.name}/${e.name}`;
      if (!e.isDirectory() || e.name.startsWith('.') || known.has(key) || !isProjectKey(key)) continue;
      const owner = db.prepare('SELECT id FROM users WHERE username = ?').get(ns.name) as { id: number } | undefined;
      registerProject(key, owner?.id ?? null);
      console.log(`[access] adopted project directory "${key}"`);
    }
  }
}

function userEmail(user: SessionUser): string { return (user.email ?? '').trim().toLowerCase(); }

/**
 * The user's role in a project (null = no access). An administrator's access is an explicit, logged
 * grant (see below). `withPublic: false` leaves out what they have only because the project is public.
 */
export function roleFor(user: SessionUser, project: string, withPublic = true): Role | null {
  if (!isProjectKey(project)) return null;
  const row = projectRow(project);
  if (!row) return null;
  if (row.owner_id === user.id) return withinScope(user, project, 'owner');
  if (user.isAdmin && adminGrantActive(user.id, project)) return withinScope(user, project, 'owner');
  const m = db.prepare(`SELECT role FROM project_members WHERE project = ? AND (user_id = ? OR (email IS NOT NULL AND email = ?)) AND (? OR via != 'public')
                        ORDER BY CASE role WHEN 'edit' THEN 0 ELSE 1 END LIMIT 1`).get(project, user.id, userEmail(user) || '\0', withPublic ? 1 : 0) as { role: string } | undefined;
  if (m && isRole(m.role)) return withinScope(user, project, m.role);
  return withPublic && row.public ? withinScope(user, project, 'view') : null;
}

/** Anyone may view the project (and clone it without an account). */
export function isPublic(project: string): boolean { return !!projectRow(project)?.public; }

/** A folder (or a file) of a project shared with someone on its own, with the strongest role a share of it gives them. */
export interface FolderShare { path: string; role: 'view' | 'edit'; via: string }

/** The folders and files of a project shared with the user on their own (none in an end-to-end encrypted project: its files are ciphertext). */
export function foldersOf(user: SessionUser, project: string): FolderShare[] {
  if (!isProjectKey(project)) return [];
  const row = projectRow(project);
  if (!row || row.e2e) return [];
  return mergeFolders(folderRows(project, user.id, userEmail(user)));
}

/**
 * The user's role at a path of a project (a file or a folder, project-relative): their role in the
 * project, or what a share of a folder holding the path (or of the file) gives them — the stronger of
 * the two. A share reaches nothing outside what it names: not with `..`, not through a link on disk.
 */
export function roleAt(user: SessionUser, project: string, rel: string, withPublic = true): Role | null {
  const whole = roleFor(user, project, withPublic);
  if (atLeast(whole, 'edit')) return whole;
  let best = whole;
  for (const f of foldersOf(user, project)) {
    if (atLeast(best, f.role) || !withinPath(rel, f.path)) continue;
    const role = withinScope(user, project, f.role);
    if (role && reachable(project, f.path, rel)) best = role;
  }
  return best;
}

/** `rel` really lies in the shared folder (or is the shared file) `shared`, also once links on disk are followed (and that is no link itself). */
function reachable(project: string, shared: string, rel: string): boolean {
  try { return !!sharedKind(project, shared) && staysInside(resolveProjectPath(project, shared), resolveProjectPath(project, rel)); } catch { return false; }
}

/** What `p` is in the project — a directory or a regular file where it says, no link (nor one on the way) leading elsewhere — else null. */
export function sharedKind(project: string, p: string): 'folder' | 'file' | null {
  try {
    const abs = resolveProjectPath(project, p);
    if (fs.realpathSync.native(abs) !== path.join(fs.realpathSync.native(resolveProjectPath(project, '.')), p)) return null;
    const st = fs.statSync(abs);
    return st.isDirectory() ? 'folder' : st.isFile() ? 'file' : null;
  } catch { return null; }
}

/** Only folders or files of the project are shared with the user, not the project: they see those and nothing else of it. */
export function folderOnly(user: SessionUser, project: string): boolean {
  return !roleFor(user, project) && foldersOf(user, project).length > 0;
}

/** The user can reach something of the project: all of it, or a folder or file shared with them. */
export function reachesProject(user: SessionUser, project: string): boolean {
  return !!roleFor(user, project) || foldersOf(user, project).some(f => withinScope(user, project, f.role));
}

/**
 * Whether someone other than `user` can read the project's Agent panel threads: reach its thread list,
 * which takes edit on the whole project (agent.ts). That is its owner, when it is not `user`; a member
 * with edit — an account, an address invited before it signed in, a guest who came in through a link;
 * or anybody at all, while an edit link to the whole project is live. Not counted, as they cannot open
 * the thread list: view-only members, a public project's visitors (public gives view only), people with
 * a folder of it; nor an administrator's time-limited grant (an inspection, not a collaboration). In such
 * a project the panel's new threads read this project only by default, so that the others see what the
 * agent does as a thread they can read rather than as a private placeholder (agent.ts privateThread).
 */
export function agentThreadsShared(project: string, user: SessionUser): boolean {
  const row = projectRow(project);
  if (!row) return false;
  if (row.owner_id != null && row.owner_id !== user.id) return true;
  if (db.prepare(`SELECT 1 FROM project_members WHERE project = ? AND role = 'edit' AND via != 'public'
    AND (user_id IS NULL OR user_id != ?) AND NOT (user_id IS NULL AND email = ?) LIMIT 1`).get(project, user.id, userEmail(user) || '\0')) return true;
  return !!db.prepare("SELECT 1 FROM share_links WHERE project = ? AND role = 'edit' AND path IS NULL LIMIT 1").get(project);
}

/**
 * Whether `viewer` shares a project with the account `targetId` — and so sees them beside it (its
 * people, its owner, their presence and comments in its documents) and may see their picture
 * (/api/users/:id/avatar): oneself; the owner, a member or a person with a folder of a project the
 * viewer reaches; a visitor of a public project only for that project's owner, members and folder
 * people, not for every other visitor of it (the project lists its visitors to nobody either).
 */
export function sharesProjectWith(viewer: SessionUser, targetId: number): boolean {
  if (viewer.id === targetId) return true;
  const ties = db.prepare(`SELECT name AS project, 0 AS visit FROM projects WHERE owner_id = ?
    UNION SELECT project, via = 'public' FROM project_members WHERE user_id = ?
    UNION SELECT project, 0 FROM folder_members WHERE user_id = ?`).all(targetId, targetId, targetId) as { project: string; visit: number }[];
  return ties.some(t => (t.visit ? !!roleFor(viewer, t.project, false) || foldersOf(viewer, t.project).length > 0 : reachesProject(viewer, t.project)));
}

/**
 * A role as far as the credential the user came in with allows: one narrowed at its authorization
 * (Settings ▸ Account ▸ Fine-grained access, tokenAuth.ts AccessScope) reaches only its projects —
 * by their current key, so a moved project stays in — and a read-only one only views.
 */
function withinScope(user: SessionUser, project: string, role: Role): Role | null {
  const s = user.scope;
  if (!s) return role;
  if (s.projects && !s.projects.some(p => p === project || canonicalProject(p) === project)) return null;
  return s.readonly ? 'view' : role;
}

/** Why a narrowed credential cannot do something in a project (null: it is not the credential that stops it). */
export function scopeRefusal(user: SessionUser, project: string | null, need: 'view' | 'edit' | 'create'): string | null {
  const s = user.scope;
  if (!s) return null;
  const outside = !!project && !!s.projects && !s.projects.some(p => p === project || canonicalProject(p) === project);
  if (s.panel) {
    // the Agent panel's agent, in a thread limited to its own project (agent.ts panelThreadScope)
    const where = s.projects?.length ? `its own project, ${s.projects.join(', ')}` : 'no project';
    if (need === 'create') return `this Agent panel thread is limited to ${where} — it cannot create projects`;
    return outside ? `the user limited this Agent panel thread to ${where}; they can let it read all their projects in the Agent panel` : null;
  }
  if (need === 'create') return 'this sign-in is limited' + (s.projects ? ` to ${s.projects.join(', ')}` : '') + (s.readonly ? ' (read only)' : '') + ' — creating projects needs a sign-in with access to all your projects';
  if (outside) return `this sign-in is limited to ${s.projects!.join(', ') || 'no projects'} — sign in again (overlyx auth login) to reach "${project}"`;
  if (need === 'edit' && s.readonly) return `this sign-in is read only — sign in again without "Read only" to change "${project}"`;
  return null;
}

export interface ProjectAccess extends Project {
  title: string | null;
  kind: string;
  role: Role;
  /** how the user got in: owns it / shared with them / joined via link / opened it while public / administrator */
  via: 'owner' | 'member' | 'link' | 'public' | 'admin';
  /** anyone may view it (setPublic) */
  public: boolean;
  /** end-to-end encrypted (e2e/store.ts) */
  e2e: boolean;
  /** `avatar`: their picture (Google sign-in), shown beside their comments in the editor */
  owner: { id: number; name: string; username: string; avatar: string | null } | null;
  /** folders shared with the user on their own that give more than `role` (with `partial`: all they reach) */
  folders?: { path: string; role: 'view' | 'edit' }[];
  /** only `folders` of the project are shared with the user: `files` holds theirs, nothing else */
  partial?: boolean;
}

/** Projects the user can open, with their role in each. */
export function accessibleProjects(user: SessionUser, opts: { files?: boolean } = {}): ProjectAccess[] {
  adoptProjects();
  const rows = new Map((db.prepare('SELECT * FROM projects').all() as ProjectRow[]).map(r => [r.name, r]));
  const memberships = new Map<string, MemberRow>();
  for (const m of db.prepare('SELECT * FROM project_members WHERE user_id = ? OR (email IS NOT NULL AND email = ?)').all(user.id, userEmail(user) || '\0') as MemberRow[]) {
    const prev = memberships.get(m.project);
    if (!prev || (m.role === 'edit' && prev.role !== 'edit')) memberships.set(m.project, m);
  }
  const owners = new Map((db.prepare('SELECT id, display_name, username, avatar_url FROM users').all() as { id: number; display_name: string; username: string; avatar_url: string | null }[])
    .map(u => [u.id, { id: u.id, name: u.display_name, username: u.username, avatar: u.avatar_url ? `/api/users/${u.id}/avatar` : null }]));
  const folderShares = new Map<string, FolderMemberRow[]>();
  for (const f of folderRowsOf(user.id, userEmail(user))) folderShares.set(f.project, [...(folderShares.get(f.project) ?? []), f]);
  const out: ProjectAccess[] = [];
  for (const p of listProjects(opts)) {
    const row = rows.get(p.name);
    const m = memberships.get(p.name);
    let role: Role | null = null;
    let via: ProjectAccess['via'] = 'member';
    if (row?.owner_id === user.id) { role = 'owner'; via = 'owner'; }
    else if (m && isRole(m.role)) { role = m.role; via = m.via === 'link' || m.via === 'public' ? m.via : 'member'; }
    else if (user.isAdmin && adminGrantActive(user.id, p.name)) { role = 'owner'; via = 'admin'; }
    if (role) role = withinScope(user, p.name, role);
    const base = { title: row?.title ?? null, kind: row?.kind ?? 'project', public: !!row?.public, e2e: !!row?.e2e, owner: row?.owner_id != null ? owners.get(row.owner_id) ?? null : null };
    const folders = row?.e2e ? [] : mergeFolders(folderShares.get(p.name) ?? []);
    if (!role && folders.length) {
      // only folders of it are shared with the user: their files, nothing else of the project
      const reach = withinScope(user, p.name, folders.some(f => f.role === 'edit') ? 'edit' : 'view');
      if (!reach) continue;
      out.push({ ...p, ...base, files: p.files.filter(f => folders.some(s => withinPath(f.path, s.path))), role: reach, via: folders.every(f => f.via === 'link') ? 'link' : 'member',
        folders: folders.map(f => ({ path: f.path, role: f.role })), partial: true });
      continue;
    }
    if (!role) continue;
    const more = folders.filter(f => !atLeast(role, f.role));
    out.push({ ...p, ...base, role, via, ...(more.length ? { folders: more.map(f => ({ path: f.path, role: f.role })) } : {}) });
  }
  return out;
}

/** someone who joined a project, as the project list shows them: a name and an avatar — never an address */
export interface ProjectPerson { name: string; username: string; color: string; avatar: string | null; role: string; via: string; since: number; guest: boolean }

/**
 * Who joined each project: members with an account (invited by name, by an address that has an
 * account by now, or come in through the link), the strongest role of each, in the order they came;
 * invitations to an address without an account yet only count. For the project list (all of a
 * project's people see who else is in it, as in a document's presence bar).
 */
export function projectPeople(): Map<string, { people: ProjectPerson[]; invited: number }> {
  const rows = db.prepare(`SELECT m.project, m.role, m.via, m.created_at, u.id AS uid, u.display_name, u.username, u.color, u.avatar_url, u.is_guest
    FROM project_members m LEFT JOIN users u ON u.id = m.user_id OR (m.user_id IS NULL AND m.email IS NOT NULL AND u.email IS NOT NULL AND lower(u.email) = lower(m.email))
    WHERE m.via != 'public' ORDER BY m.created_at`).all() as { project: string; role: string; via: string; created_at: number; uid: number | null; display_name: string | null; username: string | null; color: string | null; avatar_url: string | null; is_guest: number | null }[];
  const out = new Map<string, { people: ProjectPerson[]; invited: number }>();
  for (const r of rows) {
    const e = out.get(r.project) ?? { people: [], invited: 0 };
    out.set(r.project, e);
    if (r.uid == null || !r.username) { e.invited++; continue; }
    const had = e.people.find(x => x.username === r.username);
    if (had) { if (r.role === 'edit') had.role = 'edit'; continue; }
    e.people.push({ name: r.display_name ?? r.username, username: r.username, color: r.color ?? '#888', avatar: r.avatar_url ? `/api/users/${r.uid}/avatar` : null, role: r.role, via: r.via, since: r.created_at, guest: !!r.is_guest });
  }
  return out;
}

/* ---------------------------------------------------------- administrators */

/** An administrator's grant on a project: owner rights for a while, always logged. */
export function adminGrantActive(userId: number, project: string): boolean {
  const r = db.prepare('SELECT until FROM admin_grants WHERE project = ? AND user_id = ?').get(project, userId) as { until: number } | undefined;
  return !!r && r.until > Date.now();
}

/** Give an administrator owner rights on a project for `minutes` (at most a day); the owner sees it in the activity log. */
export function grantAdminAccess(user: SessionUser, project: string, minutes = 60): number {
  if (!user.isAdmin) throw new Error('administrators only');
  if (!isProjectKey(project) || !projectRow(project)) throw new Error('project not found');
  const m = Math.max(1, Math.min(Math.round(Number(minutes) || 60), 24 * 60));
  const until = Date.now() + m * 60 * 1000;
  db.prepare('INSERT INTO admin_grants (project, user_id, until) VALUES (?, ?, ?) ON CONFLICT(project, user_id) DO UPDATE SET until = excluded.until').run(project, user.id, until);
  logAccess(project, user.id, 'admin-access', `${m} min`);
  return until;
}

export interface AdminProjectInfo {
  name: string; title: string | null; kind: string;
  owner: { id: number; name: string; username: string } | null;
  /** how the administrator can open it now: as owner/member like anyone, through an active grant, or not at all */
  access: 'owner' | 'member' | 'granted' | null;
  grantUntil: number | null;
}

/** Every project on the instance, for the administration section of the start screen. */
export function projectsForAdmin(user: SessionUser): AdminProjectInfo[] {
  if (!user.isAdmin) return [];
  adoptProjects();
  const rows = new Map((db.prepare('SELECT * FROM projects').all() as ProjectRow[]).map(r => [r.name, r]));
  const owners = new Map((db.prepare('SELECT id, display_name, username FROM users').all() as { id: number; display_name: string; username: string }[]).map(u => [u.id, { id: u.id, name: u.display_name, username: u.username }]));
  const mine = new Set(accessibleProjects(user).filter(p => p.via !== 'admin').map(p => p.name));
  return listProjects().map(p => {
    const row = rows.get(p.name);
    const g = db.prepare('SELECT until FROM admin_grants WHERE project = ? AND user_id = ?').get(p.name, user.id) as { until: number } | undefined;
    const granted = !!g && g.until > Date.now();
    return {
      name: p.name, title: row?.title ?? null, kind: row?.kind ?? 'project',
      owner: row?.owner_id != null ? owners.get(row.owner_id) ?? null : null,
      access: mine.has(p.name) ? (row?.owner_id === user.id ? 'owner' : 'member') : granted ? 'granted' : null,
      grantUntil: granted ? g!.until : null,
    };
  });
}

/* ------------------------------------------------------------ activity log */

export type AccessAction = 'open' | 'build' | 'git-fetch' | 'git-push' | 'share' | 'admin-access' | 'write' | 'bib-add';
/** repeated opens / pulls by the same person are one entry per 10 minutes */
const DEDUPE_MS = 10 * 60 * 1000;

/** Record who did what in a project (never throws — logging must not break the action). */
export function logAccess(project: string, userId: number | null, action: AccessAction, detail: string | null = null): void {
  try {
    if (action === 'open' || action === 'git-fetch' || action === 'git-push' || action === 'write') {
      const last = db.prepare('SELECT at FROM access_log WHERE project = ? AND user_id IS ? AND action = ? AND detail IS ? ORDER BY at DESC LIMIT 1').get(project, userId, action, detail) as { at: number } | undefined;
      if (last && Date.now() - last.at < DEDUPE_MS) return;
    }
    db.prepare('INSERT INTO access_log (project, user_id, action, detail, at) VALUES (?, ?, ?, ?, ?)').run(project, userId, action, detail, Date.now());
  } catch (e) { console.error('[access] cannot write the activity log:', e); }
}

export interface ActivityEntry { id: number; action: AccessAction; detail: string | null; at: number; user: { id: number; name: string; username: string } | null }

/** The newest entries of a project's activity log (owner's view). */
export function activityOf(project: string, limit = 50): ActivityEntry[] {
  const rows = db.prepare(`SELECT l.id, l.action, l.detail, l.at, u.id AS uid, u.display_name AS uname, u.username
                           FROM access_log l LEFT JOIN users u ON u.id = l.user_id WHERE l.project = ? ORDER BY l.at DESC, l.id DESC LIMIT ?`).all(project, Math.max(1, Math.min(limit, 500))) as
    { id: number; action: AccessAction; detail: string | null; at: number; uid: number | null; uname: string | null; username: string | null }[];
  return rows.map(r => ({ id: r.id, action: r.action, detail: r.detail, at: r.at, user: r.uid != null ? { id: r.uid, name: r.uname ?? '', username: r.username ?? '' } : null }));
}

/** Forget entries older than `days` (startup housekeeping). */
export function pruneAccessLog(days = 90): void {
  db.prepare('DELETE FROM access_log WHERE at < ?').run(Date.now() - days * 24 * 60 * 60 * 1000);
  db.prepare('DELETE FROM admin_grants WHERE until < ?').run(Date.now());
}

/* ----------------------------------------------------------------- sharing */

export interface ShareInfo {
  name: string;
  title: string | null;
  owner: { id: number; name: string; username: string } | null;
  /** `link`: the share link a member came in through (`via` 'link'; it may be off since) */
  members: { id: number; role: string; via: string; link: string | null; email: string | null; user: { id: number; name: string; username: string; color: string; avatar: string | null } | null }[];
  /** people a folder or file of the project is shared with on their own (`path`), not the whole project */
  folderMembers: (ShareInfo['members'][number] & { path: string })[];
  /** what each path shared on its own (people's and links') is now: a folder, a file, or gone (null) */
  sharedKinds: Record<string, 'folder' | 'file' | null>;
  /** the project's share links, oldest first */
  links: ShareLink[];
  /** anyone may view it (setPublic); `visitors`: the accounts and guests that opened it so */
  public: boolean;
  visitors: number;
}

export function shareInfo(project: string): ShareInfo {
  const row = projectRow(project);
  const owner = row?.owner_id != null ? db.prepare('SELECT id, display_name AS name, username FROM users WHERE id = ?').get(row.owner_id) as ShareInfo['owner'] : null;
  const person = (m: MemberRow | FolderMemberRow) => {
    const u = m.user_id != null ? db.prepare('SELECT id, display_name AS name, username, color, avatar_url FROM users WHERE id = ?').get(m.user_id) as { id: number; name: string; username: string; color: string; avatar_url: string | null } | undefined : undefined;
    return { id: m.id, role: m.role, via: m.via, link: m.via === 'link' ? m.link_token ?? null : null, email: m.email, user: u ? { id: u.id, name: u.name, username: u.username, color: u.color, avatar: u.avatar_url ? `/api/users/${u.id}/avatar` : null } : null };
  };
  const members = (db.prepare("SELECT * FROM project_members WHERE project = ? AND via != 'public' ORDER BY created_at").all(project) as MemberRow[]).map(person);
  const folderMembers = (db.prepare('SELECT * FROM folder_members WHERE project = ? ORDER BY path, created_at').all(project) as FolderMemberRow[]).map(m => ({ ...person(m), path: m.path }));
  const visitors = (db.prepare("SELECT COUNT(*) AS n FROM project_members WHERE project = ? AND via = 'public'").get(project) as { n: number }).n;
  const links = linksOf(project);
  const sharedKinds = Object.fromEntries([...new Set([...folderMembers.map(m => m.path), ...links.flatMap(l => (l.path ? [l.path] : []))])].map(p => [p, sharedKind(project, p)]));
  return { name: project, title: row?.title ?? null, owner: owner ?? null, members, folderMembers, sharedKinds, links, public: !!row?.public, visitors };
}

/**
 * The folder or file `p` of the project as a share of it alone names it — one that exists — or an
 * error saying why it cannot be shared on its own.
 */
export function shareablePath(project: string, p: unknown): string {
  const row = projectRow(project);
  if (!row) throw new Error('project not found');
  if (row.e2e) throw new Error('An end-to-end encrypted project is shared whole: the server cannot hand out part of it');
  const clean = sharePath(p);
  if (!clean) throw new Error('not a folder or file of the project');
  if (!sharedKind(project, clean)) throw new Error(`there is no folder or file ${clean} in the project`);
  return clean;
}

/** Share with a person: `who` is a username or an e-mail address (one folder alone: addFolderMember). */
export function addMember(project: string, who: string, role: 'view' | 'edit', addedBy: SessionUser): MemberRow {
  const row = projectRow(project);
  if (!row) throw new Error('project not found');
  const key = who.trim().toLowerCase();
  if (!key) throw new Error('enter a username or e-mail address');
  let user: UserRow | undefined;
  let email: string | null = null;
  if (key.includes('@')) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(key)) throw new Error('not a valid e-mail address');
    user = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(key) as UserRow | undefined;
    email = key;
  } else {
    user = db.prepare('SELECT * FROM users WHERE username = ?').get(key) as UserRow | undefined;
    if (!user) throw new Error(`no user "${key}" — use their e-mail address to invite them`);
  }
  if (user && user.id === row.owner_id) throw new Error('that is the owner of the project');
  if (user?.is_guest) throw new Error('that is a guest — they have to sign in before you can share with them by name');
  const now = Date.now();
  if (user) {
    db.prepare(`INSERT INTO project_members (project, user_id, email, role, via, added_by, created_at) VALUES (?,?,?,?,?,?,?)
                ON CONFLICT(project, user_id) WHERE user_id IS NOT NULL DO UPDATE SET role = excluded.role, via = excluded.via`)
      .run(project, user.id, null, role, email ? 'email' : 'user', addedBy.id, now);
    // an older invitation of the same e-mail is superseded
    if (email) db.prepare('DELETE FROM project_members WHERE project = ? AND user_id IS NULL AND email = ?').run(project, email);
    return db.prepare('SELECT * FROM project_members WHERE project = ? AND user_id = ?').get(project, user.id) as MemberRow;
  }
  db.prepare(`INSERT INTO project_members (project, user_id, email, role, via, added_by, created_at) VALUES (?,?,?,?,?,?,?)
              ON CONFLICT(project, email) WHERE email IS NOT NULL DO UPDATE SET role = excluded.role`)
    .run(project, null, email, role, 'email', addedBy.id, now);
  return db.prepare('SELECT * FROM project_members WHERE project = ? AND email = ?').get(project, email) as MemberRow;
}

/**
 * Share one folder or file of the project with a person (`who`: a username or an e-mail address) —
 * they reach that and nothing else of the project. Somebody who has the project already, with this
 * role or more, needs none.
 */
export function addFolderMember(project: string, folder: string, who: string, role: 'view' | 'edit', addedBy: SessionUser): FolderMemberRow {
  const row = projectRow(project);
  const path = shareablePath(project, folder);
  const key = who.trim().toLowerCase();
  if (!key) throw new Error('enter a username or e-mail address');
  let user: UserRow | undefined;
  let email: string | null = null;
  if (key.includes('@')) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(key)) throw new Error('not a valid e-mail address');
    user = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(key) as UserRow | undefined;
    email = key;
  } else {
    user = db.prepare('SELECT * FROM users WHERE username = ?').get(key) as UserRow | undefined;
    if (!user) throw new Error(`no user "${key}" — use their e-mail address to invite them`);
  }
  if (user && user.id === row!.owner_id) throw new Error('that is the owner of the project');
  if (user?.is_guest) throw new Error('that is a guest — they have to sign in before you can share with them by name');
  const whole = db.prepare(`SELECT role FROM project_members WHERE project = ? AND via != 'public' AND (user_id = ? OR (email IS NOT NULL AND email = ?))
                            ORDER BY CASE role WHEN 'edit' THEN 0 ELSE 1 END LIMIT 1`).get(project, user?.id ?? -1, email ?? user?.email?.toLowerCase() ?? '\0') as { role: string } | undefined;
  if (whole && atLeast(whole.role as Role, role)) throw new Error(`${user?.username ?? email} can ${whole.role === 'edit' ? 'edit' : 'view'} the whole project already`);
  const now = Date.now();
  if (user) {
    db.prepare(`INSERT INTO folder_members (project, path, user_id, email, role, via, added_by, created_at) VALUES (?,?,?,?,?,?,?,?)
                ON CONFLICT(project, path, user_id) WHERE user_id IS NOT NULL DO UPDATE SET role = excluded.role, via = excluded.via, link_token = NULL`)
      .run(project, path, user.id, null, role, email ? 'email' : 'user', addedBy.id, now);
    if (email) db.prepare('DELETE FROM folder_members WHERE project = ? AND path = ? AND user_id IS NULL AND email = ?').run(project, path, email);
    return db.prepare('SELECT * FROM folder_members WHERE project = ? AND path = ? AND user_id = ?').get(project, path, user.id) as FolderMemberRow;
  }
  db.prepare(`INSERT INTO folder_members (project, path, user_id, email, role, via, added_by, created_at) VALUES (?,?,?,?,?,?,?,?)
              ON CONFLICT(project, path, email) WHERE email IS NOT NULL DO UPDATE SET role = excluded.role`)
    .run(project, path, null, email, role, 'email', addedBy.id, now);
  return db.prepare('SELECT * FROM folder_members WHERE project = ? AND path = ? AND email = ?').get(project, path, email) as FolderMemberRow;
}

export function folderMemberRow(project: string, memberId: number): FolderMemberRow | undefined {
  return db.prepare('SELECT * FROM folder_members WHERE id = ? AND project = ?').get(memberId, project) as FolderMemberRow | undefined;
}

export function setFolderMemberRole(project: string, memberId: number, role: 'view' | 'edit'): boolean {
  return db.prepare('UPDATE folder_members SET role = ? WHERE id = ? AND project = ?').run(role, memberId, project).changes > 0;
}

export function removeFolderMember(project: string, memberId: number): boolean {
  return db.prepare('DELETE FROM folder_members WHERE id = ? AND project = ?').run(memberId, project).changes > 0;
}

export function memberRow(project: string, memberId: number): MemberRow | undefined {
  return db.prepare('SELECT * FROM project_members WHERE id = ? AND project = ?').get(memberId, project) as MemberRow | undefined;
}

export function setMemberRole(project: string, memberId: number, role: 'view' | 'edit'): boolean {
  return db.prepare('UPDATE project_members SET role = ? WHERE id = ? AND project = ?').run(role, memberId, project).changes > 0;
}

export function removeMember(project: string, memberId: number): boolean {
  // (a key lent to them in particular is not lent again when they come back; one kept from them stays so: agentshare.ts)
  const m = memberRow(project, memberId);
  if (m?.user_id != null) db.prepare('DELETE FROM agent_key_rules WHERE project = ? AND who = ? AND allow = 1').run(project, `user:${m.user_id}`);
  return db.prepare('DELETE FROM project_members WHERE id = ? AND project = ?').run(memberId, project).changes > 0;
}

/**
 * A share link: anyone who has its address comes into the project with its role. The role belongs to
 * the link for as long as it lives — another role is another link — so a link already handed out
 * never gives more than it did when it was made. A project has any number of them.
 */
export interface ShareLink {
  token: string; role: 'view' | 'edit'; createdAt: number;
  /** the people on the project who came in through it */
  joined: number;
  /** the folder it shares on its own (foldershares.ts); null: the whole project */
  path: string | null;
  /** the agent that made it over MCP ("Claude (Opus 5.5) [Jan]"), null: its owner in OverLyX or the CLI */
  agent: string | null;
}

/** The project's share links, oldest first. */
export function linksOf(project: string): ShareLink[] {
  const rows = db.prepare(`SELECT l.token, l.role, l.created_at, l.path, l.agent,
      (SELECT COUNT(*) FROM project_members m WHERE m.project = l.project AND m.via = 'link' AND m.link_token = l.token)
      + (SELECT COUNT(*) FROM folder_members f WHERE f.project = l.project AND f.via = 'link' AND f.link_token = l.token) AS joined
    FROM share_links l WHERE l.project = ? ORDER BY l.created_at, l.rowid`).all(project) as { token: string; role: string; created_at: number; path: string | null; agent: string | null; joined: number }[];
  return rows.filter(r => isRole(r.role)).map(r => ({ token: r.token, role: r.role as 'view' | 'edit', createdAt: r.created_at, joined: r.joined, path: r.path ?? null, agent: r.agent ?? null }));
}

/**
 * A new share link with `role`, for good — to the whole project, or (`folder`) to that folder or file
 * of it alone; `agent`: the agent that made it on its owner's behalf (MCP), named in the Share dialog.
 */
export function createLink(project: string, role: 'view' | 'edit', by: SessionUser | null, folder?: string | null, agent: string | null = null): ShareLink {
  if (!projectRow(project)) throw new Error('project not found');
  if (!isRole(role)) throw new Error('role must be view or edit');
  const path = folder == null || folder === '' ? null : shareablePath(project, folder);
  const token = crypto.randomBytes(18).toString('base64url');
  const createdAt = Date.now();
  db.prepare('INSERT INTO share_links (token, project, role, created_by, created_at, path, agent) VALUES (?, ?, ?, ?, ?, ?, ?)').run(token, project, role, by?.id ?? null, createdAt, path, agent);
  return { token, role, createdAt, joined: 0, path, agent };
}

/**
 * Turn a share link off: its address stops working. With `removeJoined` the people who came in
 * through it are out too (their ids in `removed`: their open editors reconnect); otherwise they keep
 * their access. Undefined: no such link of the project.
 */
export function revokeLink(project: string, token: string, removeJoined: boolean): { role: 'view' | 'edit'; removed: number[] } | undefined {
  const l = db.prepare('SELECT role FROM share_links WHERE token = ? AND project = ?').get(token, project) as { role: 'view' | 'edit' } | undefined;
  if (!l) return undefined;
  const removed = removeJoined ? (db.prepare(`SELECT user_id FROM project_members WHERE project = ? AND via = 'link' AND link_token = ? AND user_id IS NOT NULL
    UNION SELECT user_id FROM folder_members WHERE project = ? AND via = 'link' AND link_token = ? AND user_id IS NOT NULL`).all(project, token, project, token) as { user_id: number }[]).map(r => r.user_id) : [];
  db.transaction(() => {
    db.prepare('DELETE FROM share_links WHERE token = ?').run(token);
    if (removeJoined) for (const t of ['project_members', 'folder_members']) db.prepare(`DELETE FROM ${t} WHERE project = ? AND via = 'link' AND link_token = ?`).run(project, token);
  })();
  return { role: l.role, removed };
}

/** The live share link `token`: the project it opens, the role it gives, and the folder it shares alone (null: the whole project). */
export function shareLinkOf(token: string): { project: ProjectRow; role: Role; path: string | null } | undefined {
  const l = db.prepare('SELECT project, role, path FROM share_links WHERE token = ?').get(token) as { project: string; role: string; path: string | null } | undefined;
  const row = l && isRole(l.role) ? projectRow(l.project) : undefined;
  return row ? { project: row, role: l!.role as Role, path: l!.path ?? null } : undefined;
}

/** The document a shared folder opens on: its document group's first (core/docgroup.ts), else null (the caller's choice). */
export function groupLanding(project: string, folder: string): string | null {
  try {
    const first = JSON.parse(fs.readFileSync(path.join(resolveProjectPath(project, folder), '.overlyx-group.json'), 'utf8'))?.members?.[0]?.file;
    if (typeof first !== 'string' || first.includes('/') || !fs.statSync(resolveProjectPath(project, `${folder}/${first}`)).isFile()) return null;
    return `${folder}/${first}`;
  } catch { return null; }
}

/** What a shared folder or file is called: a folder's document group's title (core/docgroup.ts), else its name. */
export function shareTitle(project: string, folder: string): string {
  try {
    const manifest = path.join(resolveProjectPath(project, folder), '.overlyx-group.json');
    const t = JSON.parse(fs.readFileSync(manifest, 'utf8'))?.title;
    if (typeof t === 'string' && t.trim()) return t.trim();
  } catch { /* no group */ }
  return folder.split('/').pop()!;
}

/**
 * What a share link opens, before anybody joins: its project, title, owner's name and role — for the
 * page that asks a visitor without a session how to come in (with an account, or as a guest).
 */
export function linkPreview(token: string): { project: string; title: string | null; owner: string | null; role: Role; folder: { path: string; title: string; file: boolean } | null } | undefined {
  const link = shareLinkOf(token);
  if (!link) return undefined;
  const { project: row } = link;
  const owner = row.owner_id != null ? db.prepare('SELECT display_name AS name FROM users WHERE id = ?').get(row.owner_id) as { name: string } | undefined : undefined;
  return { project: row.name, title: row.title, owner: owner?.name ?? null, role: link.role, folder: link.path ? { path: link.path, title: shareTitle(row.name, link.path), file: sharedKind(row.name, link.path) === 'file' } : null };
}

/**
 * A signed-in user (or guest) opens a share link: they join the project with the link's role — or,
 * a link to a folder, that folder alone; someone who has it already (the project's people) only
 * lands there.
 */
export function acceptLink(token: string, user: SessionUser): { project: ProjectRow; role: Role; path: string | null } {
  const link = shareLinkOf(token);
  if (!link) throw new Error('This link is not valid (any more). Ask the owner to share the project again.');
  const { project: row, role, path: folder } = link;
  if (folder) {
    const current = roleAt(user, row.name, folder, false);
    if (atLeast(current, role)) return { project: row, role: current!, path: folder };
    db.prepare(`INSERT INTO folder_members (project, path, user_id, email, role, via, added_by, created_at, link_token) VALUES (?,?,?,NULL,?,'link',?,?,?)
                ON CONFLICT(project, path, user_id) WHERE user_id IS NOT NULL DO UPDATE SET role = excluded.role, via = excluded.via, link_token = excluded.link_token`)
      .run(row.name, folder, user.id, role, row.owner_id, Date.now(), token);
    return { project: row, role, path: folder };
  }
  // (viewing a public project is no reason to skip joining: the link's access outlasts it being public)
  const current = roleFor(user, row.name, false);
  if (atLeast(current, role)) return { project: row, role: current!, path: null };
  db.prepare(`INSERT INTO project_members (project, user_id, email, role, via, added_by, created_at, link_token) VALUES (?,?,?,?,?,?,?,?)
              ON CONFLICT(project, user_id) WHERE user_id IS NOT NULL DO UPDATE SET role = excluded.role, via = excluded.via, link_token = excluded.link_token`)
    .run(row.name, user.id, null, role, 'link', row.owner_id, Date.now(), token);
  return { project: row, role, path: null };
}

/**
 * Make a project public (anyone may view it and clone it, without an account) or private again —
 * which removes everyone who only came in because it was public. Returns their ids (their open
 * editors reconnect).
 */
export function setPublic(project: string, on: boolean): number[] {
  if (on && projectRow(project)?.e2e) throw new Error('An end-to-end encrypted project cannot be public');
  if (!projectRow(project)) throw new Error('project not found');
  const visitors = (db.prepare("SELECT user_id FROM project_members WHERE project = ? AND via = 'public' AND user_id IS NOT NULL").all(project) as { user_id: number }[]).map(r => r.user_id);
  db.prepare('UPDATE projects SET public = ? WHERE name = ?').run(on ? 1 : 0, project);
  if (on) return [];
  db.prepare("DELETE FROM project_members WHERE project = ? AND via = 'public'").run(project);
  return visitors;
}

/**
 * Someone opens a project at its address: a public one they have no other way into is noted as a
 * hidden membership, so that it is on their project list (and the start screen) from now on.
 * Returns their role (null: no access — the project is not public).
 */
export function joinPublic(project: string, user: SessionUser): Role | null {
  const row = projectRow(project);
  if (!row) return null;
  const role = roleFor(user, project);
  if (!role || !row.public || row.owner_id === user.id) return role;
  if (db.prepare('SELECT 1 FROM project_members WHERE project = ? AND (user_id = ? OR (email IS NOT NULL AND email = ?))').get(project, user.id, userEmail(user) || '\0')) return role;
  db.prepare(`INSERT INTO project_members (project, user_id, email, role, via, added_by, created_at) VALUES (?,?,NULL,'view','public',?,?)
              ON CONFLICT(project, user_id) WHERE user_id IS NOT NULL DO NOTHING`).run(project, user.id, row.owner_id, Date.now());
  return role;
}

/** The account a project is handed to (by username or e-mail); throws when there is none. */
export function newOwner(username: string): { id: number; username: string } {
  const u = db.prepare('SELECT id, username, is_guest FROM users WHERE username = ? OR lower(email) = ?').get(username.toLowerCase(), username.toLowerCase()) as { id: number; username: string; is_guest: number } | undefined;
  if (!u) throw new Error(`no user "${username}"`);
  if (u.is_guest) throw new Error('a guest cannot own a project — they have to sign in first');
  return { id: u.id, username: u.username };
}

/**
 * Hand a project to another account: it moves into the new owner's namespace (the old key stays an
 * alias); the previous owner stays on it as an editor (as in Google Docs). Nothing of the project
 * may be open (DocManager.closeProject). Returns the new key.
 */
export function setOwner(project: string, owner: { id: number; username: string }): string {
  const prev = projectRow(project)?.owner_id ?? null;
  db.prepare('UPDATE projects SET owner_id = ? WHERE name = ?').run(owner.id, project);
  db.prepare('DELETE FROM project_members WHERE project = ? AND user_id = ?').run(project, owner.id);
  db.prepare('DELETE FROM folder_members WHERE project = ? AND user_id = ?').run(project, owner.id);
  if (prev != null && prev !== owner.id && db.prepare('SELECT 1 FROM users WHERE id = ? AND is_guest = 0').get(prev)) {
    db.prepare(`INSERT INTO project_members (project, user_id, email, role, via, added_by, created_at) VALUES (?, ?, NULL, 'edit', 'user', ?, ?)
                ON CONFLICT(project, user_id) WHERE user_id IS NOT NULL DO UPDATE SET role = 'edit'`).run(project, prev, owner.id, Date.now());
  }
  const { owner: ns, name } = splitProjectKey(project);
  if (ns === owner.username) return project;
  const to = freeKey(owner.username, name);
  moveProject(project, to);
  return to;
}

/** After a sign-in with a known e-mail: invitations addressed to that e-mail now belong to the account. */
export function bindInvitations(userId: number, email: string | null | undefined): void {
  const key = (email ?? '').trim().toLowerCase();
  if (!key) return;
  for (const m of db.prepare('SELECT * FROM project_members WHERE user_id IS NULL AND email = ?').all(key) as MemberRow[]) {
    const existing = db.prepare('SELECT id, role FROM project_members WHERE project = ? AND user_id = ?').get(m.project, userId) as { id: number; role: string } | undefined;
    if (existing) {
      if (m.role === 'edit' && existing.role !== 'edit') db.prepare('UPDATE project_members SET role = ? WHERE id = ?').run('edit', existing.id);
      db.prepare('DELETE FROM project_members WHERE id = ?').run(m.id);
    } else {
      db.prepare('UPDATE project_members SET user_id = ? WHERE id = ?').run(userId, m.id);
    }
  }
  for (const f of db.prepare('SELECT * FROM folder_members WHERE user_id IS NULL AND email = ?').all(key) as FolderMemberRow[]) {
    const existing = db.prepare('SELECT id, role FROM folder_members WHERE project = ? AND path = ? AND user_id = ?').get(f.project, f.path, userId) as { id: number; role: string } | undefined;
    if (existing) {
      if (f.role === 'edit' && existing.role !== 'edit') db.prepare("UPDATE folder_members SET role = 'edit' WHERE id = ?").run(existing.id);
      db.prepare('DELETE FROM folder_members WHERE id = ?').run(f.id);
    } else {
      db.prepare('UPDATE folder_members SET user_id = ? WHERE id = ?').run(userId, f.id);
    }
  }
}

/**
 * A guest signs in: what the guest gathered through share links now belongs to the account (like
 * `bindInvitations` for e-mail invitations), the guest account is gone. An explicit membership of
 * the account is never lowered, and a link's `edit` still raises a `view` one (as `acceptLink`
 * does). Returns the projects whose access changed for the guest (their connections are stale).
 */
export function adoptGuest(guest: SessionUser, userId: number): string[] {
  if (!guest.guest || guest.id === userId) return [];
  const moved: string[] = [];
  db.transaction(() => {
    for (const m of db.prepare('SELECT * FROM project_members WHERE user_id = ?').all(guest.id) as MemberRow[]) {
      moved.push(m.project);
      const owner = projectRow(m.project)?.owner_id === userId;
      const existing = db.prepare('SELECT id, role FROM project_members WHERE project = ? AND user_id = ?').get(m.project, userId) as { id: number; role: string } | undefined;
      if (owner || existing) {
        if (existing && m.role === 'edit' && existing.role !== 'edit') db.prepare("UPDATE project_members SET role = 'edit', via = 'link', link_token = ? WHERE id = ?").run(m.link_token ?? null, existing.id);
        db.prepare('DELETE FROM project_members WHERE id = ?').run(m.id);
      } else {
        db.prepare('UPDATE project_members SET user_id = ? WHERE id = ?').run(userId, m.id);
      }
    }
    for (const f of db.prepare('SELECT * FROM folder_members WHERE user_id = ?').all(guest.id) as FolderMemberRow[]) {
      if (!moved.includes(f.project)) moved.push(f.project);
      const owner = projectRow(f.project)?.owner_id === userId;
      const existing = db.prepare('SELECT id, role FROM folder_members WHERE project = ? AND path = ? AND user_id = ?').get(f.project, f.path, userId) as { id: number; role: string } | undefined;
      if (owner || existing) {
        if (existing && f.role === 'edit' && existing.role !== 'edit') db.prepare("UPDATE folder_members SET role = 'edit', via = 'link', link_token = ? WHERE id = ?").run(f.link_token, existing.id);
        db.prepare('DELETE FROM folder_members WHERE id = ?').run(f.id);
      } else {
        db.prepare('UPDATE folder_members SET user_id = ? WHERE id = ?').run(userId, f.id);
      }
    }
    db.prepare('UPDATE access_log SET user_id = ? WHERE user_id = ?').run(userId, guest.id);
    // (whether somebody's AI key is for them: agentshare.ts; what was said of the account itself wins)
    db.prepare('UPDATE OR IGNORE agent_key_rules SET who = ? WHERE who = ?').run(`user:${userId}`, `user:${guest.id}`);
    db.prepare('DELETE FROM agent_key_rules WHERE who = ?').run(`user:${guest.id}`);
    // the guest's folded sections come along (the account's own win where both have some)
    db.prepare('UPDATE OR IGNORE user_doc_state SET user_id = ? WHERE user_id = ?').run(userId, guest.id);
    db.prepare('DELETE FROM user_doc_state WHERE user_id = ?').run(guest.id);
    db.prepare('DELETE FROM users WHERE id = ? AND is_guest = 1').run(guest.id);
  })();
  return moved;
}

/** Guests whose session has expired are forgotten (startup housekeeping). */
export function pruneGuests(days = config.sessionDays + 1, leaving?: (guestId: number) => void): number {
  const stale = (db.prepare('SELECT id FROM users WHERE is_guest = 1 AND created_at < ?').all(Date.now() - days * 24 * 60 * 60 * 1000) as { id: number }[]).map(r => r.id);
  for (const id of stale) leaving?.(id);
  db.transaction(() => {
    for (const id of stale) {
      db.prepare('DELETE FROM project_members WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM folder_members WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM agent_key_rules WHERE who = ?').run(`user:${id}`);
      db.prepare('DELETE FROM user_doc_state WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM users WHERE id = ?').run(id);
    }
  })();
  return stale.length;
}

/** Is this e-mail invited anywhere (for the `invited` sign-up policy)? */
export function isInvited(email: string | null | undefined): boolean {
  const key = (email ?? '').trim().toLowerCase();
  if (!key) return false;
  if (config.ownerEmail && key === config.ownerEmail) return true;
  return !!db.prepare('SELECT 1 FROM project_members WHERE email = ? LIMIT 1').get(key) || !!db.prepare('SELECT 1 FROM folder_members WHERE email = ? LIMIT 1').get(key)
    || !!db.prepare('SELECT 1 FROM users WHERE lower(email) = ? LIMIT 1').get(key);
}

/** Move a project directory to the data dir's trash and forget its rows. Returns the trash path. */
export function trashProject(project: string): string {
  const dir = resolveProjectPath(project, '.');
  const trash = path.join(config.dataDir, 'trash');
  fs.mkdirSync(trash, { recursive: true });
  const dest = path.join(trash, `${project}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(dir)) {
    try { fs.renameSync(dir, dest); }
    catch { fs.cpSync(dir, dest, { recursive: true }); fs.rmSync(dir, { recursive: true, force: true }); }
  }
  const row = projectRow(project);
  db.prepare('DELETE FROM project_members WHERE project = ?').run(project);
  db.prepare('DELETE FROM folder_members WHERE project = ?').run(project);
  db.prepare('DELETE FROM share_links WHERE project = ?').run(project);
  db.prepare('DELETE FROM agent_key_shares WHERE project = ?').run(project);
  db.prepare('DELETE FROM agent_key_rules WHERE project = ?').run(project);
  // administrator grants and the activity log belong to this project, not to a later one of the same name
  db.prepare('DELETE FROM admin_grants WHERE project = ?').run(project);
  db.prepare('DELETE FROM access_log WHERE project = ?').run(project);
  // old names do not lead to a later project of this name
  db.prepare('DELETE FROM project_aliases WHERE name = ?').run(project);
  // a deleted example project is not re-created: keep a tombstone row, under a hidden name that no
  // project can take (core isProjectName)
  if (row?.kind === 'example') db.prepare("UPDATE projects SET name = ?, kind = 'example-gone', link_token = NULL, link_role = NULL, link_created_at = NULL, public = 0 WHERE name = ?").run(project.replace('/', '/.deleted-') + '-' + Date.now(), project);
  else db.prepare('DELETE FROM projects WHERE name = ?').run(project);
  return dest;
}

/* ---------------------------------------------------------- example project */

export const WELCOME_TITLE = 'Welcome to OverLyX';
const TEMPLATE_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../templates/welcome');

/**
 * Every account gets its own copy of the example project the first time it is asked for, one per
 * user; deleting it is final (a tombstone row prevents re-creation). Guests get none: they are here for somebody
 * else's project, and their account is temporary.
 */
export function ensureWelcomeProject(user: SessionUser): string | null {
  if (user.guest) return null;
  const existing = db.prepare("SELECT name, kind FROM projects WHERE owner_id = ? AND kind IN ('example', 'example-gone') ORDER BY created_at LIMIT 1").get(user.id) as { name: string; kind: string } | undefined;
  if (existing) return existing.kind === 'example' ? existing.name : null;
  if (!fs.existsSync(path.join(TEMPLATE_DIR, 'welcome.tex'))) return null;
  const name = freeKey(user.username, 'welcome');
  const dir = resolveProjectPath(name, '.');
  fs.mkdirSync(dir, { recursive: true });
  copyTemplate(TEMPLATE_DIR, dir);
  registerProject(name, user.id, { title: WELCOME_TITLE, kind: 'example' });
  console.log(`[access] created example project "${name}" for ${user.username}`);
  return name;
}

/* --------------------------------------------------------- starter projects */

const STARTER_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../templates/starters');
/** The starters every account gets besides the welcome project (templates/starters/<id>, scripts/gen-starters.ts). */
export const STARTERS: { id: string; title: string }[] = [
  { id: 'slides', title: 'Example: beamer slides' },
  // Three decks and five posters as editable HTML deliverables.
  { id: 'web', title: 'Example: slides and posters' },
  { id: 'paper', title: 'Example: paper' },
];


/**
 * A beamer deck, HTML slides / posters and a paper to start from, each an ordinary project of
 * the account (`<user>/example-slides`, …). Each is created once per
 * account — new accounts on their first visit, older ones on their next — and never again once deleted
 * (`starter_projects` keeps a row per account and template). Guests get none.
 */
export function ensureStarterProjects(user: SessionUser): string[] {
  if (user.guest) return [];
  const done = new Set((db.prepare('SELECT template FROM starter_projects WHERE user_id = ?').all(user.id) as { template: string }[]).map(r => r.template));
  const created: string[] = [];
  for (const s of STARTERS) {
    if (done.has(s.id)) continue;
    const src = path.join(STARTER_DIR, s.id);
    if (!fs.existsSync(src)) continue;
    const name = freeKey(user.username, `example-${s.id}`);
    // claim the template first: two listings at once must not both create it
    if (db.prepare('INSERT OR IGNORE INTO starter_projects (user_id, template, project, created_at) VALUES (?,?,?,?)').run(user.id, s.id, name, Date.now()).changes === 0) continue;
    try {
      fs.mkdirSync(resolveProjectPath(name, '.'), { recursive: true });
      copyTemplate(src, resolveProjectPath(name, '.'));
      registerProject(name, user.id, { title: s.title, kind: 'project' });
      if (s.id === 'web') {
        // (starterupdates.ts adds these to older accounts once; the markers keep the folders' old names)
        for (const id of LATER_POSTERS) {
          db.prepare('INSERT OR IGNORE INTO starter_projects (user_id,template,project,created_at) VALUES (?,?,?,?)').run(user.id, `web:poster-${id}`, name, Date.now());
        }
      }
      created.push(name);
    } catch (e) {
      db.prepare('DELETE FROM starter_projects WHERE user_id = ? AND template = ?').run(user.id, s.id);   // try again next time
      console.error(`[access] starter project "${name}" for ${user.username} failed:`, e);
    }
  }
  if (created.length) console.log(`[access] created starter projects ${created.join(', ')} for ${user.username}`);
  return created;
}

/**
 * The templates' placeholders: @@KEY@@ in .tex and .html files ("%%" starts a comment in .tex),
 * %%KEY%% elsewhere. The examples carry no account's name: they neither name the reader as their
 * author nor address them by it (AGENTS.md).
 */
const TEMPLATE_VARS: Record<string, string> = { LLANGLE: LLANGLE_PREAMBLE.trimEnd() };

function copyTemplate(from: string, to: string): void {
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, e.name), dst = path.join(to, e.name);
    if (e.isDirectory()) { fs.mkdirSync(dst, { recursive: true }); copyTemplate(src, dst); continue; }
    if (/\.(lyx|bib|tex|html)$/.test(e.name)) {
      const text = fs.readFileSync(src, 'utf8').replace(/(?:%%|@@)([A-Z]+)(?:%%|@@)/g, (m, k: string) => TEMPLATE_VARS[k] ?? m);
      fs.writeFileSync(dst, text, 'utf8');
    } else {
      fs.copyFileSync(src, dst);
    }
  }
}
