/**
 * Links to a line of a document, as coding agents and tools print them — `paper/main.tex:42`,
 * `main.tex:42-50`, `main.tex:42:7`, `main.tex#L42-L50` — found in a line of text (a terminal's).
 * No VS Code here: tests/linelinks.test.ts.
 */
export interface LineLink { start: number; length: number; path: string; line: number; endLine?: number }

export function lineLinksIn(text: string): LineLink[] {
  const out: LineLink[] = [];
  for (const m of text.matchAll(/((?:~\/|\/)?[^\s:;,'"`()[\]{}<>|]+\.(?:tex|md|markdown))(?::(\d+)(?:-(\d+)|:\d+)?|#L(\d+)(?:-L?(\d+))?)/gi)) {
    const line = Number(m[2] ?? m[4]), end = Number(m[3] ?? m[5] ?? 0);
    if (line > 0) out.push({ start: m.index, length: m[0].length, path: m[1], line, ...(end > line ? { endLine: end } : {}) });
  }
  return out;
}

/** Whether the visual editor shows line `line` (1-based) of a file: not the preamble of a LaTeX document, nor what follows its end. */
export function lineInBody(text: string, line: number, tex: boolean): boolean {
  if (!tex) return true;
  const lines = text.split('\n');
  const begin = lines.findIndex(l => /^[^%]*\\begin\{document\}/.test(l));
  return begin < 0 || line - 1 >= begin;
}
