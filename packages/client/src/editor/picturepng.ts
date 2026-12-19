/**
 * Pictures drawn as PNG for the clipboard (editor/pictureclip.ts): an <img> — a PNG file's own bytes,
 * anything else drawn on a canvas — and a drawing (an inline <svg> on a slide). No imports: the slides'
 * frame (deliverable/runtime/clip.ts) uses it too.
 */

/** the longest side of a drawn PNG (a vector picture is drawn crisp, at least twice its size on the screen) */
const MAX_SIDE = 4096;

/** a canvas's pixels as PNG */
function canvasPng(c: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => c.toBlob(b => (b ? resolve(b) : reject(new Error('the picture could not be drawn'))), 'image/png'));
}

/** the size a picture is drawn at: its own, a vector one at least twice its size on the screen, within MAX_SIDE */
export function pictureSize(natural: { w: number; h: number }, shown: { w: number; h: number }, vector: boolean, dpr = 1): { w: number; h: number } {
  let w = natural.w, h = natural.h;
  if (!(w > 0 && h > 0)) { w = shown.w; h = shown.h; }
  if (!(w > 0 && h > 0)) return { w: 0, h: 0 };
  let k = 1;
  if (vector && shown.w > 0) k = Math.max(1, (shown.w * 2 * Math.max(1, dpr)) / w);
  k = Math.min(k, MAX_SIDE / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/**
 * An <img> as PNG: a PNG file's own bytes, anything else (JPEG, SVG, WebP, GIF's first frame) drawn
 * on a canvas — an SVG crisp at twice its size on the screen.
 */
export async function imagePng(img: HTMLImageElement): Promise<Blob> {
  const src = img.currentSrc || img.src;
  if (!src) throw new Error('no picture');
  if (!img.complete || !img.naturalWidth) await img.decode().catch(() => undefined);
  let vector = /\.svgz?(?:[?#]|$)/i.test(src) || src.startsWith('data:image/svg');
  if (!src.startsWith('data:') || src.startsWith('data:image/png')) {
    try {
      const r = await fetch(src, { credentials: 'same-origin' });
      if (r.ok) {
        const b = await r.blob();
        if (b.type === 'image/png') return b;
        if (b.type.includes('svg')) vector = true;
      }
    } catch { /* drawn below */ }
  }
  const r = img.getBoundingClientRect();
  const { w, h } = pictureSize({ w: img.naturalWidth, h: img.naturalHeight }, { w: r.width, h: r.height }, vector, devicePixelRatio);
  if (!w || !h) throw new Error('the picture has no size');
  const c = img.ownerDocument.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  if (!g) throw new Error('no canvas');
  g.drawImage(img, 0, 0, w, h);
  return canvasPng(c);
}

/**
 * An inline drawing (<svg> on a slide) as PNG, at twice its size on the screen: its markup as an
 * image of its own — with the colour and font it inherits, but not the page's stylesheets.
 */
export async function svgPng(svg: SVGSVGElement): Promise<Blob> {
  const r = svg.getBoundingClientRect();
  const { w, h } = pictureSize({ w: r.width, h: r.height }, { w: r.width, h: r.height }, true, devicePixelRatio);
  if (!w || !h) throw new Error('the drawing has no size');
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const cs = getComputedStyle(svg);
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  copy.setAttribute('width', String(r.width));
  copy.setAttribute('height', String(r.height));
  copy.style.cssText = `color:${cs.color};font-family:${cs.fontFamily};font-size:${cs.fontSize}`;
  if (!copy.hasAttribute('viewBox')) copy.setAttribute('viewBox', `0 0 ${r.width} ${r.height}`);
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    if (!g) throw new Error('no canvas');
    g.drawImage(img, 0, 0, w, h);
    return await canvasPng(c);
  } finally { URL.revokeObjectURL(url); }
}
