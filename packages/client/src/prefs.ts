/**
 * Editor preferences (Tools ▸ Preferences…; the toggles also sit in the Tools menu and are
 * therefore searchable from the command palette). Stored in localStorage `ol.prefs`; in the web app
 * they follow the account to every device (app/accountprefs.ts), except DEVICE_PREF_KEYS.
 *
 * They are the User scope of Settings: the open project's settings (Settings ▸ Project,
 * app/projectsettings.ts) are laid over them for the keys a project may set (PROJECT_PREF_KEYS), as
 * VS Code's workspace settings over its user settings. `getPrefs` is what applies; `getUserPrefs` the
 * person's own, which `setPref` changes.
 *
 * ⌘J and the pen's reading are on by default (27 Dec 2026, the owner; off before): they send text to a model
 * through the server, which the privacy notice says (server privacy.ts — keep the two in step). A
 * switch somebody has stored as off stays off. Autocomplete is off, and runs
 * only on the account's own API key (editor/ai/servermodel.ts completionModel). Without a key on the server ⌘J and the pen do nothing (Tools ▸
 * AI says so), guests have none, and nothing of an encrypted project is sent (e2e/localapi.ts).
 */
import type { ScreenStyles } from '@overlyx/core';

export interface Prefs {
  /** spell checking on the text (red underlines) */
  spellcheck: boolean;
  /** OverLyX's own checker (Hunspell in a worker, LaTeX-aware, suggestions in the menu) or the browser's */
  spellEngine: 'overlyx' | 'browser';
  /** minor typos are corrected as you finish a word (dictionary-based, never in math; Backspace reverts) */
  autoCorrect: boolean;
  /** the ✦ button on the toolbar (switches autocomplete on and off) */
  aiButton: boolean;
  /** ⌘J / Ctrl+J: rewrite the selection with an instruction */
  aiRewrite: boolean;
  /** ghost-text continuation after a pause while typing text */
  aiCompleteText: boolean;
  /** the same inside formulas */
  aiCompleteMath: boolean;
  /** pause before a completion is requested (ms) */
  aiCompleteDelay: number;
  /**
   * Smart invert, the dark theme's pages (app/darkpages.ts): the content of a document's page and of a
   * PDF shown light on dark, colours keeping their hue; off, every page keeps its own colours (white
   * paper in the dark interface). The theme switch's menu.
   */
  darkPages: boolean;
  /**
   * …and of what is laid out to be looked at — slides, posters, web pages, layout documents' pages.
   * Off by default: a design is made of its colours, and slides that look different from one day to
   * the next (the theme followed the system into the evening) irritate; text reads the same either way.
   */
  darkLayouts: boolean;
  /** with darkPages / darkLayouts, figures too: plots and diagrams on a white base turn light on dark with the page, photographs keep their colours (editor/figureinvert.ts) */
  invertFigures: boolean;
  /** the models of ⌘J (an OpenRouter id on the server's key or `provider:id`; '' = the server's default) and of autocomplete (`provider:id` on an own key; '' = none, it does not run) */
  aiModel: string;
  aiCompletionModel: string;
  /** the dark theme's text and formulas: white, or a sepia / grey tone like Apple Books' reading themes (right-click the sun/moon switch) */
  darkTone: 'white' | 'sepia' | 'gray';
  /**
   * Grade of Anodyne, the interface's font (and of documents set in it), in this browser: stems darker
   * (+) or lighter (−) at the same widths, so nothing moves — Settings ▸ Appearance. The dark theme
   * takes 25 off by itself (app/theme.ts): light text on dark looks heavier.
   */
  textGrade: number;
  /** anonymous usage statistics (usage.ts): which actions are taken and which go wrong — never content or identity */
  usageStats: boolean;
  /** opt-in content-free beta reliability diagnostics; also requires usageStats and no GPC */
  betaDiagnostics: boolean;
  /**
   * Build the PDF by itself after the document was saved (Overleaf's auto compile): never, while the
   * PDF pane is shown, or always (keeps a public PDF link current). Web client; a build is a
   * background job on the server either way.
   */
  autoBuild: 'off' | 'shown' | 'always';
  /** seconds to wait after the save before an automatic build starts (the save follows the last keystroke by 1.5 s) */
  autoBuildDelay: number;
  /**
   * the editor's text face (fonts/catalog.ts EDITOR_FACES; `gf:Family|axes|features`: a Google font),
   * or 'document' (the default) for the face closest to the open document's roman font. Anything else
   * is the person's own: Text styles ▸ Normal text in "My editor" (app/TextStyles.tsx), never the PDF's
   */
  editorFont: string;
  /** editorFont was set by the person (not the old default 'cm', see load) */
  editorFontChosen?: boolean;
  /**
   * Text styles for this editor only (core textstyles.ts: the "my editor" layer over the document's
   * and its LaTeX's): every document is drawn with them, the PDF never (app/TextStyles.tsx)
   */
  screenStyles: ScreenStyles;
  /** the editor's math font (fonts/catalog.ts MATH_FONTS), or 'match' for the one drawn for the text face */
  editorMathFont: string;
  /** a tip with the shortcut after an action was taken with the mouse a few times (shortcuttips.ts) */
  shortcutTips: boolean;
  /** the quick menu over selected words in a document (app/SelectionBar.tsx): font, size, bold / italic / underline, colour, link, comment */
  selectionBar: boolean;
  /**
   * OverLyX's math keyboard (editor/mathkbd) instead of the system keyboard while a formula has the
   * cursor: on touch screens until a hardware keyboard is used ('auto'), always, or never
   */
  mathKeyboard: 'auto' | 'on' | 'off';
  /** who puts spoken comments into words (deliverable/speechchoice.ts): Whisper, the browser's recognition, Gemini, or the first of them available */
  speechEngine: 'auto' | 'whisper' | 'device' | 'gemini';
  /** the math keyboard's pen: handwriting is read by an AI model (a picture of it goes through the server) */
  aiInk: boolean;
  /** autoCorrect was set by the person (not the old default, see load) */
  autoCorrectChosen?: boolean;
  /** resolved comment threads keep a small marker in the text (View ▸ Resolved comments in the text); off, they are only in the Comments panel */
  showResolvedComments: boolean;
  /** whiteboards (app/BoardEditor.tsx, its ⚙): what is drawn behind the board, a cell's size in board units, whether moved and new objects snap to it, the others' pointers shown */
  boardGrid: 'none' | 'dots' | 'squares' | 'lines';
  boardGridSize: number;
  boardSnap: boolean;
  boardPointers: boolean;
}

export const DEFAULT_PREFS: Prefs = { spellcheck: true, spellEngine: 'overlyx', autoCorrect: false, aiButton: false, aiRewrite: true, aiCompleteText: false, aiCompleteMath: false, aiCompleteDelay: 200, darkPages: true, darkLayouts: false, invertFigures: true, aiModel: '', aiCompletionModel: '', darkTone: 'white', textGrade: 0, usageStats: true, betaDiagnostics: false, autoBuild: 'shown', autoBuildDelay: 1, editorFont: 'document', editorMathFont: 'match', screenStyles: {}, shortcutTips: true, selectionBar: true, mathKeyboard: 'auto', aiInk: true, speechEngine: 'auto', showResolvedComments: false, boardGrid: 'dots', boardGridSize: 32, boardSnap: false, boardPointers: true };
/** delays that were the default in earlier builds: a stored one of these follows the current default */
const OLD_DEFAULT_DELAYS = new Set([600, 450]);
const STORAGE = 'ol.prefs';

function load(): Prefs {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE) ?? '{}');
    if (v && typeof v === 'object' && OLD_DEFAULT_DELAYS.has(v.aiCompleteDelay)) delete v.aiCompleteDelay;
    // 11 Oct 2026: autocorrect became opt-in — against the US dictionary it "fixed" British spellings
    // and scientific words as they were typed (normalised → normalized, invariance → invariable). A
    // stored `true` from the old default is dropped once; switching it on now marks the choice.
    if (v && typeof v === 'object' && !v.autoCorrectChosen) delete v.autoCorrect;
    // 11 Oct 2026: one smart-invert switch for every page — the PDF's dark pages (`darkPdf`, on by
    // default) and the slides' (`invertSlides`, off by default) became `darkPages`; a PDF switched
    // to its own colours keeps the pages in their own colours everywhere.
    // 5 Dec 2026: slides, posters and layout pages have their own switch again (`darkLayouts`, off
    // unless chosen — a design keeps its colours); the slides' old switch, switched on, was a choice.
    if (v && typeof v === 'object' && ('darkPdf' in v || 'invertSlides' in v)) {
      if (!('darkPages' in v)) v.darkPages = v.darkPdf !== false;
      if (v.invertSlides === true && !('darkLayouts' in v)) v.darkLayouts = true;
      delete v.darkPdf; delete v.invertSlides;
    }
    // 17 Oct 2026: the editor draws the document's own font unless the person chose another (Text
    // styles' "My editor" layer): Computer Modern, the old default, stored but never chosen, goes
    if (v && typeof v === 'object' && v.editorFont === 'cm' && !v.editorFontChosen) delete v.editorFont;
    if (v && typeof v === 'object' && (!v.screenStyles || typeof v.screenStyles !== 'object' || Array.isArray(v.screenStyles))) delete v.screenStyles;
    return v && typeof v === 'object' ? { ...DEFAULT_PREFS, ...v } : { ...DEFAULT_PREFS };
  } catch { return { ...DEFAULT_PREFS }; }
}

/**
 * Preferences that depend on the device, not the person — they stay in this browser (Settings ▸ This
 * device); all the others follow the account to every device (app/accountprefs.ts)
 */
export const DEVICE_PREF_KEYS = ['mathKeyboard', 'textGrade'] as const;

/** the preferences a project may set for everyone in it (core projectsettings.ts) */
export const PROJECT_PREF_KEYS = ['spellcheck', 'autoCorrect', 'autoBuild', 'autoBuildDelay', 'editorFont', 'editorMathFont'] as const;
export type ProjectPrefKey = typeof PROJECT_PREF_KEYS[number];

let user: Prefs = load();
/** the open project's settings over them */
let overlay: Partial<Pick<Prefs, ProjectPrefKey>> = {};
let prefs: Prefs = user;
const listeners = new Set<(p: Prefs) => void>();
const notify = () => { for (const l of listeners) { try { l(prefs); } catch { /* ignore */ } } };

/** the preferences that apply: this person's, with the open project's over them */
export function getPrefs(): Prefs { return prefs; }
/** this person's own (Settings ▸ User) */
export function getUserPrefs(): Prefs { return user; }
export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void {
  if (user[key] === value) return;
  user = { ...user, [key]: value, ...(key === 'autoCorrect' ? { autoCorrectChosen: true } : {}), ...(key === 'editorFont' ? { editorFontChosen: true } : {}) };
  try { localStorage.setItem(STORAGE, JSON.stringify(user)); } catch { /* ignore */ }
  prefs = { ...user, ...overlay };
  notify();
}
/** The account's values for some preferences (app/accountprefs.ts), taken as they are — never sent back as a change of this browser's. */
export function adoptUserPrefs(patch: Partial<Prefs>): void {
  const next = { ...user, ...patch };
  if ((Object.keys(patch) as (keyof Prefs)[]).every(k => JSON.stringify(user[k]) === JSON.stringify(next[k]))) return;
  user = next;
  try { localStorage.setItem(STORAGE, JSON.stringify(user)); } catch { /* ignore */ }
  prefs = { ...user, ...overlay };
  notify();
}
/** the open project's settings for the keys it may set (none: {}) */
export function setProjectPrefs(o: Partial<Pick<Prefs, ProjectPrefKey>>): void {
  const next: Partial<Pick<Prefs, ProjectPrefKey>> = {};
  for (const k of PROJECT_PREF_KEYS) if (o[k] !== undefined) (next as Record<string, unknown>)[k] = o[k];
  if (PROJECT_PREF_KEYS.every(k => next[k] === overlay[k])) return;
  overlay = next;
  prefs = { ...user, ...overlay };
  notify();
}
export function subscribePrefs(l: (p: Prefs) => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; }
