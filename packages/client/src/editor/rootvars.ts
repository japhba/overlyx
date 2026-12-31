/**
 * Custom properties the plugins measure and set on the editor's root (the bullets' size, the text
 * column's width). Setting one styles and lays out the whole document again — a third of a second on
 * a long paper, for each, right as it opens. They hardly ever change from one opening to the next:
 * the last values are put on the root before its first layout, and measuring then finds them right.
 */
const KEY = 'ol.rootvars';
let known: Record<string, string> | null = null;
function read(): Record<string, string> {
  if (known) return known;
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? '{}'); known = v && typeof v === 'object' ? v as Record<string, string> : {}; } catch { known = {}; }
  return known;
}

/** the values of the last opening, on a root not laid out yet */
export function startRootVars(root: HTMLElement, names: string[]): void {
  for (const n of names) { const v = read()[n]; if (typeof v === 'string' && !root.style.getPropertyValue(n)) root.style.setProperty(n, v); }
}

/** Set a measured value, kept for the next opening. */
export function setRootVar(root: HTMLElement, name: string, value: string): void {
  if (root.style.getPropertyValue(name) !== value) root.style.setProperty(name, value);
  if (read()[name] === value) return;
  read()[name] = value;
  try { localStorage.setItem(KEY, JSON.stringify(known)); } catch { /* measured again next time */ }
}
