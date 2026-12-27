import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Bridge, type BridgeDelegate } from '../packages/vscode/src/host/bridge.ts';
import { buildMeta } from '../packages/vscode/src/host/meta.ts';
import { graphicsUrl, fileUrl, type DocMeta } from '../packages/client/src/api.ts';
import { noteGraphicsVersion } from '../packages/client/src/projectevents.ts';
import { editorContext, figureUrl, resolveDocPath } from '../packages/client/src/editor/context.ts';

const fixtures = new URL('../packages/vscode/test/fixtures/', import.meta.url);
const png = fs.readFileSync(new URL('graphics.png', fixtures));
let workspace: string, root: string, bridge: Bridge;

beforeAll(async () => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'overlyx-graphics-'));
  root = path.join(workspace, 'paper');
  fs.mkdirSync(path.join(root, 'chapters'), { recursive: true });
  fs.mkdirSync(path.join(workspace, 'figures'));
  fs.writeFileSync(path.join(root, 'local.png'), png);
  fs.writeFileSync(path.join(workspace, 'figures', 'plot #1.png'), png);
  fs.copyFileSync(new URL('graphics.pdf', fixtures), path.join(workspace, 'figures', 'plot.pdf'));
  fs.writeFileSync(path.join(workspace, 'private.txt'), 'not an image');
  bridge = new Bridge({ projectRoot: project => project === 'paper' ? root : undefined, cacheDir: () => path.join(workspace, 'cache') } as BridgeDelegate);
  await bridge.start();
});
afterAll(() => { bridge?.dispose(); if (workspace) fs.rmSync(workspace, { recursive: true, force: true }); });

describe('a figure written again', () => {
  const listen = async () => {
    const got: { path: string; v: number }[] = [], stop = new AbortController();
    const res = await fetch(`${bridge.base}/api/projects/paper/events`, { signal: stop.signal });
    void (async () => { let buf = ''; try { for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) { buf += Buffer.from(c).toString(); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 2); if (l.startsWith('data: ')) got.push(JSON.parse(l.slice(6))); } } } catch { /* closed */ } })();
    const until = async (p: string) => { for (let i = 0; i < 80; i++) { const e = got.find(x => x.path === p); if (e) return e; await new Promise(r => setTimeout(r, 100)); } throw new Error(`no event for ${p}: ${JSON.stringify(got)}`); };
    return { got, until, close: () => stop.abort() };
  };
  const show = (rel: string) => fetch(bridge.base + graphicsUrl('paper', rel));

  it('is reported above the document folder, behind a symlinked folder, and when it is there at last; and to who listens later', async () => {
    const shared = path.join(workspace, 'elsewhere');
    fs.mkdirSync(shared);
    fs.symlinkSync(shared, path.join(root, 'linked'));
    for (const f of [path.join(workspace, 'figures', 'live.png'), path.join(shared, 'plot.png')]) fs.writeFileSync(f, png);
    expect((await show('../figures/live.png')).status).toBe(200);
    expect((await show('linked/plot')).status).toBe(200);
    expect((await show('../figures/later.png')).status).toBe(404);
    const a = await listen();
    // (replaced as many tools do: a new file moved over the old one)
    fs.writeFileSync(path.join(workspace, 'figures', 'live.tmp'), Buffer.concat([png, Buffer.from('x')]));
    fs.renameSync(path.join(workspace, 'figures', 'live.tmp'), path.join(workspace, 'figures', 'live.png'));
    fs.writeFileSync(path.join(shared, 'plot.png'), Buffer.concat([png, Buffer.from('y')]));
    fs.writeFileSync(path.join(workspace, 'figures', 'later.png'), png);
    const first = await a.until('../figures/live.png');
    await a.until('linked/plot'); await a.until('../figures/later.png');
    a.close();
    const b = await listen();
    expect((await b.until('../figures/live.png')).v).toBe(first.v);
    b.close();
  }, 20_000);

  it('is never answered from the browser\'s cache: asked each time, 304 while it is the same', async () => {
    const r = await show('local.png'), tag = r.headers.get('etag')!;
    expect(r.headers.get('cache-control')).toContain('no-cache');
    const again = () => fetch(bridge.base + graphicsUrl('paper', 'local.png'), { headers: { 'If-None-Match': tag } });
    expect((await again()).status).toBe(304);
    fs.utimesSync(path.join(root, 'local.png'), new Date(), new Date(Date.now() + 5000));
    expect((await again()).status).toBe(200);
  });

  it('keeps its new address wherever it is drawn next', () => {
    const before = figureUrl('versions', 'a/plot', '');
    noteGraphicsVersion('versions', 'a/plot.pdf', 42);
    expect(figureUrl('versions', 'a/plot', '')).toBe(before + '&v=42');
    expect(figureUrl('versions', '../a/plot', 'chapters')).toContain('&v=42');
    expect(figureUrl('versions', 'a/other', '')).not.toContain('&v=');
  });
});

describe('VS Code relative graphics paths', () => {
  it.each([
    ['local.png', ''],
    ['../local.png', 'chapters'],
    ['../figures/plot #1.png', ''],
    ['../../figures/plot #1.png', 'chapters'],
    ['../figures/plot #1', ''],
  ])('renders %s from document directory %s', async (filename, docDir) => {
    const response = await fetch(bridge.base + graphicsUrl('paper', resolveDocPath(filename, docDir)));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
  });

  it.each(['../figures/plot.pdf', '../figures/plot'])('converts a parent PDF figure to PNG: %s', async filename => {
    const response = await fetch(bridge.base + graphicsUrl('paper', resolveDocPath(filename, ''), 100));
    // (the bridge's answer says why a conversion failed — "spawn pdftocairo ENOENT" on a machine without
    // poppler-utils; a release run's log cannot be read without a login, its failure messages can)
    if (response.status !== 200) throw new Error(`the PDF figure was not converted (${response.status}): ${await response.text()}`);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await response.arrayBuffer()).subarray(0, 8)).toEqual(png.subarray(0, 8));
  });

  it('reports a missing parent image without substituting a file in the paper folder', async () => {
    const response = await fetch(bridge.base + graphicsUrl('paper', resolveDocPath('../missing.png', '')));
    expect(response.status).toBe(404);
  });

  it.each(['plot #1.png', 'plot #1'])('finds %s through a standalone document\'s parent graphicspath', async filename => {
    const previousMeta = editorContext.meta;
    try {
      editorContext.meta = buildMeta({
        ctx: { root, layoutDir: path.join(workspace, 'layouts') },
        project: 'paper', relPath: 'main.tex', isChild: false, fileText: null,
        lyx: { preamble: [], format: 620, body: [], trailer: [], header: { lines: [
          '\\textclass article', '\\begin_preamble',
          '\\graphicspath{{../missing/}{../figures/}}', '\\end_preamble',
        ] } },
      }) as unknown as DocMeta;
      expect(editorContext.meta.graphicsPath).toEqual(['../missing/', '../figures/']);
      const response = await fetch(bridge.base + figureUrl('paper', filename, ''));
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('image/png');
      expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
    } finally { editorContext.meta = previousMeta; }
  });

  it('keeps non-image reads, raw files and uploads bounded to the project', async () => {
    const nonImage = await fetch(bridge.base + graphicsUrl('paper', '../private.txt'));
    expect(nonImage.status).toBe(403);
    const nonImageAlt = await fetch(bridge.base + graphicsUrl('paper', 'missing.png', 1200, ['../private.txt']));
    expect(nonImageAlt.status).toBe(403);
    const raw = await fetch(bridge.base + fileUrl('paper', '../figures/plot.pdf'));
    expect(raw.status).toBe(403);
    const upload = await fetch(`${bridge.base}/api/projects/paper/upload?path=${encodeURIComponent('../outside.png')}`, { method: 'POST', body: png });
    expect(upload.status).toBe(400);
    expect(fs.existsSync(path.join(workspace, 'outside.png'))).toBe(false);
  });
});
