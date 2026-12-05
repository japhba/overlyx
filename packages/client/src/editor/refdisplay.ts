/**
 * What a cross-reference prints, for the Modern interface: "Figure 1", "(2)", "Section 3.1",
 * "Theorem 2" — as the reference's command and the package that writes it produce it in the PDF
 * (the Classic interface keeps LyX's chips, "Ref: fig:cost"). The numbers come from the numbering
 * plugin's walk (plugins/numbering.ts), which records for every label what LaTeX's \@currentlabel
 * is where the label stands: the section, caption, equation row, theorem or list item before it.
 */
import { paramMap, unquote } from '@overlyx/core';

/** What a label refers to: the counter (section, subsection, figure, table, equation, item, footnote, a theorem layout's name …), its number as \ref prints it, and the object's title (\nameref) */
export interface LabelTarget { counter: string; num: string; title: string; /** the class formats this number its own way (IEEEtran's Roman sections), or the label is in raw TeX: not claimed */ unsure?: boolean; /** the counter a theorem environment steps when it shares another's (\newtheorem{lemma}[theorem]): hyperref names that */ autoref?: string }

/** How formatted references are written in the open document (its \crossref_package, cleveref's options) */
export interface RefStyle { pkg: string; capitalise: boolean; noabbrev: boolean }
export const DEFAULT_REF_STYLE: RefStyle = { pkg: 'prettyref', capitalise: false, noabbrev: false };

/** The document's reference style from its settings (`\crossref_package`, else LyX's `\use_refstyle`, as core latex/params.ts reads them) and its preamble (cleveref's options). */
export function refStyleOf(headerLines: readonly string[]): RefStyle {
  const v = (k: string) => headerLines.find(l => l.startsWith('\\' + k + ' '))?.slice(k.length + 2).trim();
  let pkg = v('crossref_package');
  if (!pkg) pkg = v('use_refstyle') === '0' ? 'prettyref' : v('use_refstyle') === undefined ? 'prettyref' : 'refstyle';
  const opts = headerLines.map(l => /\\usepackage\[([^\]]*)\]\{cleveref\}/.exec(l)?.[1] ?? '').join(',');
  return { pkg, capitalise: /\bcapitali[sz]e\b/.test(opts), noabbrev: /\bnoabbrev\b/.test(opts) };
}

const THEOREM_PREFIX: Record<string, string> = { thm: 'Theorem', lem: 'Lemma', cor: 'Corollary', prop: 'Proposition', defn: 'Definition', def: 'Definition', conj: 'Conjecture', exa: 'Example', rem: 'Remark', claim: 'Claim' };

/** the name before the number: one counter, one package */
function nameOf(t: LabelTarget, label: string, pkg: string, caps: boolean, style: RefStyle, plural: boolean): string {
  const c = t.counter;
  const cap = (s: string) => s ? s[0].toUpperCase() + s.slice(1) : s;
  const prefix = label.includes(':') ? label.slice(0, label.indexOf(':')) : '';
  if (pkg === 'hyperref') {
    // \autoref: hyperref's English \…autorefname (sections lower case, figures and tables capitalised)
    const names: Record<string, string> = { part: 'Part', figure: 'Figure', table: 'Table', equation: 'Equation', item: 'item', footnote: 'footnote', algorithm: 'Algorithm' };
    const k = t.autoref ?? c;
    return names[k] ?? (/^(chapter|section|subsection|subsubsection|paragraph|subparagraph)$/.test(k) ? k : cap(k));
  }
  if (pkg === 'cleveref') {
    // (\Cref: the full name; \cref: the abbreviation "fig." — "Fig." with the capitalise option — unless noabbrev)
    const up = caps || style.capitalise;
    const abbrev = !style.noabbrev && !caps;
    const base: Record<string, [string, string]> = {
      part: ['part', 'parts'], chapter: ['chapter', 'chapters'], appendix: ['appendix', 'appendices'],
      section: ['section', 'sections'], subsection: ['section', 'sections'], subsubsection: ['section', 'sections'],
      paragraph: ['paragraph', 'paragraphs'], subparagraph: ['subparagraph', 'subparagraphs'],
      figure: abbrev ? ['fig.', 'figs.'] : ['figure', 'figures'], table: ['table', 'tables'],
      equation: abbrev ? ['eq.', 'eqs.'] : ['equation', 'equations'], item: ['item', 'items'], footnote: ['footnote', 'footnotes'],
      algorithm: ['algorithm', 'algorithms'],
    };
    const n = base[c] ?? [c.toLowerCase(), c.toLowerCase() + 's'];
    const w = n[plural ? 1 : 0];
    return up ? cap(w) : w;
  }
  if (pkg === 'refstyle') {
    // refstyle names by the label's prefix (\figref, \Secref …); a prefix it does not know is LyX's \providecommand → \ref
    const names: Record<string, string> = { fig: 'figure', tab: 'table', sec: 'section', subsec: 'section', cha: 'chapter', chap: 'chapter', part: 'part', eq: 'equation', enu: 'item', thm: 'theorem', lem: 'lemma' };
    const w = names[prefix] ?? '';
    return caps ? cap(w) : w;
  }
  // prettyref: its own formats by prefix (\newrefformat in prettyref.sty); others print the bare \ref
  const names: Record<string, string> = { fig: 'Figure', tab: 'Table', sec: 'Section', cha: 'Chapter', chap: 'Chapter', ...THEOREM_PREFIX };
  return names[prefix] ?? '';
}

/** whether the package sets this counter's number in parentheses ((2), Equation (2)) */
const parenthesised = (t: LabelTarget, pkg: string, label: string): boolean =>
  t.counter === 'equation' && (pkg === 'cleveref' || pkg === 'refstyle' || (pkg === 'prettyref' && label.startsWith('eq:')));

const joinList = (parts: string[], range: boolean): string =>
  range && parts.length === 2 ? `${parts[0]}–${parts[1]}` : parts.length <= 1 ? parts.join('') : parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];

export interface RefDisplay {
  /** what the PDF prints ("??" for a label it will not find) */
  text: string;
  /** a label it names is nowhere: shown as a warning */
  missing: boolean;
  /** the labels it names that are in another file of the project (`elsewhere`), with that file */
  elsewhere: { label: string; file: string }[];
  /** its numbers are not known here (a child document's count continues its master's): the labels stand in for them */
  uncertain: boolean;
}

/** the label names a reference inset's parameters name */
export function referenceNames(params: readonly string[]): string[] {
  return unquote(paramMap(params as string[]).get('reference')).split(',').map(s => s.trim()).filter(Boolean);
}

/**
 * What a reference inset (`params`: LyX's command inset parameters) prints, `labels` being the
 * document's labels and what they refer to. A label not found is "??", as LaTeX prints it — unless
 * `elsewhere` finds it in another file of the project (a child document, the master): then its
 * number is the PDF's business and the label stands in for it.
 */
export function referenceDisplay(params: readonly string[], labels: ReadonlyMap<string, LabelTarget> | Record<string, LabelTarget>, style: RefStyle = DEFAULT_REF_STYLE, elsewhere: (label: string) => string | null = () => null, uncertainNumbers = false): RefDisplay {
  const p = paramMap(params as string[]);
  const cmd = p.get('LatexCommand') ?? 'ref';
  const names = referenceNames(params);
  const caps = unquote(p.get('caps')) === 'true';
  const range = unquote(p.get('tuple')) === 'range';
  const pkg = cmd === 'formatted' ? (unquote(p.get('package')) || style.pkg) : '';
  const get = (n: string): LabelTarget | undefined => labels instanceof Map ? labels.get(n) : Object.prototype.hasOwnProperty.call(labels, n) ? (labels as Record<string, LabelTarget>)[n] : undefined;
  const targets = names.map(get);
  const away = names.map((n, i) => targets[i] ? null : elsewhere(n));
  const missing = names.some((_, i) => !targets[i] && !away[i]);
  const num = (i: number) => targets[i] ? (uncertainNumbers || targets[i]!.unsure ? names[i] : targets[i]!.num) : (away[i] ? names[i] : '??');
  let text: string;
  if (cmd === 'labelonly') {
    text = names.map(n => unquote(p.get('noprefix')) === 'true' && n.includes(':') ? n.slice(n.indexOf(':') + 1) : n).join(', ');
    return { text, missing: false, elsewhere: [], uncertain: false };
  }
  if (cmd === 'pageref' || cmd === 'vpageref') {
    // the editor has no pages: a mark where the PDF prints the page number
    text = joinList(names.map((_, i) => targets[i] || away[i] ? '#' : '??'), range);
  } else if (cmd === 'nameref') {
    text = joinList(names.map((_, i) => targets[i] ? (targets[i]!.title || num(i)) : num(i)), range);
  } else if (cmd === 'vref') {
    // varioref: the number and where it is — a page the editor does not know ("on page #"); with cleveref loaded, cleveref's name before it
    text = joinList(names.map((n, i) => {
      const t = targets[i];
      const name = t && style.pkg === 'cleveref' ? nameOf(t, n, 'cleveref', false, style, false) : '';
      return (name ? name + ' ' : '') + num(i) + (targets[i] || away[i] ? ' on page #' : '');
    }), range);
  } else if (cmd === 'eqref') {
    text = joinList(names.map((_, i) => `(${num(i)})`), range);
  } else if (cmd === 'formatted') {
    if (pkg === 'cleveref') {
      // cleveref groups the references of one kind under one (plural) name: "figs. 1 and 2", "eqs. (1) to (3)"
      const groups: { t: LabelTarget | undefined; label: string; nums: string[] }[] = [];
      names.forEach((n, i) => {
        const t = targets[i], shown = t && parenthesised(t, pkg, n) ? `(${num(i)})` : num(i);
        const last = groups[groups.length - 1];
        if (last && t && last.t && last.t.counter === t.counter) last.nums.push(shown);
        else groups.push({ t, label: n, nums: [shown] });
      });
      text = joinList(groups.map((g, gi) => {
        const nums = range && groups.length === 1 && g.nums.length === 2 ? `${g.nums[0]} to ${g.nums[1]}` : joinList(g.nums, false);
        if (!g.t || !g.t.counter) return nums;
        const name = nameOf(g.t, g.label, pkg, caps && gi === 0, style, g.nums.length > 1);
        return name ? `${name} ${nums}` : nums;
      }), false);
    } else {
      // the first with its name, the others as \ref (core latex/insets.ts latexRef)
      text = joinList(names.map((n, i) => {
        const t = targets[i];
        if (!t) return num(i);
        const shown = parenthesised(t, pkg, n) ? `(${num(i)})` : num(i);
        if (i > 0) return num(i);
        const name = nameOf(t, n, pkg, caps, style, false);
        return name ? `${name} ${shown}` : shown;
      }), range);
    }
  } else {
    // \ref (and anything else): the bare number
    text = joinList(names.map((_, i) => num(i)), range);
  }
  return { text, missing, elsewhere: names.flatMap((label, i) => away[i] ? [{ label, file: away[i]! }] : []), uncertain: targets.some(t => t && (uncertainNumbers || t.unsure)) };
}

/** what a label names, in words: "Figure 1", "Section 3.1", "Equation (2)", "Theorem 1", "Item 3" (the cross-reference dialog) */
export function targetName(t: LabelTarget): string {
  if (!t.counter) return '';
  const c = t.counter === 'appendix' ? 'Appendix' : t.counter[0].toUpperCase() + t.counter.slice(1);
  return t.counter === 'equation' ? `Equation (${t.num})` : `${c} ${t.num}`;
}
