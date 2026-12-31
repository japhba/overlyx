/**
 * One open OverLyX custom editor: the bridge between the webview's ProseMirror document and the
 * VS Code TextDocument. The webview sends the full PM doc (debounced) after each change; we
 * serialize it with the core writer and replace the TextDocument's text (VS Code then owns dirty
 * state, save, undo at file level, git). A TextDocument change we did not cause (git checkout,
 * another editor, VS Code undo) is parsed and pushed back to the webview as a diff.
 */
import * as vscode from 'vscode';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { lyxToPm, headerValue, getAuthors, addAuthor, lyxAuthorId, type LyxDocument, type PMJSON } from '@overlyx/core';
import { documentModel, modelKey, sameModel, modelDocument, mergeWithFile, type DocumentModel, type SyncTag } from '../shared/documentModel.ts';
import os from 'node:os';
import { parseDocumentText, writeDocumentText, includeResolver, cachedParseFile, sameDocumentText, markdownAsTex, forgetOpenParses, type TexContext } from './texdoc.ts';
import { isMarkdownPath } from '@overlyx/core/md/index.ts';
import { primePreserveCache, type ParseTexResult, type PreserveCache } from '@overlyx/core/tex/index.ts';
import { buildMeta } from './meta.ts';
import { findMaster, sharingFileList } from './project.ts';
import { WindowUnreachable, PROBE_MS } from '../agents/handover.ts';
import { markEditedSettings } from '@overlyx/core/tex/preamble.ts';
import { timing } from './timing.ts';

export class DocSession {
  private headerLines: string[] = [];
  isChild = false;
  /** the exact text we last wrote into the TextDocument (to tell our own echoes from external edits) */
  private lastWritten: string | null = null;
  /** the last webview update applied; every snapshot pushed to the webview names it (SyncLedger) */
  applied: SyncTag | null = null;
  /** that update as the file holds it — its parse after writing — when that differs from the update (a space typed at a paragraph's end is not in the file); sent with `applied` */
  appliedForm: DocumentModel | null = null;
  private disposed = false;
  private diskText: string;
  /**
   * The texts written into the TextDocument since the file was last in step with it. VS Code saves by
   * itself while one types: its write can land after the next update is in the document, and the file
   * then holds one of these — our own earlier text, not somebody's change (see readDisk).
   */
  private unsaved: string[] = [];
  /** the TextDocument text the webview's model was last derived from (parseCurrent) */
  private synced = '';
  /** file-side forms of the models the webview may name as its base (see baseDocument) */
  private known: { key: string; doc: LyxDocument }[] = [];
  private writes: Promise<unknown> = Promise.resolve();
  /**
   * VS Code's record of the file is older than the file: it changed on disk while the document had
   * unsaved edits (VS Code reloads no dirty document) or VS Code missed the change. VS Code would
   * refuse its own save of the document as a conflict (see saveOver).
   */
  private behind = false;
  /** the TextDocument text's parse and writer output: writing into it keeps its unchanged LaTeX (core tex/preserve.ts) */
  private preserveCache: PreserveCache = {};

  /** Source, visual edits, settings and saves share one ordered write queue. */
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writes.catch(() => {}).then(work);
    this.writes = next;
    return next;
  }

  constructor(
    public document: vscode.TextDocument,
    public readonly ctx: TexContext,
    public readonly project: string,
    public readonly relPath: string,
    private readonly recoveryDir: string,
  ) { this.diskText = this.readFile(); }

  get docId(): string { return `${this.project}/${this.relPath}`; }

  getHeaderLines(): string[] { return [...this.headerLines]; }

  /** Parse the current TextDocument text into the model + PM JSON for the webview. */
  parseCurrent(written?: ParseTexResult): { pmDoc: PMJSON; headerLines: string[]; fragment: boolean; warnings: string[]; doc: LyxDocument } {
    this.synced = this.document.getText();
    const r = written ?? sharingFileList(() => parseDocumentText(this.synced, this.ctx, this.relPath));
    this.parsedText = { text: this.synced, parsed: r };
    this.isChild = r.fragment;
    this.headerLines = r.doc.header.lines;
    const pmDoc = lyxToPm(r.doc);
    this.remember(documentModel(pmDoc, this.headerLines), r.doc);
    const result = { pmDoc, headerLines: this.headerLines, fragment: r.fragment, warnings: r.warnings, doc: r.doc };
    this.lastParse = { text: this.synced, result };
    return result;
  }

  /**
   * The parse of the text the document held after the last update. The next update starts from it
   * instead of parsing the whole file again (a paper of 150 KB: 100 ms and more per pause in typing);
   * dropped when a file of the project changes, since a parse reads those too (coolMeta).
   */
  private parsedText: { text: string; parsed: ParseTexResult } | null = null;
  private parseOf(text: string): ParseTexResult {
    return this.parsedText?.text === text ? this.parsedText.parsed : parseDocumentText(text, this.ctx, this.relPath);
  }

  /** the latest parseCurrent and the text it read: the opening and the metadata reuse it while the text is the same */
  private lastParse: { text: string; result: ReturnType<DocSession['parseCurrent']> } | null = null;
  /** the metadata worked out ahead of the editor's first request (prewarm), for the text it was read from */
  private warmMeta: { text: string; at: number; value: Record<string, unknown> } | null = null;
  /** the text the last metadata answered was read from */
  private metaAnswered: string | null = null;

  /**
   * While the webview loads its scripts (another process), the host gets the opening ready: the
   * parse the editor starts from (in the write queue, as the opening's own parse is) and then the
   * metadata the editor asks for before it shows the text — both were done only once asked, one
   * after the other.
   */
  prewarm(): void {
    void this.enqueue(async () => { if (!this.disposed) this.parseCurrent(); timing('prewarm: parsed'); }).then(() => new Promise(r => setImmediate(r))).then(() => {
      if (this.disposed) return;
      const text = this.document.getText();
      // (not when the editor asked first: meta() answered it already)
      if (this.lastParse?.text !== text || this.metaAnswered === text) return;
      this.warmMeta = { text, at: Date.now(), value: this.buildMetaFor(text, this.lastParse.result.doc) };
      timing('prewarm: metadata');
    }).catch(() => { /* the opening parses and reports itself */ });
  }

  /** The opening's parse: prewarm's while the document's text is still what it read. */
  openingParse(): ReturnType<DocSession['parseCurrent']> {
    const text = this.document.getText();
    return this.lastParse && this.lastParse.text === text && this.synced === text ? this.lastParse.result : this.parseCurrent();
  }

  /** a file of the project changed (or the document did): metadata worked out before is stale */
  coolMeta(): void { this.warmMeta = null; }

  /** another file of the project changed: what was parsed with it is stale too */
  coolParse(): void { forgetOpenParses(); this.parsedText = null; this.preserveCache = {}; this.coolMeta(); }

  private remember(model: DocumentModel, doc: LyxDocument): void {
    const key = modelKey(model);
    this.known = this.known.filter(k => k.key !== key);
    this.known.push({ key, doc });
    if (this.known.length > 6) this.known.shift();
  }

  /**
   * The webview's base as the file holds it. The webview's model and the file's parse of the same
   * state differ wherever the LaTeX cannot carry the model exactly — a space at the end of a
   * paragraph, a macro definition in the writer's spelling, an empty change-tracked paragraph.
   * Merged against the raw model, every such spot counted as a change on disk, and the disk wins:
   * deleting the last word of a paragraph (leaving its space), then deleting on, brought the word
   * back. So the merge base is the parse of the text that model was read from or written to; a
   * base this session never saw (a webview restored from an earlier run) is round-tripped instead.
   */
  private baseDocument(base: DocumentModel, current: ParseTexResult): LyxDocument {
    const key = modelKey(documentModel(base.pmDoc, base.headerLines));
    const hit = this.known.find(k => k.key === key);
    if (hit) return hit.doc;
    const text = writeDocumentText(modelDocument(base, current.doc), this.ctx, this.relPath, current.fragment, includeResolver(this.ctx, this.relPath)).text;
    return parseDocumentText(text, this.ctx, this.relPath).doc;
  }

  /** The TextDocument is authoritative; webview snapshots are changes against a supplied base. */
  toLyxDocument(): LyxDocument { return parseDocumentText(this.document.getText(), this.ctx, this.relPath).doc; }

  header(): LyxDocument['header'] { return { lines: this.headerLines } as LyxDocument['header']; }

  /** Serialize the current model to .tex text. */
  toText(): string {
    return this.toTextMap().text;
  }

  /** The .tex text with its source map (the character range of every top-level paragraph: the source pane's cursor / scroll sync). */
  toTextMap(): { text: string; spans: ({ start: number; end: number } | null)[] } {
    const text = this.document.getText();
    const parsed = parseDocumentText(text, this.ctx, this.relPath);
    primePreserveCache(this.preserveCache, text, parsed);
    const r = writeDocumentText(parsed.doc, this.ctx, this.relPath, this.isChild, includeResolver(this.ctx, this.relPath), { base: text, cache: this.preserveCache });
    return { text: r.text, spans: r.spans };
  }

  /**
   * The webview sent an updated PM doc: write it into the TextDocument. Resolves to whether the
   * webview must be sent the result — the file had changed meanwhile, or the merge altered the update.
   */
  applyPmUpdate(pmDoc: PMJSON, headerLines: string[], base: DocumentModel, sync?: SyncTag): Promise<boolean> {
    return this.enqueue(async () => {
      const { push, form } = await this.writePmUpdate(pmDoc, headerLines, base);
      if (sync) { this.applied = sync; this.appliedForm = form; }
      return push;
    });
  }

  private async writePmUpdate(pmDoc: PMJSON, headerLines: string[], base: DocumentModel): Promise<{ push: boolean; form: DocumentModel | null }> {
    if (this.disposed) return { push: false, form: null };
    const diskChanged = await this.readDisk();
    const incoming = documentModel(pmDoc, headerLines);
    if (sameModel(incoming, base)) return { push: diskChanged, form: null };
    const currentText = this.document.getText();
    const current = this.parseOf(currentText);
    primePreserveCache(this.preserveCache, currentText, current);
    const currentModel = documentModel(lyxToPm(current.doc), current.doc.header.lines);
    if (sameModel(incoming, currentModel)) { this.remember(incoming, current.doc); return { push: diskChanged, form: null }; }
    const ours = modelDocument(incoming, current.doc);
    const known = this.baseDocument(base, current);
    // (the file is what the editor last wrote — nearly always while one types: nothing to merge)
    const { merged, dropped, tracked } = known === current.doc ? { merged: { ...ours }, dropped: false, tracked: false } : mergeWithFile(known, ours, current.doc, this.changeAuthor());
    // the webview's authors stay known to the writer when the file's header won (a .tex names an
    // author only in their changes: one whose first change this is is in the webview's header alone)
    merged.header = { ...merged.header, lines: [...merged.header.lines] };
    for (const a of getAuthors(ours.header)) addAuthor(merged.header, a.id, a.name, a.email ?? '');
    const mergedModel = documentModel(lyxToPm(merged), merged.header.lines);
    const rebased = !sameModel(incoming, mergedModel);
    if (rebased) {
      const draft = this.preserveDraft(writeDocumentText(ours, this.ctx, this.relPath, current.fragment, includeResolver(this.ctx, this.relPath)).text);
      // the file's side replaced a paragraph the editor had changed (both changed it): the user is told where theirs is
      if (dropped) this.onDropped?.(draft);
      else if (tracked) this.onTracked?.();
    }
    // written into the TextDocument's text: what nobody changed keeps its LaTeX
    const { text, files } = writeDocumentText(merged, this.ctx, this.relPath, current.fragment, includeResolver(this.ctx, this.relPath), { base: currentText, cache: this.preserveCache });
    this.writeSidecars(files);
    await this.replaceText(text);
    // (the writer has read its text back to check it: that parse, when the document holds that very text)
    const readBack = this.preserveCache.base;
    const after = this.parseCurrent(readBack?.text === this.document.getText() ? readBack.parsed : undefined);
    // the webview keeps `incoming` as its base unless it is sent the snapshot: its file-side form is this parse
    if (!rebased) this.remember(incoming, after.doc);
    // the update as the file holds it (rebased: without the file's changes merged in), for the
    // editor's merge of the next snapshot (SyncLedger.baseFor) — sent only where it differs
    const form = rebased ? this.baseDocument(incoming, current) : after.doc;
    const formModel = documentModel(lyxToPm(form), form.header.lines);
    return { push: diskChanged || rebased, form: sameModel(formModel, incoming) ? null : formModel };
  }

  /** VS Code does not reload a dirty TextDocument when another process changes its file. */
  syncFromDisk(): Promise<boolean> { return this.enqueue(() => this.readDisk()); }

  /** Resolves to whether the TextDocument's content changed (then the webview needs a snapshot). */
  private async readDisk(): Promise<boolean> {
    // Child editors in a joint view do not own VS Code tabs, so their buffers may be released.
    const reopened = this.document.isClosed;
    if (reopened) { this.document = await vscode.workspace.openTextDocument(this.document.uri); this.behind = false; }
    let disk = this.readFile();
    if (disk === this.diskText) return reopened;
    // Our own save arriving late: merged as an outside change, what was typed since became tracked
    // changes (both "sides" had changed the paragraph). Unsaved typing goes on from it.
    if (this.document.isDirty && !this.behind) {
      const at = this.unsaved.findLastIndex(t => t === disk || sameDocumentText(disk, t, this.ctx, this.relPath));
      if (at >= 0) { this.diskText = disk; this.unsaved.splice(0, at); return reopened; }
      // (half written: VS Code empties the file, then fills it)
      if (this.unsaved.some(t => t.startsWith(disk))) return reopened;
    }
    // Let VS Code reload a clean file itself: a WorkspaceEdit would mark it dirty while
    // leaving VS Code's saved-file timestamp behind, causing a false save conflict.
    const dirty = this.document.isDirty;
    let missed = false;
    if (!dirty && this.document.getText() !== disk) { if (await this.reloaded()) disk = this.readFile(); else missed = true; }
    this.behind = dirty || missed;
    const local = this.document.getText();
    let text = disk;
    // (a clean document VS Code did not reload has nothing unsaved: it takes the file's text)
    if (this.document.isDirty && local !== this.diskText && local !== disk) {
      const base = parseDocumentText(this.diskText, this.ctx, this.relPath);
      const ours = parseDocumentText(local, this.ctx, this.relPath);
      const theirs = parseDocumentText(disk, this.ctx, this.relPath);
      const draft = this.preserveDraft(local);
      const { merged, dropped, tracked } = mergeWithFile(base.doc, ours.doc, theirs.doc, this.changeAuthor());
      if (dropped) this.onDropped?.(draft);
      else if (tracked) this.onTracked?.();
      text = writeDocumentText(merged, this.ctx, this.relPath, theirs.fragment, includeResolver(this.ctx, this.relPath), { base: disk, cache: this.preserveCache }).text;
    }
    await this.replaceText(text);
    this.diskText = disk;
    this.unsaved = text === disk ? [] : [text];
    // a save of our own text (auto save, Ctrl+S) changes the disk but not the document: nothing to push
    const changed = reopened || this.document.getText() !== this.synced;
    if (changed) this.parseCurrent();
    return changed;
  }

  /**
   * The file's text as VS Code holds it in the TextDocument: without a byte order mark, in the
   * document's line endings. A file that differs from the document only there is reloaded without a
   * change event — waited for, it timed out after every save of such a file.
   */
  private readFile(): string {
    const eol = this.document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
    return fs.readFileSync(this.document.uri.fsPath, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n|\r|\n/g, eol);
  }

  /**
   * Waits for VS Code to reload the clean TextDocument from its changed file; false when it did not.
   * VS Code skips that reload when the file changes while it is saving the document, and misses it
   * when its file watcher does: the edit then failed ("did not reload … from disk") until the file
   * changed again. Only a window that does not answer at all (Remote-SSH, a laptop asleep) fails it:
   * its document API would not apply the file's text either.
   */
  private async reloaded(): Promise<boolean> {
    const reloaded = await new Promise<boolean>(resolve => {
      const listener = vscode.workspace.onDidChangeTextDocument(event => {
        if (event.document !== this.document || event.contentChanges.length === 0) return;
        clearTimeout(timeout); listener.dispose(); resolve(true);
      });
      const timeout = setTimeout(() => { listener.dispose(); resolve(false); }, 5000);
    });
    if (reloaded) return true;
    const answered = await new Promise<boolean>(resolve => {
      const timeout = setTimeout(() => resolve(false), PROBE_MS);
      vscode.commands.getCommands(true).then(() => { clearTimeout(timeout); resolve(true); }, () => { clearTimeout(timeout); resolve(false); });
    });
    if (!answered) throw new WindowUnreachable(`VS Code did not reload ${this.docId} from disk`);
    console.warn(`OverLyX: VS Code did not reload ${this.docId} from disk; its text is applied as an edit`);
    return false;
  }

  /** Drawing data lives in SVGs: persist it before reparsing the TeX anchor. */
  private writeSidecars(files: Record<string, string>): void {
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.resolve(path.dirname(this.document.uri.fsPath), rel);
      if (!abs.startsWith(this.ctx.root + path.sep) || !abs.endsWith('.svg')) throw new Error(`Invalid drawing sidecar: ${rel}`);
      if (fs.existsSync(abs) && fs.readFileSync(abs, 'utf8') === content) continue;
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
    }
  }

  private preserveDraft(text: string): string {
    fs.mkdirSync(this.recoveryDir, { recursive: true });
    const destination = path.join(this.recoveryDir, `${path.basename(this.relPath, '.tex')}-${crypto.randomUUID()}.tex`);
    fs.writeFileSync(destination, text, { flag: 'wx' });
    console.info(`OverLyX preserved an unsaved draft before merging external changes: ${destination}`);
    return destination;
  }

  /**
   * Called when a merge with the file (a change made outside the editor: the synced clone, an
   * agent, git) replaced a paragraph the user had changed too — the file's version wins there — with
   * the draft that holds the user's version. Before, only a hidden recovery file knew.
   */
  onDropped?: (draft: string) => void;
  /** …and when the user's version of such a paragraph was laid over the file's as their tracked change instead (`author` known) */
  onTracked?: () => void;
  /** who edits in this editor (the synced account's name, newDocument.ts authorName): the author of tracked changes laid over the file's */
  author?: string;
  private changeAuthor(): { id: number; name: string } | null { return this.author ? { id: lyxAuthorId(this.author, ''), name: this.author } : null; }

  private async replaceText(text: string): Promise<void> {
    if (text === this.document.getText()) return;
    this.lastWritten = text;
    const edit = new vscode.WorkspaceEdit();
    edit.replace(this.document.uri, new vscode.Range(0, 0, this.document.lineCount, 0), text);
    if (!await vscode.workspace.applyEdit(edit)) { this.lastWritten = null; throw new Error('VS Code could not apply the document edit'); }
    this.unsaved.push(text);
    if (this.unsaved.length > 40) this.unsaved.shift();
  }

  /**
   * The TextDocument changed. Returns null when it was our own write (nothing to do), else the
   * re-parsed content to push to the webview.
   */
  externalChange(): { pmDoc: PMJSON; headerLines: string[] } | null {
    const text = this.document.getText();
    if (text === this.lastWritten) return null;
    // VS Code changed our own write cosmetically (whitespace trimmed / final newline on save): the
    // document is the same — re-parsing and pushing it would undo what was typed since
    if (this.lastWritten !== null && sameDocumentText(text, this.lastWritten, this.ctx, this.relPath)) { this.lastWritten = text; return null; }
    const r = this.parseCurrent();
    return { pmDoc: r.pmDoc, headerLines: r.headerLines };
  }

  /**
   * VS Code's own Undo / Redo (Edit menu, command palette) while the OverLyX editor has the focus
   * took back one of the whole-file writes — a step of another size than the editor's, which the
   * next update was then merged with (the file's side wins): text vanished, undone text came back.
   * The text goes back to what the editor's model was derived from; the caller runs the editor's
   * own undo instead.
   */
  revertHistoryStep(): Promise<void> {
    return this.enqueue(async () => { if (!this.disposed && this.synced) await this.replaceText(this.synced); });
  }

  /**
   * A local agent's edit (host/agents.ts): the document's new text, computed from its current text.
   * The caller pushes the snapshot to the webview (the change is ours, not an external one).
   */
  writeAgentText(text: string): Promise<void> {
    return this.enqueue(async () => {
      if (this.disposed) throw new Error('The document has closed');
      parseDocumentText(text, this.ctx, this.relPath);
      await this.replaceText(text);
    });
  }

  /** Source view edits use the same TextDocument and parsing path as external edits. */
  applySource(text: string): Promise<ReturnType<DocSession['parseCurrent']>> {
    return this.enqueue(() => this.writeSource(text));
  }

  private async writeSource(text: string): Promise<ReturnType<DocSession['parseCurrent']>> {
    if (this.disposed) throw new Error('The document has closed');
    // Validate before replacing the TextDocument, retaining the original on a parser failure.
    parseDocumentText(text, this.ctx, this.relPath);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(this.document.uri, new vscode.Range(0, 0, this.document.lineCount, 0), text);
    if (!await vscode.workspace.applyEdit(edit)) throw new Error('VS Code could not apply the source edit');
    this.lastWritten = text;
    this.unsaved.push(text);
    return this.parseCurrent();
  }

  /** Update header lines (document settings / tracking switches) and re-serialize. */
  setHeader(body: { headerLines?: string[]; preamble?: string; set?: Record<string, string> }): Promise<string[]> {
    return this.enqueue(() => this.writeHeader(body));
  }

  private async writeHeader(body: { headerLines?: string[]; preamble?: string; set?: Record<string, string> }): Promise<string[]> {
    await this.readDisk();
    const before = this.toLyxDocument();
    const base = documentModel(lyxToPm(before), before.header.lines);
    let lines = [...this.headerLines];
    if (Array.isArray(body.headerLines)) lines = body.headerLines.map(String);
    if (typeof body.preamble === 'string') {
      const start = lines.indexOf('\\begin_preamble');
      const content = body.preamble.replace(/\r\n/g, '\n').split('\n');
      if (start >= 0) { const end = lines.indexOf('\\end_preamble', start); lines.splice(start + 1, end - start - 1, ...content); }
      else { const idx = lines.findIndex(l => l.startsWith('\\textclass')); lines.splice(idx + 1, 0, '\\begin_preamble', ...content, '\\end_preamble'); }
    }
    if (body.set && typeof body.set === 'object') {
      for (const [k, v] of Object.entries(body.set)) {
        const i = lines.findIndex(l => l === '\\' + k || l.startsWith('\\' + k + ' '));
        if (i >= 0) lines[i] = `\\${k} ${v}`; else lines.push(`\\${k} ${v}`);
      }
    }
    lines = markEditedSettings(this.headerLines, lines, Object.keys(body.set ?? {}));
    await this.writePmUpdate(base.pmDoc, lines, base);
    return this.getHeaderLines();
  }

  /**
   * Save the TextDocument, merged with what changed on disk. Resolves to how it was saved:
   * 'merged' when the file had changed (saveOver), 'merged-dirty' when the merged text is on disk
   * but VS Code still marks the document as modified; throws when the file could not be written.
   */
  save(): Promise<'saved' | 'clean' | 'merged' | 'merged-dirty'> {
    return this.enqueue(async () => {
      await this.readDisk();
      if (!this.document.isDirty) return 'clean';
      // (behind, VS Code would refuse it — and say so in a notification — before saveOver gets to it)
      if (!this.behind && await this.document.save()) return 'saved';
      await this.readDisk();   // whatever arrived since is in the document too
      if (!await this.saveOver()) return 'merged-dirty';
      this.behind = false;
      return 'merged';
    });
  }

  /**
   * VS Code refuses to save a document whose file changed after it last read it ("file modified
   * since", with a notification offering Compare / Overwrite) — also when readDisk has merged that
   * change into the document, which it always has right before: the document is then exactly what
   * belongs on disk. But VS Code does not refuse a save when the file already holds exactly what it
   * is about to write. So the text is written to the file first, and VS Code's own save then goes
   * through: VS Code takes the file as its own again and no longer shows the document as modified,
   * whichever editor is in front (checked in VS Code 1.146: no conflict, no notification).
   * VS Code compares the contents only for a text it hands over in at most three chunks of 64 KB or
   * more (190,000 characters at least): for a longer one, the file's time is set back for the moment
   * of the save — to before VS Code read it, which its check passes as well.
   *
   * It used to revert the document's editor instead. VS Code reverts only the active editor, so
   * this revealed the panel or opened the document's text first: with Codex or Claude Code editing
   * the files beside the user (each of their tracked edits is saved at once), the window jumped to the
   * OverLyX panel and files opened and closed by themselves (17 Nov 2026).
   */
  private async saveOver(): Promise<boolean> {
    const file = this.document.uri.fsPath;
    const text = this.document.getText();
    const tmp = `${file}.overlyx-tmp`;
    try { fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); }
    catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } throw new Error(`the file could not be written (${(e as Error).message})`); }
    this.diskText = text;
    if (await this.document.save()) return true;
    let stat: fs.Stats;
    try { stat = fs.statSync(file); fs.utimesSync(file, stat.atime, new Date(0)); } catch { return false; }
    try { return await this.document.save(); }
    // (not saved after all: the file gets its time back)
    finally { try { if (fs.statSync(file).mtimeMs < 1000) fs.utimesSync(file, stat.atime, stat.mtime); } catch { /* ignore */ } }
  }

  meta(): Record<string, unknown> {
    const text = this.document.getText();
    this.metaAnswered = text;
    // prewarm's, once (the editor's first request comes within seconds of the opening)
    const warm = this.warmMeta;
    this.warmMeta = null;
    if (warm && warm.text === text && Date.now() - warm.at < 30000) return warm.value;
    return this.buildMetaFor(text, this.lastParse?.text === text ? this.lastParse.result.doc : parseDocumentText(text, this.ctx, this.relPath).doc);
  }

  private buildMetaFor(text: string, lyx: LyxDocument): Record<string, unknown> {
    return sharingFileList(() => buildMeta({ ctx: this.ctx, project: this.project, relPath: this.relPath, lyx, isChild: this.isChild, fileText: text }));
  }

  /**
   * For a build: the master's file (a child builds through its master), and that file's header. A
   * markdown document is built from its LaTeX, written to a scratch directory (`texInputs`: where
   * its images are found) and set with LuaLaTeX.
   */
  buildTarget(): { absPath: string; header: LyxDocument['header'] | null; texInputs?: string } {
    if (isMarkdownPath(this.relPath)) {
      const dir = path.join(os.tmpdir(), 'overlyx-markdown', crypto.createHash('sha1').update(this.ctx.root + '/' + this.relPath).digest('hex').slice(0, 12));
      fs.mkdirSync(dir, { recursive: true });
      const absPath = path.join(dir, path.basename(this.relPath).replace(/\.[^.]+$/, '') + '.tex');
      fs.writeFileSync(absPath, markdownAsTex(this.toLyxDocument(), this.ctx, this.relPath));
      const lines = [...this.header().lines.filter(l => !l.startsWith('\\default_output_format ')), '\\default_output_format pdf5'];
      return { absPath, header: { lines }, texInputs: path.dirname(path.join(this.ctx.root, this.relPath)) };
    }
    const masterRel = this.isChild ? findMaster(this.ctx.root, this.relPath) : null;
    if (masterRel) {
      let header: LyxDocument['header'] | null = null;
      try { header = cachedParseFile(this.ctx, masterRel).doc.header; } catch { /* master unreadable */ }
      return { absPath: path.join(this.ctx.root, masterRel), header };
    }
    return { absPath: path.join(this.ctx.root, this.relPath), header: this.header() };
  }

  dispose(): void { this.disposed = true; }
}

export function headerBool(header: LyxDocument['header'] | null, key: string): boolean {
  return header ? headerValue(header, key) === 'true' : false;
}
