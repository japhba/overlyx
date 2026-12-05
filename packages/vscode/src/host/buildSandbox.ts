/**
 * The build sandbox. latexmk for a document of a synced project — a clone of an OverLyX project:
 * what collaborators write arrives here by itself, and what the build writes beside the document
 * goes back to the server — runs where it reads the project, the TeX installation and the user's
 * own TeX and font folders, writes only the project and TeX's caches, and reaches no network.
 * Without it a project's latexmkrc (Perl) ran with the user's rights, and TeX (openin_any = a) could
 * put any file the user can read — ~/.ssh — into the PDF next to the document, which the sync uploads.
 *
 * macOS: sandbox-exec (Seatbelt) with a profile — everything as usual, but no network, no reading
 * the contents of anything under /Users or /Volumes outside the allowed folders (metadata stays
 * readable: path walks and getcwd need it), no writing outside the writable ones. Linux: bubblewrap
 * with an allow-list — the system folders read-only, a private /tmp, the home folder absent but for
 * the allowed folders, no network, a pid namespace of its own. Elsewhere (Windows, Linux without
 * bwrap) builds run as before; extension.ts says so once.
 *
 * The allowed folders: the TeX installation's (kpsewhich: TEXMFHOME and TEXMFCONFIG read, TEXMFVAR
 * and TEXMFCACHE written — luaotfload's cache, generated fonts), the folders of TEXINPUTS / BIBINPUTS
 * / BSTINPUTS (the user's own setup), fonts, ~/.latexmkrc, tools installed in the home folder
 * (latexmk, perl, the engines, biber, pygmentize) and `overlyx.build.sandboxAllowRead`. Both build
 * settings are machine-scoped: a project's .vscode/settings.json, synced like any file, cannot widen
 * them. A build that failed on a file the sandbox hid (`blocked`) makes extension.ts offer to allow it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

export type SandboxMode = 'syncedProjects' | 'always' | 'never';
export type SandboxKind = 'seatbelt' | 'bwrap';

export interface SandboxSpec {
  /** read and written: the project (the clone), and the build's working directory when that is elsewhere */
  writable: string[];
  /** read too: what the user allowed, the build's inputs elsewhere (a markdown document's folder) */
  readable: string[];
}
/**
 * `git`: the git directories (.git) of the written folders — read, never written. Written, a build
 * left a hook or `core.fsmonitor = <command>` in the clone's .git/config, which the next git command
 * outside the sandbox ran with the user's rights (VS Code's git runs `git status` all the time; the
 * sync runs git every round) — the whole sandbox undone by one line of a latexmkrc (5 Dec 2026).
 */
export interface Folders { read: string[]; write: string[]; git?: string[] }
export interface WrappedCommand { command: string; args: string[]; env: Record<string, string> }

export interface Sandbox {
  kind: SandboxKind;
  /** the command line that runs `command args` in the sandbox, and the environment it needs */
  wrap(command: string, args: string[], cwd: string): WrappedCommand;
  /** whether the build could read this (real) path */
  readable(file: string): boolean;
  /** files a build's log says it could not find that exist outside the sandbox (what it hid) */
  blocked(output: string, cwd: string): string[];
}

const real = (p: string): string | null => { try { return fs.realpathSync(p); } catch { return null; } };
export const expandHome = (p: string): string => p === '~' ? os.homedir() : p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;
export const tildify = (p: string): string => { const h = os.homedir(); return p === h ? '~' : p.startsWith(h + path.sep) ? '~' + p.slice(h.length) : p; };
export const within = (p: string, dir: string): boolean => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/** the executable `cmd` names: as given when it has a slash, else the first on PATH */
export function which(cmd: string): string | null {
  if (cmd.includes('/')) return fs.existsSync(cmd) ? path.resolve(cmd) : null;
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, cmd);
    try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch { /* next */ }
  }
  return null;
}

let kindCache: SandboxKind | null | undefined;
/** the sandbox this computer has: Seatbelt on macOS, bubblewrap on Linux when installed and allowed to make namespaces */
export function sandboxKind(): SandboxKind | null {
  if (kindCache !== undefined) return kindCache;
  kindCache = null;
  if (process.platform === 'darwin') kindCache = fs.existsSync('/usr/bin/sandbox-exec') ? 'seatbelt' : null;
  else if (process.platform === 'linux') {
    // as a build uses it (bwrapArgs: its own /proc and /dev): where bwrap starts but may not mount them — a container — every build failed
    try { execFileSync('bwrap', ['--ro-bind', '/', '/', '--proc', '/proc', '--dev', '/dev', '--unshare-all', '--die-with-parent', 'true'], { timeout: 5000, stdio: 'ignore' }); kindCache = 'bwrap'; } catch { /* none, or no user namespaces */ }
  }
  return kindCache;
}

/** the paths of a kpathsea value: `{a,b}`, `a:b`, `!!a`, `a//` */
function kpsePaths(value: string): string[] {
  return value.split(/[{},;:]/).map(s => s.trim().replace(/^!!/, '').replace(/\/+$/, '')).filter(s => s.startsWith('/') || s.startsWith('~')).map(expandHome);
}

const texCache = new Map<string, Folders>();
/**
 * Where the user's TeX reads and writes besides its installation (which is a system folder, or one
 * of these when it is installed in the home folder): asked of kpsewhich once per latexmk.
 */
export function texFolders(latexmk: string): Folders {
  const hit = texCache.get(latexmk);
  if (hit) return hit;
  const home = os.homedir();
  const read: string[] = [], write: string[] = [];
  const at = which(latexmk);
  const beside = at ? path.join(path.dirname(at), 'kpsewhich') : '';
  const kpse = beside && fs.existsSync(beside) ? beside : 'kpsewhich';
  const value = (name: string): string[] => { try { return kpsePaths(execFileSync(kpse, [`-var-value=${name}`], { encoding: 'utf8', timeout: 5000 }).trim()); } catch { return []; } };
  for (const v of ['TEXMFHOME', 'TEXMFCONFIG', 'TEXMFROOT', 'SELFAUTOPARENT', 'TEXMFDIST', 'TEXMFLOCAL', 'TEXMFSYSCONFIG', 'TEXMFSYSVAR', 'TEXMFMAIN']) read.push(...value(v));
  // caches TeX writes: only the user's own (the system's are root's to write)
  for (const v of ['TEXMFVAR', 'TEXMFCACHE']) for (const p of value(v)) if (within(p, home)) write.push(p);
  // tools installed in the home folder (TeX Live, perlbrew, a Python environment for minted): their installation
  for (const tool of [latexmk, 'perl', 'pdflatex', 'xelatex', 'lualatex', 'biber', 'bibtex', 'makeindex', 'kpsewhich', 'pygmentize']) {
    const w = which(tool);
    if (!w) continue;
    for (const p of [w, real(w)]) if (p && within(p, home)) read.push(path.dirname(path.dirname(p)));
  }
  // the user's own setup: search paths in the environment, latexmkrc, fonts
  for (const v of ['TEXINPUTS', 'BIBINPUTS', 'BSTINPUTS']) read.push(...(process.env[v] ?? '').split(path.delimiter).map(s => s.replace(/\/+$/, '')).filter(s => s.startsWith('/') || s.startsWith('~')).map(expandHome));
  const xdg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  read.push(path.join(home, '.latexmkrc'), path.join(xdg, 'latexmk'), path.join(home, '.fonts'), path.join(home, '.local', 'share', 'fonts'), path.join(xdg, 'fontconfig'), path.join(home, 'Library', 'Fonts'));
  write.push(path.join(home, '.cache', 'fontconfig'));
  // never the home folder itself or what holds it (SELFAUTOPARENT is / on Debian)
  const keep = (p: string) => path.isAbsolute(p) && !within(home, p);
  const out = { read: [...new Set(read.filter(keep))], write: [...new Set(write.filter(keep))] };
  texCache.set(latexmk, out);
  return out;
}

/**
 * A private, lasting temporary folder for the builds of one project (biber unpacks itself there
 * once). One for all projects let one project's build leave a file — biber's unpacked code — that
 * another project's build ran, or picked up what that one left: their files could cross over.
 */
function buildTmp(project: string): string {
  const dir = path.join(os.tmpdir(), `overlyx-build-${typeof process.getuid === 'function' ? process.getuid() : 'user'}`, crypto.createHash('sha256').update(project).digest('hex').slice(0, 16));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** existing paths, real, without the ones inside another of the same list */
function tidy(paths: string[]): string[] {
  const out = [...new Set(paths.map(p => real(p)).filter((p): p is string => !!p))].sort((a, b) => a.length - b.length);
  return out.filter((p, i) => !out.slice(0, i).some(q => within(p, q)));
}

/** the folders of a build: TeX's, the user's, the project's — existing, real, the written ones made first; `tmp`: the project's temporary folder */
export function sandboxFolders(spec: SandboxSpec, tex: Folders, tmp: string): Folders {
  for (const p of [...tex.write, ...spec.writable]) { try { fs.mkdirSync(p, { recursive: true }); } catch { /* left out */ } }
  const write = tidy([...spec.writable, ...tex.write, tmp]);
  const read = tidy([...spec.readable, ...tex.read]).filter(p => !write.some(w => within(p, w)));
  // (a .git file — a submodule's, a worktree's — too: rewritten, it points git at a directory the build made)
  const git = [...new Set(spec.writable.map(w => real(path.join(w, '.git'))).filter((p): p is string => !!p && write.some(w => within(p, w))))];
  return { read, write, git };
}

/**
 * Rules proposed for the macOS profile, NOT shipped. An allow-default Seatbelt profile leaves ways
 * out that are neither files nor the network: LaunchServices starts what `open` names (a .command,
 * an .app) outside the sandbox, AppleEvents make other applications act, launchd runs a submitted
 * job, cfprefsd writes preferences on the build's behalf, the pasteboard hands over the clipboard
 * (which the PDF could carry to the server), and a new nested `.git` is a repository VS Code's git
 * opens (review of 5 Dec 2026, findings 5 and 7). None was ever run on a Mac:
 * scripts/check-mac-sandbox.mts runs every probe and build under the shipped profile and with each
 * candidate on its own, and a candidate moves into seatbeltProfile's fixed lines only after a Mac
 * run shows that it stops its escape and breaks no build. All are denials after `(allow default)`:
 * in SBPL the last matching rule decides, so they hold whatever the lines above them allow.
 */
export const SEATBELT_CANDIDATES: Record<string, { rules: readonly string[]; why: string }> = {
  launchservices: {
    rules: ['(deny mach-lookup (global-name-regex #"^com\\.apple\\.coreservices\\.launch") (global-name-regex #"^com\\.apple\\.lsd\\.") (global-name "com.apple.coreservices.quarantine-resolver"))'],
    why: 'open(1) / NSWorkspace: launchservicesd, lsd, the quarantine resolver — what they start runs outside the sandbox',
  },
  appleevents: { rules: ['(deny appleevent-send)'], why: 'osascript and AppleEvents: another application acts for the build' },
  jobs: { rules: ['(deny job-creation)'], why: 'launchctl submit / load: launchd runs the job outside the sandbox' },
  prefs: { rules: ['(deny user-preference-write)'], why: 'defaults write: cfprefsd writes ~/Library/Preferences for the build' },
  pasteboard: { rules: ['(deny mach-lookup (global-name-regex #"^com\\.apple\\.pasteboard\\."))'], why: 'pbpaste: the clipboard could go into the PDF, which is synced' },
  'nested-git': { rules: ['(deny file-write* (regex #"/\\.git(/|$)"))'], why: 'a new sub/.git: a repository VS Code\'s git opens, with a config whose fsmonitor it runs' },
};

/**
 * The Seatbelt profile (paths as parameters: no quoting of names in the profile). `extra`: rules
 * appended — candidates being tried (scripts/check-mac-sandbox.mts); builds pass none.
 */
export function seatbeltProfile(f: Folders, extra: readonly string[] = []): { profile: string; params: string[] } {
  const params: string[] = [];
  const refs = (list: string[], prefix: string) => list.map((p, i) => { params.push(`-D${prefix}${i}=${p}`); return `(subpath (param "${prefix}${i}"))`; }).join(' ');
  const w = refs(f.write, 'W'), r = refs(f.read, 'R'), g = refs(f.git ?? [], 'G');
  const profile = [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    `(deny file-read-data (require-all (require-any (subpath "/Users") (subpath "/Volumes")) (require-not (require-any ${r} ${w}))))`,
    `(deny file-write* (require-not (require-any (subpath "/dev") ${w})))`,
    ...(g ? [`(deny file-write* (require-any ${g}))`] : []),
    ...extra,
  ].join('\n');
  return { profile, params };
}

const SYSTEM_RO = ['/usr', '/etc', '/opt', '/nix', '/gnu', '/snap', '/var/lib', '/run/current-system'];
const SYSTEM_LINKS = ['/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32'];

/** bubblewrap's arguments up to the command: the system read-only, a private /tmp, the folders */
export function bwrapArgs(f: Folders, cwd: string, tmp: string): string[] {
  const args = ['--die-with-parent', '--unshare-all', '--proc', '/proc', '--dev', '/dev'];
  for (const r of SYSTEM_RO) if (fs.existsSync(r)) args.push('--ro-bind', r, r);
  for (const r of SYSTEM_LINKS) {
    let st: fs.Stats;
    try { st = fs.lstatSync(r); } catch { continue; }
    if (st.isSymbolicLink()) args.push('--symlink', fs.readlinkSync(r), r);
    else if (st.isDirectory()) args.push('--ro-bind', r, r);
  }
  args.push('--bind', tmp, '/tmp');
  // parents first: a written folder inside a read one stays writable
  const all = [...f.read.map(p => ({ p, w: false })), ...f.write.filter(p => p !== tmp).map(p => ({ p, w: true }))].sort((a, b) => a.p.length - b.p.length);
  for (const { p, w } of all) args.push(w ? '--bind' : '--ro-bind', p, p);
  for (const g of f.git ?? []) args.push('--ro-bind', g, g);   // (over the written folder it is in)
  args.push('--setenv', 'TMPDIR', '/tmp', '--chdir', cwd);
  return args;
}

/** what the log says was not found: LaTeX, TeX, pdfTeX, BibTeX, biber */
const MISSING = [
  /File `([^']+)' not found/g,
  /I can't find file `([^']+)'/g,
  /cannot find image file '([^']+)'/g,
  /I couldn't open (?:database |style |auxiliary )?file (\S+)/g,
  /Cannot find '([^']+)'/g,
  /[Dd]ata source '([^']+)' not found/g,
];
const EXTS = ['.tex', '.bib', '.sty', '.cls', '.bst', '.pdf', '.png', '.jpg', '.jpeg', '.eps', '.svg'];

/** files named in `output` as missing that exist here but not for the build */
export function hiddenFiles(output: string, cwd: string, readable: (p: string) => boolean): string[] {
  const found = new Set<string>();
  for (const re of MISSING) for (const m of output.matchAll(re)) {
    const name = expandHome(m[1].trim().replace(/[.!]+$/, ''));
    if (!name || (!name.includes('/') && !path.isAbsolute(name))) continue;   // a bare name: searched in the allowed folders
    const abs = path.resolve(cwd, name);
    for (const cand of [abs, ...(path.extname(abs) ? [] : EXTS.map(e => abs + e))]) {
      const r = real(cand);
      if (r && fs.statSync(r).isFile() && !readable(r)) { found.add(r); break; }
    }
  }
  return [...found].slice(0, 8);
}

/** The sandbox for one build, or null when this computer has none (`seatbeltExtra`: seatbeltProfile's). */
export function makeSandbox(spec: SandboxSpec, latexmk: string, kind: SandboxKind | null = sandboxKind(), seatbeltExtra: readonly string[] = []): Sandbox | null {
  if (!kind) return null;
  const tmp = real(buildTmp(spec.writable[0] ?? ''))!;
  const f = sandboxFolders(spec, texFolders(latexmk), tmp);
  const readable = kind === 'seatbelt'
    ? (p: string) => !(within(p, '/Users') || within(p, '/Volumes')) || [...f.read, ...f.write].some(d => within(p, d))
    : (p: string) => [...SYSTEM_RO, ...SYSTEM_LINKS].some(d => within(p, d)) || [...f.read, ...f.write.filter(w => w !== tmp)].some(d => within(p, d));
  return {
    kind,
    readable,
    blocked: (output, cwd) => hiddenFiles(output, cwd, readable),
    wrap(command, args, cwd): WrappedCommand {
      if (kind === 'seatbelt') {
        const { profile, params } = seatbeltProfile(f, seatbeltExtra);
        return { command: '/usr/bin/sandbox-exec', args: ['-p', profile, ...params, '--', command, ...args], env: { TMPDIR: tmp } };
      }
      return { command: 'bwrap', args: [...bwrapArgs(f, cwd, tmp), '--', command, ...args], env: {} };
    },
  };
}
