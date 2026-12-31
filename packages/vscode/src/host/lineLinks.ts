/**
 * Links to a line of a document open in the OverLyX editor, at that line. VS Code has no way (but a
 * proposed API) to hand a custom editor the line it should show:
 *  - Claude Code's links (`main.tex:42` in its panel), and other extensions', call showTextDocument,
 *    which always opens the *text* editor, and set its selection. Where OverLyX is the file's editor —
 *    by workbench.editorAssociations, or because it is open in it — a text tab that has only just been
 *    opened or brought to the front and is sent to a line by a program gives way to the OverLyX editor
 *    at that line: closed when the link opened it, left behind it when it was there before (a tab left
 *    from an earlier link took every later one).
 *  - in a terminal VS Code's own links open the custom editor and drop the line: ours take their place.
 * Text the user asked for ("Open as Text") is left alone while its tab is open;
 * so is a line of the preamble, which only the text shows. `overlyx.lineLinks` turns it off.
 */
import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { lineInBody, lineLinksIn } from '../shared/lineLinks.ts';

/** a selection set this soon after the tab opened or came to the front came with the link */
const FRESH_MS = 2500;
const DOC = /\.(tex|md|markdown)$/i;

export interface LineTarget { line: number; endLine?: number; column?: vscode.ViewColumn }

export function setupLineLinks(o: {
  /** the file is open in an OverLyX editor */
  isOpen: (fsPath: string) => boolean;
  open: (fsPath: string, at: LineTarget) => Thenable<unknown>;
}): { disposable: vscode.Disposable; /** the user asked for the text of this file */ keepText: (uri: vscode.Uri) => void } {
  const on = () => vscode.workspace.getConfiguration('overlyx').get<boolean>('lineLinks') ?? true;
  const ours = (uri: vscode.Uri): boolean => {
    if (uri.scheme !== 'file' || !DOC.test(uri.fsPath)) return false;
    if (o.isOpen(uri.fsPath)) return true;
    const ext = path.extname(uri.fsPath).toLowerCase();
    const associations = vscode.workspace.getConfiguration('workbench').get<Record<string, string>>('editorAssociations') ?? {};
    return Object.entries(associations).some(([glob, editor]) => editor === 'overlyx.texEditor' && glob.toLowerCase().endsWith('*' + ext));
  };
  const columnOf = (fsPath: string): vscode.ViewColumn | undefined => vscode.window.tabGroups.all.find(g => g.tabs.some(t =>
    t.input instanceof vscode.TabInputCustom && t.input.viewType === 'overlyx.texEditor' && t.input.uri.fsPath === fsPath))?.viewColumn;

  /** when a file's text tab was opened / a program last set the selection of its text editor (either is told first) */
  const opened = new Map<string, number>(), shown = new Map<string, number>(), sent = new Map<string, { at: number; editor: vscode.TextEditor }>(), kept = new Map<string, number>();
  const recent = (t: number | undefined) => t !== undefined && Date.now() - t < FRESH_MS;

  const redirect = async (uri: vscode.Uri): Promise<void> => {
    const key = uri.toString(), s = sent.get(key);
    if (!s || !recent(s.at) || !(recent(opened.get(key)) || recent(shown.get(key))) || kept.has(key) || !on() || !ours(uri)) return;
    const { selection, document } = s.editor, line = selection.start.line + 1;
    const fresh = recent(opened.get(key));
    opened.delete(key); shown.delete(key); sent.delete(key);
    if (!lineInBody(document.getText(), line, /\.tex$/i.test(uri.fsPath))) return;
    const endLine = selection.end.line + (selection.end.character === 0 && selection.end.line > selection.start.line ? 0 : 1);
    const isText = (t: vscode.Tab) => t.input instanceof vscode.TabInputText && t.input.uri.toString() === key;
    const column = columnOf(uri.fsPath) ?? s.editor.viewColumn;
    await o.open(uri.fsPath, { line, endLine: endLine > line ? endLine : undefined, column });
    // (unsaved changes: both stay, closing one could ask about them)
    if (fresh && !document.isDirty) for (const g of vscode.window.tabGroups.all) for (const t of g.tabs) if (isText(t)) await vscode.window.tabGroups.close(t, true);
  };
  const later = (uri: vscode.Uri) => void redirect(uri).catch(e => console.error('overlyx line link', e));

  interface Found extends vscode.TerminalLink { file: string; line: number; endLine?: number }
  const disposable = vscode.Disposable.from(
    vscode.window.tabGroups.onDidChangeTabs(e => {
      for (const t of e.opened) if (t.input instanceof vscode.TabInputText && DOC.test(t.input.uri.path)) {
        opened.set(t.input.uri.toString(), Date.now());
        later(t.input.uri);
      }
      for (const t of e.closed) if (t.input instanceof vscode.TabInputText) kept.delete(t.input.uri.toString());
    }),
    vscode.window.onDidChangeActiveTextEditor(e => {
      if (!e || !DOC.test(e.document.uri.path)) return;
      shown.set(e.document.uri.toString(), Date.now());
      later(e.document.uri);
    }),
    vscode.window.onDidChangeTextEditorSelection(e => {
      // (Command: set through the API or by a navigation; a restored view state has no kind, the user's own are Mouse and Keyboard)
      const uri = e.textEditor.document.uri;
      if (e.kind !== vscode.TextEditorSelectionChangeKind.Command || !DOC.test(uri.path) || (e.selections[0].isEmpty && e.selections[0].start.line === 0)) return;
      sent.set(uri.toString(), { at: Date.now(), editor: e.textEditor });
      later(uri);
    }),
    vscode.window.registerTerminalLinkProvider({
      provideTerminalLinks(ctx): Found[] {
        if (!on()) return [];
        const found: Found[] = [];
        for (const l of lineLinksIn(ctx.line)) {
          // (shellIntegration: since VS Code 1.93)
          const made = ctx.terminal.creationOptions as vscode.TerminalOptions;
          const cwd = (ctx.terminal as { shellIntegration?: { cwd?: vscode.Uri } }).shellIntegration?.cwd?.fsPath ?? (typeof made.cwd === 'string' ? made.cwd : made.cwd?.fsPath);
          const dirs = [cwd, ...(vscode.workspace.workspaceFolders ?? []).map(f => f.uri.fsPath)].filter((d): d is string => !!d);
          const p = l.path.startsWith('~/') ? path.join(os.homedir(), l.path.slice(2)) : l.path;
          const file = (path.isAbsolute(p) ? [p] : dirs.map(d => path.resolve(d, p))).find(f => fs.existsSync(f));
          if (!file || !ours(vscode.Uri.file(file))) continue;
          found.push({ startIndex: l.start, length: l.length, tooltip: `Open line ${l.line} in OverLyX`, file, line: l.line, endLine: l.endLine });
        }
        return found;
      },
      async handleTerminalLink(l: Found) {
        const text = await fs.promises.readFile(l.file, 'utf8').catch(() => '');
        if (lineInBody(text, l.line, /\.tex$/i.test(l.file))) { await o.open(l.file, { line: l.line, endLine: l.endLine, column: columnOf(l.file) }); return; }
        const uri = vscode.Uri.file(l.file), at = new vscode.Position(l.line - 1, 0);
        kept.set(uri.toString(), Date.now());
        await vscode.window.showTextDocument(uri, { selection: new vscode.Range(at, at) });
      },
    }),
  );
  return { disposable, keepText: uri => { kept.set(uri.toString(), Date.now()); } };
}
