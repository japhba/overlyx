/**
 * The fonts a document needs, loaded before it is drawn. A web font is fetched when text first uses
 * it, and each one that arrives styles and lays out the whole document again — a quarter of a second
 * on a long paper, five or six times over as it opens (text, bold, italic, the formulas' faces …).
 * The faces used last time are kept by name and asked for at the start, before there is a document.
 */
const KEY = 'ol.fontwarm';
const MAX = 24;
const nameOf = (f: FontFace) => [f.family, f.weight, f.style, f.stretch, f.unicodeRange].join('|');

let warmed: Promise<unknown> | null = null;

/** Start loading them (once); resolves when they are there, or after `atMost` ms. */
export function warmFonts(atMost = 400): Promise<unknown> {
  if (typeof document === 'undefined' || !document.fonts?.forEach) return Promise.resolve();
  warmed ??= (() => {
    let names: unknown = [];
    try { names = JSON.parse(localStorage.getItem(KEY) ?? '[]'); } catch { /* none */ }
    const want = new Set(Array.isArray(names) ? names : []);
    const loads: Promise<unknown>[] = [];
    if (want.size) document.fonts.forEach(f => { if (f.status === 'unloaded' && want.has(nameOf(f))) loads.push(f.load().catch(() => undefined)); });
    remember();
    return Promise.all(loads);
  })();
  return Promise.race([warmed, new Promise(r => setTimeout(r, atMost))]);
}

/** Keep the names of the faces in use, a while after the last one came. */
function remember(): void {
  let timer = 0;
  document.fonts.addEventListener('loadingdone', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      const names: string[] = [];
      document.fonts.forEach(f => { if (f.status === 'loaded' && names.length < MAX) names.push(nameOf(f)); });
      try { localStorage.setItem(KEY, JSON.stringify(names)); } catch { /* fetched as they are met */ }
    }, 1500);
  });
}
