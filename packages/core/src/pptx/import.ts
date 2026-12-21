/**
 * A PowerPoint file (.pptx) as an OverLyX deck: the slides' objects as the deck's own objects —
 * text boxes, pictures, shapes, tables, speaker notes — at their places, editable with the editor's
 * normal tools (DOCS.md "Import PowerPoint"). Runs where the file is: in the browser; the server
 * only receives the deck's index.html and its pictures (client deliverable/importpptx.ts).
 *
 * The parts that make or break it: placeholders inherit their place and their text's look from the
 * slide's layout and its master (a body placeholder usually has no position of its own); colours go
 * through the theme and the master's colour map; Office's faces become open faces with the same
 * metrics (fonts.ts). What has no equivalent is left out or shown as a labelled box, and the summary
 * says so, per kind with the slide numbers.
 *
 * Sizes: EMU / 9525 = CSS px (96 a inch), PowerPoint's 13.33 × 7.5 in slide is the deck's 1280 × 720.
 */
import { Zip } from './zip.ts';
import { Pkg } from './pkg.ts';
import { kid, kids, at, int, type XEl } from './xml.ts';
import { colorIn, colorOf, css, DEFAULT_MAP, type ColorCtx, type Rgba } from './color.ts';
import { builtInStyle, cellStyle, type Side, type TableFlags } from './tablestyle.ts';
import { chooseFace, commonGoogle, type FaceChoice } from './fonts.ts';
import { textBody, bodyProps, mergeInto, escAttr, escText, hasMath, mathConverts, type ChainStep, type Props, type TextOut } from './text.ts';
import { pictureType, type PictureType } from './media.ts';
import { adjusts, customPath, presetPoly, type Poly } from './geom.ts';
import { blankDeck } from '../html/deliverable.ts';
import { TEMPLATE_FONTS } from '../html/scientific-fonts.ts';

export interface PptxImportOptions {
  /** the deck's title (the file's name) */
  title?: string;
  /** a Google font's css2 family query for a face the file names, or null (default: a list of common ones) */
  google?: (name: string) => string | null;
  /** whether the browser draws a picture (decoded once); a picture that is not drawn becomes a labelled box */
  decodes?: (bytes: Uint8Array, mime: string) => Promise<boolean>;
  progress?: (done: number, total: number) => void;
}
/** a file of the deck, relative to its folder */
export interface PptxFile { path: string; bytes: Uint8Array; mime: string }
export interface PptxSummary {
  slides: number;
  /** slides the file has beyond the limit, left out */
  skipped: number;
  /** what was approximated or left out, with the slides (1-based) */
  items: { text: string; slides: number[] }[];
  /** faces replaced by open ones */
  fonts: { from: string; to: string; metric: boolean }[];
}
export interface PptxImport { title: string; width: number; height: number; html: string; files: PptxFile[]; summary: PptxSummary }

export const PPTX_LIMITS = { slides: 1000, pictures: 2000, pictureBytes: 64 * 1024 * 1024, pixels: 100_000_000 };

/** what the summary says, per kind */
const NOTES: Record<string, string> = {
  chart: 'Charts: shown as the picture the file keeps of them, else as a labelled box (their data is not imported)',
  smartart: 'SmartArt: its shapes as PowerPoint drew them (a group), without SmartArt\'s own editing',
  ole: 'Embedded objects (OLE): their preview picture',
  video: 'Videos: their poster frame only',
  audio: 'Sounds: left out',
  equation: 'Equations with constructs this import does not convert to TeX: as the picture PowerPoint stores beside them',
  picture: 'Pictures in a format a browser cannot show (EMF, WMF, TIFF): a labelled box, the file kept beside the deck',
  linked: 'Pictures linked from outside the file: a labelled box (never fetched)',
  shape: 'Shapes of an outline this import does not know: drawn as rectangles',
  outline: 'Outlines of shapes with text other than boxes (arrows, triangles …): left out',
  ink: 'Ink drawings: left out',
  animation: 'Animations: left out',
  transition: 'Slide transitions without an equivalent: left out',
  vertical: 'Vertical text: shown horizontally',
  link: 'Links to other slides or actions: kept as text',
  table: 'Tables: their style approximated',
  gradient: 'Gradients other than linear ones: approximated',
  pattern: 'Pattern fills: their foreground colour',
  effects: 'Shadows, glows, reflections and 3-D effects: left out',
};

const PX = 9525;
const r1 = (n: number) => Math.round(n * 10) / 10;
const px = (emu: number) => `${r1(emu / PX)}px`;

/* ------------------------------------------------------------------ theme, masters, layouts */

interface Theme { scheme: Record<string, string>; major: string; minor: string; fills: XEl[]; lines: XEl[]; bgFills: XEl[]; effects: XEl[] }
const OFFICE: Record<string, string> = { dk1: '000000', lt1: 'FFFFFF', dk2: '44546A', lt2: 'E7E6E6', accent1: '4472C4', accent2: 'ED7D31', accent3: 'A5A5A5', accent4: 'FFC000', accent5: '5B9BD5', accent6: '70AD47', hlink: '0563C1', folHlink: '954F72' };

interface Ph { type: string; idx: string; el: XEl }
interface Master { part: string; xml: XEl; theme: Theme; map: Record<string, string>; styles: Record<'title' | 'body' | 'other', XEl | null>; phs: Ph[]; n: number }
interface Layout { part: string; xml: XEl; master: Master; phs: Ph[]; map: Record<string, string> | null; n: number }

const NV = ['p:nvSpPr', 'p:nvPicPr', 'p:nvGraphicFramePr', 'p:nvCxnSpPr', 'p:nvGrpSpPr'];
function nvOf(el: XEl): XEl | null { return kid(el, ...NV); }
function phOf(el: XEl): Ph | null {
  const ph = at(nvOf(el), 'p:nvPr', 'p:ph');
  return ph ? { type: ph.attrs.type ?? 'obj', idx: ph.attrs.idx ?? '0', el } : null;
}
const isTitle = (t: string) => t === 'title' || t === 'ctrTitle';
/** the master placeholder a layout's (or slide's) placeholder of this type takes after */
const masterType = (t: string) => isTitle(t) ? 'title' : t === 'dt' || t === 'ftr' || t === 'sldNum' || t === 'hdr' ? t : 'body';
/** which of the master's text styles */
const styleKind = (t: string): 'title' | 'body' | 'other' => isTitle(t) ? 'title' : t === 'dt' || t === 'ftr' || t === 'sldNum' || t === 'hdr' ? 'other' : 'body';

function placeholders(tree: XEl | null): Ph[] {
  const out: Ph[] = [];
  for (const c of tree?.kids ?? []) { const p = phOf(c); if (p) out.push(p); }
  return out;
}
function matchLayout(ph: Ph, list: Ph[]): Ph | null {
  if (isTitle(ph.type)) return list.find(p => isTitle(p.type)) ?? null;
  return list.find(p => p.idx === ph.idx && !isTitle(p.type)) ?? list.find(p => p.type === ph.type) ?? null;
}
function matchMaster(ph: Ph, list: Ph[]): Ph | null {
  const t = masterType(ph.type);
  return list.find(p => masterType(p.type) === t) ?? null;
}

function mapOf(el: XEl | null): Record<string, string> | null {
  return el ? { ...el.attrs } : null;
}

/* ------------------------------------------------------------------ the import */

class Importer {
  readonly pkg: Pkg;
  readonly files: PptxFile[] = [];
  private media = new Map<string, { path: string; type: PictureType } | null>();
  private notes = new Map<string, Set<number>>();
  private fonts = new Map<string, FaceChoice>();
  private markers = new Map<string, string>();
  private themes = new Map<string, Promise<Theme>>();
  private masters = new Map<string, Promise<Master>>();
  private layouts = new Map<string, Promise<Layout>>();
  private pictures = 0;
  width = 0; height = 0;
  defaultStyle: XEl | null = null;
  /** the file's table styles by id (upper case) */
  tableStyles = new Map<string, XEl>();

  constructor(zip: Zip, readonly o: PptxImportOptions) { this.pkg = new Pkg(zip); }

  note(kind: string, slide: number): void {
    let s = this.notes.get(kind);
    if (!s) this.notes.set(kind, s = new Set());
    s.add(slide);
  }

  /** a face the file names, as CSS (theme references through `theme`) */
  font(name: string, theme: Theme): string {
    let n = name;
    if (n.startsWith('+mj')) n = theme.major;
    else if (n.startsWith('+mn')) n = theme.minor;
    let c = this.fonts.get(n);
    if (!c) this.fonts.set(n, c = chooseFace(n, this.o.google ?? commonGoogle));
    return c.css;
  }

  markerClass(look: string): string {
    let c = this.markers.get(look);
    if (!c) this.markers.set(look, c = `olp-m${this.markers.size + 1}`);
    return c;
  }

  theme(part: string | null): Promise<Theme> {
    const key = part ?? '';
    let t = this.themes.get(key);
    if (!t) {
      t = (async () => {
        const x = part ? await this.pkg.xml(part) : null;
        const te = kid(x, 'a:themeElements');
        const scheme: Record<string, string> = { ...OFFICE };
        for (const c of kid(te, 'a:clrScheme')?.kids ?? []) {
          const col = colorIn(c, { scheme: {}, map: {} });
          if (col) scheme[c.name.replace(/^a:/, '')] = css({ ...col, a: 1 }).slice(1).toUpperCase();
        }
        const fs = kid(te, 'a:fontScheme');
        const fmt = kid(te, 'a:fmtScheme');
        return {
          scheme,
          major: at(fs, 'a:majorFont', 'a:latin')?.attrs.typeface || 'Calibri Light',
          minor: at(fs, 'a:minorFont', 'a:latin')?.attrs.typeface || 'Calibri',
          fills: kid(fmt, 'a:fillStyleLst')?.kids ?? [],
          lines: kid(fmt, 'a:lnStyleLst')?.kids ?? [],
          bgFills: kid(fmt, 'a:bgFillStyleLst')?.kids ?? [],
          effects: kid(fmt, 'a:effectStyleLst')?.kids ?? [],
        };
      })();
      this.themes.set(key, t);
    }
    return t;
  }

  master(part: string): Promise<Master> {
    let m = this.masters.get(part);
    if (!m) {
      const n = this.masters.size;
      m = (async () => {
        const xml = await this.pkg.xml(part);
        if (!xml) throw new Error(`The file is damaged (${part} is missing).`);
        const th = await this.pkg.relOfType(part, 'theme');
        const ts = kid(xml, 'p:txStyles');
        return {
          part, xml, theme: await this.theme(th?.target ?? null),
          map: { ...DEFAULT_MAP, ...mapOf(kid(xml, 'p:clrMap')) },
          styles: { title: kid(ts, 'p:titleStyle'), body: kid(ts, 'p:bodyStyle'), other: kid(ts, 'p:otherStyle') },
          phs: placeholders(at(xml, 'p:cSld', 'p:spTree')),
          n,
        };
      })();
      this.masters.set(part, m);
    }
    return m;
  }

  layout(part: string): Promise<Layout> {
    let l = this.layouts.get(part);
    if (!l) {
      const n = this.layouts.size;
      l = (async () => {
        const xml = await this.pkg.xml(part);
        if (!xml) throw new Error(`The file is damaged (${part} is missing).`);
        const mr = await this.pkg.relOfType(part, 'slideMaster');
        if (!mr) throw new Error(`The file is damaged (${part} has no master).`);
        return { part, xml, master: await this.master(mr.target), phs: placeholders(at(xml, 'p:cSld', 'p:spTree')), map: mapOf(at(xml, 'p:clrMapOvr', 'a:overrideClrMapping')), n };
      })();
      this.layouts.set(part, l);
    }
    return l;
  }

  /** a picture of a part by relationship id: its path in the deck (null: none, or not drawable — `why` says) */
  async picture(part: string, rid: string | undefined, slide: number): Promise<{ path: string; type: PictureType } | { missing: string; path?: string } | null> {
    const rel = await this.pkg.rel(part, rid);
    if (!rel) return null;
    if (rel.external) { this.note('linked', slide); return { missing: 'Linked picture (not imported)' }; }
    if (this.media.has(rel.target)) {
      const m = this.media.get(rel.target);
      if (m && m.type.drawable) return m;
      if (m) { this.note('picture', slide); return { missing: `${m.type.label} picture — kept as ${m.path}`, path: m.path }; }
      return null;
    }
    this.media.set(rel.target, null);
    if (++this.pictures > PPTX_LIMITS.pictures) return { missing: 'Picture (too many pictures in the file)' };
    const bytes = await this.pkg.zip.read(rel.target, PPTX_LIMITS.pictureBytes).catch(() => null);
    if (!bytes) return null;
    const type = pictureType(bytes);
    if (!type) return { missing: 'Picture of an unknown format (not imported)' };
    if (type.w && type.h && type.w * type.h > PPTX_LIMITS.pixels) return { missing: `Picture too large (${type.w} × ${type.h} pixels)` };
    let drawable = type.drawable;
    if (drawable && this.o.decodes && !(await this.o.decodes(bytes, type.mime).catch(() => false))) drawable = false;
    const path = `media/${this.files.length + 1}.${type.ext}`;
    this.files.push({ path, bytes, mime: type.mime });
    const entry = { path, type: { ...type, drawable } };
    this.media.set(rel.target, entry);
    if (!drawable) { this.note('picture', slide); return { missing: `${type.label} picture — kept as ${path}`, path }; }
    return entry;
  }

  summary(slides: number, skipped: number): PptxSummary {
    const items = [...this.notes].map(([k, s]) => ({ text: NOTES[k] ?? k, slides: [...s].sort((a, b) => a - b) }));
    const fonts: PptxSummary['fonts'] = [];
    for (const [from, c] of this.fonts) if (c.replaced && from) fonts.push({ from, to: c.face || c.css, metric: !!c.metric });
    return { slides, skipped, items, fonts };
  }

  /** the deck's head: the fonts used (bundled ones embedded, Google ones linked) and the import's style rules */
  head(): { links: string; css: string } {
    const links: string[] = [], faces: string[] = [];
    const seen = new Set<string>();
    for (const c of this.fonts.values()) {
      if (!c.face || seen.has(c.face)) continue;
      seen.add(c.face);
      if (c.bundled && TEMPLATE_FONTS[c.face] && c.face !== 'Instrument Sans') faces.push(TEMPLATE_FONTS[c.face]);
      else if (c.google) links.push(`<link href="https://fonts.googleapis.com/css2?family=${c.google.replace(/ /g, '+')}&display=swap" rel="stylesheet">`);
    }
    const rules = [
      '/* imported from PowerPoint: lists as there — the sizes and markers are the paragraphs\' own */',
      '.slide :is(ul, ol) :is(ul, ol) { font-size: inherit; }',
      ':where(.slide li)::marker { color: inherit; }',
      '@counter-style olp-decimal-paren { system: extends decimal; suffix: ") "; }',
      '@counter-style olp-decimal-parens { system: extends decimal; prefix: "("; suffix: ") "; }',
      '@counter-style olp-lower-alpha-paren { system: extends lower-alpha; suffix: ") "; }',
      '@counter-style olp-upper-alpha-paren { system: extends upper-alpha; suffix: ") "; }',
      '@counter-style olp-lower-alpha-parens { system: extends lower-alpha; prefix: "("; suffix: ") "; }',
      '@counter-style olp-lower-roman-paren { system: extends lower-roman; suffix: ") "; }',
    ];
    for (const [look, cls] of this.markers) {
      const [type, marker] = look.split('|');
      rules.push(`.${cls} { ${type}; }`);
      if (marker) rules.push(`.${cls}::marker { ${marker}; }`);
    }
    return { links: links.join('\n'), css: [...faces, ...rules].join('\n  ') };
  }
}

/* ------------------------------------------------------------------ shapes */

/** where a part's objects are placed: the group's child space mapped into its box */
interface Space { ox: number; oy: number; sx: number; sy: number }
const TOP: Space = { ox: 0, oy: 0, sx: 1, sy: 1 };

interface Ctx {
  im: Importer;
  /** the part whose relationships the objects use */
  part: string;
  slide: number;
  color: ColorCtx;
  theme: Theme;
  layout: Layout;
  master: Master;
  /** objects of the layout or the master (not the slide's own): their key prefix for data-ol-master */
  key?: string;
}

interface Geom { x: number; y: number; w: number; h: number; rot: number; flipH: boolean; flipV: boolean }
function geomOf(xfrm: XEl | null, sp: Space): Geom | null {
  if (!xfrm) return null;
  const off = kid(xfrm, 'a:off'), ext = kid(xfrm, 'a:ext');
  if (!off || !ext) return null;
  const x = (int(off, 'x') ?? 0), y = (int(off, 'y') ?? 0), w = (int(ext, 'cx') ?? 0), h = (int(ext, 'cy') ?? 0);
  return {
    x: (x - sp.ox) * sp.sx, y: (y - sp.oy) * sp.sy, w: w * sp.sx, h: h * sp.sy,
    rot: (int(xfrm, 'rot') ?? 0) / 60000, flipH: xfrm.attrs.flipH === '1', flipV: xfrm.attrs.flipV === '1',
  };
}
function placeCss(g: Geom, height: 'height' | 'min-height' | null): [string, string][] {
  const d: [string, string][] = [['position', 'absolute'], ['left', px(g.x)], ['top', px(g.y)], ['width', px(g.w)]];
  if (height) d.push([height, px(g.h)]);
  return d;
}
const styleAttr = (d: [string, string][]) => d.length ? ` style="${escAttr(d.map(([k, v]) => `${k}: ${v}`).join('; '))}"` : '';

/** a fill element as a CSS background (null: none, undefined: no fill element) */
async function fillCss(f: XEl | null | undefined, c: Ctx): Promise<string | null | undefined> {
  if (!f) return undefined;
  switch (f.name) {
    case 'a:noFill': return null;
    case 'a:solidFill': { const col = colorIn(f, c.color); return col ? css(col) : null; }
    case 'a:gradFill': return gradientCss(f, c);
    case 'a:blipFill': {
      const pic = await c.im.picture(c.part, kid(f, 'a:blip')?.attrs['r:embed'], c.slide);
      if (!pic || !('type' in pic)) return null;
      const tile = !!kid(f, 'a:tile');
      return `url('${pic.path}') ${tile ? 'top left / auto repeat' : 'center / 100% 100% no-repeat'}`;
    }
    case 'a:pattFill': { c.im.note('pattern', c.slide); const col = colorIn(kid(f, 'a:fgClr'), c.color); return col ? css(col) : null; }
    default: return undefined;
  }
}
function gradientCss(g: XEl, c: Ctx): string | null {
  const stops = kids(kid(g, 'a:gsLst'), 'a:gs').map(gs => ({ pos: (int(gs, 'pos') ?? 0) / 1000, col: colorIn(gs, c.color) }))
    .filter((s): s is { pos: number; col: Rgba } => !!s.col).sort((a, b) => a.pos - b.pos);
  if (!stops.length) return null;
  if (stops.length === 1) return css(stops[0].col);
  const list = stops.map(s => `${css(s.col)} ${r1(s.pos)}%`).join(', ');
  const lin = kid(g, 'a:lin');
  if (lin || !kid(g, 'a:path')) return `linear-gradient(${r1(((int(lin, 'ang') ?? 0) / 60000 + 90) % 360)}deg, ${list})`;
  c.im.note('gradient', c.slide);
  return `radial-gradient(circle, ${list})`;
}

/** the fill group child of spPr-like elements, the first of a chain that has one */
function firstFill(els: (XEl | null | undefined)[]): XEl | null {
  for (const e of els) { const f = kid(e, 'a:noFill', 'a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill', 'a:grpFill'); if (f) return f; }
  return null;
}

/** a theme style (fill / line / background) by a reference's index, with the reference's colour as phClr */
function themeStyle(list: XEl[], ref: XEl | null, c: Ctx, base = 1): { el: XEl; color: ColorCtx } | null {
  const idx = int(ref, 'idx') ?? 0;
  if (!ref || idx < base) return null;
  const el = list[idx - base];
  if (!el) return null;
  return { el, color: { ...c.color, ph: colorIn(ref, c.color) } };
}

async function shapeFill(spPrs: (XEl | null | undefined)[], style: XEl | null, c: Ctx): Promise<string | null> {
  const f = firstFill(spPrs);
  if (f && f.name !== 'a:grpFill') return (await fillCss(f, c)) ?? null;
  const ts = themeStyle(c.theme.fills, kid(style, 'a:fillRef'), c);
  if (ts) return (await fillCss(ts.el, { ...c, color: ts.color })) ?? null;
  return null;
}

/** the outline: CSS border width, style and colour, or null */
function lineCss(spPrs: (XEl | null | undefined)[], style: XEl | null, c: Ctx): { w: number; style: string; color: string; head?: string; tail?: string } | null {
  const p: Props = { a: {}, k: new Map() };
  let color = c.color;
  const ts = themeStyle(c.theme.lines, kid(style, 'a:lnRef'), c);
  if (ts) { mergeInto(p, ts.el); color = ts.color; }
  for (const s of [...spPrs].reverse()) mergeInto(p, kid(s, 'a:ln'));
  const fill = p.k.get('fill');
  if (!fill || fill.name === 'a:noFill') return null;
  const col = fill.name === 'a:solidFill' ? colorIn(fill, color) : fill.name === 'a:gradFill' ? colorIn(kid(kid(fill, 'a:gsLst'), 'a:gs'), color) : null;
  if (!col) return null;
  const w = Number(p.a.w ?? 9525) / PX;
  const dash = p.k.get('a:prstDash')?.attrs.val ?? 'solid';
  return {
    w, style: /dot/i.test(dash) && !/dash/i.test(dash) ? 'dotted' : dash === 'solid' ? 'solid' : 'dashed', color: css(col),
    head: p.k.get('a:headEnd')?.attrs.type, tail: p.k.get('a:tailEnd')?.attrs.type,
  };
}

/** an element somewhere below `el` has this name */
function hasDesc(el: XEl | null | undefined, name: string): boolean {
  if (!el) return false;
  for (const k of el.kids) if (k.name === name || hasDesc(k, name)) return true;
  return false;
}

/** a labelled box for what is not imported */
function missingBox(g: Geom, label: string, extra = ''): string {
  return `<div${extra} style="position: absolute; left: ${px(g.x)}; top: ${px(g.y)}; width: ${px(g.w)}; height: ${px(g.h)}; border: 1.5px dashed #9aa0a6; color: #5f6368; background: rgba(241, 243, 244, 0.6); display: flex; align-items: center; justify-content: center; text-align: center; font: 14px/1.3 sans-serif; padding: 6px">${escText(label)}</div>`;
}

function masterAttr(c: Ctx, el: XEl): string {
  if (!c.key) return '';
  const id = int(kid(nvOf(el), 'p:cNvPr'), 'id') ?? 0;
  return ` data-ol-master="${c.key}-${id}"`;
}

/** outlines drawn as the editor's own shape boxes (a div with a fill, a border and a radius) */
const BOX_SHAPES = new Set(['rect', 'roundRect', 'ellipse', 'flowChartProcess', 'flowChartAlternateProcess', 'round2SameRect', 'flowChartConnector', 'flowChartTerminator']);

const polyPath = (p: Poly, w: number, h: number) => p.map(([x, y], i) => `${i ? 'L' : 'M'}${r1(x * w)} ${r1(y * h)}`).join('') + 'Z';

/** a CSS fill (shapeFill's) as SVG paint: a colour, or a linear gradient defined beside it */
function svgPaint(fill: string | null, id: string): { paint: string; defs: string } {
  if (!fill) return { paint: 'none', defs: '' };
  const lin = /^linear-gradient\(([\d.]+)deg, (.*)\)$/.exec(fill);
  if (lin) {
    const a = Number(lin[1]) * Math.PI / 180, sx = Math.sin(a) / 2, cy = Math.cos(a) / 2;
    const stops = [...lin[2].matchAll(/(#[0-9a-f]{6}|rgba\([^)]*\)) ([\d.]+)%/g)].map(m => `<stop offset="${m[2]}%" stop-color="${m[1]}"/>`).join('');
    return { paint: `url(#${id})`, defs: `<linearGradient id="${id}" x1="${r1(0.5 - sx)}" y1="${r1(0.5 + cy)}" x2="${r1(0.5 + sx)}" y2="${r1(0.5 - cy)}">${stops}</linearGradient>` };
  }
  if (/^(#[0-9a-f]{6}|rgba\([\d., ]+\))$/.test(fill)) return { paint: fill, defs: '' };
  // a picture or a radial gradient: its first colour
  return { paint: /(#[0-9a-f]{6})/.exec(fill)?.[1] ?? 'none', defs: '' };
}

/** a shape without text that is no box: an SVG drawing of its outline, as the editor draws its own polygons */
function svgShape(el: XEl, c: Ctx, g: Geom, d: string, fill: string | null, line: ReturnType<typeof lineCss>, flip: boolean): string {
  const W = Math.max(1, r1(g.w / PX)), H = Math.max(1, r1(g.h / PX));
  const id = `olp-g${c.key ? `-${c.key}` : c.slide}-${int(kid(nvOf(el), 'p:cNvPr'), 'id') ?? 0}`;
  const { paint, defs } = svgPaint(fill, id);
  const stroke = line ? ` stroke="${line.color}" stroke-width="${r1(Math.max(0.5, line.w))}" stroke-linejoin="round" vector-effect="non-scaling-stroke"${line.style === 'dashed' ? ` stroke-dasharray="${r1(line.w * 4)} ${r1(line.w * 3)}"` : line.style === 'dotted' ? ` stroke-dasharray="${r1(line.w)} ${r1(line.w * 2)}"` : ''}` : ' stroke="none"';
  const turn: [string, string][] = [];
  if (g.rot) turn.push(['rotate', `${r1(g.rot)}deg`]);
  if (flip && (g.flipH || g.flipV)) turn.push(['scale', `${g.flipH ? -1 : 1} ${g.flipV ? -1 : 1}`]);
  return `<svg${masterAttr(c, el)}${styleAttr([...placeCss(g, 'height'), ['overflow', 'visible'], ...turn])} viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${defs ? `<defs>${defs}</defs>` : ''}<path d="${d}" fill="${paint}"${stroke}/></svg>`;
}

const PH_ROLE: Record<string, string> = { title: 'title', ctrTitle: 'title', subTitle: 'subtitle', body: 'body', obj: 'body', pic: 'picture' };

/** a text shape or a drawn shape (p:sp) */
async function spHtml(el: XEl, c: Ctx, sp: Space): Promise<string> {
  const nv = nvOf(el);
  if (kid(nv, 'p:cNvPr')?.attrs.hidden === '1') return '';
  const ph = phOf(el);
  // a placeholder of a layout or the master is a prompt, never drawn on a slide
  if (ph && c.key) return '';
  let lph: XEl | null = null, mph: XEl | null = null;
  if (ph) {
    const l = matchLayout(ph, c.layout.phs);
    lph = l?.el ?? null;
    mph = (l ? matchMaster(l, c.master.phs) : matchMaster(ph, c.master.phs))?.el ?? null;
  }
  const spPr = kid(el, 'p:spPr');
  const chainSpPr = [spPr, kid(lph, 'p:spPr'), kid(mph, 'p:spPr')];
  const xfrm = chainSpPr.map(s => kid(s, 'a:xfrm')).find(Boolean) ?? null;
  const g = geomOf(xfrm, sp);
  if (!g) return '';
  const style = kid(el, 'p:style');
  // the text: the master's text style for its kind, the placeholders' list styles, the style's font
  const txBody = kid(el, 'p:txBody');
  const chain: ChainStep[] = [{ list: c.im.defaultStyle }];
  if (ph) chain.push({ list: c.master.styles[styleKind(ph.type)] });
  const fontRef = kid(style, 'a:fontRef');
  if (fontRef) {
    const col = colorIn(fontRef, c.color);
    const latin: XEl = { name: 'a:latin', attrs: { typeface: fontRef.attrs.idx === 'major' ? '+mj-lt' : '+mn-lt' }, kids: [], text: '' };
    const run: XEl = { name: 'a:defRPr', attrs: {}, kids: col ? [{ name: 'a:solidFill', attrs: {}, kids: [{ name: 'a:srgbClr', attrs: { val: css({ ...col, a: 1 }).slice(1) }, kids: [], text: '' }], text: '' }, latin] : [latin], text: '' };
    chain.push({ run });
  }
  chain.push({ list: kid(kid(mph, 'p:txBody'), 'a:lstStyle') }, { list: kid(kid(lph, 'p:txBody'), 'a:lstStyle') });
  const body = bodyProps([kid(kid(mph, 'p:txBody'), 'a:bodyPr'), kid(kid(lph, 'p:txBody'), 'a:bodyPr'), kid(txBody, 'a:bodyPr')]);
  const autofit = body.k.get('autofit');
  const fontScale = autofit?.name === 'a:normAutofit' ? (int(autofit, 'fontScale') ?? 100000) / 100000 : 1;
  const lnRed = autofit?.name === 'a:normAutofit' ? (int(autofit, 'lnSpcReduction') ?? 0) / 100000 : 0;
  if (body.a.vert && body.a.vert !== 'horz') c.im.note('vertical', c.slide);
  const rels = await c.im.pkg.rels(c.part);
  const text: TextOut = textBody(txBody ?? (ph ? { name: 'p:txBody', attrs: {}, kids: [], text: '' } : null), chain, {
    color: c.color, font: f => c.im.font(f, c.theme), slideNumber: c.slide, fontScale, lnSpcReduction: lnRed,
    markerClass: l => c.im.markerClass(l), note: k => c.im.note(k, c.slide),
    link: rid => {
      const r = rid ? rels.get(rid) : undefined;
      if (r?.external && /^(https?:|mailto:)/i.test(r.target)) return r.target;
      if (rid) c.im.note('link', c.slide);
      return null;
    },
  });
  const fill = await shapeFill(chainSpPr, style, c);
  const line = lineCss(chainSpPr, style, c);
  // effects (shadow, glow, 3-D) of its own or of the theme's style it refers to: not drawn
  const effectRef = int(kid(style, 'a:effectRef'), 'idx') ?? 0;
  if ((fill || line) && (kid(kid(spPr, 'a:effectLst'), 'a:outerShdw', 'a:innerShdw', 'a:glow', 'a:reflection', 'a:softEdge', 'a:prstShdw') || kid(spPr, 'a:scene3d', 'a:sp3d')
    || (effectRef > 0 && !kid(spPr, 'a:effectLst') && (c.theme.effects[effectRef - 1]?.kids.some(k => (k.name === 'a:effectLst' && k.kids.length > 0) || k.name === 'a:scene3d' || k.name === 'a:sp3d') ?? false)))) c.im.note('effects', c.slide);
  const geomEl = chainSpPr.map(s => kid(s, 'a:prstGeom', 'a:custGeom')).find(Boolean) ?? null;
  const prst = geomEl?.name === 'a:prstGeom' ? geomEl.attrs.prst ?? 'rect' : geomEl ? 'custom' : 'rect';
  // a shape filled with a picture and no text (an equation's fallback, a picture drawn as a shape): a picture
  const blip = firstFill(chainSpPr);
  if (blip?.name === 'a:blipFill' && text.empty) {
    return picHtmlFrom(el, blip, g, c, kid(nv, 'p:cNvPr')?.attrs.descr ?? '', prst);
  }
  const role = ph ? PH_ROLE[ph.type] : undefined;
  // (an empty placeholder of no kind the deck has — a date, a footer, a chart's — is a prompt only)
  if (text.empty && !fill && !line && !role) return '';
  const visual = !!fill || !!line;
  // other outlines than boxes: an SVG drawing (no text), else the box clipped to the outline
  let poly: Poly | null = null, custom: { d: string; filled: boolean; stroked: boolean } | null = null;
  if (visual && !BOX_SHAPES.has(prst)) {
    if (geomEl?.name === 'a:custGeom') custom = customPath(geomEl, g.w / PX, g.h / PX);
    else poly = presetPoly(prst, g.w, g.h, adjusts(geomEl));
    if (poly && g.flipH) poly = poly.map(([x, y]) => [1 - x, y]);
    if (poly && g.flipV) poly = poly.map(([x, y]) => [x, 1 - y]);
    if (!poly && !custom) c.im.note('shape', c.slide);
    else if (text.empty) return svgShape(el, c, g, poly ? polyPath(poly, g.w / PX, g.h / PX) : custom!.d, custom && !custom.filled ? null : fill, custom && !custom.stroked ? null : line, !!custom);
  }

  const decls: [string, string][] = placeCss(g, visual ? 'height' : 'min-height');
  // the insets, inside the shape's text rectangle (an ellipse's inscribed one, a rounded rectangle's off its corners)
  const gd = kids(kid(geomEl, 'a:avLst'), 'a:gd').find(x => x.attrs.name === 'adj' || x.attrs.name === 'adj1');
  const adj = Number(/val (-?\d+)/.exec(gd?.attrs.fmla ?? '')?.[1] ?? 16667) / 100000;
  const [ex, ey] = prst === 'ellipse' || prst === 'flowChartConnector' ? [g.w / sp.sx * 0.14645, g.h / sp.sy * 0.14645]
    : prst === 'roundRect' ? [Math.min(g.w / sp.sx, g.h / sp.sy) * adj * 0.29289, Math.min(g.w / sp.sx, g.h / sp.sy) * adj * 0.29289] : [0, 0];
  const l = Number(body.a.lIns ?? 91440) + ex, t = Number(body.a.tIns ?? 45720) + ey, r = Number(body.a.rIns ?? 91440) + ex, b = Number(body.a.bIns ?? 45720) + ey;
  decls.push(['padding', `${px(t * sp.sy)} ${px(r * sp.sx)} ${px(b * sp.sy)} ${px(l * sp.sx)}`]);
  decls.push(['margin', '0']);
  const anchor = body.a.anchor ?? 't';
  const title = role === 'title';
  const flex = anchor === 'ctr' || anchor === 'b';
  if (flex && !text.empty) decls.push(['display', 'flex'], ['flex-direction', 'column'], ['justify-content', anchor === 'ctr' ? 'center' : 'flex-end']);
  if (fill) decls.push(['background', fill]);
  if (line && !poly && !custom) decls.push(['border', `${r1(Math.max(0.5, line.w))}px ${line.style} ${line.color}`]);
  else if (line) c.im.note('outline', c.slide);
  if (poly) decls.push(['clip-path', `polygon(${poly.map(([x, y]) => `${r1(x * 100)}% ${r1(y * 100)}%`).join(', ')})`]);
  else if (custom) decls.push(['clip-path', `path('${custom.d}')`]);
  if (prst === 'flowChartTerminator') decls.push(['border-radius', px(g.h / 2)]);
  if (prst === 'ellipse' || prst === 'flowChartConnector') decls.push(['border-radius', '50%']);
  else if (prst === 'roundRect' || prst === 'flowChartAlternateProcess' || prst === 'round2SameRect') {
    decls.push(['border-radius', px(Math.min(g.w, g.h) * adj)]);
  }
  if (g.rot) decls.push(['rotate', `${r1(g.rot)}deg`]);
  if (body.a.wrap === 'none') decls.push(['white-space', 'nowrap']);
  decls.push(...text.box.filter(([k]) => !(title && flex && k === 'font-weight')));
  if (title && text.align && !flex) decls.push(['text-align', text.align]);
  if (title && !text.box.some(([k]) => k === 'font-weight')) decls.push(['font-weight', '400']);
  const keyAttr = masterAttr(c, el);
  const phAttr = role && !c.key ? ` data-ol-ph="${role}"` : '';
  if (text.empty) {
    // an empty placeholder: the editor's prompt ("Click to add title") in the place and look its text would have
    const tag = title ? 'h2' : role === 'body' ? 'ul' : role === 'picture' ? 'div' : 'p';
    if (role === 'body') decls.push(['list-style-position', 'outside']);
    return `<${tag}${phAttr}${keyAttr}${styleAttr(decls)}></${tag}>`;
  }
  if (title) {
    if (flex) return `<div${phAttr}${keyAttr}${styleAttr(decls)}><h2 style="margin: 0; font: inherit${text.align ? `; text-align: ${text.align}` : ''}">${text.inline}</h2></div>`;
    return `<h2${phAttr}${keyAttr}${styleAttr(decls)}>${text.inline}</h2>`;
  }
  return `<div${phAttr}${keyAttr}${styleAttr(decls)}>${text.html}</div>`;
}

/** a picture: an img, a crop frame around one, or a labelled box */
async function picHtmlFrom(el: XEl, blipFill: XEl, g: Geom, c: Ctx, alt: string, prst = 'rect'): Promise<string> {
  const blip = kid(blipFill, 'a:blip');
  // an SVG version beside the picture (PowerPoint keeps a PNG for older readers)
  const svgRid = kids(kid(blip, 'a:extLst'), 'a:ext').map(e => kid(e, 'asvg:svgBlip')?.attrs['r:embed']).find(Boolean);
  let pic = svgRid ? await c.im.picture(c.part, svgRid, c.slide) : null;
  if (!pic || !('type' in pic)) pic = await c.im.picture(c.part, blip?.attrs['r:embed'] ?? undefined, c.slide) ?? (blip?.attrs['r:link'] ? await c.im.picture(c.part, blip.attrs['r:link'], c.slide) : null);
  const keyAttr = masterAttr(c, el);
  if (!pic) return '';
  if (!('type' in pic)) return missingBox(g, pic.missing, keyAttr);
  const src = rect(kid(blipFill, 'a:srcRect'));
  const turn: [string, string][] = [];
  if (g.rot) turn.push(['rotate', `${r1(g.rot)}deg`]);
  if (g.flipH || g.flipV) turn.push(['scale', `${g.flipH ? -1 : 1} ${g.flipV ? -1 : 1}`]);
  const round: [string, string][] = prst === 'ellipse' ? [['border-radius', '50%']] : prst === 'roundRect' ? [['border-radius', px(Math.min(g.w, g.h) * 0.16667)]] : [];
  const line = lineCss([kid(el, 'p:spPr')], kid(el, 'p:style'), c);
  const border: [string, string][] = line ? [['outline', `${r1(Math.max(0.5, line.w))}px ${line.style} ${line.color}`], ['outline-offset', `-${r1(line.w / 2)}px`]] : [];
  const altAttr = ` alt="${escAttr(alt)}"`;
  if (!src) return `<img src="${pic.path}"${altAttr}${keyAttr}${styleAttr([...placeCss(g, 'height'), ...turn, ...round, ...border])}>`;
  // cropped (fractions of the picture cut off each side; negative: space added): the editor's crop frame
  const fw = 1 - src.l - src.r, fh = 1 - src.t - src.b;
  if (fw <= 0.001 || fh <= 0.001) return '';
  const W = g.w / fw, H = g.h / fh;
  const inner: [string, string][] = [['position', 'absolute'], ['left', px(-src.l * W)], ['top', px(-src.t * H)], ['width', px(W)], ['height', px(H)], ['max-width', 'none'], ['max-height', 'none']];
  return `<div class="ol-crop"${keyAttr}${styleAttr([...placeCss(g, 'height'), ['overflow', 'hidden'], ...turn, ...round, ...border])}><img src="${pic.path}"${altAttr}${styleAttr(inner)}></div>`;
}
function rect(r: XEl | null): { l: number; t: number; r: number; b: number } | null {
  if (!r) return null;
  const v = (k: string) => (int(r, k) ?? 0) / 100000;
  const o = { l: v('l'), t: v('t'), r: v('r'), b: v('b') };
  return o.l || o.t || o.r || o.b ? o : null;
}

async function picHtml(el: XEl, c: Ctx, sp: Space): Promise<string> {
  const nv = nvOf(el);
  if (kid(nv, 'p:cNvPr')?.attrs.hidden === '1') return '';
  const ph = phOf(el);
  let chainSpPr: (XEl | null)[] = [kid(el, 'p:spPr')];
  if (ph) {
    const l = matchLayout(ph, c.layout.phs);
    const m = l ? matchMaster(l, c.master.phs) : matchMaster(ph, c.master.phs);
    chainSpPr = [...chainSpPr, kid(l?.el, 'p:spPr'), kid(m?.el, 'p:spPr')];
  }
  const g = geomOf(chainSpPr.map(s => kid(s, 'a:xfrm')).find(Boolean) ?? null, sp);
  if (!g) return '';
  const nvPr = kid(nv, 'p:nvPr');
  // a sound is left out (its icon with it); a video keeps its poster frame
  if (kid(nvPr, 'a:audioFile', 'a:wavAudioFile', 'a:audioCd')) { c.im.note('audio', c.slide); return ''; }
  if (kid(nvPr, 'a:videoFile', 'a:quickTimeFile') || kids(kid(nvPr, 'p:extLst'), 'p:ext').some(e => kid(e, 'p14:media'))) c.im.note('video', c.slide);
  const prst = chainSpPr.map(s => kid(s, 'a:prstGeom')).find(Boolean)?.attrs.prst ?? 'rect';
  return picHtmlFrom(el, kid(el, 'p:blipFill') ?? { name: 'p:blipFill', attrs: {}, kids: [], text: '' }, g, c, kid(nv, 'p:cNvPr')?.attrs.descr ?? '', prst);
}

/** a line or connector: the editor's line SVG */
function cxnHtml(el: XEl, c: Ctx, sp: Space): string {
  const nv = nvOf(el);
  if (kid(nv, 'p:cNvPr')?.attrs.hidden === '1') return '';
  const spPr = kid(el, 'p:spPr');
  const g = geomOf(kid(spPr, 'a:xfrm'), sp);
  if (!g) return '';
  const line = lineCss([spPr], kid(el, 'p:style'), c);
  if (!line) return '';
  const W = Math.max(1, r1(g.w / PX)), H = Math.max(1, r1(g.h / PX));
  const [x1, x2] = g.flipH ? [W, 0] : [0, W], [y1, y2] = g.flipV ? [H, 0] : [0, H];
  // an elbow or curved connector: through the middle (its adjust), else a straight line
  const prst = kid(spPr, 'a:prstGeom')?.attrs.prst ?? 'line';
  const mid = x1 + (x2 - x1) * ((adjusts(kid(spPr, 'a:prstGeom')).adj1 ?? 50000) / 100000);
  const d = prst === 'bentConnector2' ? `M${x1} ${y1}H${x2}V${y2}` : /^bentConnector[345]$/.test(prst) ? `M${x1} ${y1}H${r1(mid)}V${y2}H${x2}`
    : /^curvedConnector[345]$/.test(prst) ? `M${x1} ${y1}C${r1(mid)} ${y1} ${r1(mid)} ${y2} ${x2} ${y2}` : '';
  const arrow = (t?: string) => !!t && t !== 'none';
  const head = arrow(line.head), tail = arrow(line.tail);
  // (a master's line is the same on every slide: so is its marker's id)
  const id = `olp-a${c.key ? `-${c.key}` : c.slide}-${int(kid(nv, 'p:cNvPr'), 'id') ?? 0}`;
  const defs = head || tail ? `<defs><marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="currentColor"/></marker></defs>` : '';
  const dash = line.style === 'dashed' ? ` stroke-dasharray="${r1(line.w * 4)} ${r1(line.w * 3)}"` : line.style === 'dotted' ? ` stroke-dasharray="${r1(line.w)} ${r1(line.w * 2)}" stroke-linecap="round"` : '';
  const turn = g.rot ? `; rotate: ${r1(g.rot)}deg` : '';
  return `<svg${masterAttr(c, el)} style="position: absolute; left: ${px(g.x)}; top: ${px(g.y)}; width: ${W}px; height: ${H}px; overflow: visible; color: ${line.color}${turn}" viewBox="0 0 ${W} ${H}">${defs}${d ? `<path d="${d}" fill="none"` : `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"`} stroke="currentColor" stroke-width="${r1(Math.max(0.5, line.w))}"${dash}${tail ? ` marker-end="url(#${id})"` : ''}${head ? ` marker-start="url(#${id})"` : ''}/></svg>`;
}

/** a line (a:ln, or a theme line by a:lnRef) as a CSS border */
function borderCss(l: XEl | undefined | null, c: Ctx): string | null {
  if (!l) return null;
  let ln: XEl | null = l, color = c.color;
  if (l.name === 'a:lnRef') { const ts = themeStyle(c.theme.lines, l, c); if (!ts) return null; ln = ts.el; color = ts.color; }
  const f = kid(ln, 'a:noFill', 'a:solidFill');
  if (!f || f.name === 'a:noFill') return 'none';
  const col = colorIn(f, color);
  if (!col) return null;
  const dash = kid(ln, 'a:prstDash')?.attrs.val ?? 'solid';
  return `${r1(Math.max(0.5, Number(ln?.attrs.w ?? 12700) / PX))}px ${dash === 'solid' ? 'solid' : /dot/i.test(dash) && !/dash/i.test(dash) ? 'dotted' : 'dashed'} ${css(col)}`;
}

/** a table: the deck's table.ol-table, cells with the table style's and their own fills, borders and text */
async function tableHtml(el: XEl, tbl: XEl, g: Geom, c: Ctx): Promise<string> {
  const cols = kids(kid(tbl, 'a:tblGrid'), 'a:gridCol').map(gc => int(gc, 'w') ?? 0);
  const total = cols.reduce((a, b) => a + b, 0) || 1;
  const tblPr = kid(tbl, 'a:tblPr');
  const on = (k: string) => tblPr?.attrs[k] === '1' || tblPr?.attrs[k] === 'true';
  const flags: TableFlags = { firstRow: on('firstRow'), lastRow: on('lastRow'), firstCol: on('firstCol'), lastCol: on('lastCol'), bandRow: on('bandRow'), bandCol: on('bandCol') };
  const styleId = kid(tblPr, 'a:tableStyleId')?.text.trim() ?? '';
  const style = kid(tblPr, 'a:tblStyle') ?? (styleId ? c.im.tableStyles.get(styleId.toUpperCase()) ?? builtInStyle(styleId) : null);
  if (styleId && !style) c.im.note('table', c.slide);
  const rows = kids(tbl, 'a:tr');
  const n = rows.length, m = cols.length;
  const rels = await c.im.pkg.rels(c.part);
  const out: string[] = [];
  for (let r = 0; r < n; r++) {
    const cells: string[] = [];
    const tcs = kids(rows[r], 'a:tc');
    for (let ci = 0; ci < tcs.length; ci++) {
      const tc = tcs[ci];
      if (tc.attrs.hMerge === '1' || tc.attrs.vMerge === '1') continue;
      const tcPr = kid(tc, 'a:tcPr');
      const cs = cellStyle(style, flags, r, ci, n, m);
      // the style's text colour and weight, under the cell's own
      const colEl = cs.color ? colorOf(cs.color, c.color) : null;
      const run: XEl = { name: 'a:defRPr', attrs: { ...(cs.bold !== undefined ? { b: cs.bold ? '1' : '0' } : {}), ...(cs.italic !== undefined ? { i: cs.italic ? '1' : '0' } : {}) }, kids: colEl ? [{ name: 'a:solidFill', attrs: {}, kids: [{ name: 'a:srgbClr', attrs: { val: css({ ...colEl, a: 1 }).slice(1) }, kids: [], text: '' }], text: '' }] : [], text: '' };
      const text = textBody(kid(tc, 'a:txBody') ?? { name: 'a:txBody', attrs: {}, kids: [], text: '' }, [{ list: c.im.defaultStyle }, { run }], {
        color: c.color, font: f => c.im.font(f, c.theme), slideNumber: c.slide, fontScale: 1, lnSpcReduction: 0,
        markerClass: l => c.im.markerClass(l), note: k => c.im.note(k, c.slide),
        link: rid => { const x = rid ? rels.get(rid) : undefined; return x?.external && /^(https?:|mailto:)/i.test(x.target) ? x.target : null; },
      });
      const st: [string, string][] = [];
      const own = kid(tcPr, 'a:noFill', 'a:solidFill', 'a:gradFill', 'a:blipFill');
      let fill: string | null | undefined = await fillCss(own, c);
      if (fill === undefined && cs.fill) {
        if (cs.fill.name === 'a:fillRef') { const ts = themeStyle(c.theme.fills, cs.fill, c); fill = ts ? await fillCss(ts.el, { ...c, color: ts.color }) : undefined; }
        else fill = await fillCss(cs.fill, c);
      }
      if (fill) st.push(['background', fill]);
      const sides: [Side, string][] = [['top', 'a:lnT'], ['right', 'a:lnR'], ['bottom', 'a:lnB'], ['left', 'a:lnL']];
      for (const [side, tag] of sides) {
        const b = borderCss(kid(tcPr, tag), c) ?? borderCss(cs.sides[side], c);
        if (b && b !== 'none') st.push([`border-${side}`, b]);
      }
      const anchor = tcPr?.attrs.anchor;
      st.push(['vertical-align', anchor === 'ctr' ? 'middle' : anchor === 'b' ? 'bottom' : 'top']);
      const mg = (k: string, d: number) => px(Number(tcPr?.attrs[k] ?? d));
      st.push(['padding', `${mg('marT', 45720)} ${mg('marR', 91440)} ${mg('marB', 45720)} ${mg('marL', 91440)}`]);
      st.push(...text.box);
      const tag = flags.firstRow && r === 0 ? 'th' : 'td';
      if (tag === 'th' && !text.box.some(([k]) => k === 'font-weight')) st.push(['font-weight', '400']);
      const span = (int(tc, 'gridSpan') ?? 1) > 1 ? ` colspan="${int(tc, 'gridSpan')}"` : '';
      const rspan = (int(tc, 'rowSpan') ?? 1) > 1 ? ` rowspan="${int(tc, 'rowSpan')}"` : '';
      cells.push(`<${tag}${span}${rspan}${styleAttr(st)}>${text.empty ? '' : text.html}</${tag}>`);
    }
    const h = int(rows[r], 'h');
    out.push(`  <tr${h ? ` style="height: ${px(h)}"` : ''}>${cells.join('')}</tr>`);
  }
  const colgroup = `<colgroup>${cols.map(w => `<col style="width: ${r1(w / total * 100)}%">`).join('')}</colgroup>`;
  return `<table class="ol-table" data-ol-borders="none"${masterAttr(c, el)} style="position: absolute; left: ${px(g.x)}; top: ${px(g.y)}; width: ${px(g.w)}">\n  ${colgroup}\n${out.join('\n')}\n</table>`;
}

/** a SmartArt as PowerPoint drew it (its drawing part, dsp:): its shapes in a group at the frame's place */
async function smartArtHtml(el: XEl, data: XEl | null, g: Geom, c: Ctx): Promise<string | null> {
  const ids = kid(data, 'dgm:relIds');
  const dm = await c.im.pkg.rel(c.part, ids?.attrs['r:dm']);
  const model = dm ? await c.im.pkg.xml(dm.target) : null;
  // the data part names the drawing's relationship (of the slide); a slide with one SmartArt: its only drawing
  const relId = (function find(x: XEl | null): string | undefined { if (!x) return; if (x.name === 'dsp:dataModelExt') return x.attrs.relId; for (const k of x.kids) { const r = find(k); if (r) return r; } return; })(model);
  const rels = await c.im.pkg.rels(c.part);
  const drawing = (relId ? rels.get(relId) : undefined) ?? [...rels.values()].find(r => r.type === 'diagramDrawing' && !r.external);
  if (!drawing || drawing.external) return null;
  const x = await c.im.pkg.xml(drawing.target);
  const tree = at(x, 'dsp:spTree');
  if (!tree) return null;
  // the drawing's shapes are written like a slide's, in the dsp: namespace
  const asSlide = (e: XEl): XEl => ({ ...e, name: e.name.startsWith('dsp:') ? 'p:' + e.name.slice(4) : e.name, kids: e.kids.map(asSlide) });
  const inner = await treeHtml(asSlide(tree), { ...c, part: drawing.target, key: undefined }, TOP);
  if (!inner.length) return null;
  return `<div class="ol-group"${masterAttr(c, el)}${styleAttr(placeCss(g, 'height'))}>\n  ${inner.join('\n  ')}\n</div>`;
}

async function frameHtml(el: XEl, c: Ctx, sp: Space): Promise<string> {
  const nv = nvOf(el);
  if (kid(nv, 'p:cNvPr')?.attrs.hidden === '1') return '';
  const g = geomOf(kid(el, 'p:xfrm'), sp);
  if (!g) return '';
  const data = at(el, 'a:graphic', 'a:graphicData');
  const uri = data?.attrs.uri ?? '';
  const tbl = kid(data, 'a:tbl');
  if (tbl) return tableHtml(el, tbl, g, c);
  if (/\/chart$/.test(uri)) { c.im.note('chart', c.slide); return missingBox(g, 'Chart (not imported)', masterAttr(c, el)); }
  if (/\/diagram$/.test(uri)) {
    c.im.note('smartart', c.slide);
    const drawn = await smartArtHtml(el, data, g, c);
    return drawn ?? missingBox(g, 'SmartArt (not imported)', masterAttr(c, el));
  }
  if (/\/ole$/.test(uri) || kid(data, 'p:oleObj')) {
    c.im.note('ole', c.slide);
    const ole = kid(data, 'p:oleObj') ?? kid(kid(kid(data, 'mc:AlternateContent'), 'mc:Fallback'), 'p:oleObj') ?? kid(kid(kid(data, 'mc:AlternateContent'), 'mc:Choice'), 'p:oleObj');
    const pic = kid(ole, 'p:pic');
    const bf = kid(pic, 'p:blipFill');
    if (bf) return picHtmlFrom(el, bf, g, c, ole?.attrs.name ?? ole?.attrs.progId ?? '');
    return missingBox(g, 'Embedded object (not imported)', masterAttr(c, el));
  }
  return missingBox(g, 'Object (not imported)', masterAttr(c, el));
}

async function groupHtml(el: XEl, c: Ctx, sp: Space): Promise<string> {
  const nv = nvOf(el);
  if (kid(nv, 'p:cNvPr')?.attrs.hidden === '1') return '';
  const xfrm = kid(kid(el, 'p:grpSpPr'), 'a:xfrm');
  const g = geomOf(xfrm, sp);
  const chOff = kid(xfrm, 'a:chOff'), chExt = kid(xfrm, 'a:chExt');
  if (!g || !chOff || !chExt) return (await treeHtml(el, c, sp)).join('\n');
  const cw = int(chExt, 'cx') || 1, ch = int(chExt, 'cy') || 1;
  // the children in the group's box: their space mapped onto it (sizes scaled, not the text)
  const inner: Space = { ox: int(chOff, 'x') ?? 0, oy: int(chOff, 'y') ?? 0, sx: g.w / cw, sy: g.h / ch };
  const kidsHtml = await treeHtml(el, { ...c, key: undefined }, inner);
  if (!kidsHtml.length) return '';
  const turn: [string, string][] = g.rot ? [['rotate', `${r1(g.rot)}deg`]] : [];
  return `<div class="ol-group"${masterAttr(c, el)}${styleAttr([...placeCss(g, 'height'), ...turn])}>\n  ${kidsHtml.join('\n  ')}\n</div>`;
}

/** the objects of a shape tree (or group), in their order (z-order: later on top) */
async function treeHtml(tree: XEl, c: Ctx, sp: Space): Promise<string[]> {
  const out: string[] = [];
  for (const k of tree.kids) {
    let h = '';
    switch (k.name) {
      case 'p:sp': h = await spHtml(k, c, sp); break;
      case 'p:pic': h = await picHtml(k, c, sp); break;
      case 'p:cxnSp': h = cxnHtml(k, c, sp); break;
      case 'p:grpSp': h = await groupHtml(k, c, sp); break;
      case 'p:graphicFrame': h = await frameHtml(k, c, sp); break;
      case 'p:contentPart': c.im.note('ink', c.slide); break;
      case 'mc:AlternateContent': {
        // the fallback (what older PowerPoints show): an equation's picture, a shape without newer effects
        // (an equation that converts to TeX: the newer content, with the formula typeset by the deck)
        const choice = kid(k, 'mc:Choice');
        const math = hasMath(choice);
        const fb = math && choice && mathConverts(choice) ? choice : kid(k, 'mc:Fallback') ?? choice;
        if (fb) {
          if (math && fb !== choice) c.im.note('equation', c.slide);
          out.push(...await treeHtml(fb, c, sp));
        }
        break;
      }
    }
    if (h) out.push(h);
  }
  return out;
}

/* ------------------------------------------------------------------ slides */

async function backgroundCss(parts: (XEl | null)[], c: Ctx[]): Promise<string | null> {
  for (let i = 0; i < parts.length; i++) {
    const bg = at(parts[i], 'p:cSld', 'p:bg');
    if (!bg) continue;
    const pr = kid(bg, 'p:bgPr');
    if (pr) return (await fillCss(kid(pr, 'a:noFill', 'a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill'), c[i])) ?? null;
    const ref = kid(bg, 'p:bgRef');
    if (ref) {
      const idx = int(ref, 'idx') ?? 0;
      const list = idx >= 1001 ? c[i].theme.bgFills : c[i].theme.fills;
      const ts = themeStyle(list, ref, c[i], idx >= 1001 ? 1001 : 1);
      if (ts) return (await fillCss(ts.el, { ...c[i], color: ts.color })) ?? null;
      const col = colorIn(ref, c[i].color);
      return col ? css(col) : null;
    }
  }
  return null;
}

async function notesText(im: Importer, slidePart: string): Promise<string> {
  const rel = await im.pkg.relOfType(slidePart, 'notesSlide');
  if (!rel) return '';
  const x = await im.pkg.xml(rel.target);
  const tree = at(x, 'p:cSld', 'p:spTree');
  for (const sp of kids(tree, 'p:sp')) {
    const ph = phOf(sp);
    if (ph?.type !== 'body') continue;
    return kids(kid(sp, 'p:txBody'), 'a:p').map(p => p.kids.map(r => r.name === 'a:r' || r.name === 'a:fld' ? kid(r, 'a:t')?.text ?? '' : r.name === 'a:br' ? '\n' : '').join('')).join('\n').trim();
  }
  return '';
}

async function slideHtml(im: Importer, part: string, n: number): Promise<string> {
  const xml = await im.pkg.xml(part);
  if (!xml) return '';
  const lr = await im.pkg.relOfType(part, 'slideLayout');
  if (!lr) return '';
  const layout = await im.layout(lr.target);
  const master = layout.master;
  const map = { ...master.map, ...(layout.map ?? {}), ...(mapOf(at(xml, 'p:clrMapOvr', 'a:overrideClrMapping')) ?? {}) };
  const color: ColorCtx = { scheme: master.theme.scheme, map };
  const base: Ctx = { im, part, slide: n, color, theme: master.theme, layout, master };
  const objects: string[] = [];
  // the master's and the layout's own objects first (under the slide's), unless the slide or layout hides them
  const showMaster = xml.attrs.showMasterSp !== '0' && layout.xml.attrs.showMasterSp !== '0';
  if (xml.attrs.showMasterSp !== '0') {
    if (showMaster) objects.push(...await treeHtml(at(master.xml, 'p:cSld', 'p:spTree') ?? xml, { ...base, part: master.part, key: `m${master.n + 1}` }, TOP));
    objects.push(...await treeHtml(at(layout.xml, 'p:cSld', 'p:spTree') ?? xml, { ...base, part: layout.part, key: `l${layout.n + 1}` }, TOP));
  }
  objects.push(...await treeHtml(at(xml, 'p:cSld', 'p:spTree') ?? xml, base, TOP));
  const bg = await backgroundCss([xml, layout.xml, master.xml], [base, { ...base, part: layout.part }, { ...base, part: master.part }]);
  const notes = await notesText(im, part);
  if (hasDesc(kid(xml, 'p:timing'), 'p:par')) im.note('animation', n);
  const attrs: string[] = ['class="slide"'];
  if (xml.attrs.show === '0') attrs.push('data-ol-skip');
  const transition = kid(xml, 'p:transition') ?? kid(kid(kid(xml, 'mc:AlternateContent'), 'mc:Fallback'), 'p:transition');
  if (transition) {
    const kind = transition.kids[0]?.name;
    const t = kind === 'p:fade' ? 'fade' : kind === 'p:push' ? 'push' : kind === 'p:wipe' ? 'wipe' : kind ? null : undefined;
    if (t) attrs.push(`data-ol-transition="${t}"`);
    else if (t === null) im.note('transition', n);
  }
  if (bg && bg !== '#ffffff') attrs.push(`style="${escAttr(`background: ${bg}`)}"`);
  const body = [...objects, ...(notes ? [`<aside class="notes">${escText(notes)}</aside>`] : [])];
  return `<section ${attrs.join(' ')}>\n  ${body.join('\n  ')}\n</section>`;
}

/** The deck of a .pptx file's bytes. Throws an Error with a sentence for the person when it cannot. */
export async function importPptx(bytes: Uint8Array, o: PptxImportOptions = {}): Promise<PptxImport> {
  const im = new Importer(Zip.open(bytes), o);
  const root = await im.pkg.rels('');
  const main = [...root.values()].find(r => r.type === 'officeDocument' && !r.external);
  if (!main) throw new Error('This is not a PowerPoint file (no presentation in it).');
  const pres = await im.pkg.xml(main.target);
  if (!pres || pres.name !== 'p:presentation') throw new Error('This is not a PowerPoint presentation.');
  const sz = kid(pres, 'p:sldSz');
  const W = int(sz, 'cx') ?? 12192000, H = int(sz, 'cy') ?? 6858000;
  im.width = Math.max(160, Math.min(8000, Math.round(W / PX)));
  im.height = Math.max(160, Math.min(8000, Math.round(H / PX)));
  im.defaultStyle = kid(pres, 'p:defaultTextStyle');
  const rels = await im.pkg.rels(main.target);
  const ts = [...rels.values()].find(r => r.type === 'tableStyles' && !r.external);
  if (ts) for (const st of kids(await im.pkg.xml(ts.target), 'a:tblStyle')) if (st.attrs.styleId) im.tableStyles.set(st.attrs.styleId.toUpperCase(), st);
  const ids = kids(kid(pres, 'p:sldIdLst'), 'p:sldId').map(s => rels.get(s.attrs['r:id'] ?? '')).filter((r): r is NonNullable<typeof r> => !!r && r.type === 'slide' && !r.external);
  const total = Math.min(ids.length, PPTX_LIMITS.slides);
  const slides: string[] = [];
  for (let i = 0; i < total; i++) {
    o.progress?.(i, total);
    slides.push(await slideHtml(im, ids[i].target, i + 1));
  }
  o.progress?.(total, total);
  const title = (o.title ?? '').trim() || 'Imported slides';
  // (on Instrument Sans as before, not the blank deck's Anodyne: the slides carry their own fonts, and head() embeds every one but this)
  let html = blankDeck(title, { width: im.width, height: im.height, unit: 'px' }, 'Instrument Sans');
  html = html.replace('<section class="slide"></section>', () => slides.filter(Boolean).join('\n') || '<section class="slide"></section>');
  const head = im.head();
  html = html.replace('</head>', () => `${head.links ? head.links + '\n' : ''}<style>\n  ${head.css}\n</style>\n</head>`);
  return { title, width: im.width, height: im.height, html, files: im.files, summary: im.summary(slides.length, ids.length - total) };
}

/** the summary as sentences, for the dialog after the import */
export function summaryText(s: PptxSummary): string {
  const lines = [`${s.slides} slide${s.slides === 1 ? '' : 's'} imported${s.skipped ? ` (${s.skipped} more left out: at most ${PPTX_LIMITS.slides})` : ''}.`];
  const list = (n: number[]) => n.length > 12 ? `${n.slice(0, 12).join(', ')} …` : n.join(', ');
  for (const it of s.items) lines.push(`• ${it.text} — slide${it.slides.length === 1 ? '' : 's'} ${list(it.slides)}.`);
  if (s.fonts.length) lines.push(`• Fonts replaced by open ones: ${s.fonts.map(f => `${f.from} → ${f.to}${f.metric ? ' (same widths)' : ''}`).join(', ')}.`);
  return lines.join('\n');
}
