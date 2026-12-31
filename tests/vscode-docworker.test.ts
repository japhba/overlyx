/**
 * The VS Code extension's document worker (packages/vscode/src/host/docClient.ts): the bundled thread
 * answers as the engine in this thread does, sees unsaved texts of other open files, is replaced when
 * it dies with nothing lost, and a document changed while it worked is never overwritten with a result
 * made from its older text.
 */
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import esbuild from 'esbuild';

let doc: any;
vi.mock('vscode', () => ({
  Range: class {}, EndOfLine: { LF: 1, CRLF: 2 }, commands: { getCommands: async () => [] },
  WorkspaceEdit: class { t = ''; replace(_u: unknown, _r: unknown, t: string) { this.t = t; } },
  workspace: { onDidChangeTextDocument: () => ({ dispose() {} }), applyEdit: async (e: { t: string }) => { doc.text = e.t; doc.version++; doc.isDirty = true; return true; } },
}));
import { DocSession } from '../packages/vscode/src/host/session.ts';
import { EngineClient, useDocWorker } from '../packages/vscode/src/host/docClient.ts';
import { DocEngine } from '../packages/vscode/src/host/docEngine.ts';
import { documentModel } from '../packages/vscode/src/shared/documentModel.ts';
import { LYX_LAYOUTS } from './lyxlib';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'overlyx-docworker-'));
const script = path.join(root, 'doc-worker.cjs');
const ctx = { root, layoutDir: LYX_LAYOUTS };
const TEXT = '\\documentclass{article}\n\\input{macros}\n\\begin{document}\nOne $\\foo$.\n\nTwo.\n\nThree.\n\\end{document}\n';
let stop: { dispose(): void } | undefined;

beforeAll(async () => {
  fs.writeFileSync(path.join(root, 'macros.tex'), '\\newcommand{\\foo}{x}\n');
  fs.writeFileSync(path.join(root, 'main.tex'), TEXT);
  await esbuild.build({ entryPoints: [path.resolve('packages/vscode/src/host/docWorker.ts')], outfile: script, bundle: true, platform: 'node', format: 'cjs', target: 'node20', logLevel: 'silent' });
}, 60_000);
afterEach(() => stop?.dispose());
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const session = () => {
  doc = { text: TEXT, version: 1, isDirty: false, isClosed: false, eol: 1, lineCount: 1, uri: { fsPath: path.join(root, 'main.tex') }, getText() { return this.text; } };
  return new DocSession(doc, ctx, 'p', 'main.tex', path.join(root, 'recovery'));
};
const typed = (m: ReturnType<typeof documentModel>, from: string, to: string) => ({ ...m, pmDoc: JSON.parse(JSON.stringify(m.pmDoc).replace(from, to)) });

it('answers as the engine in this thread, errors included', async () => {
  stop = useDocWorker(script);
  const there = new EngineClient(ctx, 'p', 'main.tex'), here = new DocEngine(ctx, 'p', 'main.tex');
  const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
  expect(plain(await there.ask('parse', TEXT))).toEqual(plain(here.parse(TEXT)));
  expect(plain(await there.ask('meta', TEXT))).toEqual(plain(here.meta(TEXT)));
  expect(await there.ask('textMap', TEXT)).toEqual(here.textMap(TEXT));
  await expect(there.ask('mergeDisk', null as never, TEXT, TEXT, null)).rejects.toThrow();
  expect((await there.ask('open', TEXT)).headerLines.length).toBeGreaterThan(0);   // … and goes on
});

it('reads the unsaved text of other open files, until they close', async () => {
  stop = useDocWorker(script);
  const macros = { path: path.join(root, 'macros.tex'), doc: {}, version: 1, value: '\\newcommand{\\foo}{qqone}\n', text() { return this.value; } };
  let open = [macros];
  const e = new EngineClient({ ...ctx, openTexts: () => open }, 'p', 'main.tex');
  const macrosIn = async () => { e.cool(); return JSON.stringify(await e.ask('meta', TEXT)); };
  expect(await macrosIn()).toContain('qqone');
  macros.value = macros.value.replace('qqone', 'qqtwo'); macros.version++;
  expect(await macrosIn()).toContain('qqtwo');
  open = [];
  expect(await macrosIn()).not.toContain('qqtwo');
});

it('a document typed into while the worker had an update keeps both', async () => {
  stop = useDocWorker(script);
  const s = session(), r = await s.parseCurrent(), base = documentModel(r.pmDoc, r.headerLines), next = typed(base, 'Two.', 'Two, in the editor.');
  const done = s.applyPmUpdate(next.pmDoc, next.headerLines, base, { epoch: 'e', seq: 1 });
  setTimeout(() => { doc.text = doc.text.replace('Three.', 'Three, in the source.'); doc.version++; }, 0);
  expect(await done).toBe(true);   // the editor is sent the other change
  expect(doc.text).toContain('Two, in the editor.');
  expect(doc.text).toContain('Three, in the source.');
});

it('an update that was in before the editor closed is still written', async () => {
  stop = useDocWorker(script);
  const s = session(), r = await s.parseCurrent(), base = documentModel(r.pmDoc, r.headerLines);
  const one = typed(base, 'Two.', 'Two, first.'), two = typed(one, 'Two, first.', 'Two, second.');
  const done = s.applyPmUpdate(one.pmDoc, one.headerLines, base).then(() => s.applyPmUpdate(two.pmDoc, two.headerLines, one));
  s.dispose();
  await done;
  expect(doc.text).toContain('Two, second.');
});

it('a worker that dies is replaced and asked again; one that never starts is done without', async () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const mark = path.join(root, 'died');
  // dies at its 3rd message (the update), once
  const flaky = path.join(root, 'flaky.cjs');
  fs.writeFileSync(flaky, `let n = 0; const fs = require('fs'); require('node:worker_threads').parentPort.on('message', () => { if (++n === 3 && !fs.existsSync(${JSON.stringify(mark)})) { fs.writeFileSync(${JSON.stringify(mark)}, ''); process.exit(1); } }); require(${JSON.stringify(script)});`);
  for (const file of [flaky, path.join(root, 'missing.cjs')]) {
    stop = useDocWorker(file);
    const s = session(), r = await s.parseCurrent(), base = documentModel(r.pmDoc, r.headerLines);
    await s.toText();
    const next = typed(base, 'Two.', 'Two, kept.');
    await s.applyPmUpdate(next.pmDoc, next.headerLines, base);
    expect(doc.text).toBe(TEXT.replace('Two.', 'Two, kept.'));
    stop.dispose();
  }
  expect(fs.existsSync(mark)).toBe(true);
  quiet.mockRestore();
});
