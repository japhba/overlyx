/** Links to a line in VS Code (packages/vscode/src/host/lineLinks.ts): which text tabs give way to the OverLyX editor. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
const h = vi.hoisted(() => ({ on: {} as Record<string, (e: unknown) => void>, groups: [] as { viewColumn: number; tabs: unknown[] }[], closed: [] as unknown[] }));
vi.mock('vscode', () => {
  class TabInputText { constructor(public uri: unknown) {} }
  class TabInputCustom { constructor(public uri: unknown, public viewType: string) {} }
  const listen = (name: string) => (f: (e: unknown) => void) => { h.on[name] = f; return { dispose() {} }; };
  return {
    TabInputText, TabInputCustom, TextEditorSelectionChangeKind: { Keyboard: 1, Mouse: 2, Command: 3 },
    Disposable: { from: () => ({ dispose() {} }) }, Uri: {}, Range: class {}, Position: class {},
    workspace: { getConfiguration: () => ({ get: () => undefined }), workspaceFolders: [] },
    window: {
      tabGroups: { get all() { return h.groups; }, onDidChangeTabs: listen('tabs'), close: async (t: unknown) => { h.closed.push(t); } },
      onDidChangeTextEditorSelection: listen('selection'), onDidChangeActiveTextEditor: listen('active'), registerTerminalLinkProvider: () => ({ dispose() {} }),
    },
  };
});
import * as vscode from 'vscode';
import { setupLineLinks, type LineTarget } from '../packages/vscode/src/host/lineLinks.ts';

const uri = { scheme: 'file', path: '/p/main.tex', fsPath: '/p/main.tex', toString: () => 'file:///p/main.tex' };
const text = '\\documentclass{article}\n\\begin{document}\nOne\nTwo\n\\end{document}\n';
const at = (line: number) => ({ start: { line, character: 0 }, end: { line, character: 0 }, isEmpty: true });
const editor = (line: number) => ({ document: { uri, getText: () => text, isDirty: false }, selection: at(line), viewColumn: 1 });
let opened: [string, LineTarget][], links: ReturnType<typeof setupLineLinks>;
const tab = () => ({ input: new (vscode.TabInputText as unknown as new (u: unknown) => unknown)(uri) });
const send = (line: number, kind: number | undefined = 3) => h.on.selection({ kind, textEditor: editor(line), selections: [at(line)] });
const settle = () => new Promise(r => setTimeout(r, 5));

describe('line links in VS Code', () => {
  beforeEach(() => { opened = []; h.closed = []; links = setupLineLinks({ isOpen: () => true, open: async (f, t) => { opened.push([f, t]); } }); });

  it('a text tab a link opened is replaced', async () => {
    const t = tab(); h.groups = [{ viewColumn: 1, tabs: [t] }];
    h.on.tabs({ opened: [t], closed: [], changed: [] }); send(3); await settle();
    expect(opened.map(o => o[1].line)).toEqual([4]);
    expect(h.closed).toEqual([t]);
  });
  it('a text tab that was there before and a link brought to the front stays, behind OverLyX', async () => {
    h.groups = [{ viewColumn: 1, tabs: [tab()] }];
    h.on.active(editor(0)); send(3); await settle();
    expect(opened.map(o => o[1].line)).toEqual([4]);
    expect(h.closed).toEqual([]);
  });
  it('one the user turns to, asked for as text, or sent to the preamble is left alone', async () => {
    h.groups = [{ viewColumn: 1, tabs: [tab()] }];
    h.on.active(editor(0)); send(3, 0); send(3, 2); await settle();   // restored, clicked into
    send(0); await settle();
    links.keepText(uri as never); h.on.active(editor(0)); send(3); await settle();
    expect(opened).toEqual([]);
    // …until that tab is closed
    h.on.tabs({ opened: [], closed: [tab()], changed: [] }); h.on.active(editor(0)); send(3); await settle();
    expect(opened).toHaveLength(1);
  });
});
