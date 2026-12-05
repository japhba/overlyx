/**
 * Several sync engines for one clone (packages/cli/bin/overlyx.js SyncEngine): every VS Code window
 * restores every clone accepted on the computer (host/sync.ts restoreClones), and a terminal may run
 * `overlyx sync --watch` too. One holds the clone at a time (the lock in .git/overlyx-sync); the
 * others wait. An engine that takes over must start from the merge bases the other one left in
 * state.json — before 21 Nov 2026 it kept the ones it had read when it started, so a local edit
 * went to the server against an old base: a conflict, the user's file put back to the server's
 * version and their edit moved to a conflict copy (the owner's clone logged such conflicts on 19–20 Nov).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import http from 'node:http';
import express from 'express';

vi.hoisted(() => { process.env.OVERLYX_CLI_LIBRARY = '1'; });
const ROOT = join(process.env.OVERLYX_SCRATCH ?? tmpdir(), `overlyx-sync-engines-${process.pid}`);
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(join(ROOT, 'projects'), { recursive: true });
mkdirSync(join(ROOT, 'clones'), { recursive: true });
process.env.OVERLYX_DATA_DIR = join(ROOT, 'data');
process.env.OVERLYX_PROJECTS_DIR = join(ROOT, 'projects');
process.env.OVERLYX_GIT_COMMIT_MS = String(3600_000);
process.env.OVERLYX_SYNC_WAIT_MS = '1500';
delete process.env.OVERLYX_GIT;   // (an instance's environment may switch git off)
writeFileSync(join(ROOT, 'gitconfig'), '');
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_GLOBAL = join(ROOT, 'gitconfig');
process.env.GIT_TERMINAL_PROMPT = '0';

const { config } = await import('../packages/server/src/config.ts');
if (config.projectsDir !== join(ROOT, 'projects')) throw new Error('the test would reach the real projects');
const gitmod = await import('../packages/server/src/git.ts');
const { syncRouter } = await import('../packages/server/src/sync.ts');
const { createUser } = await import('../packages/server/src/auth.ts');
const { createOwnedProject } = await import('../packages/server/src/projectCreate.ts');
const { SyncEngine } = await import('../packages/cli/bin/overlyx.js');
const { manager } = await import('../packages/server/src/docs.ts');

const execFileP = promisify(execFile);
const ada = createUser('ada', 'Ada Lovelace', 'password');
const auth = { username: 'ada', token: gitmod.createToken(ada.id, 'sync test').token };
const app = express();
app.use('/git/api/sync', syncRouter());
app.use('/git', gitmod.gitRouter());
const server = http.createServer(app);
let host = '';
const basic = (u: string, t: string) => 'Basic ' + Buffer.from(`${u}:${t}`).toString('base64');

async function project(name: string, files: Record<string, string>) {
  const key = createOwnedProject(name, ada.id).name;
  const dir = join(ROOT, 'projects', key);
  for (const [rel, content] of Object.entries(files)) { mkdirSync(join(dir, rel, '..'), { recursive: true }); writeFileSync(join(dir, rel), content); }
  await gitmod.ensureRepo(key);
  const clone = join(ROOT, 'clones', name);
  await execFileP('git', ['-c', `http.extraHeader=Authorization: ${basic(auth.username, auth.token)}`, 'clone', '-q', `${host}/git/${key}.git`, clone]).catch(e => { throw new Error(`git clone: ${e.stderr}`); });
  const engine = (client: string, dir = clone) => new SyncEngine({ dir, host, project: key, remote: 'origin', auth, client, app: 'vscode' });
  /** another computer's clone of the project */
  const second = async () => {
    const other = join(ROOT, 'clones', `${name}-2`);
    await execFileP('git', ['-c', `http.extraHeader=Authorization: ${basic(auth.username, auth.token)}`, 'clone', '-q', `${host}/git/${key}.git`, other]).catch(e => { throw new Error(`git clone: ${e.stderr}`); });
    return other;
  };
  return { key, dir, clone, engine, second, server: (rel: string) => readFileSync(join(dir, rel), 'utf8'), local: (rel: string) => readFileSync(join(clone, rel), 'utf8') };
}

const lines = (n: number, change: Record<number, string> = {}) => Array.from({ length: n }, (_, i) => change[i] ?? `line ${i}`).join('\n') + '\n';
const copies = (dir: string) => readdirSync(dir).filter(n => n.includes('(conflict'));

beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  host = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  rmSync(ROOT, { recursive: true, force: true });
});

describe('several engines for one clone', () => {
  it('an engine that takes over starts from the bases the other one left, not from its own old ones', async () => {
    const p = await project('takeover', { 'notes.py': lines(8) });
    const a = p.engine('window A'), b = p.engine('window B');
    await b.sync();                      // window B started first, then handed the clone over (its window lost the lock, or slept)
    b.unlock();
    await a.sync();
    writeFileSync(join(p.dir, 'notes.py'), lines(8, { 2: 'line 2, from the server' }));
    await a.sync();                      // A brings the server's change here
    expect(p.local('notes.py')).toBe(lines(8, { 2: 'line 2, from the server' }));
    a.unlock();                          // A's window closes
    writeFileSync(join(p.clone, 'notes.py'), lines(8, { 2: 'line 2, from the server', 3: 'line 3, typed here' }));
    const c = await b.sync();            // B takes over
    expect(c.conflicts).toEqual([]);
    expect(p.server('notes.py')).toBe(lines(8, { 2: 'line 2, from the server', 3: 'line 3, typed here' }));
    expect(p.local('notes.py')).toBe(lines(8, { 2: 'line 2, from the server', 3: 'line 3, typed here' }));
    expect(copies(p.clone)).toEqual([]);
  });

  it('two engines in one process do not both run (one VS Code window with the clone found twice)', async () => {
    const p = await project('samepid', { 'notes.py': lines(4) });
    const a = p.engine('window A'), b = p.engine('window A, again');
    await a.sync();
    expect(a.status.state).toBe('idle');
    await b.sync();
    expect(b.status.state).toBe('paused');
    a.stop();
    await b.sync();
    expect(b.status.state).toBe('idle');
    b.stop();
    expect(existsSync(join(p.clone, '.git', 'overlyx-sync', 'lock'))).toBe(false);
  });

  it('a window that shows the clone takes it over from one that syncs it in the background, between rounds', async () => {
    const p = await project('background', { 'notes.py': lines(4) });
    const bg = p.engine('window A, another workspace'), fg = p.engine('window B, this workspace');
    bg.o.background = true;
    await bg.sync();
    expect(bg.status.state).toBe('idle');
    await fg.sync();                     // asks; the background one still holds the clone
    expect(fg.status.state).toBe('paused');
    expect(existsSync(join(p.clone, '.git', 'overlyx-sync', 'want'))).toBe(true);
    await bg.sync();                     // its next round lets go
    expect(bg.status.state).toBe('paused');
    expect(bg.status.message).toMatch(/window B/);
    await bg.sync();                     // and does not take the clone back while the asker has not taken it
    expect(bg.status.state).toBe('paused');
    writeFileSync(join(p.clone, 'notes.py'), lines(4, { 1: 'line 1, typed in window B' }));
    await fg.sync();
    expect(fg.status.state).toBe('idle');
    expect(p.server('notes.py')).toBe(lines(4, { 1: 'line 1, typed in window B' }));
    expect(existsSync(join(p.clone, '.git', 'overlyx-sync', 'want'))).toBe(false);
    await bg.sync();                     // a background engine does not take it from a window that shows it
    expect(bg.status.state).toBe('paused');
    fg.stop();                           // window B closes: the background one goes on
    await bg.sync();
    expect(bg.status.state).toBe('idle');
    // two background ones: the first keeps it
    const bg2 = p.engine('window C, a third workspace');
    bg2.o.background = true;
    await bg2.sync();
    expect(bg2.status.state).toBe('paused');
    await bg.sync();
    expect(bg.status.state).toBe('idle');
    bg.stop(); bg2.stop();
  });
});

describe('a checkout git moved to an older commit', () => {
  const git = async (dir: string, ...args: string[]) => (await execFileP('git', ['-C', dir, ...args], { encoding: 'utf8' })).stdout.trim();

  it('is not sent back to the server as changes (git checkout <old commit>, a submodule on its recorded commit)', async () => {
    const p = await project('detached', { 'a.txt': 'a, first version\n', 'b.txt': 'b, first version\n' });
    const first = await git(p.dir, 'rev-parse', 'HEAD');
    const e = p.engine('window A');
    await e.sync();
    writeFileSync(join(p.dir, 'a.txt'), 'a, second version\n');
    await gitmod.commitProject(p.key, { message: 'Second version' });
    writeFileSync(join(p.dir, 'b.txt'), 'b, written since the last commit\n');   // not committed yet (the server commits minutes later)
    await e.sync();
    expect(p.local('a.txt')).toBe('a, second version\n');
    expect(p.local('b.txt')).toBe('b, written since the last commit\n');

    await git(p.clone, 'checkout', '-q', first);   // to look at the first version
    expect(p.local('a.txt')).toBe('a, first version\n');
    await e.sync();
    expect(p.server('a.txt')).toBe('a, second version\n');
    expect(e.status.state).toBe('paused');
    expect(e.status.message).toMatch(/older commit/);

    await git(p.clone, 'switch', '-q', '-');   // back on the branch: the files are in step again, nothing is sent
    await e.sync();
    expect(e.status.state).toBe('idle');
    expect(p.server('a.txt')).toBe('a, second version\n');
    expect(p.server('b.txt')).toBe('b, written since the last commit\n');
    e.stop();
  });
});

describe('a clone on a file system that ignores case (macOS, Windows)', () => {
  /** the clone's paths looked up as such a file system does: a name matches an entry of any case */
  async function ignoringCase<T>(clone: string, run: () => Promise<T>): Promise<T> {
    const fs = (await import('node:fs')).default;
    const pathm = (await import('node:path')).default;
    const real = { lstatSync: fs.lstatSync, statSync: fs.statSync, readFileSync: fs.readFileSync, existsSync: fs.existsSync, rmSync: fs.rmSync, renameSync: fs.renameSync, writeFileSync: fs.writeFileSync, chmodSync: fs.chmodSync, readdirSync: fs.readdirSync };
    const ci = (p: unknown): unknown => {
      if (typeof p !== 'string' || !p.startsWith(clone + pathm.sep) || p.includes(`${pathm.sep}.git${pathm.sep}`)) return p;
      let cur = clone;
      const parts = p.slice(clone.length + 1).split(pathm.sep);
      for (let i = 0; i < parts.length; i++) {
        let names: string[];
        try { names = real.readdirSync.call(fs, cur) as unknown as string[]; } catch { return pathm.join(cur, ...parts.slice(i)); }
        cur = pathm.join(cur, names.find(n => n === parts[i]) ?? names.find(n => n.toLowerCase() === parts[i].toLowerCase()) ?? parts[i]);
      }
      return cur;
    };
    const spies = [
      vi.spyOn(fs, 'lstatSync').mockImplementation(((p: string, ...a: unknown[]) => (real.lstatSync as Function).call(fs, ci(p), ...a)) as never),
      vi.spyOn(fs, 'statSync').mockImplementation(((p: string, ...a: unknown[]) => (real.statSync as Function).call(fs, ci(p), ...a)) as never),
      vi.spyOn(fs, 'readFileSync').mockImplementation(((p: string, ...a: unknown[]) => (real.readFileSync as Function).call(fs, ci(p), ...a)) as never),
      vi.spyOn(fs, 'existsSync').mockImplementation(((p: string) => real.existsSync.call(fs, ci(p) as string)) as never),
      vi.spyOn(fs, 'rmSync').mockImplementation(((p: string, ...a: unknown[]) => (real.rmSync as Function).call(fs, ci(p), ...a)) as never),
      vi.spyOn(fs, 'chmodSync').mockImplementation(((p: string, ...a: unknown[]) => (real.chmodSync as Function).call(fs, ci(p), ...a)) as never),
      vi.spyOn(fs, 'writeFileSync').mockImplementation(((p: string, ...a: unknown[]) => (real.writeFileSync as Function).call(fs, ci(p), ...a)) as never),
      // the target's directory as the file system finds it; its name as given (a rename that changes only the case keeps the file)
      vi.spyOn(fs, 'renameSync').mockImplementation(((a: string, b: string) => real.renameSync.call(fs, ci(a) as string, pathm.join(ci(pathm.dirname(b)) as string, pathm.basename(b)))) as never),
    ];
    try { return await run(); } finally { for (const s of spies) s.mockRestore(); }
  }

  it('a file renamed on the server only in case stays, here and there', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);
    const p = await project('casefold', { 'notes.txt': 'notes\n' });
    writeFileSync(join(p.dir, 'Plot.png'), png);
    const e = p.engine('a Mac');
    await ignoringCase(p.clone, async () => {
      await e.sync();
      expect(readFileSync(join(p.clone, 'Plot.png'))).toEqual(png);
      // renamed in the browser (or by a co-author on Linux): only the case changes
      const { renameSync } = await import('node:fs');
      renameSync(join(p.dir, 'Plot.png'), join(p.dir, 'plot.png'));
      await e.sync();
      await e.sync();
    });
    expect(readFileSync(join(p.dir, 'plot.png'))).toEqual(png);
    expect(readdirSync(p.clone).filter(n => n.toLowerCase() === 'plot.png')).toHaveLength(1);
    e.stop();
  });
});

describe('git writing the files of a synced clone', () => {
  const git = async (dir: string, ...args: string[]) => (await execFileP('git', ['-C', dir, ...args], { encoding: 'utf8' })).stdout.trim();

  it('the first sync of a clone made before the server\'s last commits takes them in, and sends only what was changed here', async () => {
    const p = await project('behind', { 'a.txt': 'a, first\n', 'b.txt': lines(6) });
    // cloned at the first commit; since then the server committed a change, and the clone's owner edited b.txt
    writeFileSync(join(p.dir, 'a.txt'), 'a, second\n');
    await gitmod.commitProject(p.key, { message: 'Second' });
    writeFileSync(join(p.clone, 'b.txt'), lines(6, { 4: 'line 4, typed here' }));
    const e = p.engine('a laptop');
    await e.sync();
    expect(p.server('a.txt')).toBe('a, second\n');
    expect(p.local('a.txt')).toBe('a, second\n');
    expect(p.server('b.txt')).toBe(lines(6, { 4: 'line 4, typed here' }));
    e.stop();
  });

  it('files git put back (stash, reset --hard, checkout -- .) wait instead of undoing the server\'s newer versions; sent when the user says so', async () => {
    const p = await project('restore', { 'a.txt': lines(6), 'b.txt': 'b\n' });
    const e = p.engine('a laptop');
    await e.sync();
    writeFileSync(join(p.dir, 'a.txt'), lines(6, { 1: 'line 1, written on the server' }));   // not committed yet
    await e.sync();
    expect(p.local('a.txt')).toContain('written on the server');

    await git(p.clone, 'stash', '-q');
    expect(p.local('a.txt')).toBe(lines(6));
    const held = await e.sync();
    expect(held.held).toEqual(['a.txt']);
    expect(e.status.held).toEqual(['a.txt']);
    expect(p.server('a.txt')).toContain('written on the server');

    await git(p.clone, 'stash', 'pop', '-q');   // back: nothing waits, nothing was sent
    await e.sync();
    expect(e.status.held).toEqual([]);
    expect(p.server('a.txt')).toContain('written on the server');

    await git(p.clone, 'reset', '-q', '--hard');
    await e.sync();
    expect(e.status.held).toEqual(['a.txt']);
    await e.sendHeld();                          // the user meant it
    expect(p.server('a.txt')).toBe(lines(6));
    expect(e.status.held).toEqual([]);

    writeFileSync(join(p.clone, 'b.txt'), 'b, typed here\n');   // an ordinary edit goes at once
    await e.sync();
    expect(p.server('b.txt')).toBe('b, typed here\n');
    e.stop();
  });
});

describe('taking the server\'s version', () => {
  it('replaces what differs here, keeps the versions here (Undo puts them back), leaves new local files alone', async () => {
    const p = await project('takeserver', { 'a.txt': 'a, server\n', 'b.txt': 'b\n', 'gone.txt': 'gone\n' });
    const e = p.engine('a laptop');
    await e.sync();
    // the clone went wrong: a.txt holds what must not reach the server, gone.txt was removed on the
    // server but changed here, new.txt is a new file of this clone
    writeFileSync(join(p.clone, 'a.txt'), 'a, broken here\n');
    writeFileSync(join(p.clone, 'gone.txt'), 'gone, changed here\n');
    rmSync(join(p.dir, 'gone.txt'));
    writeFileSync(join(p.clone, 'new.txt'), 'new here\n');
    const plan = await e.takeServer({ dryRun: true });
    expect(plan).toMatchObject({ replace: ['a.txt'], remove: ['gone.txt'], busy: [] });
    expect(p.local('a.txt')).toBe('a, broken here\n');   // a dry run changes nothing

    const done = await e.takeServer();
    expect(p.local('a.txt')).toBe('a, server\n');
    expect(existsSync(join(p.clone, 'gone.txt'))).toBe(false);
    expect(p.local('new.txt')).toBe('new here\n');
    expect(readFileSync(join(done.kept!, 'a.txt'), 'utf8')).toBe('a, broken here\n');
    expect(readFileSync(join(done.kept!, 'gone.txt'), 'utf8')).toBe('gone, changed here\n');
    await e.sync();
    expect(p.server('a.txt')).toBe('a, server\n');
    expect(existsSync(join(p.dir, 'gone.txt'))).toBe(false);

    await e.restoreKept(done.kept!);                 // Undo
    expect(p.local('a.txt')).toBe('a, broken here\n');
    expect(p.server('a.txt')).toBe('a, broken here\n');
    expect(p.server('gone.txt')).toBe('gone, changed here\n');
    e.stop();
  });

  it('takes the server\'s version of files git put back, which then wait no more', async () => {
    const p = await project('takeheld', { 'a.txt': lines(4) });
    const e = p.engine('a laptop');
    await e.sync();
    writeFileSync(join(p.dir, 'a.txt'), lines(4, { 2: 'line 2, written on the server' }));
    await e.sync();
    await execFileP('git', ['-C', p.clone, 'reset', '-q', '--hard']);
    await e.sync();
    expect(e.status.held).toEqual(['a.txt']);
    await e.takeServer({ paths: e.status.held });
    expect(p.local('a.txt')).toContain('written on the server');
    await e.sync();
    expect(e.status.held).toEqual([]);
    e.stop();
  });
});

describe('what the status says', () => {
  it('a file the server does not take stays listed until it does — the next round does not say "in step"', async () => {
    const p = await project('refused', { 'a.txt': 'a\n', '.gitignore': 'out/\n' });
    mkdirSync(join(p.dir, 'out'));                                 // a directory on the server (ignored there: not in the listing)
    writeFileSync(join(p.dir, 'out', 'run.log'), 'x\n');
    const e = p.engine('a laptop');
    await e.sync();
    writeFileSync(join(p.clone, 'out'), 'a file of that name here\n');
    const c = await e.sync();
    expect(c.errors).toEqual([{ path: 'out', error: expect.stringMatching(/not a regular file/) }]);
    expect(e.status.refused).toEqual([{ path: 'out', error: expect.stringMatching(/not a regular file/) }]);
    const next = await e.sync();                                    // the next round — a minute later at most; the file is tried again after five
    expect(next.errors).toEqual([]);
    expect(e.status.refused.map((r: { path: string }) => r.path)).toEqual(['out']);
    expect(e.status.message).toMatch(/out: not a regular file/);
    rmSync(join(p.clone, 'out'));                                   // gone here: nothing is refused any more
    await e.sync();
    expect(e.status.refused).toEqual([]);
    expect(e.status.message).toBe('');
    e.stop();
  });

  it('a round that cannot reach the server says so, whoever started it (a save, Sync Now — not only the watch loop)', async () => {
    const p = await project('unreachable', { 'a.txt': 'a\n' });
    const e = new SyncEngine({ dir: p.clone, host: 'http://127.0.0.1:9', project: p.key, remote: 'origin', auth, client: 'a laptop', app: 'vscode' });
    await expect(e.sync()).rejects.toThrow(/cannot reach/);
    expect(e.status.state).toBe('offline');
    e.stop();
  });

  /**
   * overlyx.app is behind Caddy: for the ~20 s of every deploy's restart Caddy answers 502 with an
   * empty body. That is the server out of reach, not an error — the week to 5 Dec 2026 counted 88
   * "extension-sync failed", one per synced clone per restart. `http` says which answer it was (the
   * statistics' class), null when the failure was on this computer.
   */
  it('a server restarting behind its proxy (502) is out of reach, not an error; its own error and a failure here are errors', async () => {
    const p = await project('restart', { 'a.txt': 'a\n' });
    const upstream = new URL(host);
    let answer: 'pass' | 'down' | 'broken' = 'pass';
    const proxy = http.createServer((req, res) => {
      if (answer === 'down') { res.writeHead(502); res.end(); return; }   // (Caddy: the upstream refused the connection)
      if (answer === 'broken') { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'something broke' })); return; }
      const up = http.request({ host: upstream.hostname, port: upstream.port, path: req.url, method: req.method, headers: req.headers }, r => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
      req.pipe(up);
    });
    await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
    const e = new SyncEngine({ dir: p.clone, host: `http://127.0.0.1:${(proxy.address() as { port: number }).port}`, project: p.key, remote: 'origin', auth, client: 'a laptop', app: 'vscode' });
    try {
      await e.sync();
      expect(e.status.state).toBe('idle');
      answer = 'down';
      writeFileSync(join(p.clone, 'a.txt'), 'a, saved during the restart\n');
      await expect(e.sync()).rejects.toThrow(/not answering just now \(502 Bad Gateway\)/);
      expect(e.status).toMatchObject({ state: 'offline', http: 502 });
      answer = 'broken';
      await expect(e.sync()).rejects.toThrow(/something broke/);
      expect(e.status).toMatchObject({ state: 'error', http: 500 });
      answer = 'pass';
      await e.sync();                                               // back: what was saved meanwhile goes up
      expect(e.status.state).toBe('idle');
      expect(p.server('a.txt')).toBe('a, saved during the restart\n');
      rmSync(join(p.clone, '.git', 'overlyx-sync', 'state.json'));   // a failure here: not an answer of the server
      mkdirSync(join(p.clone, '.git', 'overlyx-sync', 'state.json'));
      await expect(e.sync()).rejects.toThrow();
      expect(e.status).toMatchObject({ state: 'error', http: null });
    } finally {
      e.stop();
      proxy.closeAllConnections();
      await new Promise<void>(resolve => proxy.close(() => resolve()));
    }
  });

  /**
   * The server takes PUSHES_AT_ONCE pushes of one project at a time and answers the next with 429
   * (server sync.ts) — after a restart a person's clones come back together. Busy, not broken: it was
   * an error with a red icon; now it is out of reach for a moment and the save goes up at the retry.
   */
  it('a server busy with other pushes (429) is out of reach for a moment, not an error; the save goes up at the retry', async () => {
    const p = await project('busy', { 'a.txt': 'a\n' });
    const upstream = new URL(host);
    let busy = false;
    const proxy = http.createServer((req, res) => {
      if (busy && req.method === 'POST' && req.url?.startsWith('/git/api/sync/push')) {
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '5' });
        res.end(JSON.stringify({ error: 'too many pushes at once — try again in a moment' }));
        return;
      }
      const up = http.request({ host: upstream.hostname, port: upstream.port, path: req.url, method: req.method, headers: req.headers }, r => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
      req.pipe(up);
    });
    await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
    const e = new SyncEngine({ dir: p.clone, host: `http://127.0.0.1:${(proxy.address() as { port: number }).port}`, project: p.key, remote: 'origin', auth, client: 'a laptop', app: 'vscode' });
    try {
      await e.sync();
      busy = true;
      writeFileSync(join(p.clone, 'a.txt'), 'a, saved while the server was busy\n');
      await expect(e.sync()).rejects.toThrow(/is busy \(too many pushes at once — try again in a moment\) — trying again$/);
      expect(e.status).toMatchObject({ state: 'offline', http: 429 });
      expect(p.server('a.txt')).toBe('a\n');
      busy = false;
      await e.sync();
      expect(e.status.state).toBe('idle');
      expect(p.server('a.txt')).toBe('a, saved while the server was busy\n');
    } finally {
      e.stop();
      proxy.closeAllConnections();
      await new Promise<void>(resolve => proxy.close(() => resolve()));
    }
  });
});

describe('a file larger than the sync carries (20 MB)', () => {
  const big = (fill: number) => Buffer.alloc(21 * 1024 * 1024, fill);

  it('grown past it on the server: the clone keeps its copy, and an edit of that copy does not replace the server\'s file', async () => {
    const p = await project('grown', { 'data.bin': 'small\n', 'a.txt': 'a\n' });
    const e = p.engine('a laptop');
    await e.sync();
    writeFileSync(join(p.dir, 'data.bin'), big(1));                // an upload in the browser, a job on the server
    await e.sync();
    expect(p.local('data.bin')).toBe('small\n');                    // not taken for removed on the server
    expect(e.status.large).toEqual(['data.bin']);
    writeFileSync(join(p.clone, 'data.bin'), 'small, edited here\n');
    await e.sync();
    expect(readFileSync(join(p.dir, 'data.bin')).length).toBe(21 * 1024 * 1024);
    expect(p.local('data.bin')).toBe('small, edited here\n');
    // small again on the server, changed there too: both changes meet as any other — the edit here is kept beside it
    writeFileSync(join(p.dir, 'data.bin'), 'small, changed on the server\n');
    const back = await e.sync();
    expect(p.local('data.bin')).toBe('small, changed on the server\n');
    expect(back.conflicts).toEqual([expect.objectContaining({ path: 'data.bin', kind: 'copy' })]);
    expect(readFileSync(join(p.clone, back.conflicts[0].copy!), 'utf8')).toBe('small, edited here\n');
    expect(e.status.large).toEqual([]);
    e.stop();
  });

  it('an older engine that sends its copy all the same is refused: the server\'s large file stays', async () => {
    const p = await project('grown-old', { 'data.bin': 'small\n' });
    const base = (await import('node:crypto')).createHash('sha1').update('blob 6\0small\n').digest('hex');
    writeFileSync(join(p.dir, 'data.bin'), big(2));
    const res = await fetch(`${host}/git/api/sync/push`, { method: 'POST', headers: { Authorization: basic(auth.username, auth.token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: p.key, files: [{ path: 'data.bin', base, baseText: 'small\n', text: 'small, edited in the clone\n' }] }) });
    const { results } = await res.json() as { results: { status: string; error?: string }[] };
    expect(results[0]).toMatchObject({ status: 'error', error: expect.stringMatching(/larger than 20 MB/) });
    expect(readFileSync(join(p.dir, 'data.bin')).length).toBe(21 * 1024 * 1024);
  });

  it('grown past it here: said in the status, the server keeps the version it has', async () => {
    const p = await project('grown-here', { 'data.bin': 'small\n' });
    const e = p.engine('a laptop');
    await e.sync();
    writeFileSync(join(p.clone, 'data.bin'), big(3));
    await e.sync();
    expect(e.status.large).toEqual(['data.bin']);
    expect(p.server('data.bin')).toBe('small\n');
    writeFileSync(join(p.clone, 'data.bin'), 'small again\n');     // small enough again: it syncs
    await e.sync();
    expect(e.status.large).toEqual([]);
    expect(p.server('data.bin')).toBe('small again\n');
    e.stop();
  });
});

/**
 * Convergence: a change is carried once, and then every round is quiet. The service log showed single
 * files "applied" a hundred times a day (28 Nov 2026) — were two engines, or the server's open
 * document and a clone, sending one file back and forth? A round that moves nothing must follow at
 * once, whatever the file is: with or without a final newline, CRLF line ends, a document that is
 * open in the server's editor while the clone's version arrives (its writer must not re-spell it).
 */
describe('two clones and the server converge', () => {
  const tex = (...paras: string[]) => `\\documentclass{article}\n\\begin{document}\n\n${paras.join('\n\n')}\n\n\\end{document}\n`;
  const moved = (c: { sent: unknown[]; received: unknown[]; conflicts: unknown[] }) => c.sent.length + c.received.length + c.conflicts.length;

  async function settle(a: InstanceType<typeof SyncEngine>, b: InstanceType<typeof SyncEngine>) {
    const rounds: number[] = [];
    for (let i = 0; i < 6; i++) rounds.push(moved(await a.sync()) + moved(await b.sync()));
    return rounds;
  }

  it('one push, one download, then quiet — for every kind of file, also while its document is open on the server', async () => {
    const files: Record<string, string> = {
      'notes.py': lines(5),
      'no-newline.json': '{"a": 1}',
      'crlf.txt': 'one\r\ntwo\r\n',
      'README.md': '# Title\n\nA paragraph with *emphasis* and a list:\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n',
      'main.tex': tex('First paragraph.', 'Second paragraph, with $x^2$.'),
    };
    const p = await project('converge', files);
    const a = p.engine('laptop'), b = p.engine('desktop', await p.second());
    expect((await settle(a, b)).slice(1)).toEqual([0, 0, 0, 0, 0]);
    const applied = vi.spyOn(console, 'log');
    const pushes = () => applied.mock.calls.filter(c => String(c[0]).startsWith('[sync]')).length;

    // each file edited in the laptop's clone, the documents while they are open in the server's editor
    const md = await manager.open(`${p.key}/README.md`), doc = await manager.open(`${p.key}/main.tex`);
    const edits: Record<string, string> = {
      'notes.py': lines(5, { 2: 'line 2, edited' }),
      'no-newline.json': '{"a": 2}',
      'crlf.txt': 'one\r\ntwo, edited\r\n',
      'README.md': files['README.md'].replace('A paragraph', 'An edited paragraph').replace('| 1 | 2 |', '| 1 | 3 |'),
      'main.tex': tex('First paragraph,   edited\n(with a line break in the source).', 'Second paragraph, with $x^2$.'),
    };
    for (const [rel, text] of Object.entries(edits)) {
      const before = pushes();
      writeFileSync(join(p.clone, rel), text);
      const rounds = await settle(a, b);
      // the laptop sends it, the desktop takes it, and nothing moves after that
      expect([rel, rounds], `${rel}: rounds until quiet`).toEqual([rel, [2, 0, 0, 0, 0, 0]]);
      expect([rel, pushes() - before]).toEqual([rel, 1]);
      // the bytes written in the clone are what all three hold
      expect([rel, p.server(rel)]).toEqual([rel, text]);
      expect([rel, readFileSync(join(ROOT, 'clones', 'converge-2', rel), 'utf8')]).toEqual([rel, text]);
      expect([rel, p.local(rel)]).toEqual([rel, text]);
    }
    expect(md.toText()).toContain('An edited paragraph');
    expect(doc.toText()).toContain('edited');
    applied.mockRestore();
    a.stop(); b.stop();
  });
});
