/**
 * A small XML reader for the parts of a .pptx (untrusted): elements, attributes, text — and
 * nothing a DTD could add. **Any `<!DOCTYPE` (or other `<!` declaration) is refused** — OOXML never
 * has one —, so the only entities are the five predefined ones and character references: no
 * entity expansion, no external entities. Nesting is capped (no stack exhaustion on hostile input).
 *
 * Namespaces are resolved and every element and attribute is named by a canonical prefix for its
 * namespace (`a:` DrawingML, `p:` PresentationML, `r:` relationships …), whatever prefix the file
 * declared — and the ISO "strict" namespaces get the same prefixes as the transitional ones.
 */

export interface XEl {
  /** canonical `prefix:local` (or the declared prefix, for a namespace not listed here) */
  name: string;
  attrs: Record<string, string>;
  kids: XEl[];
  /** the element's own text (its text children joined) */
  text: string;
}

export class XmlError extends Error {}

const CANON: Record<string, string> = {
  'http://schemas.openxmlformats.org/drawingml/2006/main': 'a',
  'http://purl.oclc.org/ooxml/drawingml/main': 'a',
  'http://schemas.openxmlformats.org/presentationml/2006/main': 'p',
  'http://purl.oclc.org/ooxml/presentationml/main': 'p',
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships': 'r',
  'http://purl.oclc.org/ooxml/officeDocument/relationships': 'r',
  'http://schemas.openxmlformats.org/package/2006/relationships': 'pr',
  'http://schemas.openxmlformats.org/package/2006/content-types': 'ct',
  'http://schemas.openxmlformats.org/markup-compatibility/2006': 'mc',
  'http://schemas.microsoft.com/office/drawing/2010/main': 'a14',
  'http://schemas.openxmlformats.org/officeDocument/2006/math': 'm',
  'http://purl.oclc.org/ooxml/officeDocument/math': 'm',
  'http://schemas.openxmlformats.org/drawingml/2006/chart': 'c',
  'http://purl.oclc.org/ooxml/drawingml/chart': 'c',
  'http://schemas.openxmlformats.org/drawingml/2006/diagram': 'dgm',
  'http://purl.oclc.org/ooxml/drawingml/diagram': 'dgm',
  'http://schemas.microsoft.com/office/drawing/2008/diagram': 'dsp',
  'http://schemas.microsoft.com/office/powerpoint/2010/main': 'p14',
  'http://schemas.microsoft.com/office/powerpoint/2012/main': 'p15',
  'http://schemas.openxmlformats.org/drawingml/2006/picture': 'pic',
  'http://schemas.microsoft.com/office/drawing/2016/SVG/main': 'asvg',
  'http://www.w3.org/XML/1998/namespace': 'xml',
};
const MAX_DEPTH = 256;

const ENT: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
function decode(s: string): string {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&([^;&\s]{1,12});/g, (_, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(n) || n < 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return '';
      return String.fromCodePoint(n);
    }
    const v = ENT[e];
    if (v === undefined) throw new XmlError(`unknown entity &${e};`);
    return v;
  });
}

type Scope = Record<string, string>;

/** the part's root element */
export function parseXml(s: string): XEl {
  const root: XEl = { name: '#root', attrs: {}, kids: [], text: '' };
  const stack: { el: XEl; scope: Scope; raw: string }[] = [{ el: root, scope: { xml: 'http://www.w3.org/XML/1998/namespace' }, raw: '' }];
  let i = 0;
  const len = s.length;
  const canon = (qname: string, scope: Scope, isAttr: boolean): string => {
    const c = qname.indexOf(':');
    const prefix = c < 0 ? '' : qname.slice(0, c), local = c < 0 ? qname : qname.slice(c + 1);
    if (!prefix && isAttr) return local;
    const uri = scope[prefix];
    if (uri === undefined) return qname;
    const p = CANON[uri];
    return p === undefined ? qname : p ? `${p}:${local}` : local;
  };
  while (i < len) {
    const lt = s.indexOf('<', i);
    if (lt < 0) break;
    const top = stack[stack.length - 1];
    if (lt > i && top.el !== root) top.el.text += decode(s.slice(i, lt));
    const c1 = s.charCodeAt(lt + 1);
    if (c1 === 63 /* ? */) {
      const e = s.indexOf('?>', lt + 2);
      if (e < 0) throw new XmlError('unterminated processing instruction');
      i = e + 2;
    } else if (c1 === 33 /* ! */) {
      if (s.startsWith('<!--', lt)) {
        const e = s.indexOf('-->', lt + 4);
        if (e < 0) throw new XmlError('unterminated comment');
        i = e + 3;
      } else if (s.startsWith('<![CDATA[', lt)) {
        const e = s.indexOf(']]>', lt + 9);
        if (e < 0) throw new XmlError('unterminated CDATA');
        if (top.el !== root) top.el.text += s.slice(lt + 9, e);
        i = e + 3;
      } else {
        throw new XmlError('a document type declaration (not allowed in Office files)');
      }
    } else if (c1 === 47 /* / */) {
      const e = s.indexOf('>', lt + 2);
      if (e < 0) throw new XmlError('unterminated end tag');
      const name = s.slice(lt + 2, e).trim();
      if (stack.length < 2 || stack[stack.length - 1].raw !== name) throw new XmlError(`mismatched end tag </${name}>`);
      stack.pop();
      i = e + 1;
    } else {
      // a start tag: its name, then attributes up to > or />
      let j = lt + 1;
      while (j < len && !/[\s/>]/.test(s[j])) j++;
      const raw = s.slice(lt + 1, j);
      if (!raw) throw new XmlError('bad tag');
      const rawAttrs: [string, string][] = [];
      let selfClose = false;
      for (;;) {
        while (j < len && /\s/.test(s[j])) j++;
        if (j >= len) throw new XmlError('unterminated tag');
        if (s[j] === '>') { j++; break; }
        if (s[j] === '/' && s[j + 1] === '>') { selfClose = true; j += 2; break; }
        const eq = s.indexOf('=', j);
        if (eq < 0) throw new XmlError('bad attribute');
        const an = s.slice(j, eq).trim();
        let q = eq + 1;
        while (q < len && /\s/.test(s[q])) q++;
        const quote = s[q];
        if (quote !== '"' && quote !== "'") throw new XmlError('unquoted attribute');
        const end = s.indexOf(quote, q + 1);
        if (end < 0) throw new XmlError('unterminated attribute');
        rawAttrs.push([an, s.slice(q + 1, end)]);
        j = end + 1;
      }
      // namespace declarations first: they apply to the element's own name and attributes
      let scope = top.scope;
      for (const [an, av] of rawAttrs) {
        if (an === 'xmlns' || an.startsWith('xmlns:')) {
          if (scope === top.scope) scope = { ...top.scope };
          scope[an === 'xmlns' ? '' : an.slice(6)] = decode(av);
        }
      }
      const attrs: Record<string, string> = {};
      for (const [an, av] of rawAttrs) if (an !== 'xmlns' && !an.startsWith('xmlns:')) attrs[canon(an, scope, true)] = decode(av);
      const el: XEl = { name: canon(raw, scope, false), attrs, kids: [], text: '' };
      top.el.kids.push(el);
      if (!selfClose) {
        if (stack.length > MAX_DEPTH) throw new XmlError('nested too deeply');
        stack.push({ el, scope, raw });
      }
      i = j;
    }
  }
  if (stack.length !== 1) throw new XmlError('unterminated element');
  const doc = root.kids[0];
  if (!doc) throw new XmlError('empty part');
  return doc;
}

/* ------------------------------------------------------------------ reading helpers */

/** the first child of that name (several names: the first child that has any of them) */
export function kid(el: XEl | null | undefined, ...names: string[]): XEl | null {
  if (!el) return null;
  for (const k of el.kids) if (names.includes(k.name)) return k;
  return null;
}
export function kids(el: XEl | null | undefined, ...names: string[]): XEl[] {
  return el ? el.kids.filter(k => names.includes(k.name)) : [];
}
/** down a path of child names */
export function at(el: XEl | null | undefined, ...path: string[]): XEl | null {
  let cur = el ?? null;
  for (const n of path) { cur = kid(cur, n); if (!cur) return null; }
  return cur;
}
/** an integer attribute (undefined when absent or not a number) */
export function int(el: XEl | null | undefined, name: string): number | undefined {
  const v = el?.attrs[name];
  if (v === undefined) return undefined;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : undefined;
}
/** an OOXML boolean attribute ("1", "true", "on") */
export function bool(el: XEl | null | undefined, name: string): boolean | undefined {
  const v = el?.attrs[name];
  return v === undefined ? undefined : v === '1' || v === 'true' || v === 'on';
}
