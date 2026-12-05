/**
 * Pictures of a .pptx, typed by their bytes (never by their name or declared content type): the
 * formats a browser draws (PNG, JPEG, GIF, WebP, BMP, SVG) with their size from the header where the
 * format has one; everything else (EMF, WMF, TIFF …) is "not drawable" and kept as a file.
 */
export interface PictureType { ext: string; mime: string; drawable: boolean; w?: number; h?: number; label: string }

const ascii = (b: Uint8Array, from: number, n: number) => String.fromCharCode(...b.subarray(from, from + n));
const u16 = (b: Uint8Array, i: number, le: boolean) => le ? b[i] | (b[i + 1] << 8) : (b[i] << 8) | b[i + 1];
const u32 = (b: Uint8Array, i: number, le: boolean) => le ? (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)) + b[i + 3] * 16777216 : b[i] * 16777216 + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);

function jpegSize(b: Uint8Array): { w: number; h: number } | undefined {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) { i += m === 0xff ? 1 : 2; continue; }
    const len = u16(b, i + 2, false);
    if ((m >= 0xc0 && m <= 0xcf) && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: u16(b, i + 5, false), w: u16(b, i + 7, false) };
    i += 2 + len;
  }
  return undefined;
}

export function pictureType(b: Uint8Array): PictureType | null {
  if (b.length < 12) return null;
  if (b[0] === 0x89 && ascii(b, 1, 3) === 'PNG') return { ext: 'png', mime: 'image/png', drawable: true, w: u32(b, 16, false), h: u32(b, 20, false), label: 'PNG' };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg', drawable: true, ...jpegSize(b), label: 'JPEG' };
  if (ascii(b, 0, 4) === 'GIF8') return { ext: 'gif', mime: 'image/gif', drawable: true, w: u16(b, 6, true), h: u16(b, 8, true), label: 'GIF' };
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
    const kind = ascii(b, 12, 4);
    let size: { w: number; h: number } | undefined;
    if (kind === 'VP8X' && b.length >= 30) size = { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    else if (kind === 'VP8 ' && b.length >= 30) size = { w: u16(b, 26, true) & 0x3fff, h: u16(b, 28, true) & 0x3fff };
    else if (kind === 'VP8L' && b.length >= 25) { const v = u32(b, 21, true); size = { w: (v & 0x3fff) + 1, h: ((v >>> 14) & 0x3fff) + 1 }; }
    return { ext: 'webp', mime: 'image/webp', drawable: true, ...size, label: 'WebP' };
  }
  if (b[0] === 0x42 && b[1] === 0x4d && b.length > 26) return { ext: 'bmp', mime: 'image/bmp', drawable: true, w: Math.abs(u32(b, 18, true) | 0), h: Math.abs(u32(b, 22, true) | 0), label: 'BMP' };
  // SVG: text whose first element is <svg (after an XML declaration, comments, a doctype)
  const head = new TextDecoder('utf-8', { fatal: false }).decode(b.subarray(0, Math.min(b.length, 4096))).replace(/^﻿/, '');
  if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head)) return { ext: 'svg', mime: 'image/svg+xml', drawable: true, label: 'SVG' };
  if (u32(b, 0, true) === 1 && ascii(b, 40, 4) === ' EMF') return { ext: 'emf', mime: 'image/emf', drawable: false, label: 'EMF' };
  if ((b[0] === 0xd7 && b[1] === 0xcd && b[2] === 0xc6 && b[3] === 0x9a) || (u16(b, 0, true) === 1 && u16(b, 2, true) === 9)) return { ext: 'wmf', mime: 'image/wmf', drawable: false, label: 'WMF' };
  if ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 42) || (b[0] === 0x4d && b[1] === 0x4d && b[3] === 42)) return { ext: 'tif', mime: 'image/tiff', drawable: false, label: 'TIFF' };
  if (b[0] === 0x1f && b[1] === 0x8b) return { ext: 'gz', mime: 'application/gzip', drawable: false, label: 'compressed (EMZ/WMZ)' };
  return null;
}
