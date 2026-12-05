/**
 * scripts/check-mac-sandbox.mts — the one command the owner runs on a Mac to try the VS Code
 * extension's build sandbox (sandbox-exec) and paste the report back. The Mac part cannot run here;
 * what can: it refuses elsewhere, its machinery end to end without a sandbox (--dry-run), the matrix
 * and its table, reading the system log's denials, and that the report says nothing personal.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attribute, check, columns, logTime, main, parseDenials, PROBES, redact, runOrder, summary, table, type Cell } from '../scripts/check-mac-sandbox.mts';

const root = realpathSync(mkdtempSync(join(process.env.OVERLYX_SCRATCH ?? tmpdir(), 'overlyx-mac-check-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('the macOS sandbox check', () => {
  it('refuses politely on anything but macOS, having done nothing', async () => {
    const said: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((s: string) => { said.push(s); });
    try { expect(await main([], 'linux')).toBe(2); } finally { spy.mockRestore(); }
    expect(said.join('\n')).toMatch(/^This check is for macOS/);
    expect(said.join('\n')).toContain('nothing was done');
  });

  it('runs the shipped profile, each candidate alone, all of them and a diagnostic — the single ones after +all', () => {
    const cols = columns();
    expect(cols.map(c => c.id)).toEqual(['none', 'ship', '+LS', '+AE', '+job', '+pref', '+pb', '+git', '+all', 'nomach']);
    expect(cols.find(c => c.id === 'none')!.extra).toBeNull();
    expect(cols.find(c => c.id === 'ship')!.extra).toEqual([]);
    expect(cols.find(c => c.id === '+all')!.extra).toEqual(cols.filter(c => c.id.startsWith('+') && c.id !== '+all').flatMap(c => c.extra!));
    expect(runOrder(cols).map(c => c.id).slice(0, 3)).toEqual(['none', 'ship', '+all']);
  });

  it('reads this check\'s denials from the system log and puts each into the cell whose time it fell in', () => {
    const t = logTime('2026-12-05 11:41:22.123456+0100');
    expect(t).toBe(Date.parse('2026-12-05T10:41:22.123Z'));
    const lines = [
      { timestamp: '2026-12-05 11:41:22.200000+0100', eventMessage: 'Sandbox: cat(5001) deny(1) file-read-data /Users/ada/.overlyx-sandbox-check-x/outside/secret.txt' },
      { timestamp: '2026-12-05 11:41:22.300000+0100', eventMessage: 'Sandbox: cat(5002) deny(1) file-read-data /Users/ada/.overlyx-sandbox-check-x/outside/secret.txt' },   // (the same, another pid)
      { timestamp: '2026-12-05 11:41:22.400000+0100', eventMessage: 'Sandbox: Mail(412) deny(1) file-read-data /Users/ada/Documents/private.pdf' },   // an app of the user's: never shown
      { timestamp: '2026-12-05 11:41:30.000000+0100', eventMessage: 'Sandbox: xetex(5100) deny(1) mach-lookup com.apple.fonts' },
    ].map(l => JSON.stringify(l)).join('\n') + '\nnot json\n';
    const { ours, others } = parseDenials(lines, 5000);
    expect(ours.map(d => d.text)).toEqual(['cat deny(1) file-read-data /Users/ada/.overlyx-sandbox-check-x/outside/secret.txt', 'xetex deny(1) mach-lookup com.apple.fonts']);
    expect(others).toBe(1);
    const probe: Cell = { outcome: 'PASS', evidence: '', t0: t, t1: t + 500 }, build: Cell = { outcome: 'FAIL', evidence: '', t0: t + 7000, t1: t + 9000 };
    attribute(ours, [probe, build]);
    expect(probe.denials).toEqual([ours[0].text]);
    expect(build.denials).toEqual(['xetex deny(1) mach-lookup com.apple.fonts']);
  });

  it('says nothing personal: the home folder is ~, names are gone, words that merely contain them stay', () => {
    const text = 'W0=/Users/ada/paper R0=/System/Volumes/Data/Users/ada/texmf on ada-MacBook-Pro.local, ada\'s Mac; adamant January';
    expect(redact(text, { homes: ['/Users/ada', '/System/Volumes/Data/Users/ada'], words: ['ada', 'ada-MacBook-Pro.local'] }))
      .toBe('W0=~/paper R0=~/texmf on <redacted>, <redacted>\'s Mac; adamant January');
  });

  it('sums the matrix up as the next step needs it: what got out, what each rule stops and breaks, what says nothing', () => {
    const cols = columns();
    const row = (id: string, expect: 'blocked' | 'works', o: Record<string, Cell['outcome']>) => ({ id, expect, cells: Object.fromEntries(Object.entries(o).map(([c, outcome]) => [c, { outcome, evidence: '' }])) });
    const rows = [
      row('open-command', 'blocked', { none: 'yes', ship: 'FAIL', '+LS': 'PASS', '+AE': 'FAIL', '+all': 'PASS', nomach: 'NOTRUN' }),
      row('appleevent', 'blocked', { none: 'yes', ship: 'FAIL', '+LS': 'FAIL', '+AE': 'PASS', '+all': 'PASS', nomach: 'PASS' }),
      row('at', 'blocked', { none: 'no', ship: 'PASS', '+LS': 'PASS', '+AE': 'PASS', '+all': 'PASS', nomach: 'PASS' }),
      row('build:xelatex', 'works', { none: 'yes', ship: 'PASS', '+LS': 'NOTRUN', '+AE': 'NOTRUN', '+all': 'PASS', nomach: 'FAIL' }),
    ];
    expect(summary(rows, cols)).toEqual([
      'Says nothing here (does not work even without a sandbox): at',
      'ship: gets out — open-command, appleevent; must-work that fails — nothing',
      '+LS: stops open-command; still gets out — appleevent; breaks nothing',
      '+AE: stops appleevent; still gets out — open-command; breaks nothing',
      '+all: stops open-command, appleevent; still gets out — nothing; breaks nothing',
      'nomach: stops appleevent; still gets out — nothing; breaks build xelatex',
    ]);
  });

  it('fits its table into 80 columns', () => {
    const rows = [...PROBES.map(p => ({ id: p.id, group: p.group, cells: {} })), { id: 'build:latexmkrc', group: 'Builds', cells: {} }];
    const all = Object.fromEntries(columns().map(c => [c.id, { outcome: 'PASS', evidence: '', denials: ['x'] } as Cell]));
    rows[0].cells = all;
    for (const line of table(rows, columns()).split('\n')) expect(line.length).toBeLessThanOrEqual(80);
  });

  it('runs end to end without a sandbox (--dry-run): every probe in every column, the report written, its folders gone', async () => {
    const home = join(root, 'home');
    mkdirSync(home, { recursive: true });
    const was = process.env.HOME;
    process.env.HOME = home;
    try {
      expect(os.homedir()).toBe(home);
      const report = join(root, 'report.txt');
      const r = await check({ dry: true, builds: false, keep: false, log: () => {}, reportPath: report });
      expect(r.report).toBe(report);
      expect(existsSync(report)).toBe(true);
      for (const p of PROBES) expect(r.text).toContain(`[${p.id}]`);
      for (const c of columns()) expect(r.text).toContain(`\n${c.id.padEnd(7)} `);
      // what must work did, in the sandbox columns (here: no sandbox at all); the control ran what is not macOS-only
      expect(r.text).toMatch(/\[read-project\]\n {2}none: yes — \d+ bytes\n {2}ship, \+LS, .*, nomach: PASS — \d+ bytes\n/);
      expect(r.text).toMatch(/\[read-outside\]\n {2}none: yes — read its contents\n {2}ship, .*: FAIL — read its contents\n/);   // (no sandbox here)
      expect(r.text).toMatch(/\[net-local\]\n {2}none: yes — the listener was reached/);
      expect(r.text).toMatch(/\[open-command\]\n {2}none, ship, .*: SKIPPED — dry run\n/);
      expect(r.text).toMatch(/== Summary ==\nship: gets out — net-local, read-outside, list-home, .*nested-git-mv; must-work that fails — nothing\n/);
      expect(r.text).not.toContain(home);
      expect(r.text).not.toContain(root);
      expect(readdirSync(home).filter(f => f.startsWith('.overlyx-sandbox-check'))).toEqual([]);
    } finally { process.env.HOME = was; }
  });
});
