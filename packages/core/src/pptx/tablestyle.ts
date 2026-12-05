/**
 * A table's style (a:tblStyle, from ppt/tableStyles.xml — or PowerPoint's default style, which files
 * name by its id without writing it out) applied to one cell: the fill, the text's colour and weight
 * and the cell's four borders, from the style's parts in PowerPoint's order of precedence (the whole
 * table, banded rows and columns, first and last column, first and last row).
 */
import { kid, type XEl } from './xml.ts';
import { parseXml } from './xml.ts';

/** PowerPoint's default for a new table: "Medium Style 2 – Accent 1" (light accent bands, an accent header row, white rules) — written out here from its look */
const ACCENT1 = '<a:schemeClr val="accent1"/>';
const tint = (v: number) => `<a:schemeClr val="accent1"><a:tint val="${v}"/></a:schemeClr>`;
const white = (w: number) => `<a:ln w="${w}"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln>`;
const fill = (c: string) => `<a:fill><a:solidFill>${c}</a:solidFill></a:fill>`;
const strong = '<a:tcTxStyle b="on"><a:fontRef idx="minor"/><a:schemeClr val="lt1"/></a:tcTxStyle>';
export const DEFAULT_TABLE_STYLE = '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}';
const MEDIUM2_ACCENT1 = `<a:tblStyle xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" styleId="${DEFAULT_TABLE_STYLE}" styleName="Medium Style 2 - Accent 1">`
  + `<a:wholeTbl><a:tcTxStyle><a:fontRef idx="minor"/><a:schemeClr val="dk1"/></a:tcTxStyle><a:tcStyle><a:tcBdr>${['left', 'right', 'top', 'bottom', 'insideH', 'insideV'].map(s => `<a:${s}>${white(12700)}</a:${s}>`).join('')}</a:tcBdr>${fill(tint(20000))}</a:tcStyle></a:wholeTbl>`
  + `<a:band1H><a:tcStyle><a:tcBdr/>${fill(tint(40000))}</a:tcStyle></a:band1H><a:band1V><a:tcStyle><a:tcBdr/>${fill(tint(40000))}</a:tcStyle></a:band1V>`
  + `<a:lastCol>${strong}<a:tcStyle><a:tcBdr/>${fill(ACCENT1)}</a:tcStyle></a:lastCol><a:firstCol>${strong}<a:tcStyle><a:tcBdr/>${fill(ACCENT1)}</a:tcStyle></a:firstCol>`
  + `<a:lastRow>${strong}<a:tcStyle><a:tcBdr><a:top>${white(38100)}</a:top></a:tcBdr>${fill(ACCENT1)}</a:tcStyle></a:lastRow>`
  + `<a:firstRow>${strong}<a:tcStyle><a:tcBdr><a:bottom>${white(38100)}</a:bottom></a:tcBdr>${fill(ACCENT1)}</a:tcStyle></a:firstRow></a:tblStyle>`;
let builtIn: XEl | null = null;
export function builtInStyle(id: string): XEl | null {
  if (id.toUpperCase() !== DEFAULT_TABLE_STYLE) return null;
  return builtIn ??= parseXml(MEDIUM2_ACCENT1);
}

export interface TableFlags { firstRow: boolean; lastRow: boolean; firstCol: boolean; lastCol: boolean; bandRow: boolean; bandCol: boolean }
export type Side = 'top' | 'right' | 'bottom' | 'left';
/** a cell's look from the style: its fill element, the text's colour element and weight, the a:ln (or a:lnRef) of each side */
export interface CellStyle { fill: XEl | null; color: XEl | null; bold?: boolean; italic?: boolean; sides: Partial<Record<Side, XEl>> }

/** the style's parts that reach the cell at (r, c) of an n × m table, lowest precedence first */
function parts(style: XEl, f: TableFlags, r: number, c: number, n: number, m: number): { el: XEl; rows: [number, number]; cols: [number, number] }[] {
  const out: { el: XEl; rows: [number, number]; cols: [number, number] }[] = [];
  const add = (name: string, rows: [number, number], cols: [number, number]) => { const el = kid(style, name); if (el && r >= rows[0] && r <= rows[1] && c >= cols[0] && c <= cols[1]) out.push({ el, rows, cols }); };
  add('a:wholeTbl', [0, n - 1], [0, m - 1]);
  const r0 = f.firstRow ? 1 : 0, r1 = f.lastRow ? n - 2 : n - 1, c0 = f.firstCol ? 1 : 0, c1 = f.lastCol ? m - 2 : m - 1;
  if (f.bandCol && c >= c0 && c <= c1) add((c - c0) % 2 === 0 ? 'a:band1V' : 'a:band2V', [0, n - 1], [c, c]);
  if (f.bandRow && r >= r0 && r <= r1) add((r - r0) % 2 === 0 ? 'a:band1H' : 'a:band2H', [r, r], [0, m - 1]);
  if (f.lastCol) add('a:lastCol', [0, n - 1], [m - 1, m - 1]);
  if (f.firstCol) add('a:firstCol', [0, n - 1], [0, 0]);
  if (f.lastRow) add('a:lastRow', [n - 1, n - 1], [0, m - 1]);
  if (f.firstRow) add('a:firstRow', [0, 0], [0, m - 1]);
  return out;
}

export function cellStyle(style: XEl | null, f: TableFlags, r: number, c: number, n: number, m: number): CellStyle {
  const s: CellStyle = { fill: null, color: null, sides: {} };
  if (!style) return s;
  for (const p of parts(style, f, r, c, n, m)) {
    const tx = kid(p.el, 'a:tcTxStyle');
    if (tx) {
      if (tx.attrs.b) s.bold = tx.attrs.b === 'on' || tx.attrs.b === '1';
      if (tx.attrs.i) s.italic = tx.attrs.i === 'on' || tx.attrs.i === '1';
      const col = kid(tx, 'a:srgbClr', 'a:schemeClr', 'a:sysClr', 'a:prstClr', 'a:scrgbClr', 'a:hslClr');
      if (col) s.color = col;
    }
    const tc = kid(p.el, 'a:tcStyle');
    const fl = kid(kid(tc, 'a:fill'), 'a:solidFill', 'a:noFill', 'a:gradFill') ?? kid(tc, 'a:fillRef');
    if (fl) s.fill = fl;
    const bdr = kid(tc, 'a:tcBdr');
    const line = (name: string) => { const e = kid(bdr, name); return kid(e, 'a:ln', 'a:lnRef'); };
    const pick = (side: Side, edge: string, inner: string, atEdge: boolean) => { const l = line(atEdge ? edge : inner); if (l) s.sides[side] = l; };
    pick('top', 'a:top', 'a:insideH', r === p.rows[0]);
    pick('bottom', 'a:bottom', 'a:insideH', r === p.rows[1]);
    pick('left', 'a:left', 'a:insideV', c === p.cols[0]);
    pick('right', 'a:right', 'a:insideV', c === p.cols[1]);
  }
  return s;
}
