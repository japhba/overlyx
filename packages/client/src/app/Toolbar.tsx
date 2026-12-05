/**
 * Toolbars (a port of LyX's lib/ui/stdtoolbars.inc): the Standard and Extra rows, and the
 * contextual Math / Table / Review rows. Buttons are plain, toggles (`active`) or palettes
 * (a popup grid of symbols rendered by MathJax, LyX's "IconPalette" / "PopupMenu").
 */
import { MODERN_ICONS, iconSvg } from './modernicons';
import { pinUnder } from './popup';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { createPortal } from 'preact/compat';
import { createInsetMath, nargs } from '@overlyx/core';
import { renderMath, onMathRendererChange } from '../editor/lyxmath/mathjax';
import type { LayoutInfo } from '../api';
import { MATH_PANELS, type PanelItem } from './mathpanels';
import { LYX_ICONS } from './lyxicons';
import { recordUsage } from '../usage';
import { splitTitle, tookActionWithout } from '../shortcuttips';
import { styleLabel, styleSearchText } from './stylenames';

/** The face of a toolbar button: LyX's own icon file when there is one, else a formula preview, a hand-drawn SVG, or plain text. */
function btnIcon(b: ToolButton) {
  // the Modern interface (uimode.ts): its line icons where it has one for the button
  if (document.documentElement.dataset.ui === 'modern' && !b.html) {
    const p = MODERN_ICONS[b.id] ?? MODERN_ICONS[b.icon];
    if (p) return <span class="tb-mi" dangerouslySetInnerHTML={{ __html: iconSvg(p) }} />;
  }
  if (LYX_ICONS[b.icon]) return <img class="tb-img" src={LYX_ICONS[b.icon]} alt="" draggable={false} />;
  if (b.html) return <span dangerouslySetInnerHTML={{ __html: b.html }} />;
  if (ICONS[b.icon]) return <span dangerouslySetInnerHTML={{ __html: ICONS[b.icon] }} />;
  return <span>{b.icon}</span>;
}

/** a button was clicked: the shortcut at the end of its tooltip ("Emphasis (Ctrl+E)") gets a tip now and then (shortcuttips.ts) */
function tipFor(b: { title?: string }, el: EventTarget | null): void {
  const t = splitTitle(b.title);
  tookActionWithout(t.shortcut, t.label, el as Element | null);
}

export interface PaletteItem { label: string; html?: string; title?: string; action: () => void; active?: boolean }
export interface Palette {
  title: string;
  /** grid of items (LyX IconPalette) … */
  items?: PaletteItem[];
  cols?: number;
  /** … or a custom body (delimiter table, table size picker) */
  render?: (close: () => void) => ComponentChildren;
  /** list style (LyX PopupMenu: label next to the symbol) */
  list?: boolean;
}
export interface ToolButton {
  id: string; title: string;
  /** key into ICONS, or (when not found) the text shown on the button */
  icon: string;
  /** pre-rendered HTML (a formula) instead of an icon */
  html?: string;
  action?: () => void;
  active?: boolean; disabled?: boolean;
  kind?: 'text' | 'math';
  /** a popup palette instead of an action */
  palette?: Palette;
  /** Goodnotes presets: the first click runs `action` (selects); only a click on the already `active` button opens `palette` */
  paletteWhenActive?: boolean;
  /** an inline control instead of a button (the layout toolbar's position fields, the font size box) */
  widget?: () => ComponentChildren;
}
export interface ToolbarProps {
  id: string;
  groups: ToolButton[][];
  layouts?: LayoutInfo[];
  layout?: string;
  onLayout?: (name: string) => void;
  /** Text styles (app/TextStyles.tsx) for a paragraph style: ✎ beside it in the list */
  onEditStyle?: (name: string) => void;
  /** LyX-style label of a contextual toolbar (shown at the left) */
  label?: string;
  /** before which group the paragraph layout select goes (0: first, LyX's place; the Modern row: after undo / redo) */
  layoutsAt?: number;
  /**
   * groups that fold into a "more" palette button when the row is too narrow (Google Docs' ⋮): `order`
   * names each group by one of its buttons, the first folds first; `more` is the palette button that
   * takes them. Groups not named never fold (a row that still does not fit scrolls sideways).
   */
  collapse?: { order: string[]; more: string };
}

export const ICONS: Record<string, string> = {
  ink: '<svg viewBox="0 0 16 16"><path d="M2.5 13.5c2-.5 2.5-.5 3-1.5L13 4.5 11.5 3 4 10.5c-1 .5-1 1-1.5 3z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M10.5 4l1.5 1.5" stroke="currentColor"/><path d="M2 15h12" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
  inkpen: '<svg viewBox="0 0 16 16"><path d="M3 13c2-.5 2.5-.5 3-1.5L13.5 4 12 2.5 4.5 10c-1 .5-1 1-1.5 3z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
  inkball: '<svg viewBox="0 0 16 16"><path d="M4.5 11.5 12 4l1.5 1.5L6 13z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><circle cx="3.6" cy="13.9" r="1.1" fill="currentColor"/></svg>',
  inkhl: '<svg viewBox="0 0 16 16"><path d="M4 10l6-6 2.5 2.5-6 6H4z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M2.5 14.5h11" stroke="currentColor" stroke-width="3" stroke-linecap="round" opacity="0.45"/></svg>',
  inkeraser: '<svg viewBox="0 0 16 16"><path d="M5.5 13L2 9.5 8.5 3 13 7.5 7.5 13z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M5.5 13H14" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/><path d="M5.5 6L10 10.5" stroke="currentColor" stroke-width="1"/></svg>',
  inklaser: '<svg viewBox="0 0 16 16"><path d="M2 13c2.5-1 3-4.5 5.5-5.5S11 9 13 5" fill="none" stroke="#e0284b" stroke-width="3" stroke-linecap="round" opacity="0.3"/><path d="M2 13c2.5-1 3-4.5 5.5-5.5S11 9 13 5" fill="none" stroke="#e0284b" stroke-width="1.3" stroke-linecap="round"/><circle cx="13" cy="5" r="2.6" fill="#e0284b" opacity="0.45"/><circle cx="13" cy="5" r="1.3" fill="#e0284b"/></svg>',
  // the comment pen (core/voicecomment.ts): a pen over its glowing orange line, as the laser's icon shows its red
  inkcomment: '<svg viewBox="0 0 16 16"><path d="M5 9.6c1.5-.4 1.9-.4 2.3-1.1l6-6-1.2-1.2-6 6c-.7.4-.7.8-1.1 2.3z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M2 13.6c1.4-1.5 2.8-1.5 4.2 0s2.8 1.5 4.2 0 2.6-1.2 3.6-.4" fill="none" stroke="#ff5c00" stroke-width="3.2" stroke-linecap="round" opacity="0.3"/><path d="M2 13.6c1.4-1.5 2.8-1.5 4.2 0s2.8 1.5 4.2 0 2.6-1.2 3.6-.4" fill="none" stroke="#ff5c00" stroke-width="1.3" stroke-linecap="round"/></svg>',
  inklasso: '<svg viewBox="0 0 16 16"><path d="M8 2.5c3.3 0 6 1.6 6 3.7 0 1.9-2.2 3.4-5 3.7" fill="none" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2.4 1.8" stroke-linecap="round"/><path d="M2 6.2c0-2 2.6-3.7 6-3.7M2 6.2c0 1.6 1.5 2.9 3.6 3.5" fill="none" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2.4 1.8" stroke-linecap="round"/><circle cx="7" cy="10.2" r="1.3" fill="none" stroke="currentColor" stroke-width="1.1"/><path d="M7 11.5c-.6 1.2-1.8 2-3.4 2.2" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/></svg>',
  new: '<svg viewBox="0 0 16 16"><path d="M3 1h7l3 3v11H3z" fill="none" stroke="currentColor"/><path d="M10 1v3h3" fill="none" stroke="currentColor"/></svg>',
  open: '<svg viewBox="0 0 16 16"><path d="M1 3h5l1 2h8v9H1z" fill="none" stroke="currentColor"/></svg>',
  save: '<svg viewBox="0 0 16 16"><path d="M2 2h10l2 2v10H2z" fill="none" stroke="currentColor"/><rect x="5" y="9" width="6" height="4" fill="currentColor"/></svg>',
  undo: '<svg viewBox="0 0 16 16"><path d="M6 4L2 8l4 4M2 8h7a4 4 0 010 8" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  redo: '<svg viewBox="0 0 16 16"><path d="M10 4l4 4-4 4M14 8H7a4 4 0 000 8" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  cut: '<svg viewBox="0 0 16 16"><circle cx="4.5" cy="12" r="2" fill="none" stroke="currentColor"/><circle cx="11.5" cy="12" r="2" fill="none" stroke="currentColor"/><path d="M6 10.5L12 2M10 10.5L4 2" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
  copy: '<svg viewBox="0 0 16 16"><rect x="5" y="5" width="9" height="10" fill="none" stroke="currentColor"/><path d="M3 11V1h8" fill="none" stroke="currentColor"/></svg>',
  paste: '<svg viewBox="0 0 16 16"><rect x="3" y="3" width="10" height="12" fill="none" stroke="currentColor"/><rect x="6" y="1.5" width="4" height="3" fill="#fff" stroke="currentColor"/><path d="M5.5 8h5M5.5 11h5" stroke="currentColor"/></svg>',
  find: '<svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.8"/></svg>',
  emph: '<svg viewBox="0 0 16 16"><text x="4" y="13" font-size="13" font-style="italic" font-family="serif">E</text></svg>',
  italic: '<svg viewBox="0 0 16 16"><text x="5" y="13" font-size="13" font-style="italic" font-family="serif">I</text></svg>',
  textcolor: '<svg viewBox="0 0 16 16"><text x="3" y="11" font-size="12" font-family="serif">A</text><rect x="2" y="12.5" width="12" height="2.5" fill="none" stroke="currentColor" stroke-width="0.8"/></svg>',
  noun: '<svg viewBox="0 0 16 16"><text x="2" y="13" font-size="11" font-family="serif" font-variant="small-caps">Nn</text></svg>',
  bold: '<svg viewBox="0 0 16 16"><text x="3" y="13" font-size="13" font-weight="bold" font-family="serif">B</text></svg>',
  underline: '<svg viewBox="0 0 16 16"><text x="4" y="12" font-size="12" font-family="serif" text-decoration="underline">U</text></svg>',
  strike: '<svg viewBox="0 0 16 16"><text x="3" y="12" font-size="12" font-family="serif" text-decoration="line-through">S</text></svg>',
  tt: '<svg viewBox="0 0 16 16"><text x="2" y="12" font-size="11" font-family="monospace">tt</text></svg>',
  code: '<svg viewBox="0 0 16 16"><path d="M5.5 4L2 8l3.5 4M10.5 4L14 8l-3.5 4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  codeblock: '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor"/><path d="M6 6L4 8l2 2M10 6l2 2-2 2" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  quote: '<svg viewBox="0 0 16 16"><path d="M3 3v10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M6.5 5h7M6.5 8h7M6.5 11h5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>',
  hrule: '<svg viewBox="0 0 16 16"><path d="M1.5 8h13" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M4 4.5h8M4 11.5h8" stroke="currentColor" stroke-width="1" opacity=".45" stroke-linecap="round"/></svg>',
  h1: '<svg viewBox="0 0 16 16"><text x="0.5" y="12" font-size="10.5" font-weight="bold" font-family="sans-serif">H1</text></svg>',
  h2: '<svg viewBox="0 0 16 16"><text x="0.5" y="12" font-size="10.5" font-weight="bold" font-family="sans-serif">H2</text></svg>',
  h3: '<svg viewBox="0 0 16 16"><text x="0.5" y="12" font-size="10.5" font-weight="bold" font-family="sans-serif">H3</text></svg>',
  textstyle: '<svg viewBox="0 0 16 16"><text x="1" y="13" font-size="13" font-family="serif">A</text><text x="9" y="13" font-size="9" font-family="serif" font-style="italic">a</text></svg>',
  math: '<svg viewBox="0 0 16 16"><text x="2" y="13" font-size="13" font-style="italic" font-family="serif">∑</text></svg>',
  dmath: '<svg viewBox="0 0 16 16"><text x="1" y="12" font-size="9" font-family="serif">∫dx</text></svg>',
  graphics: '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" fill="none" stroke="currentColor"/><path d="M3 12l3-4 3 3 2-2 3 3" fill="none" stroke="currentColor"/><circle cx="11" cy="6" r="1.2" fill="currentColor"/></svg>',
  table: '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" fill="none" stroke="currentColor"/><path d="M1.5 6.5h13M1.5 10h13M6 2.5v11M10.5 2.5v11" stroke="currentColor"/></svg>',
  float: '<svg viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="9" fill="none" stroke="currentColor"/><path d="M4 13.5h8" stroke="currentColor"/></svg>',
  tablefloat: '<svg viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="8" fill="none" stroke="currentColor"/><path d="M2 5.5h12M6 2v8M10 2v8M4 13.5h8" stroke="currentColor"/></svg>',
  footnote: '<svg viewBox="0 0 16 16"><text x="2" y="12" font-size="10" font-family="serif">A</text><text x="9" y="8" font-size="7" font-family="serif">1</text></svg>',
  note: '<svg viewBox="0 0 16 16"><path d="M2 2h12v9l-3 3H2z" fill="#fff3a0" stroke="#b09a20"/><path d="M11 14v-3h3" fill="none" stroke="#b09a20"/></svg>',
  comment: '<svg viewBox="0 0 16 16"><path d="M2 2h12v8H7l-3 3v-3H2z" fill="#dbe9ff" stroke="#4c7bb8"/></svg>',
  label: '<svg viewBox="0 0 16 16"><path d="M2 2h6l6 6-6 6-6-6z" fill="none" stroke="currentColor"/><circle cx="5" cy="5" r="1" fill="currentColor"/></svg>',
  ref: '<svg viewBox="0 0 16 16"><path d="M3 8h9M9 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  cite: '<svg viewBox="0 0 16 16"><text x="2" y="12" font-size="10" font-family="serif">[1]</text></svg>',
  index: '<svg viewBox="0 0 16 16"><text x="1" y="12" font-size="9" font-family="serif" font-weight="bold">Idx</text></svg>',
  nomencl: '<svg viewBox="0 0 16 16"><text x="1" y="12" font-size="9" font-family="serif" font-weight="bold">Nom</text></svg>',
  ert: '<svg viewBox="0 0 16 16"><text x="1" y="12" font-size="9" font-family="serif" font-style="italic">TeX</text></svg>',
  href: '<svg viewBox="0 0 16 16"><path d="M6.5 9.5l3-3M5 11a2.5 2.5 0 01-3.5-3.5l2-2M11 5a2.5 2.5 0 013.5 3.5l-2 2" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
  depthin: '<svg viewBox="0 0 16 16"><path d="M2 3h12M6 7h8M6 10h8M2 13h12M2 6l2 2.5L2 11" fill="none" stroke="currentColor"/></svg>',
  depthout: '<svg viewBox="0 0 16 16"><path d="M2 3h12M6 7h8M6 10h8M2 13h12M4 6L2 8.5 4 11" fill="none" stroke="currentColor"/></svg>',
  pdf: '<svg viewBox="0 0 16 16"><path d="M3 1h7l3 3v11H3z" fill="none" stroke="currentColor"/><text x="4" y="12" font-size="5" font-family="sans-serif" font-weight="bold">PDF</text></svg>',
  pdfmaster: '<svg viewBox="0 0 16 16"><path d="M1 3h6l2 2v9H1z" fill="none" stroke="currentColor"/><path d="M7 1h6l2 2v9H9" fill="none" stroke="currentColor"/><text x="2" y="12" font-size="4.5" font-family="sans-serif" font-weight="bold">PDF</text></svg>',
  track: '<svg viewBox="0 0 16 16"><path d="M2 12l8-8 2 2-8 8H2z" fill="none" stroke="currentColor"/></svg>',
  margin: '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="8" height="11" fill="none" stroke="currentColor"/><rect x="11" y="4" width="3.5" height="3" fill="currentColor"/></svg>',
  marginal: '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="8" height="11" fill="none" stroke="currentColor"/><path d="M11 5h3.5M11 7h3.5M11 9h3.5" stroke="currentColor"/></svg>',
  outline: '<svg viewBox="0 0 16 16"><path d="M2 3h12M4 7h10M6 11h8" stroke="currentColor" stroke-width="1.5"/></svg>',
  spellcheck: '<svg viewBox="0 0 16 16"><text x="1" y="9" font-size="8" font-family="sans-serif" font-weight="bold">abc</text><path d="M2 12.5q1.5-1.5 3 0t3 0t3 0t3 0" fill="none" stroke="#d0342c" stroke-width="1.2"/><path d="M9.5 6.5l2 2 3.5-4" fill="none" stroke="#2e7d32" stroke-width="1.6"/></svg>',
  ai: '<svg viewBox="0 0 16 16"><path d="M8 1.5l1.6 4.2 4.2 1.6-4.2 1.6L8 13.1 6.4 8.9 2.2 7.3l4.2-1.6z" fill="currentColor"/><path d="M13 10.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" fill="currentColor"/></svg>',
  box: '<svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  toggleinset: '<svg viewBox="0 0 16 16"><rect x="2" y="4" width="12" height="8" rx="2" fill="none" stroke="currentColor"/><path d="M5 8h6" stroke="currentColor"/></svg>',
  include: '<svg viewBox="0 0 16 16"><path d="M2 2h6l2 2v10H2z" fill="none" stroke="currentColor"/><path d="M8 8h6M12 6l2 2-2 2" fill="none" stroke="currentColor"/></svg>',
  macro: '<svg viewBox="0 0 16 16"><text x="1" y="12" font-size="9" font-family="serif" font-style="italic">\\f</text><text x="9" y="12" font-size="9" font-family="serif">≔</text></svg>',
  paragraph: '<svg viewBox="0 0 16 16"><text x="3" y="13" font-size="13" font-family="serif">¶</text></svg>',
  enumerate: '<svg viewBox="0 0 16 16"><text x="1" y="6" font-size="5" font-family="sans-serif">1.</text><text x="1" y="11" font-size="5" font-family="sans-serif">2.</text><text x="1" y="16" font-size="5" font-family="sans-serif">3.</text><path d="M6 4h9M6 9h9M6 14h9" stroke="currentColor"/></svg>',
  itemize: '<svg viewBox="0 0 16 16"><circle cx="3" cy="4" r="1.3" fill="currentColor"/><circle cx="3" cy="9" r="1.3" fill="currentColor"/><circle cx="3" cy="14" r="1.3" fill="currentColor"/><path d="M6 4h9M6 9h9M6 14h9" stroke="currentColor"/></svg>',
  labeling: '<svg viewBox="0 0 16 16"><path d="M1 4h4M1 9h4M1 14h4" stroke="currentColor" stroke-width="1.5"/><path d="M7 4h8M7 9h8M7 14h8" stroke="currentColor"/></svg>',
  description: '<svg viewBox="0 0 16 16"><path d="M1 4h5M1 9h5M1 14h5" stroke="currentColor" stroke-width="2"/><path d="M8 4h7M8 9h7M8 14h7" stroke="currentColor"/></svg>',
  section: '<svg viewBox="0 0 16 16"><text x="2" y="12" font-size="11" font-family="serif" font-weight="bold">§</text></svg>',
  standard: '<svg viewBox="0 0 16 16"><path d="M2 4h12M2 7h12M2 10h12M2 13h7" stroke="currentColor"/></svg>',
  changenext: '<svg viewBox="0 0 16 16"><path d="M2 12l6-6 2 2-6 6H2z" fill="none" stroke="currentColor"/><path d="M10 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  changeprev: '<svg viewBox="0 0 16 16"><path d="M8 12l6-6-2-2-6 6v2z" fill="none" stroke="currentColor"/><path d="M6 4L2 8l4 4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  accept: '<svg viewBox="0 0 16 16"><path d="M2.5 8.5l3.5 3.5 7.5-8" fill="none" stroke="#2a8a2a" stroke-width="2"/></svg>',
  reject: '<svg viewBox="0 0 16 16"><path d="M3 3l10 10M13 3L3 13" stroke="#b02020" stroke-width="2"/></svg>',
  acceptall: '<svg viewBox="0 0 16 16"><path d="M1 8l3 3 5-6" fill="none" stroke="#2a8a2a" stroke-width="1.8"/><path d="M7 8l3 3 5-6" fill="none" stroke="#2a8a2a" stroke-width="1.8"/></svg>',
  rejectall: '<svg viewBox="0 0 16 16"><path d="M2 3l6 6M8 3L2 9" stroke="#b02020" stroke-width="1.6"/><path d="M8 7l6 6M14 7l-6 6" stroke="#b02020" stroke-width="1.6"/></svg>',
  changesoutput: '<svg viewBox="0 0 16 16"><path d="M3 1h7l3 3v11H3z" fill="none" stroke="currentColor"/><path d="M5 7h6M5 10h6" stroke="#b02020"/><path d="M5 12.5h4" stroke="#2a8a2a"/></svg>',
  showinsertions: '<svg viewBox="0 0 16 16"><path d="M3 3h10M3 13h10" stroke="currentColor" fill="none"/><path d="M8 5v6M6 7l2-2 2 2" stroke="#2a8a2a" fill="none"/></svg>',
  showdeletions: '<svg viewBox="0 0 16 16"><path d="M3 3h10M3 13h10" stroke="currentColor" fill="none"/><path d="M6 8h4" stroke="#b02020"/><path d="M6 6l4 4M10 6l-4 4" stroke="#b02020" opacity="0.6"/></svg>',
  mathtb: '<svg viewBox="0 0 16 16"><text x="1" y="13" font-size="12" font-family="serif" font-style="italic">√x</text></svg>',
  tabletb: '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" fill="none" stroke="currentColor"/><path d="M1.5 6.5h13M6 2.5v11" stroke="currentColor"/></svg>',
  reviewtb: '<svg viewBox="0 0 16 16"><path d="M2 12l8-8 2 2-8 8H2z" fill="none" stroke="currentColor"/><path d="M9 13l2 2 3-4" fill="none" stroke="#2a8a2a" stroke-width="1.5"/></svg>',
  // table toolbar
  addrow: '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="7" fill="none" stroke="currentColor"/><path d="M1.5 6h13M6 2.5v7M10.5 2.5v7" stroke="currentColor"/><path d="M8 11v4M6 13h4" stroke="#2a8a2a" stroke-width="1.6"/></svg>',
  addcol: '<svg viewBox="0 0 16 16"><rect x="1.5" y="1.5" width="7" height="13" fill="none" stroke="currentColor"/><path d="M5 1.5v13M1.5 6h7M1.5 10.5h7" stroke="currentColor"/><path d="M12.5 6v4M10.5 8h4" stroke="#2a8a2a" stroke-width="1.6"/></svg>',
  delrow: '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="7" fill="none" stroke="currentColor"/><path d="M1.5 6h13M6 2.5v7M10.5 2.5v7" stroke="currentColor"/><path d="M6 13h4" stroke="#b02020" stroke-width="1.6"/></svg>',
  delcol: '<svg viewBox="0 0 16 16"><rect x="1.5" y="1.5" width="7" height="13" fill="none" stroke="currentColor"/><path d="M5 1.5v13M1.5 6h7M1.5 10.5h7" stroke="currentColor"/><path d="M10.5 8h4" stroke="#b02020" stroke-width="1.6"/></svg>',
  rowup: '<svg viewBox="0 0 16 16"><rect x="1.5" y="6.5" width="13" height="7" fill="none" stroke="currentColor"/><path d="M1.5 10h13" stroke="currentColor"/><path d="M8 5V1M5.5 3.5L8 1l2.5 2.5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  rowdown: '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="7" fill="none" stroke="currentColor"/><path d="M1.5 6h13" stroke="currentColor"/><path d="M8 11v4M5.5 12.5L8 15l2.5-2.5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  colleft: '<svg viewBox="0 0 16 16"><rect x="6.5" y="1.5" width="8" height="13" fill="none" stroke="currentColor"/><path d="M10.5 1.5v13" stroke="currentColor"/><path d="M5 8H1M3.5 5.5L1 8l2.5 2.5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  colright: '<svg viewBox="0 0 16 16"><rect x="1.5" y="1.5" width="8" height="13" fill="none" stroke="currentColor"/><path d="M5.5 1.5v13" stroke="currentColor"/><path d="M11 8h4M12.5 5.5L15 8l-2.5 2.5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  linetop: '<svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" fill="none" stroke="#bbb"/><path d="M2 3h12" stroke="currentColor" stroke-width="2.2"/></svg>',
  linebottom: '<svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" fill="none" stroke="#bbb"/><path d="M2 13h12" stroke="currentColor" stroke-width="2.2"/></svg>',
  lineleft: '<svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" fill="none" stroke="#bbb"/><path d="M2 3v10" stroke="currentColor" stroke-width="2.2"/></svg>',
  lineright: '<svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" fill="none" stroke="#bbb"/><path d="M14 3v10" stroke="currentColor" stroke-width="2.2"/></svg>',
  lineborder: '<svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" fill="none" stroke="currentColor" stroke-width="2"/><path d="M2 8h12M8 3v10" stroke="#bbb"/></svg>',
  lineinner: '<svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" fill="none" stroke="#bbb"/><path d="M2 8h12M8 3v10" stroke="currentColor" stroke-width="2"/></svg>',
  lineall: '<svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" fill="none" stroke="currentColor" stroke-width="2"/><path d="M2 8h12M8 3v10" stroke="currentColor" stroke-width="2"/></svg>',
  linenone: '<svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" fill="none" stroke="#bbb" stroke-dasharray="2 2"/><path d="M2 8h12M8 3v10" stroke="#bbb" stroke-dasharray="2 2"/></svg>',
  lineformal: '<svg viewBox="0 0 16 16"><path d="M2 3h12M2 6.5h12M2 13h12" stroke="currentColor" stroke-width="1.6"/><path d="M4 9.5h8" stroke="#bbb"/></svg>',
  alignleft: '<svg viewBox="0 0 16 16"><path d="M2 3h12M2 6h8M2 9h12M2 12h8" stroke="currentColor" stroke-width="1.5"/></svg>',
  aligncenter: '<svg viewBox="0 0 16 16"><path d="M2 3h12M4 6h8M2 9h12M4 12h8" stroke="currentColor" stroke-width="1.5"/></svg>',
  alignright: '<svg viewBox="0 0 16 16"><path d="M2 3h12M6 6h8M2 9h12M6 12h8" stroke="currentColor" stroke-width="1.5"/></svg>',
  aligndecimal: '<svg viewBox="0 0 16 16"><text x="1" y="12" font-size="9" font-family="sans-serif">1.5</text><path d="M8 3v11" stroke="currentColor" stroke-dasharray="2 1"/></svg>',
  valigntop: '<svg viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="12" fill="none" stroke="#bbb"/><path d="M4 4.5h8M4 7h5" stroke="currentColor" stroke-width="1.5"/></svg>',
  valignmiddle: '<svg viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="12" fill="none" stroke="#bbb"/><path d="M4 7h8M4 9.5h5" stroke="currentColor" stroke-width="1.5"/></svg>',
  valignbottom: '<svg viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="12" fill="none" stroke="#bbb"/><path d="M4 9.5h8M4 12h5" stroke="currentColor" stroke-width="1.5"/></svg>',
  rotatecell: '<svg viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="12" fill="none" stroke="#bbb"/><text x="9" y="13" font-size="9" font-family="serif" transform="rotate(-90 9 9)">ab</text></svg>',
  rotatetable: '<svg viewBox="0 0 16 16"><rect x="3" y="2" width="10" height="12" fill="none" stroke="currentColor"/><path d="M3 6h10M3 10h10" stroke="currentColor"/><path d="M14 1a4 4 0 010 5" fill="none" stroke="currentColor"/></svg>',
  colwidth: '<svg viewBox="0 0 16 16"><path d="M2 1.5v13M14 1.5v13" stroke="#bbb"/><path d="M4 4h8M4 7h8M4 10h8M4 13h4.5" stroke="currentColor" stroke-width="1.4"/></svg>',
  multicolumn: '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" fill="none" stroke="currentColor"/><path d="M1.5 8h13M6 8v5.5M10.5 8v5.5" stroke="currentColor"/><path d="M4 5.5h8M10 4l2 1.5-2 1.5" fill="none" stroke="currentColor"/></svg>',
  multirow: '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" fill="none" stroke="currentColor"/><path d="M8 2.5v11M8 6h6.5M8 10h6.5" stroke="currentColor"/><path d="M4.5 4v8M3 10l1.5 2 1.5-2" fill="none" stroke="currentColor"/></svg>',
  tablesettings: '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" fill="none" stroke="currentColor"/><path d="M1.5 6.5h13M6 2.5v11" stroke="currentColor"/><circle cx="11" cy="10.5" r="2.2" fill="#fff" stroke="currentColor"/></svg>',
  // math toolbar
  display: '<svg viewBox="0 0 16 16"><path d="M1 3h5M1 13h5M10 3h5M10 13h5" stroke="#bbb"/><text x="4" y="12" font-size="11" font-family="serif" font-style="italic">∑</text></svg>',
  sub: '<svg viewBox="0 0 16 16"><text x="2" y="11" font-size="11" font-family="serif" font-style="italic">x</text><text x="9" y="14" font-size="7" font-family="serif" font-style="italic">n</text></svg>',
  sup: '<svg viewBox="0 0 16 16"><text x="2" y="13" font-size="11" font-family="serif" font-style="italic">x</text><text x="9" y="7" font-size="7" font-family="serif" font-style="italic">n</text></svg>',
  delim: '<svg viewBox="0 0 16 16"><text x="1" y="13" font-size="13" font-family="serif">(</text><text x="5.5" y="12" font-size="8" font-family="serif" font-style="italic">x</text><text x="11" y="13" font-size="13" font-family="serif">)</text></svg>',
  delimsize: '<svg viewBox="0 0 16 16"><text x="0" y="14" font-size="15" font-family="serif">(</text><text x="5" y="13" font-size="12" font-family="serif">(</text><text x="9" y="12" font-size="9" font-family="serif">(</text><text x="12.5" y="11" font-size="6" font-family="serif">(</text></svg>',
};

/* ------------------------------------------------------------------ formula previews */

/** samples for palette entries that are no command of their own (LyX's names) */
const PREVIEW_MACROS: Record<string, string> = {
  '\\root': '\\sqrt[n]{a}', '\\cases': '\\begin{cases}a\\\\b\\end{cases}',
  '\\smasht': '\\smash{a}', '\\smashb': '\\smash{a}', '\\utilde': '\\underset{\\sim}',
  '\\unitone': '\\mathrm{km}', '\\unittwo': '864\\,\\mathrm{m}', '\\unitfrac': '{}^{\\mathrm{km}}\\!/\\!{}_{\\mathrm{h}}', '\\unitfracthree': '20\\,{}^{\\mathrm{km}}\\!/\\!{}_{\\mathrm{h}}',
  '\\nicefrac': '{}^{3}\\!/\\!{}_{4}', '\\cfracleft': '\\cfrac{a}{b}', '\\cfracright': '\\cfrac{a}{b}',
  '\\sideset': '{}_a^b\\!\\sum\\!{}_c^d', '\\sidesetr': '\\sum{}_c^d', '\\sidesetl': '{}_a^b\\!\\sum', '\\sidesetn': '\\sum',
  '\\stackrelthree': '\\overset{a}{\\underset{c}{=}}', '\\iddots': '\\cdot^{\\cdot^{\\cdot}}', '\\ddddot': '\\overset{\\cdots\\!\\cdot}{a}',
  '\\mathcircumflex': '\\hat{}', '\\textdegree': '{}^{\\circ}', '\\mathdollar': '\\$', '\\mathparagraph': '\\P', '\\mathsection': '\\S',
  '\\brokenvert': '\\vert', '\\wasylozenge': '\\lozenge', '\\varangle': '\\measuredangle', '\\Square': '\\square', '\\CheckedBox': '\\boxed{\\checkmark}', '\\XBox': '\\boxed{\\times}',
  '\\lhook': '\\hookleftarrow', '\\rhook': '\\hookrightarrow', '\\Join': '\\bowtie',
};

/** Explicit preview sources for commands whose arity MathJax or our parser does not know. */
const PREVIEW_SRC: Record<string, string> = {
  cfrac: '\\cfrac{a}{b}', cancelto: '\\cancelto{0}{ab}', utilde: '\\underset{\\sim}{a}', dddot: '\\dddot{a}', ddddot: '\\overset{\\cdots\\!\\cdot}{a}',
  overset: '\\overset{a}{x}', underset: '\\underset{a}{x}', stackrel: '\\stackrel{a}{=}', binom: '\\binom{n}{k}', tbinom: '\\tbinom{n}{k}', dbinom: '\\dbinom{n}{k}',
  tfrac: '\\tfrac{a}{b}', dfrac: '\\dfrac{a}{b}', phantom: '\\phantom{a}b', hphantom: '\\hphantom{a}b', vphantom: '\\vphantom{a}b', smash: '\\smash{a}',
  mathllap: '\\mathllap{a}', mathclap: '\\mathclap{a}', mathrlap: '\\mathrlap{a}', mathrel: '\\mathrel{R}', mathbin: '\\mathbin{\\ast}', mathop: '\\mathop{op}', mathord: '\\mathord{o}',
  displaystyle: '\\displaystyle\\sum_i', textstyle: '\\textstyle\\sum_i', scriptstyle: '\\scriptstyle\\sum_i', scriptscriptstyle: '\\scriptscriptstyle\\sum_i',
};

/** Arity-aware sample arguments for a math command (so \frac shows as a/b, accents over a letter). */
function previewSource(latex: string): string {
  const m = /^\\([A-Za-z]+\*?)(\s+.*)?$/.exec(latex);
  if (!m) return latex;
  const name = m[1];
  if (PREVIEW_SRC[name]) return PREVIEW_SRC[name];
  if (m[2]) {   // "\mathrm T", "\textrm \AA"
    const arg = m[2].trim();
    return `\\${name}{${arg}}`;
  }
  if (PREVIEW_MACROS['\\' + name] !== undefined) return latex;
  let n = 0;
  try { n = nargs(createInsetMath(name, {})); } catch { n = 0; }
  if (n === 0) return latex;
  const args = ['a', 'b', 'c', 'd'].slice(0, n);
  if (/^(over|under)(brace|line|leftarrow|rightarrow|leftrightarrow)$/.test(name) || /cancel/.test(name)) return `\\${name}{ab}`;
  return `\\${name}` + args.map(a => `{${a}}`).join('');
}

const previewCache = new Map<string, string | null>();
// another math font: every preview is drawn again
onMathRendererChange(() => previewCache.clear());
/** A formula's markup (MathJax), or null when MathJax cannot render it (the caller shows a label instead). */
export function formulaHtml(src: string, macros?: Record<string, string>): string | null {
  const cached = previewCache.get(src);
  if (cached !== undefined) return cached;
  const r = renderMath(src, { macros });
  const html = r.node && !r.undefinedCommands.length ? r.node.outerHTML : null;
  if (!r.retry) previewCache.set(src, html);   // (font data still loading: asked again next time)
  return html;
}
/** The preview of a symbol / command (sample arguments where it takes some), or null when MathJax cannot render it (the label is shown instead). */
export function mathPreview(latex: string): string | null {
  try { return formulaHtml(previewSource(latex), PREVIEW_MACROS); } catch { return null; }
}

/* ------------------------------------------------------------------ delimiters */

export interface DelimPair { label: string; left: string; right: string; title: string }
/** Delimiter pairs offered by the palette (LyX's Math Delimiters dialog list + ⟪ ⟫). Names as in LaTeX. */
export const DELIM_PAIRS: DelimPair[] = [
  { label: '( )', left: '(', right: ')', title: 'Parentheses' },
  { label: '[ ]', left: '[', right: ']', title: 'Brackets' },
  { label: '{ }', left: '\\{', right: '\\}', title: 'Braces' },
  { label: '| |', left: '|', right: '|', title: 'Vertical bars (absolute value)' },
  { label: '‖ ‖', left: '\\Vert', right: '\\Vert', title: 'Double vertical bars (norm)' },
  { label: '⟨ ⟩', left: '\\langle', right: '\\rangle', title: 'Angle brackets' },
  { label: '⟪ ⟫', left: '\\llangle', right: '\\rrangle', title: 'Double angle brackets (OverLyX adds the \\llangle macro to the preamble)' },
  { label: '⌊ ⌋', left: '\\lfloor', right: '\\rfloor', title: 'Floor' },
  { label: '⌈ ⌉', left: '\\lceil', right: '\\rceil', title: 'Ceiling' },
  { label: '⟦ ⟧', left: '\\llbracket', right: '\\rrbracket', title: 'Double brackets (stmaryrd)' },
  { label: '/ \\', left: '/', right: '\\backslash', title: 'Slashes' },
  { label: '↑ ↑', left: '\\uparrow', right: '\\uparrow', title: 'Up arrows' },
  { label: '↓ ↓', left: '\\downarrow', right: '\\downarrow', title: 'Down arrows' },
  { label: '↕ ↕', left: '\\updownarrow', right: '\\updownarrow', title: 'Up-down arrows' },
  { label: '⇑ ⇑', left: '\\Uparrow', right: '\\Uparrow', title: 'Double up arrows' },
  { label: '⇓ ⇓', left: '\\Downarrow', right: '\\Downarrow', title: 'Double down arrows' },
  { label: '⇕ ⇕', left: '\\Updownarrow', right: '\\Updownarrow', title: 'Double up-down arrows' },
];
/** Sizes: '' = variable (\left … \right), 'none' = plain symbols, else \bigl … \bigr etc. */
export const DELIM_SIZES: { id: string; label: string; title: string }[] = [
  { id: '', label: 'auto', title: 'Variable size: \\left … \\right (adapts to the content)' },
  { id: 'none', label: 'plain', title: 'Plain symbols (no scaling)' },
  { id: 'big', label: 'big', title: '\\bigl … \\bigr' },
  { id: 'Big', label: 'Big', title: '\\Bigl … \\Bigr' },
  { id: 'bigg', label: 'bigg', title: '\\biggl … \\biggr' },
  { id: 'Bigg', label: 'Bigg', title: '\\Biggl … \\Biggr' },
];

export interface DelimChoice { pair: DelimPair; size: string }

function delimPreview(pair: DelimPair, size: string): string {
  const lcmd = size === '' ? '\\left' : size === 'none' ? '' : `\\${size}l`;
  const rcmd = size === '' ? '\\right' : size === 'none' ? '' : `\\${size}r`;
  const sep = (d: string) => (/^\\[A-Za-z]+$/.test(d) ? d + ' ' : d);
  return formulaHtml(lcmd + sep(pair.left) + '\\square' + rcmd + sep(pair.right)) ?? pair.label;
}

/** The delimiter palette: pairs × sizes (LyX's "braces of varying sizes"). */
export function DelimPalette({ onPick, onDialog, close }: { onPick: (c: DelimChoice) => void; onDialog?: () => void; close: () => void }) {
  const cells = useMemo(() => DELIM_PAIRS.map(p => DELIM_SIZES.map(s => delimPreview(p, s.id))), []);
  return (
    <div class="tb-delims" onMouseDown={e => e.preventDefault()}>
      <table>
        <thead><tr><th /> {DELIM_SIZES.map(s => <th key={s.id} title={s.title}>{s.label}</th>)}</tr></thead>
        <tbody>
          {DELIM_PAIRS.map((p, i) => (
            <tr key={p.label}>
              <th title={p.title}>{p.label}</th>
              {DELIM_SIZES.map((s, j) => (
                <td key={s.id}><button type="button" class="tb-delim" title={`${p.title}, ${s.title}`} data-delim={`${p.left.replace(/^\\/, '')}|${s.id || 'auto'}`} onClick={() => { close(); onPick({ pair: p, size: s.id }); }} dangerouslySetInnerHTML={{ __html: cells[i][j] }} /></td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div class="tb-delims-foot">
        <span>Selected text is placed between the delimiters.</span>
        {onDialog && <button type="button" class="small-btn" onClick={() => { close(); onDialog(); }}>Mixed pairs / one-sided…</button>}
      </div>
    </div>
  );
}

/** LaTeX for a delimiter choice as LyX writes it; `#0` marks where the cursor (or the selection) goes. */
export function delimLatex(c: DelimChoice): string {
  const { pair, size } = c;
  if (size === '') return `\\left${pair.left} #0 \\right${pair.right}`;
  if (size === 'none') return `${pair.left} #0 ${pair.right}`;
  return `\\${size}l${pair.left} #0 \\${size}r${pair.right}`;
}

/* ------------------------------------------------------------------ math panels */

/**
 * LyX's math panel palettes (Greek, arrows, relations, …) as toolbar palettes. The ~830 symbol
 * previews are rendered when a palette first opens (`html` is a getter; mathPreview caches), not
 * when the toolbar is built — with MathJax, drawing them all up front held every page load ~0.75 s.
 */
export function mathPanelPalettes(insert: (item: PanelItem) => void): { id: string; title: string; palette: Palette }[] {
  return MATH_PANELS.map(p => ({
    id: p.id, title: p.title,
    palette: {
      title: p.title,
      list: ['functions', 'space', 'style', 'frac-square', 'font', 'sqrt-square'].includes(p.id),
      cols: p.id === 'functions' ? 6 : 8,
      items: p.items.map(it => ({ label: it.label, title: it.latex, get html() { return mathPreview(it.latex) ?? undefined; }, action: () => insert(it) })),
    },
  }));
}

/* ------------------------------------------------------------------ table size picker */

export function TableSizePicker({ onPick, close, max = 10 }: { onPick: (rows: number, cols: number) => void; close: () => void; max?: number }) {
  const [hover, setHover] = useState<[number, number]>([2, 3]);
  const cells: ComponentChildren[] = [];
  for (let r = 1; r <= max; r++) for (let c = 1; c <= max; c++) cells.push(
    <span key={`${r}-${c}`} class={'tb-grid-cell' + (r <= hover[0] && c <= hover[1] ? ' on' : '')} onMouseEnter={() => setHover([r, c])} onClick={() => { close(); onPick(r, c); }} />,
  );
  return (
    <div class="tb-tablepick" onMouseDown={e => e.preventDefault()}>
      <div class="tb-grid" style={{ gridTemplateColumns: `repeat(${max}, 14px)` }}>{cells}</div>
      <div class="tb-grid-label">{hover[0]} × {hover[1]} table</div>
    </div>
  );
}

/** a column width kind, as tablecommands.ts ColumnWidthKind has it */
export type ColumnWidthChoice = 'natural' | 'variable' | 'fixed';
/** the whole table's widths (Word's AutoFit), as the palette and the menus name them */
export const TABLE_WIDTHS: [ColumnWidthChoice, string, string][] = [
  ['natural', 'Fit to contents', 'every column as wide as its text, no wrapping'],
  ['variable', 'Fit to the page width', 'the columns share the text width, the text wraps'],
  ['fixed', 'Fixed column widths', 'each column keeps the width it has now (fitted to the page), the text wraps in it'],
];

/**
 * Popup of the table toolbar's column width button: the three ways LaTeX makes a column as wide as
 * it is — natural l / c / r (never wraps), variable X (wraps; the X columns share what the others
 * leave of the table width, as tabularx sets them) and fixed p{…} (wraps at the width typed). `kind`
 * is the cursor column's ('special': its own LaTeX spec decides; null: the cursor is in no table); in
 * a multi-column cell the width is the cell's own, which cannot be an X column. In a table typed as a
 * formula (a matrix) nothing can wrap: `onConvert` makes it a table.
 */
/**
 * The table toolbar's Column width palette: the cursor's column (or the selected ones) natural, X or
 * p{…}; and `table`, the whole table at once (Word's AutoFit): every column natural, X, or fixed at
 * the width it has now — `kind` is how its columns are now ('mixed' when they differ).
 */
export function ColumnWidthPicker({ kind, width, multicolumn, valid, onPick, onConvert, table, close }: { kind: string | null; width: string; multicolumn: boolean; valid: (w: string) => boolean; onPick: (kind: ColumnWidthChoice, width?: string) => void; onConvert?: () => void; table?: { kind: string | null; onPick: (kind: ColumnWidthChoice) => void }; close: () => void }) {
  const [w, setW] = useState(width || '5cm');
  const pick = (k: ColumnWidthChoice, wd?: string) => { close(); onPick(k, wd); };
  const special = kind === 'special' || kind === null;
  const ok = valid(w);
  return (
    <div class="tb-colwidth" data-colwidth-palette>
      <button type="button" class={'tb-cw' + (kind === 'natural' ? ' active' : '')} data-colwidth="natural" disabled={special} onMouseDown={e => e.preventDefault()} onClick={() => pick('natural')}>
        <code>l c r</code><span><b>Natural</b> — as wide as its text, never wraps</span>
      </button>
      <button type="button" class={'tb-cw' + (kind === 'variable' ? ' active' : '')} data-colwidth="variable" disabled={special || multicolumn} onMouseDown={e => e.preventDefault()} onClick={() => pick('variable')}
        title={multicolumn ? 'A multi-column cell cannot be an X column: give it a fixed width' : 'tabularx: the X columns share what the other columns leave of the table width (Table settings ▸ Table width; the text width when none is set)'}>
        <code>X</code><span><b>Wrap to fill the table</b> — the wrapping columns share the table width</span>
      </button>
      <form class={'tb-cw' + (kind === 'fixed' ? ' active' : '')} data-colwidth="fixed" onSubmit={e => { e.preventDefault(); if (ok && !special) pick('fixed', w); }}>
        <code>p{'{…}'}</code><span><b>Wrap at</b></span>
        <input type="text" value={w} size={10} class={ok ? '' : 'invalid'} disabled={special} spellcheck={false} title="A LaTeX length: 5cm, 1.5in, 30% (of the text width), 0.4\linewidth"
          onMouseDown={e => e.stopPropagation()} onInput={e => setW((e.target as HTMLInputElement).value)} />
        <button type="submit" class="small-btn" disabled={!ok || special} onMouseDown={e => e.preventDefault()}>Set</button>
      </form>
      <div class="tb-cw-note" data-colwidth-note>{kind === null
        ? (onConvert ? 'This table is a formula (a matrix): LaTeX sets formulas on one line, so its cells cannot wrap. As a table they can.' : 'Put the cursor in a table: the width is set for its column.')
        : special ? 'This column has its own LaTeX column spec (Table settings), which decides its width.' : multicolumn ? 'In a multi-column cell: the width of this cell.' : 'For the cursor’s column, or every selected column.'}</div>
      {kind === null && onConvert && <button type="button" class="small-btn tb-cw-convert" data-colwidth="convert" onMouseDown={e => e.preventDefault()} onClick={() => { close(); onConvert(); }}>Convert the formula to a table</button>}
      {table && table.kind !== null && <>
        <div class="tb-cw-head">Whole table</div>
        {TABLE_WIDTHS.map(([k, name, what]) => (
          <button key={k} type="button" class={'tb-cw' + (table.kind === k ? ' active' : '')} data-tablewidth={k} onMouseDown={e => e.preventDefault()} onClick={() => { close(); table.onPick(k); }}>
            <code>{k === 'natural' ? '↔' : k === 'variable' ? '⇤⇥' : '▥'}</code><span><b>{name}</b> — {what}</span>
          </button>
        ))}
      </>}
    </div>
  );
}

/* ------------------------------------------------------------------ components */

function PaletteButton({ b }: { b: ToolButton }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', h); document.addEventListener('keydown', k);
    return () => { document.removeEventListener('mousedown', h); document.removeEventListener('keydown', k); };
  }, [open]);
  // the popup fixed to the window under its button (popup.ts: a toolbar that scrolls sideways or clips does not cut it off)
  useLayoutEffect(() => {
    const el = popRef.current, btn = ref.current;
    if (open && el && btn) pinUnder(el, btn);
  }, [open]);
  const p = b.palette!;
  const close = () => setOpen(false);
  const preset = !!b.paletteWhenActive;
  // only while open: an item's `html` may be rendered on first access (mathPanelPalettes)
  const withSyms = open && !!p.items?.some(it => it.html);
  const onClick = (e: MouseEvent) => {
    // (the second click on a selected pen / colour opens its settings: counted apart from picking it, which
    // the usage report's bursts could not tell from three swatches picked in a row — all are dk-ink-c#)
    recordUsage('toolbar', preset && b.active ? `${b.id} ▸ settings` : b.id);
    if (!open) tipFor(b, e.currentTarget);
    if (preset && !b.active) { b.action?.(); return; }   // select first; a second click edits
    setOpen(o => !o);
  };
  return (
    <span ref={ref} class={'tb-pal' + (open ? ' open' : '')}>
      <button type="button" class={'tb-btn' + (preset ? '' : ' has-pal') + (b.active ? ' active' : '') + (b.kind === 'math' ? ' math' : '')} title={b.title} disabled={b.disabled} data-tb={b.id}
        onMouseDown={e => e.preventDefault()} onClick={onClick}>
        {btnIcon(b)}
        {!preset && <span class="tb-caret">▾</span>}
      </button>
      {open && (
        <div ref={popRef} class={'tb-popup' + (p.list ? ' list' : '')} role="menu" data-palette={b.id}>
          <div class="tb-popup-title">{p.title}</div>
          {p.render ? p.render(close) : (
            <div class="tb-popup-grid" style={p.list ? undefined : { gridTemplateColumns: `repeat(${p.cols ?? 8}, minmax(30px, auto))` }}>
              {p.items!.map((it, i) => (
                <button key={i} type="button" class={'tb-pal-item' + (it.active ? ' active' : '')} title={it.title ?? it.label} onMouseDown={e => e.preventDefault()} onClick={() => { close(); recordUsage('toolbar', `${b.id} ▸ ${it.label}`); tipFor({ title: it.title ?? it.label }, ref.current); it.action(); }}>
                  {/* a list shows the label anyway: its symbol column only where the palette has symbols (empty when MathJax could not render one) */}
                  {it.html ? <span class="tb-pal-sym" dangerouslySetInnerHTML={{ __html: it.html }} /> : !p.list ? <span class="tb-pal-sym text">{it.label}</span> : withSyms && <span class="tb-pal-sym" />}
                  {p.list && <span class="tb-pal-label">{it.label}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </span>
  );
}

/**
 * The paragraph style control: the style at the cursor; a click opens the list with a search field
 * (Google Docs' style menu). Unlike a native <select>, typing a letter or an arrow key never changes
 * the paragraph — the arrows move the highlight, Enter or a click applies, Escape gives the keyboard
 * back to where it was. Classic shows LyX's names, Modern plain ones (stylenames.ts).
 */
/** the paragraph styles a text style (app/TextStyles.tsx) can be set for */
const STYLABLE = new Set(['Title', 'Section', 'Section*', 'Subsection', 'Subsection*', 'Subsubsection', 'Subsubsection*', 'Paragraph', 'Paragraph*', 'Standard', 'Quote', 'Quotation']);

function StylePicker({ layouts, layout, onLayout, onEditStyle }: { layouts: LayoutInfo[]; layout?: string; onLayout?: (name: string) => void; onEditStyle?: (name: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const ref = useRef<HTMLSpanElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLElement | null>(null);
  const mode = document.documentElement.dataset.ui === 'modern' ? 'modern' : 'classic';
  const all = layouts.map(l => l.name);
  if (layout && !all.includes(layout)) all.unshift(layout);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = words.length ? all.filter(n => { const t = styleSearchText(n, mode); return words.every(w => t.includes(w)); }) : all;
  const info = (n: string) => layouts.find(l => l.name === n);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) back.current?.focus?.();
  };
  const pick = (n: string) => {
    setOpen(false);
    recordUsage('toolbar', `layout ▸ ${n}`);
    onLayout?.(n);
  };
  const toggle = () => {
    if (open) { close(true); return; }
    back.current = document.activeElement as HTMLElement | null;
    setQ('');
    setHi(Math.max(0, all.indexOf(layout ?? '')));
    setOpen(true);
  };
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { const t = e.target as Node; if (!ref.current?.contains(t) && !popRef.current?.contains(t)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);
  useLayoutEffect(() => {
    const el = popRef.current, btn = ref.current;
    if (open && el && btn) { pinUnder(el, btn); el.querySelector<HTMLInputElement>('input')?.focus(); }
  }, [open]);
  // the highlighted row stays in view while the arrows move it
  useLayoutEffect(() => { listRef.current?.querySelector<HTMLElement>('.hi')?.scrollIntoView?.({ block: 'nearest' }); }, [hi, open, q]);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (shown.length) setHi(h => (Math.min(h, shown.length - 1) + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const n = shown[Math.min(hi, shown.length - 1)];
      if (n) pick(n);
    } else if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      close(true);
    } else if (e.key === 'Tab') close(false);
  };
  const label = layout ? styleLabel(layout, mode) : '';
  return (
    <span ref={ref} class={'tb-style' + (open ? ' open' : '')}>
      <button type="button" class="tb-style-btn" data-style-picker={layout ?? ''} title={`Paragraph style${mode === 'modern' ? '' : ' (layout)'}: ${label} — click to choose (Alt+P …)`} aria-haspopup="listbox" aria-expanded={open}
        onMouseDown={e => e.preventDefault()} onClick={toggle}>
        <span class="tb-style-name">{label}</span><span class="tb-caret">▾</span>
      </button>
      {/* in <body>: a toolbar's stacking context kept it under the tour's card that points at it */}
      {open && createPortal(
        <div ref={popRef} class="tb-popup tb-style-pop" data-style-list>
          <input type="text" class="tb-style-search" value={q} placeholder="Search styles" spellcheck={false} aria-label="Search paragraph styles" data-style-search
            onInput={e => { setQ((e.target as HTMLInputElement).value); setHi(0); }} onKeyDown={onKey} />
          <div ref={listRef} class="tb-style-list" role="listbox">
            {shown.map((n, i) => {
              const l = info(n), lvl = l?.tocLevel;
              const plain = styleLabel(n, mode);
              return (
                <button key={n} type="button" role="option" aria-selected={n === layout} data-style={n}
                  class={'tb-style-item' + (n === layout ? ' current' : '') + (i === Math.min(hi, shown.length - 1) ? ' hi' : '')}
                  style={lvl !== undefined && lvl >= -1 && lvl <= 3 ? { fontWeight: 600, fontSize: lvl <= 1 ? '1.2em' : lvl === 2 ? '1.1em' : '1.03em' } : undefined}
                  onMouseDown={e => e.preventDefault()} onMouseMove={() => { if (hi !== i) setHi(i); }} onClick={() => pick(n)}>
                  {plain}{plain !== n && words.length > 0 && <span class="tb-style-alt">{n}</span>}
                  {onEditStyle && STYLABLE.has(n) && (
                    <span class="tb-style-edit" role="button" title={`Change how “${plain}” looks (font, size, colour, spacing…)`} data-style-edit={n}
                      onMouseDown={e => { e.preventDefault(); e.stopPropagation(); }} onClick={e => { e.stopPropagation(); setOpen(false); onEditStyle(n); }}>✎</span>
                  )}
                </button>
              );
            })}
            {!shown.length && <div class="tb-style-none">No style matches “{q}”</div>}
          </div>
          {onEditStyle && (
            <button type="button" class="tb-style-more" data-text-styles-open onMouseDown={e => e.preventDefault()}
              onClick={() => { setOpen(false); onEditStyle(layout && STYLABLE.has(layout) ? layout : 'Standard'); }}>Text styles — fonts, sizes, colours…</button>
          )}
        </div>, document.body)}
    </span>
  );
}

export function Toolbar({ id, layouts, layout, onLayout, onEditStyle, groups: allGroups, label, layoutsAt = 0, collapse }: ToolbarProps) {
  const ref = useRef<HTMLDivElement>(null);
  // how many of collapse.order are folded into the more button: start over whenever the room changes,
  // then fold one group after the other until the row fits (layout effects: before the row is painted)
  const [folded, setFolded] = useState(0);
  const [room, setRoom] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!collapse || !el) return;
    const ro = new ResizeObserver(() => setRoom(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [!!collapse]);
  // (a reset must render before the next fold: setting 0 and then +1 in one go would land on the
  // old count, which renders nothing, and the folding would stop with the row still too wide)
  const resetting = useRef(false);
  useLayoutEffect(() => { resetting.current = true; setFolded(0); }, [room, allGroups.length]);
  // (measured when what decides the row's width changed — the room, the buttons, the style's name in the
  // picker, a fold — not after every render: the workspace renders at every keystroke and caret move, and
  // reading the row's width there made the browser lay out the page in the middle of each one)
  const buttons = allGroups.reduce((n, g) => n + g.length, 0);
  useLayoutEffect(() => {
    if (resetting.current) { if (folded !== 0) return; resetting.current = false; }
    const el = ref.current;
    if (collapse && el && el.scrollWidth > el.clientWidth + 1 && folded < collapse.order.length) setFolded(f => f + 1);
  }, [folded, room, buttons, layout]);
  let groups = allGroups;
  if (collapse && folded) {
    const out = new Set(collapse.order.slice(0, folded).map(key => allGroups.findIndex(g => g.some(b => b.id === key))).filter(i => i >= 0));
    const moved = allGroups.filter((_, i) => out.has(i)).flat().filter(b => b.action && !b.widget);
    groups = allGroups.filter((_, i) => !out.has(i)).map(g => g.map(b => (b.id === collapse.more && b.palette ? {
      ...b, palette: { ...b.palette, items: [...moved.map(m => ({ label: m.title.replace(/\s*\(.*\)\s*$/, ''), title: m.title, html: MODERN_ICONS[m.id] ? iconSvg(MODERN_ICONS[m.id]) : undefined, action: m.action!, active: m.active })), ...(b.palette.items ?? [])] },
    } : b)));
  }
  const select = layouts && <StylePicker layouts={layouts} layout={layout} onLayout={onLayout} onEditStyle={onEditStyle} />;
  return (
    <div ref={ref} class={'toolbar toolbar-' + id} data-toolbar={id} data-folded={collapse ? folded : undefined} onMouseDown={e => { const t = e.target as HTMLInputElement; if (t.tagName !== 'SELECT' && t.tagName !== 'INPUT') e.preventDefault(); }}>
      {label && <span class="tb-label">{label}</span>}
      {layoutsAt === 0 && select}
      {groups.map((g, gi) => (
        <span key={gi} style="display:contents">
          {gi > 0 && gi === layoutsAt && select && <><span class="tb-sep" />{select}</>}
          {(gi > 0 || layouts || label) && <span class="tb-sep" />}
          {g.map(b => b.widget ? <span key={b.id} class="tb-widget" data-tb={b.id} title={b.title}>{b.widget()}</span> : b.palette ? <PaletteButton key={b.id} b={b} /> : (
            <button key={b.id} type="button" class={'tb-btn' + (b.active ? ' active' : '') + (b.kind === 'math' ? ' math' : '')} title={b.title} disabled={b.disabled} data-tb={b.id} onClick={e => { recordUsage('toolbar', b.id); tipFor(b, e.currentTarget); b.action?.(); }}>{btnIcon(b)}</button>
          ))}
        </span>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- text colour palette */

/** LyX's named text colours (what `\color` / `\textcolor{…}` accept) with the swatch shown for each. */
export const NAMED_COLORS: [string, string][] = [
  ['black', '#000'], ['darkgray', '#444'], ['gray', '#888'], ['lightgray', '#bbb'], ['white', '#fff'],
  ['red', '#d00'], ['orange', '#e80'], ['yellow', '#aa0'], ['lime', '#5c0'], ['green', '#080'],
  ['olive', '#880'], ['teal', '#088'], ['cyan', '#0aa'], ['blue', '#00d'], ['violet', '#80f'],
  ['purple', '#808'], ['magenta', '#c0c'], ['pink', '#e6a'], ['brown', '#840'],
];
const swatchOf = (c: string | null): string | null => (c ? (c.startsWith('#') ? c : NAMED_COLORS.find(([n]) => n === c)?.[1] ?? null) : null);

/** The toolbar icon: an "A" over a bar in the current colour (outlined when no colour is set). */
export function colorIcon(current: string | null): string {
  const sw = swatchOf(current);
  return `<svg viewBox="0 0 16 16"><text x="3" y="11" font-size="12" font-family="serif">A</text>${sw ? `<rect x="2" y="12.5" width="12" height="2.5" fill="${sw}"/>` : '<rect x="2" y="12.5" width="12" height="2.5" fill="none" stroke="currentColor" stroke-width="0.8"/>'}</svg>`;
}

/** Popup: LyX's named colours as swatches, "default" and a native colour picker (custom colours are written as \textcolor[HTML]{…}). */
export function ColorPalette({ current, onPick, close }: { current: string | null; onPick: (color: string | null) => void; close: () => void }) {
  const [custom, setCustom] = useState(current && current.startsWith('#') ? current : '#ff8800');
  const pick = (c: string | null) => { close(); onPick(c); };
  return (
    <div class="tb-colors" data-color-palette>
      <div class="tb-color-grid">
        {NAMED_COLORS.map(([name, css]) => (
          <button key={name} type="button" class={'tb-swatch' + (current === name ? ' active' : '')} style={{ background: css }} title={name} data-color={name} onMouseDown={e => e.preventDefault()} onClick={() => pick(name)} />
        ))}
        <label class={'tb-swatch custom' + (current && current.startsWith('#') ? ' active' : '')} title="Custom colour…" style={{ background: custom }} data-color="custom">
          <input type="color" value={custom} data-color-custom onInput={e => setCustom((e.target as HTMLInputElement).value)} onChange={e => pick((e.target as HTMLInputElement).value)} />
        </label>
      </div>
      <div class="tb-colors-foot">
        <button type="button" class="small-btn" data-color="none" onMouseDown={e => e.preventDefault()} onClick={() => pick(null)}>Default colour</button>
        <span>{current ? current : 'no colour'}</span>
      </div>
    </div>
  );
}
