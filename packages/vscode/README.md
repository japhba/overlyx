# OverLyX for VS Code

The [OverLyX](https://overlyx.app) editor as a VS Code custom editor for `.tex` files: LyX-style
WYSIWYM editing (LyX’s “what you see is what you mean”) of plain LaTeX documents — rendered text, formulas edited in place (MathJax 4,
LyX cursor model), LyX toolbars and keybindings, change tracking, notes and comment threads,
tables, floats, citations and cross-references — while **file browsing, git, search and coding
agents stay VS Code's own**. No server and no account: the extension embeds the OverLyX engine
(`@overlyx/core`) and works directly on the files in your workspace. Files written by OverLyX are
reproduced byte for byte until you change them.

## What you get

- **OverLyX editor** for `.tex` files (right-click a file ▸ *Reopen Editor With…* ▸ *OverLyX
  Editor*, or the editor-title button; the `overlyx.defaultEditor` setting makes it the default for
  every `.tex` file). The document stays an ordinary VS Code `TextDocument`:
  dirty state, Ctrl+S, autosave, git and extensions all see the same file.
- **The web client's editor, not a copy of it.** The plugins, toolbars and dialogs are the same
  code the website runs (`packages/client`), so what lands there lands here with the next release:
  autocorrect, `- ` / `# ` lists and headings, images pasted or dropped into the text, the
  delimiter size buttons, ⟪ ⟫, nomenclature entries.
- **Light / dark** button in the top bar: VS Code's theme, or a light or dark editor of your own choosing.
- **Figures reload** when their file changes on disk (a plot script ran); in the dark theme line art is shown
  light-on-dark, photos are left alone. `$…$` and `$$` type formulas the LaTeX way; `- ` / `# ` at a
  paragraph start make lists and headings. `!` / `!!` / `!!!` followed by Space make
  unnumbered headings at the same levels as `#` / `##` / `###` for the document class.
- **WYSIWYM / TeX / Split / PDF** buttons in the top bar switch views within the editor. Ctrl+S in
  TeX view applies the source and saves the file. The ruler above the page resizes the writing
  width; drag its handles or focus a handle and use the arrow keys.
- **Imported math macros** from project files update when those files change, including
  unsaved definitions in another open VS Code editor.
- **Shared figures** using `../` and `../../` paths render from parent directories. Common
  image and PDF extensions can be omitted in `\includegraphics` references.
- **Remote workspaces** route image and PDF previews through VS Code's connection to the
  extension host. Install or update OverLyX in the remote window, then reload that window.
- **New slide decks, posters and documents**: *OverLyX: New Slide Deck…*, *New Poster…* and
  *New Document…* in the command palette, or *File ▸ New File…* ▸ *Slide Deck* / *Poster* /
  *LaTeX or Markdown Document…*. Pick the size, then where to save; the file opens in the
  OverLyX editor. Slides, posters and pages are beamer files of freely placed text boxes, shapes
  and images — the same templates as the web app's *File ▸ New slides / poster / page…*.
- **Structure view** (OverLyX icon in the activity bar): the live outline — sections, floats —
  click to jump.
- **PDF view** (Ctrl+R): builds with your local `latexmk` next to the file, shows the PDF with
  build progress and log. SyncTeX both ways: Ctrl+Alt+J shows the cursor's place in the PDF,
  double-click in the PDF jumps to that place in the document.
  The **PDF** pane opens it without rebuilding, including a PDF already on disk after
  restarting VS Code; it follows builds started from the editor while the preview is idle.
  **Open beside** opens a separate VS Code PDF panel. The PDF keeps its page and zoom when
  switching views; unfinished TeX source drafts are kept too.
- **Arrange your views** with the same **WYSIWYM · TeX · PDF** controls as the website:
  click to show or hide each pane, double-click to show one alone, drag its button to
  move it, and drag the dividers to resize. The ▾ menu offers combinations, including
  all three together, **Swap sides** and **Equal widths**. Layouts survive editor reloads;
  building or syncing to the PDF keeps the other views open.
- **Interface zoom**: the **UI zoom** button offers −, + and Reset using VS Code's window zoom.
  It scales the whole interface, including toolbars and dialogs. The document and PDF retain
  their separate content zoom controls.
- **SVG editing**: right-click an SVG figure and choose **Edit SVG…** to open the layout editor
  in an overlay. **Save SVG** writes the drawing back to its file and refreshes the figure;
  Cancel keeps the file unchanged. Documents, layouts and whiteboards share the layout drawing
  controls, pen settings and stroke engine.
- **PDF files** open directly in the OverLyX PDF Viewer, using the same viewer as the website:
  page navigation, Fit width / Fit content, zoom and pinch gestures, and smart dark pages.
  Files refresh when they change on disk and work in remote workspaces. Use *Save a copy…*
  to export a PDF, or *Open With… ▸ OverLyX PDF Viewer* to choose it explicitly.
- **Comments & notes** live in the file as `%%` comment blocks (any other LaTeX tool ignores
  them); show them in the margin or the comments panel. Change tracking uses LyX's
  `\lyxadded`/`\lyxdeleted` macros.
- **Master and child documents in one view** (right-click an `\include` ▸ *Show master and
  child documents in one view*, or the *OverLyX: Show Master and Child Documents in One View*
  command): the `\include`d / `\input` files are edited below the master as one scrolling page,
  each still saved through its own file; Ctrl+S saves them all.
- **Editing a file that changes underneath** (git checkout, a coding agent, you in a split text
  editor) refreshes every open view, including cached child documents and inherited macros.
  Pending edits in separate paragraphs are merged; stale snapshots cannot restore removed text.

### Shared browser editing features

The browser and extension use the same Edit, Insert, Document and View menus, toolbar groups,
editor plugins and clipboard handlers. Changes to these shared components enter both builds;
there is no second copy to port. This includes Markdown list/heading shortcuts, autocorrection,
image/SVG paste and drop, margin drawing, the ruler, text width, settings, help and statistics.
Drawing SVGs are updated alongside editor changes, including when the TeX anchor is unchanged.

The Help menu searches commands and allows shortcut customization. In VS Code its default
shortcut is **Ctrl+Alt+Shift+P**; **Ctrl+Shift+P** and **F1** retain VS Code's command palette.
File operations, source control, history, outline and theme commands use VS Code. Online accounts,
collaboration and server AI remain browser services; the extension uses local files and VS Code agents
(whose edits can arrive as tracked changes: see *AI agents* below).

### External changes and unsaved edits

Clean files reload through VS Code without becoming dirty. If a file changes while it has unsaved
edits, OverLyX merges the new source into the buffer and preserves the unsaved draft in the
extension's global-storage `recovery` directory (the extension-host log records the exact path).
Overlapping or adjacent changed paragraphs use the new source; the saved draft retains the local
version. VS Code's normal **Compare / Overwrite** save confirmation still applies when both the
file and the unsaved buffer changed. Overwrite saves the merged buffer visible in OverLyX.

Reloading a webview requests fresh content from its TextDocument. Updating extension-host code
requires **Developer: Reload Window** so VS Code loads the rebuilt extension.

### AI agents: their edits as tracked changes

Claude Code, Codex or another agent working in your folders can make its edits of LaTeX and
markdown documents **tracked changes** when you ask for it — "…with track changes", "as suggestions":
insertions and deletions attributed to the agent, its model and you ("Claude (Opus 5.5) [Ada]"), which you accept or reject
in the editor like a collaborator's. Asked, agents also comment, and answer and resolve your comment
threads. Without such a request they edit as they always do. When the extension finds Claude Code or
Codex on this computer it asks once whether to connect them; later, **OverLyX: Connect AI Agents** /
**Disconnect AI Agents** (from the palette, no document needed). Agents started after that have the
tools of the `overlyx-local` server (`edit_document`, `write_document`, `add_comment`,
`reply_to_comment`), for any `.tex` or `.md` file. They can also **see a document as the editor shows
it** (`render_document`, read-only): the editor opened headless on your computer (it needs Chrome,
Chromium, Edge or Brave), reporting what it could not show — a formula it could not typeset, a
command it does not know, a passage kept as a TeX-code box, a missing figure or label — with its lines
in the file, and pictures of those paragraphs (or of the lines asked for). Ask an agent "this does not
render right in OverLyX" and it can look. No editor needs to be open, nor VS Code running; a
document without OverLyX's block in its preamble gets it with the first tracked change (it defines
the change marks for LaTeX).

Connecting registers a local tool server: for Claude Code with `claude mcp add-json -s user`, plus
`mcp__overlyx-local` in `permissions.allow` of its user settings so the tools run without a prompt in
every folder; for Codex a `[mcp_servers.overlyx-local]` table in `~/.codex/config.toml` (backed up to
`config.toml.bak` first) with `default_tools_approval_mode = "approve"`, Codex's counterpart, and a
marked note in `~/.codex/AGENTS.md` (Codex follows that file rather than the tools' descriptions);
disconnecting removes both. The command is VS Code's own runtime (`ELECTRON_RUN_AS_NODE=1`, no Node.js
needed) with a launcher in the extension's global storage that survives extension updates. Nothing
leaves the computer and no OverLyX account is involved. When the document is open in a VS Code
window, the edit goes through that editor — it applies to what you see, unsaved typing included, and
the document is saved — otherwise the tools change the file, and an editor merges it like any change
on disk (see above).

### Clones of OverLyX projects stay in step

Open a git clone of a project on overlyx.app (`git clone https://overlyx.app/git/<owner>/<project>.git`),
or a folder with such a clone inside it (a paper in a subdirectory or submodule of your code's
repository, up to three levels down; a deeper one as soon as you open a file of it — such a clone
asks once before its first sync), and the extension keeps it in step with the server while the
window is open: files you save reach
the project within seconds, what people write there arrives here, and your branch follows the
server's commits — no pull, commit or push. The project's history gets no commit per sync (OverLyX
commits on its own schedule; a commit you make here becomes one there, with your message). Where
you and someone on the server changed the same paragraph of a document, their text stays and yours
is a tracked change over it; other text merges by lines; what cannot merge keeps the server's
version and yours next to it as a conflict copy. A file with unsaved changes waits until you save
it. The status bar shows the state (click it to sync now, pause the folder, see the log or open the
project in the browser). **Open on overlyx.app** (the globe in the editor's title bar, or the tab's
right-click menu) opens the file in front there — a text file at the selected lines; *Copy overlyx.app
Link* copies that address, and the OverLyX editors' right-click menus copy links to a paragraph, a
formula, a slide or an object on it. No CLI and no token needed: **OverLyX: Clone Project from OverLyX…** (also
in the empty Explorer) signs you in through the browser, lists your projects and clones one into a
folder named after the project — into a folder of your code's git repository as a submodule of it
or as a clone it ignores, as you choose;
**OverLyX: Sign In… / Sign Out…** manage the sign-in, which the OverLyX CLI on the same computer
shares. A clone made some other way asks you to sign in once, unless the CLI or git already has a
sign-in for the server. `overlyx.sync.enabled` switches it off,
`overlyx.sync.servers` adds self-hosted servers. In a terminal, `overlyx sync --watch` (OverLyX CLI)
does the same; the two never run on one clone at once. A clone that lives inside the repository of
your code (a submodule, say) can share its README.md and AGENTS.md with that repository:
`overlyx repo link paper` (OverLyX CLI) — symlinks there, their contents in its commits, the clone
the source of truth.

## Requirements

- A TeX distribution with `latexmk` (and `synctex`) on the PATH for PDF preview — the editor
  itself works without one.
- Optional converters for graphics previews: `rsvg-convert`/`inkscape` (SVG), `pdftocairo` (PDF),
  `gs` (EPS), ImageMagick `convert` (everything else).

## Settings

- `overlyx.layoutDir` — LyX layout files to use (default: the copy bundled with the extension).
- `overlyx.latexmk` — the latexmk executable.
- `overlyx.sync.enabled` — keep clones of OverLyX projects in step with the server (default on);
  `overlyx.sync.servers` — further OverLyX servers besides overlyx.app.

## Where is the outline?

VS Code's built-in Outline panel cannot be fed by webview editors, so with the OverLyX editor
active it says "no outline information" — that is a VS Code limitation, not a missing feature.
The live outline is the **OverLyX Structure** view: in the OverLyX activity-bar icon, and as a
section in the Explorer sidebar while an OverLyX editor is open. A `.tex` file opened as plain
text gets native Outline and breadcrumbs from the extension's symbol provider.

## Updates

Right-click a child-document include to **Open in new editor tab** (beside the current editor),
or **Show master and child documents in one view**. The combined view includes nested children
and can also be enabled from a child document. Each file keeps its own edits and undo history;
Save writes the files independently. **Show this document only** returns to the single-file view.

Installed from a `.vsix`, the extension is not updated by VS Code. It checks the release
repository (`overlyx.updateRepo`, default `japhba/overlyx`) every five minutes and offers
newer versions (`overlyx.updates`: `prompt` / `auto` / `off`); *OverLyX: Check for Updates* runs
a check on demand. Updates install with the built-in VSIX installer and take effect after a
reload.

Extension-affecting pushes to `master` automatically build, test, and publish a
GitHub release. Website deployment is independent. See [RELEASING.md](RELEASING.md)
for versioning, source provenance, and manual workflow runs.

## Error diagnostics and privacy

When VS Code telemetry is enabled, OverLyX sends errors from the extension host and its webviews
to `https://overlyx.app/api/vscode-telemetry`. Reports contain the sanitized error and stack trace,
the OverLyX and VS Code versions, operating-system/CPU family, and whether the extension host is
local or remote. They never contain document content, filenames, workspace paths, account details,
email addresses, or stable machine/session identifiers. Distinct errors are deduplicated and kept
on the OverLyX server for the maintainers (never published; deleted 90 days after they last occurred,
see https://overlyx.app/privacy). Set `overlyx.errorReports` to false, or turn off VS Code telemetry globally,
to disable sending. The exact event schema is in `telemetry.json`; local details remain available in
the **OverLyX** output channel.

## License

GPL-3.0-or-later — the extension bundles data, icons and ported code from
[LyX](https://www.lyx.org) (GPL-2.0-or-later) and the pdf.js viewer (Apache-2.0); see LICENSE
and THIRD-PARTY-NOTICES.md, which also carries the corresponding-source offer.

## Building from source

```
npm install               # repository root
npm run build -w packages/vscode
npm run package -w packages/vscode   # → overlyx-vscode-<version>.vsix
```

## Live development

For ordinary windows on a shared SSH host, install the live VSIX and run one persistent
development service. No changes to VS Code or its installed program files are required.

From the repository root:

```
npm run build -w packages/vscode
npm run package:live -w packages/vscode -- /tmp/overlyx-live.vsix
npm run dev:service -w packages/vscode
```

The service installer uses `FAST_CACHE_DIR` for Vite's cache. It creates a user systemd service
restricted to the current hostname, enables it at boot, and restarts it after failures. User
lingering must be enabled for it to run while logged out. Inspect it with
`systemctl --user status overlyx-live`; logs go to `$FAST_CACHE_DIR/overlyx-live/service.log`.

In a Remote-SSH window, use **Extensions: Install from VSIX** to install the resulting file,
then reload that window once. The live package replaces the ordinary OverLyX extension (same
extension ID); its display name is **OverLyX (Live)**. It embeds the source checkout as the
default `overlyx.developmentPath`. Set that machine-scoped setting if you move the checkout.
Every window where this extension is enabled can use the same service. Reconnecting or opening
a new window loads the latest host bundle from the checkout. Self-update checks are disabled
in development mode.

Styles and Preact components update through Vite HMR. Editor views can be recreated while their
Yjs document, undo/redo manager, selection, header and scroll position survive. Pending document
updates are flushed before view disposal. This preserves document history during UI refreshes;
it does not promise to preserve transient dialogs or an active math-field cursor when its
component is replaced. Source changes without a safe HMR boundary request a manual window
reload instead of silently discarding the editor session. Host code and extension-manifest
changes require a window reload; manifest changes also require repackaging the VSIX.

The server listens only on `127.0.0.1:18765`. The extension uses `vscode.env.asExternalUri` for
the dev server and document bridge, resolving their addresses for each new webview. Remote-SSH
handles the connections; no fixed laptop SSH forwards or auto-forwarding setting changes are
needed. `overlyx.developmentServer` changes the address, and `OVERLYX_DEV_PORT` changes the
service's listening port. A server restart may cause Vite to reload a connected page; save
documents before deliberately restarting the service. The service stays running through SSH
disconnects.

To stop live development, stop/disable `overlyx-live.service` and install a normal release VSIX.
Clear any explicit `overlyx.developmentPath` override, then reload the affected windows.

Verification: `npm run test:live -w packages/vscode` exercises two editor clients against the
running service, checks HMR with unsaved edits, cursor position, undo/redo and reconnection.
It briefly changes and restores the editor component source. Pass a TeX file path to test that
document's formulas in the same run. `test/installedLiveTest.mjs` separately tests a normally
installed VSIX in an isolated VS Code profile under Xvfb.

### Debugger development host

Clone this repository on the computer where VS Code runs, open the repository root, run
`npm ci`, and press **F5**. The checked-in launch configuration builds the extension and opens
a second VS Code window (the Extension Development Host) with the development copy loaded.
Set breakpoints in the first window and exercise the extension in the second.

For rapid UI work, run **Tasks: Run Task → OverLyX: watch extension**. It continuously rebuilds
the extension host and webview bundles. After a rebuild, run **Developer: Reload Window** in the
Extension Development Host to load it. Changes to command/menu declarations in `package.json`
also require this reload. Stop the watch task when finished.

The website and extension live in the same repository and share `packages/core` and much of
`packages/client`: the webview imports the client's editor assembly (`editor/assembly.ts`), its
toolbars (`app/toolbars.tsx`) and dialogs directly, and `tests/parity.test.ts` fails if the webview
starts assembling an editor or toolbars of its own — put shared behaviour into the client, and only
what is specific to VS Code into `packages/vscode`. Use a branch for each piece of work, push it to GitHub, and merge through
`master`; the server and any other workstation then fetch the same commits. Before starting new
work on either machine, fetch and update from `origin/master`. Avoid editing the same branch on
two machines at once; use separate branches and merge or rebase them through Git.

Pushing extension-affecting changes to `master` automatically runs the extension checks and
publishes a new VSIX release. A local F5 session always uses your current working tree, so you do
not need to publish while iterating.

Anonymous usage diagnostics follow **VS Code Settings ▸ Telemetry Level** and
**OverLyX: Usage Statistics** (`overlyx.usageStatistics`). Usage requires telemetry level **All**;
error/crash-only levels send no usage. The editor, PDF and slide/poster views report action and
outcome categories, while the host reports commands, saves, builds and sync results. Only coarse
runtime/release information and random IDs for this activation or view load accompany them.
No document or clipboard content, file paths, account details, host names or persistent device IDs
are sent. Detailed events expire after 30 days. Disabling the setting clears pending events and
updates open views immediately. **OverLyX: Error Reports** separately controls sanitized crashes.

### Persistent live install and upstream updates

`npm run dev:service -w packages/vscode` installs the persistent live development server and a
separate `overlyx-live-update.timer`. The timer fetches `origin/master` every five minutes and
merges new upstream commits with committed local fixes. It builds and checks a separate candidate
before advancing the running checkout. Uncommitted source edits, merge conflicts and failed
checks leave the running source unchanged and appear in the **OverLyX Live** status bar.
Commit local source work before expecting automatic upstream integration. No updater pushes to GitHub.

**OverLyX: Check for Updates** runs this source update service in a live install; it never installs
a release VSIX over the live loader. Live status compares Git commits, not the loader's version.
Each source update also refreshes the live VSIX manifest so new commands and settings become
available after reloading. The service records its status in Git's `overlyx-live-status.json`; validation and activation logs
are under `$FAST_CACHE_DIR/overlyx-live/update-*`. Each is a full build, so after every check only two
stay: the one holding the live VSIX and, when a check did not get through, that check's own. The status bar offers **Reload Window**
when a new extension host is ready. UI edits still use Vite HMR, while changes requiring a full
reload are reported so the editor's in-memory undo history is not discarded automatically.
