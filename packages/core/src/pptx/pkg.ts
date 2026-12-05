/**
 * The package of a .pptx (OPC): parts read from the zip on demand and parsed once, their
 * relationships, and part names resolved from relative targets. A relationship with
 * TargetMode="External" is never resolved to a part — it is only a string (a link), never fetched.
 */
import { Zip } from './zip.ts';
import { parseXml, kids, type XEl } from './xml.ts';

export interface Rel {
  id: string;
  /** the type's last segment: slide, slideLayout, slideMaster, theme, image, notesSlide, hyperlink … */
  type: string;
  /** a part name (internal) or the target as written (external) */
  target: string;
  external: boolean;
}

/** `target` relative to the folder of `from` (a part name), never above the package's root; null when it climbs out */
export function resolvePart(from: string, target: string): string | null {
  const base = target.startsWith('/') ? [] : from.split('/').slice(0, -1);
  const out = [...base];
  for (const seg of target.replace(/^\/+/, '').split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { if (!out.length) return null; out.pop(); continue; }
    out.push(seg);
  }
  return out.length ? out.join('/') : null;
}

const XML_CAP = 16 * 1024 * 1024;

export class Pkg {
  private xmls = new Map<string, Promise<XEl | null>>();
  private relsOf = new Map<string, Promise<Map<string, Rel>>>();
  constructor(readonly zip: Zip) {}

  /** a part parsed (null: not in the package) */
  xml(part: string): Promise<XEl | null> {
    let p = this.xmls.get(part.toLowerCase());
    if (!p) {
      p = this.zip.text(part, XML_CAP).then(t => (t === null ? null : parseXml(t)));
      this.xmls.set(part.toLowerCase(), p);
    }
    return p;
  }

  /** a part's relationships by id */
  rels(part: string): Promise<Map<string, Rel>> {
    let p = this.relsOf.get(part.toLowerCase());
    if (!p) {
      const i = part.lastIndexOf('/');
      const relsPart = `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`;
      p = this.xml(relsPart).then(x => {
        const m = new Map<string, Rel>();
        for (const r of kids(x, 'pr:Relationship', 'Relationship')) {
          const id = r.attrs.Id, type = (r.attrs.Type ?? '').split('/').pop() ?? '', target = r.attrs.Target ?? '';
          if (!id) continue;
          const external = (r.attrs.TargetMode ?? '').toLowerCase() === 'external';
          if (external) { m.set(id, { id, type, target, external }); continue; }
          const t = resolvePart(part, target);
          if (t) m.set(id, { id, type, target: t, external: false });
        }
        return m;
      });
      this.relsOf.set(part.toLowerCase(), p);
    }
    return p;
  }

  async rel(part: string, id: string | undefined): Promise<Rel | null> {
    if (!id) return null;
    return (await this.rels(part)).get(id) ?? null;
  }

  /** the first relationship of a type */
  async relOfType(part: string, type: string): Promise<Rel | null> {
    for (const r of (await this.rels(part)).values()) if (r.type === type && !r.external) return r;
    return null;
  }
}
