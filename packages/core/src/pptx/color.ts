/**
 * DrawingML colours: srgbClr, schemeClr (through the theme's colour scheme and the master's
 * colour map, a slide's or layout's override), sysClr, prstClr, scrgbClr, hslClr — with the
 * transforms PowerPoint's colour picker writes (lumMod / lumOff, tint / shade, satMod, alpha …).
 */
import { kid, int, type XEl } from './xml.ts';

export interface Rgba { r: number; g: number; b: number; a: number }

export interface ColorCtx {
  /** the theme's colours: dk1, lt1, dk2, lt2, accent1–6, hlink, folHlink → RRGGBB */
  scheme: Record<string, string>;
  /** the colour map: bg1 → lt1, tx1 → dk1 … */
  map: Record<string, string>;
  /** phClr: the colour a style reference (fillRef, lnRef, fontRef) brings */
  ph?: Rgba | null;
}

export const DEFAULT_MAP: Record<string, string> = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2', accent1: 'accent1', accent2: 'accent2', accent3: 'accent3', accent4: 'accent4', accent5: 'accent5', accent6: 'accent6', hlink: 'hlink', folHlink: 'folHlink' };

const PRESET: Record<string, string> = {
  black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', cyan: '00FFFF', magenta: 'FF00FF',
  gray: '808080', grey: '808080', dkGray: 'A9A9A9', ltGray: 'D3D3D3', orange: 'FFA500', purple: '800080', navy: '000080', maroon: '800000',
  olive: '808000', teal: '008080', silver: 'C0C0C0', lime: '00FF00', darkBlue: '00008B', dkBlue: '00008B', darkRed: '8B0000', dkRed: '8B0000',
  darkGreen: '006400', dkGreen: '006400', brown: 'A52A2A', pink: 'FFC0CB', gold: 'FFD700', ltBlue: 'ADD8E6', lightBlue: 'ADD8E6',
};

const COLOR_TAGS = ['a:srgbClr', 'a:schemeClr', 'a:sysClr', 'a:prstClr', 'a:scrgbClr', 'a:hslClr'];

const hex = (h: string): Rgba | null => /^[0-9A-Fa-f]{6}$/.test(h) ? { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 1 } : null;
const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const toLin = (c: number) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
const fromLin = (l: number) => { const s = l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055; return clamp(s) * 255; };

function toHsl({ r, g, b }: Rgba): [number, number, number] {
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), min = Math.min(R, G, B), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return [h * 60, s, l];
}
function fromHsl(h: number, s: number, l: number, a: number): Rgba {
  h = ((h % 360) + 360) % 360 / 360;
  if (s === 0) return { r: l * 255, g: l * 255, b: l * 255, a };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t: number) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return { r: f(h + 1 / 3) * 255, g: f(h) * 255, b: f(h - 1 / 3) * 255, a };
}

/** the colour of a colour element (a:srgbClr …), its transforms applied */
export function colorOf(el: XEl | null | undefined, ctx: ColorCtx): Rgba | null {
  if (!el) return null;
  let c: Rgba | null = null;
  switch (el.name) {
    case 'a:srgbClr': c = hex(el.attrs.val ?? ''); break;
    case 'a:schemeClr': {
      const v = el.attrs.val ?? '';
      if (v === 'phClr') { c = ctx.ph ? { ...ctx.ph } : null; break; }
      const key = ctx.map[v] ?? DEFAULT_MAP[v] ?? v;
      c = hex(ctx.scheme[key] ?? '');
      break;
    }
    case 'a:sysClr': c = hex(el.attrs.lastClr ?? '') ?? (el.attrs.val === 'window' ? hex('FFFFFF') : hex('000000')); break;
    case 'a:prstClr': c = hex(PRESET[el.attrs.val ?? ''] ?? ''); break;
    case 'a:scrgbClr': c = { r: fromLin((int(el, 'r') ?? 0) / 100000), g: fromLin((int(el, 'g') ?? 0) / 100000), b: fromLin((int(el, 'b') ?? 0) / 100000), a: 1 }; break;
    case 'a:hslClr': c = fromHsl((int(el, 'hue') ?? 0) / 60000, (int(el, 'sat') ?? 0) / 100000, (int(el, 'lum') ?? 0) / 100000, 1); break;
  }
  if (!c) return null;
  for (const t of el.kids) {
    const v = (int(t, 'val') ?? 0) / 100000;
    switch (t.name) {
      case 'a:alpha': c.a = clamp(v); break;
      case 'a:alphaMod': c.a = clamp(c.a * v); break;
      case 'a:alphaOff': c.a = clamp(c.a + v); break;
      case 'a:lumMod': case 'a:lumOff': case 'a:satMod': case 'a:satOff': case 'a:hueMod': case 'a:hueOff': case 'a:lum': case 'a:sat': case 'a:hue': {
        let [h, s, l] = toHsl(c);
        if (t.name === 'a:lumMod') l *= v; else if (t.name === 'a:lumOff') l += v; else if (t.name === 'a:lum') l = v;
        else if (t.name === 'a:satMod') s *= v; else if (t.name === 'a:satOff') s += v; else if (t.name === 'a:sat') s = v;
        else if (t.name === 'a:hueMod') h *= v; else if (t.name === 'a:hueOff') h += (int(t, 'val') ?? 0) / 60000; else h = (int(t, 'val') ?? 0) / 60000;
        c = fromHsl(h, clamp(s), clamp(l), c.a);
        break;
      }
      // tint: towards white, shade: towards black — in linear light, as Office mixes them
      case 'a:tint': c = { r: fromLin(toLin(c.r) * v + (1 - v)), g: fromLin(toLin(c.g) * v + (1 - v)), b: fromLin(toLin(c.b) * v + (1 - v)), a: c.a }; break;
      case 'a:shade': c = { r: fromLin(toLin(c.r) * v), g: fromLin(toLin(c.g) * v), b: fromLin(toLin(c.b) * v), a: c.a }; break;
      case 'a:inv': c = { r: 255 - c.r, g: 255 - c.g, b: 255 - c.b, a: c.a }; break;
      case 'a:gray': { const y: number = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b; c = { r: y, g: y, b: y, a: c.a }; break; }
      case 'a:comp': { const [h, s, l] = toHsl(c); c = fromHsl(h + 180, s, l, c.a); break; }
    }
  }
  return c;
}

/** the colour element among an element's children (a:solidFill's, a:buClr's …) */
export function colorIn(el: XEl | null | undefined, ctx: ColorCtx): Rgba | null {
  return colorOf(kid(el, ...COLOR_TAGS), ctx);
}

/** CSS: #rrggbb, or rgba() when translucent */
export function css(c: Rgba): string {
  const r = Math.round(clamp(c.r, 0, 255)), g = Math.round(clamp(c.g, 0, 255)), b = Math.round(clamp(c.b, 0, 255));
  if (c.a < 0.999) return `rgba(${r}, ${g}, ${b}, ${Math.round(c.a * 1000) / 1000})`;
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}
