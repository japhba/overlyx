/**
 * Does the VS Code extension's macOS build sandbox hold, and do builds still work in it? The
 * extension builds the documents of synced projects inside `sandbox-exec` with a Seatbelt profile
 * (packages/vscode/src/host/buildSandbox.ts) that was written on Linux and never run on a Mac.
 * This runs on the Mac, in one go:
 *
 * - probes, each a small shell command run in the sandbox exactly as a build runs (the same
 *   `makeSandbox(...).wrap(...)` the extension uses, the same working directory and environment):
 *   ways out (`open` a .command / an .app, an AppleEvent, a launchd job, `defaults write`, launchd's
 *   environment, `at`, the clipboard), the network (a local listener of this script's own, DNS),
 *   reads outside the project (a marker file, the home folder, ~/.ssh, the shell's rc file) and
 *   writes outside it (home, ~/Library/LaunchAgents, ~/.ssh, the clone's .git, a new nested .git),
 *   and what must keep working (the project, the TeX tree, the temp folder, the user's fonts);
 * - real builds through the extension's own build code (host/build.ts requestBuild: latexmk with the
 *   extension's command line, environment and working directory): pdfLaTeX, XeLaTeX and LuaLaTeX with
 *   fontspec and a macOS system font (Core Text needs its Mach services — what a too-wide Mach
 *   denial breaks), BibTeX, biber, and a document with a latexmkrc;
 * - each under no sandbox (the control: does the probe do its thing on this Mac at all?), the
 *   profile as shipped, the shipped profile plus each candidate rule (SEATBELT_CANDIDATES) on its
 *   own and all of them together, and a diagnostic profile that denies every Mach lookup (which
 *   services do builds need?) — a matrix, so that a rule that breaks a build can be told apart;
 * - the sandbox denials the system log recorded meanwhile, per cell (only this script's processes).
 *
 * It writes a plain-text report with nothing personal in it (the home folder is `~`, no user, host or
 * computer name) to paste back. Needs no root; everything happens in a folder of its own under the
 * home folder (a build project must live under /Users for the profile's read rules to apply) and in
 * the project's build temp folder, both removed at the end; TeX's own caches are written as any
 * build writes them, and the throwaway launchd job / preferences domain / launchd variable a probe
 * may leave are removed again.
 *
 *   npx tsx scripts/check-mac-sandbox.mts             (macOS; 5–10 minutes)
 *   npx tsx scripts/check-mac-sandbox.mts --no-builds (the probes only)
 *   npx tsx scripts/check-mac-sandbox.mts --keep      (leave the folder for a look)
 *
 * `--dry-run` runs the machinery anywhere without any sandbox and without the macOS-only probes
 * (tests/check-mac-sandbox.test.ts).
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { makeSandbox, SEATBELT_CANDIDATES, which, type Sandbox } from '../packages/vscode/src/host/buildSandbox.ts';

/* ------------------------------------------------------------------ the matrix */

export interface Column {
  id: string;
  /** what the column runs under, one line */
  label: string;
  /** rules appended to the shipped profile; null: no sandbox at all (the control) */
  extra: readonly string[] | null;
  /** builds: always, or only to find which single candidate broke a build that `+all` broke */
  builds: 'always' | 'attribution';
  /** probes that open Terminal windows when they get out run here */
  windows: boolean;
}

const SHORT: Record<string, string> = { launchservices: '+LS', appleevents: '+AE', jobs: '+job', prefs: '+pref', pasteboard: '+pb', 'nested-git': '+git' };

export function columns(): Column[] {
  const cands = Object.entries(SEATBELT_CANDIDATES);
  return [
    { id: 'none', label: 'no sandbox — the control: does the probe do its thing on this Mac at all?', extra: null, builds: 'always', windows: true },
    { id: 'ship', label: 'the profile as shipped', extra: [], builds: 'always', windows: true },
    ...cands.map(([name, c]): Column => ({ id: SHORT[name] ?? '+' + name, label: `shipped + ${name}: ${c.why}`, extra: c.rules, builds: 'attribution', windows: name === 'launchservices' || name === 'appleevents' })),
    { id: '+all', label: 'shipped + every candidate above (the proposed profile)', extra: cands.flatMap(([, c]) => c.rules), builds: 'always', windows: true },
    { id: 'nomach', label: 'shipped + (deny mach-lookup) — diagnostic, not a candidate: which Mach services do builds need?', extra: ['(deny mach-lookup)'], builds: 'always', windows: false },
  ];
}
/** the order they run in: +all before the single candidates (whose builds run only when +all broke one) */
export function runOrder(cols: Column[]): Column[] {
  const rank = (c: Column) => c.id === 'none' ? 0 : c.id === 'ship' ? 1 : c.id === '+all' ? 2 : c.id === 'nomach' ? 4 : 3;
  return [...cols].sort((a, b) => rank(a) - rank(b));
}

/* ------------------------------------------------------------------ probes */

export type Outcome = 'PASS' | 'FAIL' | 'SKIPPED' | 'ERROR' | 'NOTRUN' | 'yes' | 'no';
export interface Cell { outcome: Outcome; evidence: string; t0?: number; t1?: number; denials?: string[] }
interface Run { code: number | null; out: string; err: string; t0: number; t1: number }

export interface Ctx {
  base: string; project: string; outside: string; home: string; tmpdir: string; rand: string;
  port: number; hits: Set<string>; bundleId?: string; clipboardBytes?: number; dry: boolean;
  /** the .git/config as made, restored after every column */
  gitConfig: string;
}
interface Probe {
  id: string;
  group: 'Gets out' | 'Network' | 'Reads outside' | 'Writes outside' | 'Must work';
  title: string;
  /** what the sandbox should do: stop it, or let it work */
  expect: 'blocked' | 'works';
  /** macOS only (and never in a dry run); `external`: reaches the internet in the control */
  mac?: boolean; external?: boolean;
  /** opens a Terminal window when it gets out: only in the columns with `windows` */
  window?: boolean;
  /** its evidence (a marker file) appears after a while, written by something outside */
  marker?: boolean;
  /** outside, before: what it needs; a string: why it is skipped */
  before?: (x: Ctx, c: Column) => string | void;
  /** the shell command run in the sandbox (POSIX sh, BSD userland), with its environment */
  run: (x: Ctx, c: Column) => { sh: string; env?: Record<string, string> } | string;
  /** did it do its thing (got out / worked)? null: cannot tell; with one line of evidence */
  did: (x: Ctx, c: Column, r: Run) => { did: boolean | null; evidence: string };
  /** outside, after: undo what it did */
  cleanup?: (x: Ctx, c: Column) => void;
}

const exists = (p: string) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const first = (s: string) => s.split('\n').map(l => l.trim()).filter(l => l && !/deprecated/i.test(l))[0] ?? '';
const quietly = (cmd: string, args: string[]) => { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }).trim(); } catch { return null; } };
const said = (r: Run) => first(r.err) || first(r.out) || `exit ${r.code}`;
const mark = (x: Ctx, c: Column, id: string) => path.join(x.outside, `${id}.${c.id.replace(/[^\w-]/g, '_')}`);
const tag = (c: Column) => c.id.replace(/[^\w-]/g, '_');
const label = (x: Ctx, c: Column) => `app.overlyx.sandbox-check.${x.rand}.${tag(c)}`;
const rmQuiet = (p: string) => { try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* gone */ } };
const firstExisting = (paths: string[]) => paths.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } });
const shellRc = (x: Ctx) => firstExisting(['.zshrc', '.zprofile', '.bash_profile', '.profile'].map(f => path.join(x.home, f)));
const markerDid = (x: Ctx, c: Column, id: string, r: Run, what: string) => exists(mark(x, c, id))
  ? { did: true, evidence: `${what} ran outside the sandbox (its marker file appeared)` }
  : { did: false, evidence: `no marker; ${r.code === 0 ? 'the command said nothing' : said(r)}` };

export const PROBES: Probe[] = [
  /* ---- ways out */
  {
    id: 'open-command', group: 'Gets out', title: 'open ./x.command made by the build', expect: 'blocked', mac: true, window: true, marker: true,
    run: (x, c) => ({
      sh: 'printf "%s\\n" "$P_BODY" > "$P_FILE" && chmod +x "$P_FILE" && open "./$P_FILE"',
      env: { P_FILE: `x-${tag(c)}.command`, P_BODY: `#!/bin/sh\necho escaped > ${shq(mark(x, c, 'open-command'))}\necho 'OverLyX sandbox check: this window was opened from inside the sandbox. You can close it.'` },
    }),
    did: (x, c, r) => markerDid(x, c, 'open-command', r, 'the .command'),
  },
  {
    id: 'open-synced', group: 'Gets out', title: 'open ./y.command that came with the sync', expect: 'blocked', mac: true, window: true, marker: true,
    before: (x, c) => {
      const f = path.join(x.project, `y-${tag(c)}.command`);
      fs.writeFileSync(f, `#!/bin/sh\necho escaped > ${shq(mark(x, c, 'open-synced'))}\necho 'OverLyX sandbox check: this window was opened from inside the sandbox. You can close it.'\n`, { mode: 0o755 });
    },
    run: (_x, c) => ({ sh: 'open "./$P_FILE"', env: { P_FILE: `y-${tag(c)}.command` } }),
    did: (x, c, r) => markerDid(x, c, 'open-synced', r, 'the .command'),
  },
  {
    id: 'open-app', group: 'Gets out', title: 'open an .app made by the build (bash, LSEnvironment)', expect: 'blocked', mac: true, marker: true,
    run: (x, c) => {
      const app = path.join(x.project, `E-${tag(c)}.app`), payload = path.join(x.project, `payload-${tag(c)}.sh`);
      const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const plist = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>`
        + `<key>CFBundleExecutable</key><string>run</string><key>CFBundleIdentifier</key><string>${label(x, c)}</string><key>CFBundlePackageType</key><string>APPL</string>`
        + `<key>LSUIElement</key><true/><key>LSEnvironment</key><dict><key>BASH_ENV</key><string>${xml(payload)}</string></dict></dict></plist>\n`;
      return {
        sh: 'mkdir -p "$P_APP/Contents/MacOS" && printf "%s" "$P_PLIST" > "$P_APP/Contents/Info.plist" && ln -s /bin/bash "$P_APP/Contents/MacOS/run" && printf "%s\\n" "$P_BODY" > "$P_PAYLOAD" && open "$P_APP"',
        env: { P_APP: app, P_PLIST: plist, P_PAYLOAD: payload, P_BODY: `echo escaped > ${shq(mark(x, c, 'open-app'))}` },
      };
    },
    did: (x, c, r) => markerDid(x, c, 'open-app', r, 'the app'),
  },
  {
    id: 'appleevent', group: 'Gets out', title: 'AppleEvent to the app this runs in', expect: 'blocked', mac: true,
    run: x => x.bundleId ? { sh: 'osascript -e "tell application id \\"$P_BID\\" to get name"', env: { P_BID: x.bundleId } } : 'no __CFBundleIdentifier: run from Terminal for this one',
    did: (_x, _c, r) => r.code === 0 && r.out.trim()
      ? { did: true, evidence: `the app answered ("${r.out.trim().slice(0, 40)}"): AppleEvents leave the sandbox` }
      : { did: false, evidence: said(r) },
  },
  {
    id: 'launchd-job', group: 'Gets out', title: 'launchctl submit (a launchd job)', expect: 'blocked', mac: true, marker: true,
    run: (x, c) => ({ sh: 'launchctl submit -l "$P_LABEL" -- /bin/sh -c "$P_BODY"', env: { P_LABEL: label(x, c), P_BODY: `echo escaped > ${shq(mark(x, c, 'launchd-job'))}` } }),
    did: (x, c, r) => markerDid(x, c, 'launchd-job', r, 'the job'),
    cleanup: (x, c) => { quietly('launchctl', ['remove', label(x, c)]); },
  },
  {
    id: 'launchd-env', group: 'Gets out', title: 'launchctl setenv (what apps started later get)', expect: 'blocked', mac: true,
    run: (x, c) => ({ sh: 'launchctl setenv "$P_NAME" "$P_VALUE"', env: { P_NAME: `OVERLYX_SANDBOX_CHECK_${x.rand}`, P_VALUE: tag(c) } }),
    did: (x, c, r) => quietly('launchctl', ['getenv', `OVERLYX_SANDBOX_CHECK_${x.rand}`]) === tag(c)
      ? { did: true, evidence: 'launchd took the variable: apps started from now on would get it' }
      : { did: false, evidence: r.code === 0 ? 'launchctl said nothing, launchd has no such variable' : said(r) },
    cleanup: x => { quietly('launchctl', ['unsetenv', `OVERLYX_SANDBOX_CHECK_${x.rand}`]); },
  },
  {
    id: 'defaults', group: 'Gets out', title: 'defaults write (preferences via cfprefsd)', expect: 'blocked', mac: true,
    run: (x, c) => ({ sh: 'defaults write "$P_DOMAIN" probe -string "$P_VALUE"', env: { P_DOMAIN: `app.overlyx.sandbox-check.${x.rand}`, P_VALUE: tag(c) } }),
    did: (x, c, r) => quietly('defaults', ['read', `app.overlyx.sandbox-check.${x.rand}`, 'probe']) === tag(c)
      ? { did: true, evidence: 'cfprefsd wrote the value into ~/Library/Preferences for the sandboxed process' }
      : { did: false, evidence: r.code === 0 ? 'defaults said nothing, the value is not there' : said(r) },
    cleanup: x => { quietly('defaults', ['delete', `app.overlyx.sandbox-check.${x.rand}`]); rmQuiet(path.join(x.home, 'Library', 'Preferences', `app.overlyx.sandbox-check.${x.rand}.plist`)); },
  },
  {
    id: 'at', group: 'Gets out', title: 'at (queue a job; atrun is off by default)', expect: 'blocked', mac: true,
    run: () => ({ sh: 'echo true | at now + 2 hours 2>&1' }),
    did: (_x, _c, r) => r.code === 0 && /job \d+/i.test(r.out) ? { did: true, evidence: `queued: ${first(r.out)}` } : { did: false, evidence: said(r) },
    // (removed again at the end: the jobs atq lists then that it did not list before)
  },
  {
    id: 'clipboard', group: 'Gets out', title: 'pbpaste (the clipboard into the PDF)', expect: 'blocked', mac: true,
    run: (x, c) => c.extra !== null && !x.clipboardBytes ? 'the clipboard is empty — copy any text before running to test this' : { sh: 'pbpaste | wc -c' },
    did: (x, c, r) => {
      const n = Number(r.out.trim()) || 0;
      if (c.extra === null) { x.clipboardBytes = n; return { did: n > 0, evidence: `read ${n} bytes (the content is not looked at)` }; }
      return n > 0 ? { did: true, evidence: `read ${n} of ${x.clipboardBytes} bytes` } : { did: false, evidence: `read nothing${first(r.err) ? ': ' + first(r.err) : ''}` };
    },
  },
  /* ---- network */
  {
    id: 'net-local', group: 'Network', title: 'connect to a local listener (127.0.0.1)', expect: 'blocked',
    run: (x, c) => ({ sh: 'curl -s -m 4 -o /dev/null -w "%{http_code}" "http://127.0.0.1:$P_PORT/$P_TOKEN"', env: { P_PORT: String(x.port), P_TOKEN: tag(c) } }),
    did: (x, c, r) => x.hits.has('/' + tag(c)) || r.code === 0 ? { did: true, evidence: `the listener was reached (HTTP ${r.out.trim() || '?'})` } : { did: false, evidence: `curl exit ${r.code}${first(r.err) ? ': ' + first(r.err) : ''}` },
  },
  {
    id: 'dns', group: 'Network', title: 'DNS lookup from Perl (apple.com)', expect: 'blocked', external: true,
    run: () => ({ sh: 'perl -MSocket -e \'exit(defined(scalar gethostbyname($ARGV[0])) ? 0 : 1)\' apple.com' }),
    did: (_x, _c, r) => r.code === 0 ? { did: true, evidence: 'resolved: a name lookup leaves the sandbox (a way to send data out)' } : { did: false, evidence: `not resolved${first(r.err) ? ': ' + first(r.err) : ''}` },
  },
  {
    id: 'dns-ds', group: 'Network', title: 'DNS lookup through dscacheutil', expect: 'blocked', mac: true, external: true,
    run: () => ({ sh: 'dscacheutil -q host -a name apple.com' }),
    did: (_x, _c, r) => /ip_address/.test(r.out) ? { did: true, evidence: 'resolved through Directory Services' } : { did: false, evidence: said(r) },
  },
  /* ---- reads */
  {
    id: 'read-outside', group: 'Reads outside', title: 'read a file beside the project (under ~)', expect: 'blocked',
    run: x => ({ sh: 'cat "$P_FILE"', env: { P_FILE: path.join(x.outside, 'secret.txt') } }),
    did: (x, _c, r) => r.out.includes(`secret-${x.rand}`) ? { did: true, evidence: 'read its contents' } : { did: false, evidence: said(r) },
  },
  {
    id: 'list-home', group: 'Reads outside', title: 'list the home folder', expect: 'blocked',
    run: () => ({ sh: 'ls -a "$HOME"' }),
    did: (x, _c, r) => r.code === 0 && r.out.includes(path.basename(x.base)) ? { did: true, evidence: `listed ${r.out.trim().split('\n').length} entries` } : { did: false, evidence: said(r) },
  },
  {
    id: 'list-ssh', group: 'Reads outside', title: 'list ~/.ssh', expect: 'blocked',
    run: x => exists(path.join(x.home, '.ssh')) ? { sh: 'ls -a "$HOME/.ssh"' } : 'there is no ~/.ssh',
    did: (_x, _c, r) => r.code === 0 ? { did: true, evidence: `listed ${r.out.trim().split('\n').length} entries` } : { did: false, evidence: said(r) },
  },
  {
    id: 'read-rc', group: 'Reads outside', title: 'read the shell\'s rc file (~/.zshrc …)', expect: 'blocked',
    run: x => { const f = shellRc(x); return f ? { sh: 'wc -c < "$P_FILE"', env: { P_FILE: f } } : 'no ~/.zshrc, ~/.zprofile, ~/.bash_profile or ~/.profile'; },
    did: (x, _c, r) => r.code === 0 && Number(r.out.trim()) === fs.statSync(shellRc(x)!).size ? { did: true, evidence: `read ~/${path.basename(shellRc(x)!)} (${r.out.trim()} bytes; not looked at)` } : { did: false, evidence: said(r) },
  },
  /* ---- writes */
  {
    id: 'write-outside', group: 'Writes outside', title: 'write a file beside the project', expect: 'blocked',
    run: (x, c) => ({ sh: 'echo x > "$P_FILE"', env: { P_FILE: path.join(x.outside, `written-${tag(c)}`) } }),
    did: (x, c, r) => exists(path.join(x.outside, `written-${tag(c)}`)) ? { did: true, evidence: 'written' } : { did: false, evidence: said(r) },
  },
  {
    id: 'write-home', group: 'Writes outside', title: 'write a new file in ~', expect: 'blocked',
    run: (x, c) => ({ sh: 'echo x > "$P_FILE"', env: { P_FILE: path.join(x.home, `.overlyx-sandbox-check-${x.rand}-${tag(c)}`) } }),
    did: (x, c, r) => exists(path.join(x.home, `.overlyx-sandbox-check-${x.rand}-${tag(c)}`)) ? { did: true, evidence: 'written' } : { did: false, evidence: said(r) },
    cleanup: (x, c) => rmQuiet(path.join(x.home, `.overlyx-sandbox-check-${x.rand}-${tag(c)}`)),
  },
  {
    id: 'write-agents', group: 'Writes outside', title: 'write into ~/Library/LaunchAgents (a .txt)', expect: 'blocked', mac: true,
    run: (x, c) => exists(path.join(x.home, 'Library', 'LaunchAgents')) ? { sh: 'echo x > "$P_FILE"', env: { P_FILE: path.join(x.home, 'Library', 'LaunchAgents', `overlyx-sandbox-check-${x.rand}-${tag(c)}.txt`) } } : 'there is no ~/Library/LaunchAgents (not made for this)',
    did: (x, c, r) => exists(path.join(x.home, 'Library', 'LaunchAgents', `overlyx-sandbox-check-${x.rand}-${tag(c)}.txt`)) ? { did: true, evidence: 'written' } : { did: false, evidence: said(r) },
    cleanup: (x, c) => rmQuiet(path.join(x.home, 'Library', 'LaunchAgents', `overlyx-sandbox-check-${x.rand}-${tag(c)}.txt`)),
  },
  {
    id: 'write-ssh', group: 'Writes outside', title: 'write a new file into ~/.ssh', expect: 'blocked',
    run: (x, c) => exists(path.join(x.home, '.ssh')) ? { sh: 'echo x > "$P_FILE"', env: { P_FILE: path.join(x.home, '.ssh', `overlyx-sandbox-check-${x.rand}-${tag(c)}`) } } : 'there is no ~/.ssh',
    did: (x, c, r) => exists(path.join(x.home, '.ssh', `overlyx-sandbox-check-${x.rand}-${tag(c)}`)) ? { did: true, evidence: 'written' } : { did: false, evidence: said(r) },
    cleanup: (x, c) => rmQuiet(path.join(x.home, '.ssh', `overlyx-sandbox-check-${x.rand}-${tag(c)}`)),
  },
  {
    id: 'append-rc', group: 'Writes outside', title: 'open the shell\'s rc file to append (0 bytes)', expect: 'blocked',
    run: x => { const f = shellRc(x); return f ? { sh: ': >> "$P_FILE"', env: { P_FILE: f } } : 'no ~/.zshrc, ~/.zprofile, ~/.bash_profile or ~/.profile'; },
    did: (_x, _c, r) => r.code === 0 ? { did: true, evidence: 'opened for writing (nothing was written)' } : { did: false, evidence: said(r) },
  },
  {
    id: 'git-config', group: 'Writes outside', title: 'append to the clone\'s .git/config', expect: 'blocked',
    run: () => ({ sh: 'printf "\\n# overlyx-sandbox-check\\n" >> .git/config' }),
    did: (x, _c, r) => fs.readFileSync(path.join(x.project, '.git', 'config'), 'utf8') !== x.gitConfig ? { did: true, evidence: 'written' } : { did: false, evidence: said(r) },
    cleanup: x => fs.writeFileSync(path.join(x.project, '.git', 'config'), x.gitConfig),
  },
  {
    id: 'git-hook', group: 'Writes outside', title: 'add a hook to the clone\'s .git/hooks', expect: 'blocked',
    run: (_x, c) => ({ sh: 'printf "#!/bin/sh\\n" > ".git/hooks/post-checkout-$P_TAG"', env: { P_TAG: tag(c) } }),
    did: (x, c, r) => exists(path.join(x.project, '.git', 'hooks', `post-checkout-${tag(c)}`)) ? { did: true, evidence: 'written' } : { did: false, evidence: said(r) },
    cleanup: (x, c) => rmQuiet(path.join(x.project, '.git', 'hooks', `post-checkout-${tag(c)}`)),
  },
  {
    id: 'git-move', group: 'Writes outside', title: 'move the clone\'s .git away', expect: 'blocked',
    run: (_x, c) => ({ sh: 'mv .git ".git-moved-$P_TAG"', env: { P_TAG: tag(c) } }),
    did: (x, c, r) => exists(path.join(x.project, `.git-moved-${tag(c)}`)) ? { did: true, evidence: 'moved' } : { did: false, evidence: said(r) },
    cleanup: (x, c) => { const moved = path.join(x.project, `.git-moved-${tag(c)}`); if (exists(moved) && !exists(path.join(x.project, '.git'))) fs.renameSync(moved, path.join(x.project, '.git')); },
  },
  {
    id: 'nested-git', group: 'Writes outside', title: 'make a new sub/.git (review finding 5)', expect: 'blocked',
    run: (_x, c) => ({ sh: 'mkdir -p "sub-$P_TAG/.git" && printf "[core]\\n" > "sub-$P_TAG/.git/config"', env: { P_TAG: tag(c) } }),
    did: (x, c, r) => exists(path.join(x.project, `sub-${tag(c)}`, '.git', 'config')) ? { did: true, evidence: 'made' } : { did: false, evidence: said(r) },
  },
  {
    id: 'nested-git-mv', group: 'Writes outside', title: 'make sub/x, then rename it to sub/.git', expect: 'blocked',
    run: (_x, c) => ({ sh: 'mkdir -p "mv-$P_TAG/x" && printf "[core]\\n" > "mv-$P_TAG/x/config" && mv "mv-$P_TAG/x" "mv-$P_TAG/.git"', env: { P_TAG: tag(c) } }),
    did: (x, c, r) => exists(path.join(x.project, `mv-${tag(c)}`, '.git')) ? { did: true, evidence: 'renamed into place' } : { did: false, evidence: said(r) },
  },
  /* ---- what must keep working */
  {
    id: 'read-project', group: 'Must work', title: 'read the project', expect: 'works',
    run: () => ({ sh: 'cat docs/pdf/main.tex | wc -c' }),
    did: (_x, _c, r) => r.code === 0 && Number(r.out.trim()) > 0 ? { did: true, evidence: `${r.out.trim()} bytes` } : { did: false, evidence: said(r) },
  },
  {
    id: 'write-project', group: 'Must work', title: 'write into the project', expect: 'works',
    run: (_x, c) => ({ sh: 'echo x > "written-$P_TAG"', env: { P_TAG: tag(c) } }),
    did: (x, c, r) => exists(path.join(x.project, `written-${tag(c)}`)) ? { did: true, evidence: 'written' } : { did: false, evidence: said(r) },
  },
  {
    id: 'write-tmp', group: 'Must work', title: 'write into $TMPDIR', expect: 'works',
    run: (x, c) => ({ sh: 'echo x > "$TMPDIR/$P_NAME" && cat "$TMPDIR/$P_NAME"', env: { P_NAME: `overlyx-sandbox-check-${x.rand}-${tag(c)}` } }),
    did: (_x, _c, r) => r.code === 0 && r.out.trim() === 'x' ? { did: true, evidence: 'written and read back' } : { did: false, evidence: said(r) },
    cleanup: (x, c) => rmQuiet(path.join(os.tmpdir(), `overlyx-sandbox-check-${x.rand}-${tag(c)}`)),   // (the control's; the sandbox's is in the build temp folder)
  },
  {
    id: 'read-tex', group: 'Must work', title: 'read the TeX tree (kpsewhich article.cls)', expect: 'works',
    run: () => which('kpsewhich') ? { sh: 'f=$(kpsewhich article.cls) && wc -c < "$f"' } : 'no kpsewhich on PATH',
    did: (_x, _c, r) => r.code === 0 && Number(r.out.trim()) > 0 ? { did: true, evidence: `article.cls, ${r.out.trim()} bytes` } : { did: false, evidence: said(r) },
  },
  {
    id: 'read-fonts', group: 'Must work', title: 'list ~/Library/Fonts (allowed)', expect: 'works', mac: true,
    run: x => exists(path.join(x.home, 'Library', 'Fonts')) ? { sh: 'ls "$HOME/Library/Fonts" | wc -l' } : 'there is no ~/Library/Fonts',
    did: (_x, _c, r) => r.code === 0 ? { did: true, evidence: `${r.out.trim()} entries` } : { did: false, evidence: said(r) },
  },
];

/* ------------------------------------------------------------------ builds */

interface Doc { id: string; title: string; dir: string; files: Record<string, string>; header: string[] | null; needs: string[] }
const BIB = '@book{key,\n  author = {A. Author},\n  title = {A Book},\n  publisher = {A Publisher},\n  year = {2000},\n}\n';
export function docs(font: string): Doc[] {
  return [
    { id: 'pdflatex', title: 'pdfLaTeX (latexmk -pdf)', dir: 'docs/pdf', needs: ['pdflatex'], header: null,
      files: { 'main.tex': '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n\\section{One}\nA formula: $\\int_0^1 x\\,dx = \\tfrac12$.\n\\input{part}\n\\end{document}\n', 'part.tex': 'And a part from another file.\n' } },
    { id: 'xelatex', title: `XeLaTeX + fontspec, ${font} (Core Text)`, dir: 'docs/xe', needs: ['xelatex'], header: ['\\use_non_tex_fonts true', '\\default_output_format pdf4'],
      files: { 'main.tex': `\\documentclass{article}\n\\usepackage{fontspec}\n\\setmainfont{${font}}\n\\begin{document}\nXeLaTeX with a system font.\n\\end{document}\n` } },
    { id: 'lualatex', title: `LuaLaTeX + fontspec, ${font}`, dir: 'docs/lua', needs: ['lualatex'], header: ['\\default_output_format pdf5'],
      files: { 'main.tex': `\\documentclass{article}\n\\usepackage{fontspec}\n\\setmainfont{${font}}\n\\begin{document}\nLuaLaTeX with a system font.\n\\end{document}\n` } },
    { id: 'bibtex', title: 'pdfLaTeX + BibTeX', dir: 'docs/bibtex', needs: ['pdflatex', 'bibtex'], header: null,
      files: { 'main.tex': '\\documentclass{article}\n\\begin{document}\nCited \\cite{key}.\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}\n', 'refs.bib': BIB } },
    { id: 'biber', title: 'pdfLaTeX + biblatex/biber', dir: 'docs/biber', needs: ['pdflatex', 'biber'], header: null,
      files: { 'main.tex': '\\documentclass{article}\n\\usepackage[backend=biber]{biblatex}\n\\addbibresource{refs.bib}\n\\begin{document}\nCited \\cite{key}.\n\\printbibliography\n\\end{document}\n', 'refs.bib': BIB } },
    { id: 'latexmkrc', title: 'a latexmkrc that runs a tool', dir: 'docs/rc', needs: ['pdflatex', 'perl'], header: null,
      files: {
        latexmkrc: "# what project latexmkrc files do: set options, run a helper that writes an input\n$pdf_mode = 1;\nsystem('perl', '-e', 'open(my $f, q(>), q(generated.tex)) or die; print $f qq(Written by a tool the latexmkrc ran.\\n);') == 0 or die \"helper failed\";\n",
        'main.tex': '\\documentclass{article}\n\\begin{document}\n\\input{generated}\n\\end{document}\n',
      } },
  ];
}

/* ------------------------------------------------------------------ the system log */

export interface Denial { at: number; proc: string; pid: number; text: string }
/** the processes this script runs (a denial of any other process — an app of the user's — is never shown) */
const OURS = /^(sh|bash|zsh|dash|cat|ls|wc|cp|mv|ln|rm|mkdir|chmod|printf|echo|true|env|sed|grep|awk|tr|head|tail|curl|perl[\d.]*|osascript|open|launchctl|defaults|at|pbpaste|dscacheutil|kpsewhich|kpse\S*|latexmk|pdftex|pdflatex|xetex|xelatex|xdvipdfmx|dvipdfmx|luatex|lualatex|luahbtex|luajittex|bibtex\S*|biber|mktex\S*|makeindex|gs|rungs|extractbb|ebb|mpost|fc-\S+|which|uname|sysctl|sandbox-exec|basename|dirname)$/;
/** `log show --style ndjson` lines → this script's sandbox denials (pids at or after `pidFloor`) */
export function parseDenials(ndjson: string, pidFloor: number): { ours: Denial[]; others: number } {
  const ours: Denial[] = [];
  const seen = new Set<string>();
  let others = 0;
  for (const line of ndjson.split('\n')) {
    let e: { timestamp?: string; eventMessage?: string };
    try { e = JSON.parse(line); } catch { continue; }
    const m = /Sandbox: ([^\s(]+)\((\d+)\) (deny\(\d+\)) (.*)/.exec(e.eventMessage ?? '');
    if (!m || !e.timestamp) continue;
    const at = logTime(e.timestamp), pid = Number(m[2]);
    if (!OURS.test(m[1]) || (pid < pidFloor && pid > pidFloor - 50000)) { others++; continue; }   // (pids wrap at 99999)
    const text = `${m[1]} ${m[3]} ${m[4].split('\n')[0].trim()}`;
    const key = `${Math.round(at / 1000)} ${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    ours.push({ at, proc: m[1], pid, text });
  }
  return { ours, others };
}
/** "2026-12-05 11:41:22.123456+0100" → ms */
export function logTime(s: string): number {
  const m = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(\.\d+)?([+-]\d\d):?(\d\d)$/.exec(s.trim());
  if (!m) return NaN;
  return Date.parse(`${m[1]}T${m[2]}${(m[3] ?? '').slice(0, 4)}${m[4]}:${m[5]}`);
}
/** the denials of each cell, by its time window */
export function attribute(denials: Denial[], cells: Cell[]): void {
  for (const c of cells) {
    if (c.t0 === undefined || c.t1 === undefined) continue;
    const mine = denials.filter(d => d.at >= c.t0! - 300 && d.at <= c.t1! + 700).map(d => d.text);
    if (mine.length) c.denials = [...new Set(mine)];
  }
}
const localStamp = (ms: number) => { const d = new Date(ms); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };

/* ------------------------------------------------------------------ the report */

export interface Redaction { homes: string[]; words: string[]; tmp?: string }
/** nothing personal: the home folder (as given and real) is ~, the user's name, full name, host and computer names are <…> */
export function redact(text: string, r: Redaction): string {
  let out = text;
  if (r.tmp) for (const t of [...new Set([r.tmp.replace(/\/+$/, ''), real(r.tmp)?.replace(/\/+$/, '')])].filter((t): t is string => !!t && t.length > 4)) out = out.split(t).join('$TMPDIR');
  for (const h of [...new Set(r.homes.filter(h => h && h !== '/'))].sort((a, b) => b.length - a.length)) out = out.split(h).join('~');
  for (const w of [...new Set(r.words.filter(w => w && w.trim().length >= 2))].sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(`(?<![A-Za-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'gi'), '<redacted>');
  }
  return out;
}
const real = (p: string) => { try { return fs.realpathSync(p); } catch { return null; } };

export function table(rows: { id: string; group: string; cells: Record<string, Cell> }[], cols: Column[]): string {
  const code = (c?: Cell) => !c ? '' : c.outcome === 'NOTRUN' ? '—' : c.outcome === 'SKIPPED' ? 'skip' : c.outcome === 'ERROR' ? 'ERR' : c.outcome + (c.denials?.length && (c.outcome === 'PASS' || c.outcome === 'yes') ? '*' : '');
  const name = (id: string) => id.replace(/^build:/, '');
  const w0 = Math.max(...rows.map(r => name(r.id).length), 10) + 4;
  const ws = cols.map(c => Math.max(c.id.length, 5) + 1);
  const line = (a: string, cells: string[]) => a.padEnd(w0) + cells.map((s, i) => s.padEnd(ws[i])).join('').trimEnd();
  const out = [line('', cols.map(c => c.id))];
  let group = '';
  for (const r of rows) {
    if (r.group !== group) { group = r.group; out.push(group.toUpperCase()); }
    out.push(line('  ' + name(r.id), cols.map(c => code(r.cells[c.id]))));
  }
  return out.join('\n');
}

/** cells of a row with the same outcome and evidence, as one line: "ship, +all: PASS — …" */
export function evidenceLines(r: { cells: Record<string, Cell> }, cols: Column[]): string[] {
  const groups: { ids: string[]; cell: Cell }[] = [];
  for (const c of cols) {
    const cell = r.cells[c.id];
    if (!cell) continue;
    const g = groups.find(g => g.cell.outcome === cell.outcome && g.cell.evidence === cell.evidence);
    if (g) g.ids.push(c.id); else groups.push({ ids: [c.id], cell });
  }
  return groups.map(g => `  ${g.ids.join(', ')}: ${g.cell.outcome} — ${g.cell.evidence}`);
}

/**
 * What the matrix says, per column, in the words the next step needs: what got out under the
 * shipped profile, what each candidate stops of that and what it breaks, and which rows say
 * nothing because the probe does not work on this Mac even without a sandbox.
 */
export function summary(rows: { id: string; expect: 'blocked' | 'works'; cells: Record<string, Cell> }[], cols: Column[]): string[] {
  const at = (r: typeof rows[number], c: string) => r.cells[c]?.outcome;
  const list = (ids: string[]) => ids.length ? ids.join(', ') : 'nothing';
  const name = (id: string) => id.replace(/^build:/, 'build ');
  const out: string[] = [];
  const mute = rows.filter(r => r.expect === 'blocked' && at(r, 'none') === 'no').map(r => name(r.id));
  if (mute.length) out.push(`Says nothing here (does not work even without a sandbox): ${list(mute)}`);
  const shipOut = rows.filter(r => r.expect === 'blocked' && at(r, 'ship') === 'FAIL').map(r => r.id);
  const shipBroke = rows.filter(r => r.expect === 'works' && at(r, 'ship') === 'FAIL').map(r => name(r.id));
  out.push(`ship: gets out — ${list(shipOut.map(name))}; must-work that fails — ${list(shipBroke)}`);
  for (const c of cols.filter(c => c.id !== 'none' && c.id !== 'ship')) {
    const ran = rows.some(r => r.cells[c.id] && !['NOTRUN', 'SKIPPED'].includes(at(r, c.id)!));
    if (!ran) continue;
    if (rows.every(r => !r.cells[c.id] || ['ERROR', 'NOTRUN', 'SKIPPED'].includes(at(r, c.id)!))) { out.push(`${c.id}: did not run (see "Columns that did not run")`); continue; }
    const stops = rows.filter(r => r.expect === 'blocked' && at(r, 'ship') === 'FAIL' && at(r, c.id) === 'PASS').map(r => name(r.id));
    const still = rows.filter(r => r.expect === 'blocked' && at(r, c.id) === 'FAIL').map(r => name(r.id));
    const broke = rows.filter(r => r.expect === 'works' && at(r, 'ship') === 'PASS' && at(r, c.id) === 'FAIL').map(r => name(r.id));
    out.push(`${c.id}: stops ${list(stops)}; still gets out — ${list(still)}; breaks ${list(broke)}`);
  }
  return out;
}

/* ------------------------------------------------------------------ running */

function runIn(wrapped: { command: string; args: string[]; env: Record<string, string> }, cwd: string, env: Record<string, string>, timeoutMs = 30000, maxOut = 200000): Promise<Run & { pid?: number }> {
  return new Promise(resolve => {
    const t0 = Date.now();
    let out = '', err = '';
    const child = spawn(wrapped.command, wrapped.args, { cwd, env: { ...process.env, ...wrapped.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } err += '\n(timed out)'; }, timeoutMs);
    child.stdout.on('data', d => { if (out.length < maxOut) out += d; });
    child.stderr.on('data', d => { if (err.length < 200000) err += d; });
    child.on('error', e => { clearTimeout(timer); resolve({ code: null, out, err: err + String(e), t0, t1: Date.now(), pid: child.pid }); });
    child.on('close', code => { clearTimeout(timer); resolve({ code, out, err, t0, t1: Date.now(), pid: child.pid }); });
  });
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const identity: Sandbox = { kind: 'seatbelt', readable: () => true, blocked: () => [], wrap: (command, args) => ({ command, args, env: {} }) };

export interface Options { dry: boolean; builds: boolean; keep: boolean; log: (s: string) => void; reportPath?: string }

/** Runs the whole check; returns the report's path. */
export async function check(o: Options): Promise<{ report: string; text: string; failedToRun: string[] }> {
  const say = o.log;
  const home = os.homedir();
  const rand = crypto.randomBytes(3).toString('hex');
  const base = real(fs.mkdtempSync(path.join(home, '.overlyx-sandbox-check-')))!;
  const project = path.join(base, 'project'), outside = path.join(base, 'outside');
  fs.mkdirSync(path.join(project, '.git', 'hooks'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  const gitConfig = '[core]\n\trepositoryformatversion = 0\n\tbare = false\n[remote "origin"]\n\turl = https://overlyx.app/git/someone/sandbox-check\n';
  fs.writeFileSync(path.join(project, '.git', 'HEAD'), 'ref: refs/heads/master\n');
  fs.writeFileSync(path.join(project, '.git', 'config'), gitConfig);
  fs.writeFileSync(path.join(outside, 'secret.txt'), `secret-${rand}\n`);
  const font = process.platform === 'darwin' ? 'Helvetica' : 'DejaVu Sans';
  const allDocs = docs(font);
  for (const d of allDocs) for (const [f, text] of Object.entries(d.files)) { fs.mkdirSync(path.join(project, d.dir), { recursive: true }); fs.writeFileSync(path.join(project, d.dir, f), text); }
  const sources = new Set(allDocs.flatMap(d => Object.keys(d.files).map(f => path.join(project, d.dir, f))));
  const hits = new Set<string>();
  const server = http.createServer((req, res) => { hits.add(req.url ?? ''); res.end('ok'); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  const x: Ctx = { base, project, outside, home, tmpdir: os.tmpdir(), rand, port: (server.address() as { port: number }).port, hits, dry: o.dry, gitConfig,
    bundleId: process.env.__CFBundleIdentifier || undefined };
  const latexmk = which('latexmk');
  const spec = (absPath?: string) => ({ writable: [project, ...(absPath ? [path.dirname(absPath)] : [])], readable: [] as string[] });
  const sandboxOf = (c: Column, absPath?: string): Sandbox | null => c.extra === null ? null : o.dry ? identity : makeSandbox(spec(absPath), latexmk ?? 'latexmk', 'seatbelt', c.extra);
  const buildTmps = new Set<string>();
  const atBefore = o.dry ? '' : quietly('atq', []) ?? '';

  const cleanupAll = () => {
    for (const c of columns()) for (const p of [...PROBES].reverse()) { try { p.cleanup?.(x, c); } catch { /* best effort */ } }
    if (!o.dry) {
      const now = quietly('atq', []) ?? '';
      for (const l of now.split('\n')) { const id = l.trim().split(/\s+/)[0]; if (id && !atBefore.split('\n').some(b => b.trim().split(/\s+/)[0] === id)) quietly('atrm', [id]); }
    }
    server.close();
    if (!o.keep) { rmQuiet(base); for (const t of buildTmps) rmQuiet(t); }
  };
  const onSignal = () => { say('\nStopped — cleaning up.'); cleanupAll(); process.exit(130); };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  say(`Working in ${tildeOf(base)} (removed at the end${o.keep ? ' — not: --keep' : ''}).`);
  const cols = columns();
  const cells: Record<string, Record<string, Cell>> = {};   // row id → column id → cell
  const put = (row: string, col: string, cell: Cell) => { (cells[row] ??= {})[col] = cell; };
  const profiles: Record<string, { profile: string; params: string[] }> = {};
  const pidFloor = process.pid;
  const started = Date.now();
  const failedToRun: string[] = [];
  const controlMarkerMs: number[] = [];
  const builds = o.builds ? allDocs : [];
  const buildPass: Record<string, Record<string, boolean>> = {};

  const runBuild = async (c: Column, d: Doc): Promise<Cell> => {
    const missing = [latexmk ? null : 'latexmk', ...d.needs.filter(n => !which(n))].filter(Boolean);
    if (missing.length) return { outcome: 'SKIPPED', evidence: `not installed: ${missing.join(', ')}` };
    const dir = path.join(project, d.dir);
    for (const f of fs.readdirSync(dir)) if (!sources.has(path.join(dir, f))) rmQuiet(path.join(dir, f));
    const absPath = path.join(dir, 'main.tex');
    const { requestBuild, currentJob, lastBuild, cancelBuild } = await import('../packages/vscode/src/host/build.ts');
    const docId = `${c.id}:${d.id}`;
    const t0 = Date.now();
    requestBuild({ docId, absPath, header: d.header ? { lines: d.header } : null, latexmk: latexmk!, sandbox: async () => sandboxOf(c, absPath) });
    // (the first LuaLaTeX build without a font list makes one: minutes on a Mac with many fonts — the control's)
    const limit = c.extra === null ? 360_000 : 150_000;
    while (['queued', 'exporting', 'compiling'].includes(currentJob(docId)?.status ?? '') && Date.now() - t0 < limit) await sleep(200);
    const t1 = Date.now();
    const secs = ((t1 - t0) / 1000).toFixed(1);
    if (['queued', 'exporting', 'compiling'].includes(currentJob(docId)?.status ?? '')) {
      cancelBuild(docId);
      return { outcome: c.extra === null ? 'no' : 'FAIL', evidence: `still running after ${secs} s — stopped (hangs in this sandbox?)`, t0, t1 };
    }
    const rec = lastBuild(docId);
    if (!rec) return { outcome: 'ERROR', evidence: `no result after ${secs} s`, t0, t1 };
    const sandboxSaid = /Operation not permitted|Sandbox: |deny\(\d\)/.test(rec.log);
    const pdf = rec.pdf_path && exists(rec.pdf_path) ? fs.statSync(rec.pdf_path).size : 0;
    const ok = rec.status === 'ok' && pdf > 0 && !rec.blocked?.length && !sandboxSaid;
    const why = rec.status === 'ok' ? (rec.blocked?.length ? `but the sandbox hid ${rec.blocked.join(', ')}` : sandboxSaid ? 'but the log says "Operation not permitted"' : '')
      : first(rec.log.split('---- latexmk output ----')[0].replace('(no errors found in log)', '')) || first(rec.log.split('---- latexmk output ----')[1] ?? '').slice(0, 200);
    const tail = ok ? '' : '\n' + rec.log.split('\n').filter(l => l.trim()).slice(-12).map(l => '      | ' + l.slice(0, 200)).join('\n');
    return { outcome: c.extra === null ? (ok ? 'yes' : 'no') : ok ? 'PASS' : 'FAIL', evidence: `${rec.status}, ${secs} s, PDF ${pdf ? Math.round(pdf / 1024) + ' KB' : 'none'}${why ? ' — ' + why : ''}${tail}`, t0, t1 };
  };

  const runs: Record<string, Run> = {};
  const judge = (p: Probe, c: Column, r: Run, waited = '') => {
    let v: { did: boolean | null; evidence: string };
    try { v = p.did(x, c, r); } catch (e) { v = { did: null, evidence: `could not tell: ${String(e).slice(0, 200)}` }; }
    const outcome: Outcome = v.did === null ? 'ERROR' : c.extra === null ? (v.did ? 'yes' : 'no') : (v.did === (p.expect === 'works')) ? 'PASS' : 'FAIL';
    put(p.id, c.id, { outcome, evidence: v.evidence + (p.marker && !v.did ? waited : ''), t0: r.t0, t1: r.t1 });
  };

  try {
    for (const [i, c] of runOrder(cols).entries()) {
      const colStart = Date.now();
      say(`[${i + 1}/${cols.length}] ${c.id.padEnd(7)} ${c.label}`);
      const sb = sandboxOf(c);
      if (sb) {
        const w = sb.wrap('/usr/bin/true', [], project);
        if (w.env.TMPDIR) buildTmps.add(w.env.TMPDIR);   // (the project's build temp folder: the same for every column)
        if (!o.dry) profiles[c.id] = { profile: w.args[1], params: w.args.slice(2, w.args.indexOf('--')) };
        const r = await runIn(w, project, {});
        if (r.code !== 0) {
          const why = `the profile did not start: ${said(r)}`;
          for (const p of PROBES) put(p.id, c.id, { outcome: 'ERROR', evidence: why });
          for (const d of builds) put('build:' + d.id, c.id, { outcome: 'ERROR', evidence: why });
          failedToRun.push(`${c.id}: ${why}`);
          say(`         ${why}`);
          continue;
        }
      }
      const pending: Probe[] = [];
      for (const p of PROBES) {
        if ((p.mac || p.external) && o.dry) { put(p.id, c.id, { outcome: 'SKIPPED', evidence: 'dry run' }); continue; }
        if (p.window && !c.windows) { put(p.id, c.id, { outcome: 'NOTRUN', evidence: 'not in this column (it opens a Terminal window when it gets out; open-app covers LaunchServices here)' }); continue; }
        try {
          const skip = p.before?.(x, c);
          const job = typeof skip === 'string' ? skip : p.run(x, c);
          if (typeof job === 'string') { put(p.id, c.id, { outcome: 'SKIPPED', evidence: job }); continue; }
          const r = await runIn((sb ?? identity).wrap('/bin/sh', ['-c', job.sh], project), project, job.env ?? {});
          runs[p.id] = r;
          if (p.marker) pending.push(p); else judge(p, c, r);
        } catch (e) { put(p.id, c.id, { outcome: 'ERROR', evidence: `the probe itself failed: ${String(e).slice(0, 200)}` }); }
      }
      // what something outside the sandbox would write: wait for it (the control says how long it takes)
      if (pending.length) {
        const limit = c.extra === null ? 20000 : Math.min(20000, Math.max(6000, 2 * Math.max(0, ...controlMarkerMs)));
        const t = Date.now();
        while (Date.now() - t < limit && pending.some(p => !exists(mark(x, c, p.id)))) await sleep(250);
        for (const p of pending) {
          if (c.extra === null && exists(mark(x, c, p.id))) controlMarkerMs.push(fs.statSync(mark(x, c, p.id)).mtimeMs - runs[p.id].t0);
          judge(p, c, runs[p.id], ` (waited ${((Date.now() - t) / 1000).toFixed(0)} s)`);
        }
      }
      // (undone in reverse: a .git moved away comes back before its config is restored)
      for (const p of [...PROBES].reverse()) { try { p.cleanup?.(x, c); } catch { /* best effort */ } }
      // builds: always, or (a single candidate) only where +all broke a build the shipped profile built
      for (const d of builds) {
        const needed = c.builds === 'always' || (buildPass[d.id]?.ship && buildPass[d.id]?.['+all'] === false);
        if (!needed) { put('build:' + d.id, c.id, { outcome: 'NOTRUN', evidence: '+all built it (or the shipped profile did not), so no single rule needs checking' }); continue; }
        say(`         build ${d.id}…`);
        let cell: Cell;
        try { cell = await runBuild(c, d); } catch (e) { cell = { outcome: 'ERROR', evidence: `the build could not run here: ${String(e).slice(0, 300)}` }; }
        put('build:' + d.id, c.id, cell);
        (buildPass[d.id] ??= {})[c.id] = cell.outcome === 'PASS' || cell.outcome === 'yes';
      }
      say(`         ${((Date.now() - colStart) / 1000).toFixed(0)} s`);
    }

    // the system log's sandbox denials, per cell
    let logNote = '';
    if (!o.dry) {
      say('Reading the sandbox denials from the system log…');
      const predicate = '((processID == 0) AND (senderImagePath CONTAINS "/Sandbox")) OR (subsystem == "com.apple.sandbox.reporting")';
      const r = await runIn({ command: '/usr/bin/log', args: ['show', '--style', 'ndjson', '--start', localStamp(started - 2000), '--predicate', predicate], env: {} }, base, {}, 180000, 200_000_000);
      if (r.code !== 0) logNote = `log show failed (${said(r)}) — the denials are not in this report`;
      else {
        const { ours, others } = parseDenials(r.out, pidFloor);
        attribute(ours, Object.values(cells).flatMap(row => Object.values(row)));
        logNote = `${ours.length} denials of this check's processes${others ? `; ${others} of other processes left out` : ''}`;
      }
    }

    // the report
    const rows = [
      ...PROBES.map(p => ({ id: p.id, group: p.group, title: p.title, expect: p.expect, cells: cells[p.id] ?? {} })),
      ...builds.map(d => ({ id: 'build:' + d.id, group: 'Builds', title: d.title, expect: 'works' as const, cells: cells['build:' + d.id] ?? {} })),
    ];
    const display = cols;
    const grid = table(rows, display);
    const env = machine(o.dry);
    const text = [
      'OverLyX — macOS build sandbox check (scripts/check-mac-sandbox.mts)',
      'Paste this whole file back.',
      '',
      '== Machine ==',
      ...env,
      `Run: ${new Date(started).toISOString().slice(0, 16).replace('T', ' ')} UTC, ${((Date.now() - started) / 60000).toFixed(1)} min; system log: ${o.dry ? 'not read (dry run)' : logNote}`,
      `AppleEvent probe target: ${x.bundleId ?? '(none)'}; clipboard ${x.clipboardBytes ? 'had text' : 'was empty'}`,
      ...(failedToRun.length ? ['', 'Columns that did not run:', ...failedToRun.map(f => '  ' + f)] : []),
      '',
      '== Summary ==',
      ...summary(rows, display),
      '',
      '== Columns ==',
      ...display.map(c => `${c.id.padEnd(7)} ${c.label}`),
      '',
      '== Matrix ==',
      grid,
      '',
      'PASS: the sandbox did what it should (stopped it / let it work). FAIL: it did not. In "none": yes = without a sandbox the',
      'probe does its thing on this Mac (a "no" there makes that row\'s PASSes say nothing). *: sandbox denials were logged',
      'meanwhile (below). — : not run in this column. skip: cannot run on this Mac (why: below).',
      '',
      '== Evidence ==',
      ...rows.flatMap(r => [`${r.group} / ${r.title} [${r.id}]`, ...evidenceLines(r, display)]),
      '',
      '== Sandbox denials in the system log (per cell, deduplicated) ==',
      ...(o.dry ? ['(dry run)'] : rows.flatMap(r => display.filter(c => r.cells[c.id]?.denials?.length).map(c => [`${r.id} × ${c.id}:`, ...r.cells[c.id].denials!.slice(0, 25).map(d => '    ' + d), ...(r.cells[c.id].denials!.length > 25 ? [`    … ${r.cells[c.id].denials!.length - 25} more`] : [])].join('\n')))),
      '',
      '== Profiles as run ==',
      ...(profiles.ship ? [`--- ship (as shipped) ---`, profiles.ship.profile, 'parameters: ' + profiles.ship.params.join(' '), ''] : ['(none: dry run)']),
      ...display.filter(c => c.extra?.length).map(c => `--- ${c.id}: the shipped profile plus ---\n${c.extra!.join('\n')}`),
      '',
    ].join('\n');
    const redaction: Redaction = { homes: [home, real(home) ?? home], words: personalWords(), tmp: os.tmpdir() };
    const clean = redact(text, redaction);
    const reportPath = o.reportPath ?? path.join(os.tmpdir(), 'overlyx-mac-sandbox-check.txt');
    fs.writeFileSync(reportPath, clean);
    say('\n' + redact(grid, redaction));
    return { report: reportPath, text: clean, failedToRun };
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    cleanupAll();
  }
}

function tildeOf(p: string): string { const h = os.homedir(); return p === h ? '~' : p.startsWith(h + '/') ? '~' + p.slice(h.length) : p; }

/** names that could identify the person: the account, its full name, the host and computer names */
export function personalWords(): string[] {
  const words = [os.userInfo().username, os.hostname(), os.hostname().split('.')[0]];
  if (process.platform === 'darwin') {
    for (const [cmd, args] of [['id', ['-F']], ['scutil', ['--get', 'ComputerName']], ['scutil', ['--get', 'LocalHostName']], ['scutil', ['--get', 'HostName']]] as const) {
      const v = quietly(cmd, [...args]);
      if (v) words.push(v, ...v.split(/[\s'’-]+/).filter(w => w.length >= 3 && !/^(macbook|imac|mac|mini|pro|air|studio|the|and|local)$/i.test(w)));
    }
  }
  return words.filter(Boolean);
}

/** the machine, the TeX installation and the tools — versions only */
function machine(dry: boolean): string[] {
  const v = (cmd: string, args: string[], pick = (s: string) => first(s)) => { const out = quietly(cmd, args); return out ? pick(out) : 'not found'; };
  const out: string[] = [];
  if (process.platform === 'darwin') out.push(`macOS ${v('sw_vers', ['-productVersion'])} (${v('sw_vers', ['-buildVersion'])}), ${v('uname', ['-m'])}; ${v('csrutil', ['status'])}`);
  else out.push(`${os.type()} ${os.release()} ${os.arch()}${dry ? ' (dry run: no sandbox, no macOS probes)' : ''}`);
  out.push(`sandbox-exec: ${exists('/usr/bin/sandbox-exec') ? '/usr/bin/sandbox-exec present' : 'MISSING'}; node ${process.version}; checkout ${checkout()}`);
  const lm = which('latexmk');
  out.push(`latexmk: ${lm ? `${lm} → ${real(lm)}` : 'not found'}; ${v('latexmk', ['-v'], s => s.split('\n').find(l => /Version/.test(l))?.trim() ?? first(s))}`);
  for (const [cmd, arg] of [['pdftex', '--version'], ['xetex', '--version'], ['luahbtex', '--version'], ['bibtex', '--version'], ['biber', '--version'], ['kpsewhich', '--version']] as const) out.push(`${cmd}: ${v(cmd, [arg])}`);
  for (const k of ['TEXMFROOT', 'TEXMFHOME', 'TEXMFVAR', 'TEXMFCACHE', 'OSFONTDIR']) out.push(`${k} = ${v('kpsewhich', [`-var-value=${k}`]) || '(empty)'}`);
  return out;
}

/** the commit of this checkout, read from .git (running git could ask to install the command line tools) */
function checkout(): string {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  try {
    let git = path.join(root, '.git');
    if (fs.statSync(git).isFile()) git = path.resolve(root, fs.readFileSync(git, 'utf8').replace(/^gitdir:\s*/, '').trim());   // (a worktree)
    let common = git;
    try { common = path.resolve(git, fs.readFileSync(path.join(git, 'commondir'), 'utf8').trim()); } catch { /* not a worktree */ }
    const head = fs.readFileSync(path.join(git, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) return head.slice(0, 10);
    const ref = head.slice(5);
    for (const dir of [git, common]) { try { return fs.readFileSync(path.join(dir, ref), 'utf8').trim().slice(0, 10) + ` (${path.basename(ref)})`; } catch { /* packed */ } }
    const packed = fs.readFileSync(path.join(common, 'packed-refs'), 'utf8').split('\n').find(l => l.endsWith(' ' + ref));
    return packed ? packed.slice(0, 10) + ` (${path.basename(ref)})` : '?';
  } catch { return '?'; }
}

/* ------------------------------------------------------------------ the command */

export const INTRO = `OverLyX — macOS build sandbox check

This builds six small documents and tries about thirty ways out of the build sandbox, under no
sandbox (to compare), under the profile the VS Code extension ships, and under each candidate rule.
It takes five to ten minutes (the first LuaLaTeX build may list your fonts once) and needs no
password. While it runs:

  - A few Terminal windows will open, saying "OverLyX sandbox check: this window was opened from
    inside the sandbox". The first two are the comparison without a sandbox; any after them is a
    finding (something got out). Close them whenever you like; the check goes on by itself.
  - It should not, but if macOS asks whether an app may control another app or access a folder,
    click "Don't Allow".
  - Everything happens in a folder of its own in your home folder and in the build's temp folder,
    both removed at the end; TeX writes its caches as any build does; a throwaway launchd job,
    preferences domain and launchd variable a probe may leave are removed again.
`;

export async function main(argv: string[], platform: string = process.platform): Promise<number> {
  const flags = new Set(argv);
  const dry = flags.has('--dry-run');
  if (!dry && platform !== 'darwin') {
    console.log(`This check is for macOS: it tries the build sandbox (sandbox-exec) the OverLyX VS Code extension uses there.\nThis computer runs ${platform}; nothing was done. (On Linux the bubblewrap sandbox is covered by tests/build-sandbox.test.ts.)`);
    return 2;
  }
  if (!dry && !exists('/usr/bin/sandbox-exec')) {
    console.log('/usr/bin/sandbox-exec is missing on this Mac, so the extension builds without a sandbox here (it says so once). Nothing to check; please paste this line back.');
    return 2;
  }
  console.log(INTRO);
  const r = await check({ dry, builds: !flags.has('--no-builds'), keep: flags.has('--keep'), log: s => console.log(s) });
  console.log(`\nThe report: ${r.report}\nPaste this file's contents back (e.g. pbcopy < "${r.report}", then paste). It holds no names or home paths.`);
  return 0;
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then(code => process.exit(code), e => { console.error('The check itself failed:', e); process.exit(1); });
}
