/**
 * The hint over what ⌘/Ctrl+click follows — a cross-reference, a link, a child document: "⌘+click to
 * go to Figure 1" and, smaller, what it is. The words are the element's `title` (nodeviews/leaf.ts,
 * links.ts); drawn here because the browser's own tooltip comes late, and in VS Code's webviews often
 * not at all. While it is shown the `title` is set aside, so that there are never two. Over a
 * cross-reference it also shows what is there (refpreview.ts).
 */
import { refPreview } from './refpreview';

const TARGETS = '.lyx-command-ref, .lyx-command.lyx-href, .lyx-command.lyx-include, .lm-href, .lyx-inset-flex-url .inset-content';
const DELAY = 250;

let over: HTMLElement | null = null;
let words = '';
let box: HTMLElement | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

function hide(): void {
  clearTimeout(timer);
  box?.remove(); box = null;
}
function leave(): void {
  hide();
  if (over && !over.title) over.title = words;
  over = null;
}
function show(): void {
  if (!over?.isConnected || !words || document.querySelector('.ctx-menu')) return;
  box?.remove();
  box = document.createElement('div');
  box.className = 'jump-hint';
  box.setAttribute('role', 'tooltip');
  const [first, ...rest] = words.split('\n');
  const b = document.createElement('div'); b.className = 'jump-hint-do'; b.textContent = first; box.append(b);
  if (rest.length) { const s = document.createElement('div'); s.className = 'jump-hint-what'; s.textContent = rest.join('\n'); box.append(s); }
  let preview: ReturnType<typeof refPreview> = null;
  try { preview = over.matches('.lyx-command-ref') ? refPreview(over) : null; } catch { /* the words alone */ }
  if (preview) { box.classList.add('with-preview'); box.prepend(preview.dom); }
  document.body.append(box);
  preview?.settle();
  // above it (a link's bubble opens below), below when there is no room
  const r = over.getClientRects()[0] ?? over.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight;
  const up = r.top - 12, down = innerHeight - r.bottom - 12, above = h <= up || (h > down && up > down);
  box.style.left = `${Math.max(6, Math.min(r.left, innerWidth - w - 6))}px`;
  // (held at the edge towards the reference: a figure that loads later grows the box away from it)
  if (above) box.style.bottom = `${document.documentElement.clientHeight - r.top + 6}px`;
  else box.style.top = `${r.bottom + 6}px`;
  if (preview) {
    const p = preview.dom;
    p.style.maxHeight = `${Math.max(40, Math.min(320, (above ? up : down) - (h - p.offsetHeight)))}px`;
    const cut = () => p.classList.toggle('cut', p.scrollHeight > p.clientHeight + 2);
    cut();
    p.querySelectorAll('img').forEach(i => i.addEventListener('load', cut));
  }
}

let installed = false;
/** (once, after the listeners that write the titles: links.ts installLinks) */
export function installJumpHint(): void {
  if (installed) return;
  installed = true;
  // (a tap makes a mouseover too: only where something can hover)
  if (typeof matchMedia === 'function' && !matchMedia('(any-hover: hover)').matches) return;
  document.addEventListener('mouseover', ev => {
    const el = (ev.target as Element | null)?.closest?.<HTMLElement>(TARGETS) ?? null;
    if (el !== over) {
      leave();
      if (!el) return;
      over = el; words = '';
      timer = setTimeout(show, DELAY);
    }
    if (el?.title) { words = el.title; el.title = ''; }
  });
  document.documentElement.addEventListener('mouseleave', leave);
  document.addEventListener('mousedown', hide, true);
  document.addEventListener('scroll', hide, { capture: true, passive: true });
  // (the modifier itself is what the hint asks for)
  document.addEventListener('keydown', ev => { if (!['Meta', 'Control', 'Shift', 'Alt'].includes(ev.key)) hide(); }, true);
}
