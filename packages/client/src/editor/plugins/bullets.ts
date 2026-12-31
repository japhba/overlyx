/**
 * An itemize bullet (•) is drawn as a disc (styles.css), not set as the font's glyph — hinted and
 * LCD-filtered at a few pixels, the glyph came out wider than tall and above the middle of the
 * lower-case letters. So is the fourth level's dot. The disc is as large as the font's own bullet: measured here once per
 * font, given as --ol-bullet / --ol-dot (em) to the editor and to each inset with bullets of its own (a note's are in the
 * interface's font). The dash and the asterisk of the levels between stay glyphs, moved to the same height (--ol-dash-dy,
 * --ol-ast-dy). ProseMirror ignores these: attributes of its root, and of an inset's box
 * outside the inset's content (nodeviews/inset.ts ignoreMutation).
 */
import { Plugin } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { subscribePrefs } from '../../prefs';
import { setRootVar, startRootVars } from '../rootvars';

const inks = new Map<string, Ink>();
let ctx: CanvasRenderingContext2D | null | undefined;

const PX = 200;

/** a character's ink (em): its width, height and the height of its middle above the baseline */
interface Ink { w: number; h: number; mid: number }

/**
 * The ink of a font's character; null: cannot measure here.
 * It is drawn and looked at: measureText's actualBoundingBox is the outline's control box in
 * Chromium (CMU's bullet 5 % too large) and the advance in WebKitGTK. Drawn at the text's own size,
 * magnified (a font with an optical-size axis draws its bullet for that size; unhinted).
 */
function inkOf(char: string, style: string, weight: string, family: string, px: number): Ink | null {
  const at = Math.round(px * 10) / 10 || 16;
  const font = `${style === 'normal' ? 'normal' : 'italic'} ${weight} ${at}px ${family}`;
  const key = char + font;
  const known = inks.get(key);
  if (known) return known;
  if (ctx === undefined) {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 2 * PX;
      ctx = canvas.getContext('2d', { willReadFrequently: true });
    } catch { ctx = null; }
  }
  if (!ctx) return null;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, 2 * PX, 2 * PX);
  ctx.setTransform(PX / at, 0, 0, PX / at, 0, 0);
  ctx.font = font;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(char, at / 2, 1.5 * at);
  const { data } = ctx.getImageData(0, 0, 2 * PX, 2 * PX);
  let x0 = Infinity, x1 = -1, y0 = Infinity, y1 = -1;
  for (let y = 0; y < 2 * PX; y++) for (let x = 0; x < 2 * PX; x++) {
    if (data[(y * 2 * PX + x) * 4 + 3] < 128) continue;   // (edges at half coverage: the outline's own extent)
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) return null;
  const ink = { w: (x1 - x0 + 1) / PX, h: (y1 - y0 + 1) / PX, mid: 1.5 - (y0 + y1 + 1) / 2 / PX };
  // (a web font still on its way is measured in its fallback: kept only once it is there)
  if (document.fonts?.check?.(font, char) !== false) inks.set(key, ink);
  return ink;
}

/** what the style sheet needs of a marker: a disc's size, or how far its glyph moves down to the middle of the x-height (em) */
const MARKS: Record<string, { name: string; disc: boolean }> = {
  '•': { name: '--ol-bullet', disc: true }, '·': { name: '--ol-dot', disc: true },
  '–': { name: '--ol-dash-dy', disc: false }, '∗': { name: '--ol-ast-dy', disc: false },
};

function applySizes(view: EditorView): void {
  const root = view.dom as HTMLElement;
  const done = new Map<HTMLElement, Set<string>>();
  for (const par of root.querySelectorAll<HTMLElement>('.lyx-layout-itemize[data-label]')) {
    const label = par.dataset.label ?? '';
    const mark = MARKS[label];
    if (!mark) continue;
    const inset = par.parentElement?.closest<HTMLElement>('.inset-box');
    const box = inset && root.contains(inset) ? inset : root;
    const seen = done.get(box) ?? new Set<string>();
    if (seen.has(label)) continue;
    done.set(box, seen.add(label));
    const cs = getComputedStyle(par);
    const of = (char: string) => inkOf(char, cs.fontStyle, cs.fontWeight, cs.fontFamily, parseFloat(cs.fontSize));
    const ink = of(label), x = mark.disc ? null : of('x');
    if (!ink || (!mark.disc && !x)) continue;
    const value = mark.disc ? String(Math.round(Math.sqrt(ink.w * ink.h) * 1000) / 1000) : `${Math.round((ink.mid - x!.mid) * 1000) / 1000}em`;
    if (box === root) setRootVar(root, mark.name, value);
    else if (box.style.getPropertyValue(mark.name) !== value) box.style.setProperty(mark.name, value);
  }
}

export function bulletsPlugin(): Plugin {
  return new Plugin({
    view(view) {
      startRootVars(view.dom as HTMLElement, Object.values(MARKS).map(m => m.name));
      let frame = 0;
      const schedule = () => {
        if (frame || typeof requestAnimationFrame === 'undefined') return;
        frame = requestAnimationFrame(() => { frame = 0; if (!view.isDestroyed) applySizes(view); });
      };
      schedule();
      document.fonts?.addEventListener?.('loadingdone', schedule);
      const unsubscribe = subscribePrefs(schedule);   // another editor font
      return {
        update(v, prev) { if (v.state.doc !== prev.doc) schedule(); },
        destroy() {
          if (frame) cancelAnimationFrame(frame);
          document.fonts?.removeEventListener?.('loadingdone', schedule);
          unsubscribe();
        },
      };
    },
  });
}
