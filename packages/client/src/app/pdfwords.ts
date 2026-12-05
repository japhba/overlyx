/**
 * Where the words of a PDF page's text stand, exactly: pdf.js gives a page's text as items — a whole
 * line of TeX is one item (one font, one TJ array) — with the item's start and width but no position
 * per letter, and its text layer sets the line in a fallback font stretched to the line's width, so a
 * word inside the line lands up to a few pixels beside its ink. The glyphs pdf.js draws know their
 * places: PdfViewer records every `fillText` of the page's drawing (`recordGlyphs`: the glyph's origin
 * and advance, in pt from the page's top-left, and the font it was drawn in) and `wordBoxes` gives each
 * word of an item its own [left, right] from them; the text layer's span for the item is then replaced
 * by a span per word and per space between, each stretched to its box (PdfViewer `placeWords`).
 */

/** a glyph as drawn: origin (pt from the page's top-left), advance (pt), the font's loaded name, the character drawn */
export interface Glyph { x: number; y: number; adv: number; font: string; ch: string }

/**
 * Record the glyphs a page's drawing puts on `ctx` (pdf.js draws a glyph of an embedded font with
 * `fillText`, under the text's transform); `toPt` turns canvas pixels into pt. Returns the list it fills
 * and a function that puts `fillText` back.
 */
export function recordGlyphs(ctx: CanvasRenderingContext2D, toPt: number): { glyphs: Glyph[]; stop: () => void } {
  const glyphs: Glyph[] = [];
  const own = Object.prototype.hasOwnProperty.call(ctx, 'fillText');
  const orig = ctx.fillText;
  ctx.fillText = function (this: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth?: number) {
    try {
      const m = this.getTransform();
      // (pdf.js names a loaded font g_d<doc>_f<n>: `17.2px g_d0_f1, sans-serif`, quoted or not)
      const font = /(?:^|[\s,"'])(g_[A-Za-z0-9_]+)/.exec(this.font)?.[1] ?? '';
      // only unrotated text (b = c = 0): its advance is along x
      if (font && Math.abs(m.b) < 1e-6 && Math.abs(m.c) < 1e-6) {
        // the advance measured at 1000 px: at the drawing's size (≈ 16–20 px) the browser rounds glyph advances
        // to its grid, which put a word's right edge up to a pixel off at 200 %
        const f = this.font, size = Number(/([\d.]+)px/.exec(f)?.[1] ?? 0);
        let w = this.measureText(text).width;
        if (size > 0) { this.font = f.replace(/[\d.]+px/, '1000px'); w = this.measureText(text).width * size / 1000; this.font = f; }
        const adv = w * m.a;
        glyphs.push({ x: (m.a * x + m.e) / toPt, y: (m.d * y + m.f) / toPt, adv: adv / toPt, font, ch: text });
      }
    } catch { /* a glyph not recorded: its item keeps pdf.js's own layout */ }
    return maxWidth === undefined ? orig.call(this, text, x, y) : orig.call(this, text, x, y, maxWidth);
  } as typeof ctx.fillText;
  return { glyphs, stop: () => { if (own) ctx.fillText = orig; else delete (ctx as { fillText?: unknown }).fillText; } };
}

/** an item of a page's text, placed: its string, its font, its baseline origin and width (pt, from the page's top-left) */
export interface PlacedItem { str: string; font: string; x: number; y: number; w: number }

/**
 * Each word of `item` with its box [left, right] (pt) from the glyphs drawn for it, and the string
 * offsets it covers — or null when the glyphs cannot be matched (another drawing method, rotated text):
 * the item then keeps pdf.js's layout. The glyphs of the item are those of its font on its baseline
 * within its extent, left to right; they are matched to the item's characters one to one when the
 * counts agree (every character, or every one but the spaces — TeX draws no space), else word by word
 * at the largest gaps between glyphs (a ligature is one glyph for several letters).
 */
export function wordBoxes(item: PlacedItem, glyphs: readonly Glyph[]): { from: number; to: number; left: number; right: number }[] | null {
  const words: { from: number; to: number }[] = [];
  for (const m of item.str.matchAll(/\S+/g)) words.push({ from: m.index!, to: m.index! + m[0].length });
  if (!words.length) return null;
  const gs = glyphs.filter(g => g.font === item.font && Math.abs(g.y - item.y) < 0.75 && g.x >= item.x - 1 && g.x <= item.x + item.w + 1).sort((a, b) => a.x - b.x);
  if (gs.length < words.length) return null;
  const box = (a: number, b: number) => ({ left: gs[a].x, right: gs[b].x + gs[b].adv });
  const chars = [...item.str];
  if (chars.length === item.str.length) {
    // one glyph per character, spaces drawn or not
    const nonSpace = chars.filter(c => !/\s/.test(c)).length;
    const all = gs.length === chars.length, inked = gs.length === nonSpace;
    if (all || inked) {
      const at: number[] = [];   // the glyph of each character (-1: an undrawn space)
      let g = 0;
      for (const c of chars) at.push(all || !/\s/.test(c) ? g++ : -1);
      return words.map(w => ({ ...w, ...box(at[w.from], at[w.to - 1]) }));
    }
  }
  // word by word: the words' boundaries are the largest gaps between consecutive glyphs
  const gaps = gs.slice(1).map((g, i) => ({ i, gap: g.x - (gs[i].x + gs[i].adv) }));
  const cuts = gaps.sort((a, b) => b.gap - a.gap).slice(0, words.length - 1).map(c => c.i).sort((a, b) => a - b);
  const out: { from: number; to: number; left: number; right: number }[] = [];
  let start = 0;
  words.forEach((w, k) => { const end = k < cuts.length ? cuts[k] : gs.length - 1; out.push({ ...w, ...box(start, end) }); start = end + 1; });
  return out;
}
