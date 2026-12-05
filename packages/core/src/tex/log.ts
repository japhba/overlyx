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
}

const PLACED = /^(.+?\.(?:tex|sty|cls|bbl|bib)):(\d+): (.*)$/;

export function texLogErrors(log: string, max = 5): TexLogError[] {
  const out: TexLogError[] = [];
  const lines = log.split('\n');
  for (let i = 0; i < lines.length && out.length < max; i++) {
    const fl = PLACED.exec(lines[i]);
    const m = fl ? { file: fl[1], line: Number(fl[2]), message: fl[3].trim() } : lines[i].startsWith('! ') ? { file: '', line: 0, message: lines[i].slice(2).trim() } : null;
    if (!m) continue;
    let at = '';
    for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) { const c = /^l\.\d+ (.*)$/.exec(lines[j]); if (c) { at = c[1].trim().slice(-60); break; } }
    const same = out.findIndex(e => e.file.split('/').pop() === m.file.split('/').pop() && e.line === m.line && e.message === m.message);
    if (same < 0) out.push({ ...m, at });
    else if (at && !out[same].at) out[same].at = at;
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
  const refs = new Set<string>(), cites = new Set<string>();
  for (const m of log.matchAll(/(?:LaTeX|Package \w+) Warning: (Reference|Citation) [`'‘]([^'’\n]+)['’] (?:on page \d+ )?undefined/g)) (m[1] === 'Reference' ? refs : cites).add(m[2]);
  return { refs: [...refs], cites: [...cites] };
}
