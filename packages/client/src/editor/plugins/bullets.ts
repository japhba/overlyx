/**
 * An itemize bullet (•) is drawn as a disc (styles.css), not set as the font's glyph — hinted and
 * LCD-filtered at a few pixels, the glyph came out wider than tall and above the middle of the
 * lower-case letters. The disc is as large as the font's own bullet: measured here once per font,
 * given as --ol-bullet (em) to the editor and to each inset with bullets of its own (a note's are in
 * the interface's font). ProseMirror ignores both: attributes of its root, and of an inset's box
 * outside the inset's content (nodeviews/inset.ts ignoreMutation).
 */
import { Plugin } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { subscribePrefs } from '../../prefs';

const BULLET = '•';
const sizes = new Map<string, number>();
let ctx: CanvasRenderingContext2D | null | undefined;

const PX = 200;

/**
 * The size (em) of a font's bullet glyph — the mean of its width and height; null: cannot measure here.
 * Its ink is drawn and looked at: measureText's actualBoundingBox is the outline's control box in
 * Chromium (CMU's bullet 5 % too large) and the advance in WebKitGTK. Drawn at the text's own size,
 * magnified (a font with an optical-size axis draws its bullet for that size; unhinted).
 */
export function bulletSize(style: string, weight: string, family: string, px: number): number | null {
  const at = Math.round(px * 10) / 10 || 16;
  const font = `${style === 'normal' ? 'normal' : 'italic'} ${weight} ${at}px ${family}`;
  const known = sizes.get(font);
  if (known !== undefined) return known;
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
  ctx.fillText(BULLET, at / 2, 1.5 * at);
  const { data } = ctx.getImageData(0, 0, 2 * PX, 2 * PX);
  let x0 = Infinity, x1 = -1, y0 = Infinity, y1 = -1;
  for (let y = 0; y < 2 * PX; y++) for (let x = 0; x < 2 * PX; x++) {
    if (data[(y * 2 * PX + x) * 4 + 3] < 128) continue;   // (edges at half coverage: the outline's own extent)
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) return null;
  const size = Math.round(Math.sqrt((x1 - x0 + 1) * (y1 - y0 + 1)) / PX * 1000) / 1000;
  // (a web font still on its way is measured in its fallback: kept only once it is there)
  if (document.fonts?.check?.(font, BULLET) !== false) sizes.set(font, size);
  return size;
}

function applySizes(view: EditorView): void {
  const root = view.dom as HTMLElement;
  const done = new Set<HTMLElement>();
  for (const par of root.querySelectorAll<HTMLElement>('.lyx-layout-itemize[data-label="•"]')) {
    const inset = par.parentElement?.closest<HTMLElement>('.inset-box');
    const box = inset && root.contains(inset) ? inset : root;
    if (done.has(box)) continue;
    done.add(box);
    const cs = getComputedStyle(par);
    const size = bulletSize(cs.fontStyle, cs.fontWeight, cs.fontFamily, parseFloat(cs.fontSize));
    if (size !== null && box.style.getPropertyValue('--ol-bullet') !== String(size)) box.style.setProperty('--ol-bullet', String(size));
  }
}

export function bulletsPlugin(): Plugin {
  return new Plugin({
    view(view) {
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
