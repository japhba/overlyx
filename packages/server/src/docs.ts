/**
 * Document manager: keeps one Y.Doc per open .tex document, persists Yjs state in SQLite,
 * writes the .tex file back to disk (debounced) and reloads it when it changes externally
 * (git, another editor). Also manages named/automatic versions.
 *
 * The whole-document work — making the text of a save, parsing, merging an external change or an
 * agent's edit — is done by the document workers (docpool.ts) on their mirrors of the documents,
 * so that one document's work never stalls the server for everybody; this module keeps the CRDT,
 * the files and the database, and does every step that changes a document in order (`exclusive`).
 * Without workers (OVERLYX_DOC_WORKERS=0, the tests) the same work runs here, synchronously.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import chokidar, { type FSWatcher } from 'chokidar';
import * as encoding from 'lib0/encoding';
import { isProjectKey, splitDocId, itemText, type LyxDocument } from '@overlyx/core';
import { isMarkdownPath } from '@overlyx/core/md/index.ts';
import { isHtmlPath } from '@overlyx/core/html/deliverable.ts';
import { isArticleHtml, asArticleText } from '@overlyx/core/html/article.ts';
import { checkTexHealth, repairTex, type HealthIssue, type PreserveCache } from '@overlyx/core/tex/index.ts';
import { db, DOC_TABLES } from './db.ts';
import { buildDirPath } from './namespaces.ts';
import { config } from './config.ts';
import { listProjects, resolveProjectPath, projectDir, writeFileAtomic, type ProjectFile } from './projects.ts';
import { applyLyxDocument } from './ydiff.ts';
import { readTextFile, looksLikeDocument, parseDocumentText } from './texdoc.ts';
import { sha1, metaOf, lyxDocumentOf, renderDoc, renderModel, parseFor, mergeFileText, loadOverStored, type DocState, type DocMeta, type Rendered, type SourceSpan } from './docwork.ts';
import { DocWorkers, WorkerGone, MirrorLost, WorkerTimeout, type SyncEntry } from './docpool.ts';
import { documentMeta, type DocumentMeta } from './docmeta.ts';
import { applyTrackedSource, applyPlainSource, applySyncedSource, restoreSource, foldEdits, replaceInSource, type EditableDoc, type TrackedResult } from './docedit.ts';
import { convertModel1, model1Document } from './collabdoc.ts';
import { isModel2 } from '@overlyx/core/collab/model.ts';
import { mergeLyx, mergeApart, pmToLyxBody, writeParagraphs, type Paragraph } from '@overlyx/core';
import { mergeLines, mergeObjects, boardObjects } from './filemerge.ts';
import { recordNotice } from './docnotices.ts';

/**
 * OverLyX WebSocket extension (ws.ts' message types): the document's file was renamed or moved through
 * the app — its id now (JSON `{ to }`), sent to each of its editors just before the close (4001
 * "document moved"), so that they open it there (client editor.ts → App's onGone) instead of taking
 * it for deleted. Editors that do not know the message ignore it.
 */
export const MSG_MOVED = 9;
function movedMessage(to: string): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MSG_MOVED);
  encoding.writeVarString(enc, JSON.stringify({ to }));
  return encoding.toUint8Array(enc);
}

export type { SourceSpan, DocMeta };
export { readTextFile, looksLikeDocument };
/** @deprecated name kept for older call sites */
export const readLyxFile = readTextFile;

/** the document workers (docpool.ts) */
export const docWorkers = new DocWorkers(config.docWorkers);

export class OpenDoc implements DocState, EditableDoc {
  ydoc = new Y.Doc({ gc: true });
  awareness: awarenessProtocol.Awareness;
  conns = new Map<import('ws').WebSocket, Set<number>>();
  /** which account is behind each connection (to close them when access is revoked) */
  connUsers = new Map<import('ws').WebSocket, number>();
  fileHash = '';
  /** what the file contained when it was last read or written: the base for merging external changes */
  fileText: string | null = null;
  /** the base text's parse and writer output between saves (writing into fileText keeps its unchanged LaTeX) */
  preserveCache: PreserveCache = {};
  /** the file was deleted on disk (see DocManager.onExternalRemove): nothing is written until it is back */
  fileMissing = false;
  /** identifies this Yjs history; a fresh Y.Doc (after a restart with a changed file) gets a new one */
  epoch = crypto.randomBytes(8).toString('hex');
  private saveTimer: NodeJS.Timeout | null = null;
  private persistTimer: NodeJS.Timeout | null = null;
  private unloadTimer: NodeJS.Timeout | null = null;
  /** saves running or waiting for their turn */
  private saves = 0;
  dirty = false;
  lastAutoVersion = 0;
  /** the document has no preamble of its own (a child document / fragment) */
  isChild = false;
  /** what the .tex file on disk contains: state vector of the Y.Doc when it was last written / read */
  lastSavedSV: Uint8Array = Y.encodeStateVector(this.ydoc);
  lastSavedSnapshot: Uint8Array = Y.encodeSnapshot(Y.snapshot(this.ydoc));
  lastSavedAt = 0;
  /** notified after every successful save (the WebSocket layer tells the clients) */
  savedListeners = new Set<() => void>();
  /** accounts whose edits were written to the file since the last time somebody asked (git commits) */
  editors = new Set<number>();
  /** commands this document defined itself until an agent's edit renamed or removed them (docedit.ts: their struck-out uses would not compile) */
  retiredMacros = new Set<string>();
  /** counts the CRDT's updates: work done for one count is current as long as it stays */
  updateSeq = 0;
  /** the update count the last successful save started from */
  private savedSeq = -1;
  /** the update count of the state last persisted */
  private persistedSeq = -1;
  /** the document's mirror in a document worker: which worker (and its generation), the updates not sent there yet */
  wsync = { slot: -1, gen: -1, pending: [] as Uint8Array[] };
  /** text a worker made for exactly this state (`seq`) written into `base`: the next save writes it as it is */
  private prepared: { seq: number; base: string | null; r: Rendered } | null = null;
  /** the changes of the document (saves, merges, agents' edits) one after the other */
  private queue: Promise<unknown> = Promise.resolve();
  /** when the last save ended and how long it took (ms): a slow one makes the next wait longer */
  private lastSaveEnd = 0;
  private lastSaveCost = 0;
  /** dropped from memory: work still under way is discarded */
  disposed = false;

  constructor(public id: string, public project: string, public relPath: string, public absPath: string) {
    this.awareness = new awarenessProtocol.Awareness(this.ydoc);
    this.awareness.setLocalState(null);
  }

  /** updates are counted and go to the worker's mirror (trackUpdates) */
  private tracking = false;
  /**
   * From now on every update counts, and goes to the worker's mirror with the next request. Called
   * once the document is loaded: the state it was loaded with is the mirror's already, and without
   * a listener Yjs does not encode it again (a big document's takes a while).
   */
  trackUpdates(): void {
    this.tracking = true;
    this.ydoc.on('update', (u: Uint8Array) => {
      this.updateSeq++;
      if (this.wsync.slot >= 0 && docWorkers.enabled) this.wsync.pending.push(u);
    });
  }

  get meta(): Y.Map<string> { return this.ydoc.getMap<string>('meta'); }

  /** the whole-document work runs in a document worker (else here) */
  get usesWorker(): boolean { return docWorkers.enabled; }
  /** a save is running or waiting */
  get saving(): boolean { return this.saves > 0; }

  getMeta(): DocMeta { return metaOf(this.ydoc); }

  setMetaFrom(doc: LyxDocument): void {
    const m = this.meta;
    m.set('preamble', JSON.stringify(doc.preamble));
    m.set('format', JSON.stringify(doc.format));
    m.set('header', JSON.stringify(doc.header.lines));
    m.set('trailer', JSON.stringify(doc.trailer));
  }

  /** Current document as the document model (from the CRDT state). */
  toLyxDocument(): LyxDocument { return lyxDocumentOf(this.ydoc); }

  /**
   * Current document as .tex text (plus the sidecar files it owns, e.g. sketch SVGs, and the source
   * map), written into the file's text: the paragraphs, preamble and managed block nobody changed
   * keep their LaTeX as it is on disk. Here, on the main thread: renderAsync is the same in a worker.
   */
  protected render(): Rendered { return renderDoc(this, openDocs); }

  /** The same as render(), made by the document worker. */
  async renderAsync(): Promise<Rendered> {
    if (!this.usesWorker) return this.render();
    return await inWorker(this, 'render', { fileText: this.fileText, isChild: this.isChild }) as Rendered;
  }

  /** Current document as .tex text. */
  toText(): string { return this.render().text; }
  async textAsync(): Promise<string> { return (await this.renderAsync()).text; }

  /** Another version of this document (parsed, e.g. a merge result) as .tex text, written the way toText writes the current one. */
  textOf(doc: LyxDocument): string { return renderModel(this, doc, openDocs).text; }

  /** Current document as .tex text with its source map: the character range of every top-level paragraph (the source pane's cursor / scroll sync). */
  toTextMap(): { text: string; spans: SourceSpan[] } {
    const r = this.render();
    return { text: r.text, spans: r.spans };
  }
  async textMapAsync(): Promise<{ text: string; spans: SourceSpan[] }> {
    const r = await this.renderAsync();
    return { text: r.text, spans: r.spans };
  }

  /**
   * Write the document's sidecar files (sketch SVGs regenerated from the CRDT state). Only .svg
   * files inside the project are written, and only when their content actually changed — the
   * generator is deterministic, so an untouched drawing never dirties the git history.
   */
  private writeSidecars(files: Record<string, string>): void {
    const proj = projectDir(this.project);
    const dir = path.dirname(this.absPath);
    for (const [rel, content] of Object.entries(files)) {
      if (!rel.endsWith('.svg')) continue;
      try {
        const abs = path.resolve(dir, rel);
        if (!abs.startsWith(proj + path.sep)) continue;
        try { if (fs.readFileSync(abs, 'utf8') === content) continue; } catch { /* new file */ }
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content);
      } catch (e) { console.error(`[docs] ${this.id}: writing ${rel} failed:`, e); }
    }
  }

  /**
   * Structural health of the file as it stands on disk (or last read/written): whether an
   * external edit broke the OverLyX conventions the parser silently papers over otherwise.
   * `fileText === null` (never loaded) means nothing to check yet.
   */
  health(): HealthIssue[] {
    return this.fileText === null || isMarkdownPath(this.relPath) || isHtmlPath(this.relPath) ? [] : checkTexHealth(this.fileText, { isFragment: this.isChild });
  }

  /**
   * Snapshots the current file as a version, then loads `text` like any external change and writes
   * it to the file as it is (the reviewed text: a save writes into the file's text, so the repair
   * must be in the file, not only in the document).
   */
  private applyRepairedText(text: string, versionName: string): void {
    this.snapshot(versionName, this.fileText ?? '');
    this.absorbExternalChange(text);
    this.writeText(text);
    this.dirty = true;
    void this.saveToFile();
  }

  /**
   * Mends the mechanically-fixable issues (managed-block markers) in the file on disk.
   * Returns the remaining (non-mechanically-fixable) issues.
   */
  repair(): { fixed: HealthIssue['code'][]; remaining: HealthIssue[] } {
    const issues = this.health();
    const { text, fixed } = repairTex(this.fileText ?? '', issues);
    if (fixed.length) this.applyRepairedText(text, 'before repair');
    return { fixed, remaining: this.health() };
  }

  /**
   * Applies a fix proposed by "Escalate to AI" once the user has reviewed it in the merge editor.
   * `expectedOriginal` must match the file text the proposal was generated from — otherwise the
   * file changed underneath it (another save, another editor) and applying it blindly could
   * silently discard that change.
   */
  applyAiRepair(text: string, expectedOriginal: string): { ok: true; remaining: HealthIssue[] } | { ok: false; error: string } {
    if ((this.fileText ?? '') !== expectedOriginal) return { ok: false, error: 'The file changed since this repair was proposed — reload and try again.' };
    this.applyRepairedText(text, 'before AI repair');
    return { ok: true, remaining: this.health() };
  }
  /** @deprecated use toText() */
  toLyxText(): string { return this.toText(); }

  /** Parse .tex text in this document's context (project layouts, master settings for children). */
  parse(text: string): LyxDocument { return parseFor(this, text); }

  /**
   * Load a LyX document into the CRDT (initial load, external change, restore). Applied as a diff:
   * unchanged paragraphs keep their identity so that concurrent / offline edits in them survive.
   */
  loadFromLyx(doc: LyxDocument, origin: string): void {
    applyLyxDocument(this.ydoc, doc, origin);
    if (origin === 'file-load') this.markSaved();
  }

  /** An edit changed the document (docedit.ts): save it. */
  edited(): void {
    this.dirty = true;
    void this.saveToFile();
  }

  /** The file on disk now corresponds to the current state. */
  markSaved(): void {
    this.lastSavedSV = Y.encodeStateVector(this.ydoc);
    this.lastSavedSnapshot = Y.encodeSnapshot(Y.snapshot(this.ydoc));
    this.lastSavedAt = Date.now();
    for (const l of this.savedListeners) { try { l(); } catch { /* ignore */ } }
  }

  /** when the current debounce window started (0 = none): continuous typing must not starve the save */
  private saveWindowStart = 0;
  private persistWindowStart = 0;

  scheduleSave(): void {
    this.dirty = true;
    const now = Date.now();
    // Debounce, but with a maximum wait: while several users type continuously the debounce timer
    // would be reset on every keystroke and the file would never be written (nor the state persisted).
    if (!this.saveWindowStart) this.saveWindowStart = now;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    let saveDelay = Math.max(0, Math.min(config.saveDebounceMs, this.saveWindowStart + config.saveMaxWaitMs - now));
    // A document whose save takes long (a big one: seconds of a document worker's time) is saved at
    // most every other such period while people type in it, so that the worker has time for the
    // other documents it serves; a small one's saves take milliseconds and are not held back.
    saveDelay = Math.max(saveDelay, this.lastSaveEnd + Math.min(this.lastSaveCost, config.saveMaxWaitMs) - now);
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.saveWindowStart = 0; this.saveFromTimer(); }, saveDelay);
    if (!this.persistWindowStart) this.persistWindowStart = now;
    if (this.persistTimer) clearTimeout(this.persistTimer);
    const persistDelay = Math.max(0, Math.min(800, this.persistWindowStart + config.persistMaxWaitMs - now));
    this.persistTimer = setTimeout(() => { this.persistTimer = null; this.persistWindowStart = 0; void this.persistStateAsync(); }, persistDelay);
  }

  /** The debounced save: after the one under way (if any); none when nothing changed since the last one. */
  private saveFromTimer(): void {
    if (this.disposed) return;
    if (this.saving) { this.scheduleSave(); return; }
    if (this.usesWorker && this.savedSeq === this.updateSeq && !this.saveError) {
      // nothing changed since the last save (it wrote this very state): only look for a change on disk
      this.dirty = false;
      void this.exclusive(() => this.absorbLocked()).catch(e => console.error(`[docs] ${this.id}: merging the file's change failed:`, e));
      return;
    }
    void this.saveToFile();
  }

  persistState(): void {
    const state = Y.encodeStateAsUpdate(this.ydoc);
    this.persistedSeq = this.updateSeq;
    this.writeState(state, !this.dirty);
  }

  /** Persist a state made elsewhere (a worker built it): it must be the document's current one. */
  persistStateBytes(state: Uint8Array): void {
    this.persistedSeq = this.updateSeq;
    this.writeState(state, !this.dirty);
  }

  /** the hash of the file text last stored as `ydocs_saved.base` by this process (null: none) */
  private storedBase: string | null = null;

  /**
   * Store the state, and with it (one transaction) whether the file holds it (`saved`: nothing
   * changed since the last save or load). An unsaved state is stored with the file text it was
   * based on, once per file version: the next open keeps such a state and merges a file changed
   * meanwhile three-way against that text (DocManager.openCold, openHtmlCold, openBoardCold).
   */
  private writeState(state: Uint8Array, saved: boolean): void {
    const keepBase = !saved && this.fileText !== null;
    const newBase = keepBase && this.storedBase !== this.fileHash;
    db.transaction(() => {
      db.prepare('INSERT INTO ydocs (id, state, file_hash, updated_at, epoch) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state, file_hash=excluded.file_hash, updated_at=excluded.updated_at, epoch=excluded.epoch')
        .run(this.id, Buffer.from(state.buffer, state.byteOffset, state.byteLength), this.fileHash, Date.now(), this.epoch);
      if (keepBase && !newBase) db.prepare('INSERT INTO ydocs_saved (id, file_hash, saved) VALUES (?,?,0) ON CONFLICT(id) DO UPDATE SET file_hash=excluded.file_hash, saved=0').run(this.id, this.fileHash);
      else db.prepare('INSERT INTO ydocs_saved (id, file_hash, saved, base_hash, base) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET file_hash=excluded.file_hash, saved=excluded.saved, base_hash=excluded.base_hash, base=excluded.base')
        .run(this.id, this.fileHash, saved ? 1 : 0, newBase ? this.fileHash : null, newBase ? this.fileText : null);
    })();
    this.storedBase = keepBase ? this.fileHash : null;
  }

  /** persistState with the state encoded by the document worker (a big document's takes a while) */
  async persistStateAsync(): Promise<void> {
    if (this.disposed) return;
    if (!this.usesWorker) { this.persistState(); return; }
    const seq = this.updateSeq, saved = !this.dirty;
    let state: Uint8Array;
    try { state = await inWorker(this, 'state', {}) as Uint8Array; }
    catch (e) { console.error(`[docs] ${this.id}: storing the state in the worker failed — storing it here:`, e); if (!this.disposed) this.persistState(); return; }
    // a newer state may have been persisted meanwhile (persistState): never go back to an older one
    if (this.disposed || seq < this.persistedSeq) return;
    this.persistedSeq = seq;
    this.writeState(state, saved);
  }

  /** last save error (cleared by a successful save); a retry is scheduled */
  saveError: string | null = null;
  private retryTimer: NodeJS.Timeout | null = null;

  /** Run the steps that change the document (and its file) one at a time, in the order asked. */
  private exclusive<T>(f: () => Promise<T>): Promise<T> {
    const run = this.queue.then(f, f);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * Merge a change somebody else made to the file on disk (desktop LyX, git, another editor)
   * into the CRDT — as a diff, so that unsaved edits in untouched paragraphs survive. Returns
   * true when the file had changed. `text` may be passed by the watcher; otherwise the file is read.
   * (Synchronous, on the main thread: absorbExternalChangeAsync is the same in the worker.)
   */
  absorbExternalChange(text?: string): boolean {
    const t = this.changedFileText(text);
    if (t === null) return false;
    console.log(`[docs] external change detected: ${this.id} — merging`);
    const hash = sha1(t);
    const fileTextBefore = this.fileText;
    // three-way: only what changed on disk (relative to what we last read / wrote) is taken over;
    // edits made here meanwhile in other paragraphs are kept (they are saved right after)
    const { dirty, kept } = mergeFileText(this, t, openDocs, doc => {
      this.fileHash = hash;
      this.loadFromLyx(doc, 'file-load');
    });
    // the change on disk replaced paragraphs edited here: what they were is kept as a version
    if (kept !== undefined) this.keepBeforeDisk(kept);
    if (fileTextBefore !== null && dirty) this.dirty = true;   // ours differs from the disk: write it
    this.persistState();
    return true;
  }

  /** The file's text when it changed since it was last read or written (by somebody else); else null. */
  private changedFileText(text?: string): string | null {
    if (text === undefined) {
      try { text = readTextFile(this.absPath); } catch { return null; }   // missing: see onExternalRemove
    }
    const hash = sha1(text);
    if (process.env.OVERLYX_DEBUG_WATCH) console.log(`[docs] absorb ${this.id} hash=${hash.slice(0, 8)} file=${this.fileHash.slice(0, 8)} len=${text.length}`);
    if (hash === this.fileHash) return null;
    if (!looksLikeDocument(text, this.isChild)) { console.warn(`[docs] ${this.id}: the file on disk is not a document any more — ignoring it`); return null; }
    return text;
  }

  /** absorbExternalChange, with the merge made by the document worker. */
  absorbExternalChangeAsync(text?: string): Promise<boolean> {
    if (!this.usesWorker) return Promise.resolve(this.absorbExternalChange(text));
    return this.exclusive(() => this.absorbLocked(text));
  }

  private async absorbLocked(text?: string): Promise<boolean> {
    if (this.disposed) return false;
    if (!this.usesWorker) return this.absorbExternalChange(text);
    const t = this.changedFileText(text);
    if (t === null) return false;
    console.log(`[docs] external change detected: ${this.id} — merging`);
    const hash = sha1(t);
    const seq = this.updateSeq, base = this.fileText;
    const r = await inWorker(this, 'absorb', { text: t, fileText: base, isChild: this.isChild }) as { dirty: boolean; rendered?: Rendered; kept?: string; update: Uint8Array | null; knew?: Uint8Array; isChild: boolean };
    if (this.disposed) return false;
    if (r.kept !== undefined) this.keepBeforeDisk(r.kept);
    this.isChild = r.isChild;
    this.fileHash = hash;
    this.fileText = t;
    // edits that arrived while the worker merged are not in the merge's view of the file
    const quiet = this.updateSeq === seq;
    this.applyMirrorUpdate(r.update, 'file-load', r.knew);
    if (quiet) {
      this.markSaved();
      if (r.rendered && this.updateSeq === seq + (r.update ? 1 : 0)) this.prepared = { seq: this.updateSeq, base: t, r: r.rendered };
    }
    if (base !== null && r.dirty) this.dirty = true;   // ours differs from the disk: write it
    await this.persistStateAsync();
    return true;
  }

  /**
   * Write the document to its file. Resolves once the file holds (at least) the state the
   * document had when this was called — after the save under way, if there is one.
   */
  saveToFile(): Promise<boolean> {
    if (!this.usesWorker) return Promise.resolve(this.saveNow());
    const want = this.updateSeq;
    const waits = this.saves > 0;
    this.saves++;
    return this.exclusive(async () => {
      // a save that ended while this one waited may have written this state already
      if (waits && this.savedSeq >= want && !this.saveError) return true;
      return this.saveLocked();
    }).finally(() => { this.saves--; });
  }

  /** The save, all of it on the main thread (no document workers). */
  private saveNow(): boolean {
    if (this.saves) { this.scheduleSave(); return false; }
    this.saves++;
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    // never re-create a deleted file — but a file that is back on disk (removed and re-created by a
    // tool, the watcher's events arriving out of order) is written again
    if (this.fileMissing && fs.existsSync(this.absPath)) this.fileMissing = false;
    if (this.fileMissing) { this.saves--; return false; }
    try {
      // Somebody may have written the file since we last read it (during the debounce window):
      // merge that first — writing over it would silently discard their change.
      this.absorbExternalChange();
      const seq = this.updateSeq;
      const sv = Y.encodeStateVector(this.ydoc);
      const snapshot = Y.encodeSnapshot(Y.snapshot(this.ydoc));
      const { text, files } = this.render();
      if (!this.writeOut(text, files)) return false;
      this.dirty = false;
      this.saveError = null;
      this.persistState();
      this.saved(seq, sv, snapshot);
      return true;
    } catch (e) {
      this.saveFailed(e);
      return false;
    } finally {
      this.saves--;
    }
  }

  private async saveLocked(): Promise<boolean> {
    if (this.disposed) return false;
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    if (this.fileMissing && fs.existsSync(this.absPath)) this.fileMissing = false;
    if (this.fileMissing) return false;
    const t0 = performance.now();
    try {
      // Somebody may have written the file since we last read it (during the debounce window):
      // merge that first — writing over it would silently discard their change.
      await this.absorbLocked();
      for (let round = 0; ; round++) {
        if (this.disposed) return false;
        const seq = this.updateSeq, base = this.fileText;
        const sv = Y.encodeStateVector(this.ydoc);
        const snapshot = Y.encodeSnapshot(Y.snapshot(this.ydoc));
        const p = this.prepared;
        this.prepared = null;
        const { text, files } = p && p.seq === seq && p.base === base ? p.r : await this.renderAsync();
        if (this.disposed) return false;
        // the text took a while: a change written to the file meanwhile is merged first (and the
        // text made again), never written over — a file that keeps changing is left alone for now
        // (the merges are in the document; the retry writes them)
        if (await this.absorbLocked()) {
          if (round < 2) continue;
          throw new Error('the file kept changing on disk while it was saved');
        }
        if (!this.writeOut(text, files)) return false;
        if (this.updateSeq === seq) this.dirty = false;   // else the edits since are saved next
        this.saveError = null;
        await this.persistStateAsync();
        this.saved(seq, sv, snapshot);
        return true;
      }
    } catch (e) {
      this.saveFailed(e);
      return false;
    } finally {
      this.lastSaveCost = performance.now() - t0;
      this.lastSaveEnd = Date.now();
    }
  }

  /**
   * Write a save's text (and sidecar files) when it differs from what the file holds. False when
   * the file was deleted meanwhile (the watcher reports that a moment later): it is never re-created
   * (DocManager.onExternalRemove closes the document; a file put back is merged and saved).
   */
  private writeOut(text: string, files: Record<string, string>): boolean {
    if (!fs.existsSync(this.absPath)) { this.fileMissing = true; return false; }
    this.writeSidecars(files);   // even when the .tex itself is unchanged (a stroke changes only the SVG)
    const hash = sha1(text);
    if (hash === this.fileHash) return true;
    // never replace a document with something that is not one (a bug in the conversion must
    // not destroy the file on disk; the state stays dirty and the next save tries again)
    if (!looksLikeDocument(text, this.isChild)) throw new Error('refusing to write: the generated text is not a document');
    // a drastic shrink is probably a mistake: keep what the file had as a version first
    let previous: string | null = null;
    try { previous = readTextFile(this.absPath); } catch { /* new file */ }
    if (previous && previous.length > 5000 && text.length < previous.length * 0.2) this.snapshot('before large deletion', previous);
    this.writeText(text);
    return true;
  }

  /** A save of state `seq` succeeded: the clients are told what the file holds now. */
  private saved(seq: number, sv: Uint8Array, snapshot: Uint8Array): void {
    this.savedSeq = seq;
    this.lastSavedSV = sv;
    this.lastSavedSnapshot = snapshot;
    this.lastSavedAt = Date.now();
    for (const l of this.savedListeners) { try { l(); } catch { /* ignore */ } }
  }

  private saveFailed(e: unknown): void {
    // (a save refused because making its text ran too long a moment ago: that was logged then)
    const refused = e instanceof DocumentPaused && this.saveError !== null;
    if (!refused) console.error(`[docs] ${this.id}: save failed:`, e);
    const first = !this.saveError;
    this.saveError = String(e);
    if (this.disposed) return;
    // the editors are told (the saved message carries the error: the status bar says "Could not save")
    if (first) for (const l of this.savedListeners) { try { l(); } catch { /* ignore */ } }
    if (this.retryTimer) clearTimeout(this.retryTimer);
    // tried again in 15 s — or, when the worker took too long for this document, once its pause is over
    const wait = e instanceof DocumentPaused ? Math.max(15000, e.until - Date.now() + 1000) : 15000;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; void this.saveToFile(); }, wait);
  }

  /** Write `text` to the file (atomically) as what it holds now; the git layer is told who edited. */
  private writeText(text: string): void {
    const hash = sha1(text);
    writeFileAtomic(this.absPath, text, { fsync: true });
    if (process.env.OVERLYX_DEBUG_WATCH) console.log(`[docs] wrote ${this.id} hash=${hash.slice(0, 8)} len=${text.length}`);
    this.fileHash = hash;
    this.fileText = text;
    this.maybeAutoVersion(text);
    const editors = [...this.editors]; this.editors.clear();
    for (const l of fileWrittenListeners) { try { l(this.project, editors); } catch { /* ignore */ } }
  }

  /* --------------------------------------------- the work in the document worker */

  /**
   * Apply a CRDT update a worker made (an edit of its mirror). Returns whether nothing else had
   * changed the document since the request (`seq`): then what the worker computed for its state
   * holds for the document's.
   */
  private applyWorkerUpdate(update: Uint8Array | null, origin: string, seq: number, knew?: Uint8Array): boolean {
    const quiet = this.updateSeq === seq;
    this.applyMirrorUpdate(update, origin, knew);
    return quiet && this.updateSeq === seq + (update ? 1 : 0);
  }

  /** An update the worker made on its mirror of the document (`knew`: the state vector it had then). */
  applyMirrorUpdate(update: Uint8Array | null, origin: string, _knew?: Uint8Array): void {
    if (update) Y.applyUpdate(this.ydoc, update, origin);
  }

  /**
   * LaTeX source loaded as the document (as a diff: untouched paragraphs keep their identity).
   * `asDoc`: parsed as the document's file is (a restored version); else as source edited by hand,
   * whose parse warnings are returned.
   */
  async loadText(text: string, origin: string, asDoc = false): Promise<string[]> {
    if (!this.usesWorker) {
      if (asDoc) { this.loadFromLyx(this.parse(text), origin); return []; }
      const r = parseDocumentText(text, this.project, this.relPath);
      this.loadFromLyx(r.doc, origin);
      return r.warnings;
    }
    return this.exclusive(async () => {
      const seq = this.updateSeq;
      const r = await inWorker(this, 'load', { text, origin, asDoc, fileText: this.fileText, isChild: this.isChild }) as { update: Uint8Array | null; knew?: Uint8Array; warnings: string[]; isChild: boolean };
      if (this.disposed) throw new Error('the document was closed');
      this.isChild = r.isChild;
      this.applyWorkerUpdate(r.update, origin, seq, r.knew);
      return r.warnings;
    });
  }

  /**
   * Offline edits of an old local copy (DocManager.legacyMerge): what changed from `base` to
   * `theirs` merged into the document as it is now, three-way.
   */
  async mergeLegacy(base: Paragraph[], theirs: Paragraph[]): Promise<void> {
    await this.exclusive(async () => {
      const ours = this.toLyxDocument();
      const merged = mergeLyx({ ...ours, body: base }, ours, { ...ours, body: theirs }, mergeApart);
      this.loadFromLyx(merged, 'legacy-merge');
    });
    this.scheduleSave();
  }

  /**
   * An agent's edit of the source (docedit.ts: tracked, plain or a restore), made by the document
   * worker; resolves once the file holds it, as the main-thread version does. `before`: the source
   * the agent edited (null: the document's text now); the edited source is `after`, or `before` with
   * a passage replaced (docedit.ts replaceInSource: its EditError when the passage is not there).
   * `warnings`: also answer with the parse warnings of the edited source.
   */
  async agentEdit<K extends EditKind>(kind: K, before: string | null, edit: AgentEditSource, opts: { author?: string; warnings?: boolean } = {}): Promise<{ result: EditResults[K]; warnings: string[] }> {
    const author = opts.author ?? '';
    if (!this.usesWorker) {
      const b = before ?? this.toText();
      const after = 'after' in edit ? edit.after : replaceInSource(b, edit.replace.oldText, edit.replace.newText, edit.replace.all);
      const warnings = opts.warnings ? parseDocumentText(after, this.project, this.relPath).warnings : [];
      const result = kind === 'tracked' ? applyTrackedSource(this, b, after, author) : kind === 'plain' ? applyPlainSource(this, b, after)
        : kind === 'sync' ? applySyncedSource(this, b, after, author) : { text: restoreSource(this, after) };
      return { result: result as EditResults[K], warnings };
    }
    const r = await this.exclusive(async () => {
      const seq = this.updateSeq, base = this.fileText;
      const res = await inWorker(this, 'edit', { kind, before, ...edit, author, retired: [...this.retiredMacros], fileText: base, isChild: this.isChild }) as
        { result: EditResults[K]; warnings: string[]; update: Uint8Array | null; knew?: Uint8Array; saved: Rendered | null; retired: string[]; isChild: boolean };
      if (this.disposed) throw new Error('the document was closed');
      this.isChild = res.isChild;
      this.retiredMacros = new Set(res.retired);
      if (this.applyWorkerUpdate(res.update, 'mcp', seq, res.knew) && res.saved) this.prepared = { seq: this.updateSeq, base, r: res.saved };
      return res;
    });
    if (r.saved) { this.dirty = true; await this.saveToFile(); }
    return { result: r.result, warnings: r.warnings };
  }

  /** docedit.ts foldEdits, in the document worker. */
  async foldEditsAsync(shadow: string, base: string, live: string): Promise<{ text: string; conflicts: number }> {
    if (!this.usesWorker) return foldEdits(this, shadow, base, live);
    return await inWorker(this, 'fold', { shadow, base, live, fileText: this.fileText, isChild: this.isChild }) as { text: string; conflicts: number };
  }

  /** The text and the paragraphs (index, layout, depth, plain text) — MCP read_document. */
  async readAsync(): Promise<{ text: string; paragraphs: { index: number; layout: string; depth: number; text: string }[] }> {
    if (!this.usesWorker) {
      const lyx = this.toLyxDocument();
      return { text: this.toText(), paragraphs: lyx.body.map((p, i) => ({ index: i, layout: p.layout, depth: p.depth, text: p.items.map(itemText).join('') })) };
    }
    return await inWorker(this, 'read', { fileText: this.fileText, isChild: this.isChild }) as { text: string; paragraphs: { index: number; layout: string; depth: number; text: string }[] };
  }

  /** What the editor needs to know about the document besides its content (docmeta.ts), and its structural health. */
  async metaAsync(): Promise<DocumentMeta & { health: HealthIssue[] }> {
    if (!this.usesWorker) return { ...documentMeta(this, openDocs), health: this.health() };
    return await inWorker(this, 'meta', { fileText: this.fileText, isChild: this.isChild }) as DocumentMeta & { health: HealthIssue[] };
  }

  /** a big document: what a connecting client lacks (all of it on a first visit) is encoded by the worker */
  get bigForSync(): boolean { return this.usesWorker && (this.fileText?.length ?? 0) > 100_000; }

  /** What a client whose state vector is `sv` lacks, as an update (sync step 2), encoded by the document worker. */
  async missingFor(sv: Uint8Array): Promise<Uint8Array> {
    if (!this.usesWorker) return Y.encodeStateAsUpdate(this.ydoc, sv);
    return await inWorker(this, 'missing', { sv }) as Uint8Array;
  }

  /** The warnings of parsing a source in this document's context. */
  async parseWarnings(text: string): Promise<string[]> {
    if (!this.usesWorker) return parseDocumentText(text, this.project, this.relPath).warnings;
    return await inWorker(this, 'warnings', { text }) as string[];
  }

  /** What the document's worker needs before a request: its whole state (a new mirror) or the updates since the last one. */
  syncEntry(slot: number, gen: number): SyncEntry | null {
    const info = { id: this.id, project: this.project, relPath: this.relPath, absPath: this.absPath };
    if (this.wsync.slot === slot && this.wsync.gen === gen) {
      if (!this.wsync.pending.length) return null;
      const updates = this.wsync.pending;
      this.wsync.pending = [];
      return { doc: info, updates };
    }
    this.wsync = { slot, gen, pending: [] };
    return { doc: info, full: Y.encodeStateAsUpdate(this.ydoc), updates: [] };
  }

  /** Keep a copy of some text as a version of this document (never fails the caller); its id, null when it failed. */
  snapshot(name: string, text: string, kind = 'auto'): number | null {
    try {
      const authors = [...this.awareness.getStates().values()].map(s => (s as any)?.user?.name).filter(Boolean);
      return Number(db.prepare('INSERT INTO versions (doc_id, name, author, kind, created_at, lyx) VALUES (?,?,?,?,?,?)').run(this.id, name, authors.join(', ') || 'system', kind, Date.now(), text).lastInsertRowid);
    } catch (e) { console.error(`[docs] ${this.id}: keeping a version failed:`, e); return null; }
  }

  /** what a merge's notice calls it: a change on disk, or one met when rescuing edits after a restart */
  mergeKind: 'disk' | 'restart' = 'disk';

  /**
   * A change on disk won over edits made here (in `places` places, when counted): the document as it
   * was here is kept as a version, and its editors are told (docnotices.ts: at once, or at their next open).
   */
  protected keepBeforeDisk(ours: string, places: number | null = null): void {
    recordNotice(this.id, this.snapshot('before a change on disk', ours), this.mergeKind, places);
  }

  /** Stop all timers (the document is being dropped); the worker forgets its mirror. */
  dispose(): void {
    this.disposed = true;
    for (const t of [this.saveTimer, this.persistTimer, this.unloadTimer, this.retryTimer]) if (t) clearTimeout(t);
    this.saveTimer = this.persistTimer = this.unloadTimer = this.retryTimer = null;
    if (this.wsync.slot >= 0) docWorkers.forget(this.wsync.slot, this.wsync.gen, this.id);
    this.wsync = { slot: -1, gen: -1, pending: [] };
  }

  maybeAutoVersion(text: string): void {
    const now = Date.now();
    if (now - this.lastAutoVersion < config.autoVersionIntervalMs) return;
    const last = db.prepare('SELECT created_at, lyx FROM versions WHERE doc_id = ? ORDER BY created_at DESC LIMIT 1').get(this.id) as { created_at: number; lyx: string } | undefined;
    if (last && last.lyx === text) { this.lastAutoVersion = now; return; }
    if (last && now - last.created_at < config.autoVersionIntervalMs) { this.lastAutoVersion = last.created_at; return; }
    const authors = [...this.awareness.getStates().values()].map(s => (s as any)?.user?.name).filter(Boolean);
    db.prepare('INSERT INTO versions (doc_id, name, author, kind, created_at, lyx) VALUES (?,?,?,?,?,?)')
      .run(this.id, 'autosave', authors.join(', ') || 'system', 'auto', now, text);
    // prune old autosaves (keep 60) — only those: the versions kept so that nothing is lost (before a
    // change on disk, a restore, a large deletion, a file removed…) are of kind 'auto' too
    db.prepare(`DELETE FROM versions WHERE doc_id = ? AND kind = 'auto' AND name = 'autosave' AND id NOT IN (SELECT id FROM versions WHERE doc_id = ? AND kind = 'auto' AND name = 'autosave' ORDER BY created_at DESC LIMIT 60)`).run(this.id, this.id);
    this.lastAutoVersion = now;
  }

  touchUnload(): void {
    if (this.unloadTimer) clearTimeout(this.unloadTimer);
    if (this.conns.size === 0) {
      // keep idle documents in memory for a long while: the first open after an unload is the slow
      // (parse / rebuild) path, and a loaded document costs only a few MB
      this.unloadTimer = setTimeout(() => void manager.unload(this.id), config.unloadAfterMs);
    }
  }
}

type EditKind = 'tracked' | 'plain' | 'sync' | 'restore';
interface EditResults { tracked: TrackedResult; plain: ReturnType<typeof applyPlainSource>; sync: ReturnType<typeof applySyncedSource>; restore: { text: string } }
/** what an agent's edit makes of the source: the whole new text, or a passage replaced */
export type AgentEditSource = { after: string } | { replace: { oldText: string; newText: string; all: boolean } };

/** The open documents by id, for including a child document's live state. */
const openDocs = (id: string): OpenDoc | undefined => manager.docs.get(id);

/* ---------------------------------------- the old states of documents converted to model 2 */

db.exec(`CREATE TABLE IF NOT EXISTS ydocs_model1 (
  id TEXT PRIMARY KEY,
  state BLOB NOT NULL,
  converted_at INTEGER NOT NULL
)`);
/** how long the old states are kept for local copies to come back (days) */
const MODEL1_KEEP_DAYS = 45;

function keepModel1State(id: string, state: Uint8Array): void {
  db.prepare('INSERT INTO ydocs_model1 (id, state, converted_at) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state, converted_at=excluded.converted_at').run(id, Buffer.from(state), Date.now());
  db.prepare('DELETE FROM ydocs_model1 WHERE converted_at < ?').run(Date.now() - MODEL1_KEEP_DAYS * 86400000);
}
function model1State(id: string): Uint8Array | null {
  const row = db.prepare('SELECT state FROM ydocs_model1 WHERE id = ?').get(id) as { state: Buffer } | undefined;
  return row ? new Uint8Array(row.state) : null;
}
function updateModel1State(id: string, state: Uint8Array): void {
  db.prepare('UPDATE ydocs_model1 SET state = ? WHERE id = ?').run(Buffer.from(state), id);
}

/**
 * A request about a document that ran past the document worker's bound (WorkerTimeout) is not sent
 * again for that document for a while: it would hang the worker again — and every other document's
 * requests behind it — two minutes at a time, at each save retry, reconnect, metadata retry or agent's
 * call. Until `until` the same request fails at once (DocumentPaused); the first one after it tries
 * again, and the pause doubles (PAUSE_FIRST_MS … PAUSE_MAX_MS) while it keeps running too long. The
 * request ending forgets the pause. Keyed by document and op: another op of the same document, and
 * encoding its state (its edits are still stored), go on.
 */
const pauses = new Map<string, { until: number; ms: number; why: string }>();
const PAUSE_FIRST_MS = 5 * 60_000, PAUSE_MAX_MS = 60 * 60_000;

/** A request not sent to the document worker: the same one about this document ran too long a moment ago (see `pauses`). */
export class DocumentPaused extends WorkerTimeout {
  constructor(message: string, readonly until: number) { super(message); }
}

const pauseKey = (id: string, op: string) => `${op} ${id}`;
const inMinutes = (until: number) => `${Math.max(1, Math.round((until - Date.now()) / 60_000))} min`;

/** Fails at once when `op` about the document `id` is paused. */
function checkPause(id: string, op: string): void {
  const p = pauses.get(pauseKey(id, op));
  if (p && Date.now() < p.until) throw new DocumentPaused(`${p.why} — tried again in ${inMinutes(p.until)}`, p.until);
}

/** `op` about `doc` ran past the worker's bound: paused (longer each time), and said once in the log. */
function pauseAfter(doc: OpenDoc, op: string, e: WorkerTimeout): DocumentPaused {
  const key = pauseKey(doc.id, op);
  const ms = Math.min(PAUSE_MAX_MS, (pauses.get(key)?.ms ?? PAUSE_FIRST_MS / 2) * 2);
  const until = Date.now() + ms;
  pauses.set(key, { until, ms, why: e.message });
  console.error(`[docs] ${doc.id}: ${e.message} — not sent to the worker again for ${inMinutes(until)}`);
  return new DocumentPaused(`${e.message} — tried again in ${inMinutes(until)}`, until);
}

/**
 * Run `op` for `doc` in the document worker of its project — the worker's mirrors of the
 * project's open documents brought up to date first (a master includes its children). `created`:
 * the op makes the document's mirror itself (opening). A worker that died meanwhile is replaced
 * and the request sent again once, with the whole state. A request that ran too long is paused
 * (`pauses`); encoding the state cannot run long and is never paused.
 */
async function inWorker(doc: OpenDoc, op: string, args: unknown, created = false): Promise<unknown> {
  const pausable = op !== 'state' && op !== 'missing';
  if (pausable) checkPause(doc.id, op);
  for (let attempt = 0; ; attempt++) {
    const slot = docWorkers.slotOf(doc.project), gen = docWorkers.generation(slot);
    const sync: SyncEntry[] = [];
    for (const d of manager.docs.values()) {
      if (d.project !== doc.project || d === doc || !d.usesWorker) continue;
      const e = d.syncEntry(slot, gen);
      if (e) sync.push(e);
    }
    if (created) doc.wsync = { slot, gen, pending: [] };
    else { const e = doc.syncEntry(slot, gen); if (e) sync.push(e); }
    // what the mirror holds once synced: what an update the op makes was made on (applyMirrorUpdate)
    const knew = Y.encodeStateVector(doc.ydoc);
    try {
      const r = await docWorkers.call(slot, op, { id: doc.id, project: doc.project, relPath: doc.relPath, absPath: doc.absPath }, sync, args);
      if (r && typeof r === 'object' && 'update' in r) (r as { knew?: Uint8Array }).knew = knew;
      if (pausable) pauses.delete(pauseKey(doc.id, op));
      return r;
    } catch (e) {
      if (e instanceof WorkerTimeout && pausable) throw pauseAfter(doc, op, e);
      if (attempt > 0 || !(e instanceof WorkerGone || e instanceof MirrorLost)) throw e;
      // the mirrors are gone: the next attempt sends the whole states
      for (const d of manager.docs.values()) if (d.project === doc.project) d.wsync = { slot: -1, gen: -1, pending: [] };
      if (!created) doc.wsync = { slot: -1, gen: -1, pending: [] };
    }
  }
}

/**
 * A whiteboard document (.board): the same Yjs sync, presence and persistence machinery as a
 * .tex document, but the state is a flat Y.Map('objects') of board items (strokes, images,
 * notes) and the file on disk is JSON — no LaTeX anywhere. An external change is merged three-way
 * by object (filemerge.ts): the objects it changed are taken over, those changed here since the last
 * save are kept; one changed on both sides takes the file's, and the board before is kept as a version.
 */
export class BoardDoc extends OpenDoc {
  constructor(id: string, project: string, relPath: string, absPath: string) {
    super(id, project, relPath, absPath);
    this.isChild = true;   // saveToFile's looksLikeDocument check: boards have no \begin{document}
  }

  get objects(): Y.Map<unknown> { return this.ydoc.getMap('objects'); }

  /** a board's JSON takes no time to make: no document worker */
  override get usesWorker(): boolean { return false; }

  override health(): HealthIssue[] { return []; }

  protected override render(): Rendered {
    const m = this.objects;
    const keys = [...m.keys()].sort();
    let s = '{"overlyx":"board","v":1,"objects":{';
    s += keys.map(k => `\n${JSON.stringify(k)}: ${JSON.stringify(m.get(k))}`).join(',');
    return { text: s + '\n}}\n', files: {}, spans: [] };
  }

  /** Load board JSON into the CRDT; only objects that differ are touched, so cursors and undo of others survive. */
  loadFromJson(text: string, origin: string): void {
    let objs: Record<string, unknown> = {};
    try {
      const j = JSON.parse(text) as { objects?: Record<string, unknown> };
      if (j && typeof j === 'object' && j.objects && typeof j.objects === 'object') objs = j.objects;
    } catch { console.warn(`[docs] ${this.id}: board file is not valid JSON — starting empty`); }
    this.ydoc.transact(() => {
      const m = this.objects;
      for (const k of [...m.keys()]) if (!(k in objs)) m.delete(k);
      for (const [k, v] of Object.entries(objs)) {
        if (JSON.stringify(m.get(k)) !== JSON.stringify(v)) m.set(k, v);
      }
    }, origin);
    if (origin === 'file-load') this.markSaved();
  }

  override absorbExternalChange(text?: string): boolean {
    if (text === undefined) {
      try { text = readTextFile(this.absPath); } catch { return false; }
    }
    const hash = sha1(text);
    if (hash === this.fileHash) return false;
    const base = this.fileText === null ? null : boardObjects(this.fileText);
    const theirs = boardObjects(text);
    // a file that is no board's JSON (half written by another tool) must not empty the board
    if (!theirs && base) { console.warn(`[docs] ${this.id}: the file on disk is not a board any more — ignoring it`); return false; }
    this.fileHash = hash;
    this.fileText = text;
    if (base && theirs) this.mergeJson(base, theirs);
    else this.loadFromJson(text, 'file-load');
    if (sha1(this.toText()) !== hash) this.dirty = true;   // ours differs (edits here, normalisation): write it
    this.persistState();
    return true;
  }

  /** What changed from `base` to `theirs` (the file's objects) merged into the board, three-way by object. */
  private mergeJson(base: Record<string, unknown>, theirs: Record<string, unknown>): void {
    const m = this.objects;
    const ours = new Map(m.entries());
    const { set, conflicts } = mergeObjects(base, ours, theirs);
    // an object both changed takes the file's: the board as it was is kept as a version
    if (conflicts) this.keepBeforeDisk(this.render().text, conflicts);
    this.ydoc.transact(() => {
      for (const [k, v] of set) { if (v === undefined) m.delete(k); else m.set(k, v); }
    }, 'file-load');
    if (sha1(this.toText()) === this.fileHash) this.markSaved();
  }
}

/**
 * An HTML deliverable's page (a deck, poster or web page — core html/): the same Yjs sync, presence
 * and persistence as a .tex document, but the state is the file's text itself, a Y.Text('html'),
 * written to disk as it is. People edit it on the canvas and in the code, agents through the file
 * tools — every change lands here as a splice of the text, so whatever an agent wrote stays byte
 * for byte. A change on disk is taken over where it does not touch unsaved edits (three-way, by
 * the changed region, else by lines: filemerge.ts); lines both changed take the disk's, and the
 * state before is kept as a version.
 */
export class HtmlDoc extends OpenDoc {
  constructor(id: string, project: string, relPath: string, absPath: string) {
    super(id, project, relPath, absPath);
    this.isChild = true;   // saveToFile's looksLikeDocument check: any text
  }

  get html(): Y.Text { return this.ydoc.getText('html'); }

  override get usesWorker(): boolean { return false; }

  override health(): HealthIssue[] { return []; }

  protected override render(): Rendered {
    return { text: this.html.toString(), files: {}, spans: [] };
  }

  /** The text into the CRDT as one splice (the changed region), so edits elsewhere and cursors survive. */
  loadFromText(text: string, origin: string): void {
    const cur = this.html.toString();
    if (cur !== text) {
      const r = changedRegion(cur, text);
      this.ydoc.transact(() => {
        if (r.removed) this.html.delete(r.from, r.removed);
        if (r.insert) this.html.insert(r.from, r.insert);
      }, origin);
    }
    if (origin === 'file-load') this.markSaved();
  }

  /** An agent's (or another server-side) change of the whole text: applied, then saved. */
  replaceText(text: string, origin = 'mcp'): void {
    this.loadFromText(text, origin);
    this.edited();
  }

  override absorbExternalChange(text?: string): boolean {
    if (text === undefined) {
      try { text = readTextFile(this.absPath); } catch { return false; }
    }
    const hash = sha1(text);
    if (hash === this.fileHash) return false;
    const base = this.fileText ?? '';
    const ours = this.html.toString();
    this.fileHash = hash;
    this.fileText = text;
    if (ours === base) this.loadFromText(text, 'file-load');
    else {
      // unsaved edits here: the disk's change goes in where it is, unless it touches them (a disk
      // region around the whole of ours mapped too, and replaced the typing without a trace)
      const d = changedRegion(base, text), r = changedRegion(base, ours);
      const apart = d.from + d.removed <= r.from || d.from >= r.from + r.removed;
      const from = mapThrough(base, ours, d.from), to = mapThrough(base, ours, d.from + d.removed);
      if (apart && from !== null && to !== null && to >= from) {
        this.ydoc.transact(() => {
          if (to > from) this.html.delete(from, to - from);
          if (d.insert) this.html.insert(from, d.insert);
        }, 'file-load');
        this.dirty = true;
      } else {
        // the disk's changes and ours overlap as one region: merged by lines (filemerge.ts); lines
        // both changed take the disk's, and the text before is kept as a version
        const m = mergeLines(base, ours, text);
        if (m.conflicts) this.keepBeforeDisk(ours, m.conflicts);
        this.ydoc.transact(() => {
          for (const s of [...m.splices].reverse()) {
            if (s.removed) this.html.delete(s.from, s.removed);
            if (s.insert) this.html.insert(s.from, s.insert);
          }
        }, 'file-load');
        if (m.text === text) this.markSaved(); else this.dirty = true;
      }
    }
    this.persistState();
    return true;
  }
}

/** the one region where two texts differ: [from, from + removed) of `a` became `insert` */
function changedRegion(a: string, b: string): { from: number; removed: number; insert: string } {
  let p = 0;
  const max = Math.min(a.length, b.length);
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (s < max - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  return { from: p, removed: a.length - s - p, insert: b.slice(p, b.length - s) };
}

/** a position of `a` in `b`, when it is outside the region where they differ */
function mapThrough(a: string, b: string, offset: number): number | null {
  const r = changedRegion(a, b);
  if (offset <= r.from) return offset;
  if (offset >= r.from + r.removed) return offset + r.insert.length - r.removed;
  return null;
}


/** A stored version in LyX's format (from before the switch to .tex, or offline edits a browser could only keep that way)? */
const isLyxText = (text: string) => /^\s*#LyX|^\\lyxformat/m.test(text.slice(0, 400));

/**
 * A stored version is .tex text — or, for versions from before the switch to .tex and for offline
 * edits a browser could only keep in LyX's format, a LyX document: those are read as such.
 */
export async function parseVersionText(doc: OpenDoc, text: string): Promise<LyxDocument> {
  if (isLyxText(text)) {
    const { parseLyx } = await import('@overlyx/core');
    const { prepareForTex } = await import('@overlyx/core/tex/index.ts');
    const d = parseLyx(text);
    prepareForTex(d);
    d.preamble = [];
    return d;
  }
  return doc.parse(text);
}

/** Called after a document was written: (project, ids of the users whose edits it contains). */
export const fileWrittenListeners = new Set<(project: string, userIds: number[]) => void>();

/**
 * Called (debounced) when files appear or disappear in a project — whoever the writer was:
 * another user's upload, the agent, a git push, a LaTeX build. Feeds the clients' file browsers
 * (SSE, `GET /api/projects/:project/events`) so they refresh themselves.
 */
export const projectChangedListeners = new Set<(project: string) => void>();
/** any file of a project was written, created or removed (undebounced; the dotted directories and _build are not watched) — sync.ts wakes the clones waiting for a change */
export const projectFileListeners = new Set<(project: string) => void>();
/** a graphics file of a project was written or created: (project, project-relative path, mtime) — the editors reload the image */
export const graphicsChangedListeners = new Set<(project: string, file: string, version: number) => void>();
// (and the web files of HTML deliverables: their editors reload a stylesheet, a script, data, a font)
const GRAPHICS_FILE = /\.(png|jpe?g|gif|webp|avif|svgz?|pdf|eps|ps|tiff?|bmp|css|m?js|json|csv|tsv|woff2?|ttf|otf|mp4|webm)$/i;

type DbState = { state: Buffer; file_hash: string; epoch: string | null };

/** Is a stored Yjs state a document's (model 2), rather than a deliverable's text? */
function storedAsDocument(state: Uint8Array): boolean {
  const y = new Y.Doc();
  try { Y.applyUpdate(y, new Uint8Array(state)); return isModel2(y); } catch { return false; } finally { y.destroy(); }
}

export class DocManager {
  docs = new Map<string, OpenDoc>();
  /** documents being opened (the first open of a big one takes a moment): later requests wait for it */
  private opening = new Map<string, Promise<OpenDoc>>();
  private watcher: FSWatcher | null = null;
  private changeTimers = new Map<string, NodeJS.Timeout>();

  constructor() {
    this.watch();
  }

  /** ids look like "owner/project/sub/dir/file.tex" (core projectKey.ts) */
  static parseId(id: string): { project: string; relPath: string } {
    const { project, path: relPath } = splitDocId(id);
    if (!project || !relPath) throw new Error('bad doc id');
    return { project, relPath };
  }

  async open(id: string): Promise<OpenDoc> {
    const existing = this.docs.get(id);
    if (existing) return existing;
    let p = this.opening.get(id);
    if (!p) {
      p = (async () => {
        const t0 = performance.now();
        const doc = await this.openCold(id);
        console.log(`[docs] opened ${id} in ${Math.round(performance.now() - t0)} ms`);
        return doc;
      })();
      this.opening.set(id, p);
      p.catch(() => undefined).finally(() => this.opening.delete(id));
    }
    return p;
  }

  private async openCold(id: string): Promise<OpenDoc> {
    const { project, relPath } = DocManager.parseId(id);
    if (!relPath.endsWith('.tex') && !relPath.endsWith('.board') && !isMarkdownPath(relPath) && !isHtmlPath(relPath)) throw new Error('not a .tex or markdown document');
    const absPath = resolveProjectPath(project, relPath);
    if (!fs.existsSync(absPath)) throw new Error('file not found: ' + id);
    if (relPath.endsWith('.board')) return this.openBoardCold(id, project, relPath, absPath);
    // an HTML page is a deliverable (its text in a Y.Text, the canvas) unless it is an article: a document
    const article = isHtmlPath(relPath) && isArticleHtml(readTextFile(absPath));
    if (isHtmlPath(relPath) && !article) return this.openHtmlCold(id, project, relPath, absPath);
    // its open ran too long a moment ago: fail before reading it all again (an editor reconnects every few seconds)
    if (docWorkers.enabled) { checkPause(id, 'open'); checkPause(id, 'fresh'); }
    const doc = new OpenDoc(id, project, relPath, absPath);
    const text = readTextFile(absPath);
    if (text.includes('\0')) throw new Error('not a text document: ' + id);
    const hash = sha1(text);
    doc.fileHash = hash;
    doc.fileText = text;
    let row = db.prepare('SELECT state, file_hash, epoch FROM ydocs WHERE id = ?').get(id) as DbState | undefined;
    // a page that was a deck or a plain page before it became an article: its stored text is no document
    if (row && article && !storedAsDocument(row.state)) row = undefined;
    if (!row) return this.openFresh(doc, text);
    row = this.convertStored(id, row);
    // edits stored but not written to the file (a hard stop, a save that kept failing): kept, not
    // reverted by loading the file over them; a file changed meanwhile is merged in three-way
    const unsaved = db.prepare('SELECT base_hash, base FROM ydocs_saved WHERE id = ? AND saved = 0 AND file_hash = ?').get(id, row.file_hash) as { base_hash: string | null; base: string | null } | undefined;
    if (unsaved && (row.file_hash === hash || (unsaved.base !== null && unsaved.base_hash === row.file_hash))) {
      return (await this.openUnsaved(doc, text, row, unsaved.base)) ?? this.openFresh(doc, text);
    }
    const { ok, merged } = await this.loadStored(doc, text, row);
    if (!ok) { doc.dispose(); doc.ydoc.destroy(); return this.openFresh(doc, text); }
    doc.markSaved();
    doc.lastSavedAt = fs.statSync(absPath).mtimeMs;
    // a merge made here is stored: otherwise every later open makes it again as new operations, and
    // an editor that synced an earlier round brings that copy back (text twice)
    if (row.file_hash !== hash || merged) await doc.persistStateAsync();
    this.register(doc);
    return doc;
  }

  /**
   * A stored state with edits its file does not have (ydocs_saved.saved = 0), opened: the state as it
   * is, the file's change since (if any) merged in three-way against `base`, the file it was based
   * on — then written to the file. Null when the stored state is no document (the file is opened
   * fresh, as when the usual open finds that).
   */
  private async openUnsaved(doc: OpenDoc, text: string, row: DbState, base: string | null): Promise<OpenDoc | null> {
    const { ok } = await this.loadStored(doc, text, row, true);
    if (!ok) { doc.dispose(); doc.ydoc.destroy(); return null; }
    console.log(`[docs] ${doc.id}: the stored state has edits the file has not — kept${row.file_hash === doc.fileHash ? '' : ', the file\'s change since merged in'}, and written`);
    doc.lastSavedAt = fs.statSync(doc.absPath).mtimeMs;
    doc.dirty = true;
    if (row.file_hash !== doc.fileHash && base !== null) {
      // as a change on disk while it was open: three-way against what the state was based on
      const text = doc.fileText!;
      doc.fileText = base;
      doc.fileHash = row.file_hash;
      doc.mergeKind = 'restart';
      try { await doc.absorbExternalChangeAsync(text); } finally { doc.mergeKind = 'disk'; }
      doc.dirty = true;
    }
    this.register(doc);
    void doc.saveToFile();
    return doc;
  }

  /**
   * The stored history (the persisted Yjs state) with the file loaded on top (docwork.ts
   * loadOverStored); not ok when that does not give the file back; `merged` when the file was merged
   * into the stored state (loadOverStored's note), which then has to be stored again. Throws when the
   * document worker could not do it (gone, too slow): that says nothing about the stored state, which
   * must then stay as it is — not ok would replace it, unsaved edits and all, by the file's.
   */
  private async loadStored(doc: OpenDoc, text: string, row: DbState, keep = false): Promise<{ ok: boolean; merged: boolean }> {
    const sameFile = row.file_hash === doc.fileHash;
    try {
      Y.applyUpdate(doc.ydoc, new Uint8Array(row.state), 'db');
      if (row.epoch) doc.epoch = row.epoch;
    } catch { return { ok: false, merged: false }; }
    if (!doc.usesWorker) {
      const r = loadOverStored(doc, text, sameFile, openDocs, d => doc.loadFromLyx(d, 'file-load'), keep);
      if (r.note && !keep) console.log(`[docs] ${doc.id}: ${r.note}`);
      return { ok: r.ok, merged: !!r.note };
    }
    let r: { ok: boolean; note?: string; update: Uint8Array | null; knew?: Uint8Array; isChild: boolean };
    try {
      // (loadOverStored answers every failure of its own as not ok: what throws here is the worker's)
      r = await inWorker(doc, 'open', { text, state: new Uint8Array(row.state), sameFile, keep }, true) as typeof r;
    } catch (e) {
      console.error(`[docs] ${doc.id}: loading the stored state failed — the open fails, the state stays:`, e);
      throw e;
    }
    if (r.note && !keep) console.log(`[docs] ${doc.id}: ${r.note}`);
    if (!r.ok) return { ok: false, merged: false };
    doc.isChild = r.isChild;
    doc.applyMirrorUpdate(r.update, 'file-load', r.knew);
    return { ok: true, merged: !!r.note };
  }

  /**
   * A state stored in the CRDT's model 1 (y-prosemirror's tree, before 20 Oct 2026) converted to
   * model 2 (collabdoc.ts): a fresh history (a new epoch — local copies of the old one are merged by
   * legacyMerge instead), the old state kept for them. A state that is model 2 already is returned
   * as it is.
   */
  private convertStored(id: string, row: DbState): DbState {
    let converted: Uint8Array | null;
    try { converted = convertModel1(new Uint8Array(row.state)); } catch (e) { console.error(`[docs] ${id}: converting the stored state failed — the file is loaded instead`, e); return { ...row, state: Buffer.alloc(0) } as DbState; }
    if (!converted) return row;
    keepModel1State(id, new Uint8Array(row.state));
    const epoch = crypto.randomBytes(8).toString('hex');
    db.prepare('UPDATE ydocs SET state = ?, epoch = ?, updated_at = ? WHERE id = ?').run(Buffer.from(converted), epoch, Date.now(), id);
    console.log(`[docs] ${id}: stored state converted to model 2 (${row.state.length} → ${converted.length} bytes)`);
    return { ...row, state: Buffer.from(converted), epoch } as DbState;
  }

  /**
   * A local copy an editor of model 1 kept (its whole Yjs state, client editor/legacycopy.ts): what
   * it has beyond the old state the server kept (its offline edits) is merged into the document three-
   * way, as a change of the file is; the old state then includes them (a second copy merges against
   * that). Without the old state (converted long ago, or never stored) the copy is kept as a version.
   */
  async legacyMerge(id: string, copy: Uint8Array, author: string): Promise<{ merged: boolean; reason?: string }> {
    const doc = await this.open(id);
    if (!(doc instanceof OpenDoc) || doc instanceof BoardDoc || doc instanceof HtmlDoc) return { merged: false, reason: 'not a text document' };
    const kept = model1State(id);
    if (!kept) {
      const { pm } = model1Document(copy);
      const lyx = { ...doc.toLyxDocument(), body: pmToLyxBody(pm) };
      const text = renderModel(doc, lyx, openDocs).text;
      await this.createVersion(id, `offline changes by ${author} (not merged)`, author, 'offline', text);
      return { merged: false, reason: 'kept as a version' };
    }
    const base = new Y.Doc({ gc: false });
    try {
      Y.applyUpdate(base, kept);
      const before = Y.snapshot(base);
      const baseDoc = model1Document(Y.encodeStateAsUpdate(base)).pm;
      Y.applyUpdate(base, copy);
      if (Y.equalSnapshots(before, Y.snapshot(base))) return { merged: false, reason: 'nothing new' };
      const theirsPm = model1Document(Y.encodeStateAsUpdate(base)).pm;
      if (writeParagraphs(pmToLyxBody(theirsPm)) === writeParagraphs(pmToLyxBody(baseDoc))) { updateModel1State(id, Y.encodeStateAsUpdate(base)); return { merged: false, reason: 'nothing new' }; }
      await doc.mergeLegacy(pmToLyxBody(baseDoc), pmToLyxBody(theirsPm));
      updateModel1State(id, Y.encodeStateAsUpdate(base));
      console.log(`[docs] ${id}: merged a model-1 local copy's offline edits (${author})`);
      return { merged: true };
    } finally { base.destroy(); }
  }

  private openBoardCold(id: string, project: string, relPath: string, absPath: string): BoardDoc {
    const text = readTextFile(absPath);
    const hash = sha1(text);
    const setup = (doc: BoardDoc) => { doc.fileHash = hash; doc.fileText = text; };
    const row = db.prepare('SELECT state, file_hash, epoch FROM ydocs WHERE id = ?').get(id) as DbState | undefined;
    if (row) {
      const doc = new BoardDoc(id, project, relPath, absPath);
      setup(doc);
      try {
        Y.applyUpdate(doc.ydoc, new Uint8Array(row.state), 'db');
        if (row.epoch) doc.epoch = row.epoch;
        // edits stored but not written (a crash, a save that kept failing): kept and written
        const unsaved = this.unsavedFor(id, row, hash);
        if (unsaved && unsaved !== 'stale') return this.rescueUnsaved(doc, row, text, unsaved.base);
        if (row.file_hash !== hash) {
          if (unsaved === 'stale') this.keepStale(doc, text);
          console.log(`[docs] ${id}: board file changed since last persisted state — reloading`);
          doc.loadFromJson(text, 'file-load');
        }
        doc.markSaved();
        doc.lastSavedAt = fs.statSync(absPath).mtimeMs;
        if (row.file_hash !== hash) doc.persistState();
        this.register(doc);
        return doc;
      } catch { doc.ydoc.destroy(); }
    }
    const fresh = new BoardDoc(id, project, relPath, absPath);
    setup(fresh);
    fresh.loadFromJson(text, 'file-load');
    fresh.lastSavedAt = fs.statSync(absPath).mtimeMs;
    fresh.persistState();
    this.register(fresh);
    return fresh;
  }

  private openHtmlCold(id: string, project: string, relPath: string, absPath: string): HtmlDoc {
    const text = readTextFile(absPath);
    if (text.includes('\0')) throw new Error('not a text document: ' + id);
    const hash = sha1(text);
    const doc = new HtmlDoc(id, project, relPath, absPath);
    doc.fileHash = hash;
    doc.fileText = text;
    const row = db.prepare('SELECT state, file_hash, epoch FROM ydocs WHERE id = ?').get(id) as DbState | undefined;
    if (row) {
      try {
        Y.applyUpdate(doc.ydoc, new Uint8Array(row.state), 'db');
        if (row.epoch) doc.epoch = row.epoch;
      } catch { doc.ydoc.destroy(); return this.openHtmlFresh(id, project, relPath, absPath, text, hash); }
      // edits stored but not written (a crash, a save that kept failing): kept and written
      const unsaved = this.unsavedFor(id, row, hash);
      if (unsaved && unsaved !== 'stale') return this.rescueUnsaved(doc, row, text, unsaved.base);
      if (unsaved === 'stale') this.keepStale(doc, text);
    }
    // the stored history with the file on top (a change made while it was closed is one splice)
    doc.loadFromText(text, 'file-load');
    doc.lastSavedAt = fs.statSync(absPath).mtimeMs;
    if (!row || row.file_hash !== hash) doc.persistState();
    this.register(doc);
    return doc;
  }

  /**
   * Whether a stored state (`row`) has edits its file does not have (ydocs_saved.saved = 0), and can
   * be rescued over the file as it is now (`hash`): the file is the one the state was stored for, or
   * the file text it was based on is stored (`base`: merge the file's change since against it).
   * 'stale': unsaved, but the file changed and its base is not stored (a row from before 21 Nov).
   */
  private unsavedFor(id: string, row: DbState, hash: string): { base: string | null } | 'stale' | null {
    const u = db.prepare('SELECT base_hash, base FROM ydocs_saved WHERE id = ? AND saved = 0 AND file_hash = ?').get(id, row.file_hash) as { base_hash: string | null; base: string | null } | undefined;
    if (!u) return null;
    if (row.file_hash === hash) return { base: null };
    if (u.base !== null && u.base_hash === row.file_hash) return { base: u.base };
    return 'stale';
  }

  /**
   * A deck's, poster's, page's or board's stored state with edits its file does not have, opened:
   * the state as it is, the file's change since (if any) merged in three-way against `base` (the
   * document's absorbExternalChange, as for a change on disk while it is open) — then written.
   */
  private rescueUnsaved<D extends HtmlDoc | BoardDoc>(doc: D, row: DbState, text: string, base: string | null): D {
    const changed = row.file_hash !== doc.fileHash;
    doc.lastSavedAt = fs.statSync(doc.absPath).mtimeMs;
    if (!changed && doc.toText() === text) {
      // nothing the file lacks after all (the save ended just after the state was stored)
      doc.markSaved();
      doc.persistState();
    } else {
      console.log(`[docs] ${doc.id}: the stored state has edits the file has not — kept${changed ? ', the file\'s change since merged in' : ''}, and written`);
      if (changed && base !== null) {
        doc.fileText = base;
        doc.fileHash = row.file_hash;
        doc.mergeKind = 'restart';
        try { doc.absorbExternalChange(text); } finally { doc.mergeKind = 'disk'; }
      }
      doc.dirty = true;
    }
    this.register(doc);
    if (doc.dirty) void doc.saveToFile();
    return doc;
  }

  /** Unsaved edits that cannot be merged with the file (no base stored): kept as a version before the file is loaded. */
  private keepStale(doc: HtmlDoc | BoardDoc, text: string): void {
    const ours = doc.toText();
    if (ours === text) return;
    console.log(`[docs] ${doc.id}: the stored state has edits the file has not, and the file changed — the file is loaded, the edits kept as a version`);
    recordNotice(doc.id, doc.snapshot('unsaved edits from before a restart', ours), 'stale');
  }

  private openHtmlFresh(id: string, project: string, relPath: string, absPath: string, text: string, hash: string): HtmlDoc {
    const doc = new HtmlDoc(id, project, relPath, absPath);
    doc.fileHash = hash;
    doc.fileText = text;
    doc.loadFromText(text, 'file-load');
    doc.lastSavedAt = fs.statSync(absPath).mtimeMs;
    doc.persistState();
    this.register(doc);
    return doc;
  }

  private async openFresh(doc: OpenDoc, text: string): Promise<OpenDoc> {
    const fresh = new OpenDoc(doc.id, doc.project, doc.relPath, doc.absPath);
    fresh.fileHash = doc.fileHash;
    fresh.fileText = text;
    if (fresh.usesWorker) {
      // the worker parses the file and builds the state; here it is only applied
      const r = await inWorker(fresh, 'fresh', { text }, true) as { steps: Uint8Array[]; state: Uint8Array; isChild: boolean };
      fresh.isChild = r.isChild;
      // a step at a time (a big document's state takes a while): other requests are served in
      // between; no update listeners yet, so nothing encodes it again
      for (const [i, u] of r.steps.entries()) {
        if (i) await new Promise(res => setImmediate(res));
        Y.applyUpdate(fresh.ydoc, u, 'file-load');
      }
      fresh.markSaved();
      fresh.lastSavedAt = fs.statSync(doc.absPath).mtimeMs;
      fresh.persistStateBytes(r.state);
    } else {
      const parsed = fresh.parse(text);
      fresh.loadFromLyx(parsed, 'file-load');
      fresh.lastSavedAt = fs.statSync(doc.absPath).mtimeMs;
      fresh.persistState();
    }
    this.register(fresh);
    return fresh;
  }

  private register(doc: OpenDoc): void {
    this.docs.set(doc.id, doc);
    doc.trackUpdates();
    doc.ydoc.on('update', (_u: Uint8Array, origin: unknown) => {
      if (origin === 'file-load' || origin === 'db') return;
      // updates from the WebSocket carry the connection as origin: remember who edited
      if (origin && typeof origin === 'object') { const uid = doc.connUsers.get(origin as import('ws').WebSocket); if (uid != null) doc.editors.add(uid); }
      doc.scheduleSave();
    });
    doc.touchUnload();
  }

  /** Forget an open document (its file is saved, gone, or its project removed). */
  private forgetDoc(doc: OpenDoc): void {
    doc.dispose();
    doc.awareness.destroy();
    doc.ydoc.destroy();
    if (this.docs.get(doc.id) === doc) this.docs.delete(doc.id);
    if (![...this.docs.values()].some(d => d.project === doc.project)) docWorkers.release(doc.project);
  }

  /**
   * A web page (a deliverable: the canvas) made an article — written in the document editor from now
   * on (core html/article.ts): the page as it was kept as a version, its meta tag set, and its open
   * deliverable document closed, so the next open is a document's (openCold). The client leaves the
   * page's editor first: an editor of the page's text must not sync into the document.
   */
  async makeArticle(id: string, author: string): Promise<void> {
    const doc = await this.open(id);
    if (!(doc instanceof HtmlDoc)) return;
    const text = doc.html.toString();
    await this.createVersion(id, 'the page before it became an article', author, 'auto', text);
    doc.replaceText(asArticleText(text), 'convert');
    await doc.saveToFile();
    for (const c of [...doc.conns.keys()]) { doc.conns.delete(c); try { c.close(4001, 'the page is an article now'); } catch { /* gone */ } }
    this.forgetDoc(doc);
  }

  async unload(id: string): Promise<void> {
    const doc = this.docs.get(id);
    if (!doc || doc.conns.size) return;
    const written = await this.settle(doc);
    if (this.docs.get(id) !== doc || doc.conns.size) return;   // opened again meanwhile
    // a document whose file does not hold all of it stays loaded (and keeps retrying): a save that
    // keeps failing (a full disk, permissions), a file just removed (the watcher keeps the text as a
    // version, onExternalRemove), edits still coming in — a later open would load the file over them
    if (!written) { doc.touchUnload(); return; }
    this.forgetDoc(doc);
  }

  /**
   * Write what an open document holds (edits may come in during a save: a few rounds); whether its
   * file holds all of it now. What closes a document asks this before it forgets it.
   */
  private async settle(doc: OpenDoc): Promise<boolean> {
    for (let round = 0; round < 3 && (doc.dirty || doc.saving) && !doc.disposed; round++) await doc.saveToFile();
    return !doc.dirty && !doc.saving && !doc.saveError;
  }

  /** Close a document for good (reset, its project closed, its file moved — `to`: its id after the move): what its file could not take is kept as a version. */
  private async closeDoc(doc: OpenDoc, why: string, reason: string, to?: string): Promise<void> {
    if (!await this.settle(doc)) {
      try { doc.snapshot(`edits not written to the file before ${why}`, await doc.textAsync()); }
      catch (e) { console.error(`[docs] ${doc.id}: edits not written to the file before ${why} could not be kept:`, e); }
    }
    this.drop(doc, reason, to);
  }

  /**
   * Drop the collaboration history of a document (admin tool): the .lyx file on disk is kept (a
   * pending save is written first), the persisted Yjs state is deleted and every client is
   * disconnected; the next open starts a fresh history with a new epoch. Clients holding a local
   * copy of the old history keep their unsynced edits as a version when they reconnect.
   */
  async reset(id: string): Promise<void> {
    const doc = this.docs.get(id);
    if (doc) await this.closeDoc(doc, 'its history was reset', 'document reset');
    this.dropStored(id);
  }

  /**
   * Forget a document's stored state (its history reset, its file gone: what it held is in the file
   * or a version) — `below`: also of the documents in the folder of that path.
   */
  private dropStored(id: string, below = false): void {
    db.transaction(() => {
      for (const t of ['ydocs', 'ydocs_saved']) {
        db.prepare(`DELETE FROM ${t} WHERE id = ?`).run(id);
        if (below) db.prepare(`DELETE FROM ${t} WHERE substr(id, 1, ?) = ?`).run(id.length + 1, id + '/');
      }
    })();
  }

  /* ------------------------------------- files renamed, copied or deleted through the app */

  /** The open documents whose file is `abs`, or lies in the folder `abs`. */
  private openUnder(abs: string): OpenDoc[] {
    return [...this.docs.values()].filter(d => d.absPath === abs || d.absPath.startsWith(abs + path.sep));
  }

  /** Write what the open documents at `abs` (a file, or a folder: those in it) hold — the file is about to be copied. */
  async saveUnder(abs: string): Promise<void> {
    await Promise.all(this.openUnder(abs).filter(d => d.dirty || d.saving).map(d => d.saveToFile()));
  }

  /**
   * A file or folder is about to be renamed or deleted through the app (index.ts fileops): what its
   * open documents hold is written first — the file that moves is the document as it is now, not as
   * of its last save (the watcher learns of the move only afterwards, and kept the unsaved typing as
   * a version of the old name) — and they are closed, their editors told as when a file disappears
   * on disk (close code 4001); what could not be written is kept as a version. The caller moves the
   * file right after (nothing is awaited after the last document is closed), then calls filesMoved.
   * `toAbs`: where a rename moves `abs` — each editor is told its document's new id first (message
   * MSG_MOVED), so that everyone who has it open follows it, not only who renamed it.
   */
  async closeUnder(abs: string, toAbs?: string): Promise<void> {
    for (const doc of this.openUnder(abs)) {
      const to = toAbs === undefined ? undefined : `${doc.project}/${path.relative(projectDir(doc.project), toAbs + doc.absPath.slice(abs.length)).split(path.sep).join('/')}`;
      await this.closeDoc(doc, 'its file was moved', to === undefined ? 'document removed' : 'document moved', to);
    }
  }

  /**
   * A file or folder of a project was renamed through the app, or deleted (`to` null) — after the
   * file system (closeUnder before it). What the store keeps under a document's id (db.ts DOC_TABLES)
   * follows a renamed document: its History, public PDF link and publishing target, its last build
   * with the build directory, each person's folds and place, its notices — replacing what an earlier
   * file of the new name left there. A deleted document keeps them (History lists deleted files).
   * The stored CRDT state goes in both cases, for the old name and the new: the file holds the text,
   * and the next open starts from it.
   */
  filesMoved(project: string, from: string, to: string | null): void {
    const clean = (rel: string) => path.posix.normalize(rel).replace(/\/+$/, '');
    const old = `${project}/${clean(from)}`, next = to === null ? null : `${project}/${clean(to)}`;
    this.dropStored(old, true);
    if (next === null) return;
    this.dropStored(next, true);
    const renamed = (id: string) => next + id.slice(old.length);
    const builds = db.prepare('SELECT doc_id, pdf_path, tex_path FROM builds WHERE doc_id = ? OR substr(doc_id, 1, ?) = ?').all(old, old.length + 1, old + '/') as { doc_id: string; pdf_path: string | null; tex_path: string | null }[];
    db.transaction(() => {
      for (const [t, c] of DOC_TABLES) {
        if (t === 'ydocs' || t === 'ydocs_saved') continue;
        db.prepare(`UPDATE OR REPLACE ${t} SET ${c} = ? || substr(${c}, ?) WHERE ${c} = ? OR substr(${c}, 1, ?) = ?`).run(next, old.length + 1, old, old.length + 1, old + '/');
      }
    })();
    // the build directories are named by the document's id (and its LaTeX export's beside them): they move along, and the rows' paths with them
    const moved: [string, string][] = [];
    for (const b of builds) {
      const a = buildDirPath(b.doc_id), z = buildDirPath(renamed(b.doc_id));
      for (const [x, y] of [[a, z], [a + '.tex', z + '.tex']]) {
        try {
          if (!fs.existsSync(x)) continue;
          fs.rmSync(y, { recursive: true, force: true });
          fs.renameSync(x, y);
          if (x === a) moved.push([a, z]);
        } catch (e) { console.warn(`[docs] the build directory of ${b.doc_id} stays behind:`, e instanceof Error ? e.message : e); }
      }
    }
    const there = (p: string | null) => { if (p) for (const [a, z] of moved) if (p.startsWith(a + path.sep)) return z + p.slice(a.length); return p; };
    for (const b of builds) db.prepare('UPDATE builds SET pdf_path = ?, tex_path = ? WHERE doc_id = ?').run(there(b.pdf_path), there(b.tex_path), renamed(b.doc_id));
  }

  /** Save and close every open document of a project (before it is moved away / deleted). */
  async closeProject(project: string): Promise<void> {
    for (const doc of [...this.docs.values()]) {
      if (doc.project === project) await this.closeDoc(doc, 'its project was closed', 'project removed');
    }
    db.prepare("DELETE FROM ydocs WHERE substr(id, 1, ?) = ?").run(project.length + 1, project + '/');
    db.prepare("DELETE FROM ydocs_saved WHERE substr(id, 1, ?) = ?").run(project.length + 1, project + '/');
  }

  /**
   * Store the state of every document with edits not in its file yet, at once (marked unsaved), on
   * the main thread: before a stop or after a crash, when the saves that follow may not finish (systemd
   * kills after TimeoutStopSec) — the next open, or the next start's pass (rescue.ts), writes them.
   * Returns how many; a failure is logged per document.
   */
  persistUnsaved(): number {
    let n = 0;
    for (const d of this.docs.values()) {
      if (!d.dirty && !d.saving) continue;
      try { d.persistState(); n++; } catch (e) { console.error('[docs] storing the state failed', d.id, e); }
    }
    return n;
  }

  /** Write every document with unsaved changes (and wait for the saves under way). */
  async saveAll(): Promise<void> {
    await Promise.all([...this.docs.values()].filter(d => d.dirty || d.saving).map(d => d.saveToFile()));
  }
  async saveProject(project: string): Promise<void> {
    await Promise.all([...this.docs.values()].filter(d => d.project === project && (d.dirty || d.saving)).map(d => d.saveToFile()));
  }

  /**
   * Close the connections of some users (or of everybody) to the documents of a project — after
   * their access changed. The client reconnects and learns its new role (or that it has none).
   */
  kick(project: string, userIds: number[] | 'all', reason = 'access changed'): number {
    let n = 0;
    for (const doc of this.docs.values()) {
      if (doc.project !== project) continue;
      for (const [c, uid] of [...doc.connUsers]) {
        if (userIds !== 'all' && !userIds.includes(uid)) continue;
        try { c.close(4003, reason); } catch { /* ignore */ }
        n++;
      }
    }
    return n;
  }

  private watch(): void {
    // watch the whole projects root so that projects created later are covered too
    // hidden directories, node_modules and build directories *inside* the projects root are not
    // watched (the root itself may live under a dotted path)
    const root = config.projectsDir;
    const ignored = (p: string) => path.relative(root, p).split(path.sep).some(seg => (seg.startsWith('.') && seg !== '.' && seg !== '..') || seg === 'node_modules' || seg === '_build');
    this.watcher = chokidar.watch(root, { ignoreInitial: true, depth: 8, awaitWriteFinish: { stabilityThreshold: 400, pollInterval: 100 }, ignored });
    this.watcher.on('change', (file: string) => void this.onExternalChange(file));
    this.watcher.on('add', (file: string) => void this.onExternalChange(file));
    this.watcher.on('unlink', (file: string) => void this.onExternalRemove(file));
    // chokidar emits 'error' for what it cannot watch (ENOSPC: the inotify limit, EMFILE, EACCES): unheard, that crashed the server
    this.watcher.on('error', (e: unknown) => console.error('[docs] file watcher:', e instanceof Error ? e.message : e));
    // structural changes only ('change' would fire on every document save while someone types)
    this.watcher.on('all', (event: string, file: string) => {
      if (event !== 'change') this.notifyProjectChanged(file);
      if (projectFileListeners.size) {
        const project = path.relative(config.projectsDir, file).split(path.sep).slice(0, 2).join('/');
        if (isProjectKey(project)) for (const l of projectFileListeners) l(project);
      }
      if ((event === 'change' || event === 'add') && GRAPHICS_FILE.test(file)) this.notifyGraphicsChanged(file);
    });
  }

  /** A figure was (re)written — a plot script ran, a file was uploaded: tell the editors showing it. */
  private notifyGraphicsChanged(file: string): void {
    const parts = path.relative(config.projectsDir, file).split(path.sep);
    const project = parts.splice(0, 2).join('/');   // <owner>/<name>
    if (!isProjectKey(project) || project.startsWith('.') || !parts.length) return;
    let version = Date.now();
    try { version = Math.round(fs.statSync(file).mtimeMs); } catch { /* gone again */ }
    for (const l of graphicsChangedListeners) l(project, parts.join('/'), version);
  }

  /** Tell the subscribed clients (debounced per project) that the project's file list changed. */
  private notifyProjectChanged(file: string): void {
    const project = path.relative(config.projectsDir, file).split(path.sep).slice(0, 2).join('/');
    if (!isProjectKey(project) || project.startsWith('.')) return;
    clearTimeout(this.changeTimers.get(project));
    this.changeTimers.set(project, setTimeout(() => {
      this.changeTimers.delete(project);
      for (const l of projectChangedListeners) l(project);
    }, 500));
  }

  private async onExternalChange(file: string): Promise<void> {
    if (!file.endsWith('.tex') && !file.endsWith('.board') && !isMarkdownPath(file) && !isHtmlPath(file)) return;
    const doc = [...this.docs.values()].find(d => d.absPath === file);
    if (process.env.OVERLYX_DEBUG_WATCH) console.log(`[docs] fs change ${file} open=${!!doc} hash=${doc?.fileHash.slice(0, 8)}`);
    if (!doc) return;
    const wasMissing = doc.fileMissing;
    doc.fileMissing = false;
    try { await doc.absorbExternalChangeAsync(); }
    catch (e) { console.error(`[docs] ${doc.id}: merging the file's change failed:`, e); }
    if (wasMissing && doc.dirty) doc.scheduleSave();
  }

  /**
   * The file of an open document disappeared (deleted, moved, renamed). Editors that write through
   * a temporary file, and `git checkout`, remove and re-create: wait a moment. If it is really gone
   * the document is closed — its current content is kept as a version so nothing is lost — and
   * the clients are told (close code 4001); the next save would otherwise silently re-create it.
   */
  private async onExternalRemove(file: string): Promise<void> {
    if (!file.endsWith('.tex') && !file.endsWith('.board') && !isMarkdownPath(file) && !isHtmlPath(file)) return;
    const doc = [...this.docs.values()].find(d => d.absPath === file);
    if (process.env.OVERLYX_DEBUG_WATCH) console.log(`[docs] fs change ${file} open=${!!doc} hash=${doc?.fileHash.slice(0, 8)}`);
    if (!doc) return;
    doc.fileMissing = true;
    await new Promise(r => setTimeout(r, 1500));
    if (this.docs.get(doc.id) !== doc) return;
    if (fs.existsSync(file)) { doc.fileMissing = false; if (doc.dirty) doc.scheduleSave(); return; }
    console.log(`[docs] ${doc.id}: file removed on disk — closing the document (content kept as a version)`);
    let text: string;
    try { text = await doc.textAsync(); } catch (e) { console.error('[docs] text of a removed document failed', doc.id, e); text = doc.fileText ?? ''; }
    if (this.docs.get(doc.id) !== doc) return;
    doc.snapshot('file removed on disk', text);
    this.drop(doc, 'document removed');
    // its stored state goes too: left behind (unsaved), it was merged into whatever file took the name later
    this.dropStored(doc.id);
  }

  /** Forget an open document without saving it (its file is gone / the project was removed / it moved to `to`). */
  private drop(doc: OpenDoc, reason: string, to?: string): void {
    const moved = to === undefined ? null : movedMessage(to);
    for (const c of [...doc.conns.keys()]) {
      doc.conns.delete(c);
      try { if (moved) c.send(moved); c.close(4001, reason); } catch { /* ignore */ }
    }
    this.forgetDoc(doc);
  }

  /* ----------------------------------------------------------- versions */

  listVersions(id: string) {
    return db.prepare('SELECT id, name, author, kind, created_at, length(lyx) AS size FROM versions WHERE doc_id = ? ORDER BY created_at DESC').all(id) as { id: number; name: string; author: string; kind: string; created_at: number; size: number }[];
  }

  async createVersion(id: string, name: string, author: string, kind = 'manual', lyx?: string): Promise<number> {
    const doc = await this.open(id);
    const text = lyx ?? await doc.textAsync();
    const info = db.prepare('INSERT INTO versions (doc_id, name, author, kind, created_at, lyx) VALUES (?,?,?,?,?,?)').run(id, name || 'version', author, kind, Date.now(), text);
    return Number(info.lastInsertRowid);
  }

  getVersion(id: string, vid: number): { lyx: string; name: string; created_at: number; author: string } | undefined {
    return db.prepare('SELECT lyx, name, created_at, author FROM versions WHERE id = ? AND doc_id = ?').get(vid, id) as any;
  }

  async restoreVersion(id: string, vid: number, author: string): Promise<void> {
    const v = this.getVersion(id, vid);
    if (!v) throw new Error('version not found');
    const doc = await this.open(id);
    await this.createVersion(id, 'before restore of "' + v.name + '"', author, 'auto');
    if (doc instanceof BoardDoc) doc.loadFromJson(v.lyx, 'restore');
    else if (doc instanceof HtmlDoc) doc.loadFromText(v.lyx, 'restore');
    else if (isLyxText(v.lyx)) doc.loadFromLyx(await parseVersionText(doc, v.lyx), 'restore');
    else await doc.loadText(v.lyx, 'restore', true);
    doc.scheduleSave();
  }
}

export const manager = new DocManager();

export function docFiles(project: string): ProjectFile[] {
  return listProjects().find(p => p.name === project)?.files ?? [];
}
