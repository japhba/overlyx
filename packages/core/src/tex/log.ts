/**
 * The errors of a LaTeX build's log — latexmk runs with `-file-line-error`, so an error reads
 * `./paper.tex:42: Undefined control sequence.`, with TeX's context line `l.42 … \foo` after it; an
 * error TeX could not place reads `! …`. Each error once (the log holds the terminal transcript and
 * the .log file), most useful first. The server words them for agents and git (export.ts
 * buildErrors); the PDF pane lists them, each a way to its line (app/PdfPanel.tsx).
 */
export interface TexLogError {
  /** the file as the log names it ('' when TeX did not say) */
  file: string;
  /** 1-based; 0 when not known */
  line: number;
  message: string;
  /** where on the line TeX stopped: the end of its `l.42 …` context line */
  at: string;
  /** an argument that ran away (a `}` missing: "File ended while scanning use of \textbf"): how it began, as TeX shows it — the place to look, where TeX names no line */
  runaway?: string;
}

const PLACED = /^(.+?\.(?:tex|sty|cls|bbl|bib)):(\d+): (.*)$/;

export function texLogErrors(log: string, max = 5): TexLogError[] {
  const out: TexLogError[] = [];
  const lines = log.split('\n');
  let runaway = '';
  for (let i = 0; i < lines.length && out.length < max; i++) {
    // "Runaway argument?" and the argument's beginning, then the error ("File ended while scanning use of …", "Paragraph ended before …")
    if (/^Runaway (argument|text|definition|preamble)\?/.test(lines[i])) { runaway = (lines[i + 1] ?? '').replace(/\\ETC\.$/, '').trim(); continue; }
    const fl = PLACED.exec(lines[i]);
    const m = fl ? { file: fl[1], line: Number(fl[2]), message: fl[3].trim() } : lines[i].startsWith('! ') ? { file: '', line: 0, message: lines[i].slice(2).trim() } : null;
    if (!m) continue;
    let at = '';
    for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) { const c = /^l\.\d+ (.*)$/.exec(lines[j]); if (c) { at = c[1].trim().slice(-60); break; } }
    const ran = runaway && /while scanning|ended before/.test(m.message) ? runaway : '';
    runaway = '';
    const same = out.findIndex(e => e.file.split('/').pop() === m.file.split('/').pop() && e.line === m.line && e.message === m.message);
    if (same < 0) out.push({ ...m, at, ...(ran ? { runaway: ran } : {}) });
    else { if (at && !out[same].at) out[same].at = at; if (ran && !out[same].runaway) out[same].runaway = ran; }
  }
  return out;
}

/**
 * The labels and citation keys a build left undefined — what the PDF prints as "??" and "[?]" — from
 * LaTeX's warnings in its log (`LaTeX Warning: Reference `sec:x' on page 2 undefined on input line 9.`;
 * natbib's and biblatex's citations alike), each once, in the order of the log. A build whose LaTeX
 * was rerun to resolve them keeps only those of its last pass in the log (latexmk reruns until stable).
 */
export function texLogUndefined(log: string): { refs: string[]; cites: string[] } {
  // a build's log (server export.ts): the last pass's LaTeX log, then latexmk's transcript — which holds the
  // first pass's warnings too, from before bibtex and the reruns resolved them: only the part before it counts
  const cut = log.indexOf('\n---- latexmk output ----\n');
  const text = cut >= 0 ? log.slice(0, cut) : log;
  const refs = new Set<string>(), cites = new Set<string>();
  for (const m of text.matchAll(/(?:LaTeX|Package \w+) Warning: (Reference|Citation) [`'‘]([^'’\n]+)['’] (?:on page \d+ )?undefined/g)) (m[1] === 'Reference' ? refs : cites).add(m[2]);
  return { refs: [...refs], cites: [...cites] };
}

/**
 * Where a runaway argument begins in the LaTeX that was built (`texLogErrors`' `runaway`: "{bold text that
 * never closes. \par A third…"): the 0-based line of the first place its opening words stand, or -1. TeX
 * shows the argument with its spaces collapsed and blank lines as `\par`, so the words before the first
 * control sequence are matched with any white space between them.
 */
export function runawayLine(tex: string, runaway: string): number {
  const words = runaway.replace(/^[{\[]/, '').split(/\\/)[0].trim().split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length || words.join(' ').length < 4) return -1;
  const re = new RegExp(words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'));
  const m = re.exec(tex);
  return m ? tex.slice(0, m.index).split('\n').length - 1 : -1;
}
