/**
 * Shapes' outlines: PowerPoint's preset geometries a talk uses (triangles, arrows, chevrons,
 * polygons, stars, callout-free flowchart shapes …) as polygons in the shape's box, with their
 * adjust values; and custom geometry (freeforms: a:custGeom) as an SVG path. Unknown presets: null
 * (the caller draws a rectangle and says so).
 */
import { kid, kids, int, type XEl } from './xml.ts';

/** a point list in fractions of the box (0…1) */
export type Poly = [number, number][];

/** the shape's adjust values by name (a:avLst's "val n" formulas), in 1/100000 */
export function adjusts(geom: XEl | null): Record<string, number> {
  const out: Record<string, number> = {};
  for (const gd of kids(kid(geom, 'a:avLst'), 'a:gd')) {
    const m = /^val (-?\d+)$/.exec(gd.attrs.fmla ?? '');
    if (m && gd.attrs.name) out[gd.attrs.name] = Number(m[1]);
  }
  return out;
}

const star = (n: number, inner: number): Poly => Array.from({ length: n * 2 }, (_, i) => {
  const a = -Math.PI / 2 + i * Math.PI / n, r = i % 2 ? inner : 0.5;
  return [0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a)] as [number, number];
});
const regular = (n: number, rot = -Math.PI / 2): Poly => Array.from({ length: n }, (_, i) => {
  const a = rot + i * 2 * Math.PI / n;
  return [0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a)] as [number, number];
});

/** a preset's outline in the box (w × h, any unit: some adjusts are fractions of the shorter side) */
export function presetPoly(prst: string, w: number, h: number, av: Record<string, number>): Poly | null {
  const ss = Math.min(w, h) || 1;
  const a = (name: string, d: number) => (av[name] ?? d) / 100000;
  /** an adjust that is a length of the shorter side, as fractions of w and of h */
  const fx = (v: number) => v * ss / (w || 1), fy = (v: number) => v * ss / (h || 1);
  switch (prst) {
    case 'triangle': { const x = a('adj', 50000); return [[x, 0], [1, 1], [0, 1]]; }
    case 'rtTriangle': return [[0, 0], [1, 1], [0, 1]];
    case 'diamond': case 'flowChartDecision': return [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]];
    case 'parallelogram': { const x = fx(a('adj', 25000)); return [[x, 0], [1, 0], [1 - x, 1], [0, 1]]; }
    case 'flowChartInputOutput': return [[0.2, 0], [1, 0], [0.8, 1], [0, 1]];
    case 'trapezoid': { const x = fx(a('adj', 25000)); return [[x, 0], [1 - x, 0], [1, 1], [0, 1]]; }
    case 'pentagon': return regular(5);
    case 'hexagon': { const x = fx(a('adj', 25000)); return [[x, 0], [1 - x, 0], [1, 0.5], [1 - x, 1], [x, 1], [0, 0.5]]; }
    case 'heptagon': return regular(7);
    case 'octagon': { const x = fx(a('adj', 29289)), y = fy(a('adj', 29289)); return [[x, 0], [1 - x, 0], [1, y], [1, 1 - y], [1 - x, 1], [x, 1], [0, 1 - y], [0, y]]; }
    case 'decagon': return regular(10, 0);
    case 'dodecagon': return regular(12, 0);
    case 'star4': return star(4, a('adj', 12500));
    case 'star5': return star(5, 0.19);
    case 'star6': return star(6, 0.29);
    case 'star8': return star(8, 0.38);
    case 'plus': case 'flowChartPredefinedProcess': {
      if (prst === 'flowChartPredefinedProcess') return null;
      const x = fx(a('adj', 25000)), y = fy(a('adj', 25000));
      return [[x, 0], [1 - x, 0], [1 - x, y], [1, y], [1, 1 - y], [1 - x, 1 - y], [1 - x, 1], [x, 1], [x, 1 - y], [0, 1 - y], [0, y], [x, y]];
    }
    case 'rightArrow': case 'leftArrow': {
      const t = a('adj1', 50000), head = fx(a('adj2', 50000));
      const p: Poly = [[0, 0.5 - t / 2], [1 - head, 0.5 - t / 2], [1 - head, 0], [1, 0.5], [1 - head, 1], [1 - head, 0.5 + t / 2], [0, 0.5 + t / 2]];
      return prst === 'rightArrow' ? p : p.map(([x, y]) => [1 - x, y] as [number, number]);
    }
    case 'upArrow': case 'downArrow': {
      const t = a('adj1', 50000), head = fy(a('adj2', 50000));
      const p: Poly = [[0.5 - t / 2, 1], [0.5 - t / 2, head], [0, head], [0.5, 0], [1, head], [0.5 + t / 2, head], [0.5 + t / 2, 1]];
      return prst === 'upArrow' ? p : p.map(([x, y]) => [x, 1 - y] as [number, number]);
    }
    case 'leftRightArrow': {
      const t = a('adj1', 50000), head = fx(a('adj2', 50000));
      return [[0, 0.5], [head, 0], [head, 0.5 - t / 2], [1 - head, 0.5 - t / 2], [1 - head, 0], [1, 0.5], [1 - head, 1], [1 - head, 0.5 + t / 2], [head, 0.5 + t / 2], [head, 1]];
    }
    case 'upDownArrow': {
      const t = a('adj1', 50000), head = fy(a('adj2', 50000));
      return [[0.5, 0], [1, head], [0.5 + t / 2, head], [0.5 + t / 2, 1 - head], [1, 1 - head], [0.5, 1], [0, 1 - head], [0.5 - t / 2, 1 - head], [0.5 - t / 2, head], [0, head]];
    }
    case 'chevron': { const x = fx(a('adj', 50000)); return [[0, 0], [1 - x, 0], [1, 0.5], [1 - x, 1], [0, 1], [x, 0.5]]; }
    case 'homePlate': { const x = fx(a('adj', 50000)); return [[0, 0], [1 - x, 0], [1, 0.5], [1 - x, 1], [0, 1]]; }
    case 'notchedRightArrow': {
      const t = a('adj1', 50000), head = fx(a('adj2', 50000)), n = head * t / 1;
      return [[0, 0.5 - t / 2], [1 - head, 0.5 - t / 2], [1 - head, 0], [1, 0.5], [1 - head, 1], [1 - head, 0.5 + t / 2], [0, 0.5 + t / 2], [n, 0.5]];
    }
    case 'snip1Rect': { const x = fx(a('adj', 16667)), y = fy(a('adj', 16667)); return [[0, 0], [1 - x, 0], [1, y], [1, 1], [0, 1]]; }
    case 'snip2SameRect': { const x = fx(a('adj1', 16667)), y = fy(a('adj1', 16667)); return [[x, 0], [1 - x, 0], [1, y], [1, 1], [0, 1], [0, y]]; }
    case 'flowChartManualInput': return [[0, 0.2], [1, 0], [1, 1], [0, 1]];
    case 'flowChartManualOperation': return [[0, 0], [1, 0], [0.8, 1], [0.2, 1]];
    case 'flowChartPreparation': return [[0.2, 0], [0.8, 0], [1, 0.5], [0.8, 1], [0.2, 1], [0, 0.5]];
    case 'flowChartOffpageConnector': return [[0, 0], [1, 0], [1, 0.8], [0.5, 1], [0, 0.8]];
    case 'flowChartMerge': return [[0, 0], [1, 0], [0.5, 1]];
    case 'flowChartExtract': return [[0.5, 0], [1, 1], [0, 1]];
    case 'corner': { const x = fx(a('adj2', 50000)), y = fy(a('adj1', 50000)); return [[0, 0], [x, 0], [x, 1 - y], [1, 1 - y], [1, 1], [0, 1]]; }
    case 'halfFrame': return null;
    default: return null;
  }
}

/** a freeform's path (a:custGeom) in the box's px (w × h): an SVG path's d; null when it uses what this does not read */
export function customPath(geom: XEl, w: number, h: number): { d: string; filled: boolean; stroked: boolean } | null {
  const paths = kids(kid(geom, 'a:pathLst'), 'a:path');
  if (!paths.length) return null;
  let d = '';
  let filled = false, stroked = false;
  const q = (n: number) => Math.round(n * 100) / 100;
  for (const p of paths) {
    const pw = int(p, 'w') || 0, ph = int(p, 'h') || 0;
    const sx = pw ? w / pw : 1, sy = ph ? h / ph : 1;
    if (p.attrs.fill !== 'none') filled = true;
    if (p.attrs.stroke !== '0' && p.attrs.stroke !== 'false') stroked = true;
    let cx = 0, cy = 0;
    const pt = (el: XEl): [number, number] | null => {
      const x = Number(el.attrs.x), y = Number(el.attrs.y);
      return Number.isFinite(x) && Number.isFinite(y) ? [x * sx, y * sy] : null;
    };
    for (const c of p.kids) {
      const pts = kids(c, 'a:pt').map(pt);
      if (pts.some(x => !x)) return null;
      const P = pts as [number, number][];
      switch (c.name) {
        case 'a:moveTo': d += `M${q(P[0][0])} ${q(P[0][1])}`; [cx, cy] = P[0]; break;
        case 'a:lnTo': d += `L${q(P[0][0])} ${q(P[0][1])}`; [cx, cy] = P[0]; break;
        case 'a:cubicBezTo': if (P.length !== 3) return null; d += `C${P.map(([x, y]) => `${q(x)} ${q(y)}`).join(' ')}`; [cx, cy] = P[2]; break;
        case 'a:quadBezTo': if (P.length !== 2) return null; d += `Q${P.map(([x, y]) => `${q(x)} ${q(y)}`).join(' ')}`; [cx, cy] = P[1]; break;
        case 'a:arcTo': {
          const wR = Number(c.attrs.wR) * sx, hR = Number(c.attrs.hR) * sy, st = Number(c.attrs.stAng) / 60000 * Math.PI / 180, sw = Number(c.attrs.swAng) / 60000 * Math.PI / 180;
          if (![wR, hR, st, sw].every(Number.isFinite)) return null;
          const ox = cx - wR * Math.cos(st), oy = cy - hR * Math.sin(st);
          const ex = ox + wR * Math.cos(st + sw), ey = oy + hR * Math.sin(st + sw);
          d += `A${q(wR)} ${q(hR)} 0 ${Math.abs(sw) > Math.PI ? 1 : 0} ${sw > 0 ? 1 : 0} ${q(ex)} ${q(ey)}`;
          [cx, cy] = [ex, ey];
          break;
        }
        case 'a:close': d += 'Z'; break;
        default: return null;
      }
    }
  }
  return d ? { d, filled, stroked } : null;
}
