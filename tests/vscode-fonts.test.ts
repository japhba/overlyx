/**
 * Google fonts in the VS Code editors (vscode host/fonts.ts): the bridge asks the server's git API
 * with the sign-in, keeps what it got — font files for good, the rest a day — answers from that when
 * the server is away, and fetches My fonts' files as soon as the list is read (a family cut into
 * parts by Unicode range part by part, as pages ask).
 */
import { describe, it, expect, afterAll } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fontService } from '../packages/vscode/src/host/fonts.ts';

const dir = fs.mkdtempSync(path.join(process.env.OVERLYX_SCRATCH ?? os.tmpdir(), 'overlyx-vscode-fonts-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const asked: string[] = [];
let mine = ['Inter'];
let down = false;
const server = http.createServer((req, res) => {
  const u = new URL(req.url!, 'http://x');
  asked.push(`${req.method} ${u.pathname}${u.search}`);
  if (down || req.headers.authorization !== 'Basic dGVzdA==') { res.statusCode = down ? 502 : 401; res.end(); return; }
  const p = u.pathname.replace('/git/api/fonts/', '');
  if (p === 'catalog') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ axisNames: {}, families: [{ f: 'Inter' }] })); return; }
  // (Panacea: a family of parts by Unicode range, server googlefonts.ts xfontFont)
  if (p === 'google.css' && u.searchParams.get('family') === 'Panacea') { res.end(['s-1', 's-2'].map(f => `@font-face { font-family: "Panacea"; src: url(google/noto-sans-sc-web/${f}.woff2) format('woff2'); unicode-range: U+4E00; }`).join('\n')); return; }
  if (p === 'google.css') { res.end(`@font-face { font-family: "Inter"; src: url(google/inter/inter-var.ttf) format('truetype'); }`); return; }
  if (p === 'google/inter/inter-var.ttf' || p === 'google/noto-sans-sc-web/s-1.woff2') { res.end(Buffer.from([0, 1, 0, 0])); return; }
  if (p === 'mine') {
    if (req.method === 'PUT') { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => { mine = JSON.parse(b).fonts; res.end(JSON.stringify({ fonts: mine })); }); return; }
    res.end(JSON.stringify({ fonts: mine })); return;
  }
  res.statusCode = 404; res.end();
});
await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
afterAll(() => server.close());
const host = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const fonts = fontService(dir, async () => ({ host, authorization: 'Basic dGVzdA==' }));
const text = (r: { body: Buffer | string }) => r.body.toString();

describe('the bridge\'s fonts', () => {
  it('passes the stylesheet on, its files relative to it, and keeps the files', async () => {
    const css = await fonts('GET', 'google.css', '?family=Inter');
    expect(css.status).toBe(200);
    expect(text(css)).toContain('url(google/inter/inter-var.ttf)');
    const file = await fonts('GET', 'google/inter/inter-var.ttf', '');
    expect(file).toMatchObject({ status: 200, type: 'font/ttf' });
    expect(fs.existsSync(path.join(dir, 'files/inter/inter-var.ttf'))).toBe(true);
  });

  it('answers from what it kept while the server is away', async () => {
    down = true;
    try {
      expect(text(await fonts('GET', 'google/inter/inter-var.ttf', ''))).toBe('\0\u0001\0\0');
      expect(text(await fonts('GET', 'google.css', '?family=Inter'))).toContain('inter-var.ttf');
      expect((await fonts('GET', 'google/inter/other.ttf', '')).status).toBe(404);
    } finally { down = false; }
  });

  it('reads and changes My fonts, fetching their files', async () => {
    fs.rmSync(path.join(dir, 'files'), { recursive: true, force: true });
    fs.rmSync(path.join(dir, 'css'), { recursive: true, force: true });
    expect(JSON.parse(text(await fonts('GET', 'mine', '')))).toEqual({ fonts: ['Inter'] });
    for (let i = 0; i < 50 && !fs.existsSync(path.join(dir, 'files/inter/inter-var.ttf')); i++) await new Promise(r => setTimeout(r, 20));
    expect(fs.existsSync(path.join(dir, 'files/inter/inter-var.ttf'))).toBe(true);
    expect(JSON.parse(text(await fonts('PUT', 'mine', '', { fonts: ['Inter', 'Lora'] })))).toEqual({ fonts: ['Inter', 'Lora'] });
    expect(mine).toEqual(['Inter', 'Lora']);
  });

  it('fetches a family cut into parts by Unicode range part by part as pages ask, not all of it for My fonts', async () => {
    mine = ['Inter', 'Panacea'];
    asked.length = 0;
    await fonts('GET', 'mine', '');
    for (let i = 0; i < 50 && !asked.some(a => a.includes('family=Panacea')); i++) await new Promise(r => setTimeout(r, 20));
    await new Promise(r => setTimeout(r, 100));
    expect(asked.some(a => a.includes('family=Panacea'))).toBe(true);
    expect(asked.filter(a => a.includes('noto-sans-sc-web'))).toEqual([]);
    expect(await fonts('GET', 'google/noto-sans-sc-web/s-1.woff2', '')).toMatchObject({ status: 200, type: 'font/woff2' });
    expect(fs.existsSync(path.join(dir, 'files/noto-sans-sc-web/s-1.woff2'))).toBe(true);
    mine = ['Inter'];
  });

  it('signed in nowhere: the catalogue says so', async () => {
    const none = fontService(dir, async () => null);
    expect(JSON.parse(text(await none('GET', 'catalog', '')))).toMatchObject({ families: [], signin: true });
    expect((await none('GET', 'mine', '')).status).toBe(401);
  });
});
