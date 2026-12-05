/**
 * The zip container of a .pptx, read in the browser (or any JavaScript with DecompressionStream):
 * stored and deflated entries through the central directory. The file is untrusted, so:
 * - entry names are only looked up, never written anywhere: a name with `..`, a backslash, a NUL or
 *   a drive letter is left out (nothing can refer to it);
 * - every read has a cap — the entry's declared size and a per-kind limit — and inflation stops as
 *   soon as it passes it (a zip bomb declares small sizes), and all reads together have one;
 * - zip64 and encrypted entries are refused with a sentence.
 */

export interface ZipLimits {
  /** entries in the central directory */
  maxEntries: number;
  /** bytes read (inflated) from all entries together */
  maxTotal: number;
}
export const ZIP_LIMITS: ZipLimits = { maxEntries: 20000, maxTotal: 512 * 1024 * 1024 };

export class ZipError extends Error {}

interface Entry { name: string; method: number; csize: number; usize: number; local: number }

const EOCD = 0x06054b50, CENTRAL = 0x02014b50, LOCAL = 0x04034b50;

/** an entry's name as an OPC part name (no leading slash, case kept), or null when it must never be read */
export function partName(raw: string): string | null {
  if (/[\\\0]/.test(raw) || /^[A-Za-z]:/.test(raw)) return null;
  const parts = raw.split('/').filter(s => s !== '' && s !== '.');
  if (!parts.length || parts.some(s => s === '..')) return null;
  return parts.join('/');
}

export class Zip {
  private entries = new Map<string, Entry>();
  private total = 0;
  private constructor(private bytes: Uint8Array, private limits: ZipLimits) {}

  static open(bytes: Uint8Array, limits: ZipLimits = ZIP_LIMITS): Zip {
    const z = new Zip(bytes, limits);
    z.readDirectory();
    return z;
  }

  private readDirectory(): void {
    const b = this.bytes, v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let eocd = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) if (v.getUint32(i, true) === EOCD) { eocd = i; break; }
    // an OLE compound file: PowerPoint 97–2003's .ppt, or a .pptx saved with a password (Office wraps those in one)
    if (b.length >= 8 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0 && b[4] === 0xa1 && b[5] === 0xb1 && b[6] === 0x1a && b[7] === 0xe1)
      throw new ZipError('This is an older PowerPoint file (.ppt) or one protected by a password. Open it in PowerPoint (or LibreOffice Impress), save it as a .pptx without a password, and import that.');
    if (eocd < 0) throw new ZipError('This is not a PowerPoint file (.pptx): it is not a zip archive.');
    const count = v.getUint16(eocd + 10, true);
    const cdOffset = v.getUint32(eocd + 16, true);
    if (count === 0xffff || cdOffset === 0xffffffff) throw new ZipError('This file is too large to import (a zip64 archive).');
    if (count > this.limits.maxEntries) throw new ZipError(`This file has too many parts (${count}).`);
    const utf8 = new TextDecoder('utf-8', { fatal: false }), latin1 = new TextDecoder('latin1');
    let p = cdOffset;
    for (let n = 0; n < count; n++) {
      if (p + 46 > b.length || v.getUint32(p, true) !== CENTRAL) throw new ZipError('The file is damaged (its zip directory).');
      const flags = v.getUint16(p + 8, true), method = v.getUint16(p + 10, true);
      const csize = v.getUint32(p + 20, true), usize = v.getUint32(p + 24, true);
      const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true);
      const local = v.getUint32(p + 42, true);
      const rawName = (flags & 0x800 ? utf8 : latin1).decode(b.subarray(p + 46, p + 46 + nlen));
      p += 46 + nlen + xlen + clen;
      if (flags & 1) throw new ZipError('This file is encrypted (password protected); open it in PowerPoint and save it without a password first.');
      if (csize === 0xffffffff || usize === 0xffffffff) throw new ZipError('This file is too large to import (a zip64 archive).');
      const name = partName(rawName);
      if (!name || rawName.endsWith('/')) continue;
      // OPC part names compare without regard to case
      this.entries.set(name.toLowerCase(), { name, method, csize, usize, local });
    }
  }

  has(name: string): boolean { return this.entries.has(name.toLowerCase()); }
  names(): string[] { return [...this.entries.values()].map(e => e.name); }
  size(name: string): number { return this.entries.get(name.toLowerCase())?.usize ?? 0; }

  /** an entry's bytes, at most `cap` (null: no such entry; throws when it is larger or damaged) */
  async read(name: string, cap: number): Promise<Uint8Array | null> {
    const e = this.entries.get(name.toLowerCase());
    if (!e) return null;
    if (e.usize > cap) throw new ZipError(`${e.name} is too large to import (${Math.round(e.usize / 1048576)} MB).`);
    if (this.total + e.usize > this.limits.maxTotal) throw new ZipError('This file is too large to import (more than 512 MB unpacked).');
    const b = this.bytes, v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (e.local + 30 > b.length || v.getUint32(e.local, true) !== LOCAL) throw new ZipError(`The file is damaged (${e.name}).`);
    const start = e.local + 30 + v.getUint16(e.local + 26, true) + v.getUint16(e.local + 28, true);
    if (start + e.csize > b.length) throw new ZipError(`The file is damaged (${e.name}).`);
    const raw = b.subarray(start, start + e.csize);
    let out: Uint8Array;
    if (e.method === 0) out = raw.slice();
    else if (e.method === 8) out = await inflateRaw(raw, e.usize, e.name);
    else throw new ZipError(`${e.name} uses a compression this import does not read (method ${e.method}).`);
    if (out.length !== e.usize) throw new ZipError(`The file is damaged (${e.name} is not the size it declares).`);
    this.total += out.length;
    return out;
  }

  /** an XML part as text (UTF-8, or UTF-16 with its byte-order mark) */
  async text(name: string, cap = 16 * 1024 * 1024): Promise<string | null> {
    const bytes = await this.read(name, cap);
    if (!bytes) return null;
    const enc = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
    return new TextDecoder(enc).decode(bytes);
  }
}

/** raw deflate, stopped as soon as it passes `size` bytes (the size the archive declares) */
async function inflateRaw(data: Uint8Array, size: number, name: string): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(data as unknown as BufferSource).catch(() => {});
  writer.close().catch(() => {});
  const reader = ds.readable.getReader();
  const out = new Uint8Array(size);
  let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (n + value.length > size) { reader.cancel().catch(() => {}); throw new ZipError(`The file is damaged (${name} is larger than it declares).`); }
      out.set(value, n);
      n += value.length;
    }
  } catch (e) {
    if (e instanceof ZipError) throw e;
    throw new ZipError(`The file is damaged (${name} does not unpack).`);
  }
  return n === size ? out : out.subarray(0, n);
}
