import type { Plugin, Declaration, Rule } from 'postcss';

/**
 * Anodyne's optical sizes in the interface (the owner, 21 Dec 2026): small text in the design drawn
 * for its size — sturdier strokes, looser spacing, a taller x-height (opsz 6–72, 14 the text design).
 *
 * Browsers set `opsz` by themselves (font-optical-sizing: auto), but to the size in CSS px, where the
 * axis counts points: the interface's 12 px labels (9 pt) got the 12 pt design, its 11 px ones the
 * 11 pt one, all within a few per cent of the text design. So the build gives every rule of the
 * interface's stylesheets that sets a size in px (`font-size: 12px`, `font: 600 11px/1.4 …`) the
 * optical size of that size in points, `"opsz" calc(12 * var(--ol-opsz-scale))` (styles.css: 0.75),
 * in a `font-variation-settings` that keeps the person's text grade too. The value has to be written
 * where the size is: an `em` inside font-variation-settings is the parent's font size, as in
 * font-size itself, so no one rule can derive it from the element's own size.
 *
 * Also restores the grade under a `font` shorthand, which resets font-variation-settings (it lost
 * Settings ▸ Appearance ▸ Text grade and the dark theme's −25 until now). Sizes in em or % are left
 * to inherit (they are mostly the document's own: sizes, headings, insets), except in a `font`
 * shorthand, whose `0.6em` becomes `calc(0.6 * 1em / 1px …)` — the parent's size, as the shorthand's
 * em is (where a browser cannot divide lengths, the element keeps its parent's optical size).
 *
 * Not the documents: rules whose subject is the editor's text (`.lyx-editor`, `.ProseMirror`, a
 * layout page `.ol-page`) are left alone, and styles.css gives those roots the grade alone, so the
 * text in them has the browser's optical size, as it is in a deck and the PDF. Decks, posters and
 * articles are drawn in frames this stylesheet does not reach. Nor rules that set
 * font-variation-settings themselves, or third-party stylesheets (node_modules).
 */
export const GRADE = '"GRAD" calc(var(--ol-grade, 0) + var(--ol-grade-auto, 0))';

/** the size a `font-size` / `font` value sets: px, or (`font` only) em/% of the parent's; undefined for anything else */
export function fontSizeOf(prop: string, value: string): { px: number } | { em: number } | undefined {
  const v = value.trim();
  if (prop === 'font-size') { const m = /^(\d*\.?\d+)px$/.exec(v); return m ? { px: Number(m[1]) } : undefined; }
  // font: [style] [variant] [weight] [stretch] <size>[/<line-height>] <family>
  const m = /(?:^|\s)(\d*\.?\d+)(px|em|%)(?=\s*\/|\s)/.exec(v);
  if (!m) return undefined;
  const n = Number(m[1]);
  return m[2] === 'px' ? { px: n } : { em: m[2] === '%' ? n / 100 : n };
}

const num = (n: number) => String(Math.round(n * 1000) / 1000);

/** the font-variation-settings for that size */
export function opticalSettings(size: { px: number } | { em: number }): string {
  return 'px' in size
    ? `${GRADE}, "opsz" calc(${num(size.px)} * var(--ol-opsz-scale, 0.75))`
    : `${GRADE}, "opsz" calc(${num(size.em)} * 1em / 1px * var(--ol-opsz-scale, 0.75))`;
}

/** a selector's compound selectors at the top level (combinators and whitespace outside (), [] and strings split them) */
function compounds(selector: string): string[] {
  const out: string[] = [];
  let depth = 0, quote = '', cur = '';
  for (const ch of selector) {
    if (quote) { cur += ch; if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === '\'') { quote = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (!depth && /[\s>+~]/.test(ch)) { if (cur) out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

const CONTENT_ROOT = /\.(?:lyx-editor|ProseMirror|ol-page)(?![\w-])/;

/** whether a rule styles a document's text root (its subject is .lyx-editor, .ProseMirror or .ol-page) */
export function stylesDocument(rule: Rule): boolean {
  return rule.selectors.some(s => CONTENT_ROOT.test(compounds(s).at(-1) ?? ''));
}

export function opticalSizes(): Plugin {
  return {
    postcssPlugin: 'overlyx-optical-sizes',
    Rule(rule) {
      if (rule.source?.input.file?.includes('/node_modules/')) return;
      if (rule.parent?.type === 'atrule' && /keyframes$/.test((rule.parent as { name: string }).name)) return;
      let last: Declaration | undefined, has = false;
      rule.each(n => {
        if (n.type !== 'decl') return;
        if (n.prop === 'font-variation-settings') has = true;
        if (n.prop === 'font-size' || n.prop === 'font') last = n;
      });
      if (!last || has || stylesDocument(rule)) return;
      const size = fontSizeOf(last.prop, last.value);
      if (!size) {
        // (a shorthand of another size — calc, a keyword, var: at least the grade it reset)
        if (last.prop === 'font' && last.value.trim() !== 'inherit') last.after({ prop: 'font-variation-settings', value: GRADE, important: last.important });
        return;
      }
      last.after({ prop: 'font-variation-settings', value: opticalSettings(size), important: last.important });
    },
  };
}
opticalSizes.postcss = true;
