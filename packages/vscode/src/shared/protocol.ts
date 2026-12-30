/**
 * Messages between the extension host and the webviews (editor and PDF panel).
 * Everything REST-shaped goes over the local HTTP bridge instead (the client's `api` module,
 * pointed at it via OVERLYX_API_BASE); postMessage carries only document sync and UI signals.
 */

import type { DocumentModel, SyncTag } from './documentModel';
import type { AgentSelection } from './agentSelection';

/** ProseMirror JSON document (nodes of the editor schema). */
export type PmDoc = { type: string; [k: string]: unknown };

/** the theme switch's theme: VS Code's (Default), Light or Dark */
export type ThemeChoice = 'system' | 'light' | 'dark';
/**
 * The theme switch's choices, shared by the webviews through the host (host/appearance.ts): the
 * theme, smart invert of the pages and their figures, the dark theme's text tone (client prefs.ts).
 * A message carries what changed.
 */
export interface Appearance { theme?: ThemeChoice; darkPages?: boolean; darkLayouts?: boolean; invertFigures?: boolean; darkTone?: 'white' | 'sepia' | 'gray' }

export interface OutlineEntry { pos: number; level: number; text: string; layout: string; num?: string }

/** host → editor webview */
export type HostToEditor =
  | { type: 'relatedInit'; id: string; pmDoc: PmDoc; headerLines: string[]; meta: import('@client/api').DocMeta; ack: SyncTag | null; ackForm?: DocumentModel | null }
  | { type: 'relatedExternalUpdate'; id: string; pmDoc: PmDoc; headerLines: string[]; ack: SyncTag | null; ackForm?: DocumentModel | null }
  | { type: 'metadataChanged' }
  | { type: 'relatedError'; id: string; error: string }
  | { type: 'init'; docId: string; base: string; pmDoc: PmDoc; headerLines: string[]; fragment: boolean; dark: boolean; ack: SyncTag | null; ackForm?: DocumentModel | null;
      /** who edits here (host/newDocument.ts authorName): the name of their tracked changes and comments */
      author?: string }
  /**
   * The file's content as the host now has it — changed outside the editor (git, another editor,
   * VS Code undo), or re-read after one of the editor's own updates was written. `ack` names the
   * last editor update it reflects, so the editor merges it against the right base (documentModel.ts);
   * `ackForm` is that update as the file holds it, when that differs (SyncLedger.baseFor).
   */
  | { type: 'externalUpdate'; pmDoc: PmDoc; headerLines: string[]; ack: SyncTag | null; ackForm?: DocumentModel | null }
  /** move the cursor to a document position (outline click) */
  | { type: 'goto'; pos: number }
  | { type: 'navigate'; label?: string; heading?: number; /** lines (1-based) of the file: a link to them (host/lineLinks.ts) */ line?: number; endLine?: number;
      /** opened by a click-jump in the editor of `id`: this one shows "↩ Back" to it (client app/jumpback.ts) */
      back?: { id: string; what: string };
      /** that Back was clicked: show the place the jump left from */
      returning?: boolean }
  /** run a UI command (keybindings / menus contributed on the VS Code side) */
  | { type: 'command'; name: 'toggleMargin' | 'toggleCombined' | 'find' | 'syncToPdf' | 'buildPdf' | 'toggleTracking' | 'undo' | 'redo' }
  /** SyncTeX inverse search: a line (1-based) of the LaTeX as built — locate it and move the cursor */
  | { type: 'inverseSync'; line: number }
  /** a PDF build of this document finished (a layout document fetches the check of its text boxes) */
  | { type: 'built' }
  | { type: 'theme'; dark: boolean }
  | { type: 'appearance'; appearance: Appearance }
  /**
   * The folder is synced with a project on `origin` (host/sync.ts): links name the editor's documents
   * there — a document id `<local>/<rel>` is `<dir>/<rel>` in `project`. Null: not synced, no links.
   */
  | { type: 'webLink'; web: { origin: string; project: string; dir: string; local: string } | null };

/** editor webview → host */
export type EditorToHost =
  | { type: 'hostCommand'; name: 'openSource' | 'openFile' | 'newFile' | 'closeTab' | 'outline' | 'back' | 'forward' | 'theme' | 'timeline' | 'scm'; id: string }
  | { type: 'loadRelated'; id: string }
  | { type: 'updateRelated'; id: string; pmDoc: PmDoc; headerLines: string[]; base: DocumentModel; sync: SyncTag }
  | { type: 'ready' }
  /** the document changed in the editor: full ProseMirror doc + header lines (debounced), numbered by `sync` */
  | { type: 'update'; pmDoc: PmDoc; headerLines: string[]; base: DocumentModel; sync: SyncTag }
  | { type: 'outline'; items: OutlineEntry[] }
  | { type: 'selection'; pos: number }
  /** what is selected in document `id` (this one, or one shown with it), for the agents on this computer */
  | { type: 'agentSelection'; id: string; sel: AgentSelection }
  | { type: 'notify'; text: string; kind?: 'info' | 'error'; stack?: string }
  /** flush pending edits and save the TextDocument (Ctrl+S inside the editor) */
  | { type: 'save' }
  /** start a PDF build (and open the PDF panel) / cancel it / just open the panel */
  | { type: 'build'; open: boolean }
  | { type: 'cancelBuild' }
  | { type: 'openPdfPanel' }
  /** open another document of the project (child document, label in another file) */
  | { type: 'openDoc'; id: string; goto?: string; heading?: number; beside?: boolean; /** followed by a click-jump: what was clicked */ jump?: string }
  /** "↩ Back" in a file opened by a click-jump: to the editor the jump left from */
  | { type: 'jumpBack'; id: string }
  /** "Open in browser": this address on the synced project's server (the host checks the server) */
  | { type: 'openOnWeb'; url: string }
  /** SyncTeX forward search result: show this box in the PDF panel */
  | { type: 'syncTarget'; target: { page: number; x: number; y: number; w?: number; h?: number; seq: number } }
  | { type: 'appearance'; appearance: Appearance };

/** host → PDF webview */
export type HostToPdf =
  | { type: 'init'; docId: string; base: string; dark: boolean }
  | { type: 'pdfFile'; url: string }
  | { type: 'syncTarget'; target: { page: number; x: number; y: number; w?: number; h?: number; seq: number } }
  | { type: 'theme'; dark: boolean }
  | { type: 'appearance'; appearance: Appearance };

/** PDF webview → host */
export type PdfToHost =
  | { type: 'ready' }
  | { type: 'refreshPdf' }
  | { type: 'savePdfCopy' }
  /** double-click in the PDF: inverse search at this point (PDF points from the page's top-left) */
  | { type: 'inverse'; page: number; x: number; y: number }
  /** a link in the PDF to a file of the project (relative to the document): open it */
  | { type: 'openDoc'; id: string }
  | { type: 'notify'; text: string; kind?: 'info' | 'error'; stack?: string }
  | { type: 'appearance'; appearance: Appearance };
