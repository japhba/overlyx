/**
 * One open OverLyX custom editor: the bridge between the webview's ProseMirror document and the
 * VS Code TextDocument. The webview sends the full PM doc (debounced) after each change; we
 * serialize it with the core writer and replace the TextDocument's text (VS Code then owns dirty
 * state, save, undo at file level, git). A TextDocument change we did not cause (git checkout,
 * another editor, VS Code undo) is parsed and pushed back to the webview as a diff.
 *
 * The parsing, writing and merging happen in a worker thread (docEngine.ts); here is what touches the
 * TextDocument and the file. The document can change while the worker works (typing in a split source
 * view, git): a result is written only while the document still holds the text it was made from (settled).
 */
import * as vscode from 'vscode';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { headerValue, lyxAuthorId, type LyxDocument, type PMJSON } from '@overlyx/core';
import type { DocumentModel, SyncTag } from '../shared/documentModel.ts';
import os from 'node:os';
import type { TexContext } from './texdoc.ts';
import { EngineClient, type Asked } from './docClient.ts';
import type { HeaderChange, Parsed, Plan } from './docEngine.ts';
import { isMarkdownPath } from '@overlyx/core/md/index.ts';
import { findMaster } from './project.ts';
import { WindowUnreachable, PROBE_MS } from '../agents/handover.ts';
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
  private readonly engine: EngineClient;
  private writes: Promise<unknown> = Promise.resolve();
  /**
   * VS Code's record of the file is older than the file: it changed on disk while the document had
   * unsaved edits (VS Code reloads no dirty document) or VS Code missed the change. VS Code would
   * refuse its own save of the document as a conflict (see saveOver).
   */
  private behind = false;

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
  ) { this.diskText = this.readFile(); this.engine = new EngineClient(ctx, project, relPath); }

  get docId(): string { return `${this.project}/${this.relPath}`; }

  getHeaderLines(): string[] { return [...this.headerLines]; }

  /** Parse the current TextDocument text into the model + PM JSON for the webview. */
  parseCurrent(): Promise<Parsed> { return this.enqueue(() => this.reparse()); }

  /** `open`: an earlier parse of the same text will do */
  private async reparse(open = false): Promise<Parsed> {
    const text = this.document.getText();
    const r = await (open ? this.engine.ask('open', text) : this.engine.ask('parse', text));
    this.synced = text;
    this.isChild = r.fragment;
    this.headerLines = r.headerLines;
    return r;
  }

  /**
   * `work` on the document's text, again when the document changed meanwhile: what it answers is then
   * for the text the document holds. (Typed into all the while, in a source view beside: the fifth
   * time it is done in this thread, where nothing can change meanwhile.)
   */
  private async settled<T>(work: (text: string, engine: Asked) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const text = this.document.getText();
      const r = await work(text, attempt < 5 ? this.engine : this.engine.inThisThread());
      if (this.document.getText() === text) return r;
    }
  }

  /** the metadata worked out ahead of the editor's first request (prewarm), for the text it was read from */
  private warmMeta: { text: string; at: number; value: Promise<Record<string, unknown>> } | null = null;
  /** the text the last metadata answered was read from */
  private metaAnswered: string | null = null;

  /**
   * While the webview loads its scripts (another process), the host gets the opening ready: the
   * parse the editor starts from (in the write queue, as the opening's own parse is) and then the
   * metadata the editor asks for before it shows the text — both were done only once asked, one
   * after the other.
   */
  prewarm(): void {
    void this.enqueue(async () => { if (!this.disposed) await this.reparse(); timing('prewarm: parsed'); }).then(async () => {
      if (this.disposed) return;
      const text = this.document.getText();
      // (not when the editor asked first: meta() answered it already)
      if (this.synced !== text || this.metaAnswered === text) return;
      const value = this.engine.ask('meta', text);
      this.warmMeta = { text, at: Date.now(), value };
      await value;
      timing('prewarm: metadata');
    }).catch(() => { this.warmMeta = null; /* the opening parses and reports itself */ });
  }

  /** The opening's parse: prewarm's while the document's text is still what it read. */
  openingParse(): Promise<Parsed> { return this.enqueue(() => this.reparse(true)); }

  /** a file of the project changed (or the document did): metadata worked out before is stale */
  coolMeta(): void { this.warmMeta = null; }

  /** another file of the project changed: what was parsed with it is stale too */
  coolParse(): void { this.engine.cool(); this.coolMeta(); }

  header(): LyxDocument['header'] { return { lines: this.headerLines } as LyxDocument['header']; }

  /** Serialize the current model to .tex text. */
  async toText(): Promise<string> { return (await this.toTextMap()).text; }

  /** The .tex text with its source map (the character range of every top-level paragraph: the source pane's cursor / scroll sync). */
  toTextMap(): Promise<{ text: string; spans: ({ start: number; end: number } | null)[] }> { return this.engine.ask('textMap', this.document.getText()); }

  /** The bibliography the document cites from. */
  bibliography() { return this.engine.ask('bibliography', this.document.getText()); }

  /** Pasted LaTeX as blocks of this document. */
  clip(latex: string) { return this.engine.ask('clip', latex, this.headerLines); }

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
    // (an update that came in before the editor was closed is written still, while the worker had the one before it)
    const diskChanged = await this.readDisk();
    const { push, form } = await this.writePlan(await this.settled((text, engine) => engine.ask('plan', text, pmDoc, headerLines, base, this.changeAuthor())));
    return { push: diskChanged || push, form };
  }

  private async writePlan(plan: Plan): Promise<{ push: boolean; form: DocumentModel | null }> {
    if (!plan) return { push: false, form: null };
    if (plan.draft !== null) {
      const draft = this.preserveDraft(plan.draft);
      // the file's side replaced a paragraph the editor had changed (both changed it): the user is told where theirs is
      if (plan.dropped) this.onDropped?.(draft);
      else if (plan.tracked) this.onTracked?.();
    }
    this.writeSidecars(plan.files);
    await this.replaceText(plan.text);
    const text = this.document.getText();
    const after = await this.engine.ask('written', text);
    // (its worker was replaced in between: the editor gets the document as it is)
    if (!after) { await this.reparse(); return { push: true, form: null }; }
    this.synced = text;
    this.isChild = after.fragment;
    this.headerLines = after.headerLines;
    return { push: after.rebased, form: after.form };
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
      let at = this.unsaved.lastIndexOf(disk);
      if (at < 0 && this.unsaved.length) {
        // (the texts are nearly the same and most differ in more than whitespace: only those that do not go to the engine)
        const bare = disk.replace(/\s+/g, '');
        const near = this.unsaved.map((t, i) => ({ t, i })).filter(x => x.t.replace(/\s+/g, '') === bare);
        const hit = near.length ? await this.engine.ask('lastSame', disk, near.map(x => x.t)) : -1;
        if (hit >= 0) at = near[hit].i;
      }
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
    // (a clean document VS Code did not reload has nothing unsaved: it takes the file's text)
    const merge = await this.settled(async (local, engine) => this.document.isDirty && local !== this.diskText && local !== disk
      ? { local, ...await engine.ask('mergeDisk', this.diskText, local, disk, this.changeAuthor()) } : null);
    if (merge) {
      const draft = this.preserveDraft(merge.local);
      if (merge.dropped) this.onDropped?.(draft);
      else if (merge.tracked) this.onTracked?.();
    }
    const text = merge ? merge.text : disk;
    await this.replaceText(text);
    this.diskText = disk;
    this.unsaved = text === disk ? [] : [text];
    // a save of our own text (auto save, Ctrl+S) changes the disk but not the document: nothing to push
    const changed = reopened || this.document.getText() !== this.synced;
    if (changed) await this.reparse();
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
  externalChange(): Promise<{ pmDoc: PMJSON; headerLines: string[] } | null> {
    return this.enqueue(async () => {
      const text = this.document.getText();
      if (this.disposed || text === this.lastWritten) return null;
      // VS Code changed our own write cosmetically (whitespace trimmed / final newline on save): the
      // document is the same — re-parsing and pushing it would undo what was typed since
      if (this.lastWritten !== null && await this.engine.ask('lastSame', text, [this.lastWritten]) === 0) { this.lastWritten = text; return null; }
      const { pmDoc, headerLines } = await this.reparse();
      return { pmDoc, headerLines };
    });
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
      const before = this.document.getText();
      await this.engine.ask('validate', text);
      // (computed from the text the document held: typed into meanwhile, it would be overwritten)
      if (this.document.getText() !== before) throw new Error('The document changed while the edit was made: read it again');
      await this.replaceText(text);
    });
  }

  /** Source view edits use the same TextDocument and parsing path as external edits. */
  applySource(text: string): Promise<Parsed> {
    return this.enqueue(() => this.writeSource(text));
  }

  private async writeSource(text: string): Promise<Parsed> {
    if (this.disposed) throw new Error('The document has closed');
    // Validate before replacing the TextDocument, retaining the original on a parser failure.
    await this.engine.ask('validate', text);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(this.document.uri, new vscode.Range(0, 0, this.document.lineCount, 0), text);
    if (!await vscode.workspace.applyEdit(edit)) throw new Error('VS Code could not apply the source edit');
    this.lastWritten = text;
    this.unsaved.push(text);
    return this.reparse();
  }

  /** Update header lines (document settings / tracking switches) and re-serialize. */
  setHeader(body: HeaderChange): Promise<string[]> {
    return this.enqueue(() => this.writeHeader(body));
  }

  private async writeHeader(body: HeaderChange): Promise<string[]> {
    await this.readDisk();
    await this.writePlan(await this.settled((text, engine) => engine.ask('planHeader', text, this.headerLines, body, this.changeAuthor())));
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

  meta(): Promise<Record<string, unknown>> {
    const text = this.document.getText();
    this.metaAnswered = text;
    // prewarm's, once (the editor's first request comes within seconds of the opening)
    const warm = this.warmMeta;
    this.warmMeta = null;
    if (warm && warm.text === text && Date.now() - warm.at < 30000) return warm.value;
    return this.engine.ask('meta', text);
  }

  /**
   * For a build: the master's file (a child builds through its master), and that file's header. A
   * markdown document is built from its LaTeX, written to a scratch directory (`texInputs`: where
   * its images are found) and set with LuaLaTeX.
   */
  async buildTarget(): Promise<{ absPath: string; header: LyxDocument['header'] | null; texInputs?: string }> {
    if (isMarkdownPath(this.relPath)) {
      const dir = path.join(os.tmpdir(), 'overlyx-markdown', crypto.createHash('sha1').update(this.ctx.root + '/' + this.relPath).digest('hex').slice(0, 12));
      fs.mkdirSync(dir, { recursive: true });
      const absPath = path.join(dir, path.basename(this.relPath).replace(/\.[^.]+$/, '') + '.tex');
      fs.writeFileSync(absPath, await this.engine.ask('markdownTex', this.document.getText()));
      const lines = [...this.header().lines.filter(l => !l.startsWith('\\default_output_format ')), '\\default_output_format pdf5'];
      return { absPath, header: { lines }, texInputs: path.dirname(path.join(this.ctx.root, this.relPath)) };
    }
    const masterRel = this.isChild ? findMaster(this.ctx.root, this.relPath) : null;
    if (masterRel) {
      const lines = await this.engine.ask('headerOf', masterRel);
      return { absPath: path.join(this.ctx.root, masterRel), header: lines && { lines } };
    }
    return { absPath: path.join(this.ctx.root, this.relPath), header: this.header() };
  }

  /** The .tex file a build of this (LaTeX) document compiles: its own, or its master's. */
  buildPath(): string { return path.join(this.ctx.root, (this.isChild && findMaster(this.ctx.root, this.relPath)) || this.relPath); }

  dispose(): void { this.disposed = true; this.engine.dispose(); }
}

export function headerBool(header: LyxDocument['header'] | null, key: string): boolean {
  return header ? headerValue(header, key) === 'true' : false;
}
