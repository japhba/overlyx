/**
 * Office Math (OMML, PowerPoint's equations) as LaTeX for the deck's formulas: the constructs a talk
 * uses — fractions, scripts, radicals, n-ary operators (sums, integrals), delimiters, matrices,
 * accents, bars, functions, limits, equation arrays, group characters. Anything else makes the whole
 * equation fail (null), and the caller keeps the picture PowerPoint stores beside it.
 */
import { kid, kids, type XEl } from './xml.ts';

class Unsupported extends Error {}

/** Unicode letters and symbols as TeX commands (MathJax reads the rest as they are) */
const SYM: Record<string, string> = {
  'α': '\\alpha', 'β': '\\beta', 'γ': '\\gamma', 'δ': '\\delta', 'ε': '\\varepsilon', 'ϵ': '\\epsilon', 'ζ': '\\zeta', 'η': '\\eta', 'θ': '\\theta', 'ϑ': '\\vartheta',
  'ι': '\\iota', 'κ': '\\kappa', 'λ': '\\lambda', 'μ': '\\mu', 'ν': '\\nu', 'ξ': '\\xi', 'π': '\\pi', 'ϖ': '\\varpi', 'ρ': '\\rho', 'ϱ': '\\varrho', 'σ': '\\sigma',
  'ς': '\\varsigma', 'τ': '\\tau', 'υ': '\\upsilon', 'φ': '\\phi', 'ϕ': '\\phi', 'χ': '\\chi', 'ψ': '\\psi', 'ω': '\\omega',
  'Γ': '\\Gamma', 'Δ': '\\Delta', 'Θ': '\\Theta', 'Λ': '\\Lambda', 'Ξ': '\\Xi', 'Π': '\\Pi', 'Σ': '\\Sigma', 'Υ': '\\Upsilon', 'Φ': '\\Phi', 'Ψ': '\\Psi', 'Ω': '\\Omega',
  '∞': '\\infty', '∂': '\\partial', '∇': '\\nabla', '×': '\\times', '·': '\\cdot', '⋅': '\\cdot', '∙': '\\cdot', '±': '\\pm', '∓': '\\mp', '÷': '\\div',
  '≤': '\\le', '≥': '\\ge', '≠': '\\ne', '≈': '\\approx', '≡': '\\equiv', '∼': '\\sim', '≃': '\\simeq', '≅': '\\cong', '∝': '\\propto', '≪': '\\ll', '≫': '\\gg',
  '∈': '\\in', '∉': '\\notin', '∋': '\\ni', '⊂': '\\subset', '⊃': '\\supset', '⊆': '\\subseteq', '⊇': '\\supseteq', '∪': '\\cup', '∩': '\\cap', '∅': '\\emptyset',
  '∀': '\\forall', '∃': '\\exists', '¬': '\\neg', '∧': '\\wedge', '∨': '\\vee', '→': '\\to', '←': '\\leftarrow', '↔': '\\leftrightarrow', '⇒': '\\Rightarrow',
  '⇐': '\\Leftarrow', '⇔': '\\Leftrightarrow', '↦': '\\mapsto', '…': '\\ldots', '⋯': '\\cdots', '⋮': '\\vdots', '⋱': '\\ddots', '′': "'", '″': "''",
  '∑': '\\sum', '∏': '\\prod', '∫': '\\int', '∬': '\\iint', '∭': '\\iiint', '∮': '\\oint', '√': '\\surd', '⊗': '\\otimes', '⊕': '\\oplus', '∘': '\\circ',
  'ℏ': '\\hbar', 'ℓ': '\\ell', 'ℝ': '\\mathbb{R}', 'ℕ': '\\mathbb{N}', 'ℤ': '\\mathbb{Z}', 'ℚ': '\\mathbb{Q}', 'ℂ': '\\mathbb{C}', '⟨': '\\langle', '⟩': '\\rangle',
  '−': '-', '∗': '\\ast', '⊥': '\\perp', '∥': '\\parallel', '°': '^{\\circ}', '{': '\\{', '}': '\\}', '#': '\\#', '%': '\\%', '&': '\\&', '$': '\\$', '_': '\\_', '\\': '\\backslash ',
};
const ACCENT: Record<string, string> = { '̂': '\\hat', '^': '\\hat', '̃': '\\tilde', '~': '\\tilde', '̄': '\\bar', '¯': '\\bar', '̇': '\\dot', '̈': '\\ddot', '⃗': '\\vec', '→': '\\vec', '̌': '\\check', '́': '\\acute', '̀': '\\grave', '̆': '\\breve' };
const NARY: Record<string, string> = { '∑': '\\sum', '∏': '\\prod', '∐': '\\coprod', '∫': '\\int', '∬': '\\iint', '∭': '\\iiint', '∮': '\\oint', '⋃': '\\bigcup', '⋂': '\\bigcap', '⋁': '\\bigvee', '⋀': '\\bigwedge', '⨁': '\\bigoplus', '⨂': '\\bigotimes' };
const DELIM: Record<string, string> = { '(': '(', ')': ')', '[': '[', ']': ']', '{': '\\{', '}': '\\}', '|': '|', '‖': '\\|', '⟨': '\\langle', '⟩': '\\rangle', '〈': '\\langle', '〉': '\\rangle', '⌊': '\\lfloor', '⌋': '\\rfloor', '⌈': '\\lceil', '⌉': '\\rceil', '': '.' };
const FUNCS = new Set(['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'sinh', 'cosh', 'tanh', 'coth', 'arcsin', 'arccos', 'arctan', 'log', 'ln', 'exp', 'lim', 'max', 'min', 'sup', 'inf', 'det', 'dim', 'ker', 'deg', 'arg', 'gcd', 'Pr', 'lg']);

const val = (el: XEl | null | undefined, name: string): string | undefined => kid(el, name)?.attrs['m:val'] ?? kid(el, name)?.attrs.val;

function text(t: string, plain: boolean): string {
  let out = '';
  for (const ch of t) {
    if (SYM[ch]) out += SYM[ch] + (/^\\[A-Za-z]+$/.test(SYM[ch]) ? ' ' : '');
    else if (/[\p{Cc}]/u.test(ch)) continue;
    else out += ch;
  }
  out = out.replace(/ +$/, ' ');
  return plain ? `\\text{${out.replace(/[{}]/g, '')}}` : out;
}

/** the children of an argument element (m:e, m:num …) */
function arg(el: XEl | null | undefined): string {
  if (!el) return '';
  return el.kids.map(node).join('').trim();
}
const group = (s: string) => (s.length === 1 || /^\\[A-Za-z]+$/.test(s) ? s : `{${s}}`);

function node(el: XEl): string {
  switch (el.name) {
    case 'm:r': {
      const t = kids(el, 'm:t').map(x => x.text).join('');
      const rPr = kid(el, 'm:rPr');
      const nor = !!kid(rPr, 'm:nor') || !!kid(rPr, 'm:lit') && false;
      let s = text(t, nor);
      // function names typed as letters: \sin
      if (!nor && FUNCS.has(t.trim())) s = `\\${t.trim()} `;
      const sty = val(rPr, 'm:sty');
      if (sty === 'p' && /^[A-Za-z]+$/.test(t)) s = `\\mathrm{${t}}`;
      else if (sty === 'b') s = `\\mathbf{${s}}`;
      const scr = val(rPr, 'm:scr');
      if (scr === 'double-struck') s = `\\mathbb{${s}}`;
      else if (scr === 'script') s = `\\mathcal{${s}}`;
      else if (scr === 'fraktur') s = `\\mathfrak{${s}}`;
      return s;
    }
    case 'm:f': {
      const type = val(kid(el, 'm:fPr'), 'm:type');
      const n = arg(kid(el, 'm:num')), d = arg(kid(el, 'm:den'));
      if (type === 'lin') return `${group(n)}/${group(d)}`;
      if (type === 'noBar') return `\\genfrac{}{}{0pt}{}{${n}}{${d}}`;
      return `\\frac{${n}}{${d}}`;
    }
    case 'm:sSup': return `${group(arg(kid(el, 'm:e')))}^{${arg(kid(el, 'm:sup'))}}`;
    case 'm:sSub': return `${group(arg(kid(el, 'm:e')))}_{${arg(kid(el, 'm:sub'))}}`;
    case 'm:sSubSup': return `${group(arg(kid(el, 'm:e')))}_{${arg(kid(el, 'm:sub'))}}^{${arg(kid(el, 'm:sup'))}}`;
    case 'm:sPre': return `{}_{${arg(kid(el, 'm:sub'))}}^{${arg(kid(el, 'm:sup'))}}${group(arg(kid(el, 'm:e')))}`;
    case 'm:rad': {
      const hide = val(kid(el, 'm:radPr'), 'm:degHide');
      const deg = arg(kid(el, 'm:deg'));
      return hide === '1' || hide === 'on' || !deg ? `\\sqrt{${arg(kid(el, 'm:e'))}}` : `\\sqrt[${deg}]{${arg(kid(el, 'm:e'))}}`;
    }
    case 'm:nary': {
      const pr = kid(el, 'm:naryPr');
      const chr = val(pr, 'm:chr') ?? '∫';
      const op = NARY[chr];
      if (!op) throw new Unsupported(chr);
      const sub = arg(kid(el, 'm:sub')), sup = arg(kid(el, 'm:sup'));
      const subHide = val(pr, 'm:subHide'), supHide = val(pr, 'm:supHide');
      let s = op;
      if (val(pr, 'm:limLoc') === 'undOvr' && op.includes('int')) s += '\\limits';
      if (sub && subHide !== '1' && subHide !== 'on') s += `_{${sub}}`;
      if (sup && supHide !== '1' && supHide !== 'on') s += `^{${sup}}`;
      return `${s} ${arg(kid(el, 'm:e'))}`;
    }
    case 'm:d': {
      const pr = kid(el, 'm:dPr');
      const beg = val(pr, 'm:begChr') ?? '(', end = val(pr, 'm:endChr') ?? ')', sep = val(pr, 'm:sepChr') ?? '|';
      const l = DELIM[beg], r = DELIM[end];
      if (l === undefined || r === undefined) throw new Unsupported(beg + end);
      const parts = kids(el, 'm:e').map(arg).join(sep === '|' ? ' \\mid ' : ` ${text(sep, false)} `);
      return `\\left${l}${l.startsWith('\\') && /[a-z]$/.test(l) ? ' ' : ''}${parts}\\right${r}${r.startsWith('\\') && /[a-z]$/.test(r) ? ' ' : ''}`;
    }
    case 'm:m': {
      const rows = kids(el, 'm:mr').map(mr => kids(mr, 'm:e').map(arg).join(' & '));
      return `\\begin{matrix}${rows.join(' \\\\ ')}\\end{matrix}`;
    }
    case 'm:eqArr': return `\\begin{aligned}${kids(el, 'm:e').map(arg).map(r => (r.includes('&') ? r : `&${r}`)).join(' \\\\ ')}\\end{aligned}`;
    case 'm:acc': {
      const chr = val(kid(el, 'm:accPr'), 'm:chr') ?? '̂';
      const cmd = ACCENT[chr];
      if (!cmd) throw new Unsupported(chr);
      return `${cmd}{${arg(kid(el, 'm:e'))}}`;
    }
    case 'm:bar': return val(kid(el, 'm:barPr'), 'm:pos') === 'bot' ? `\\underline{${arg(kid(el, 'm:e'))}}` : `\\overline{${arg(kid(el, 'm:e'))}}`;
    case 'm:groupChr': {
      const pr = kid(el, 'm:groupChrPr');
      const chr = val(pr, 'm:chr') ?? '⏟';
      const top = val(pr, 'm:pos') === 'top';
      if (chr === '⏟' || chr === '⏞') return `${top || chr === '⏞' ? '\\overbrace' : '\\underbrace'}{${arg(kid(el, 'm:e'))}}`;
      if (chr === '→' || chr === '←') return `\\${chr === '→' ? 'xrightarrow' : 'xleftarrow'}{${arg(kid(el, 'm:e'))}}`;
      throw new Unsupported(chr);
    }
    case 'm:func': {
      const name = arg(kid(el, 'm:fName')).trim();
      const plain = name.replace(/^\\mathrm\{(.*)\}$/, '$1').replace(/\\/g, '').trim();
      const fn = FUNCS.has(plain) ? `\\${plain}` : name.startsWith('\\') || /[_^{]/.test(name) ? name : `\\operatorname{${plain}}`;
      return `${fn}${/^[A-Za-z]/.test(arg(kid(el, 'm:e'))) ? ' ' : ''}${arg(kid(el, 'm:e'))}`;
    }
    case 'm:limLow': return `${group(arg(kid(el, 'm:e')))}_{${arg(kid(el, 'm:lim'))}}`;
    case 'm:limUpp': return `${group(arg(kid(el, 'm:e')))}^{${arg(kid(el, 'm:lim'))}}`;
    case 'm:box': case 'm:borderBox': case 'm:phant': return arg(kid(el, 'm:e'));
    case 'm:oMath': return arg(el);
    case 'm:e': case 'm:num': case 'm:den': case 'm:sub': case 'm:sup': case 'm:deg': case 'm:lim': case 'm:fName': return arg(el);
    // properties and controls carry no content
    case 'm:rPr': case 'm:ctrlPr': case 'a:rPr': case 'w:rPr': case 'm:oMathParaPr':
    case 'm:fPr': case 'm:sSupPr': case 'm:sSubPr': case 'm:sSubSupPr': case 'm:radPr': case 'm:naryPr': case 'm:dPr': case 'm:mPr': case 'm:accPr':
    case 'm:barPr': case 'm:funcPr': case 'm:limLowPr': case 'm:limUppPr': case 'm:groupChrPr': case 'm:eqArrPr': case 'm:boxPr': case 'm:borderBoxPr': case 'm:sPrePr': case 'm:phantPr':
      return '';
    default: throw new Unsupported(el.name);
  }
}

/** an m:oMath (or m:oMathPara) as LaTeX — null when it has a construct this does not convert */
export function ommlToLatex(el: XEl): string | null {
  try {
    const maths = el.name === 'm:oMathPara' ? kids(el, 'm:oMath') : [el];
    return maths.map(m => arg(m)).join(' \\\\ ').replace(/\s+/g, ' ').trim() || null;
  } catch (e) {
    if (e instanceof Unsupported) return null;
    throw e;
  }
}
