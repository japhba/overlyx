/**
 * When a document's figures are loaded and looked at. An <img> set at once for each figure had a long
 * paper wait for all of them as it opened: 41 figures of up to 7 MB of SVG held VS Code's editor for
 * two seconds before anything showed. So a figure near the screen loads at once, the others after
 * it, two at a time in the background; and the pixels are read (figureinvert.ts: line art or a
 * photograph, a drawing of the whole SVG) only in the dark theme, the one that uses the answer.
 */
import { idleCallback } from './nodeviews/math';

const NEAR = '1200px 0px';
const AT_ONCE = 2;

/* ------------------------------------------------------------------ loading */

/** figures not asked for yet → their address */
const waiting = new Map<HTMLImageElement, string>();
const near = new WeakSet<Element>();
let loading = 0, scheduled = false;
const io = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
  for (const e of entries) {
    if (e.isIntersecting) near.add(e.target); else near.delete(e.target);
    if (e.isIntersecting) start(e.target as HTMLImageElement);
  }
  pump();
}, { rootMargin: NEAR });

function start(img: HTMLImageElement): boolean {
  const url = waiting.get(img);
  if (url === undefined) return false;
  waiting.delete(img);
  img.src = url;
  return true;
}

/** the figures far from the screen, in the page's order */
function pump(): void {
  if (scheduled || !waiting.size || loading >= AT_ONCE) return;
  scheduled = true;
  idleCallback(() => {
    scheduled = false;
    for (const img of [...waiting.keys()]) {
      if (loading >= AT_ONCE) return;
      loading++;
      const done = () => { img.removeEventListener('load', done); img.removeEventListener('error', done); loading--; pump(); };
      img.addEventListener('load', done); img.addEventListener('error', done);
      start(img);
    }
  });
}

/** Show `url` in a figure's <img>: now when it is near the screen or shows a picture already, else in its turn. */
export function loadFigure(img: HTMLImageElement, url: string): void {
  if (!io || img.getAttribute('src') || near.has(img)) { waiting.delete(img); img.src = url; return; }
  waiting.set(img, url);
  io.observe(img);
}

/** The figure is gone, or has no file any more. */
export function dropFigure(img: HTMLImageElement): void {
  waiting.delete(img); unread.delete(img); io?.unobserve(img);
}

/** All of them now (printing). */
export function loadAllFigures(): void { for (const img of [...waiting.keys()]) start(img); }
if (typeof window !== 'undefined') window.addEventListener('beforeprint', loadAllFigures);

/* ------------------------------------------------------------------ reading the pixels */

/** loaded figures not looked at yet → what to do with them */
const unread = new Map<HTMLImageElement, () => void>();
let reading = false, watched = false;
const dark = () => document.documentElement.dataset.theme === 'dark';

function read(): void {
  if (reading || !unread.size || !dark()) return;
  reading = true;
  idleCallback(() => {
    reading = false;
    const first = unread.entries().next().value;
    if (first && dark()) { unread.delete(first[0]); first[1](); }
    read();
  });
}

/** Run `look` on a loaded figure once the dark theme needs it: at once for one near the screen (it would show white first), else in the background. */
export function whenDark(img: HTMLImageElement, look: () => void): void {
  if (dark() && (!io || near.has(img))) { unread.delete(img); look(); return; }
  unread.set(img, look);
  if (!watched && typeof MutationObserver !== 'undefined') {
    watched = true;
    new MutationObserver(() => {
      if (!dark()) return;
      for (const [i, f] of [...unread]) if (near.has(i)) { unread.delete(i); f(); }
      read();
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }
  read();
}
