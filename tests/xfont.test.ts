/**
 * The everything font (core xfont.ts, server googlefonts.ts): one family made of its members' css2
 * slices by Unicode range — Google Sans Flex for Latin, Noto Sans for Greek and Cyrillic, Noto Sans
 * SC / JP / KR for CJK — fetched from Google only when a page asks for a slice; decks link the
 * members from Google Fonts.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';

const ROOT = vi.hoisted(() => {
  const r = require('node:path').join(require('node:os').tmpdir(), 'overlyx-xfont-test');
  process.env.OVERLYX_DATA_DIR = require('node:path').join(r, 'data');
  process.env.OVERLYX_PROJECTS_DIR = require('node:path').join(r, 'projects');
  return r;
});
rmSync(ROOT, { recursive: true, force: true });
const { googleFont, googleFontInfo, googleFontRoutes, setFetch, provideFaceFonts } = await import('../packages/server/src/googlefonts.ts');
const { XFONT_FAMILY, XFONT_MEMBERS, memberRange, parseUnicodeRange, subtractRanges, formatUnicodeRange, xfontDeckCss, xfontGoogleQuery } = await import('../packages/core/src/xfont.ts');
const { deckFontFor, fontResource, firstFontFamily } = await import('../packages/client/src/deliverable/deckfonts.ts');

/** css2's answer for a member: its slices as Google cuts them (a Latin one, a CJK one, …) */
const SLICES: Record<string, [string, string][]> = {
  'Google+Sans+Flex': [['latin', 'U+0000-00FF, U+0131, U+2000-206F'], ['nushu', 'U+2003, U+3000, U+3002, U+4E00, U+16FE1, U+1B170-1B2FB']],
  'Noto+Sans': [['latin', 'U+0000-00FF, U+0131'], ['greek', 'U+0370-0377, U+037A-037F, U+0384-038A'], ['cyrillic', 'U+0301, U+0400-045F']],
  'Noto+Sans+SC': [['han', 'U+4E00, U+4E0A, U+4E2D, U+6587'], ['punct', 'U+3000-3003, U+FF0C'], ['latin', 'U+0000-00FF']],
  'Noto+Sans+JP': [['kana', 'U+3041-3096, U+30A1-30FA'], ['latin', 'U+0000-00FF']],
  'Noto+Sans+KR': [['hangul', 'U+AC00-AC0F, U+D55C'], ['latin', 'U+0000-00FF']],
};
const css2 = (fam: string) => SLICES[fam].map(([name, range]) =>
  `/* ${name} */\n@font-face {\n  font-family: '${fam}';\n  font-style: normal;\n  font-weight: 100 900;\n  src: url(https://fonts.gstatic.com/s/${fam.toLowerCase()}/v1/${name}.woff2) format('woff2');\n  unicode-range: ${range};\n}\n`).join('');
const asked: string[] = [];
let base = '';
let server: import('node:http').Server;

beforeAll(async () => {
  setFetch((async (u: string) => {
    const url = String(u);
    asked.push(url);
    const fam = /css2\?family=([^:&]+):/.exec(url)?.[1];
    if (fam && SLICES[fam]) return new Response(css2(fam));
    if (url.startsWith('https://fonts.gstatic.com/')) return new Response(new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1]));
    return new Response('', { status: 404 });
  }) as typeof fetch);
  const app = express();
  app.use('/api', googleFontRoutes());
  server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/fonts/`;
});
afterAll(() => { server?.close(); rmSync(ROOT, { recursive: true, force: true }); });

describe('unicode ranges', () => {
  it('parses, narrows and writes css unicode-range lists', () => {
    expect(parseUnicodeRange('U+0131, U+0000-00FF, U+4??')).toEqual([[0, 0xff], [0x131, 0x131], [0x400, 0x4ff]]);
    expect(formatUnicodeRange(subtractRanges([[0, 0x2000]], [[0x100, 0x1ff]]))).toBe('U+0-FF, U+200-2000');
    const [, , sc, noto, gsf] = XFONT_MEMBERS;
    // (a CJK member keeps only its CJK; Google Sans Flex drops the CJK code points css2 lists in its Nüshu slice)
    expect(memberRange(sc, 'U+0000-00FF')).toBeNull();
    expect(memberRange(sc, 'U+3000-3003, U+4E00, U+FF0C')).toBe('U+3000-3003, U+4E00, U+FF0C');
    expect(memberRange(gsf, 'U+2003, U+3000, U+3002, U+4E00, U+16FE1')).toBe('U+2003, U+16FE1');
    expect(memberRange(gsf, 'U+0302-0303, U+0391-03A1, U+03B1-03C9, U+2016-2017')).toBe('U+302-303, U+2016-2017');
    expect(memberRange(noto, 'U+0000-00FF, U+0131')).toBeNull();
    expect(memberRange(noto, 'U+0301, U+0400-045F')).toBe('U+400-45F');
  });
});

describe('the everything font', () => {
  it('is first in the catalogue with Google Sans Flex\'s axes, which the font list shows as sliders', async () => {
    const cat = await (await fetch(base + 'catalog')).json() as { families: { f: string; a: { t: string }[] }[] };
    expect(cat.families.find(f => f.f === XFONT_FAMILY)?.a.map(a => a.t)).toEqual(['wght', 'wdth', 'opsz', 'slnt', 'ROND']);
    const info = (await googleFontInfo(XFONT_FAMILY.toLowerCase()))!;
    expect(info.axes.map(a => [a.tag, a.min, a.max])).toEqual([['wght', 1, 1000], ['wdth', 25, 151], ['opsz', 1, 144], ['slnt', -10, 0], ['ROND', 0, 100]]);
    expect(info.instances.map(i => i.coords.wght)).toEqual([100, 200, 300, 400, 500, 600, 700, 800, 900]);
  });

  it('is one family of its members\' slices by range, Google Sans Flex last (checked first), nothing downloaded yet', async () => {
    const f = (await googleFont(XFONT_FAMILY))!;
    expect(f.files.map(x => `${x.slug}/${x.range}`)).toEqual([
      'noto-sans-kr-web/U+AC00-AC0F, U+D55C',
      'noto-sans-jp-web/U+3041-3096, U+30A1-30FA',
      'noto-sans-sc-web/U+4E00, U+4E0A, U+4E2D, U+6587',
      'noto-sans-sc-web/U+3000-3003, U+FF0C',
      'noto-sans-web/U+370-377, U+37A-37F, U+384-38A',
      'noto-sans-web/U+400-45F',
      'google-sans-flex-web/U+0-FF, U+131, U+2000-206F',
      'google-sans-flex-web/U+2003, U+16FE1, U+1B170-1B2FB',
    ]);
    // (every axis of every member, as a browser asks)
    expect(asked.filter(u => u.includes('css2'))).toContain(`https://fonts.googleapis.com/css2?family=Google+Sans+Flex:${XFONT_MEMBERS[4].axes}&display=swap`);
    expect(asked.some(u => u.includes('gstatic'))).toBe(false);
    const css = await (await fetch(base + 'google.css?family=' + XFONT_FAMILY)).text();
    // (the same descriptors on every rule: one composite face, whose weight and width every member follows)
    expect(css.split('\n').every(l => l.includes('font-weight: 1 1000; font-stretch: 25% 151%;') && l.includes('font-style: normal'))).toBe(true);
    expect(css).toContain(`src: url(google/noto-sans-sc-web/s0.woff2) format('woff2'); unicode-range: U+4E00, U+4E0A, U+4E2D, U+6587;`);
    asked.length = 0;
    expect((await googleFont(XFONT_FAMILY))!.files).toHaveLength(8);
    expect(asked).toEqual([]);  // (the members' stylesheets are kept)
  });

  it('fetches a slice from Google the first time a page asks for it, and keeps it', async () => {
    asked.length = 0;
    const r = await fetch(base + 'google/noto-sans-sc-web/s0.woff2');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('font/woff2');
    expect(asked).toEqual(['https://fonts.gstatic.com/s/noto+sans+sc/v1/han.woff2']);
    expect(existsSync(join(ROOT, 'data', 'cache', 'google-fonts', 'noto-sans-sc-web', 's0.woff2'))).toBe(true);
    await fetch(base + 'google/noto-sans-sc-web/s0.woff2');
    expect(asked).toHaveLength(1);
    // (only the members' slices: no other folder or name)
    expect((await fetch(base + 'google/noto-sans-sc-web/s99.woff2')).status).toBe(404);
    expect((await fetch(base + 'google/some-font-web/s0.woff2')).status).toBe(404);
  });

  it('has no files for TeX yet: a PDF prints its text in the document\'s font', async () => {
    expect(await provideFaceFonts(`\\olfont{${XFONT_FAMILY}}{x}`, join(ROOT, 'build'))).toBeNull();
  });
});

describe('the everything font in a deck', () => {
  it('is the stack of its members, linked from Google Fonts in one stylesheet', () => {
    const d = deckFontFor({ f: XFONT_FAMILY, c: 'Sans Serif', a: [], w: [], i: false });
    expect(d.css).toBe(xfontDeckCss());
    expect(firstFontFamily(d.css!)).toBe(XFONT_FAMILY);
    expect(d.css).toBe(`${XFONT_FAMILY}, "Google Sans Flex", "Noto Sans", "Noto Sans SC", "Noto Sans JP", "Noto Sans KR", sans-serif`);
    const link = fontResource('<html><head></head></html>', d.css, d.google);
    expect(link).toBe(`<link href="https://fonts.googleapis.com/css2?${xfontGoogleQuery()}&display=swap" rel="stylesheet">`);
    expect(link).toContain('family=Google+Sans+Flex:opsz,slnt,wdth,wght,ROND@1..144,-10..0,25..151,1..1000,0..100&family=Noto+Sans:');
    expect(fontResource(`<html><head>${link}</head></html>`, d.css, d.google)).toBe('');
  });
});
