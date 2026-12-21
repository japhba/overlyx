/**
 * Google Fonts, for markdown documents' typesetting (core md/typesetting.ts) and for fonts by name on
 * runs of text (core fontface.ts, the toolbar's font list). A family is fetched once, kept in the data
 * directory and used from there — by the PDF (copied into the build directory: fontspec loads a
 * typesetting font by file, md/latex.ts `fontFiles`, and \olfont finds a family by name in it,
 * OSFONTDIR) and by the editor (served from this server: the browser never asks Google, and the
 * app's CSP keeps font-src 'self').
 *
 * Which files: Google's catalogue (fonts.google.com/metadata/fonts, kept a week) says which families
 * exist, their axes and weights. A variable family comes as its variable font files (upright and
 * italic) from the google/fonts repository on GitHub — every weight, width, optical size … in one
 * file, which LuaTeX sets by axis like the browser does; a family of static faces as its faces from
 * there too. The repository's files are the complete fonts: the css2 API's TrueType files lack most
 * OpenType features (Inter's: 11 of 43), so it is only the fallback, as when GitHub does not answer.
 * Only a family's name leaves the server, to fixed hosts. A name Google does not know is remembered
 * for a day. OVERLYX_GOOGLE_FONTS=off switches it off.
 *
 *   GET /api/fonts/catalog              the catalogue: families, category, axes, weights, popularity
 *   GET /api/fonts/google.css?family=   @font-face rules for the family's files (variable: weight / width ranges)
 *   GET /api/fonts/google/<slug>/<file> a file
 *   GET /api/fonts/info?family=         its axes and named instances, weights, OpenType features (fontinfo.ts)
 *   GET /api/fonts/sample?family=       the family's name in its own face (a few glyphs: the font list)
 *
 * House fonts come with OverLyX instead (fonts/<slug>/ in the repository, HOUSE_FONTS): Anodyne, its
 * sans-serif. The same routes serve them, first in the catalogue and available with Google switched
 * off — to the web their variable woff2 files by Unicode range (web/), to TeX (tex/) four static faces
 * with the MATH table (a plain \setmainfont{Anodyne} finds them by name, unicode-math sets formulas in
 * it) and "Anodyne Variable", its text as a variable font, which \olfont takes for any weight, width
 * and grade (core fontface.ts). LuaTeX caches a font the first time a build loads it, and Anodyne's
 * faces take ~0.8 GB each to cache — all at once is more than a build may use: houseFontWarmups.
 * Panacea, the everything font (core xfont.ts), is a house family made of Google's fonts instead:
 * one family of its members' css2 slices by Unicode range, fetched slice by slice (xfontFont); to TeX
 * Google Sans Flex and its fallback fonts' variable files (xfontTexFiles).
 */
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config, REPO_ROOT } from './config.ts';
import { fontFileInfo, type FontFileInfo } from './fontinfo.ts';
import { openFileIn, lstatIn } from './confined.ts';
import { XFONT_AXES, XFONT_FAMILY, XFONT_FEATURES, XFONT_SAMPLE, XFONT_MEMBERS, XFONT_SLUG, XFONT_TEX_FALLBACKS, XFONT_TEX_LATIN, XFONT_TEX_MATH, isXfont, memberRange, type XfontMember } from '@overlyx/core/xfont.ts';

export interface GoogleFontFile {
  style: 'normal' | 'italic'; weight: number; file: string;
  /** a web file's unicode-range (house fonts) */ range?: string;
  /** the folder it is served from when not the family's own (the everything font's members: xfontFont) */ slug?: string;
}
export interface GoogleFont {
  family: string; slug: string; dir: string; files: GoogleFontFile[];
  /** variable font files (one upright, one italic): their axes' ranges */
  axes?: CatalogAxis[];
  /** a house font's files for TeX (`dir`/tex/): its static faces, and `variable` the text as variable fonts (family "<family> Variable") */
  tex?: { regular: string; italic: string; bold: string; boldItalic: string; variable?: string[] };
}
export interface CatalogAxis { t: string; min: number; max: number; d: number }
/** a family of the catalogue: name, category, axes (variable), static weights, italics, popularity rank */
export interface CatalogFamily { f: string; c: string; a: CatalogAxis[]; w: number[]; i: boolean; p: number }
export interface Catalog { at: number; axisNames: Record<string, string>; families: CatalogFamily[] }

const enabled = () => process.env.OVERLYX_GOOGLE_FONTS !== 'off';
const ROOT = () => path.join(config.dataDir, 'cache', 'google-fonts');
const MISSING_MS = 24 * 3600 * 1000;
const CATALOG_MS = 7 * 24 * 3600 * 1000;
const MAX_FILE = 12 * 1024 * 1024;
const MAX_STATIC = 24;
const GITHUB_RAW = 'https://raw.githubusercontent.com/google/fonts/main/';
const GITHUB_API = 'https://api.github.com/repos/google/fonts/contents/';

export const validFamily = (name: string) => /^[A-Za-z0-9][A-Za-z0-9 ]{0,59}$/.test(name.trim());
const slugOf = (family: string) => family.trim().toLowerCase().replace(/\s+/g, '-');

/* ------------------------------------------------------------------ house fonts */

/** the web files of a house font by Unicode range, as Anodyne's sources/build.py writes them (github.com/japhba/anodyne) */
const ANODYNE_RANGES: [string, string][] = [
  ['latin', 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2212, U+2215, U+FEFF, U+FFFD'],
  ['latin-ext', 'U+0100-024F, U+0259, U+0300-036F, U+1E00-1EFF, U+2020, U+20A0-20AB, U+20AD-20CF, U+2113, U+2C60-2C7F, U+A720-A7FF'],
  ['greek', 'U+0370-03FF, U+1F00-1FFF'],
  ['cyrillic', 'U+0400-052F, U+1C80-1C88, U+2DE0-2DFF, U+A640-A69F'],
  ['symbols', 'U+2190-21FF, U+2300-23FF, U+2460-24FF, U+2500-27BF'],
  ['math', 'U+2070-209F, U+2100-2111, U+2114-2121, U+2123-218F, U+2200-2211, U+2213-2214, U+2216-22FF, U+27C0-27FF, U+2900-2BFF'],
  ['math-alpha', 'U+1D400-1D7FF'],
];
/** fonts that come with OverLyX: name → their files in REPO_ROOT/fonts/<slug>/ */
const HOUSE_FONTS: Record<string, GoogleFont> = {
  anodyne: {
    family: 'Anodyne', slug: 'anodyne', dir: path.join(REPO_ROOT, 'fonts', 'anodyne'),
    files: (['normal', 'italic'] as const).flatMap(style => ANODYNE_RANGES.map(([part, range]) => ({ style, weight: 400, file: `web/anodyne-${style === 'italic' ? 'italic' : 'roman'}-${part}.woff2`, range }))),
    axes: [{ t: 'wght', min: 100, max: 900, d: 400 }, { t: 'wdth', min: 62.5, max: 100, d: 100 }, { t: 'opsz', min: 6, max: 72, d: 14 }, { t: 'GRAD', min: -100, max: 150, d: 0 }],
    tex: { regular: 'tex/Anodyne-Regular.ttf', italic: 'tex/Anodyne-Italic.ttf', bold: 'tex/Anodyne-Bold.ttf', boldItalic: 'tex/Anodyne-BoldItalic.ttf', variable: ['tex/AnodyneVariable.ttf', 'tex/AnodyneVariable-Italic.ttf'] },
  },
};
/** the house font of that name, if its files are there */
export function houseFont(family: string): GoogleFont | null {
  const f = HOUSE_FONTS[slugOf(family)];
  return f && fs.existsSync(path.join(f.dir, f.tex!.regular)) ? f : null;
}
/** a house font's files for TeX (in its folder) */
export const houseTexFiles = (f: GoogleFont): string[] => (f.tex ? [f.tex.regular, f.tex.italic, f.tex.bold, f.tex.boldItalic, ...(f.tex.variable ?? [])] : []);

/** a directory of font caches: `rel` below `root`, which nothing untrusted can replace (a project's HOME is written by its builds: confined.ts) */
export interface CacheDir { root: string; rel: string }
/**
 * The `time` a cached face was made for (its font file's modification time, seconds; luaotfload keeps
 * it as the last field of the cache's text form), from the first of `dirs` that has a cache of `name`
 * — the one luaotfload reads; null when none has, NaN when that one cannot be read.
 */
export function cachedFaceTime(dirs: CacheDir[], name: string): number | null {
  for (const d of dirs) {
    let f: { fd: number; stat: fs.Stats } | null = null;
    try { f = openFileIn(d.root, path.join(d.rel, `${name}.lua`)); } catch { f = null; }
    if (!f) { if (lstatIn(d.root, path.join(d.rel, `${name}.luc`))) return NaN; continue; }
    try {
      const n = Math.min(512, f.stat.size), buf = Buffer.alloc(n);
      fs.readSync(f.fd, buf, 0, n, f.stat.size - n);
      const m = /\["time"\]=(\d+),?\s*\}\s*$/.exec(buf.toString('latin1'));
      return m ? Number(m[1]) : NaN;
    } finally { fs.closeSync(f.fd); }
  }
  return null;
}

/** every house font's files for TeX, with its folder name (texcache.ts makes their caches) */
export const houseFontFiles = (): { slug: string; file: string }[] =>
  Object.values(HOUSE_FONTS).filter(f => houseFont(f.family)).flatMap(f => houseTexFiles(f).map(file => ({ slug: f.slug, file: path.join(f.dir, file) })));

/** a document that loads one face of a house font only, from `ol-fonts/<slug>/` (as provideFaceFonts puts it) */
export const houseFaceDoc = (slug: string, base: string): string =>
  `\\documentclass{article}\\usepackage{fontspec}\\setmainfont{${base}}[Path=./ol-fonts/${slug}/]\\begin{document}x\\end{document}\n`;

/**
 * Copy a font file for a build, keeping its modification time — LuaTeX's cache of a face is valid for
 * a file of the same size and time, so a copy made for another build (or texcache.ts's) still matches;
 * nothing is copied when the file there already has both.
 */
export function copyFontFile(from: string, to: string): void {
  const st = fs.statSync(from);
  try { const d = fs.statSync(to); if (d.size === st.size && Math.floor(d.mtimeMs / 1000) === Math.floor(st.mtimeMs / 1000)) return; } catch { /* not there */ }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  fs.utimesSync(to, st.atime, st.mtime);
}

/**
 * The faces of the house fonts a LaTeX text names that LuaTeX would cache in the build — each with a
 * document that loads only it: run one by one before the build, so that no run caches more than one
 * (export.ts). A face needs it unless the cache luaotfload reads first (`fontDirs`, in its order:
 * texcache.ts texCacheFor) was made for this file — same modification time (copyFontFile keeps it).
 */
export function houseFontWarmups(tex: string, fontDirs: CacheDir[]): { file: string; doc: string }[] {
  const out: { file: string; doc: string }[] = [];
  for (const name of olfontFamilies(tex)) {
    const g = houseFont(name);
    if (!g?.tex) continue;
    for (const file of houseTexFiles(g)) {
      const base = path.basename(file);
      let mtime = NaN;
      try { mtime = Math.floor(fs.statSync(path.join(g.dir, file)).mtimeMs / 1000); } catch { /* gone */ }
      if (cachedFaceTime(fontDirs, base.replace(/\.ttf$/, '').toLowerCase()) === mtime) continue;
      out.push({ file: base, doc: houseFaceDoc(g.slug, base) });
    }
  }
  return out;
}
/** the house fonts' rows of the catalogue: first in the font list */
const houseRows = (): CatalogFamily[] => [
  ...Object.values(HOUSE_FONTS).filter(f => houseFont(f.family)).map(f => ({ f: f.family, c: 'Sans Serif', a: f.axes ?? [], w: [], i: true, p: 0 })),
  // (the everything font: made of Google's fonts, so only while Google Fonts is on)
  ...(enabled() ? [{ f: XFONT_FAMILY, c: 'Sans Serif', a: XFONT_AXES, w: [], i: false, p: 0 }] : []),
];

/** injectable for tests */
export let fetchImpl: typeof fetch = (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(20000) });
export function setFetch(f: typeof fetch): void { fetchImpl = f; catalogMem = null; }

/* ------------------------------------------------------------------ the catalogue */

let catalogMem: Catalog | null = null;
let catalogTask: Promise<Catalog | null> | null = null;

/** Google's catalogue of families (null: not fetched and Google does not answer) */
export async function googleCatalog(): Promise<Catalog | null> {
  if (!enabled()) return null;
  const file = path.join(ROOT(), 'catalog.json');
  if (!catalogMem) { try { catalogMem = JSON.parse(fs.readFileSync(file, 'utf8')) as Catalog; } catch { /* not fetched yet */ } }
  if (catalogMem && Date.now() - catalogMem.at < CATALOG_MS) return catalogMem;
  catalogTask ??= (async () => {
    try {
      const r = await fetchImpl('https://fonts.google.com/metadata/fonts');
      if (!r.ok) return catalogMem;
      let text = await r.text();
      if (text.startsWith(")]}'")) text = text.slice(4);
      const raw = JSON.parse(text) as { axisRegistry?: { tag: string; displayName: string }[]; familyMetadataList?: { family: string; category: string; fonts: Record<string, unknown>; axes?: { tag: string; min: number; max: number; defaultValue: number }[]; popularity?: number }[] };
      const families: CatalogFamily[] = (raw.familyMetadataList ?? []).filter(f => validFamily(f.family)).map(f => {
        const keys = Object.keys(f.fonts ?? {});
        return {
          f: f.family, c: f.category ?? '', p: f.popularity ?? 9999,
          a: (f.axes ?? []).map(a => ({ t: a.tag, min: a.min, max: a.max, d: a.defaultValue })),
          w: [...new Set(keys.map(k => parseInt(k, 10)).filter(n => n > 0))].sort((x, y) => x - y),
          i: keys.some(k => k.endsWith('i')),
        };
      }).sort((x, y) => x.p - y.p);
      const axisNames = Object.fromEntries((raw.axisRegistry ?? []).map(a => [a.tag, a.displayName]));
      catalogMem = { at: Date.now(), axisNames, families };
      fs.mkdirSync(ROOT(), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(catalogMem));
      return catalogMem;
    } catch (e) {
      console.warn(`[fonts] Google's catalogue: ${(e as Error).message}`);
      return catalogMem;
    } finally { catalogTask = null; }
  })();
  return catalogTask;
}

const findFamily = (c: Catalog, family: string) => c.families.find(x => x.f.toLowerCase() === family.trim().toLowerCase()) ?? null;

/* ------------------------------------------------------------------ a family's files */

const pending = new Map<string, Promise<GoogleFont | null>>();

/** The family's files (fetched the first time), or null: not a Google font, switched off, or Google did not answer. */
export function googleFont(family: string): Promise<GoogleFont | null> {
  const house = validFamily(family) ? houseFont(family) : null;
  if (house) return Promise.resolve(house);
  if (!enabled() || !validFamily(family)) return Promise.resolve(null);
  if (isXfont(family)) return xfontFont();
  const slug = slugOf(family);
  const running = pending.get(slug);
  if (running) return running;
  const task = load(family.trim(), slug).finally(() => pending.delete(slug));
  pending.set(slug, task);
  return task;
}

/** `v`: how the files were chosen — a family cached before the variable files (css2's static ones) is fetched again */
interface Manifest { v?: number; family: string; files?: GoogleFontFile[]; axes?: CatalogAxis[]; missingAt?: number }
const MANIFEST_V = 2;

async function load(family: string, slug: string): Promise<GoogleFont | null> {
  const dir = path.join(ROOT(), slug);
  const manifest = path.join(dir, 'font.json');
  try {
    const m = JSON.parse(fs.readFileSync(manifest, 'utf8')) as Manifest;
    if (m.v === MANIFEST_V && m.files?.length && m.files.every(f => fs.existsSync(path.join(dir, f.file)))) return { family: m.family, slug, dir, files: m.files, ...(m.axes ? { axes: m.axes } : {}) };
    if (m.missingAt && Date.now() - m.missingAt < MISSING_MS) return null;
  } catch { /* not fetched yet */ }
  try {
    const catalog = await googleCatalog();
    const entry = catalog ? findFamily(catalog, family) : null;
    if (catalog && !entry) { remember(dir, manifest, { family, missingAt: Date.now() }); return null; }
    const name = entry?.f ?? family;
    let got: { files: GoogleFontFile[]; axes?: CatalogAxis[] } = { files: [] };
    if (WEB_SUBSETS.has(slug)) got = { files: await fromCss2Subsets(name, slug, dir) };
    else if (entry?.a.length) got = await fromGithubVariable(entry, slug, dir);
    else if (entry) got = await fromGithubStatic(entry, slug, dir);
    if (!got.files.length) got = { files: await fromCss2(name, entry, slug, dir) };
    if (!got.files.length) { remember(dir, manifest, { family: name, missingAt: Date.now() }); return null; }
    remember(dir, manifest, { family: name, ...got });
    console.log(`[fonts] fetched "${name}" (${got.axes ? 'variable, ' : ''}${got.files.length} files)`);
    return { family: name, slug, dir, ...got };
  } catch (e) {
    console.warn(`[fonts] "${family}": ${(e as Error).message}`);
    return null;
  }
}

function remember(dir: string, manifest: string, value: Manifest): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(manifest, JSON.stringify({ v: MANIFEST_V, ...value }));
}

/** the file's bytes, or null (not there, too big) */
async function download(url: string): Promise<Buffer | null> {
  const r = await fetchImpl(url);
  if (!r.ok) return null;
  const data = Buffer.from(await r.arrayBuffer());
  return data.length && data.length <= MAX_FILE ? data : null;
}

const repoDirs = (entry: CatalogFamily) => ['ofl', 'apache', 'ufl'].map(l => `${l}/${entry.f.toLowerCase().replace(/[^a-z0-9]/g, '')}`);
const rawUrl = (p: string) => GITHUB_RAW + p.split('/').map(encodeURIComponent).join('/');

/** the repository directory's .ttf files (the GitHub API: a request per family, once) */
async function listing(dirPath: string): Promise<string[]> {
  const r = await fetchImpl(GITHUB_API + dirPath, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'OverLyX' } });
  if (!r.ok) return [];
  const items = await r.json() as { name?: string; type?: string }[];
  return Array.isArray(items) ? items.filter(i => i.type === 'file' && /\.ttf$/i.test(i.name ?? '')).map(i => i.name!) : [];
}

/** a variable family: `Family[axes].ttf` and `Family-Italic[axes].ttf` (the repository's names), else what the directory holds */
async function fromGithubVariable(entry: CatalogFamily, slug: string, dir: string): Promise<{ files: GoogleFontFile[]; axes?: CatalogAxis[] }> {
  const base = entry.f.replace(/\s+/g, '');
  const tags = entry.a.map(a => a.t).sort().join(',');
  for (const d of repoDirs(entry)) {
    let names = [`${base}[${tags}].ttf`, ...(entry.i ? [`${base}-Italic[${tags}].ttf`] : [])];
    let upright = await download(rawUrl(`${d}/${names[0]}`));
    if (!upright) {
      const listed = (await listing(d)).filter(n => n.includes('['));
      if (!listed.length) continue;
      names = [listed.find(n => !/italic/i.test(n)) ?? listed[0], ...listed.filter(n => /italic/i.test(n)).slice(0, 1)];
      upright = await download(rawUrl(`${d}/${names[0]}`));
      if (!upright) continue;
    }
    const files: GoogleFontFile[] = [];
    fs.mkdirSync(dir, { recursive: true });
    for (const [k, n] of names.entries()) {
      const data = k === 0 ? upright : await download(rawUrl(`${d}/${n}`));
      if (!data) continue;
      const style = k === 0 ? 'normal' : 'italic';
      const file = `${slug}${style === 'italic' ? '-italic' : ''}-var.ttf`;
      fs.writeFileSync(path.join(dir, file), data);
      files.push({ style, weight: Math.round(entry.a.find(a => a.t === 'wght')?.d ?? 400), file });
    }
    return { files, axes: entry.a };
  }
  return { files: [] };
}

/** a family of static faces: each face of the repository's directory (its weight and style from its OS/2 table) */
async function fromGithubStatic(entry: CatalogFamily, slug: string, dir: string): Promise<{ files: GoogleFontFile[] }> {
  for (const d of repoDirs(entry)) {
    const names = (await listing(d)).filter(n => !n.includes('[')).slice(0, MAX_STATIC);
    if (!names.length) continue;
    const files: GoogleFontFile[] = [];
    fs.mkdirSync(dir, { recursive: true });
    for (const n of names) {
      const data = await download(rawUrl(`${d}/${n}`));
      if (!data) continue;
      const info = fontFileInfo(data);
      const style = info.italic || /italic/i.test(n) ? 'italic' : 'normal';
      const weight = info.weightClass ?? 400;
      if (files.some(f => f.style === style && f.weight === weight)) continue;
      const file = `${slug}-${weight}${style === 'italic' ? 'i' : ''}.ttf`;
      fs.writeFileSync(path.join(dir, file), data);
      files.push({ style, weight, file });
    }
    if (files.length) return { files };
  }
  return { files: [] };
}

/** the css2 API's TrueType files (a client that is no browser gets them): the catalogue's weights, or regular / bold / italic / bold italic */
async function fromCss2(family: string, entry: CatalogFamily | null, slug: string, dir: string): Promise<GoogleFontFile[]> {
  const q = encodeURIComponent(family).replace(/%20/g, '+');
  const weights = entry?.w.length ? entry.w.filter(w => w <= 900) : [400, 700];
  const tuples = [...weights.map(w => `0,${w}`), ...(entry ? (entry.i ? weights.map(w => `1,${w}`) : []) : ['1,400', '1,700'])];
  let r = await fetchImpl(`https://fonts.googleapis.com/css2?family=${q}:ital,wght@${tuples.join(';')}`);
  if (!r.ok) r = await fetchImpl(`https://fonts.googleapis.com/css2?family=${q}`);
  if (!r.ok) return [];
  const css = await r.text();
  const files: GoogleFontFile[] = [];
  for (const block of css.split('@font-face').slice(1)) {
    const style = /font-style:\s*(italic|normal)/.exec(block)?.[1] as 'italic' | 'normal' | undefined;
    const weight = Number(/font-weight:\s*(\d+)/.exec(block)?.[1]);
    const url = /src:\s*url\((https:\/\/fonts\.gstatic\.com\/[^)\s]+\.ttf)\)/.exec(block)?.[1];
    if (!style || !weight || !url || files.some(f => f.style === style && f.weight === weight)) continue;
    const data = await download(url);
    if (!data) continue;
    const file = `${slug}-${weight}${style === 'italic' ? 'i' : ''}.ttf`;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, file), data);
    files.push({ style, weight, file });
  }
  return files;
}

/**
 * Families the browser gets as css2's woff2 parts by Unicode range: Noto Color Emoji is 25 MB whole
 * (bitmaps), the page loads only the parts of the emoji it shows (core emojifonts.ts). LuaTeX reads
 * the whole TrueType file, fetched for the first build that names the font (texFileOf).
 */
const WEB_SUBSETS = new Set(['noto-color-emoji']);
const BROWSER_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const MAX_TEX_FILE = 40 * 1024 * 1024;

async function fromCss2Subsets(family: string, slug: string, dir: string): Promise<GoogleFontFile[]> {
  const q = encodeURIComponent(family).replace(/%20/g, '+');
  const r = await fetchImpl(`https://fonts.googleapis.com/css2?family=${q}`, { headers: { 'User-Agent': BROWSER_UA } });
  if (!r.ok) return [];
  const files: GoogleFontFile[] = [];
  for (const block of (await r.text()).split('@font-face').slice(1)) {
    const url = /src:\s*url\((https:\/\/fonts\.gstatic\.com\/[^)\s]+\.woff2)\)/.exec(block)?.[1];
    const range = /unicode-range:\s*([^;}]+)/.exec(block)?.[1]?.trim();
    if (!url || !range || !/^[Uu0-9a-fA-F+, ?-]+$/.test(range)) continue;
    const data = await download(url);
    if (!data) continue;
    const file = `${slug}-${files.length}.woff2`;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, file), data);
    files.push({ style: 'normal', weight: 400, file, range });
  }
  return files;
}

/** a web-parts family's whole TrueType file for LuaTeX (css2's file for a client that is no browser), fetched once; null: not there */
async function texFileOf(g: GoogleFont): Promise<string | null> {
  const file = `${g.slug}.ttf`, abs = path.join(g.dir, file);
  if (fs.existsSync(abs)) return file;
  try {
    const q = encodeURIComponent(g.family).replace(/%20/g, '+');
    const r = await fetchImpl(`https://fonts.googleapis.com/css2?family=${q}`);
    const url = r.ok ? /src:\s*url\((https:\/\/fonts\.gstatic\.com\/[^)\s]+\.ttf)\)/.exec(await r.text())?.[1] : undefined;
    const got = url ? await fetchImpl(url, { signal: AbortSignal.timeout(120000) }) : null;
    if (!got?.ok) return null;
    const data = Buffer.from(await got.arrayBuffer());
    if (!data.length || data.length > MAX_TEX_FILE) return null;
    fs.writeFileSync(abs, data);
    return file;
  } catch { return null; }
}

/**
 * regular / bold / italic / bold italic of a family for fontspec (md typesetting): the nearest faces
 * Google has; a variable font is its upright and italic file, set by axis (`variable`).
 */
export function fontFaces(f: GoogleFont): { regular: string; bold?: string; italic?: string; boldItalic?: string; variable?: true } {
  if (f.tex) return { regular: path.basename(f.tex.regular), bold: path.basename(f.tex.bold), italic: path.basename(f.tex.italic), boldItalic: path.basename(f.tex.boldItalic) };
  if (f.axes) {
    const up = f.files.find(x => x.style === 'normal') ?? f.files[0], it = f.files.find(x => x.style === 'italic');
    const wght = f.axes.find(a => a.t === 'wght');
    const bold = !wght || wght.max >= 700;
    return { regular: up.file, ...(bold ? { bold: up.file } : {}), ...(it ? { italic: it.file, ...(bold ? { boldItalic: it.file } : {}) } : {}), variable: true };
  }
  const pick = (style: 'normal' | 'italic', weight: number) => f.files.find(x => x.style === style && x.weight === weight)?.file;
  const regular = pick('normal', 400) ?? f.files.find(x => x.style === 'normal')?.file ?? f.files[0].file;
  return { regular, bold: pick('normal', 700), italic: pick('italic', 400), boldItalic: pick('italic', 700) };
}

/** the families \olfont / \olfontset name in a LaTeX text (core fontface.ts; text styles' fonts: textstyles.ts) */
export function olfontFamilies(tex: string): string[] {
  const named = [...tex.matchAll(/\\ol(?:font(?:set)?|mainfont)(?:\[[^\]\n]*\]){0,2}\{([^}\n]+)\}/g)].map(m => m[1].trim());
  // (and the document's fonts by name — non-TeX fonts, Text styles' Normal text: \setmainfont)
  const set = [...tex.matchAll(/\\set(?:main|sans|mono|math)font(?:\[[^\]\n]*\])?\{([^}\n]+)\}/g)].map(m => m[1].trim());
  return [...new Set([...named, ...set].filter(validFamily))];
}

/**
 * The Google fonts a LaTeX text names (\olfont, \olmainfont, \setmainfont …), copied into
 * `<buildDir>/ol-fonts/<slug>/`: the folder the build's OSFONTDIR names, where LuaTeX finds them by
 * name. Returns the folder (null: none of them is a Google font).
 */
export async function provideFaceFonts(tex: string, buildDir: string): Promise<string | null> {
  const families = olfontFamilies(tex);
  if (!families.length) return null;
  const root = path.join(buildDir, 'ol-fonts');
  let provided = 0;
  for (const name of families) {
    // (the everything font: Google Sans Flex and its fallback fonts, OLFONT_DEF finds them by name and file)
    if (isXfont(name)) {
      const x = await xfontTexFiles();
      if (!x) continue;
      provided++;
      const sub = path.join(root, XFONT_SLUG);
      fs.mkdirSync(sub, { recursive: true });
      for (const from of x) {
        copyFontFile(from, path.join(sub, path.basename(from)));
      }
      continue;
    }
    const g = await googleFont(name);
    if (!g) continue;
    provided++;
    const sub = path.join(root, g.slug);
    fs.mkdirSync(sub, { recursive: true });
    // (a house font: its TrueType files, LuaTeX does not read woff2)
    // (a family the browser gets in parts: LuaTeX reads its whole TrueType file)
    const whole = WEB_SUBSETS.has(g.slug) ? await texFileOf(g) : null;
    if (WEB_SUBSETS.has(g.slug) && !whole) { provided--; continue; }
    for (const file of g.tex ? houseTexFiles(g) : whole ? [whole] : g.files.map(f => f.file)) {
      copyFontFile(path.join(g.dir, file), path.join(sub, path.basename(file)));
    }
  }
  return provided ? root : null;
}

/* ------------------------------------------------------------------ the everything font */

/**
 * Panacea (core xfont.ts): one family of @font-face rules made of css2's woff2 slices of its members,
 * each slice's unicode-range narrowed to what the member is for. Each member's css2 stylesheet is
 * asked once a month (the slices' addresses are versioned) — every axis, as a browser gets it — and a
 * slice is fetched from Google only when a page first asks for it (a page downloads only the slices
 * of the characters it shows): a member's CJK font is 100–120 slices. A slice is kept under a name
 * made of its range, so a new version of the stylesheet keeps the name of every range it keeps — a
 * stylesheet a browser still holds asks for files that are still those ranges. A slice Google no
 * longer has (its address changes with each release) makes the server ask the stylesheet again at
 * once and take the slice from its new address. When Google does not answer, the family's stylesheet
 * names no files (its text shows in the fonts after it) and Google is asked again after
 * XFONT_RETRY_MS, not at every page; the members are asked side by side (one wait, not five).
 */
const XFONT_CSS_MS = 30 * 24 * 3600 * 1000;
const XFONT_RETRY_MS = 10 * 60 * 1000;
const MEMBER_MANIFEST_V = 2;
const memberSlug = (m: XfontMember) => slugOf(m.family) + '-web';
interface MemberSlice { file: string; style: 'normal' | 'italic'; range: string; url: string }
interface MemberManifest { v: number; at: number; family: string; slices: MemberSlice[] }
const memberTasks = new Map<string, Promise<MemberSlice[]>>();
/** when a member's stylesheet last could not be had */
const memberFailed = new Map<string, number>();

/** a slice's file name: its style and its range */
const sliceFile = (style: 'normal' | 'italic', range: string) => `${style === 'italic' ? 'i' : 's'}-${crypto.createHash('sha1').update(range).digest('hex').slice(0, 12)}.woff2`;

/** the member's slices: its css2 stylesheet, asked once a month — `now`: asked again, unless that was done in the last minute */
function memberSlices(m: XfontMember, now = false): Promise<MemberSlice[]> {
  const slug = memberSlug(m);
  const manifest = path.join(ROOT(), slug, 'slices.json');
  let kept: MemberManifest | null = null;
  try { kept = JSON.parse(fs.readFileSync(manifest, 'utf8')) as MemberManifest; } catch { /* not asked yet */ }
  if (kept && (kept.v !== MEMBER_MANIFEST_V || !kept.slices.length)) kept = null;
  if (kept && Date.now() - kept.at < (now ? 60_000 : XFONT_CSS_MS)) return Promise.resolve(kept.slices);
  const failed = memberFailed.get(slug);
  if (failed && Date.now() - failed < (now ? 60_000 : XFONT_RETRY_MS)) return Promise.resolve(kept?.slices ?? []);
  const running = memberTasks.get(slug);
  if (running) return running;
  const task = (async () => {
    try {
      const r = await fetchImpl(`https://fonts.googleapis.com/css2?family=${m.family.replace(/ /g, '+')}:${m.axes}&display=swap`, { headers: { 'User-Agent': BROWSER_UA } });
      if (!r.ok) throw new Error(`css2 answered ${r.status}`);
      const slices: MemberSlice[] = [];
      for (const block of (await r.text()).split('@font-face').slice(1)) {
        const url = /src:\s*url\((https:\/\/fonts\.gstatic\.com\/[^)\s]+\.woff2)\)/.exec(block)?.[1];
        const range = /unicode-range:\s*([^;}]+)/.exec(block)?.[1]?.trim();
        const style = /font-style:\s*italic/.test(block) ? 'italic' : 'normal';
        if (!url || !range || !/^[Uu0-9a-fA-F+, ?-]+$/.test(range)) continue;
        slices.push({ file: sliceFile(style, range), style, range, url });
      }
      if (!slices.length) throw new Error('css2 named no files');
      fs.mkdirSync(path.dirname(manifest), { recursive: true });
      fs.writeFileSync(manifest, JSON.stringify({ v: MEMBER_MANIFEST_V, at: Date.now(), family: m.family, slices } satisfies MemberManifest));
      memberFailed.delete(slug);
      return slices;
    } catch (e) {
      console.warn(`[fonts] ${m.family} for ${XFONT_FAMILY}: ${(e as Error).message}`);
      memberFailed.set(slug, Date.now());
      // (the slices asked last time, if any: their addresses may still be good)
      return kept?.slices ?? [];
    } finally { memberTasks.delete(slug); }
  })();
  memberTasks.set(slug, task);
  return task;
}

/** Panacea's @font-face files: its members' slices, lowest priority first (null: Google did not answer for any) */
async function xfontFont(): Promise<GoogleFont | null> {
  const lists = await Promise.all(XFONT_MEMBERS.map(m => memberSlices(m)));
  const files: GoogleFontFile[] = [];
  XFONT_MEMBERS.forEach((m, k) => {
    for (const s of lists[k]) {
      if (s.style !== 'normal') continue;
      const range = memberRange(m, s.range);
      if (range) files.push({ style: s.style, weight: 400, file: s.file, range, slug: memberSlug(m) });
    }
  });
  return files.length ? { family: XFONT_FAMILY, slug: XFONT_SLUG, dir: path.join(ROOT(), XFONT_SLUG), files, axes: XFONT_AXES } : null;
}

/** a slice's bytes from Google: 'gone' when Google no longer has that address (404 / 410), null when it did not answer */
async function sliceBytes(url: string): Promise<Buffer | 'gone' | null> {
  const r = await fetchImpl(url);
  if (r.status === 404 || r.status === 410) return 'gone';
  if (!r.ok) return null;
  const data = Buffer.from(await r.arrayBuffer());
  return data.length && data.length <= MAX_FILE ? data : null;
}

const sliceTasks = new Map<string, Promise<boolean>>();
/** a member's slice on disk (fetched from its gstatic address the first time; one fetch however many ask at once): whether it is there now */
async function xfontSlice(slug: string, file: string): Promise<boolean> {
  const m = XFONT_MEMBERS.find(x => memberSlug(x) === slug);
  if (!m || !enabled()) return false;
  const abs = path.join(ROOT(), slug, file);
  if (fs.existsSync(abs)) return true;
  const key = slug + '/' + file;
  const running = sliceTasks.get(key);
  if (running) return running;
  const task = (async () => {
    try {
      let s = (await memberSlices(m)).find(x => x.file === file);
      let data = s ? await sliceBytes(s.url) : null;
      // (Google moves the slices with each release: its stylesheet asked again, once)
      if (data === 'gone') {
        s = (await memberSlices(m, true)).find(x => x.file === file);
        data = s ? await sliceBytes(s.url) : null;
      }
      if (!(data instanceof Buffer)) return false;
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs + '.part', data);
      fs.renameSync(abs + '.part', abs);
      return true;
    } catch { return false; } finally { sliceTasks.delete(key); }
  })();
  sliceTasks.set(key, task);
  return task;
}

/**
 * Panacea's files for TeX (core xfont.ts): Google Sans Flex's variable file as for any Google font,
 * the fallback fonts' variable files from google/fonts (Noto Sans SC is 17.8 MB: MAX_TEX_FILE) and
 * Lete Sans Math for its formulas (from its repository, optional),
 * fetched once — side by side, one download however many builds ask at once — and kept under their
 * own names. null: one of them could not be had (the PDF then prints the family's text in the
 * document's font, with a warning: OLXFONT_DEF).
 */
let texTask: Promise<string[] | null> | null = null;
function xfontTexFiles(): Promise<string[] | null> {
  return texTask ??= (async () => {
    const latin = await googleFont(XFONT_TEX_LATIN);
    if (!latin?.axes) return null;
    const dir = path.join(ROOT(), XFONT_SLUG + '-tex');
    const wanted = [...XFONT_TEX_FALLBACKS.map(f => ({ ...f, url: rawUrl(f.repo) })), ...XFONT_TEX_MATH];
    const got = await Promise.all(wanted.map(async f => {
      const abs = path.join(dir, f.file);
      if (fs.existsSync(abs)) return abs;
      try {
        const r = await fetchImpl(f.url, { signal: AbortSignal.timeout(180000) });
        const data = r.ok ? Buffer.from(await r.arrayBuffer()) : null;
        if (!data?.length || data.length > MAX_TEX_FILE) throw new Error(`google/fonts answered ${r.status}`);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(abs + '.part', data);
        fs.renameSync(abs + '.part', abs);
        return abs;
      } catch (e) {
        console.warn(`[fonts] ${f.family} for ${XFONT_FAMILY}: ${(e as Error).message}`);
        return null;
      }
    }));
    // (the formulas' font may be missing: the formulas stay the document's — OLXFONT_DEF)
    const fallbacks = got.slice(0, XFONT_TEX_FALLBACKS.length);
    return fallbacks.every(Boolean) ? [...latin.files.map(f => path.join(latin.dir, f.file)), ...got.filter((f): f is string => !!f)] : null;
  })().finally(() => { texTask = null; });
}

/** what the font list shows of it: Google Sans Flex's axes with their names, the weights as rungs */
function xfontInfo(): FontInfo {
  const names: Record<string, string> = { wght: 'Weight', wdth: 'Width', opsz: 'Optical size', slnt: 'Slant', ROND: 'Roundness' };
  return {
    family: XFONT_FAMILY, category: 'Sans Serif',
    axes: XFONT_AXES.map(a => ({ tag: a.t, name: catalogMem?.axisNames[a.t] ?? names[a.t] ?? a.t, min: a.min, def: a.d, max: a.max })),
    instances: Object.entries({ 100: 'Thin', 200: 'ExtraLight', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold', 900: 'Black' }).map(([w, name]) => ({ name, coords: { wght: Number(w) } })),
    weights: [], italic: false, features: XFONT_FEATURES,
    sample: XFONT_SAMPLE, license: 'panacea-OFL.txt',
    note: 'Latin from Google Sans Flex, Greek and Cyrillic from Noto Sans, Chinese, Japanese and Korean from Noto Sans CJK — one weight in every script. A large font: about 1 MB the first time it is used, then each script’s letters as the text needs them.',
  };
}

/* ------------------------------------------------------------------ what a family offers */

export interface FontInfo {
  family: string; category: string;
  /** a variable font's axes (fvar, with Google's names for the registered ones), else none */
  axes: { tag: string; name: string; min: number; def: number; max: number }[];
  /** named instances (variable) — or one per static weight: the sliders' rungs */
  instances: FontFileInfo['instances'];
  weights: number[];
  italic: boolean;
  features: string[];
  /** a line in the family that shows what it is for, and what to know about it (Panacea: its scripts, its size), its fonts' notices (a file of the client's licenses/) */
  sample?: string; note?: string; license?: string;
}

const infoCache = new Map<string, FontInfo>();

export async function googleFontInfo(family: string): Promise<FontInfo | null> {
  if (isXfont(family) && enabled()) return xfontInfo();
  const g = await googleFont(family);
  if (!g) return null;
  const hit = infoCache.get(g.slug);
  if (hit) return hit;
  const catalog = await googleCatalog().catch(() => null);
  const entry = catalog ? findFamily(catalog, g.family) : null;
  const up = g.files.find(f => f.style === 'normal' && (g.axes || f.weight === 400)) ?? g.files.find(f => f.style === 'normal') ?? g.files[0];
  // (a house font's features from its static Regular, its axes and instances as the house font says)
  const fi = g.tex
    ? { ...fontFileInfo(fs.readFileSync(path.join(g.dir, g.tex.regular))), axes: (g.axes ?? []).map(a => ({ tag: a.t, name: ({ GRAD: 'Grade', wdth: 'Width', opsz: 'Optical size' } as Record<string, string>)[a.t] ?? 'Weight', min: a.min, def: a.d, max: a.max })),
      instances: [[100, 'Thin'], [200, 'ExtraLight'], [300, 'Light'], [400, 'Regular'], [500, 'Medium'], [600, 'SemiBold'], [700, 'Bold'], [800, 'ExtraBold'], [900, 'Black']].map(([w, name]) => ({ name: name as string, coords: { wght: w as number } })) }
    : up.file.endsWith('.woff2') ? { axes: [], instances: [], features: [] } as unknown as FontFileInfo // (web parts: an emoji font, nothing to set)
    : fontFileInfo(fs.readFileSync(path.join(g.dir, up.file)));
  const weights = g.axes ? [] : [...new Set(g.files.filter(f => f.style === 'normal').map(f => f.weight))].sort((a, b) => a - b);
  const info: FontInfo = {
    family: g.family, category: entry?.c ?? '',
    axes: fi.axes.map(a => ({ ...a, name: catalog?.axisNames[a.tag] ?? a.name })),
    instances: g.axes ? fi.instances.filter(i => i.name) : weights.map(w => ({ name: String(w), coords: { wght: w } })),
    weights, italic: g.files.some(f => f.style === 'italic'), features: fi.features,
  };
  infoCache.set(g.slug, info);
  return info;
}

/** the family's name in its own face: a few glyphs from the css2 API (`text=`), kept — `name`: another name in that face (Panacea's in Google Sans Flex) */
async function sampleFile(family: string, name?: string): Promise<string | null> {
  const catalog = await googleCatalog();
  const entry = catalog ? findFamily(catalog, family) : null;
  if (!entry) return null;
  const dir = path.join(ROOT(), 'samples');
  const file = path.join(dir, slugOf(name ?? entry.f) + '.ttf');
  if (fs.existsSync(file)) return fs.statSync(file).size ? file : null;
  try {
    const q = encodeURIComponent(entry.f).replace(/%20/g, '+');
    const r = await fetchImpl(`https://fonts.googleapis.com/css2?family=${q}&text=${encodeURIComponent(name ?? entry.f)}`);
    const url = r.ok ? /src:\s*url\((https:\/\/fonts\.gstatic\.com\/[^)\s]+)\)/.exec(await r.text())?.[1] : undefined;
    const data = url ? await download(url) : null;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, data ?? '');
    return data ? file : null;
  } catch { return null; }
}

/* ------------------------------------------------------------------ routes */

export function googleFontRoutes(): express.Router {
  const r = express.Router();
  r.get('/fonts/catalog', async (_req, res) => {
    const c = await googleCatalog();
    res.setHeader('Cache-Control', 'private, max-age=86400');
    const house = houseRows();
    res.json({ axisNames: { GRAD: 'Grade', wdth: 'Width', opsz: 'Optical size', ...c?.axisNames }, families: [...house, ...(c?.families ?? []).filter(f => !house.some(h => h.f === f.f))] });
  });
  r.get('/fonts/google.css', async (req, res) => {
    const family = String(req.query.family ?? '');
    const f = validFamily(family) ? await googleFont(family) : null;
    res.type('text/css').setHeader('Cache-Control', 'private, max-age=86400');
    // (the files' addresses relative to this stylesheet: the same rules serve /api/fonts and the git
    // API's /git/api/fonts, which the VS Code extension's bridge passes on — myfonts.ts)
    if (!f) { res.send(`/* "${family.replace(/[^\w ]/g, '')}": not a Google font here */`); return; }
    const wght = f.axes?.find(a => a.t === 'wght'), wdth = f.axes?.find(a => a.t === 'wdth');
    res.send(f.files.map(x => {
      const weight = f.axes ? (wght ? `${wght.min} ${wght.max}` : String(x.weight)) : String(x.weight);
      const stretch = wdth ? ` font-stretch: ${wdth.min}% ${wdth.max}%;` : '';
      if (x.range) return `@font-face { font-family: ${JSON.stringify(f.family)}; font-style: ${x.style}; font-weight: ${weight};${stretch} font-display: swap; src: url(google/${x.slug ?? f.slug}/${path.basename(x.file)}) format('woff2'); unicode-range: ${x.range}; }`;
      return `@font-face { font-family: ${JSON.stringify(f.family)}; font-style: ${x.style}; font-weight: ${weight};${stretch} font-display: swap; src: url(google/${f.slug}/${x.file}) format('truetype'); }`;
    }).join('\n'));
  });
  r.get('/fonts/google/:slug/:file', async (req, res) => {
    const { slug, file } = req.params;
    const house = HOUSE_FONTS[slug];
    if (!/^[a-z0-9-]{1,60}$/.test(slug) || !(house ? /^[a-z0-9-]{1,80}\.woff2$/ : /^[a-z0-9-]{1,80}\.(?:ttf|woff2)$/).test(file)) { res.status(404).end(); return; }
    const abs = house ? path.join(house.dir, 'web', file) : path.join(ROOT(), slug, file);
    // (a slice of the everything font's members: fetched from Google the first time a page asks for it)
    if (!house && !fs.existsSync(abs) && !(await xfontSlice(slug, file))) { res.status(404).end(); return; }
    if (!fs.existsSync(abs)) { res.status(404).end(); return; }
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.type(file.endsWith('.woff2') ? 'font/woff2' : 'font/ttf').sendFile(abs);
  });
  r.get('/fonts/info', async (req, res) => {
    const family = String(req.query.family ?? '');
    const info = validFamily(family) ? await googleFontInfo(family) : null;
    if (!info) { res.status(404).json({ error: 'not a Google font here' }); return; }
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.json(info);
  });
  r.get('/fonts/sample', async (req, res) => {
    const family = String(req.query.family ?? '');
    const house = validFamily(family) ? houseFont(family) : null;
    if (house) {
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.type('font/woff2').sendFile(path.join(house.dir, house.files[0].file));
      return;
    }
    // (Panacea: its name in Google Sans Flex, a few glyphs like any family's — not a slice of 1 MB)
    const file = !validFamily(family) ? null : isXfont(family) ? (enabled() ? await sampleFile(XFONT_TEX_LATIN, XFONT_FAMILY) : null) : await sampleFile(family);
    if (!file) { res.status(404).end(); return; }
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.type('font/ttf').sendFile(file);
  });
  return r;
}
