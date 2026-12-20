/**
 * Registering the local tool server (agents/server.ts) with the agents on this computer: Claude
 * Code (`claude mcp add-json`, user scope, plus a permission rule so its tools run without a
 * prompt in every folder) and Codex (a [mcp_servers.overlyx-local] table in config.toml, its tools
 * approved, and a note in its personal AGENTS.md). Codex shows the model the tools' descriptions
 * but not a server's instructions, and follows AGENTS.md before either.
 *
 * The agents run a launcher kept in the extension's global storage, which outlives extension
 * updates: it starts dist/agents.cjs of the version that registered it — or, once an update has
 * removed that one, of the newest version installed. The command is VS Code's own runtime in
 * Node mode (through a shell script outside Windows, launcherCommand), so no Node.js installation
 * is needed.
 *
 * No VS Code API here (host/agents.ts asks the user and calls these); tests run it against
 * scratch config directories and fake `claude` / `codex` executables.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

export const SERVER_NAME = 'overlyx-local';
/** Claude Code's permission rule for every tool of the server */
export const CLAUDE_ALLOW = `mcp__${SERVER_NAME}`;

export interface StdioCommand { command: string; args: string[]; env: Record<string, string> }

/** What the launcher reads: the tool server of the extension version that wrote it, and where to look for a newer one. */
export interface LauncherInfo { main: string; layoutDir: string; extensionsDir: string; extensionId: string }

/**
 * The launcher (CommonJS, run by VS Code's runtime): current.json next to it names the tool
 * server; an update removes the old extension directory, so the newest installed one stands in.
 */
const LAUNCHER = `// Written by the OverLyX VS Code extension: starts its local tool server for AI agents
// (Claude Code, Codex). Rewritten whenever the extension starts; delete the agents' "${SERVER_NAME}"
// entry instead of this file to disconnect them.
'use strict';
const fs = require('fs'), path = require('path');
const info = JSON.parse(fs.readFileSync(path.join(__dirname, 'current.json'), 'utf8'));
let main = info.main, layoutDir = info.layoutDir;
if (!fs.existsSync(main)) {
  // the extension was updated (its old directory is gone): the newest installed version
  const found = fs.readdirSync(info.extensionsDir)
    .filter(d => d.toLowerCase().startsWith(info.extensionId.toLowerCase() + '-'))
    .map(d => path.join(info.extensionsDir, d))
    .filter(d => fs.existsSync(path.join(d, 'dist', 'agents.cjs')))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  if (!found.length) { process.stderr.write('OverLyX: the VS Code extension is no longer installed — remove "${SERVER_NAME}" from your agent\\'s MCP servers\\n'); process.exit(1); }
  main = path.join(found[0], 'dist', 'agents.cjs');
  layoutDir = path.join(found[0], 'dist', 'lyxlib', 'layouts');
}
if (!process.env.OVERLYX_LAYOUT_DIR && layoutDir) process.env.OVERLYX_LAYOUT_DIR = layoutDir;
// here, too: open/<pid>.json, the files open in OverLyX editors
if (!process.env.OVERLYX_AGENTS_DIR) process.env.OVERLYX_AGENTS_DIR = __dirname;
require(main);
`;

/** Write (or refresh) the launcher and its current.json in `dir`; returns the launcher's path. */
export function installLauncher(dir: string, info: LauncherInfo): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${SERVER_NAME}.cjs`);
  writeIfChanged(file, LAUNCHER);
  writeIfChanged(path.join(dir, 'current.json'), JSON.stringify(info, null, 2) + '\n');
  return file;
}

function writeIfChanged(file: string, text: string): void {
  try { if (fs.readFileSync(file, 'utf8') === text) return; } catch { /* new */ }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

const isFile = (f: string): boolean => { try { return fs.statSync(f).isFile(); } catch { return false; } };

/**
 * The app's main program on macOS (`Contents/MacOS/…`, `appRoot` being `Contents/Resources/app`):
 * Info.plist's CFBundleExecutable — VS Code named it `Electron` until early 2026, then after the
 * product (`Code`, `Code - Insiders`: product.json's nameShort) and soon dropped the `Electron` link.
 */
export function macMainExecutable(appRoot: string): string | null {
  const contents = path.resolve(appRoot, '..', '..');
  const names: string[] = [];
  try { const m = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(fs.readFileSync(path.join(contents, 'Info.plist'), 'utf8')); if (m) names.push(m[1].trim()); } catch { /* none, or a binary plist */ }
  try { const n = JSON.parse(fs.readFileSync(path.join(appRoot, 'product.json'), 'utf8'))?.nameShort; if (typeof n === 'string') names.push(n); } catch { /* none */ }
  names.push('Electron');
  for (const n of names) {
    const f = path.join(contents, 'MacOS', n);
    if (n && !n.includes('/') && isFile(f)) return f;
  }
  return null;
}

/** A POSIX shell word: single quotes, a single quote inside as '\'' */
const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** The shell script beside the launcher that starts it with VS Code's runtime in Node mode (VS Code's own `code` script and Copilot's `copilot-debug` do the same). */
export function launcherScript(runtime: string, launcher: string): string {
  return `#!/bin/sh
# Written by the OverLyX VS Code extension: starts its local tool server for AI agents (Claude Code,
# Codex) with VS Code's own runtime in Node mode. Rewritten whenever the extension starts.
# ELECTRON_RUN_AS_NODE is set here, not in the agent's settings: an agent that left it out of the
# server's environment started VS Code itself, which then opened ${path.basename(launcher)} as a file.
unset NODE_OPTIONS
ELECTRON_RUN_AS_NODE=1
export ELECTRON_RUN_AS_NODE
exec ${shQuote(runtime)} ${shQuote(launcher)}
`;
}

/**
 * How the agents start the launcher: VS Code's Electron in Node mode. A Snap's versioned path goes
 * through its `current` link; on macOS the app's main program (as VS Code's own `code` command), else
 * the extension host's execPath. Outside Windows the agents run `/bin/sh` with a script next to the
 * launcher (written here) that sets ELECTRON_RUN_AS_NODE itself: given only in the agent's `env`, it
 * did not reach the process on a colleague's Mac (18–19 Nov 2026) — VS Code started as an app and
 * opened overlyx-local.cjs in a tab at every Codex reply. A Node-mode runtime cannot open windows.
 * The registration stays the same when VS Code moves; only the script changes.
 */
export function launcherCommand(execPath: string, launcher: string, appRoot?: string, platform: NodeJS.Platform = process.platform, node?: string): StdioCommand {
  let runtime = execPath.replace(/^\/snap\/([^/]+)\/\d+\//, '/snap/$1/current/');
  if (platform === 'darwin' && appRoot) runtime = macMainExecutable(appRoot) ?? runtime;
  // the user's own Node.js (setting overlyx.agents.runtime) instead: in the script, so a restart keeps it
  if (node?.trim()) runtime = node.trim();
  if (platform === 'win32') return { command: runtime, args: [launcher], env: node?.trim() ? {} : { ELECTRON_RUN_AS_NODE: '1' } };
  const script = launcher.replace(/\.cjs$/, '') + '.sh';
  writeIfChanged(script, launcherScript(runtime, launcher));
  return { command: '/bin/sh', args: [script], env: {} };
}

const sameCommand = (a: Partial<StdioCommand> | undefined, b: StdioCommand): boolean =>
  !!a && a.command === b.command && JSON.stringify(a.args ?? []) === JSON.stringify(b.args) && JSON.stringify(a.env ?? {}) === JSON.stringify(b.env);

async function found(command: string): Promise<boolean> {
  try { await execFileP(command, ['--version'], { timeout: 15000, shell: process.platform === 'win32' }); return true; } catch { return false; }
}

/** Which agents this computer has. */
export async function detectAgents(): Promise<{ claude: boolean; codex: boolean }> {
  const [claude, codex] = await Promise.all([found('claude'), found('codex')]);
  return { claude, codex: codex || fs.existsSync(path.dirname(codexConfigFile())) };
}

/* ------------------------------------------------------------------ Claude Code */

const claudeDir = () => process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
/** Claude Code's settings (permissions) */
export const claudeSettingsFile = () => path.join(claudeDir(), 'settings.json');
/** Claude Code's own state, user-scope MCP servers included (inside CLAUDE_CONFIG_DIR when that is set) */
const claudeStateFile = () => process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json') : path.join(os.homedir(), '.claude.json');

/** The user-scope registration as Claude Code stores it, or undefined. */
function claudeEntry(): Partial<StdioCommand> | undefined {
  try { return JSON.parse(fs.readFileSync(claudeStateFile(), 'utf8'))?.mcpServers?.[SERVER_NAME]; } catch { return undefined; }
}

export function claudeRegistered(cmd?: StdioCommand): boolean {
  const e = claudeEntry();
  return cmd ? sameCommand(e, cmd) : !!e;
}

function readClaudeSettings(): Record<string, unknown> {
  const file = claudeSettingsFile();
  if (!fs.existsSync(file)) return {};
  let v: unknown;
  try { v = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error(`${file} is not plain JSON — add "${CLAUDE_ALLOW}" to permissions.allow there yourself`); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${file} is not a settings object`);
  return v as Record<string, unknown>;
}

/** Add (or take out) the permission rule; everything else in the file stays as it is. Returns whether the file changed. */
export function allowClaudeTools(on: boolean): boolean {
  const settings = readClaudeSettings();
  const p = settings.permissions;
  const perms = p && typeof p === 'object' && !Array.isArray(p) ? p as Record<string, unknown> : {};
  const allow = Array.isArray(perms.allow) ? perms.allow as unknown[] : [];
  if (allow.includes(CLAUDE_ALLOW) === on) return false;
  settings.permissions = { ...perms, allow: on ? [...allow, CLAUDE_ALLOW] : allow.filter(r => r !== CLAUDE_ALLOW) };
  const file = claudeSettingsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.overlyx-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', { mode: fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : 0o600 });
  fs.renameSync(tmp, file);
  return true;
}

const claude = (args: string[]) => execFileP('claude', args, { encoding: 'utf8', timeout: 30000, shell: process.platform === 'win32' });

/** Register with Claude Code for every folder (user scope), replacing whatever was registered under the name. */
export async function registerClaude(cmd: StdioCommand): Promise<void> {
  for (const scope of ['user', 'local']) await claude(['mcp', 'remove', SERVER_NAME, '-s', scope]).catch(() => undefined);
  await claude(['mcp', 'add-json', '-s', 'user', SERVER_NAME, JSON.stringify({ type: 'stdio', ...cmd })]);
}

export async function unregisterClaude(): Promise<boolean> {
  let any = false;
  for (const scope of ['user', 'local']) { try { await claude(['mcp', 'remove', SERVER_NAME, '-s', scope]); any = true; } catch { /* not there */ } }
  try { allowClaudeTools(false); } catch { /* not plain JSON: left alone */ }
  return any;
}

/* ------------------------------------------------------------------ Codex */

export const codexConfigFile = () => path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'config.toml');

/** config.toml without the server's table (and its sub-tables) */
function withoutCodexServer(text: string): string {
  const out: string[] = [];
  let skipping = false;
  for (const line of text.split('\n')) {
    const header = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/.exec(line);
    if (header) {
      const key = header[1].replace(/"/g, '');
      skipping = key === `mcp_servers.${SERVER_NAME}` || key.startsWith(`mcp_servers.${SERVER_NAME}.`);
    }
    if (!skipping) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

const tomlString = (v: string) => JSON.stringify(v);   // a TOML basic string: JSON's escapes are TOML's

function codexTable(cmd: StdioCommand): string {
  const env = Object.entries(cmd.env).map(([k, v]) => `${k} = ${tomlString(v)}`).join(', ');
  // approve: Codex asks before every MCP tool call otherwise (its counterpart of Claude Code's permission rule)
  return `[mcp_servers.${SERVER_NAME}]\n# OverLyX VS Code extension: tracked edits and comments in the documents on this computer\ncommand = ${tomlString(cmd.command)}\nargs = [${cmd.args.map(tomlString).join(', ')}]\n${env ? `env = { ${env} }\n` : ''}default_tools_approval_mode = "approve"\n`;
}

export function codexRegistered(cmd?: StdioCommand): boolean {
  let text: string;
  try { text = fs.readFileSync(codexConfigFile(), 'utf8'); } catch { return false; }
  return cmd ? text.includes(codexTable(cmd)) : new RegExp(`^\\s*\\[mcp_servers\\.${SERVER_NAME}\\]`, 'm').test(text);
}

export function registerCodex(cmd: StdioCommand): void {
  const file = codexConfigFile();
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* a new config */ }
  // defined some other way (inline table, dotted keys): left to the user, not duplicated
  if (new RegExp(`^\\s*(mcp_servers\\.)?"?${SERVER_NAME}"?\\s*(=|\\.)`, 'm').test(text)) throw new Error(`${file} defines "${SERVER_NAME}" in another form — remove it there and connect again`);
  instructCodex(true);
  if (text.includes(codexTable(cmd))) return;
  if (text && !fs.existsSync(file + '.bak')) fs.copyFileSync(file, file + '.bak');
  const rest = withoutCodexServer(text).replace(/\s*$/, '');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, (rest ? rest + '\n\n' : '') + codexTable(cmd));
}

export function unregisterCodex(): boolean {
  const file = codexConfigFile();
  instructCodex(false);
  try { const t = fs.readFileSync(file, 'utf8'); const r = withoutCodexServer(t); if (r !== t) { fs.writeFileSync(file, r.replace(/\s*$/, '\n')); return true; } } catch { /* none */ }
  return false;
}

/*
 * Codex's model follows AGENTS.md, not the tool descriptions: asked for tracked changes, it patched
 * the plain text itself. So connecting also adds a marked block to Codex's personal instructions
 * ($CODEX_HOME/AGENTS.md); disconnecting takes it out, and nothing else of the file is touched.
 */
export const codexInstructionsFile = () => path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'AGENTS.md');
const NOTE_BEGIN = '<!-- OverLyX (VS Code extension): begin — "OverLyX: Disconnect AI Agents" removes this block -->';
const NOTE_END = '<!-- OverLyX: end -->';
const CODEX_NOTE = `${NOTE_BEGIN}
## Tracked changes in LaTeX / markdown documents (OverLyX)
Only when the user asks for tracked changes ("with track changes", "as suggestions", "so I can review them") or for comments in a .tex or .md document: make the edits with the tools of the \`${SERVER_NAME}\` MCP server — \`edit_document\`, \`write_document\`, \`add_comment\`, \`reply_to_comment\` — not with apply_patch, the shell or hand-written markup; the user then reviews them in OverLyX. Otherwise edit as usual.
## The user's selection in OverLyX
OverLyX's editor in VS Code is a webview: what the user selected there is not in your context. When they refer to a selection or a place in a document ("this", "here", "the selected text", "this paragraph"), call \`get_selection\` of \`${SERVER_NAME}\` first: the file, the lines of its source and the selected text.
## How a document looks in OverLyX
When the user says something looks wrong or does not render in OverLyX, or to check a passage you changed, call \`render_document\` of \`${SERVER_NAME}\` (read-only): what the editor could not show (formulas, unknown commands, TeX-code boxes, missing figures and labels) with its lines, and pictures of those paragraphs, or of the \`lines\` you ask for.
${NOTE_END}
`;

const withoutNote = (text: string): string => {
  const a = text.indexOf(NOTE_BEGIN), b = text.indexOf(NOTE_END);
  if (a < 0 || b < a) return text;
  const before = text.slice(0, a).replace(/\n+$/, ''), after = text.slice(b + NOTE_END.length).replace(/^\n+/, '');
  if (!before) return after;
  return after ? `${before}\n\n${after}` : `${before}\n`;
};

export function codexInstructed(): boolean {
  try { return fs.readFileSync(codexInstructionsFile(), 'utf8').includes(CODEX_NOTE); } catch { return false; }
}

/** Add (or take out) the block; returns whether the file changed. A file left empty by taking it out is removed. */
export function instructCodex(on: boolean): boolean {
  const file = codexInstructionsFile();
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { if (!on) return false; }
  const rest = withoutNote(text);
  const next = on ? (rest.trim() ? rest.replace(/\s*$/, '\n\n') : '') + CODEX_NOTE : rest;
  if (next === text) return false;
  if (!next.trim()) { fs.rmSync(file, { force: true }); return true; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next);
  return true;
}
