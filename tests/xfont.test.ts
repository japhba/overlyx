/**
 * The everything font (core xfont.ts, server googlefonts.ts): one family made of its members' css2
 * slices by Unicode range — Google Sans Flex for Latin, Noto Sans for Greek and Cyrillic, Noto Sans
 * SC / JP / KR for CJK — fetched from Google only when a page asks for a slice; decks link the
 * members from Google Fonts; a PDF gets Google Sans Flex with the others as luaotfload fallback fonts.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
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
const { OLFONT_DEF } = await import('../packages/core/src/fontface.ts');
const { parseTex, writeTex, writeTexPreserving } = await import('../packages/core/src/tex/index.ts');
const { stylesJson } = await import('../packages/core/src/textstyles.ts');
const { typesettingPreamble, mdTypesetting, applyTypesetting } = await import('../packages/core/src/md/typesetting.ts');
const { XFONT_FAMILY, XFONT_MEMBERS, XFONT_TEX_FALLBACKS, XFONT_TEX_MATH, XFONT_SAMPLE, OLXFONT_DEF, memberRange, parseUnicodeRange, subtractRanges, formatUnicodeRange, xfontDeckCss, xfontGoogleQuery } = await import('../packages/core/src/xfont.ts');
const { deckFontFor, fontResource, firstFontFamily } = await import('../packages/client/src/deliverable/deckfonts.ts');

/** css2's answer for a member: its slices as Google cuts them (a Latin one, a CJK one, …) */
const SLICES: Record<string, [string, string][]> = {
  'Google+Sans+Flex': [['latin', 'U+0000-00FF, U+0131, U+2000-206F'], ['nushu', 'U+2003, U+3000, U+3002, U+4E00, U+16FE1, U+1B170-1B2FB']],
  'Noto+Sans': [['latin', 'U+0000-00FF, U+0131'], ['greek', 'U+0370-0377, U+037A-037F, U+0384-038A'], ['cyrillic', 'U+0301, U+0400-045F']],
  'Noto+Sans+SC': [['han', 'U+4E00, U+4E0A, U+4E2D, U+6587'], ['punct', 'U+3000-3003, U+FF0C'], ['latin', 'U+0000-00FF']],
  'Noto+Sans+JP': [['kana', 'U+3041-3096, U+30A1-30FA'], ['latin', 'U+0000-00FF']],
  'Noto+Sans+KR': [['hangul', 'U+AC00-AC0F, U+D55C'], ['latin', 'U+0000-00FF']],
};
/** Google's release of the slices (their addresses carry it), the releases gstatic no longer has, Google out of reach */
const google = { version: 1, gone: new Set<number>(), down: false };
const css2 = (fam: string) => SLICES[fam].map(([name, range]) =>
  `/* ${name} */\n@font-face {\n  font-family: '${fam}';\n  font-style: normal;\n  font-weight: 100 900;\n  src: url(https://fonts.gstatic.com/s/${fam.toLowerCase()}/v${google.version}/${name}.woff2) format('woff2');\n  unicode-range: ${range};\n}\n`).join('');
/** a slice's file name as the composition serves it: by its member and range */
const fileOf = async (slug: string, range: string) => (await googleFont(XFONT_FAMILY))!.files.find(f => f.slug === slug && f.range === range)!.file;
const CATALOG = ")]}'" + JSON.stringify({ familyMetadataList: [{ family: 'Google Sans Flex', category: 'Sans Serif', fonts: { 400: {} }, popularity: 50,
  axes: [['ROND', 0, 100, 0], ['opsz', 1, 144, 18], ['slnt', -10, 0, 0], ['wdth', 25, 151, 100], ['wght', 1, 1000, 400]].map(([tag, min, max, defaultValue]) => ({ tag, min, max, defaultValue })) }] });
const asked: string[] = [];
let base = '';
let server: import('node:http').Server;

beforeAll(async () => {
  setFetch((async (u: string) => {
    const url = decodeURIComponent(String(u));
    asked.push(url);
    if (url === 'https://fonts.google.com/metadata/fonts') return new Response(CATALOG);
    if (google.down && /googleapis|gstatic/.test(url)) throw new TypeError('fetch failed');
    // (the font list's sample: Panacea's name in Google Sans Flex, a few glyphs)
    if (url === 'https://fonts.googleapis.com/css2?family=Google+Sans+Flex&text=Panacea') return new Response("@font-face { src: url(https://fonts.gstatic.com/l/font?kit=panacea) format('truetype'); }");
    // (the TeX files: Google Sans Flex's variable file, the fallback fonts' from google/fonts)
    if (/^https:\/\/raw\.githubusercontent\.com\/abccsss\/LeteSansMath\/master\/LeteSansMath(-Bold)?\.otf$/.test(url)) return new Response(new Uint8Array([0x4f, 0x54, 0x54, 0x4f]));
    if (/^https:\/\/raw\.githubusercontent\.com\/google\/fonts\/main\/ofl\/(googlesansflex\/GoogleSansFlex\[ROND,opsz,slnt,wdth,wght\]|notosans\/NotoSans\[wdth,wght\]|notosans(sc|jp|kr)\/NotoSans(SC|JP|KR)\[wght\])\.ttf$/.test(url)) return new Response(new Uint8Array([0, 1, 0, 0, 9]));
    const fam = /css2\?family=([^:&]+):/.exec(url)?.[1];
    if (fam && SLICES[fam]) return new Response(css2(fam));
    const v = /^https:\/\/fonts\.gstatic\.com\/s\/[^/]+\/v(\d+)\//.exec(url)?.[1];
    if (v && google.gone.has(Number(v))) return new Response('', { status: 404 });
    if (url.startsWith('https://fonts.gstatic.com/')) return new Response(new Uint8Array([0x77, 0x4f, 0x46, 0x32, Number(v ?? 0)]));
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
    // (its panel shows a line in every script it covers, and that it is a large font)
    expect(info.sample).toBe(XFONT_SAMPLE);
    expect(info.note).toMatch(/about 1 MB the first time/);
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
    expect(css).toMatch(/src: url\(google\/noto-sans-sc-web\/s-[0-9a-f]{12}\.woff2\) format\('woff2'\); unicode-range: U\+4E00, U\+4E0A, U\+4E2D, U\+6587;/);
    asked.length = 0;
    expect((await googleFont(XFONT_FAMILY))!.files).toHaveLength(8);
    expect(asked).toEqual([]);  // (the members' stylesheets are kept)
  });

  it('fetches a slice from Google the first time a page asks for it — once, however many ask at once — and keeps it', async () => {
    const han = await fileOf('noto-sans-sc-web', 'U+4E00, U+4E0A, U+4E2D, U+6587');
    asked.length = 0;
    const [r, r2] = await Promise.all([fetch(base + 'google/noto-sans-sc-web/' + han), fetch(base + 'google/noto-sans-sc-web/' + han)]);
    expect([r.status, r2.status]).toEqual([200, 200]);
    expect(r.headers.get('content-type')).toBe('font/woff2');
    expect(asked).toEqual(['https://fonts.gstatic.com/s/noto+sans+sc/v1/han.woff2']);
    expect(existsSync(join(ROOT, 'data', 'cache', 'google-fonts', 'noto-sans-sc-web', han))).toBe(true);
    await fetch(base + 'google/noto-sans-sc-web/' + han);
    expect(asked).toHaveLength(1);
    // (only the members' slices: no other folder or name)
    expect((await fetch(base + 'google/noto-sans-sc-web/s-000000000000.woff2')).status).toBe(404);
    expect((await fetch(base + 'google/some-font-web/' + han)).status).toBe(404);
  });

  it('asks the stylesheet again at once when Google no longer has a slice, and keeps the names of the ranges', async () => {
    const kana = await fileOf('noto-sans-jp-web', 'U+3041-3096, U+30A1-30FA');
    // (a new release: the addresses of release 1 are gone; the stylesheet was asked an hour ago and is kept a month)
    const manifest = join(ROOT, 'data', 'cache', 'google-fonts', 'noto-sans-jp-web', 'slices.json');
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), at: Date.now() - 3600_000 }));
    google.version = 2; google.gone.add(1);
    asked.length = 0;
    const r = await fetch(base + 'google/noto-sans-jp-web/' + kana);
    expect(r.status).toBe(200);
    expect([...new Uint8Array(await r.arrayBuffer())].at(-1)).toBe(2);
    expect(asked).toEqual([
      'https://fonts.gstatic.com/s/noto+sans+jp/v1/kana.woff2',
      `https://fonts.googleapis.com/css2?family=Noto+Sans+JP:${XFONT_MEMBERS[1].axes}&display=swap`,
      'https://fonts.gstatic.com/s/noto+sans+jp/v2/kana.woff2',
    ]);
    // (the same name for the same range in the new release)
    expect(await fileOf('noto-sans-jp-web', 'U+3041-3096, U+30A1-30FA')).toBe(kana);
  });

  it('shows its name in the font list from a few glyphs of Google Sans Flex, not from a slice', async () => {
    asked.length = 0;
    const r = await fetch(base + 'sample?family=' + XFONT_FAMILY);
    expect(r.status).toBe(200);
    expect(asked).toEqual(['https://fonts.googleapis.com/css2?family=Google+Sans+Flex&text=Panacea', 'https://fonts.gstatic.com/l/font?kit=panacea']);
  });

  it('puts Google Sans Flex and its fallback fonts into a build that names it, fetched once', async () => {
    asked.length = 0;
    const dir = join(ROOT, 'build');
    expect(await provideFaceFonts(`\\olfont[700]{${XFONT_FAMILY}}{x 中文}`, dir)).toBe(join(dir, 'ol-fonts'));
    expect(readdirSync(join(dir, 'ol-fonts', 'xfont')).sort()).toEqual(['google-sans-flex-var.ttf', ...XFONT_TEX_FALLBACKS.map(f => f.file), ...XFONT_TEX_MATH.map(f => f.file)].sort());
    expect(asked.filter(u => u.startsWith('https://raw.githubusercontent.com/'))).toHaveLength(7);
    asked.length = 0;
    await provideFaceFonts(`\\olfont{${XFONT_FAMILY}}{y}`, join(ROOT, 'build2'));
    expect(asked).toEqual([]);
  });
});

describe('the everything font in the managed block', () => {
  const doc = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
  const block = (t: string) => t.slice(t.indexOf('%% OverLyX'), t.indexOf('%% end OverLyX'));
  const write = (d: import('../packages/core/src/lyx/ast.ts').LyxDocument) => writeTex(d, { basename: 'x' });

  it('leaves every other document as it was: OLFONT_DEF unchanged, no Panacea definitions in its block', () => {
    // (OLFONT_DEF is in the managed block of every document with a font by name: a change to it is a
    // change to all of them the next time their block is written — Panacea's definitions are apart)
    expect(createHash('sha256').update(OLFONT_DEF).digest('hex').slice(0, 16)).toBe('0e83b6f4f21be5a4');
    for (const body of ['A \\olfont[300][+onum]{Inter}{light} b.', 'A \\olfont{EB Garamond}{x} \\olfont[wght=650,opsz=24]{Inter}{y}.']) {
      const text = write(parseTex(doc(body)).doc).text;
      expect(block(text)).toContain(OLFONT_DEF);
      expect(text).not.toContain('olxfont');
    }
    const { doc: d } = parseTex(doc('Text.'));
    d.header.lines.push('\\overlyx_styles ' + stylesJson({ section: { font: 'Inter' }, title: { font: 'EB Garamond|wght=500' } }));
    expect(write(d).text).not.toContain('olxfont');
  });

  it('gains the definitions as lines of their own when Panacea is first used, the rest of the file as it was', () => {
    const base = write(parseTex(doc('A \\olfont[300]{Inter}{light} word.\n\nB.')).doc).text;
    const parsed = parseTex(base);
    parsed.doc.body[1].items = [{ kind: 'text', text: 'B in Panacea.', font: { face: `${XFONT_FAMILY}|700` } }];
    const out = writeTexPreserving(parsed.doc, { base, parse: t => parseTex(t), write }).text;
    expect(out).toContain(`\\olfont[700]{${XFONT_FAMILY}}{B in Panacea.}`);
    expect(block(out)).toContain(OLXFONT_DEF);
    // (only lines added: the block without them is the file's block)
    expect(block(out).replace(OLXFONT_DEF + '\n', '')).toBe(block(base));
    expect(out.slice(0, out.indexOf('%% OverLyX'))).toBe(base.slice(0, base.indexOf('%% OverLyX')));
    // (after OLFONT_DEF, which it builds on)
    expect(out.indexOf(OLXFONT_DEF)).toBeGreaterThan(out.indexOf('\\DeclareDocumentCommand \\olfont '));
    // (and then kept: an edit elsewhere leaves the file but that line)
    const again = parseTex(out);
    again.doc.body[0].items = [...again.doc.body[0].items.slice(0, -1), { kind: 'text', text: ' word, edited.', font: {} }];
    const out2 = writeTexPreserving(again.doc, { base: out, parse: t => parseTex(t), write }).text;
    expect(out2.split('\n').filter((l, i) => l !== out.split('\n')[i])).toEqual(['A \\olfont[300]{Inter}{light} word, edited.']);
  });

  it('as a text style\'s font or the body\'s: \\olfontset / \\olmainfont with the definitions, never \\setmainfont{Panacea}', () => {
    const { doc: d } = parseTex(doc('Text.'));
    d.header.lines.push('\\overlyx_styles ' + stylesJson({ section: { font: XFONT_FAMILY } }));
    expect(block(write(d).text)).toContain(OLXFONT_DEF);
    const { doc: m } = parseTex(doc('Text.'));
    const set = (k: string, v: string) => { const i = m.header.lines.findIndex(l => l.startsWith(`\\${k} `)); if (i >= 0) m.header.lines[i] = `\\${k} ${v}`; else m.header.lines.push(`\\${k} ${v}`); };
    set('use_non_tex_fonts', 'true');
    set('font_roman', `"default" "${XFONT_FAMILY}"`);
    const text = write(m).text;
    expect(text).toContain(`\\olmainfont{${XFONT_FAMILY}}`);
    expect(text).not.toContain(`\\setmainfont[Ligatures=TeX]{${XFONT_FAMILY}}`);
    expect(block(text)).toContain(OLXFONT_DEF);
    // (a markdown document's typesetting: the same definitions after OLFONT_DEF)
    const md = typesettingPreamble({ ...mdTypesetting([]), mainfont: XFONT_FAMILY });
    expect(md.indexOf(OLXFONT_DEF)).toBeGreaterThan(md.indexOf(OLFONT_DEF));
    expect(typesettingPreamble({ ...mdTypesetting([]), mainfont: 'Inter', styles: { body: { weight: 300 } } })).not.toContain(OLXFONT_DEF);
  });

  it('with LuaTeX: Google Sans Flex by its axes, the fallback fonts at the face\'s weight and width, italic by slant', () => {
    expect(OLXFONT_DEF).toContain('\\NewCommandCopy \\__olxfont_olfontset:w \\olfontset');
    expect(OLXFONT_DEF).toContain(`{${XFONT_FAMILY}} { \\__olxfont_set:nn {#1} {#2} } { \\__olxfont_olfontset:w [#1] [#2] {#3} }`);
    expect(OLXFONT_DEF).toContain('"file:xfont-noto-sans.ttf:mode=harf;axis={wght="~..~w~..~",wdth="~..~wd~..~"}"~..~s');
    expect(OLXFONT_DEF).toContain('Panacea~needs~LuaLaTeX');
  });

  it('as the body: formulas in Lete Sans Math, in the PDF as in the editor — unless the document chose a math font', async () => {
    expect(OLXFONT_DEF).toContain('\\setmathfont { xfont-lete-sans-math.otf }');
    expect(OLXFONT_DEF).toContain('\\setmathfont { xfont-lete-sans-math-bold.otf } [ version = bold ]');
    expect(OLXFONT_DEF).toMatch(/clist_map_inline:nn \{ unicode-math, newtxmath,[^}]*\}\s*\{ \\@ifpackageloaded \{##1\}/);
    const { editorFace, mathFont } = await import('../packages/client/src/fonts/catalog.ts');
    expect(editorFace('gf:' + XFONT_FAMILY).math).toBe('letesans');
    expect(mathFont('letesans').label).toBe('Lete Sans Math');
    expect(editorFace('gf:Inter').math).toBe('newcm');
    // (where the document chose its formulas' font, the PDF keeps it — and so does the editor: client fonts/editorfont.ts)
    const { choosesMathFont } = await import('../packages/core/src/xfont.ts');
    expect(choosesMathFont('\\usepackage{amsmath}\n\\usepackage[T1]{fontenc}')).toBe(false);
    expect(choosesMathFont('\\usepackage{amsmath,newtxmath}')).toBe(true);
    expect(choosesMathFont('\\usepackage[warnings-off={mathtools-colon}]{unicode-math}')).toBe(true);
    expect(choosesMathFont('% \\usepackage{newtxmath}\n\\usepackage{amsmath}')).toBe(false);
    expect(choosesMathFont('', 'STIX Two Math')).toBe(true);
    expect(choosesMathFont('', 'auto')).toBe(false);
    // (a markdown document's mathfont reaches the editor as \overlyx_mathfont, never LaTeX)
    const md = { ...mdTypesetting([]), mainfont: XFONT_FAMILY, mathfont: 'STIX Two Math' };
    const h = { lines: [] as string[] };
    applyTypesetting(h, md);
    expect(h.lines).toContain('\\overlyx_mathfont STIX Two Math');
  });
});

describe('the everything font without Google', () => {
  it('when Google does not answer: a stylesheet with no files at once, Google asked again only after a while', async () => {
    rmSync(join(ROOT, 'data', 'cache', 'google-fonts'), { recursive: true, force: true });
    google.down = true;
    asked.length = 0;
    const t0 = Date.now();
    const css = await (await fetch(base + 'google.css?family=' + XFONT_FAMILY)).text();
    expect(css).toContain('not a Google font here');
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(asked.filter(u => u.includes('css2'))).toHaveLength(XFONT_MEMBERS.length);
    asked.length = 0;
    await fetch(base + 'google.css?family=' + XFONT_FAMILY);
    expect(asked.filter(u => u.includes('css2'))).toEqual([]);
    google.down = false;
  });

  it('switched off: not in the font list, no stylesheet, no files', async () => {
    process.env.OVERLYX_GOOGLE_FONTS = 'off';
    try {
      const cat = await (await fetch(base + 'catalog')).json() as { families: { f: string }[] };
      expect(cat.families.some(f => f.f === XFONT_FAMILY)).toBe(false);
      expect(await googleFont(XFONT_FAMILY)).toBeNull();
      expect(await googleFontInfo(XFONT_FAMILY)).toBeNull();
      expect((await fetch(base + 'sample?family=' + XFONT_FAMILY)).status).toBe(404);
    } finally { delete process.env.OVERLYX_GOOGLE_FONTS; }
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
