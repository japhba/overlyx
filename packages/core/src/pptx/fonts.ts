/**
 * The faces of a PowerPoint file as open faces (OverLyX names only open fonts: tests/open-fonts).
 * Office's and Apple's faces become an open face with the same metrics where one exists, so lines
 * break where they broke (Carlito is bundled with OverLyX decks and embedded; the others are
 * Google fonts, linked as the deck editor links them); a face that is itself a Google font is
 * linked by its name; anything else becomes the nearest generic family. The import's summary
 * names every face replaced.
 *
 * (Keys in lower case: the names of the proprietary faces are only looked up here, never written.)
 */

export type Generic = 'sans-serif' | 'serif' | 'monospace';
export interface FaceChoice {
  /** the CSS font-family list: the open face (if any), then the generic family */
  css: string;
  /** the open face used ('' when only the generic family) */
  face: string;
  /** bundled with OverLyX decks (core TEMPLATE_FONTS): embedded in the deck */
  bundled?: boolean;
  /** a Google font, linked: its css2 family query (`Arimo:ital,wght@…`) */
  google?: string;
  /** the file's face was not available as it is */
  replaced: boolean;
  /** same metrics (lines break alike) */
  metric?: boolean;
}

interface Sub { face: string; g: Generic; bundled?: boolean; metric?: boolean }
const SUBS: Record<string, Sub> = {
  'calibri': { face: 'Carlito', g: 'sans-serif', bundled: true, metric: true },
  'calibri light': { face: 'Carlito', g: 'sans-serif', bundled: true, metric: true },
  'arial': { face: 'Arimo', g: 'sans-serif', metric: true },
  'arial nova': { face: 'Arimo', g: 'sans-serif' },
  'arial narrow': { face: 'Archivo Narrow', g: 'sans-serif' },
  'helvetica': { face: 'Arimo', g: 'sans-serif', metric: true },
  'helvetica neue': { face: 'Arimo', g: 'sans-serif' },
  'helvetica light': { face: 'Arimo', g: 'sans-serif' },
  'liberation sans': { face: 'Arimo', g: 'sans-serif', metric: true },
  'times new roman': { face: 'Tinos', g: 'serif', metric: true },
  'times': { face: 'Tinos', g: 'serif', metric: true },
  'liberation serif': { face: 'Tinos', g: 'serif', metric: true },
  'courier new': { face: 'Cousine', g: 'monospace', metric: true },
  'courier': { face: 'Cousine', g: 'monospace', metric: true },
  'liberation mono': { face: 'Cousine', g: 'monospace', metric: true },
  'cambria': { face: 'Caladea', g: 'serif', metric: true },
  'cambria math': { face: 'Caladea', g: 'serif' },
  'georgia': { face: 'Gelasio', g: 'serif', metric: true },
  'aptos': { face: 'Arimo', g: 'sans-serif' },
  'aptos display': { face: 'Arimo', g: 'sans-serif' },
  'aptos narrow': { face: 'Archivo Narrow', g: 'sans-serif' },
  'segoe ui': { face: 'Open Sans', g: 'sans-serif' },
  'segoe ui light': { face: 'Open Sans', g: 'sans-serif' },
  'segoe ui semibold': { face: 'Open Sans', g: 'sans-serif' },
  'verdana': { face: 'DejaVu Sans', g: 'sans-serif', bundled: true },
  'tahoma': { face: 'DejaVu Sans', g: 'sans-serif', bundled: true },
  'trebuchet ms': { face: 'Fira Sans', g: 'sans-serif', bundled: true },
  'century gothic': { face: 'Didact Gothic', g: 'sans-serif' },
  'gill sans': { face: 'Cabin', g: 'sans-serif' },
  'gill sans mt': { face: 'Cabin', g: 'sans-serif' },
  'avenir': { face: 'Nunito Sans', g: 'sans-serif' },
  'avenir next': { face: 'Nunito Sans', g: 'sans-serif' },
  'futura': { face: 'Jost', g: 'sans-serif' },
  'garamond': { face: 'EB Garamond', g: 'serif' },
  'palatino': { face: 'Gelasio', g: 'serif' },
  'palatino linotype': { face: 'Gelasio', g: 'serif' },
  'book antiqua': { face: 'Gelasio', g: 'serif' },
  'consolas': { face: 'Inconsolata', g: 'monospace' },
  'lucida console': { face: 'Cousine', g: 'monospace' },
  'menlo': { face: 'Cousine', g: 'monospace' },
  'monaco': { face: 'Cousine', g: 'monospace' },
  'source sans pro': { face: 'Source Sans 3', g: 'sans-serif', metric: true },
  'source serif pro': { face: 'Source Serif 4', g: 'serif', metric: true },
  'proxima nova': { face: 'Montserrat', g: 'sans-serif' },
};

/** faces bundled with OverLyX decks (core TEMPLATE_FONTS), lower case → name */
const BUNDLED: Record<string, string> = { 'carlito': 'Carlito', 'fira sans': 'Fira Sans', 'dejavu sans': 'DejaVu Sans', 'instrument sans': 'Instrument Sans', 'cmu sans': 'CMU Sans', 'anodyne': 'Anodyne' };

const FOUR = 'ital,wght@0,400;0,700;1,400;1,700';
/** the css2 query of the substitutes above (regular, bold and their italics where the family has them) */
const SUB_SPECS: Record<string, string> = { 'Didact Gothic': 'Didact Gothic', 'Inconsolata': 'Inconsolata:wght@400;700' };
const specOf = (face: string) => SUB_SPECS[face] ?? `${face}:${FOUR}`;

/** Google fonts a deck is likely to name, all with regular, bold and italics (the browser asks the server's catalogue about the rest) */
export const COMMON_GOOGLE = ['Roboto', 'Open Sans', 'Lato', 'Montserrat', 'Raleway', 'Poppins', 'Nunito', 'Nunito Sans', 'Merriweather',
  'Playfair Display', 'Lora', 'PT Sans', 'PT Serif', 'Source Sans 3', 'Source Serif 4', 'Noto Sans', 'Noto Serif', 'Ubuntu', 'Work Sans', 'Rubik',
  'Arimo', 'Tinos', 'Cousine', 'Caladea', 'Gelasio', 'Archivo Narrow', 'Cabin', 'Jost', 'EB Garamond', 'Roboto Slab', 'Roboto Mono',
  'IBM Plex Sans', 'IBM Plex Serif', 'IBM Plex Mono', 'Libre Franklin', 'Josefin Sans', 'Karla', 'Mulish', 'DM Sans', 'Manrope', 'Inter'];
/** the default lookup: the common Google fonts above */
export const commonGoogle = (name: string): string | null => COMMON_GOOGLE.includes(name) ? `${name}:${FOUR}` : null;

const quote = (f: string) => /^[A-Za-z][A-Za-z0-9-]*$/.test(f) ? f : `"${f.replace(/["\\]/g, '')}"`;

function guessGeneric(name: string): Generic {
  const n = name.toLowerCase();
  if (/mono|code|console|courier|typewriter/.test(n)) return 'monospace';
  if (/serif|roman|times|garamond|book|baskerville|bodoni|didot|caslon|minion|georgia|antiqua|palatino|slab/.test(n) && !/sans/.test(n)) return 'serif';
  return 'sans-serif';
}

/** the open face for a face the file names; `google` gives a Google font's css2 query, or null for a name that is none */
export function chooseFace(name: string, google: (name: string) => string | null): FaceChoice {
  const n = name.trim();
  const key = n.toLowerCase();
  const bundled = BUNDLED[key];
  if (bundled) return { css: `${quote(bundled)}, ${guessGeneric(bundled)}`, face: bundled, bundled: true, replaced: false };
  const sub = SUBS[key];
  if (sub) return { css: `${quote(sub.face)}, ${sub.g}`, face: sub.face, bundled: sub.bundled, google: sub.bundled ? undefined : specOf(sub.face), replaced: true, metric: sub.metric };
  const spec = n && /^[A-Za-z0-9][A-Za-z0-9 ]{0,59}$/.test(n) ? google(n) : null;
  if (spec) return { css: `${quote(n)}, ${guessGeneric(n)}`, face: n, google: spec, replaced: false };
  const g = guessGeneric(n);
  return { css: g, face: '', replaced: !!n };
}
