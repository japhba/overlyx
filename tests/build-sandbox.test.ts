/**
 * The VS Code extension's build sandbox (packages/vscode/src/host/buildSandbox.ts): a synced
 * project's latexmkrc and TeX read only the project and the TeX setup, write only the project and
 * TeX's caches, and reach no network — the PDF beside the document is synced, so whatever a build
 * could read could reach the server.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bwrapArgs, hiddenFiles, makeSandbox, sandboxKind, seatbeltProfile, SEATBELT_CANDIDATES } from '../packages/vscode/src/host/buildSandbox.ts';

const root = realpathSync(mkdtempSync(join(process.env.OVERLYX_SCRATCH ?? tmpdir(), 'overlyx-build-sandbox-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('the macOS profile', () => {
  it('denies the network, reading under /Users and /Volumes outside the allowed folders, and writing outside the written ones', () => {
    const { profile, params } = seatbeltProfile({ read: ['/Users/ada/texmf'], write: ['/Users/ada/paper', '/Users/ada/Library/texlive/2025/texmf-var'] });
    expect(profile).toContain('(allow default)');
    expect(profile).toContain('(deny network*)');
    expect(profile).toMatch(/\(deny file-read-data \(require-all \(require-any \(subpath "\/Users"\) \(subpath "\/Volumes"\)\) \(require-not \(require-any \(subpath \(param "R0"\)\) \(subpath \(param "W0"\)\) \(subpath \(param "W1"\)\)\)\)\)\)/);
    expect(profile).toContain('(deny file-write* (require-not (require-any (subpath "/dev") (subpath (param "W0")) (subpath (param "W1")))))');
    // paths travel as parameters: a quote in a folder's name cannot change the profile
    expect(params).toEqual(['-DW0=/Users/ada/paper', '-DW1=/Users/ada/Library/texlive/2025/texmf-var', '-DR0=/Users/ada/texmf']);
    expect(profile).not.toContain('param "G');
  });

  /**
   * The profile as shipped, to the byte: it was never run on a Mac (scripts/check-mac-sandbox.mts is
   * how it is tried there), so it changes only on purpose — the candidate rules are tried beside it,
   * appended, and move in only after a Mac run.
   */
  it('is, as shipped, exactly this — candidates are only appended, and only when asked for', () => {
    const f = { read: ['/Users/ada/texmf'], write: ['/Users/ada/paper', '/Users/ada/Library/texlive/2025/texmf-var'], git: ['/Users/ada/paper/.git'] };
    const shipped = [
      '(version 1)',
      '(allow default)',
      '(deny network*)',
      '(deny file-read-data (require-all (require-any (subpath "/Users") (subpath "/Volumes")) (require-not (require-any (subpath (param "R0")) (subpath (param "W0")) (subpath (param "W1"))))))',
      '(deny file-write* (require-not (require-any (subpath "/dev") (subpath (param "W0")) (subpath (param "W1")))))',
      '(deny file-write* (require-any (subpath (param "G0"))))',
    ].join('\n');
    expect(seatbeltProfile(f)).toEqual({ profile: shipped, params: ['-DW0=/Users/ada/paper', '-DW1=/Users/ada/Library/texlive/2025/texmf-var', '-DR0=/Users/ada/texmf', '-DG0=/Users/ada/paper/.git'] });
    const rules = Object.values(SEATBELT_CANDIDATES).flatMap(c => c.rules);
    expect(rules.length).toBeGreaterThanOrEqual(6);
    expect(seatbeltProfile(f, rules).profile).toBe(shipped + '\n' + rules.join('\n'));
    expect(rules.every(r => r.startsWith('(deny '))).toBe(true);   // (after allow default, a deny holds whatever is above it: SBPL's last match decides)
    const sb = makeSandbox({ writable: [root], readable: [] }, 'latexmk', 'seatbelt')!;
    expect(sb.wrap('true', [], root).args[1]).not.toContain('appleevent');
    expect(makeSandbox({ writable: [root], readable: [] }, 'latexmk', 'seatbelt', SEATBELT_CANDIDATES.appleevents.rules)!.wrap('true', [], root).args[1].split('\n').at(-1)).toBe('(deny appleevent-send)');
  });

  it('denies writing the clone\'s .git, inside a written folder', () => {
    const { profile, params } = seatbeltProfile({ read: [], write: ['/Users/ada/paper'], git: ['/Users/ada/paper/.git'] });
    expect(profile.split('\n').at(-1)).toBe('(deny file-write* (require-any (subpath (param "G0"))))');
    expect(params).toContain('-DG0=/Users/ada/paper/.git');
  });
});

describe('bubblewrap', () => {
  it('binds the system read-only, a private /tmp, read folders read-only and written ones on top of them', () => {
    const args = bwrapArgs({ read: ['/home/ada/papers'], write: ['/home/ada/papers/one', '/tmp/overlyx-build-1'] }, '/home/ada/papers/one', '/tmp/overlyx-build-1');
    const line = args.join(' ');
    expect(line).toContain('--unshare-all');
    expect(line).toContain('--ro-bind /usr /usr');
    expect(line).toContain('--bind /tmp/overlyx-build-1 /tmp');
    expect(line.indexOf('--ro-bind /home/ada/papers /home/ada/papers')).toBeLessThan(line.indexOf('--bind /home/ada/papers/one /home/ada/papers/one'));
    expect(line).not.toContain('/home/ada ');
    expect(line.endsWith('--setenv TMPDIR /tmp --chdir /home/ada/papers/one')).toBe(true);
    const git = bwrapArgs({ read: [], write: ['/home/ada/papers/one'], git: ['/home/ada/papers/one/.git'] }, '/home/ada/papers/one', '/tmp/x').join(' ');
    expect(git.indexOf('--ro-bind /home/ada/papers/one/.git /home/ada/papers/one/.git')).toBeGreaterThan(git.indexOf('--bind /home/ada/papers/one /home/ada/papers/one'));
  });

  it.skipIf(sandboxKind() !== 'bwrap')('keeps a build to the project: no reading beside it, no writing outside, no network', () => {
    const project = join(root, 'project'), outside = join(root, 'outside');
    mkdirSync(project, { recursive: true }); mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'secret.txt'), 'the contents\n');
    const sb = makeSandbox({ writable: [project], readable: [] }, 'latexmk')!;
    const script = `cat ${outside}/secret.txt > read.txt 2>&1; echo written > ${outside}/out.txt 2>/dev/null || echo refused >> read.txt; echo ok > inside.txt`;
    const run = sb.wrap('sh', ['-c', script], project);
    execFileSync(run.command, run.args, { cwd: project, env: { ...process.env, ...run.env } });
    expect(readFileSync(join(project, 'inside.txt'), 'utf8')).toBe('ok\n');
    expect(readFileSync(join(project, 'read.txt'), 'utf8')).not.toContain('the contents');
    expect(readFileSync(join(project, 'read.txt'), 'utf8')).toContain('refused');
    expect(existsSync(join(outside, 'out.txt'))).toBe(false);
    expect(sb.readable(join(outside, 'secret.txt'))).toBe(false);
    expect(sb.readable(join(project, 'inside.txt'))).toBe(true);
  });

  /**
   * A clone's .git written from inside the sandbox ran outside it: a latexmkrc that appended
   * `core.fsmonitor = <command>` to .git/config had the command run, with the user's rights, by the
   * next `git status` (VS Code's git runs it all the time) — verified on this box, 5 Dec 2026.
   */
  it.skipIf(sandboxKind() !== 'bwrap')('leaves the clone\'s .git as it is: no hook, no config a git command outside would run', () => {
    const clone = join(root, 'clone');
    mkdirSync(clone, { recursive: true });
    execFileSync('git', ['init', '-q', clone]);
    const config = readFileSync(join(clone, '.git', 'config'), 'utf8');
    const sb = makeSandbox({ writable: [clone], readable: [] }, 'latexmk')!;
    const script = 'printf "[core]\\n\\tfsmonitor = touch escaped\\n" >> .git/config 2>/dev/null || echo config refused >> tried.txt;'
      + ' printf "#!/bin/sh\\ntouch escaped\\n" > .git/hooks/pre-commit 2>/dev/null || echo hook refused >> tried.txt;'
      + ' cat .git/HEAD > head.txt; echo built > main.pdf';
    const run = sb.wrap('sh', ['-c', script], clone);
    execFileSync(run.command, run.args, { cwd: clone, env: { ...process.env, ...run.env } });
    expect(readFileSync(join(clone, '.git', 'config'), 'utf8')).toBe(config);
    expect(existsSync(join(clone, '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect(readFileSync(join(clone, 'tried.txt'), 'utf8')).toBe('config refused\nhook refused\n');
    expect(readFileSync(join(clone, 'head.txt'), 'utf8')).toMatch(/^ref: /);   // (read: \usepackage{gitinfo2} and the like)
    expect(readFileSync(join(clone, 'main.pdf'), 'utf8')).toBe('built\n');
  });

  it('gives each project its own temporary folder: what one project\'s build leaves there, another\'s does not run or read', () => {
    const a = join(root, 'one'), b = join(root, 'two');
    mkdirSync(a, { recursive: true }); mkdirSync(b, { recursive: true });
    const tmpOf = (dir: string) => { const args = makeSandbox({ writable: [dir], readable: [] }, 'latexmk', 'bwrap')!.wrap('true', [], dir).args; return args[args.indexOf('/tmp') - 1]; };
    expect(tmpOf(a)).toBe(tmpOf(a));
    expect(tmpOf(a)).not.toBe(tmpOf(b));
    expect(makeSandbox({ writable: [a], readable: [] }, 'latexmk', 'seatbelt')!.wrap('true', [], a).env.TMPDIR).toBe(tmpOf(a));
  });
});

describe('a sandbox that cannot start', () => {
  /**
   * bwrap installed but not allowed to set up what a build needs (a container that may not mount
   * /proc, user namespaces switched off since): said as such — not as the errors of the log an
   * earlier build left beside the document, which this build never wrote.
   */
  it('is said as such, also where an earlier build left its log', async () => {
    const { requestBuild, onBuilt, lastBuild } = await import('../packages/vscode/src/host/build.ts');
    const dir = join(root, 'stale');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'main.tex'), '\\documentclass{article}\\begin{document}x\\end{document}\n');
    writeFileSync(join(dir, 'main.log'), 'main.tex:3: Undefined control sequence.\n! LaTeX Error: File `../shared/macros.tex\' not found.\n');
    utimesSync(join(dir, 'main.log'), new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));   // (the build an hour ago)
    const broken = { kind: 'bwrap' as const, readable: () => false, blocked: (o: string, cwd: string) => hiddenFiles(o, cwd, () => false),
      wrap: () => ({ command: 'sh', args: ['-c', 'echo "bwrap: Can\'t mount proc on /newroot/proc: Operation not permitted" >&2; exit 1'], env: {} }) };
    const done = new Promise<void>(resolve => { const off = onBuilt(id => { if (id === 'stale') { off(); resolve(); } }); });
    requestBuild({ docId: 'stale', absPath: join(dir, 'main.tex'), header: null, latexmk: 'latexmk', sandbox: async () => broken });
    await done;
    const r = lastBuild('stale')!;
    expect(r.status).toBe('error');
    expect(r.log).toMatch(/^The build sandbox could not start \(bubblewrap\):\nbwrap: Can't mount proc/);
    expect(r.log).not.toContain('Undefined control sequence');
    expect(r.blocked).toBeUndefined();
  });
});

describe('files a build could not read', () => {
  it('are those the log names as missing that exist outside what the build reads', () => {
    const shared = join(root, 'shared'), project = join(root, 'paper');
    mkdirSync(shared, { recursive: true }); mkdirSync(project, { recursive: true });
    for (const f of ['macros.tex', 'refs.bib', 'plot.pdf']) writeFileSync(join(shared, f), 'x');
    const log = [
      `! LaTeX Error: File \`../shared/macros.tex' not found.`,
      `ERROR - Cannot find '${shared}/refs.bib'!`,
      `! LaTeX Error: File \`../shared/plot' not found.`,
      `! LaTeX Error: File \`../shared/nothing.tex' not found.`,   // missing everywhere: a typo, not the sandbox
      `! LaTeX Error: File \`mystyle.sty' not found.`,              // a bare name: searched in TeX's folders
    ].join('\n');
    const readable = (p: string) => p.startsWith(project);
    expect(hiddenFiles(log, project, readable).sort()).toEqual([join(shared, 'macros.tex'), join(shared, 'plot.pdf'), join(shared, 'refs.bib')]);
    expect(hiddenFiles(log, project, () => true)).toEqual([]);
  });
});
