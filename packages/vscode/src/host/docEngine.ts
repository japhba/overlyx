/**
 * What is worked out from a document's text — parsing, writing, merging, metadata — without any VS Code
 * API: in a worker thread (docWorker.ts, reached through docClient.ts), so that a pause in typing in a
 * long paper does not hold up the extension host, which every extension of the window shares (Claude
 * Code, Codex, git). The TextDocument, the file and every decision about saving stay with the session
 * (session.ts), which gives each step the text it is to work on and checks, before it writes a result,
 * that the document still holds that text.
 *
 * What is kept between steps (the last parse, the writer's cache, the file-side forms of the editor's
 * models) only saves work: an engine started afresh in the middle of a session answers the same.
 */
import { lyxToPm, getAuthors, addAuthor, type LyxDocument, type PMJSON } from '@overlyx/core';
import { primePreserveCache, type ParseTexResult, type PreserveCache } from '@overlyx/core/tex/index.ts';
import { markEditedSettings } from '@overlyx/core/tex/preamble.ts';
import { documentModel, modelKey, sameModel, modelDocument, mergeWithFile, type ChangeAuthor, type DocumentModel } from '../shared/documentModel.ts';
import { parseDocumentText, parseFragmentText, writeDocumentText, includeResolver, cachedParseFile, masterHeaderFor, sameDocumentText, markdownAsTex, forgetOpenParses, type TexContext } from './texdoc.ts';
import { buildMeta, bibEntriesFor } from './meta.ts';
import { readTextFile, resolveInside, sharingFileList } from './project.ts';

/** A document's text as the editor takes it. */
export interface Parsed { pmDoc: PMJSON; headerLines: string[]; fragment: boolean; warnings: string[] }
export interface HeaderChange { headerLines?: string[]; preamble?: string; set?: Record<string, string> }
/** An update worked into the document's text; null: it changes nothing there. */
export type Plan = {
  text: string;
  /** drawings beside the document, to write first */
  files: Record<string, string>;
  /** the file had changed too: the editor's own version of the document, for the draft that keeps it */
  draft: string | null;
  dropped: boolean;
  tracked: boolean;
} | null;

export class DocEngine {
  /** file-side forms of the models the webview may name as its base (see baseDocument) */
  private known: { key: string; doc: LyxDocument }[] = [];
  /** the document text's parse and writer output: writing into it keeps its unchanged LaTeX (core tex/preserve.ts) */
  private preserveCache: PreserveCache = {};
  /**
   * The parse of the text the document held after the last update. The next update starts from it
   * instead of parsing the whole file again (a paper of 150 KB: 100 ms and more per pause in typing);
   * dropped when a file of the project changes, since a parse reads those too (cool).
   */
  private parsedText: { text: string; parsed: ParseTexResult } | null = null;
  /** the latest parse sent to the editor: the opening reuses it while the text is the same */
  private lastParse: { text: string; result: Parsed } | null = null;
  /** the update planned and not yet written */
  private planned: { incoming: DocumentModel; rebased: boolean; current: ParseTexResult } | null = null;

  constructor(private readonly ctx: TexContext, private readonly project: string, private readonly relPath: string) {}

  private parseOf(text: string): ParseTexResult {
    return this.parsedText?.text === text ? this.parsedText.parsed : parseDocumentText(text, this.ctx, this.relPath);
  }
  private write(doc: LyxDocument, fragment: boolean, base?: string) {
    return writeDocumentText(doc, this.ctx, this.relPath, fragment, includeResolver(this.ctx, this.relPath), base === undefined ? undefined : { base, cache: this.preserveCache });
  }

  private take(text: string, r: ParseTexResult): Parsed {
    this.parsedText = { text, parsed: r };
    const pmDoc = lyxToPm(r.doc);
    const headerLines = r.doc.header.lines;
    this.remember(documentModel(pmDoc, headerLines), r.doc);
    const result = { pmDoc, headerLines, fragment: r.fragment, warnings: r.warnings };
    this.lastParse = { text, result };
    return result;
  }

  /** The text as the model + PM JSON for the webview. */
  parse(text: string): Parsed { return this.take(text, sharingFileList(() => parseDocumentText(text, this.ctx, this.relPath))); }

  /** The opening's parse: an earlier one of the same text. */
  open(text: string): Parsed { return this.lastParse?.text === text ? this.lastParse.result : this.parse(text); }

  /** Throws when the text cannot be parsed. */
  validate(text: string): void { parseDocumentText(text, this.ctx, this.relPath); }

  /** another file of the project changed: what was parsed with it is stale */
  cool(): void { forgetOpenParses(); this.parsedText = null; this.preserveCache = {}; }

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
   * base this engine never saw (a webview restored from an earlier run) is round-tripped instead.
   */
  private baseDocument(base: DocumentModel, current: ParseTexResult): LyxDocument {
    const key = modelKey(documentModel(base.pmDoc, base.headerLines));
    const hit = this.known.find(k => k.key === key);
    if (hit) return hit.doc;
    return parseDocumentText(this.write(modelDocument(base, current.doc), current.fragment).text, this.ctx, this.relPath).doc;
  }

  /** The text a webview's update makes of the document's `currentText`. Nothing is written: written() follows once the document holds it. */
  plan(currentText: string, pmDoc: PMJSON, headerLines: string[], base: DocumentModel, author: ChangeAuthor | null): Plan {
    this.planned = null;
    const incoming = documentModel(pmDoc, headerLines);
    if (sameModel(incoming, base)) return null;
    const current = this.parseOf(currentText);
    primePreserveCache(this.preserveCache, currentText, current);
    const currentModel = documentModel(lyxToPm(current.doc), current.doc.header.lines);
    if (sameModel(incoming, currentModel)) { this.remember(incoming, current.doc); return null; }
    const ours = modelDocument(incoming, current.doc);
    const known = this.baseDocument(base, current);
    // (the file is what the editor last wrote — nearly always while one types: nothing to merge)
    const { merged, dropped, tracked } = known === current.doc ? { merged: { ...ours }, dropped: false, tracked: false } : mergeWithFile(known, ours, current.doc, author);
    // the webview's authors stay known to the writer when the file's header won (a .tex names an
    // author only in their changes: one whose first change this is is in the webview's header alone)
    merged.header = { ...merged.header, lines: [...merged.header.lines] };
    for (const a of getAuthors(ours.header)) addAuthor(merged.header, a.id, a.name, a.email ?? '');
    const rebased = !sameModel(incoming, documentModel(lyxToPm(merged), merged.header.lines));
    const draft = rebased ? this.write(ours, current.fragment).text : null;
    // written into the document's text: what nobody changed keeps its LaTeX
    const { text, files } = this.write(merged, current.fragment, currentText);
    this.planned = { incoming, rebased, current };
    return { text, files, draft, dropped, tracked };
  }

  /**
   * The document holds the planned update (`text`: what it holds). `form`: the update as the file holds
   * it, where that differs (session.ts appliedForm). Null: this engine did not plan it (it was started since).
   */
  written(text: string): { headerLines: string[]; fragment: boolean; form: DocumentModel | null; rebased: boolean } | null {
    const p = this.planned;
    this.planned = null;
    if (!p) return null;
    // (the writer has read its text back to check it: that parse, when the document holds that very text)
    const readBack = this.preserveCache.base;
    const doc = readBack?.text === text ? readBack.parsed : sharingFileList(() => parseDocumentText(text, this.ctx, this.relPath));
    const after = this.take(text, doc);
    // the webview keeps `incoming` as its base unless it is sent the snapshot: its file-side form is this parse
    if (!p.rebased) this.remember(p.incoming, doc.doc);
    // the update as the file holds it (rebased: without the file's changes merged in), for the
    // editor's merge of the next snapshot (SyncLedger.baseFor) — sent only where it differs
    const form = p.rebased ? this.baseDocument(p.incoming, p.current) : doc.doc;
    const formModel = documentModel(lyxToPm(form), form.header.lines);
    return { headerLines: after.headerLines, fragment: after.fragment, form: sameModel(formModel, p.incoming) ? null : formModel, rebased: p.rebased };
  }

  /** Document settings / tracking switches, as an update of the document's text. */
  planHeader(text: string, now: string[], body: HeaderChange, author: ChangeAuthor | null): Plan {
    const before = this.parseOf(text).doc;
    const base = documentModel(lyxToPm(before), before.header.lines);
    let lines = [...now];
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
    lines = markEditedSettings(now, lines, Object.keys(body.set ?? {}));
    return this.plan(text, base.pmDoc, lines, base, author);
  }

  /** Unsaved text (`local`) and the file, both changed since `base`: their merge, written into the file's text. */
  mergeDisk(base: string, local: string, disk: string, author: ChangeAuthor | null): { text: string; dropped: boolean; tracked: boolean } {
    const parse = (t: string) => parseDocumentText(t, this.ctx, this.relPath);
    const theirs = parse(disk);
    const { merged, dropped, tracked } = mergeWithFile(parse(base).doc, parse(local).doc, theirs.doc, author);
    return { text: this.write(merged, theirs.fragment, disk).text, dropped, tracked };
  }

  /** The last of `texts` that describes the same document as `text` (sameDocumentText), or -1. */
  lastSame(text: string, texts: string[]): number { return texts.findLastIndex(t => sameDocumentText(text, t, this.ctx, this.relPath)); }

  /** The .tex text with its source map (the character range of every top-level paragraph: the source pane's cursor / scroll sync). */
  textMap(text: string): { text: string; spans: ({ start: number; end: number } | null)[] } {
    const parsed = this.parseOf(text);
    primePreserveCache(this.preserveCache, text, parsed);
    const r = this.write(parsed.doc, parsed.fragment, text);
    return { text: r.text, spans: r.spans };
  }

  /** The editor's metadata of the document (`text`; null: of its file, which is not open). */
  meta(text: string | null): Record<string, unknown> {
    const r = text === null ? cachedParseFile(this.ctx, this.relPath) : this.parseOf(text);
    const fileText = text ?? readTextFile(resolveInside(this.ctx.root, this.relPath));
    return sharingFileList(() => buildMeta({ ctx: this.ctx, project: this.project, relPath: this.relPath, lyx: r.doc, isChild: r.fragment, fileText }));
  }

  /** The bibliography the document cites from. */
  bibliography(text: string | null): ReturnType<typeof bibEntriesFor> {
    return bibEntriesFor({ ctx: this.ctx, relPath: this.relPath, lyx: (text === null ? cachedParseFile(this.ctx, this.relPath) : this.parseOf(text)).doc });
  }

  /** Pasted LaTeX as blocks of the document whose header is `header` (null: its file's). */
  clip(latex: string, header: string[] | null): { blocks: unknown[]; warnings: string[] } {
    const lines = header ?? cachedParseFile(this.ctx, this.relPath).doc.header.lines;
    const r = parseFragmentText(latex, this.ctx, this.relPath, lines.length ? lines : masterHeaderFor(this.ctx, this.relPath) ?? []);
    return { blocks: (lyxToPm(r.doc) as { content?: unknown[] }).content ?? [], warnings: r.warnings };
  }

  /** The header of a file of the project that is not this document (its master), or null when it cannot be read. */
  headerOf(relPath: string): string[] | null { try { return cachedParseFile(this.ctx, relPath).doc.header.lines; } catch { return null; } }

  /** A markdown document as a complete .tex file, for its PDF. */
  markdownTex(text: string): string { return markdownAsTex(parseDocumentText(text, this.ctx, this.relPath).doc, this.ctx, this.relPath); }
}
