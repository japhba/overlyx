/**
 * Clones of OverLyX projects kept in step with the server while VS Code is open: a workspace folder
 * whose git remote is a project on overlyx.app (or a server the CLI is signed in to) is synced both
 * ways — a saved file reaches the project within seconds, what people write there arrives here, the
 * branch follows the server's commits. No pull, commit or push; the history keeps OverLyX's own
 * schedule (a commit made here becomes one there, with its message).
 *
 * A clone inside a workspace folder is synced too, without adding it to the workspace (a paper in a
 * subdirectory or submodule of its code's repository): the folders are searched NEST_DEPTH levels
 * down (at most NEST_DIRS directories, hidden and SKIP ones left out, a clone's inside not searched),
 * again when the window gets the focus (at most every RESCAN_MS); a clone deeper than that is found
 * when a file of it is opened; one made with *Clone Project from OverLyX…* inside the workspace at
 * once. A clone inside a synced clone is left alone (its files belong to the outer one's folder).
 * A clone found that way that was never synced asks first (once per workspace: "Keep in Step" /
 * "Not Now"), since nobody opened it on purpose and its first sync merges what changed on both sides;
 * until then it is paused, and its status bar item starts it. A submodule's detached HEAD is put on
 * the server's branch by the engine (attachDetachedHead) when that changes no file and loses no commit.
 * Accepted clones and their Pause setting are remembered on this computer: removing a workspace
 * folder or reopening the window with another workspace does not silently stop their sync. Every
 * window keeps the remembered clones outside its workspace in step in the background (one at a time:
 * the engine's lock) without a status bar item — it shows one only when something needs the user
 * (sign-in, an error, conflicts, files held or refused). A window whose workspace holds the clone
 * takes its sync over from a background one (SyncEngine lock(): `background`, `want`), so that the
 * files waiting to be saved are those of the window the user works in.
 *
 * The engine is the CLI's (packages/cli/bin/overlyx.js, bundled: `overlyx sync --watch` does the
 * same in a terminal, and the two never run on one clone at once). Here it adds: files with unsaved
 * changes in an editor wait until they are saved, a status bar item, a log, conflict notices, and
 * the browser sign-in. `overlyx.sync.enabled` switches it off; "Pause" holds one folder.
 *
 * Signing in and cloning need no CLI and no token: *OverLyX: Sign In…* (also offered as soon as a
 * clone of a server it has no sign-in for turns up) authorizes in the browser — the CLI's own PKCE
 * flow, bundled, with `app=vscode` so the page says "OverLyX for VS Code" — and keeps the credential
 * where the CLI keeps its sign-ins (~/.config/overlyx/hosts.json: one sign-in per computer for both);
 * *Clone Project from OverLyX…* lists the account's projects and clones one (the credential in an
 * environment header, never in .git/config), into a folder named after the project; into a folder of
 * a git repository (one that is not a clone of a project itself) as a submodule of it or as a clone
 * it ignores (.gitignore), the user's choice; *Sign Out…* forgets the sign-in.
 */
import * as vscode from 'vscode';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { webFileAddress } from '@overlyx/core';
import { requestOutcome, type InteractionOutcome, type InteractionTarget } from '@overlyx/core/interactions.ts';
import { syncEngineFor, syncTarget, syncCredentials, knownSyncHosts, describeChanges, signInWithBrowser, signedInHosts, signOutOf, remoteProjects, cloneProject, enclosingRepo, addProjectSubmodule, ignoreInRepo, type SyncEngine, type SyncStatus, type SyncTarget, type SyncChanges, type SyncAuth } from '../../../cli/bin/overlyx.js';

interface FolderSync {
  dir: string;
  /** inside a workspace folder, not one itself */
  nested: boolean;
  /** found by the search and never synced: paused until the user says to keep it in step */
  unasked: boolean;
  target: SyncTarget;
  engine: SyncEngine | null;
  item: vscode.StatusBarItem;
  /** why there is no engine (not signed in, …) */
  problem: string | null;
  signin: boolean;
  spin: NodeJS.Timeout | null;
  connecting: Promise<void> | null;
  /** the files git put back that the user was last told of (one notice per new set) */
  heldNoted?: string;
  /** whether the user was told that the server does not take some files (once until all are in step again) */
  refusedNoted?: boolean;
  /** since when the sync has not been in step (offline, an error, paused by git or a branch), and whether that was said */
  stoppedSince?: number | null;
  stopNoted?: boolean;
  /** the state the usage statistics were last told of — in step, or out of it and why (SyncFailure) — one event per change of it */
  counted?: 'in' | SyncFailure | null;
}

/**
 * What the anonymous usage statistics learn of a folder's sync: its changes of state — in step
 * (`online`: started, or back, with how long it was not), out of step and why (SyncFailure), the
 * sign-in refused (`denied`) — and the rounds that did something: files sent or received (`changed`,
 * with how long the round took), a change on both sides (`conflict`). Never a round that found
 * nothing: one runs every minute and after every change on either side, and counted one by one (as
 * "success", until 28 Nov 2026) they were 83,000 of a week's 100,000 events.
 */
export type SyncEvent = InteractionOutcome;

/**
 * Why a folder is out of step, in the statistics' fixed words (nothing of a file or a message): the
 * server's answer (`api`, by core requestOutcome: `offline` no answer, `unavailable` its proxy's
 * 502–504 — restarting for an update — and its own 429, too many pushes at once (which the engine
 * takes for busy, as it does those: they come together after a restart), `failed` its own error,
 * `denied` / `missing` / `invalid` a refused request) or this computer (`files`: git or the file
 * system — `failed`). Until 5 Dec 2026
 * every answer but none was `failed`: the week's 88 were the deploys' restarts (Caddy's 502), which
 * the statistics could not tell from a sync that does not work.
 */
type SyncFailure = `${'api' | 'files'}:${InteractionOutcome}`;
const failureOf = (s: SyncStatus): SyncFailure => s.http === 429 ? 'api:unavailable' : typeof s.http === 'number' ? `api:${requestOutcome(s.http)}` : s.state === 'offline' ? 'api:offline' : 'files:failed';

const DEFAULT_HOST = 'https://overlyx.app';
const hostName = (h: string) => new URL(h).host;
const PAUSED = (dir: string) => `overlyx.sync.paused:${dir}`;
const ANNOUNCED = (dir: string) => `overlyx.sync.announced:${dir}`;
const ASKED = (dir: string) => `overlyx.sync.asked:${dir}`;
// Machine-local extension state survives a change of workspace (which can restart the extension host).
const CLONE_PREFIX = 'overlyx.sync.clone:';
const CLONE = (dir: string) => CLONE_PREFIX + dir;
interface RememberedClone { host: string; project: string; paused: boolean }
const time = (t: number) => new Date(t).toLocaleTimeString();
const projectUrl = (t: SyncTarget) => `${t.host}/#/${t.project.split('/').map(encodeURIComponent).join('/')}`;
const inside = (file: string, dir: string) => file.startsWith(dir + path.sep);

/** Where a file of a synced clone is on its project's server (`path`: in the project). */
export interface WebPlace { origin: string; project: string; path: string }
let webOf: (file: string) => WebPlace | null = () => null;
const webListeners = new Set<() => void>();
const webChanged = () => { for (const l of webListeners) l(); };
/** The server place of a file (null: not in a synced clone) — Open on overlyx.app, the editors' "Copy link to …". */
export const webPlaceOf = (file: string): WebPlace | null => webOf(file);
/** Called when clones start or stop being synced (their files' web places change). */
export function onWebPlaces(cb: () => void): vscode.Disposable { webListeners.add(cb); return { dispose: () => { webListeners.delete(cb); } }; }

/**
 * The clone of an OverLyX project `file` lies in — synced or not, by this window or not: the nearest
 * folder above it with a .git whose remote is a project (a build of it runs sandboxed: extension.ts) — or null.
 */
export async function overlyxCloneOf(file: string): Promise<string | null> {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return (await syncTarget(dir).catch(() => null)) ? dir : null;
    if (path.dirname(dir) === dir) return null;
  }
}

/** a clone's git directory: .git, or where the .git file of a submodule or worktree points */
function gitDirOf(dir: string): string {
  const dotgit = path.join(dir, '.git');
  try {
    if (fs.statSync(dotgit).isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotgit, 'utf8'));
      if (m) return path.resolve(dir, m[1].trim());
    }
  } catch { /* no .git: the caller's existsSync says no */ }
  return dotgit;
}
/** synced before (by the extension or `overlyx sync`): the engine keeps its state in the git directory */
const syncedBefore = (dir: string) => { try { return fs.existsSync(path.join(gitDirOf(dir), 'overlyx-sync')); } catch { return true; } };

/** directories never searched for clones: dependencies, environments, build output */
const SKIP = new Set(['node_modules', '__pycache__', 'venv', 'env', 'site-packages', 'dist', 'build', '_build', 'target', 'out']);
const NEST_DEPTH = 3, NEST_DIRS = 2000, RESCAN_MS = 120_000;
/** a sync not in step for this long is said in a notification (once per spell), not only in the status bar */
export const STOP_NOTICE_MS = 10 * 60_000;

/** The git clones below `root` (not `root` itself): directories with a .git (a directory, or a file
 *  for submodules and worktrees) at most NEST_DEPTH levels down, breadth first, at most NEST_DIRS
 *  directories read; hidden and SKIP directories and a clone's inside are not searched, symlinks are
 *  not followed. A directory that cannot be read is passed over. */
export async function nestedClones(root: string): Promise<string[]> {
  const found: string[] = [];
  let level = [root], budget = NEST_DIRS;
  for (let depth = 0; depth <= NEST_DEPTH && level.length; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      if (budget-- <= 0) return found;
      let entries: fs.Dirent[];
      try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
      if (depth > 0 && entries.some(e => e.name === '.git')) { found.push(dir); continue; }
      if (depth < NEST_DEPTH) for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name)) next.push(path.join(dir, e.name));
    }
    level = next;
  }
  return found;
}

export function setupSync(context: vscode.ExtensionContext, report: (e: unknown, area: string) => void, track?: (outcome: SyncEvent, durationMs?: number, where?: InteractionTarget) => void): void {
  const out = vscode.window.createOutputChannel('OverLyX Sync');
  const syncs = new Map<string, FolderSync>();
  const config = () => vscode.workspace.getConfiguration('overlyx');
  const enabled = () => config().get<boolean>('sync.enabled') ?? true;
  const remembered = (dir: string) => context.globalState.get<RememberedClone>(CLONE(dir));
  const paused = (dir: string) => remembered(dir)?.paused ?? context.workspaceState.get<boolean>(PAUSED(dir)) ?? false;
  const remember = (f: FolderSync, on = paused(f.dir)) => context.globalState.update(CLONE(f.dir), { host: f.target.host, project: f.target.project, paused: on });
  /** in this window's workspace (a folder, or inside one): else only remembered here, synced in the background */
  const shown = (f: FolderSync) => !!vscode.workspace.getWorkspaceFolder(vscode.Uri.file(f.dir));
  let disposed = false;
  const log = (dir: string, line: string) => out.appendLine(`[${time(Date.now())}]${syncs.size > 1 ? ` ${path.basename(dir)}:` : ''} ${line}`);

  /** a file of `dir` with unsaved changes in an editor: the sync neither overwrites nor sends it until it is saved */
  const busy = (dir: string) => (rel: string) => vscode.workspace.textDocuments.some(d => d.isDirty && d.uri.scheme === 'file' && path.relative(dir, d.uri.fsPath).split(path.sep).join('/') === rel);

  function render(f: FolderSync): void {
    const s: SyncStatus | undefined = f.engine?.status;
    const background = !shown(f);
    if (f.engine) f.engine.o.background = background;
    const name = background || [...syncs.values()].filter(shown).length > 1 ? ` ${f.target.project.split('/').pop()}` : '';
    const where = `**${f.target.project}** on ${new URL(f.target.host).host}`;
    let text: string, detail: string;
    if (!enabled() || paused(f.dir)) { text = `$(debug-pause) OverLyX${name}`; detail = f.unasked ? 'Not kept in step with the server yet — click to start.' : 'Sync paused — click to resume.'; }
    else if (f.signin) { text = `$(account) OverLyX${name}: sign in`; detail = 'Not signed in — click to sign in through the browser.'; }
    else if (f.problem || !s) { text = `$(${f.problem ? 'warning' : 'sync'}) OverLyX${name}`; detail = f.problem ?? 'Starting…'; }
    else {
      const icon = s.state === 'syncing' ? (f.spin ? 'sync' : 'sync~spin') : s.state === 'offline' ? 'cloud-offline' : s.state === 'error' ? 'error' : s.state === 'paused' ? 'debug-pause'
        : s.state === 'signin' ? 'account' : s.conflicts.length || s.held?.length || s.refused?.length ? 'warning' : s.waiting.length ? 'sync' : 'check';
      text = `$(${icon}) OverLyX${name}`;
      const refused = s.refused ?? [];
      const lines = [
        s.state === 'idle' ? (refused.length ? `Not everything is in step${s.lastSync ? ` (${time(s.lastSync)})` : ''}: the server did not take ${refused.length === 1 ? 'a file' : `${refused.length} files`} — tried again every few minutes.`
          : `In step${s.lastSync ? ` (${time(s.lastSync)})` : ''}: files you save reach the server, its changes come here.`) : s.state === 'syncing' ? 'Syncing…' : s.message,
        ...refused.map(r => `✗ ${r.path}: ${r.error}`),
        ...(s.large ?? []).map(l => `· ${l} is larger than 20 MB — not synced (each side keeps its own)`),
        ...s.waiting.map(w => `· ${w} waits until it is saved`),
        ...(s.held ?? []).map(h => `⏸ ${h}: back to the last commit's version (git stash, reset or checkout?) — not sent; the server keeps its newer one`),
        ...[...new Set(s.notSent)].map(n => `· ${n} changed here — not sent (view only)`),
        ...s.conflicts.map(c => c.kind === 'copy' ? `⚠ ${c.path}: changed on both sides, yours is "${c.copy}"` : c.kind === 'tracked' ? `⚠ ${c.path}: ${c.count} paragraph(s) changed on both sides — yours are tracked changes` : `⚠ ${c.path}: changed on the server, not removed`),
      ];
      detail = lines.filter(Boolean).join('\n\n');
    }
    if (background) detail += '\n\nThis clone is outside this workspace: this window keeps it in step in the background and shows it only when something needs you.';
    f.item.text = text;
    f.item.tooltip = new vscode.MarkdownString(`${where}\n\n${f.dir}\n\n${detail}`);
    // (another window holding the clone: not this one's to show)
    const needsYou = f.signin || !!f.problem || (!!s && s.state !== 'paused' && (s.state === 'error' || s.state === 'signin' || s.conflicts.length > 0 || !!s.held?.length || !!s.refused?.length));
    if (background && !needsYou) f.item.hide(); else f.item.show();
  }

  /**
   * A spell out of step: offline, an error, paused by git or another branch — not "another window
   * syncs this clone" (it is in step there), not the user's own Pause (no engine then). It starts at
   * the first such status and ends at the next round in step; `stopNotice` says it once it lasts.
   * The usage statistics hear of its start and end once (SyncEvent), and of a change of its cause
   * (SyncFailure: a restart that ends in an error), not of the rounds in between.
   */
  function noteStopped(f: FolderSync, s: SyncStatus): void {
    if (s.state === 'offline' || s.state === 'error' || (s.state === 'paused' && s.cause !== 'lock')) {
      f.stoppedSince ??= Date.now();
      // (paused by git or a branch is the user's own doing: not counted)
      const why = s.state === 'paused' ? null : failureOf(s);
      if (why && f.counted !== why) {
        f.counted = why;
        const [where, outcome] = why.split(':') as [InteractionTarget, InteractionOutcome];
        track?.(outcome, undefined, where);
      }
      return;
    }
    if (s.state !== 'idle' && !(s.state === 'paused' && s.cause === 'lock')) return;
    if (s.state === 'idle' && f.counted !== 'in') { track?.('online', f.counted && f.stoppedSince ? Date.now() - f.stoppedSince : undefined); f.counted = 'in'; }
    if (f.stopNoted) vscode.window.setStatusBarMessage(`$(check) OverLyX: ${f.target.project} is in step again`, 8000);
    f.stoppedSince = null; f.stopNoted = false;
  }

  function stopNotice(): void {
    for (const f of syncs.values()) {
      const s = f.engine?.status;
      if (!s || !f.stoppedSince || f.stopNoted || Date.now() - f.stoppedSince < STOP_NOTICE_MS) continue;
      f.stopNoted = true;
      const why = s.message || (s.state === 'offline' ? 'the server cannot be reached' : s.state);
      void vscode.window.showWarningMessage(`OverLyX: ${f.target.project} has not been in step with ${hostName(f.target.host)} since ${time(f.stoppedSince)} — ${why}. What you save stays on this computer until it is.`, 'Sync Now', 'Show Log').then(a => {
        if (a === 'Sync Now') void vscode.commands.executeCommand('overlyx.syncNow', f.dir);
        else if (a === 'Show Log') out.show(true);
      });
    }
  }

  /** "syncing" shows only when a round takes a moment (it runs after every save and every change on the server) */
  function onStatus(f: FolderSync, s: SyncStatus): void {
    noteStopped(f, s);
    if (s.state === 'signin') {
      // the credential stopped working (revoked, expired): sign in again
      disconnect(f);
      f.signin = true; f.problem = s.message;
      track?.('denied');
      render(f);
      offerSignIn(f.target);
      return;
    }
    if (s.state === 'syncing') {
      if (!f.spin) f.spin = setTimeout(() => { f.spin = null; render(f); }, 600);
      return;
    }
    if (f.spin) { clearTimeout(f.spin); f.spin = null; }
    render(f);
  }

  function noticeConflicts(f: FolderSync, c: SyncChanges): void {
    for (const k of c.conflicts) {
      if (k.kind === 'copy' && k.copy) {
        const copy = k.copy;
        void vscode.window.showWarningMessage(`OverLyX: ${k.path} was changed here and on the server. The server's version is in ${k.path} now; yours is "${copy}".`, 'Compare').then(a => {
          if (a) void vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(path.join(f.dir, copy)), vscode.Uri.file(path.join(f.dir, k.path)), `${path.basename(copy)} ↔ ${path.basename(k.path)} (server)`);
        });
      } else if (k.kind === 'tracked') {
        void vscode.window.showInformationMessage(`OverLyX: in ${k.path}, ${k.count === 1 ? 'a paragraph was' : `${k.count} paragraphs were`} changed here and on the server. The server's text stays; yours is a tracked change over it — accept or reject it in the editor.`);
      } else if (k.kind === 'restored') {
        void vscode.window.showInformationMessage(`OverLyX: ${k.path} was changed on the server, so removing it here was undone.`);
      }
    }
  }

  /**
   * Files git put back to the last commit's version (the engine's `held`): sent, they would undo the
   * server's newer versions for everybody — so they wait, and the user is asked once per new set.
   */
  function noticeHeld(f: FolderSync, held: string[]): void {
    const key = [...held].sort().join('\0');
    if (key === (f.heldNoted ?? '')) return;
    f.heldNoted = key;
    if (!held.length) return;
    const n = held.length, what = n === 1 ? held[0] : `${n} files`;
    void vscode.window.showWarningMessage(
      `OverLyX: ${what} in ${f.target.project} went back to the version of the last commit (git stash, reset or checkout?). Sending ${n === 1 ? 'it' : 'them'} would undo the newer version${n === 1 ? '' : 's'} on the server for everybody, so ${n === 1 ? 'it waits' : 'they wait'} — git stash pop brings yours back.`,
      'Send Anyway', 'Take the Server\'s Version', 'Show Files').then(a => {
      if (a === 'Send Anyway') void f.engine?.sendHeld(held).catch(e => void vscode.window.showErrorMessage(`OverLyX sync: ${(e as Error).message}`));
      else if (a === 'Take the Server\'s Version') void takeServer(f, held);
      else if (a === 'Show Files') { for (const h of held) log(f.dir, `⏸ ${h}: back to the last commit's version — not sent`); out.show(true); }
    });
  }

  /**
   * Files the server did not take (the project is full, the name is one it does not write…): they
   * stay on this computer while the status bar's small mark is all that says so — said once when it
   * begins, and again only after everything was in step in between.
   */
  function noticeRefused(f: FolderSync, refused: { path: string; error: string }[]): void {
    if (!refused.length) { f.refusedNoted = false; return; }
    if (f.refusedNoted) return;
    f.refusedNoted = true;
    const n = refused.length;
    void vscode.window.showWarningMessage(`OverLyX: ${hostName(f.target.host)} did not take ${n === 1 ? refused[0].path : `${n} files`} of ${f.target.project} — ${refused[0].error}. ${n === 1 ? 'It stays' : 'They stay'} on this computer; the sync tries again every few minutes.`, 'Show Log').then(a => {
      if (a) out.show(true);
    });
  }

  /**
   * "Take the server's version": a folder whose sync went wrong (or the files git put back) gets the
   * server's version of every file that differs — after a confirmation that says what is replaced and
   * removed. The versions here are kept in the clone (.git/overlyx-sync/kept/<time>); Undo puts them back.
   */
  async function takeServer(f: FolderSync, paths?: string[]): Promise<void> {
    const engine = f.engine;
    if (!engine) { void vscode.window.showInformationMessage(`OverLyX: the sync of ${f.target.project} is not running here (paused or signed out) — start it first.`); return; }
    const fail = (e: unknown) => void vscode.window.showErrorMessage(`OverLyX sync: ${(e as Error).message}`);
    let plan: Awaited<ReturnType<SyncEngine['takeServer']>>;
    try { plan = await engine.takeServer({ dryRun: true, paths: paths ?? null }); } catch (e) { fail(e); return; }
    const n = plan.replace.length + plan.remove.length;
    const list = (xs: string[]) => xs.slice(0, 8).join(', ') + (xs.length > 8 ? ` and ${xs.length - 8} more` : '');
    const busyNote = plan.busy.length ? `Left alone, unsaved in an editor (save or revert them first): ${list(plan.busy)}.` : '';
    if (!n) { void vscode.window.showInformationMessage(`OverLyX: ${paths ? 'these files are' : 'every file here is'} the server's version already. ${busyNote}`); return; }
    const detail = [
      plan.replace.length ? `Replaced by the server's version: ${list(plan.replace)}.` : '',
      plan.remove.length ? `Removed (the server no longer has them): ${list(plan.remove)}.` : '',
      busyNote,
      'Your versions are kept in the clone (.git/overlyx-sync/kept) — Undo puts them back. Files that are only here and were never on the server stay as they are.',
    ].filter(Boolean).join('\n\n');
    const ok = await vscode.window.showWarningMessage(`Take the server's version of ${n === 1 ? (plan.replace[0] ?? plan.remove[0]) : `${n} files`} in ${f.target.project}?`, { modal: true, detail }, 'Take the Server\'s Version');
    if (!ok) return;
    let done: typeof plan;
    try { done = await engine.takeServer({ paths: paths ?? null }); } catch (e) { fail(e); return; }
    const m = done.replace.length + done.remove.length;
    log(f.dir, `took the server's version of ${m} file(s)${done.kept ? `; yours are in ${done.kept}` : ''}`);
    render(f);
    const a = await vscode.window.showInformationMessage(`OverLyX: ${f.target.project} — took the server's version of ${m === 1 ? 'a file' : `${m} files`}${done.failed.length ? ` (${done.failed.length} changed meanwhile and stayed as they were)` : ''}. Yours are kept.`, 'Undo', 'Show Kept Copies');
    if (a === 'Undo' && done.kept) {
      try { const back = await engine.restoreKept(done.kept); log(f.dir, `put back ${back.length} file(s) from ${done.kept}`); } catch (e) { fail(e); }
    } else if (a === 'Show Kept Copies' && done.kept) void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(done.kept));
  }

  function connect(f: FolderSync): Promise<void> {
    f.connecting ??= start(f).finally(() => { f.connecting = null; });
    return f.connecting;
  }

  async function start(f: FolderSync): Promise<void> {
    if (f.engine || !enabled() || paused(f.dir) || !syncs.has(f.dir)) { render(f); return; }
    const r = await syncEngineFor(f.dir, {
      client: os.hostname(),
      app: 'vscode',
      background: !shown(f),
      isBusy: busy(f.dir),
      log: line => log(f.dir, line),
    });
    // Pause, disposal or an enclosing clone may have taken over while credentials were read.
    if (disposed || syncs.get(f.dir) !== f || !enabled() || paused(f.dir)) return;
    if (!r.engine) { f.problem = r.error ?? null; f.signin = !!r.signin; render(f); if (f.signin) offerSignIn(f.target); return; }
    f.problem = null; f.signin = false;
    const engine = r.engine;
    engine.o.onStatus = s => onStatus(f, s);
    const round = engine.round.bind(engine);
    engine.round = async () => {
      const started = performance.now();
      const c = await round();   // (a round that fails changes the status: counted there, once per spell)
      if (c.conflicts.length) track?.('conflict', performance.now() - started);
      else if (c.sent.length || c.received.length) track?.('changed', performance.now() - started);
      for (const l of describeChanges(c)) log(f.dir, l);
      noticeConflicts(f, c);
      noticeHeld(f, c.held ?? []);
      noticeRefused(f, engine.status.refused ?? []);
      return c;
    };
    await remember(f);
    if (disposed || syncs.get(f.dir) !== f || !enabled() || paused(f.dir)) return;
    f.engine = engine;
    f.unasked = false;
    if (!syncedBefore(f.dir) && !context.workspaceState.get<boolean>(ASKED(f.dir)) && !context.workspaceState.get<boolean>(ANNOUNCED(f.dir))) {
      void context.workspaceState.update(ANNOUNCED(f.dir), true);
      const what = f.nested ? `${vscode.workspace.asRelativePath(f.dir, true)} (a clone in this window's folder)` : 'this folder';
      void vscode.window.showInformationMessage(`OverLyX keeps ${what} in step with ${f.target.project} on ${new URL(f.target.host).host}: files you save go there within seconds, and changes made there arrive here — no pull or push needed.`, 'Pause for this folder').then(a => { if (a) void setPaused(f, true); });
    }
    log(f.dir, `syncing ${f.dir} with ${f.target.project} on ${f.target.host}`);
    render(f);
    void engine.watch({ watchFiles: true }).catch(e => {
      report(e, 'sync.watch'); log(f.dir, `stopped: ${String(e)}`);
      if (f.engine === engine) { disconnect(f); f.problem = 'Automatic sync stopped — click to retry or show the sync log.'; render(f); }
    });
  }

  function disconnect(f: FolderSync): void {
    f.engine?.stop();
    f.engine = null;
    f.stoppedSince = null; f.stopNoted = false;   // (paused or signed out: said otherwise)
    f.counted = null;
    render(f);
  }

  async function setPaused(f: FolderSync, on: boolean): Promise<void> {
    await context.workspaceState.update(PAUSED(f.dir), on || undefined);
    if (remembered(f.dir)) await remember(f, on);
    if (on) { disconnect(f); log(f.dir, 'paused'); }
    else await connect(f);
  }

  /** clones being looked at (their remote read), so that two scans do not add one twice */
  const adding = new Set<string>();

  /** A clone found inside a workspace folder that was never synced: ask before its first sync (once per
   *  workspace; it stays paused until then, and on "Not Now" — its status bar item starts it later). */
  async function ask(f: FolderSync): Promise<void> {
    await context.workspaceState.update(ASKED(f.dir), true);
    await context.workspaceState.update(PAUSED(f.dir), true);
    f.unasked = true;
    render(f);
    const rel = vscode.workspace.asRelativePath(f.dir, true);
    const a = await vscode.window.showInformationMessage(
      `OverLyX: ${rel} is a clone of ${f.target.project} on ${hostName(f.target.host)}. Keep it in step with the server while this window is open? Files you save there reach the project within seconds and changes made there arrive here; the first sync merges what changed on both sides since the clone was last in step.`,
      'Keep in Step', 'Not Now');
    if (a === 'Keep in Step') await setPaused(f, false);
    else log(f.dir, `not kept in step (${a ? 'not now' : 'no answer'}) — the status bar item starts it`);
  }

  /** `dir` synced if its git remote is a project on a known server; false when it is not a clone of one.
   *  `found`: by the search of a workspace folder (not opened or cloned on purpose), so a first sync asks. */
  async function addClone(dir: string, nested: boolean, found = false, expected?: RememberedClone): Promise<boolean> {
    if (disposed) return false;
    if (syncs.has(dir)) return true;
    if (adding.has(dir) || [...syncs.keys()].some(d => inside(dir, d))) return false;
    adding.add(dir);
    try {
      const target = await syncTarget(dir);
      if (!target || disposed) return false;
      // A different repository at an old path has not been authorized by remembering that path.
      if (expected && (target.host !== expected.host || target.project !== expected.project)) return false;
      const servers = [...knownSyncHosts(), ...(config().get<string[]>('sync.servers') ?? []).map(h => h.replace(/\/$/, ''))];
      if (!servers.includes(target.host) || syncs.has(dir)) return false;
      const item = vscode.window.createStatusBarItem(`overlyx.sync:${dir}`, vscode.StatusBarAlignment.Left, 40);
      item.name = 'OverLyX Sync';
      item.command = { command: 'overlyx.syncMenu', title: 'OverLyX Sync', arguments: [dir] };
      const f: FolderSync = { dir, nested, unasked: false, target, engine: null, item, problem: null, signin: false, spin: null, connecting: null };
      syncs.set(dir, f);
      // a nested clone found before the folder it sits in (two scans racing) gives way to it
      for (const d of [...syncs.keys()]) if (inside(d, dir)) removeFolder(d);
      webChanged();
      if (syncedBefore(dir)) await remember(f);
      if (found && enabled() && !paused(dir) && !context.workspaceState.get<boolean>(ASKED(dir)) && !syncedBefore(dir)) { void ask(f); return true; }
      f.unasked = found && paused(dir) && !syncedBefore(dir);
      await connect(f);
      return true;
    } finally { adding.delete(dir); }
  }

  /** a workspace folder: the folder itself if it is a clone, else the clones inside it */
  async function addFolder(folder: vscode.WorkspaceFolder): Promise<void> {
    if (folder.uri.scheme !== 'file') return;
    const root = folder.uri.fsPath;
    if (await addClone(root, false)) return;
    for (const dir of await nestedClones(root)) await addClone(dir, true, true);
  }

  /** an opened file in a clone the scan did not reach (deeper than NEST_DEPTH): the nearest
   *  directory with a .git between the file and its workspace folder */
  const looked = new Set<string>();
  async function addCloneOf(uri: vscode.Uri): Promise<void> {
    if (uri.scheme !== 'file' || !enabled()) return;
    const root = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
    if (!root || syncs.has(root)) return;
    const file = uri.fsPath;
    if ([...syncs.keys()].some(d => inside(file, d))) return;
    for (let dir = path.dirname(file); inside(dir, root); dir = path.dirname(dir)) {
      if (looked.has(dir)) return;
      looked.add(dir);
      if (fs.existsSync(path.join(dir, '.git'))) { await addClone(dir, true, true); return; }
    }
  }

  function removeFolder(dir: string): void {
    const f = syncs.get(dir);
    if (!f) return;
    disconnect(f);
    f.item.dispose();
    syncs.delete(dir);
    webChanged();
  }

  /** Sign in to `host` through the browser; then every folder waiting for it syncs. Null when it did not work out. */
  async function signInTo(host: string, project?: string): Promise<SyncAuth | null> {
    try {
      const auth = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Signing in to ${hostName(host)} — authorize OverLyX for VS Code in the browser`, cancellable: false }, () => signInWithBrowser(host, {
        app: 'vscode',
        project,
        // a remote window (SSH, a container): the browser is on another computer, so the page shows a code to paste
        manual: !!vscode.env.remoteName,
        open: url => Promise.resolve(vscode.env.openExternal(vscode.Uri.parse(url))),
        askCode: () => Promise.resolve(vscode.window.showInputBox({ prompt: 'Paste the code the OverLyX page shows', ignoreFocusOut: true })),
      }));
      void vscode.window.showInformationMessage(`OverLyX: signed in to ${hostName(host)} as ${auth.username}.`);
      for (const f of syncs.values()) if (f.target.host === host && f.signin) { f.signin = false; f.problem = null; void connect(f); }
      rescan();
      return auth;
    } catch (e) {
      void vscode.window.showErrorMessage(`OverLyX: signing in to ${hostName(host)} failed — ${(e as Error).message}`);
      return null;
    }
  }
  const signIn = (f: FolderSync) => signInTo(f.target.host, f.target.project);

  /** once per server and window: a clone turned up that the sync cannot reach without a sign-in */
  const offered = new Set<string>();
  function offerSignIn(t: SyncTarget): void {
    if (offered.has(t.host)) return;
    offered.add(t.host);
    void vscode.window.showWarningMessage(`OverLyX: sign in to ${hostName(t.host)} to keep this folder in step with ${t.project} — no pull or push needed after that.`, 'Sign in').then(a => { if (a) void signInTo(t.host, t.project); });
  }

  /** the servers to offer: overlyx.app, the ones signed in to, the ones in the settings */
  function servers(): string[] {
    return [...new Set([DEFAULT_HOST, ...signedInHosts().map(h => h.host), ...(config().get<string[]>('sync.servers') ?? []).map(h => h.replace(/\/$/, ''))])];
  }

  async function chooseServer(title: string, always: boolean): Promise<string | undefined> {
    const list = servers();
    if (list.length === 1 && !always) return list[0];
    const signed = new Map(signedInHosts().map(h => [h.host, h.username]));
    const items = [
      ...list.map(h => ({ label: hostName(h), description: signed.has(h) ? `signed in as ${signed.get(h)}` : '', host: h })),
      { label: '$(add) Another OverLyX server…', description: '', host: '' },
    ];
    const pickd = await vscode.window.showQuickPick(items, { title });
    if (!pickd) return undefined;
    if (pickd.host) return pickd.host;
    const typed = await vscode.window.showInputBox({ title, prompt: 'The address of the OverLyX server', placeHolder: 'https://latex.example.org', ignoreFocusOut: true, validateInput: v => /^https?:\/\/[^/\s]+/.test(v.trim()) ? null : 'an http(s) address' });
    return typed?.trim().replace(/\/+$/, '') || undefined;
  }

  /** The sign-in for `host` (the CLI's, git's), or a new one through the browser. */
  async function authFor(host: string): Promise<SyncAuth | null> {
    return (await syncCredentials(host, os.homedir())) ?? await signInTo(host);
  }

  async function cloneCommand(): Promise<void> {
    const host = await chooseServer('Clone a project from which OverLyX server?', false);
    if (!host) return;
    const auth = await authFor(host);
    if (!auth) return;
    let projects: Awaited<ReturnType<typeof remoteProjects>>;
    try { projects = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'OverLyX: listing projects' }, () => remoteProjects(host, auth)); }
    catch (e) { void vscode.window.showErrorMessage(`OverLyX: cannot list the projects on ${hostName(host)} — ${(e as Error).message}`); return; }
    if (!projects.length) { void vscode.window.showInformationMessage(`OverLyX: ${auth.username} has no projects on ${hostName(host)} yet.`); return; }
    const choice = await vscode.window.showQuickPick(projects.map(p => ({ label: p.name, description: p.title ?? '', detail: p.role === 'view' ? 'view only: changes arrive here, yours are not sent' : undefined, p })), { title: `Clone a project from ${hostName(host)}`, matchOnDescription: true, placeHolder: 'kept in step with the server while it is open in VS Code' });
    if (!choice) return;
    const last = context.globalState.get<string>('overlyx.clone.parent');
    const parents = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Clone here', title: `Folder to clone ${choice.p.name} into`, defaultUri: vscode.Uri.file(last && fs.existsSync(last) ? last : os.homedir()) });
    if (!parents?.length) return;
    const parent = parents[0].fsPath;
    // a folder of a git repository (the code's): the paper as its submodule, or as a clone it ignores
    const top = await enclosingRepo(parent);
    const repo = top && !(await syncTarget(top)) ? top : null;
    let how: 'clone' | 'submodule' | 'ignored' = 'clone';
    if (repo) {
      const name = path.basename(repo);
      const pickHow = await vscode.window.showQuickPick([
        { label: `$(repo) As a submodule of ${name}`, description: 'the repository records which version of the paper goes with its code', how: 'submodule' as const },
        { label: `$(eye-closed) As a clone ${name} ignores`, description: `its folder goes into ${name}'s .gitignore`, how: 'ignored' as const },
      ], { title: `${choice.p.name} into ${vscode.workspace.asRelativePath(parent, true)}, a folder of the git repository ${name}` });
      if (!pickHow) return;
      how = pickHow.how;
    }
    let dir: string;
    try {
      dir = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Cloning ${choice.p.name}…` },
        () => how === 'submodule' ? addProjectSubmodule(host, auth, choice.p.name, parent) : cloneProject(host, auth, choice.p.name, parent));
      if (how === 'ignored') await ignoreInRepo(repo!, dir);
    } catch (e) { void vscode.window.showErrorMessage(`OverLyX: cloning ${choice.p.name} failed — ${(e as Error).message}`); return; }
    await context.globalState.update('overlyx.clone.parent', parent);
    const uri = vscode.Uri.file(dir);
    const note = how === 'submodule' ? ` It is a submodule of ${path.basename(repo!)} now (staged: commit .gitmodules and ${path.relative(repo!, dir)} there to record it).`
      : how === 'ignored' ? ` ${path.basename(repo!)}'s .gitignore leaves it out.` : '';
    // cloned into this window's folders: in step from now on, no need to open it or add it
    if (vscode.workspace.getWorkspaceFolder(uri) && await addClone(dir, true)) {
      const open = await vscode.window.showInformationMessage(`OverLyX: cloned ${choice.p.name} into ${vscode.workspace.asRelativePath(uri, true)}.${note} It is in this window's folder, so it stays in step with the server while the window is open.`, 'Open in New Window');
      if (open) await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: true });
      return;
    }
    const open = await vscode.window.showInformationMessage(`OverLyX: cloned ${choice.p.name} into ${dir}.${note} While it is open in VS Code it stays in step with the server.`, 'Open', 'Open in New Window', 'Add to Workspace');
    if (open === 'Open') await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: false });
    else if (open === 'Open in New Window') await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: true });
    else if (open === 'Add to Workspace') vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders?.length ?? 0, 0, { uri });
  }

  async function signOutCommand(): Promise<void> {
    const hosts = signedInHosts();
    if (!hosts.length) { void vscode.window.showInformationMessage('OverLyX: not signed in to any server.'); return; }
    const choice = hosts.length === 1 ? { h: hosts[0] } : await vscode.window.showQuickPick(hosts.map(h => ({ label: hostName(h.host), description: h.username, h })), { title: 'Sign out of which OverLyX server?' });
    if (!choice) return;
    const ok = await vscode.window.showWarningMessage(`Sign out of ${hostName(choice.h.host)} (${choice.h.username})?`, { modal: true, detail: 'The OverLyX CLI on this computer shares this sign-in, so it is signed out too. Synced folders stop syncing until you sign in again. (The credential stays valid until you revoke it in OverLyX under File ▸ Git repository.)' }, 'Sign Out');
    if (ok !== 'Sign Out') return;
    signOutOf(choice.h.host);
    for (const f of syncs.values()) if (f.target.host === choice.h.host) { disconnect(f); f.signin = true; f.problem = 'Signed out.'; render(f); }
  }

  let scanned = 0;
  function rescan(): void {
    scanned = Date.now();
    looked.clear();
    for (const folder of vscode.workspace.workspaceFolders ?? []) void addFolder(folder).catch(e => report(e, 'sync.folder'));
    for (const d of vscode.workspace.textDocuments) void addCloneOf(d.uri).catch(e => report(e, 'sync.folder'));
  }

  async function restoreClones(): Promise<void> {
    // Parents first, as in workspace discovery: never run two engines for overlapping folders.
    const keys = context.globalState.keys().filter(k => k.startsWith(CLONE_PREFIX)).sort((a, b) => a.length - b.length);
    for (const key of keys) {
      const dir = key.slice(CLONE_PREFIX.length), saved = remembered(dir);
      if (!saved || !path.isAbsolute(dir) || !fs.existsSync(path.join(dir, '.git'))) continue;
      const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(dir));
      await addClone(dir, !!folder && folder.uri.fsPath !== dir, false, saved);
    }
  }

  /** the synced clone a file belongs to (the innermost one: a nested clone is not its folder's) */
  const owner = (file: string): FolderSync | undefined => [...syncs.values()].filter(f => inside(file, f.dir)).sort((a, b) => b.dir.length - a.dir.length)[0];

  const pick = (dir?: string): FolderSync | undefined => {
    if (dir) return syncs.get(dir);
    const active = vscode.window.activeTextEditor?.document.uri;
    return (active?.scheme === 'file' ? owner(active.fsPath) : undefined) ?? [...syncs.values()].find(shown) ?? [...syncs.values()][0];
  };
  const none = () => void vscode.window.showInformationMessage('OverLyX: no folder here is a clone of an OverLyX project (git clone https://overlyx.app/git/<owner>/<project>.git).');

  webOf = file => {
    const f = owner(file);
    return f ? { origin: f.target.host, project: f.target.project, path: path.relative(f.dir, file).split(path.sep).join('/') } : null;
  };
  /** the file of the editor in front (a text editor's, or a custom editor's: the LaTeX, slides, PDF ones) */
  const activeFile = (): vscode.Uri | undefined => {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input as { uri?: vscode.Uri } | undefined;
    return input?.uri ?? vscode.window.activeTextEditor?.document.uri;
  };
  /**
   * The web address of `uri` (the editor in front's file by default) — with the selected lines of a
   * text editor showing it (`?line=12-20`, GitHub's #L12-L20) — or null, said, when it is not in a synced clone.
   */
  const webUrl = (uri?: vscode.Uri): string | null => {
    const file = uri instanceof vscode.Uri ? uri : activeFile();
    const w = file?.scheme === 'file' ? webOf(file.fsPath) : null;
    if (!w) { void vscode.window.showInformationMessage('OverLyX: this file is not in a folder synced with an OverLyX project.'); return null; }
    const url = webFileAddress(w.origin, w.project, w.path);
    const ed = vscode.window.activeTextEditor;
    if (!ed || ed.document.uri.fsPath !== file!.fsPath || !url.includes('#/text:')) return url;
    const sel = ed.selection, a = sel.start.line + 1;
    const b = Math.max(a, sel.end.line + (sel.end.character === 0 && sel.end.line > sel.start.line ? 0 : 1));
    return `${url}?line=${a === b ? a : `${a}-${b}`}`;
  };
  /** the context key the "Open on overlyx.app" button shows by: the editor in front shows a file of a synced clone */
  const updateOnWeb = () => {
    const file = activeFile();
    void vscode.commands.executeCommand('setContext', 'overlyx.onWeb', file?.scheme === 'file' && !!webOf(file.fsPath));
  };
  webListeners.add(updateOnWeb);

  const stopTimer = setInterval(stopNotice, 60_000);
  context.subscriptions.push(
    { dispose: () => clearInterval(stopTimer) },
    out,
    { dispose: () => { disposed = true; for (const dir of [...syncs.keys()]) removeFolder(dir); } },
    vscode.commands.registerCommand('overlyx.syncNow', async (dir?: string) => {
      const f = pick(dir);
      if (!f) return none();
      if (f.signin) return signIn(f);
      if (!f.engine) { await setPaused(f, false); return; }
      try { await f.engine.sync(); } catch (e) { void vscode.window.showErrorMessage(`OverLyX sync: ${(e as Error).message}`); }
    }),
    vscode.commands.registerCommand('overlyx.syncPause', (dir?: string) => { const f = pick(dir); return f ? setPaused(f, true) : none(); }),
    vscode.commands.registerCommand('overlyx.syncResume', (dir?: string) => { const f = pick(dir); return f ? setPaused(f, false) : none(); }),
    vscode.commands.registerCommand('overlyx.syncShowLog', () => out.show(true)),
    vscode.commands.registerCommand('overlyx.syncTakeServer', (dir?: string) => { const f = pick(dir); return f ? takeServer(f) : none(); }),
    // (a string, not a Uri: VS Code would encode the address's #/…?… part)
    vscode.commands.registerCommand('overlyx.openOnWeb', (uri?: vscode.Uri) => { const url = webUrl(uri); if (url) void vscode.env.openExternal(url as unknown as vscode.Uri); }),
    vscode.commands.registerCommand('overlyx.copyWebLink', async (uri?: vscode.Uri) => {
      const url = webUrl(uri);
      if (!url) return;
      await vscode.env.clipboard.writeText(url);
      vscode.window.setStatusBarMessage(`$(link) Link copied: ${url}`, 4000);
    }),
    vscode.window.tabGroups.onDidChangeTabs(updateOnWeb),
    vscode.window.onDidChangeActiveTextEditor(updateOnWeb),
    { dispose: () => { webListeners.delete(updateOnWeb); webOf = () => null; } },
    vscode.commands.registerCommand('overlyx.cloneProject', () => cloneCommand()),
    vscode.commands.registerCommand('overlyx.signIn', async () => { const host = await chooseServer('Sign in to which OverLyX server?', true); if (host) await signInTo(host); }),
    vscode.commands.registerCommand('overlyx.signOut', () => signOutCommand()),
    vscode.commands.registerCommand('overlyx.syncMenu', async (dir?: string) => {
      const f = pick(dir);
      if (!f) return none();
      if (f.signin) return signIn(f);
      type Item = vscode.QuickPickItem & { run: () => unknown };
      const isPaused = paused(f.dir) || !enabled();
      const items: Item[] = [
        ...(isPaused ? [] : [{ label: '$(sync) Sync now', run: () => vscode.commands.executeCommand('overlyx.syncNow', f.dir) }]),
        isPaused
          ? { label: '$(play) Resume syncing', description: enabled() ? '' : 'overlyx.sync.enabled is off', run: () => enabled() ? setPaused(f, false) : vscode.commands.executeCommand('workbench.action.openSettings', 'overlyx.sync') }
          : { label: '$(debug-pause) Pause syncing this folder', run: () => setPaused(f, true) },
        ...(f.engine?.status.held?.length ? [{ label: `$(warning) Send the ${f.engine.status.held.length === 1 ? 'file' : `${f.engine.status.held.length} files`} git put back`, description: 'undoes the newer versions on the server', run: () => f.engine?.sendHeld() }] : []),
        ...(f.engine ? [{ label: '$(cloud-download) Take the server\'s version of every file…', description: 'yours are kept, Undo puts them back', run: () => takeServer(f) }] : []),
        { label: '$(output) Show the sync log', run: () => out.show(true) },
        { label: `$(globe) Open ${f.target.project} on ${new URL(f.target.host).host}`, run: () => vscode.env.openExternal(vscode.Uri.parse(projectUrl(f.target))) },
        ...(f.engine?.status.conflicts ?? []).filter(c => c.kind === 'copy' && c.copy).map(c => ({
          label: `$(warning) ${c.path}`, description: `compare with your copy "${c.copy}"`,
          run: () => vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(path.join(f.dir, c.copy!)), vscode.Uri.file(path.join(f.dir, c.path)), `${path.basename(c.copy!)} ↔ ${path.basename(c.path)} (server)`),
        })),
      ];
      const choice = await vscode.window.showQuickPick(items, { title: `OverLyX Sync — ${f.target.project}`, placeHolder: f.engine?.status.message || undefined });
      await choice?.run();
    }),
    // a save is sent at once (the file watcher would notice it too, a moment later)
    vscode.workspace.onDidSaveTextDocument(d => { if (d.uri.scheme === 'file') owner(d.uri.fsPath)?.engine?.poke?.(); }),
    vscode.window.onDidChangeWindowState(s => {
      if (!s.focused) return;
      for (const f of syncs.values()) { if (paused(f.dir)) disconnect(f); else if (f.engine) f.engine.poke?.(); else if (!f.signin) void connect(f); }
      // a clone made meanwhile (git clone in a terminal) inside a workspace folder
      if (enabled() && Date.now() - scanned > RESCAN_MS) rescan();
    }),
    vscode.workspace.onDidOpenTextDocument(d => void addCloneOf(d.uri).catch(e => report(e, 'sync.folder'))),
    vscode.workspace.onDidChangeWorkspaceFolders(e => {
      // Removing a workspace folder does not revoke the user's choice to sync its clones.
      // Unaccepted discoveries still belong only to their workspace.
      for (const r of e.removed) for (const f of [...syncs.values()]) if (f.dir === r.uri.fsPath || inside(f.dir, r.uri.fsPath)) {
        if (remembered(f.dir)) render(f); else removeFolder(f.dir);
      }
      // a clone synced here in the background that the window now shows: its item, and the sync taken over
      for (const a of e.added) for (const f of syncs.values()) if (f.dir === a.uri.fsPath || inside(f.dir, a.uri.fsPath)) { render(f); f.engine?.poke?.(); }
      for (const a of e.added) void addFolder(a).catch(err => report(err, 'sync.folder'));
    }),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (!e.affectsConfiguration('overlyx.sync')) return;
      for (const f of syncs.values()) { if (enabled()) void connect(f); else disconnect(f); }
      rescan();
    }),
  );
  void restoreClones().then(() => { if (!disposed) rescan(); }).catch(e => { report(e, 'sync.folder'); if (!disposed) rescan(); });
  updateOnWeb();
}
