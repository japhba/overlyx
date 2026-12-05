/**
 * The text of a shape: its paragraphs' and runs' properties resolved through PowerPoint's chain
 * (the presentation's default text style, the master's title / body / other style, the master's and
 * the layout's placeholder list styles, the shape's own list style, then the paragraph and the run),
 * and written as HTML the deck editor edits: paragraphs as `p`, bullets and numbers as nested
 * `ul` / `ol` + `li`, runs as `strong` / `em` / `u` / `s` / `sup` / `sub` / `a` / `span`. The font,
 * size and colour most of the text has go on the box; paragraphs and runs carry only differences.
 */
import { kid, kids, int, type XEl } from './xml.ts';
import { colorIn, css, type ColorCtx } from './color.ts';
import { ommlToLatex } from './omml.ts';

/** attributes and children of a properties element, merged along the chain (a child replaces the one of its group) */
export interface Props { a: Record<string, string>; k: Map<string, XEl> }
const GROUP: Record<string, string> = {
  'a:solidFill': 'fill', 'a:noFill': 'fill', 'a:gradFill': 'fill', 'a:blipFill': 'fill', 'a:pattFill': 'fill', 'a:grpFill': 'fill',
  'a:buClrTx': 'buClr', 'a:buClr': 'buClr', 'a:buSzTx': 'buSz', 'a:buSzPct': 'buSz', 'a:buSzPts': 'buSz', 'a:buFontTx': 'buFont', 'a:buFont': 'buFont',
  'a:buNone': 'bu', 'a:buAutoNum': 'bu', 'a:buChar': 'bu', 'a:buBlip': 'bu',
  'a:normAutofit': 'autofit', 'a:spAutoFit': 'autofit', 'a:noAutofit': 'autofit',
};
const empty = (): Props => ({ a: {}, k: new Map() });
export function mergeInto(p: Props, el: XEl | null | undefined, skip?: string): void {
  if (!el) return;
  Object.assign(p.a, el.attrs);
  for (const c of el.kids) if (c.name !== skip) p.k.set(GROUP[c.name] ?? c.name, c);
}

/** one level of the chain: paragraph properties and the default run properties */
interface Level { p: Props; r: Props }

/** a step of the chain: a list style (a:lstStyle, p:titleStyle …) or a run-property override (a style's fontRef) */
export type ChainStep = { list: XEl | null } | { run: XEl };

function levelProps(chain: ChainStep[], lvl: number): Level {
  const p = empty(), r = empty();
  const tag = `a:lvl${lvl + 1}pPr`;
  for (const s of chain) {
    if ('run' in s) { mergeInto(r, s.run); continue; }
    if (!s.list) continue;
    const l = kid(s.list, tag);
    if (!l) continue;
    mergeInto(p, l, 'a:defRPr');
    mergeInto(r, kid(l, 'a:defRPr'));
  }
  return { p, r };
}

/** what the text needs from the slide being imported */
export interface TextEnv {
  color: ColorCtx;
  /** a face the file names (theme references like +mn-lt resolved) as a CSS font-family */
  font(typeface: string): string;
  /** an http(s)/mailto link for a run's hyperlink relationship id, or null */
  link(rid: string | undefined): string | null;
  /** the slide's number (fields) */
  slideNumber: number;
  /** the body's autofit: font scale and line spacing reduction (fractions) */
  fontScale: number;
  lnSpcReduction: number;
  /** marker styles shared by the deck: a class name for a marker look */
  markerClass(css: string): string;
  /** a note for the summary */
  note(kind: string): void;
}

export interface TextOut {
  /** the paragraphs' HTML */
  html: string;
  /** CSS for the box: the font, size, colour and line height most of the text has */
  box: [string, string][];
  /** no visible text */
  empty: boolean;
  /** the text's paragraphs as plain lines (for titles, alt text, tests) */
  plain: string;
  /** the paragraphs as one line of inline HTML, joined by line breaks (a title's), and the first one's CSS alignment */
  inline: string;
  align: string;
}

const PX = 9525;
const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const pxs = (emu: number) => `${r2(emu / PX)}px`;
export const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const escAttr = (s: string) => escText(s).replace(/"/g, '&quot;');

/** a run's visible text as HTML: runs of spaces kept (no-break spaces between), tabs as wide spaces */
function textHtml(t: string, atStart: boolean): string {
  let s = escText(t).replace(/\t/g, ' ').replace(/[\v\u000b]/g, '<br>');
  s = s.replace(/ {2,}/g, m => ' ' + ' '.repeat(m.length - 1));
  if (atStart) s = s.replace(/^ /, ' ');
  return s;
}

/** symbol-font bullet characters PowerPoint's own lists use, as Unicode */
const SYMBOL_BULLETS: Record<string, Record<string, string>> = {
  wingdings: { 'l': '●', 'n': '■', 'q': '❑', 'u': '◆', 'v': '❖', 'Ø': '➢', 'ü': '✔', '§': '▪', 'Ú': '➢', 'à': '➔', 'è': '➔', 'ð': '➔', 'o': '○', 'p': '□', 'ò': '✓', 'þ': '☑', 'Ÿ': '•' },
  symbol: { '·': '•', 'Ø': '➢', 'o': '○', '-': '–' },
  'wingdings 2': { '': '▪' },
  'wingdings 3': { '}': '▶', 'Ø': '▶', 'u': '▸' },
};

interface RunStyle {
  family: string; sizePt: number; color: string;
  bold: boolean; italic: boolean; underline: boolean; strike: boolean;
  baseline: number; caps: string; spacing: number; highlight: string; link: string | null;
}

function runStyle(r: Props, env: TextEnv): RunStyle {
  const sz = Number(r.a.sz ?? 1800) / 100;
  const fill = r.k.get('fill');
  let color = '#000000';
  if (fill?.name === 'a:solidFill') { const c = colorIn(fill, env.color); if (c) color = css(c); }
  else if (fill?.name === 'a:gradFill') { const c = colorIn(kid(kid(fill, 'a:gsLst'), 'a:gs'), env.color); if (c) color = css(c); }
  else if (fill?.name === 'a:noFill') color = 'transparent';
  const latin = r.k.get('a:latin')?.attrs.typeface ?? '+mn-lt';
  const u = r.a.u;
  const hl = r.k.get('a:highlight');
  const hc = hl ? colorIn(hl, env.color) : null;
  const link = r.k.get('a:hlinkClick');
  return {
    family: env.font(latin), sizePt: sz * env.fontScale, color,
    bold: r.a.b === '1' || r.a.b === 'true', italic: r.a.i === '1' || r.a.i === 'true',
    underline: !!u && u !== 'none', strike: !!r.a.strike && r.a.strike !== 'noStrike',
    baseline: Number(r.a.baseline ?? 0) / 1000, caps: r.a.cap ?? 'none', spacing: Number(r.a.spc ?? 0) / 100,
    highlight: hc ? css(hc) : '', link: link ? env.link(link.attrs['r:id']) : null,
  };
}

const ptCss = (pt: number) => `${Math.round(pt * 10) / 10}pt`;

/** the most frequent value, by weight */
function majority<T>(xs: { v: T; w: number }[]): T | undefined {
  const m = new Map<T, number>();
  for (const x of xs) m.set(x.v, (m.get(x.v) ?? 0) + x.w);
  let best: T | undefined, bw = -1;
  for (const [v, w] of m) if (w > bw) { best = v; bw = w; }
  return best;
}

interface Para {
  lvl: number;
  runs: { style: RunStyle; html: string; chars: number }[];
  end: RunStyle;
  align: string;
  marL: number; indent: number;
  /** CSS line-height */
  lh: string;
  before: string; after: string;
  bullet: { kind: 'char'; char: string; cls: string } | { kind: 'num'; type: string; start: number; cls: string } | null;
  plain: string;
}

const NUM_TYPES: Record<string, string> = {
  arabicPeriod: 'decimal', arabicPlain: 'decimal', arabicParenR: 'olp-decimal-paren', arabicParenBoth: 'olp-decimal-parens',
  alphaLcPeriod: 'lower-alpha', alphaUcPeriod: 'upper-alpha', alphaLcParenR: 'olp-lower-alpha-paren', alphaUcParenR: 'olp-upper-alpha-paren',
  alphaLcParenBoth: 'olp-lower-alpha-parens', romanLcPeriod: 'lower-roman', romanUcPeriod: 'upper-roman', romanLcParenR: 'olp-lower-roman-paren',
};

/** the space after a bullet that puts the text where PowerPoint puts it (the hang, less the bullet's width) */
function gapAfter(hangPx: number, markerPx: number): string {
  const em = (hangPx - 0.55 * markerPx) / Math.max(1, markerPx);
  const spaces: [number, string][] = [[0, ''], [0.167, '\\2006'], [0.25, '\\2005'], [0.333, '\\2004'], [0.5, '\\2002'], [1, '\\2003'], [1.5, '\\2003\\2002'], [2, '\\2003\\2003']];
  let best = spaces[0];
  for (const s of spaces) if (Math.abs(s[0] - em) < Math.abs(best[0] - em)) best = s;
  return best[1];
}

/**
 * The paragraphs of a text body. `chain`: the list styles from the lowest priority up (the shape's
 * own a:lstStyle is taken from the body and goes last).
 */
export function textBody(txBody: XEl | null, chain: ChainStep[], env: TextEnv): TextOut {
  if (!txBody) return { html: '', box: [], empty: true, plain: '', inline: '', align: '' };
  const full: ChainStep[] = [...chain, { list: kid(txBody, 'a:lstStyle') }];
  const counters: number[] = [];
  const paras: Para[] = [];
  const ps = kids(txBody, 'a:p');
  // (a placeholder without text still has the look its text would have)
  for (const p of ps.length ? ps : [{ name: 'a:p', attrs: {}, kids: [], text: '' }]) {
    const pPr = kid(p, 'a:pPr');
    const lvl = Math.max(0, Math.min(8, int(pPr, 'lvl') ?? 0));
    const L = levelProps(full, lvl);
    mergeInto(L.p, pPr, 'a:defRPr');
    mergeInto(L.r, kid(pPr, 'a:defRPr'));
    const runs: Para['runs'] = [];
    let plain = '';
    const addRun = (rPr: XEl | null, html: string, text: string) => {
      const R: Props = { a: { ...L.r.a }, k: new Map(L.r.k) };
      mergeInto(R, rPr);
      runs.push({ style: runStyle(R, env), html, chars: text.length });
      plain += text;
    };
    const visit = (el: XEl) => {
      for (const c of el.kids) {
        if (c.name === 'a:r') { const t = kid(c, 'a:t')?.text ?? ''; addRun(kid(c, 'a:rPr'), textHtml(t, !plain), t); }
        else if (c.name === 'a:br') addRun(kid(c, 'a:rPr'), '<br>', '\n');
        else if (c.name === 'a:fld') {
          const t = kid(c, 'a:t')?.text ?? '';
          if ((c.attrs.type ?? '') === 'slidenum') addRun(kid(c, 'a:rPr'), `<span data-ol-field="slide-number">${env.slideNumber}</span>`, String(env.slideNumber));
          else addRun(kid(c, 'a:rPr'), textHtml(t, !plain), t);
        } else if (c.name === 'a14:m') {
          // an equation: TeX the deck typesets (shown display style when it is a paragraph of its own)
          const para = kid(c, 'm:oMathPara'), m = para ?? kid(c, 'm:oMath');
          const tex = m ? ommlToLatex(m) : null;
          if (tex) addRun(null, escText(para ? `\\[${tex}\\]` : `\\(${tex}\\)`), tex);
          else env.note('equation');
        } else if (c.name === 'mc:AlternateContent') {
          // the newer content when it is an equation this converts, else what older readers show
          const choice = kid(c, 'mc:Choice');
          if (choice && mathConverts(choice)) visit(choice);
          else { if (hasMath(choice)) env.note('equation'); const fb = kid(c, 'mc:Fallback'); if (fb) visit(fb); }
        }
      }
    };
    visit(p);
    const endR: Props = { a: { ...L.r.a }, k: new Map(L.r.k) };
    mergeInto(endR, kid(p, 'a:endParaRPr'));
    const end = runStyle(endR, env);
    const algn = L.p.a.algn ?? 'l';
    const lnSpc = L.p.k.get('a:lnSpc');
    // (single spacing, PowerPoint's 100 %, is about 1.2 times the size; autofit takes its reduction off it)
    const pct = int(kid(lnSpc, 'a:spcPct'), 'val'), pts = int(kid(lnSpc, 'a:spcPts'), 'val');
    const lh = pts !== undefined && pct === undefined ? `${r2(pts / 100 * 4 / 3 * env.fontScale)}px` : String(r3(Math.max(0.3, (pct ?? 100000) / 100000 - env.lnSpcReduction) * 1.2));
    const spacing = (el: XEl | undefined) => {
      const pc = int(kid(el, 'a:spcPct'), 'val'), pt = int(kid(el, 'a:spcPts'), 'val');
      if (pt) return `${r2(pt / 100 * 4 / 3)}px`;
      if (pc) return `${r3(pc / 100000 * 1.2)}em`;
      return '';
    };
    // bullets: not on an empty paragraph (PowerPoint shows none there)
    let bullet: Para['bullet'] = null;
    const bu = L.p.k.get('bu');
    const hasText = !!plain.replace(/\n/g, '').trim();
    const first = runs[0]?.style ?? end;
    if (bu && hasText && (bu.name === 'a:buChar' || bu.name === 'a:buAutoNum' || bu.name === 'a:buBlip')) {
      const sz = L.p.k.get('buSz');
      const markerPt = sz?.name === 'a:buSzPct' ? first.sizePt * (int(sz, 'val') ?? 100000) / 100000 : sz?.name === 'a:buSzPts' ? (int(sz, 'val') ?? 0) / 100 : first.sizePt;
      const clr = L.p.k.get('buClr');
      const color = clr?.name === 'a:buClr' ? colorIn(clr, env.color) : null;
      const font = L.p.k.get('buFont');
      const face = font?.name === 'a:buFont' ? (font.attrs.typeface ?? '') : '';
      const look: string[] = [];
      if (color) look.push(`color: ${css(color)}`);
      if (Math.abs(markerPt - first.sizePt) > 0.05) look.push(`font-size: ${ptCss(markerPt)}`);
      const indent = Number(L.p.a.indent ?? 0);
      if (bu.name === 'a:buAutoNum') {
        const type = NUM_TYPES[bu.attrs.type ?? ''] ?? 'decimal';
        const startAt = int(bu, 'startAt') ?? 1;
        counters.length = lvl + 1;
        const n = counters[lvl] = (counters[lvl] ?? startAt - 1) + 1;
        bullet = { kind: 'num', type, start: n, cls: env.markerClass(`list-style-type: ${type}${look.length ? '|' + look.join('; ') : ''}`) };
      } else {
        // one character, and none that could end the style sheet it is written into
        let ch = bu.name === 'a:buChar' ? [...(bu.attrs.char ?? '•')][0] ?? '•' : '•';
        if (/[<>&\\\p{Cc}]/u.test(ch)) ch = '•';
        const sym = SYMBOL_BULLETS[face.toLowerCase()];
        if (sym) ch = sym[ch] ?? (ch.charCodeAt(0) >= 0xf000 ? '•' : ch);
        else if (ch.charCodeAt(0) >= 0xf000 && ch.charCodeAt(0) <= 0xf0ff) ch = '•';
        const gap = indent < 0 ? gapAfter(-indent / PX, markerPt * 4 / 3) : '\\2002';
        const quoted = `'${ch.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}${gap}'`;
        bullet = { kind: 'char', char: ch, cls: env.markerClass(`list-style-type: ${quoted}${look.length ? '|' + look.join('; ') : ''}`) };
        counters.length = lvl;
      }
    } else counters.length = lvl;
    paras.push({
      lvl, runs, end, align: algn, marL: Number(L.p.a.marL ?? 0), indent: Number(L.p.a.indent ?? 0), lh,
      before: spacing(L.p.k.get('a:spcBef')), after: spacing(L.p.k.get('a:spcAft')), bullet, plain,
    });
  }
  return writeParas(paras);
}

/** an element has an equation (a14:m) somewhere below it */
export function hasMath(el: XEl | null | undefined): boolean {
  if (!el) return false;
  return el.kids.some(k => k.name === 'a14:m' || hasMath(k));
}
/** every equation below it converts to TeX (and there is one) */
export function mathConverts(el: XEl): boolean {
  let any = false, ok = true;
  const go = (e: XEl) => {
    for (const k of e.kids) {
      if (k.name === 'a14:m') { any = true; const m = kid(k, 'm:oMathPara') ?? kid(k, 'm:oMath'); if (!m || ommlToLatex(m) === null) ok = false; }
      else go(k);
    }
  };
  go(el);
  return any && ok;
}

/* ------------------------------------------------------------------ writing */

function writeParas(paras: Para[]): TextOut {
  const runsAll = paras.flatMap(p => p.runs.length ? p.runs.map(r => ({ s: r.style, w: Math.max(1, r.chars) })) : [{ s: p.end, w: 1 }]);
  const boxFamily = majority(runsAll.map(x => ({ v: x.s.family, w: x.w })))!;
  const boxSize = majority(runsAll.map(x => ({ v: ptCss(x.s.sizePt), w: x.w })))!;
  const boxColor = majority(runsAll.map(x => ({ v: x.s.color, w: x.w })))!;
  const boxLh = majority(paras.map(p => ({ v: p.lh, w: Math.max(1, p.plain.length) })));
  const boxBold = runsAll.length > 0 && runsAll.every(x => x.s.bold);
  const boxItalic = runsAll.length > 0 && runsAll.every(x => x.s.italic);
  const box: [string, string][] = [];
  if (boxFamily) box.push(['font-family', boxFamily]);
  if (boxSize) box.push(['font-size', boxSize]);
  if (boxColor) box.push(['color', boxColor]);
  if (boxLh) box.push(['line-height', boxLh]);
  if (boxBold) box.push(['font-weight', '700']);
  if (boxItalic) box.push(['font-style', 'italic']);

  const runHtml = (r: Para['runs'][number], p: { family: string; size: string; color: string }): string => {
    const s = r.style;
    if (r.html === '<br>') return '<br>';
    const st: string[] = [];
    if (s.family !== p.family) st.push(`font-family: ${s.family}`);
    if (ptCss(s.sizePt) !== p.size && !s.baseline) st.push(`font-size: ${ptCss(s.sizePt)}`);
    if (s.color !== p.color) st.push(`color: ${s.color}`);
    if (s.caps === 'all') st.push('text-transform: uppercase');
    else if (s.caps === 'small') st.push('font-variant-caps: small-caps');
    if (s.spacing) st.push(`letter-spacing: ${r2(s.spacing * 4 / 3)}px`);
    if (s.highlight) st.push(`background-color: ${s.highlight}`);
    let h = r.html;
    if (st.length) h = `<span style="${st.join('; ')}">${h}</span>`;
    if (s.baseline > 0) h = `<sup>${h}</sup>`; else if (s.baseline < 0) h = `<sub>${h}</sub>`;
    if (s.strike) h = `<s>${h}</s>`;
    if (s.underline && !s.link) h = `<u>${h}</u>`;
    if (s.italic && !boxItalic) h = `<em>${h}</em>`;
    if (s.bold && !boxBold) h = `<strong>${h}</strong>`;
    if (s.link) h = `<a href="${escAttr(s.link)}">${h}</a>`;
    return h;
  };
  // runs side by side with the same link / look are joined first (PowerPoint splits runs for spell checking)
  const paraInner = (p: Para, look: { family: string; size: string; color: string }): string => {
    if (!p.runs.length || !p.plain.replace(/\n/g, '').length) return '<br>';
    const merged: Para['runs'] = [];
    for (const r of p.runs) {
      const last = merged[merged.length - 1];
      if (last && last.html !== '<br>' && r.html !== '<br>' && JSON.stringify(last.style) === JSON.stringify(r.style) && !/data-ol-field/.test(last.html + r.html)) merged[merged.length - 1] = { ...last, html: last.html + r.html, chars: last.chars + r.chars };
      else merged.push(r);
    }
    return merged.map(r => runHtml(r, look)).join('');
  };
  const paraLook = (p: Para) => {
    const rs = p.runs.length ? p.runs.map(r => ({ s: r.style, w: Math.max(1, r.chars) })) : [{ s: p.end, w: 1 }];
    return {
      family: majority(rs.map(x => ({ v: x.s.family, w: x.w })))!,
      size: majority(rs.map(x => ({ v: ptCss(x.s.sizePt), w: x.w })))!,
      color: majority(rs.map(x => ({ v: x.s.color, w: x.w })))!,
    };
  };
  type Look = ReturnType<typeof paraLook> & { lh?: string };
  const boxAll: Look = { family: boxFamily, size: boxSize, color: boxColor, lh: boxLh };
  // (against what the paragraph inherits: the box's look, or the list item it is nested in)
  const paraStyle = (p: Para, i: number, look: Look, list: boolean, from: Look = boxAll): string[] => {
    const st: string[] = [];
    if (look.family !== from.family) st.push(`font-family: ${look.family}`);
    if (look.size !== from.size) st.push(`font-size: ${look.size}`);
    if (look.color !== from.color) st.push(`color: ${look.color}`);
    if (p.lh !== from.lh) st.push(`line-height: ${p.lh}`);
    const al = p.align === 'ctr' ? 'center' : p.align === 'r' ? 'right' : p.align === 'just' || p.align === 'dist' ? 'justify' : '';
    if (al) st.push(`text-align: ${al}`);
    if (!list) {
      if (p.marL) st.push(`padding-left: ${pxs(p.marL)}`);
      if (p.indent) st.push(`text-indent: ${pxs(p.indent)}`);
    } else if (p.indent >= 0) {
      st.push('list-style-position: inside');
      if (p.indent) st.push(`text-indent: ${pxs(p.indent)}`);
    }
    if (i > 0 && p.before) st.push(`margin-top: ${p.before}`);
    if (p.after) st.push(`margin-bottom: ${p.after}`);
    return st;
  };

  let html = '';
  const stack: { lvl: number; tag: 'ul' | 'ol'; marL: number; look: Look }[] = [];
  const closeList = () => { const t = stack.pop()!; html += `</li></${t.tag}>`; };
  paras.forEach((p, i) => {
    const look = paraLook(p);
    const inner = paraInner(p, look);
    if (!p.bullet) {
      while (stack.length) closeList();
      const st = paraStyle(p, i, look, false);
      html += `<p${st.length ? ` style="${st.join('; ')}"` : ''}>${inner}</p>`;
      return;
    }
    const tag = p.bullet.kind === 'num' ? 'ol' : 'ul';
    while (stack.length && (stack[stack.length - 1].lvl > p.lvl || (stack[stack.length - 1].lvl === p.lvl && stack[stack.length - 1].tag !== tag))) closeList();
    const top = stack[stack.length - 1];
    const mine: Look = { ...look, lh: p.lh };
    let from: Look;
    if (!top || top.lvl < p.lvl) {
      const pad = Math.max(0, p.marL - (top ? top.marL : 0));
      const start = p.bullet.kind === 'num' && p.bullet.start !== 1 ? ` start="${p.bullet.start}"` : '';
      html += `<${tag}${start} style="margin: 0; padding-left: ${pxs(pad)}">`;
      from = top ? top.look : boxAll;
      stack.push({ lvl: p.lvl, tag, marL: p.marL, look: mine });
    } else {
      html += '</li>';
      from = stack.length > 1 ? stack[stack.length - 2].look : boxAll;
      top.look = mine;
    }
    const st = paraStyle(p, i, look, true, from);
    html += `<li class="${p.bullet.cls}"${st.length ? ` style="${st.join('; ')}"` : ''}>${inner}`;
  });
  while (stack.length) closeList();
  const plain = paras.map(p => p.plain).join('\n');
  const boxLook = { family: boxFamily, size: boxSize, color: boxColor };
  const inline = paras.map(p => { const inner = paraInner(p, boxLook); return inner === '<br>' ? '' : inner; }).join('<br>').replace(/^(<br>)+|(<br>)+$/g, '');
  const a0 = paras[0]?.align;
  const align = a0 === 'ctr' ? 'center' : a0 === 'r' ? 'right' : a0 === 'just' || a0 === 'dist' ? 'justify' : '';
  return { html, box, empty: !plain.trim(), plain, inline, align };
}

/** the body's properties along the chain (insets, anchor, wrap, autofit …) */
export function bodyProps(chain: (XEl | null | undefined)[]): Props {
  const p = empty();
  for (const b of chain) mergeInto(p, b);
  return p;
}
