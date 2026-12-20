/**
 * A headless Chrome (or Chromium, Edge, Brave) driven over the DevTools protocol, for the local
 * tool server's render_document (agents/render.ts). No Playwright in the extension: the browser
 * installed on the computer, spoken to through a pipe (--remote-debugging-pipe: NUL-separated JSON
 * on file descriptors 3 and 4 — no port, no WebSocket). OVERLYX_CHROME names a browser to use.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';

const NAMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable', 'brave-browser'];
const MAC_APPS = ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser'];
const WIN_PATHS = ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'];

const executable = (p: string): boolean => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } };

/** The browser render_document drives: OVERLYX_CHROME, else the first Chrome-like browser installed (null: none). */
export function findChrome(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  if (env.OVERLYX_CHROME) return env.OVERLYX_CHROME;
  if (platform === 'darwin') {
    for (const app of MAC_APPS) for (const root of ['/Applications', path.join(os.homedir(), 'Applications')]) {
      const p = path.join(root, `${app}.app/Contents/MacOS/${app}`);
      if (executable(p)) return p;
    }
    return null;
  }
  if (platform === 'win32') {
    for (const base of [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]) for (const rel of WIN_PATHS) {
      if (!base) continue;
      const p = path.join(base, rel);
      if (fs.existsSync(p)) return p;
    }
    return null;
  }
  for (const name of NAMES) for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    // (a snap's Chromium cannot read a profile under /tmp: the others first)
    if (dir && executable(path.join(dir, name)) && !dir.startsWith('/snap/')) return path.join(dir, name);
  }
  for (const name of NAMES) if (executable(path.join('/snap/bin', name))) return path.join('/snap/bin', name);
  return null;
}

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; method: string };
type EventListener = (method: string, params: any, sessionId?: string) => void;

/** One page (a target attached with flat sessions) of the browser. */
export interface CdpPage {
  send(method: string, params?: Record<string, unknown>): Promise<any>;
  /** a script's value (JSON-serialisable; promises awaited); throws its exception */
  evaluate<T = unknown>(expression: string): Promise<T>;
  on(listener: (method: string, params: any) => void): void;
}

export interface Chrome {
  newPage(): Promise<CdpPage>;
  close(): Promise<void>;
}

/** Starts the browser headless (a throw-away profile; closed by close(), or killed with this process). */
export async function launchChrome(exe: string, opts: { timeoutMs?: number } = {}): Promise<Chrome> {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'overlyx-render-'));
  const args = [
    '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-sync', '--disable-component-update', '--mute-audio',
    '--hide-scrollbars', '--disable-gpu', '--force-color-profile=srgb', '--font-render-hinting=none',
    // only 127.0.0.1 is visited: no proxy settings looked up — on a Linux desktop session they come
    // over D-Bus, and without an answering session bus the first request waited 23 s for its timeout —
    // and no keyring (the same)
    '--no-proxy-server', '--password-store=basic', '--use-mock-keychain',
    // (as root — a container — Chrome refuses to start sandboxed)
    ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
    'about:blank',
  ];
  const child: ChildProcess = spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true });
  let stderr = '';
  child.stderr!.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-4000); });
  const killNow = () => { try { child.kill('SIGKILL'); } catch { /* gone */ } };
  process.once('exit', killNow);
  const out = child.stdio[3] as Writable, input = child.stdio[4] as Readable;
  let nextId = 0;
  const pending = new Map<number, Pending>();
  const listeners = new Set<EventListener>();
  let exited: Error | null = null;
  const fail = (e: Error) => { exited ??= e; for (const p of pending.values()) p.reject(e); pending.clear(); };
  child.on('error', e => fail(new Error(`could not start ${exe}: ${e.message}`)));
  child.on('exit', code => fail(new Error(`the browser (${exe}) exited (${code})${stderr.trim() ? ': ' + stderr.trim().split('\n').slice(-3).join(' | ') : ''}`)));
  let buffer = '';
  input.on('data', (d: Buffer) => {
    buffer += d.toString('utf8');
    let i: number;
    while ((i = buffer.indexOf('\0')) >= 0) {
      const raw = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      const msg = JSON.parse(raw);
      if (typeof msg.id === 'number') {
        const p = pending.get(msg.id);
        if (!p) continue;
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}${msg.error.data ? ' (' + msg.error.data + ')' : ''}`));
        else p.resolve(msg.result);
      } else for (const l of listeners) l(msg.method, msg.params, msg.sessionId);
    }
  });
  input.on('error', () => { /* the exit says why */ });
  out.on('error', () => { /* the exit says why */ });
  const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> => {
    if (exited) return Promise.reject(exited);
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, method });
      out.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
    });
  };
  // the pipe answers once the browser is up
  const timeoutMs = opts.timeoutMs ?? 30_000;
  await Promise.race([
    send('Browser.getVersion'),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`the browser (${exe}) did not answer within ${timeoutMs / 1000} s`)), timeoutMs)),
  ]).catch(e => { killNow(); fs.rmSync(profile, { recursive: true, force: true }); throw e; });

  return {
    async newPage(): Promise<CdpPage> {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      return {
        send: (method, params) => send(method, params, sessionId),
        async evaluate<T>(expression: string): Promise<T> {
          const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'script failed');
          return r.result?.value as T;
        },
        on(listener) { listeners.add((method, params, sid) => { if (sid === sessionId) listener(method, params); }); },
      };
    },
    async close(): Promise<void> {
      process.removeListener('exit', killNow);
      if (!exited) {
        await Promise.race([send('Browser.close').catch(() => undefined), new Promise(r => setTimeout(r, 2000))]);
        if (child.exitCode === null) killNow();
      }
      fs.rmSync(profile, { recursive: true, force: true });
    },
  };
}
