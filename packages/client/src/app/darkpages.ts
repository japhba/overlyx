/**
 * Smart invert — the pages in the dark theme, shown light on dark, colours keeping their hue. Two
 * switches (the theme switch's menu, MenuBar.tsx themeMenuItems), by what a page is for:
 *  - what is read, prefs.darkPages, on by default:
 *    - documents (.tex, .md, articles): the editor's page is dark through the theme's tokens (styles.css);
 *    - PDFs: the paper in the page colour, the ink in the text tone, baked into the canvas (app/pdfdark.ts);
 *  - what is laid out to be looked at, prefs.darkLayouts, off by default (the owner, 5 Dec 2026: "it
 *    can be irritating to the user if their slides start looking different suddenly" — a design is
 *    made of its colours, and with the theme following the system it changed with the hour):
 *    - HTML slides, posters and web pages: each slide inverted with a 180° hue rotation in the deck
 *      runtime's canvas and rail frames (`{ol:'dark'}`, runtime/darkpages.ts);
 *    - layout documents' pages (beamer objects) and their thumbnails (styles.css).
 * Off, a page keeps its own colours: a document is white paper inside the dark interface (the
 * light theme's tokens on `.editor-page`, styles.css), a PDF and the slides as they print.
 * With prefs.invertFigures the figures go with an inverted page — a plot or diagram on a white base
 * turns light on dark, a photograph keeps its colours (editor/figureinvert.ts judges each by its
 * pixels); without it every picture keeps its colours. Presenting shows slides as designed, always.
 *
 * theme.ts mirrors the preferences on <html> (`data-dark-pages`, `data-dark-layouts`,
 * `data-invert-figures`) for the stylesheet, which combines them with `data-theme` — set by theme.ts
 * in the web client and by the host in the VS Code webviews, so the rules hold in both.
 */
import { useEffect, useState } from 'preact/hooks';
import { getPrefs, setPref, subscribePrefs } from '../prefs';
import { parseColor, HUE180 } from './pdfdark';

/** the canvas around the slides in the dark theme, when no colour was chosen for it */
export const DARK_DESK = '#2b2c30';

/** the CSS filter that turns a slide light on dark (and, applied once more, a picture back) */
export const INVERT_FILTER = 'invert(1) hue-rotate(180deg)';

/** a colour as INVERT_FILTER shows it (inverted, then turned 180° in hue, in sRGB) — for what is painted beside an inverted page */
export function invertedColor(css: string): string {
  const c = parseColor(css);
  if (!c) return css;
  const v = c.map(x => 1 - x);
  const ch = (i: number) => Math.round(255 * Math.max(0, Math.min(1, HUE180[3 * i] * v[0] + HUE180[3 * i + 1] * v[1] + HUE180[3 * i + 2] * v[2])));
  return `rgb(${ch(0)}, ${ch(1)}, ${ch(2)})`;
}

/**
 * The canvas round a slide in the page's own colour (`desk`), a shade apart from the slide's (`page`)
 * when the two are all but the same — white slides on a white page: the slide's edge shows. `near`:
 * how alike in lightness they may be, `k`: how far the canvas then moves (the SVG editor's canvas
 * round a drawing: both more, so its edge reads plainly in either theme).
 */
export function deskBeside(desk: string, page: string, k = 0.1, near = 0.06): string {
  const d = parseColor(desk), p = parseColor(page);
  if (!d || !p) return desk;
  const lum = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const ld = lum(d);
  if (Math.abs(ld - lum(p)) >= near) return desk;
  const to = ld > 0.5 ? 0 : 1;
  const ch = (x: number) => Math.round(255 * (x + (to - x) * k));
  return `rgb(${ch(d[0])}, ${ch(d[1])}, ${ch(d[2])})`;
}

export const isDarkTheme = (): boolean => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';

export interface DarkPages {
  /** the theme is dark */
  dark: boolean;
  /** the pages are shown light on dark (only ever in the dark theme) */
  invert: boolean;
  /** …and their figures with them: line art inverted, photographs in their colours */
  figures: boolean;
}

function state(on: boolean): DarkPages {
  const dark = isDarkTheme();
  const invert = dark && on;
  return { dark, invert, figures: invert && getPrefs().invertFigures };
}

/** what is read — documents, PDFs */
export function darkPages(): DarkPages { return state(getPrefs().darkPages); }

/** what is laid out to be looked at — slides, posters, web pages, layout documents' pages */
export function darkLayouts(): DarkPages { return state(getPrefs().darkLayouts); }

/** switch smart invert of documents and PDFs on or off */
export function toggleDarkPages(): void { setPref('darkPages', !getPrefs().darkPages); }

/** switch smart invert of slides, posters and layout pages on or off */
export function toggleDarkLayouts(): void { setPref('darkLayouts', !getPrefs().darkLayouts); }

/** calls `cb` whenever the theme or the preferences change; returns the unsubscribe */
export function onDarkPages(cb: () => void): () => void {
  const mo = new MutationObserver(cb);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  const unsub = subscribePrefs(cb);
  return () => { mo.disconnect(); unsub(); };
}

/** Preact hook: `darkLayouts()`, re-rendered when it changes */
export function useDarkLayoutsState(): DarkPages {
  const [s, set] = useState(darkLayouts);
  useEffect(() => onDarkPages(() => set(p => { const n = darkLayouts(); return n.dark === p.dark && n.invert === p.invert && n.figures === p.figures ? p : n; })), []);
  return s;
}
