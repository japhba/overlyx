# OverLyX in depth

Everything the [README](README.md) summarises, in full: features, the `.tex` format,
architecture, self-hosting, development and tests.

A web-based, LyX-like, collaborative WYSIWYG editor for LaTeX documents — an Overleaf/LyX
blend.

* **Plain `.tex` files are the source of truth.** A document is an ordinary LaTeX file that any
  editor, Overleaf or `latexmk` understands; OverLyX reads it into a LyX-style document model
  (paragraph layouts, insets, formulas) driven by LyX's own layout files, renders it as you type
  and writes it back — a file that was written by OverLyX is reproduced byte for byte until
  somebody edits it. Whatever the model has no place for (unknown commands, environments,
  `\verb`, TikZ, …) is kept verbatim as raw LaTeX and stays editable. Change tracking lives in the
  file as LyX's `\lyxadded{author}{time}{…}` / `\lyxdeleted{…}` macros (defined in a managed
  block of the preamble, shown or hidden in the PDF by a setting), notes and comment threads as
  `%% @note` / `%% @comment` comment blocks that every other LaTeX tool ignores. See *The .tex
  format* below. Import `.lyx` files or zipped LyX projects from the landing page's **LyX documents**
  tab, **Import from LyX** on the project list, **File ▸ Import from LyX**, or the file browser's
  **LyX⇩** button / folder menu. Before sign-in, the selected files wait in the browser through
  the sign-in round trip. A zip retains child documents, graphics and bibliography paths; originals
  are kept and editable documents become `.tex`. Imports into existing projects get a new folder;
  output collisions are rejected. Compressed `.lyx` files work too. **File ▸ Export ▸ Download LyX**
  exports the current live document; **LyX project with figures** exports the project's live documents,
  rewrites child references to `.lyx`, and includes its assets. The project list has the same LyX
  download. Exports use the LyX 2.4 format and omit OverLyX-only settings. Existing `.lyx` files
  in the file browser and `scripts/import-lyx.ts` remain importable as before.
* **WYSIWYG without compiling.** Text, insets, floats, tables and math render as you type.
  Formulas (inline and display, `equation`/`align`/`gather`/`multline`/…) are edited in place
  and rendered with MathJax 4; document macros (`FormulaMacro` insets, preamble `\newcommand`/`\def`,
  `\input{macros}` files, child documents; a `\mathpalette\helper{…}` becomes TeX's `\mathchoice`
  over the four styles) render immediately. In VS Code a document in a sub-folder reads its
  `\input{../macros}` and `../refs.bib` from anywhere in its workspace folder (`TexContext.readRoot`,
  `host/texdoc.ts readablePath`); bbold's `\mathbbold` is drawn as `\mathbb`. Formulas are typed the LaTeX way
  too: `$` opens an inline formula, `$` inside it closes it (Space does not leave such a formula —
  `$r \ll d$` types as written), `$$` opens a display formula, and
  Backspace in the empty formula gives the typed dollar back as text (the way to type a literal
  `$`; in TeX code and listings the dollar is always a character). In a formula opened by typing
  (`$`, `$$`, `\begin{equation}` in the text — also on slides) `^`, `_` and a command's argument
  without `{` take one token, as in TeX: `$O(n^2)$`, `$x^2+y^2$`, `$x^\alpha y$`, `\frac12`,
  `\mathbb R^n`, `\sqrt[3]{x}` are what they would be in a `.tex` file, `x^12` is x¹2 and `x^2^3`
  is x^{2^3}; Backspace right after such a token goes back in and takes it, and in an empty script
  removes the script (`core/math/cursor.ts` `tokenDone`, `MathCursorHost.typingTex`). Formulas
  opened with Ctrl+M, the toolbar or a click keep LyX's rule: the cursor stays in a script until
  → or Space. The math toolbar's ( )↑ / ( )↓
  grow and shrink the delimiter pair around the cursor (`( )` → `\big` → `\Big` → `\bigg` →
  `\Bigg` → `\left…\right` and back). A script on a macro whose definition ends in a script
  (`\q := q_{a}`, typed `\q^x_y`) is drawn greedily on screen — `x` above the `q`, `y` appended to
  the `a` — where TeX hangs both off the right of the whole `q_a`; the LaTeX is unchanged.
* **Multi-user editing** (Yjs CRDT, per-user undo, live cursors) with automatic and named
  **versions** (diff & restore).
* **Autosave and offline editing** (Google-Docs style): there is no Save button — every edit goes
  to the server over the WebSocket and is written to the `.tex` file 1.5 s after the last change
  (the status bar shows *Saving…* / *All changes saved*, confirmed by the server). Every opened
  document is mirrored in the browser (IndexedDB), so it opens instantly the next time and can be
  read and edited without a connection; a service worker keeps the app itself available offline.
  Offline edits sync automatically when the connection is back and merge with what others did in
  the meantime (CRDT), and an external change of the file (git, another editor) only replaces the
  paragraphs that actually changed. See *Offline mode* below.
* **History** (the owner, 14 Nov 2026: "an integrated version control interface from which we can
  easily diff and restore"; `app/history/`): one pane for the versions of every kind of file the
  server keeps versions of — LaTeX and markdown documents and articles (the right sidebar's
  *History* tab, formerly *Versions*), decks, posters, web pages and boards (a pane beside the
  editor) — opened from the panels' bar at the left (the clock), *File ▸ Version history…* or
  *View ▸ History*. Its timeline groups the store's versions (server `versions`: automatic ones at
  most every ten minutes of editing, the last 60 kept; named ones; the state before a restore or a
  change on disk, which the 60 do not push out; offline edits) by day, runs of automatic ones within 45 minutes as one *editing
  session*, with the people who were there in their author colours (`shellutil.authorColorOf`, by
  name). *Name this version…* keeps the file as it is now; *Name…* on a version names it, which
  makes an automatic one a kept one (`PATCH /api/docs/<id>/versions/<vid>`). A version opens its
  comparison (`HistoryDiff.tsx`, Esc closes) with now or with any other version: the changed
  passages of the source, side by side or in place, the changed words marked (`textdiff.ts`: lines
  first — common ends skipped, then an LCS — then words in each changed passage); for a deck or
  poster first the slides that changed, came or went (`slidediff.ts`), each drawn before and after
  in a frame without scripts (`sandbox="allow-same-origin"`, the other slides taken out, `<base>` the
  deck's `/ol-d/` folder for its pictures — math stays TeX there, the runtime does not run).
  *Restore this version* replaces the whole file as before (server `restoreVersion`: loaded as a
  diff of the live document, the state before kept as a version) and *Undo* in the pane restores
  that; *Restore this part* (against now) puts one passage back (`POST …/versions/<vid>/part`,
  server `history.ts replacePassage`: a splice of a deck's text, a LaTeX/markdown source loaded as a
  diff — refused with 409 when the passage changed meanwhile), undone the same way. Both are edits
  of the live Yjs document that collaborators see at once, not overwrites of the file; they are not
  on the editor's Ctrl+Z (the server made them), hence the pane's Undo. The *Whole project* tab
  (`GET /api/projects/<p>/history`) lists recent versions across the project's files and the files
  deleted since whose versions the store still has; *Restore file* writes the newest one back
  (the ordinary text write). Above them, where the project has its git repository, its recent
  commits (`GET /api/projects/<p>/history/git`, `history.ts gitChanges`: OverLyX's own commits of
  people's edits and pushes from elsewhere) with the files each added (A), changed (M) or deleted
  (D) — every kind of file, figures too; a text file opens the comparison of that commit's change
  (`…/history/git/<hash>/file?path=…[&parent=1]`), and a deleted one comes back as it was before
  that commit (`POST …/history/git/<hash>/restore`, only where no file is now). End-to-end encrypted projects: their versions are decrypted in the
  browser, so they compare and restore whole; naming, parts and the project tab need the server to
  read them and are not offered. The VS Code extension has no History (its files are in the user's
  own git there; the pane lives in the web app's shell). Binary files and plain text files have no
  versions in the version store; the git history above has them.
* **Cross-references read as the PDF prints them** in the Modern interface — "Figure 1", "(2)",
  "Section 3.1", "Theorem 2", by the reference's command and the package that writes it (`\ref`
  the number, `\eqref` in parentheses, `\autoref` hyperref's names, `\cref`/`\Cref` cleveref's,
  formatted ones prettyref's or refstyle's by the label's prefix; `\pageref` a `#` mark, the editor
  having no pages), the label on hover; a label found nowhere is LaTeX's "??" as a warning, one in
  another file of the project shows its label. Classic keeps LyX's chips ("Ref: fig:cost"). The
  numbering walk (`plugins/numbering.ts`) records what each label names — LaTeX's `\@currentlabel`
  where it stands, within its group — and puts it on the references (`spec.olRef`;
  `editor/refdisplay.ts` makes the text, `nodeviews/leaf.ts` shows it); typing inside a paragraph
  maps those decorations, a structural change (a figure inserted above) walks again. The counters
  number as the document's class and preamble say (`numbering.ts counterScheme`, read when the
  settings change: book/report by chapter, `\numberwithin`, `\newtheorem`'s shared and `[section]`
  counters, one counter per float type, a longtable's caption a table's, `\tag`, subequations).
  Where the editor cannot know the PDF's number it shows the label instead of claiming one: a
  child document's counts (they continue its master's — "#" on its captions, theorems and
  formulas), sections of classes that number them their own way (IEEEtran, REVTeX), a label inside
  raw TeX; `\pageref`'s and `\vref`'s page is "#".
* **Notes and comments**: LyX-style notes (Note / Comment / Greyed out) and OverLyX comment
  threads (author, time, replies, resolve) are kept in the `.tex` file as `%%` comment blocks.
  On screen a note is a yellow sticky and a greyed-out part a quiet grey box. A comment thread is a
  **chip** in the text — a small yellow speech bubble with the number of messages — and its **card**
  (avatar, name and time per message: the header paragraph `Name (time):` stays as text in the file,
  `numbering.ts` decorates it, `styles.css` draws it; ✓ in the corner resolves, a *Reply…* field at
  the foot) opens while the cursor is in the thread (`editor/plugins/commentui.ts` marks it
  `cm-active`): as a popover under the chip, over the text (placed by `plugins/margin.ts`, the line
  does not move), or highlighted in the margin column (*View ▸ Notes & comments in the margin*,
  Google-Docs style). A click on the chip opens the thread at its last message; Escape or Ctrl+Enter
  go back to the text; a message of one's own left empty (a reply just started, a new comment nothing
  was written into) goes when the cursor leaves the thread. A new comment is a **draft** until the
  cursor leaves it (`markCommentDraft` in `insertComment`, class `cm-draft`): its card has *Cancel* ·
  *Comment* at the foot, as Google Docs' new comment, and neither the ✓ nor the Reply field — people
  clicked the ✓ to post what they had written, which resolved it, and the comment left the text
  (18 Nov 2026). Resolving puts the cursor back after the
  thread's marker (Ctrl+Z undoes it; the Comments panel can reopen it). A thread is a point in the text
  (`%% @comment` has no range): commenting on selected text keeps the text and anchors the thread
  right after it (`editor/commands.ts insertComment`).
* **Figures keep up with their files**: the server watches the projects (chokidar) and tells the
  open editors over the project's event stream (`/api/projects/:p/events`, `{"kind":"graphics"}`)
  when a graphics file is rewritten — a plot script ran, an upload landed — and the image reloads
  in place (the URL carries the file's mtime). The browser's EventSource gives up for good on an
  answer that is not 200, which is what Caddy gives for the ~20 s of a deploy's restart, so until
  5 Dec 2026 this stream — and Tandem's and the agent panels' — went silent in every open tab at
  every deploy; now a stream that was open is opened again (1 s … 30 s apart, at once on `online`,
  the tab's return or a sign-in; client `eventstream.ts`), and after a gap the project's
  subscribers hear `files` and `settings` to read again what changed meanwhile. In the dark theme figures get an iOS-style *smart
  invert*: a plot or diagram (dark strokes on a light or transparent ground, judged from a small
  canvas copy of the pixels, `figureinvert.ts`) is shown light-on-dark with a CSS filter, a
  photograph keeps its colours; *Figures too* in the theme switch's menu (`prefs.invertFigures`)
  switches it off — see *Smart invert* below.
* **+ New** (start page, `NewProjectDialog` in `app/Home.tsx`): a *Document*, *Slides*, a *Poster* or
  an *Empty project*, each made in a project of its own named like it (`main.tex` from the template;
  slides / poster as an HTML deliverable in `slides/` or `poster/`) and opened right away. It replaced
  a "+ New project" prompt that left newcomers looking for where slides come from. A project without
  documents (`ProjectRootPanel`) offers *+ New document*, *+ New slides* and *+ New poster*.
  Slides offer three open styles and posters offer twelve, also available in File ▸ New:
  MIT EvenBetter landscape (48 × 36 in PowerPoint), MIT EvenBetter figure sketch (48 × 36 in
  Illustrator), MIT EvenBetter portrait (36 × 48 in PowerPoint), Metropolis (16:9), Focus (16:9)
  and CambridgeUS (4:3). Two additional project-derived poster layouts reproduce the 2026 Bernstein A0 portrait and ICML 1210 × 910 mm landscape designs, with replacement analytical content. Their millimetre geometry is recorded in `core/src/html/project-posters.ts`. Posters 6–12 (`symposium-*`, `core/src/html/symposium-posters.ts`) replicate seven 2026 research-symposium posters (a MATS symposium gallery, the maintainer's own among them) closely — page size, grid, bands, boxes, colours, type sizes, figure places, measured in inches from their PDFs (`pdftotext -bbox`, the rendered page) — with every word lorem ipsum, no people, logos as outlined places and placeholder figures with made-up values (`lorem-charts.ts`). Their sources' serif titles and monospaced labels are set in the reader's serif / monospace (no further font is bundled); a body set wider than the bundled faces is a size up, so lines hold as many characters. The chooser credits them as "Layout after a MATS 2026 symposium poster". (Poster 6 of the morning of 17 Oct, a #betterposter central statement, was withdrawn the same day: `starterupdates.ts` `RETIRED` removes untouched copies, keeping a version, and a later poster whose folder holds another example waits until it is free.) Posters reproduce the published bands, figure panels, colours and
  typography from [MIT BE Communication Lab's EvenBetterPoster resources](https://github.com/MIT-BECL/Poster_Resources)
  (CC0-1.0, `License-Templates`), described in [their article](https://mitcommlab.mit.edu/be/2023/09/27/toward-an-evenbetterposter-improving-the-betterposter-template/).
  Slides reproduce [Metropolis](https://github.com/matze/mtheme) (CC BY-SA 4.0),
  [Focus](https://github.com/pcafrica/focus-beamertheme) and
  [CambridgeUS](https://github.com/josephwright/beamer/blob/main/base/themes/theme/beamerthemeCambridgeUS.sty)
  (GPL v3 or later). Every HTML file credits its source and license. Analytical teaching examples
  replace source placeholder artwork; there are no MIT logos or copied research results.
  Bundled fonts make each HTML file portable: Anodyne, OverLyX's own sans-serif (the default of blank decks
  since 21 Dec 2026; its variable Latin faces, weight 100–900, width 62.5–100 % and optical size 6–72 at the
  normal grade, ~0.9 MB in the HTML), Instrument Sans (blank posters and PowerPoint imports; its full variable
  faces, weight 400–700 and width 75–100 %), Carlito, Fira Sans and CMU Sans (SIL OFL), and DejaVu Sans (a subset of
  fonts-dejavu-core 2.37; Bitstream Vera and Arev licences, which allow subsetting under a name without "Bitstream",
  "Vera" or "Arev"). The deck font picker and Edit theme embed these choices; Text ▸ Typography sets weight, width
  (`font-stretch`, a variable font's wdth axis), letter spacing, small caps, figures and ligatures, on objects or
  on selected words. Every font stack names open fonts only, ending in a generic family
  (`tests/open-fonts.test.ts`);
  fonts not embedded in the HTML carry a warning about machine-dependent fallbacks in the editor,
  presenter view, `render_page` and PDF.
  Carlito replaces the posters' Calibri with matching metrics. `scripts/gen-template-fonts.py`
  regenerates their embedded font faces. `core/src/html/scientific.ts` and `scientific-posters.ts`
  are the shared source; `npx tsx scripts/gen-scientific-starters.ts`
  refreshes the scientific example files in `templates/starters/web` (`--previews` also renders chooser thumbnails
  using the built runtime, `--previews=<id>,…` only those templates' — its layout check, `report()`, should list no issues). On startup, registered old HTML starters whose text, equations,
  figures and styling still match the shipped example (allowing whitespace, author-placeholder
  and guide changes) are refreshed, with the previous source kept in version history. Meaningfully
  edited files and deleted projects or documents are preserved; new variants never overwrite a folder.
  Baselines in `templates/starters-legacy` cover both the original web examples and the first
  scientific release. Deleted variants are not recreated during a scientific-to-scientific refresh. The Bernstein and ICML 2026 poster examples are added once to existing example projects, with per-account markers in `starter_projects`; existing folders are preserved and later deletions are respected.
  The default project is named *Example: slides and posters*. Its retired web-page example is
  removed from unchanged existing copies (including checking persisted edits), with a manual
  version retained; edited web pages or folders with added files are preserved. Custom project
  titles stay unchanged.
  Real poster references include MIT's [annotated acetate-metabolism poster](https://github.com/MIT-BECL/Poster_Resources/blob/master/Annotated_Examples/48x36_Vertical_Example_withAnnotations.pdf),
  [four annotated undergraduate posters](https://mitcommlab.mit.edu/be/wp-content/uploads/sites/2/2016/08/Annotated-Undergraduate-Poster-Examples-2024.pdf)
  and [bend-forming space structures](https://mitcommlab.mit.edu/aeroastro/wp-content/uploads/sites/11/2025/10/Research-Poster-Annotated-Example-1.pdf).
* **The start page** lists the user's projects, then those shared with them, each most recent first:
  the later of when they last opened a document of it (`user_doc_state` *opened*, every open; the
  activity log for older history) and when a file of it last changed; the card says which
  (“opened 3 min ago”, “changed 2 days ago”; `app/recency.ts`). Every card has **Open** (a project
  without documents opens on a small page of its own with *+ New document*, `ProjectRootPanel`) and
  **Download**: the whole project as a .zip (`GET /api/projects/<key, URL-encoded>/zip`, view rights,
  without `.git` and LaTeX's build byproducts; `server/src/zip.ts` writes it). The Git dialog
  has the same link.
* **Searching the start page** (`app/HomeSearch.tsx`, `app/homesearch.ts`, `homesearch.css`): a box
  over the projects filters them as one types — every word typed must be found in a project's name,
  its owner (name or user name) or the path of one of its files, in any order and case; words found
  only among the files put those files on the project's line (marked), so a click opens the one
  looked for. **`/`** puts the cursor in the box (as on Google Drive and GitHub; not while typing
  elsewhere), **↑ ↓** choose a project (outlined), **Enter** opens it (the first found file, or the
  file it reopens on), **Esc** empties the box. **Inside files** (or `Ctrl/⌘+Shift+F` on the start
  page) searches the text of all the projects one can open at once with the project search's engine:
  `GET /api/search?q=…&case=1&word=1&regex=1` (`projectsearch.ts searchAllProjects`: one worker job over
  every project's files, the projects opened or changed lately first, three lines per file, 300
  files at most; projects opened as an administrator left out; a project of which only folders or
  files are shared is searched there only, `roleAt`). End-to-end encrypted projects cannot be read by
  the server: they are named in the results as not searched. ↑ ↓ Enter move through the matches.
* **A project's files, most recent first** (`app/filesort.ts`, `FileSortSwitch.tsx`): the documents
  listed under each project on the start page and on a project's own page (`ProjectRootPanel`) are
  in the order *Recent* — the later of when the file last changed and when this person last opened
  it (`/api/projects` gives `opened`, path → time, from `user_doc_state` *opened*;
  `userSettings.ts openedFilesByProject`) — or *Name* (the main document first, as before). The
  *Files: Recent · Name* switch beside the list/grid switch is remembered per browser (`ol.fileSort`).
* **Questions are in-app dialogs**, never the browser's `prompt()`/`confirm()`/`alert()`
  (`uiPrompt`/`uiConfirm`/`uiAlert` in `app/Dialogs.tsx`, one `DialogHost` per shell, VS Code
  webview included): Enter accepts, Esc cancels, the proposed text is selected. A new file or
  document whose name exists asks again for another name. Insert ▸ Child document… lists the
  project's documents to `\include`/`\input`, or creates a *new child document* (an empty fragment)
  and includes it.
* **Import from Overleaf** (start page, and the landing page for visitors who have no account yet): paste the links of the projects to bring over and an
  Overleaf Git token — each ticked project is cloned by the server from `git.overleaf.com` into a
  new project (Overleaf's Git access, paid and institutional plans; history and `origin` are kept,
  the token is passed to git through `GIT_ASKPASS` and never stored) — or upload the zip Overleaf's
  *Menu ▸ Download ▸ Source* produces (every account; several at once). Overleaf has no API that
  lists projects, so the selection is made from pasted links. `server/zip.ts` is a small ZIP reader
  (central directory, deflate) with a traversal-safe extraction. The download of a whole project
  list ("Overleaf Projects -N items.zip", one zip per project inside) is recognised as a bundle:
  every project in it becomes a project named after its zip (`bundledZips`). On the landing page
  (*Coming from Overleaf?*, `app/OverleafStart.tsx`) the zips (or links + token) are parked in
  IndexedDB (`app/pendingImport.ts`), survive the Google round trip, and the start page imports
  them the moment there is an account and opens a lone project's document; guests cannot import.
* **PDF** via `latexmk` on the document's own `.tex` file (plus the child documents it inputs),
  with `-f`: an error TeX recovers from (an undefined macro) does not stop it before bibtex / biber
  and the reruns, so the first build of an imported paper has its citations and references (not
  "??" until a second build); embedded graphics (SVG/PDF/EPS/…) are rendered to PNG for the editor and downloadable as PNG,
  and formats pdflatex cannot include are converted to PDF for the build. PDF builds start on
  request (Ctrl+R, the toolbar or the PDF pane) or **by themselves** (Overleaf's auto compile: the ▾
  beside *View PDF*, or *Settings ▸ Editor ▸ PDF* — off, *while the PDF is shown* (the default) or
  *always*, which keeps a public PDF link current; a delay after the save, 1 s by default). An
  automatic build starts when the document was saved after the PDF was written, never while a build
  runs (the client asks again when it is done and the document is still newer), never twice for the
  same save (a failing document is not rebuilt in a loop, a cancelled build is not restarted), and it
  is quiet: no message, the log does not open. Builds run as **background jobs**: `latexmk` runs
  `nice`d with at most `OVERLYX_MAX_BUILDS` (2) in parallel (XeTeX or LuaTeX when the document uses
  non-TeX fonts or asks for them via its default output format), the PDF pane shows the phase /
  elapsed time / last log line in a small note floating over the pages (a thin line runs along the
  top — nothing moves) and has a *Cancel* button, and a build keeps running if you switch documents
  or tabs (the pane picks it up again). The pane follows a build by asking for its status
  (`app/buildwatch.ts`, shared with the extension's preview): every second while a job is queued
  or running, not at all otherwise; the watch belongs to the open document and ends when it is
  left; a 4xx answer (the document is not this person's to see) ends it too, and only a server that
  could not be reached is asked again, 3 s … 30 s apart. A request while a build is running re-builds once more
  afterwards with the latest content (`requestBuild`; an automatic request never does, so several
  open editors reacting to the same save do not build twice). **How old the PDF is** stands in the
  pane's bar (“✓ built 2 min ago”, amber *· outdated* once the document was saved after it, red after
  errors) and in the status bar, also with the pane closed (a click shows the PDF and rebuilds an
  outdated one); the build status carries the PDF file's time (`pdf_at`) and the server's clock
  (`now`), so the age is right whatever the browser's clock says (`app/pdfstatus.ts`).
  A TeX magic comment in the first lines (`%!TEX TS-program = lualatex`, `% !TeX program =
  xelatex`) names the engine; without one, `fontspec` (LyX's *use non-TeX fonts*) means XeTeX, the
  LyX output format *pdf5* LuaTeX, everything else pdfTeX. A `latexmkrc` in the document's
  directory is honoured, except that preview-continuous mode is switched off (`-pvc-`); no other
  latexmkrc is read (`-norc`: not one a build left in its directory or HOME — LuaTeX's Lua writes
  files, and latexmk read `./latexmkrc` and `~/.latexmkrc` by itself). Builds run with TeX's full
  shell escape, so **minted** (Pygments), the `svg` package (Inkscape) and TikZ externalisation work as
  on a desktop: a build that may read a latexmkrc runs the project's own code anyway (Perl, one line of
  which turned shell escape on), so this gives its people nothing new. A document shared for editing
  on its own (its build reads only itself, no latexmkrc) keeps TeX Live's restricted list; minted there
  fails with a plain explanation at the top of the errors (`export.ts programNote`), as it does when the
  server lacks Pygments.
* **Copy & paste** keeps every inset: a paragraph copied and pasted elsewhere (or into another
  OverLyX tab) still has its citations, cross-references, labels, formulas, tables and figures; the
  plain-text form of the clipboard is the document's source — in a `.tex` document the LaTeX the
  file has for the selection (`\section{…}`, `\emph{…}`, environments, `\footnote{…}`), in a
  markdown document the markdown — written by the writers that save the files
  (`editor/clipsource.ts`; tracked deletions and comment threads left out; the writer and, for
  LaTeX, LyX's layout files via `/api/e2e/lyxlib` — the VS Code bridge serves them too — load when
  something is first selected; until then, in `.lyx` documents and for table cells it is
  `cliptext.ts`'s LaTeX-ish plain text). The other way round, LaTeX (and in a markdown document,
  markdown) pasted as text arrives as structure, also when it comes with a code editor's
  highlighting HTML (VS Code: `cliphtml.ts isCodeHtml`); HTML from a web page or another editor pastes as
  LyX content (headings, bold/italic/typewriter, lists — numbered ones as Enumerate, Google Docs'
  `<li><p>` items too —, tables). Several blocks pasted into the middle of a paragraph split it and
  land as paragraphs: ProseMirror's content fitting never wraps them into an inset (the only inline
  node that holds paragraphs — a Note by default, missing from the PDF) or a table, which
  `core/src/schema.ts` marks as not generatable; pasted into an empty paragraph they replace it, so the
  first keeps its layout (a pasted heading stays a heading: `editor/plugins/paste.ts pasteBlocksIntoEmpty`). **Rows of a table** (any cell
  selection — drag across cells, Shift+click, Shift+↓) paste as in LyX (`InsetTabular::pasteClipboard`):
  cell by cell from the cursor's cell, overwriting, with rows and columns added past the table's end;
  cut empties the cells, and outside a table they paste as a new table. Ctrl+V, the right-click menu
  and the toolbar's Paste take the same way (`editor/clipmenu.ts pasteFromClipboard` feeds the async
  clipboard's HTML through the editor's paste handling). **Rows of a formula** (`align`, `eqnarray`,
  matrices) copy as `x&=1\\y&=2` and paste into a formula as rows (`MathCursor.paste`, LyX's
  InsetMathGrid LFUN_PASTE): Enter at the end of the last row opens an empty row, ← its first cell,
  and the pasted rows fill it and are added below; what a formula cannot grow for (`$…$`) is kept in its last cell.
* **Safe with the file on disk.** The `.tex` file is written atomically (temporary file + rename,
  fsync'ed). If somebody else wrote the file meanwhile (git, another editor, Overleaf), that
  change is merged *three-way* at paragraph level before we write: only the paragraphs they changed
  are taken over, edits made here in other paragraphs are kept (the disk wins where both changed
  the same paragraph). A document whose file was deleted is closed and its content kept as a
  version instead of being silently re-created. Renamed or deleted in the explorer (`fileops`), an
  open document is written first and then closed (`DocManager.closeUnder`: the moved or trashed file
  has the typing of the last seconds), and what the store keeps under its name — History, public
  PDF link, publishing target, last build and its directory, each person's folds, notices
  (`db.ts DOC_TABLES`) — follows a rename (`filesMoved`); a copy is made of the document as it is
  (`saveUnder`). Every editor that has a renamed or moved document open — whoever renamed it and
  each co-author — is told its new id just before the close (WebSocket message 9, `MSG_MOVED`, close
  reason "document moved") and opens it there (App's `onGone`); after a deletion the tab goes on to
  another document of its folder. A large deletion keeps the previous content as a
  version; the writer refuses to replace a document with something that is not a LyX document.
  Damaged files (an unterminated inset, unknown tokens, latin-1 bytes) open and are written back
  structurally complete.
* **Saving keeps the file as it is where nothing changed** (`core/src/tex/preserve.ts`). A save
  writes the document *into the text the file holds*: every paragraph nobody edited keeps its own
  LaTeX byte for byte (hard line breaks, comments, the author's macro spellings, CRLF line ends),
  and so do the preamble and the glue between paragraphs; only edited paragraphs are written by
  the writer, and a document setting changed in the dialog is merged into the preamble line by
  line. A file without a managed block gets one (right before `\begin{document}`) only when the
  content comes to need a package or macro the file does not load, or uses something only the
  block defines (layout objects, the change-tracking macros); a block is removed when it would
  hold nothing but the settings line, and otherwise kept as the file has it while the content
  needs the same (below). A co-author's `git diff` after one typed word shows that paragraph, not a
  reformatted file. How: the parser records where every body paragraph came from
  (`ParseTexResult.sources`), the writer where it wrote each one (`spans`); paragraphs are matched
  by the writer's text for them, and the base's glue is kept where the writer's glue is the same;
  the base text a rewritten paragraph replaces must open and close the same environments and
  groups as the writer's text in its place (else more is rewritten: a `\begin{center}` in one
  paragraph and its `\end{center}` after the next go together). The result is always parsed again and must give the document being saved (or, where the writer
  itself does not reproduce a paragraph it wrote, what a full rewrite reads back as); otherwise
  more is rewritten, in the end the whole file — never worse than writing it all. Every save path
  goes through it: the server (`server/src/docwork.ts renderDoc`, so autosave, MCP edits, agent
  turns, restores), and the VS Code extension (`DocSession`, against the TextDocument's text). Costs
  one extra parse per save; the base's parse and writer output are cached per document between saves.
* **The first edit leaves the preamble, the settings line and the neighbours alone** (21 Nov 2026;
  `tests/tex-firstsave.test.ts`: the starters, the welcome document and synthetic documents shaped
  like real ones, unedited save byte for byte and a one-word edit changing only its line; on
  copies of 62 of the owner's documents the unedited save went from 54 to 62 identical, a one-word
  edit from 38 to 48 of 48 staying in its paragraph, one inside a float from 8 to 30 of 30 changing
  one line). These rules make it so. *What the preamble implies
  is derived, never written*: the settings a preamble's packages imply where the settings line does
  not say (natbib / biblatex, hyperref, cleveref, fontspec → built with XeTeX, `\bibliographystyle`,
  babel's language; `tex/parse.ts`) take effect at every open — also in a file OverLyX wrote whose
  preamble gained a package since (by hand, from an agent, from git) — but are not written into
  the settings line (until 21 Nov the first save wrote them there, a different engine in the diff),
  so removing the package again takes them back. (An imported LyX document whose
  `\input{preamble}` loads fontspec under `\ifxetex` is therefore built with XeTeX, as before;
  `% !TeX program = pdflatex` or the font settings choose otherwise.)
  *The file's managed block is the file's* (`preserve.ts splitOuter`): kept byte for byte while the
  writer writes the same block for the base and the new document — what a newer OverLyX would write
  there (or no longer writes: `\usepackage{amstext}`, a doubled `\addbibresource`, hyperref for a
  PDF setting) waits until the content needs something new; then the settings line changes key by
  key (`mergeSettings`) and the other lines by a three-way merge, the writer's whole block (with the
  file's settings line, merged the same way) only where that does not merge or where the file's
  block lacks a definition the body uses (a co-author's `\lyxadded` from git). *A paragraph's
  source takes its alignment environment's closer along* (`\end{center}`, as the writer's span takes `\par\end{center}`), so text right
  after a centred table is edited without rewriting the table. *An edited paragraph is its own
  source with the change made to it* (`preserve.ts patchSource`): the writer's text for it before
  and after the edit are compared token by token, and each changed stretch is replaced where it
  lies in the file's text (found by aligning the writer's text with the file's: blanks and `\\` /
  `\tabularnewline` count as alike) — so a word changed in a hard-wrapped paragraph changes that
  line and keeps the line breaks, and one changed in a caption, a cell or a formula keeps the
  float's frame, the other rows, `\renewcommand{\arraystretch}`, `\\` row ends, a formula's other
  lines and `\end{center}` as the file has them. Only paragraphs that pair one for one with the
  file's are patched (one split or joined is written whole), and a change of more than half of a
  paragraph is written whole; the result is verified like a kept paragraph, else the paragraph is
  written whole, on one line. And the writer knows what packages load (`tex/preamble.ts
  providedFeatures`: hyperref and biblatex load url, amsmath amstext, …): `\path{…}` in a
  document with hyperref adds no `\usepackage{url}`.
* **One document's work never stalls the others** (`server/src/docpool.ts`, `docworker.ts`). Making
  a save's text, opening a document, merging a change on disk, an agent's edit (parse, merge,
  tracked diff) take seconds for a big paper — on the server's single event loop that stalled every
  user of the instance (10 papers saving at once: 0.2 s; an 850 kB thesis being edited: 5 s; an
  agent editing it: 20 s and more). This work runs in `OVERLYX_DOC_WORKERS` worker threads (default:
  the cores less two, 1–4; `0` does it on the main thread as before). Each keeps a mirror Y.Doc of the
  open documents of the projects it serves (all documents of a project share one worker: a master
  includes its children's live state), brought up to date with the CRDT updates the main thread
  sends along with each request; it answers with the text, or with the CRDT update an edit made,
  which the main thread applies (`docwork.ts` holds the functions both sides run; tests compare
  their bytes). The main thread keeps the CRDT, the files and the database, and does each change of
  a document in turn (`OpenDoc.exclusive`): `saveToFile` resolves once the file holds the state of
  the call; edits that arrive while a save's text is made leave the document dirty and outside that
  save's *All changes saved*; a change written to the file meanwhile is merged before writing (a
  file that changes again during each of three rounds is not written over: the save fails for the
  moment, *the file kept changing on disk*, and retries); a file deleted meanwhile is not re-created.
  A file removed for good (still gone 1.5 s later) closes its document: its text is kept as a
  version *file removed on disk* and its stored state is dropped, so a later file of that name opens
  as it is (the state used to be merged into it). A document whose save took a while (seconds, a big one)
  is saved at most every other such period while people type in it; an idle one still 1.5 s after
  the last change. A client's first sync of a document over 100 kB is encoded by the worker too,
  and a big document opened from its file is applied in steps. A worker that dies is replaced and
  its mirrors rebuilt from the main thread; five deaths in a minute put the work back on the main thread.
  A request that runs past two minutes (`docpool.ts REQUEST_LIMIT_MS`; the longest real one takes
  seconds — a 1.4 MB document's tracked agent edit 20 s) is stuck: it would hold every document's
  saves and stored states behind it, so the worker is ended and replaced the same way, that request
  fails (`WorkerTimeout`) and the ones behind it go to the new worker. A stuck request is not a
  death (the main thread would hang on it). The same request about the same document would hang the
  worker again at each save retry, reconnect or agent's call, so it is paused for that document
  (`docs.ts pauses`: 5 min, doubling up to an hour while it keeps running too long; forgotten when it
  ends): meanwhile it fails at once (`DocumentPaused`) — a save says *Could not save* and is tried
  again when the pause is over, its edits still stored (encoding the state is never paused). An open
  the worker could not do (gone twice, too slow) fails without touching the stored state (an unsaved
  one would be lost to a fresh open), and the editor reconnects (close 1013) instead of being told the
  document is gone (4004).
* **Edits are not lost to a failed save or a restart** (`server/src/docs.ts`). Every edit is stored
  in the database (the Yjs state, `ydocs`) within a second and written to the file 1.5–10 s later.
  With each state the table `ydocs_saved` says whether the file has it (`saved`: nothing changed
  since the last save or load) and, when it does not, the file text the state was based on (`base`,
  stored once per version of the file). An open that finds an unsaved state — the server was killed
  between the two, or stopped while a save kept failing — keeps it, instead of loading the file over
  it (which reverted the edits, and the revert reached every editor that reconnected), and writes it
  to the file; a file changed meanwhile (git, the sync, an agent) is merged in three-way against
  `base`, as a change on disk while the document is open is (`DocManager.openUnsaved`; on the main
  thread and in the document worker alike). A saved state opens as before. When a document's stored state and the parse of its unchanged file differ at open (a parser change
  between deploys), the file is merged into the state — and that merge is stored right away; it used
  to be made again at every restart as new operations, and an editor that had synced an earlier
  round brought that copy back (text twice). A document is unloaded only when its file holds all of
  it (`DocManager.settle`): one whose save keeps failing (a full disk, permissions), whose file was
  just removed, or which got edits during its last save stays in memory; a reset or a project closed
  keeps what could not be written as a version (*edits not written to the file before …*). A failing
  save retries every 15 s, and its editors' status
  bar says *⚠ Could not save* with the reason in plain words (the saved message, type 3, carries it
  after the snapshot; empty once a save succeeds again). A change on disk merged into the open
  document (`mergeFileText`) wins where it and unsaved typing here changed the same paragraph; the
  document as it was here is then kept as a version *before a change on disk* (as HTML pages already
  did), so the typing can be restored from the history. Typing in a *neighbouring* paragraph — or a
  new paragraph inserted next to the one the file changed — is kept since 21 Nov 2026 (the owner's
  decision): `core/lyx/merge.ts mergeApart` applies each side's changes inside a region `mergeLyx` grew
  over touching changes, where it used to take the disk's side whole (also for an old copy's offline
  edits, `mergeLegacy`, and in the VS Code extension). Laying same-paragraph typing over the disk's
  text as a tracked change is not done here. An empty
  inline formula is written as `${}$`, which the parser reads back as the empty formula (`$$` opened
  display math in TeX and in the parser, joining paragraphs on reopen). Tests:
  `docs-unsaved-state` (and `-worker`: a kill, a failed save then a restart, the normal path, a file
  changed while closed — for .tex and .md), `docs-open-merge-stored`, `docs-failed-save`,
  `docs-disk-merge-version`, `tex-empty-formula`. HTML pages and boards: next paragraph.
* **Decks, posters, web pages and boards survive a crash too** (21 Nov 2026, `server/src/docs.ts`,
  `filemerge.ts`). The same `ydocs_saved` row, with its `base`, is stored for them; an open that finds
  an unsaved state (`DocManager.openHtmlCold` / `openBoardCold` → `rescueUnsaved`) keeps it and writes
  it, instead of loading the file over a deck's edits (and instead of keeping a board's without ever
  writing them, or dropping them when the board file had changed). A file changed meanwhile is merged
  three-way against `base`, as a change on disk while the document is open is: an HTML text first by
  the one changed region (as before), else **by lines** (`mergeLines`, diff3 like `git merge-file`:
  lines only one side changed are that side's, lines both changed — or adjacent changes with no
  unchanged line between — take the file's); a board **by object** (`mergeObjects`: the objects the file
  changed are taken, those changed here kept, one changed on both sides takes the file's). Wherever
  the file's version won over an edit here, the document as it was is kept as a version *before a
  change on disk* in History. An unsaved state stored before this (no `base`) whose file changed is
  kept as a version *unsaved edits from before a restart*, and the file is loaded. A board file that is
  not a board's JSON any more (half written by another tool) is ignored instead of emptying the board.
  HTML articles are documents (`OpenDoc`) and were covered already. Tests: `docs-unsaved-deck-board`,
  `filemerge`.
  **Written at the start, not only at the next open** (`server/src/rescue.ts`): five seconds after
  the server listens (it does not wait for this), `writeRescuedEdits` looks for the states stored
  unsaved within the last 30 days (`ydocs_saved.saved = 0`), most recent first, and opens each through
  the same path an open takes — so it is kept, merged with a file changed meanwhile, and written —
  then closes it again unless somebody is editing it by then. Until then a LaTeX build, git, the sync
  and the VS Code clones saw the older file. One document at a time; a state or file over 32 MB, an
  end-to-end encrypted project, a document open already and a file that is gone are skipped; 60 s per
  document and 3 minutes in all, the rest is written at its next open as before. One log line per
  document (`[rescue] <id>: written` / `skipped …` / `failed …`) and a summary; nothing in it throws
  (errors are logged). Test: `docs-rescue-startup` (with document workers).
  **People are told** (`server/src/docnotices.ts`, client `app/disknotice.ts`): wherever a change on
  disk won over edits made in the editor and those were kept as a version — the versions *before a
  change on disk* and *unsaved edits from before a restart*, for documents, decks and boards alike — a
  notice is recorded (tables `doc_notices`, `doc_notices_seen`) and sent over the document's WebSocket
  as message 8 (JSON: notice id, document, version id, `kind` `disk` / `restart` / `stale`, how many
  places both changed, when). The editors connected at the time get it at once; everybody else with
  edit access gets it at their next open of the document within 7 days; each person once (viewers made
  no edits and are not told). The editor shows a small card at the bottom right, not a dialog: what
  happened in plain words ("… was changed outside the editor today at 14:32 (by another program, git
  or an agent) while edits made here were not saved yet. Both were combined; where both had changed
  the same thing (one place), the file's version was kept. The version from here is in History as
  “Before a change on disk”.") with **Show in History**, which opens History comparing that version
  with the file as it is now (`HistoryPanel`'s `focus`), and × to dismiss. The VS Code extension
  edits its local synced copy and never holds a server document's unsaved edits, so it has nothing to
  be told here (its edits reach the server through the sync, which merges as tracked changes).
  Test: `docs-notices`.
  A stop or crash stores every open document's unsaved state before it saves (section "Running",
  the systemd unit), so the service's `TimeoutStopSec` (20 s) cutting a slow `saveAll` off loses nothing
  any more: the next start writes the rest.
* **Sharing** (Google-Docs model): a project is private to its owner until it is shared. The owner
  invites people by username or e-mail address as *viewers* or *editors* (an e-mail that has not
  signed in yet is kept as an invitation and bound to the account on its first Google sign-in —
  OverLyX sends no e-mail, so after *Add* the dialog says so and hands over the project's address to
  send them, `data-share-added`), or
  makes share links (`#/<owner>/<project>/<path>?share=<token>`, table `share_links`): any number,
  each with the role picked in *New link…* for good — another role is another link, so a link
  handed out never gives more than it did — and each turned off on its own (✕; who came in
  through it, `project_members.link_token`, goes too unless the owner keeps them). A link means *anyone*: a visitor without an account
  lands in the document straight away as a **guest** — `POST /api/share/:token/accept` (outside
  the authenticated router) creates a temporary account ("Anonymous Otter", `users.is_guest`,
  same-origin only, ≤ 30 per address and hour — an IPv6 address counted by its /64, as by every
  per-address limit: sign-in, git, the VS Code reports, OAuth registrations; ratelimit.ts
  `addressKey`) and sets the session cookie; the client shows a *Sign in* button top right with
  a dismissable callout (`app/Guest.tsx`) suggesting Google sign-in to keep the project. Guests
  act only inside the projects their links opened and get no tour. What they may reach is an
  allow-list (`guests.ts guestMay`, applied once in index.ts; everything
  else under /api answers 403 "Sign in to do this", so a new route is closed to guests until it is
  listed): their projects' and documents' routes (their role checked there as everybody's) but not
  the AI's, and the built-in agent only on a key an editor lends to guests (`agent.ts guestAgent`: their own
  threads, reading that project only; gone when they sign in, `forgetGuestAgent`), the encrypted projects' routes, and what the editor around them reads
  (fonts, avatars, snippets, empty settings) — no projects, imports, tokens, agent, library,
  connections, problem reports or administration of their own, and nothing that spends the
  server's keys (AI, Whisper, the literature search): a guest is free to make, so what is open to
  guests is open to anybody. `/api/ai/status` tells a guest's editor there is no AI. The list
  matches regardless of case and trailing slash, as Express routes (the deny-list before 5 Dec 2026
  let `POST /api/PROJECTS` through). Signing in — Google or password — while holding a guest cookie moves the guest's link
  memberships and activity to the account and deletes the guest (`access.ts adoptGuest`; the
  guest's open editors are kicked to reconnect); `/api/auth/google?next=#/…` returns to the
  document afterwards (the landing page's Google buttons carry the current hash). Guests older than
  the session are pruned at startup (`pruneGuests`). `OVERLYX_SIGNUP=invited` instances admit no
  guests (the link asks to sign in). Viewers can read and compile but every change is refused
  — in the UI, on the API and on the WebSocket. (On the API every route says what it needs where it
  is registered: `needProject` / `needPaths` / `needReach` in index.ts, and for a document's routes
  `/docs/<id>/<action>` `docaccess.ts needDoc('view' | 'edit')`, the id being the route's own match
  — `tests/docs-routes.test.ts` lists each one's role; until 28 Nov 2026 one gate in front of them
  all split the id from the action with a list of actions kept by hand, which had fallen behind the
  routes.) Administrators (`OVERLYX_OWNER_EMAIL`, or
  `is_admin` in the database) do **not** see other people's projects: the start screen lists them
  under *Administration*, and *Open as administrator…* grants owner rights for one hour — logged in
  that project's **activity log**, which its owner sees in the Share dialog together with who
  opened, built, pulled, pushed or changed the sharing (`GET /api/projects/:p/activity`). A
  directory without an owner in a namespace is adopted by that namespace's account, one put at the
  top level by hand moves into the instance owner's namespace. An address this account may not open —
  the document's metadata answered 403, or the visit of the address's project 404 (neither the
  account's nor public — or no such project: the server says both alike) — shows **No access** in the
  editor's place (`app/NoAccess.tsx`): whose project it is (the owner's username is in the address),
  the account signed in, what the owner does (add the username in Share), a request ready to copy and
  send (OverLyX passes none on), *Use another account…*; coming back to the tab asks the project list
  again and opens the address once it is shared. *File ▸ Share project…*, the 👥
  button in the file browser, or the start screen. Anyone with a Google account may sign in (they only see their own and shared projects);
  set `OVERLYX_SIGNUP=invited` to allow only e-mails that were invited to a project.
* **Folder and file shares** (`server/src/foldershares.ts`, 12 Nov 2026): one folder — or one file — of
  a project shared on its own — right-click it in the file browser ▸ *Share Folder…* / *Share File…*,
  or the project's Share dialog ▸ *Or share only this file… · its folder…* (`app/Share.tsx
  FolderShareDialog`), or `overlyx share <owner>/<project>/<folder or file> [--role view|edit] [--with
  USER|EMAIL]`, which prints the link (a script, e.g. a meeting recorder's hook, sends it on). A file
  shared alone is just that file: the pictures, bibliography and \input files beside it are not
  shared (share the folder for those). People added there are rows of
  `folder_members`, links name the folder in `share_links.path`; whoever comes in that way reaches the
  folder and nothing else. Deny by default: they are never in `project_members`, so `roleFor` — and
  with it git, search, the zip, MCP, the agent, Google Docs/LessWrong, sharing, the activity log —
  does not know them; only what asks about a path lets them in (`access.ts roleAt`: the folder's
  files, documents over the WebSocket, `/docs` routes, builds and PDFs unless the document is built
  through a master outside the folder, pictures, decks' frames; `index.ts needPaths` / `needReach`).
  `..` and links on disk reach nothing outside the folder; the project list, document metadata and
  bibliographies show them the folder's files only, without the project's people. The shared folder
  itself can't be renamed or deleted by them; renamed by the owner, its shares follow. Someone who has
  the project already gets no folder share: a folder link only lands them in the folder (a viewer of
  the project can be made an editor of one folder). A folder shared **for editing** is built as a
  project of its own (`confinedRoot`): the builds, typeset snippets and printed pages of its documents
  see only that folder (sandbox, TEXINPUTS, converted pictures, a sandbox home of its own), so its
  editors cannot `\input` the rest of the project into a PDF they can read — documents there can't
  use files outside it; a file shared for editing alone is built from itself alone (no pictures or
  child documents beside it, no latexmkrc). A build directory whose root changed starts empty
  (`.overlyx-root`). The same holds for a deck, poster or web page there, in everybody's editor, PDF
  and export, the owner's too: its scripts are written by the folder's editors and run with the
  token of whoever opens the page, so that token reads the folder only (`deliverables.ts
  pageToken`; `../figures/plot.pdf` outside the folder does not load). Not for end-to-end encrypted projects (shared whole). The project's Share
  dialog lists them under *Shared folders and files*.
* **Public projects** (Share dialog ▸ *Public*, like a public repository on GitHub): anyone may
  view the project at its own address (`https://<server>/#/<owner>/<project>/<path>`, no token)
  and `git clone` / pull it without credentials; editing and pushing still need an account the
  owner added as an editor. `projects.public`; `roleFor` gives everyone `view` on it (a narrowed
  sign-in only within its projects). The client asks `POST /api/public/:project/visit` (outside
  the authenticated router) for an address of a project it does not list: a public one is noted as
  a hidden `via = 'public'` membership (`access.ts joinPublic`) so that it is on the visitor's list
  under *Shared with you* — not among the people in the Share dialog, which counts them — and a
  visitor without a session comes in as a guest (also on `OVERLYX_SIGNUP=invited` instances: the
  owner made it public). An address naming only the project lands on its main document (main.tex,
  another LaTeX document, an `index.html` deck or page, markdown). Making it private again removes
  those memberships (people who came in through the share link meanwhile keep theirs). Anonymous
  git fetches are logged as *Someone pulled with git*; `git-receive-pack` always asks for credentials.
* **Project addresses** (`core/src/projectKey.ts`, `server/src/namespaces.ts`): projects live in
  their owner's namespace, like repositories on GitHub. The project *thesis* of the account *jan* is
  `jan/thesis` — its directory `<projects dir>/jan/thesis`, its documents `jan/thesis/<path>` — and
  that is also its URL: `https://<server>/#/jan/thesis/main.tex` opens the same document for
  everybody who has access, so a link from the address bar can be sent to a collaborator as it is
  (someone without access needs the share link). Two accounts can each have a *thesis*. The same key
  names the git remote (`/git/jan/thesis.git`), the MCP connection (`/mcp/jan/thesis`, the keys
  `list_projects` returns) and the REST routes (`/api/projects/jan%2Fthesis/…`, one path segment as
  the client sends it; `/api/projects/jan/thesis/…` works too). New projects (start screen, Overleaf
  import, CLI, MCP `create_project`) are created in the creator's namespace; the welcome project is
  `<user>/welcome`. Handing a project to another account (`POST /api/projects/:p/share/owner`) moves
  it into the new owner's namespace. Until 25 Sep 2026 projects were top-level directories with one
  global name (`/root/projects/thesis`): at startup every such project moves into its owner's
  namespace together with everything that names it — the rows of every table, document ids, build
  directories (`moveFlatProjects`, journalled in `project_moves` so an interrupted move is finished
  at the next start). Every earlier name stays an **alias** (`project_aliases`): old links (the
  client asks `GET /api/resolve?id=` and rewrites its URL before opening the document), git remotes
  (`/git/thesis.git`), MCP clients (`/mcp/thesis`, `project: "thesis"`, fetch ids) and API calls keep
  working. The VS Code extension keys its local folders the same way, `local/<folder name>`, so the
  shared editor code reads document ids alike.
* **Public PDF link** (Share dialog ▸ *Public PDF link*, per document; also 🔗 *Public link* in
  the PDF panel): `https://<server>/pdf/<token>/<name>.pdf` serves the document's latest build to
  anyone, no account — the address a personal web page links its CV to. The last PDF is served at
  once; when the project's files are newer than the build, a rebuild is queued in the background
  (at most one a minute per document), and a document that was never built is built while the
  first reader waits (`server/pdflinks.ts`, table `pdf_links`; ETag / 304, `?download=1`, no frame
  restrictions so the PDF can be embedded elsewhere; fetches are counted for the owner). Turning
  the link off kills the address; turning it on again keeps the token people already point at.
  **Publishing into a GitHub repository** (administrators; `GITHUB_PUBLISH_TOKEN`, a fine-grained
  token with *Contents: read & write* on the target repositories): after every successful build
  the PDF is committed to `<owner>/<repo>` at a path (a Hugo site's `static/uploads/cv/cv.pdf`
  keeps its old address) through the Contents API — one request, no clone, nothing committed when
  the file is byte-identical; failures show in the dialog with *Push now* (`server/pdfpublish.ts`,
  table `pdf_publish`).
* **Links to a place** (`client/src/editor/permalink.ts`, GitHub's *Copy permalink*): the right-click
  menus copy an address that opens the file at the place right-clicked and marks it (yellow, until the
  next click or key) — **Copy link to this paragraph / heading / formula / picture / table / the
  selected text** in documents, **to line 12 / lines 12–20** in the text editor, **to page 3** in a
  project's PDF, **to this slide / this object** in slides, posters and web pages, **Copy link** to a
  file in the file browser. The place is a query after the file's address: a document's place is its
  label where it has one (`?goto=sec:intro`), else a quote — `?text=<its first words>` with
  `&end=<its last words>` for a long one, `&before=<the words before it>` (and `&n=<k>`) when the
  first words recur — so co-authors' edits elsewhere never move it (Chrome's *Copy link to
  highlight*); a formula is quoted as its `$…$`, a picture as `\includegraphics{…}`; words edited
  away since: the longest beginning still there is marked, and said. Text files: `?line=12-20`;
  PDFs: `?page=3`; decks: `?slide=3&obj=2.1` (the object's place among the slide's elements, then
  selected). In the web app a popup asks who may open it first (`app/CopyLinkDialog.tsx`): *People
  with access* (the plain address, saying who they are) or — the owner only — *Anyone with the link can
  view / edit*, which makes a new share link with that role and puts its token in front of the place
  (`?share=<token>&text=…`; joining keeps the rest of the query, App.tsx `shareLanding`). In the VS Code extension
  the same entries copy the overlyx.app address when the folder is a synced clone (sync.ts
  `webPlaceOf`, core `webFileAddress`), and **Open on overlyx.app** (the 🌐 in the editor title bar,
  the tab's menu; *Copy overlyx.app Link* in a text editor's right-click menu: with the selected lines)
  opens the file there. The OverLyX editors have it as a button of their own too, *Open in browser*
  (`vscode/src/webview/OpenOnWeb.tsx`: the document's top bar and *File* menu, at the cursor's
  paragraph as its link would quote it, with the panes as shown; a deck's toolbar, at the slide shown)
  — VS Code's title bar actions are easy to miss and can be hidden. The host opens only addresses
  on the server the folder is synced with (`openOnWeb` / `dlOpenOnWeb` messages).
* **Every project is a git repository** you can clone, pull and push from your own machine
  (*File ▸ Git repository…* or *Git…* on a project card):
  `git clone https://<server>/git/<owner>/<project>.git` with your username and your **account access
  token** created in that dialog (or your OverLyX password; Google accounts have no password). The project directory
  is the working tree, so desktop LyX, OverLyX and git all work on the same files. OverLyX commits
  what people edit in the browser by itself — five minutes after the last change (at most half an hour
  apart while editing goes on) and always
  right before a clone, pull or push (attributed to the people who edited, as
  `<username>@users.noreply.<server>` — never their account email, which would show to everyone who
  can clone and makes GitHub refuse a push from users who keep theirs private; `commitEmail` in
  `server/git.ts`) — so the repository is
  never behind the editor; *Commit now* in the dialog commits at once with a message of your own. A
  `git push` goes straight into the project (the checked-out branch is updated in place; open
  documents merge the change like an external save; uncommitted changes in files the push does not
  touch are kept — a push that would clash with one is refused, and a push behind what OverLyX
  committed meanwhile has to `git pull` first, as usual). Viewers can clone and pull but not push.
  The downloadable CLI adds a `gh`-style import path for work that already exists locally:

  ```sh
  curl -fsSL https://overlyx.app/install-cli.sh | sh      # then: sign in through the browser (offered)
  overlyx auth login --host https://overlyx.app --username NAME --with-token
  overlyx repo create my-paper --source . --push     # creates <your username>/my-paper
  # shorthand, and safe to retry after a failed first push:
  overlyx repo push . --name my-paper
  ```

  `overlyx build <owner>/<project>/<file>.tex` compiles a document on the server like the PDF button
  (`POST /git/api/build`; errors `file:line`, exit code 1 on failure, `--pdf FILE` fetches
  `GET /git/api/pdf`, `--log`), and `overlyx restore <owner>/<project> <commit>` puts the whole
  project back to an earlier commit (`POST /git/api/restore`). Both use the account token and roles
  (restore needs edit access). `restoreProject` in `server/git.ts` (also *Restore* next to each commit
  in the Git dialog, `POST /api/projects/:p/git/restore`, and the MCP tool `restore_project`) commits
  what is pending, reads the commit's tree into index and working tree (`read-tree -u --reset`: files
  it lacked are removed, ignored build products stay), commits that on top — nothing is rewritten, so
  a restore is undone the same way — and open documents take the restored text over.

  **Synced clones** (10 Oct 2026; CLI 0.7.0, `server/sync.ts`, the engine in `cli/bin/overlyx.js`
  "sync"): a clone stays in step with the project both ways without anybody pulling, committing or
  pushing. The VS Code extension does it by itself for every workspace folder whose git remote is a
  project on overlyx.app (or on a server in `overlyx.sync.servers` or signed in with the CLI) while
  the window is open (`host/sync.ts`: status bar item, *OverLyX: Sync Now / Pause / Resume / Show
  Sync Log / Take the Server's Version of This Folder…*, a one-time notice, `overlyx.sync.enabled`
  switches it off). *Take the Server's Version* (also in the status bar item's menu and on the notice
  about files git put back; `overlyx sync --take-server [--yes]` in a terminal) puts a clone whose sync
  went wrong right: a modal says which files it replaces and removes, files unsaved in an editor and
  files that were only ever here are left alone, and every version it replaces is copied first into
  `.git/overlyx-sync/kept/<time>/` — *Undo* on the notice afterwards puts them back (`restoreKept`;
  they then reach the server as edits). A sync out of step for ten minutes (`STOP_NOTICE_MS`:
  offline, an error, paused by git, another branch or an older checkout — not "synced by another
  window", the engine's `status.cause` `lock`, and not the user's own Pause) is said once in a
  notification (*Sync Now* / *Show Log*), not only by the status bar; back in step, a status bar
  message says so, and the next spell may notify again (test `vscode-sync-stopped`). Offline is no
  answer and also a proxy's 502/503/504 (`GATEWAY`: Caddy answers so for the ~20 s of each deploy's
  restart — shown as an error, every deploy made every synced clone look broken until 5 Dec 2026)
  and the server's own 429 for a push past `PUSHES_AT_ONCE` (`BUSY`: "busy … — trying again"; a
  person's clones come back together after a restart — a red error until 5 Dec 2026), both tried
  again with the watch loop's back-off; an error is any other answer, or git or the file system here (`status.http` null). A clone *inside* a workspace
  folder is synced too, without being added to the workspace (14 Oct 2026; a paper in a subdirectory
  or submodule of its code's repository): `nestedClones` searches each folder that is not a clone
  itself breadth first, three levels down, at most 2000 directories (hidden ones, `node_modules`,
  environments and build output left out, a clone's inside not searched, symlinks not followed),
  again on window focus at most every two minutes; a deeper clone is taken up when a file of it is
  opened (the nearest directory with a `.git` between the file and its workspace folder); *Clone
  Project from OverLyX…* into a workspace folder syncs the new clone at once instead of offering to
  open it. A clone inside a synced clone is left alone. Status bar, *Sync Now* and saves go to the
  innermost synced clone of the active file. A clone the search (or an opened file) turned up that
  was never synced (no `overlyx-sync/` in its git directory — `.git`, or where a submodule's `.git`
  file points) asks first, once per workspace (*Keep in Step* / *Not Now*): nobody opened it on
  purpose, and its first sync merges what changed on both sides; until then it is paused and its
  status bar item says "not kept in step yet — click to start". Accepted clones are remembered on
  this computer and keep syncing after a workspace folder is removed or the window opens another
  workspace; Pause is remembered too. Only those saved paths are revisited, and a path whose remote
  now names another project is not resumed. A window syncs the remembered clones outside its
  workspace in the background, without a status bar item — one appears only when something needs
  the user (sign-in, an error, conflicts, files held or refused), naming the project and saying it
  is outside the workspace. A window whose workspace holds the clone (or `overlyx sync --watch`)
  takes the sync over from a background one: the engine's lock records `background`, the other
  engine asks in `.git/overlyx-sync/want`, and the background holder lets go at the start of its
  next round (so the unsaved files the sync waits for are those of the window the user works in).
  **PDF builds of synced projects run in a sandbox** (29 Nov 2026, `host/buildSandbox.ts`): a
  document in a clone of an OverLyX project (`overlyxCloneOf`: the nearest `.git` above it has a
  project remote — synced or not) builds where latexmk reads only the clone, the TeX installation and
  the user's TeX folders (kpsewhich: TEXMFHOME/TEXMFCONFIG read, TEXMFVAR/TEXMFCACHE written), fonts,
  `~/.latexmkrc`, the TEXINPUTS/BIBINPUTS/BSTINPUTS folders, tools installed in the home folder and
  `overlyx.build.sandboxAllowRead`; writes only the clone — never its `.git`, read-only inside
  (`Folders.git`: a latexmkrc that wrote `core.fsmonitor = <command>` into .git/config had the next
  `git status` outside, which VS Code runs all the time, run it with the user's rights; until 5 Dec
  2026) —, those caches and a temp folder of the project's own (one for all projects let one
  project's build leave biber's unpacked code for another's to run); and has no network. Before, a collaborator's `latexmkrc` (Perl) ran with the user's rights and TeX
  (`openin_any = a`) could read any file into the PDF beside the document, which the sync uploads.
  macOS: `sandbox-exec` (allow default; deny `network*`, `file-read-data` under /Users and /Volumes
  outside the allowed folders, `file-write*` outside the written ones; paths as `-D` parameters).
  That profile was written on Linux and has not yet run on a Mac; **`npx tsx
  scripts/check-mac-sandbox.mts`** on a Mac (5–10 min, no root, a report without names or home
  paths to paste back) tries it: ~30 probes run as a build runs (`makeSandbox(...).wrap`) — ways out
  that are neither files nor the network (`open` of a .command or an .app: LaunchServices starts it
  outside the sandbox; an AppleEvent; `launchctl submit`/`setenv`; `defaults write` through cfprefsd;
  `at`; `pbpaste`), a local listener and DNS, reads and writes outside the project, the clone's
  `.git` and a new nested `.git` — and six real builds through `host/build.ts` (pdfLaTeX, XeLaTeX and
  LuaLaTeX with fontspec and a system font — Core Text needs Mach services —, BibTeX, biber, a
  latexmkrc), each under no sandbox (the control), the shipped profile, each rule of
  `SEATBELT_CANDIDATES` alone and all together, and a no-Mach diagnostic, with the system log's
  sandbox denials per cell. The candidates (deny LaunchServices' Mach names, `appleevent-send`,
  `job-creation`, `user-preference-write`, the pasteboard, writes to any `/.git` path) are appended
  only by that script; one ships after a Mac run shows it stops its escape and breaks no build
  (`tests/build-sandbox.test.ts` pins the shipped text; `tests/check-mac-sandbox.test.ts` the script's
  machinery, run here without a sandbox: `--dry-run`).
  Linux: bubblewrap (`--unshare-all`, the system folders read-only, `/tmp` a lasting private folder,
  home absent but for the allowed folders). Without one (Windows, no bwrap, or a bwrap that may not
  give a build its own /proc and /dev — a container: the probe, `sandboxKind`, runs it as a build
  does) builds run as before and a notification says so once; a sandbox that fails to start for a
  build says so in the log (not the errors of the log an earlier build left: only a log this build
  wrote is read). A build that failed on a file the sandbox hid (the log's "File `…' not
  found", biber's "Cannot find", BibTeX's "couldn't open") puts it first in the log and warnings and
  offers *Allow <folder>* / *Allow This File* (never the home folder itself), then builds again.
  `overlyx.build.sandbox` (`syncedProjects` | `always` | `never`), `overlyx.build.sandboxAllowRead`
  and `overlyx.latexmk` are machine-scoped: a project's `.vscode/settings.json`, synced like any
  file, cannot widen them. Same build times (3.5 s for pdfLaTeX + biber here); biber unpacks itself
  into the project's temp folder on its first sandboxed run there. `tests/build-sandbox.test.ts`.
  Into a folder of a git repository
  that is not a clone of a project itself, *Clone Project from OverLyX…* asks how: **as a submodule**
  (`addProjectSubmodule`: `git submodule add` with the project's address without an account in
  `.gitmodules`, staged for the user to commit) or **as a clone the repository ignores**
  (`ignoreInRepo`: `/<path>/` appended to its `.gitignore`); either way the folder is named after the
  project. A submodule after `git submodule update` sits on a detached HEAD: the engine puts the
  server's branch on it (`attachDetachedHead`, in `followBranch`) when that changes no file and loses
  no commit — the branch is new, at HEAD or behind it — so that the branch follows the server's
  commits; otherwise files still sync and the log says `git switch <branch>` attaches it. Tests:
  `tests/vscode-nested-clones.test.ts` (the search), `tests/cli-nested-repos.test.ts` (attaching a
  detached HEAD; a submodule and an ignored clone, against a bare repository as the project's
  address), `test/runSyncTest.mjs` (a two-folder workspace: a clone two levels down and one four
  levels down, each waiting for the user's go-ahead, the clone command into the folder). The extension needs neither
  the CLI nor a pasted token: *OverLyX: Sign In…* (offered by itself when a clone of a server without
  a sign-in turns up, or when the credential stops working) runs the CLI's browser sign-in from the
  bundle with `app=vscode` — the consent page and the credential say "OverLyX for VS Code on
  <computer>" (`server/cliLogin.ts`) — and keeps it in the CLI's `hosts.json`, so both share one
  sign-in per computer; git's configuration is not touched. *OverLyX: Clone Project from OverLyX…*
  (also in the empty Explorer) lists the account's projects (`/git/api/projects`) and clones one
  (`cloneProject`: the credential in an environment header, the remote URL naming the account), then
  opens it; *Sign Out…* forgets the sign-in (for the CLI too). In a terminal,
  `overlyx sync [DIR]` syncs once and `overlyx sync --watch` until Ctrl+C. The one-shot command says
  when no engine remains to send later edits. The MCP bridge checks again at each tool call and
  warns when automatic sync is inactive: server results may differ from the local files.
  The extension bundles the
  CLI file as a library (esbuild defines `process.env.OVERLYX_CLI_LIBRARY`, which keeps its command
  line from running; `overlyx.d.ts` types the exports). **File contents travel, not commits**, so
  the history keeps OverLyX's own schedule (`touchProject`: a commit `OVERLYX_GIT_COMMIT_MS` after
  the last change, attributed to everybody who edited — in the browser or in a synced clone); the
  clone's branch follows those commits (`git fetch` with `X-OverLyX-Sync: 1`, which the smart-HTTP
  handler serves without its usual commit-before-fetch, then `reset --mixed`: files untouched, index
  and branch on the server's commit), and a commit made in the clone becomes one on the server with
  its message (`POST /git/api/sync/commit`, once every file is in step). Protocol, all under
  `/git/api/sync/` with git's credentials and roles (each request says what the clone is and where:
  `X-OverLyX-Sync-App: vscode|cli`, `X-OverLyX-Sync-Host`; the web interface shows **"⇄ In sync with
  VS Code"** in the status bar (both interfaces, since 21 Oct 2026) while a clone of its project is at
  work — its long poll open or a request in the last 75 s — and for a document linked to a Google Doc
  or a LessWrong draft, `server/syncPeers.ts`, `GET /api/docs/<id>/external`, `client/app/SyncChip.tsx`,
  polled every 20 s (every 2 s while a LessWrong sync runs: "⟳ Syncing with LessWrong…"). A click
  opens each connection's state: last sync or its error, whether the linker's Google Drive / LessWrong
  authorisation is still there (LessWrong's: until when), comments one way or both, the clones, with a
  button to each one's settings; the computer's name is
  shown to the clone's own account only, an engine from before the headers is told by its
  credential's name): `state` (open documents saved first, then every
  file as `git ls-files --cached --others --exclude-per-directory=.gitignore` lists it — the
  project's own .gitignore files on both sides, never a machine's global excludes — with its git
  blob hash, the branch, its head, the caller's role and a change cursor), `wait` (long poll: answers
  when the docs watcher sees any file of the project change, or a commit is made — `projectFileListeners`,
  `commitListeners` — or after 25 s), `file` (bytes), `push` (each changed file with the hash and, for
  text, the content of the version the clone last had from the server: the merge base) and
  `commit`. The client keeps, in `.git/overlyx-sync/`, the agreed hash of every file (`state.json`)
  and those versions of the text files (`objects/`; the first sync's bases are the server's last
  commit, fetched then). A push is applied where the server still has the base (byte-exact; an
  open document takes it in like an external save); otherwise merged — a document with
  `applySyncedSource` (`core/lyx/docedit.ts`, kind `sync` of `OpenDoc.agentEdit`, in the document
  worker too): paragraphs only one side changed are taken over, and where both changed the same
  paragraph the live text stays and the clone's is laid over it as a tracked change by the account
  (the document's tracking mode is not touched); other text by lines (`git merge-file`). What cannot
  be merged (overlapping lines, binary files, a file both created) keeps the server's version, and the
  clone keeps its own beside it as `name (conflict, <computer> <date>).ext`, which stays in the
  clone (since 14 Nov 2026: a built-in ignore list, `syncIgnored` in the CLI and in server
  `sync.ts`, keeps NFS's `.nfs…` files, editor swap / lock / backup files (`.x.swp`, `.#x`, `#x#`,
  `x~`), `.DS_Store` and conflict copies out of projects — the clone does not send a new one, the
  server refuses to add one; one synced before still syncs; test `sync-ignore`); an edit beats a
  removal on the other side. Nothing local is overwritten unless it is
  still the version both sides agreed on, a file with unsaved changes in a VS Code editor waits
  until it is saved, viewers receive but never send, nothing is written through a symlinked
  directory of the clone or outside it, files over 20 MB stay out (each side keeps its own and the
  status lists them; `state` names the server's apart, `large`, and a push onto one is refused — left
  out without a word, a file that grew past 20 MB on the server looked removed: the clones deleted
  their copies, and one that had edited its copy replaced it), `core.autocrlf` clones compare
  text with LF. A file the server does not take (the project over its size limit, a directory of that
  name there) is tried again every five minutes and stays in the status until it is taken or no
  longer differs (⚠ and one notice in VS Code; before 28 Nov 2026 the next round said "in step").
  One sync per clone (`.git/overlyx-sync/lock`, pid + time + a token per engine,
  refreshed every round and every 30 s while watching): VS Code windows (each restores every clone
  accepted on the computer), two engines of one window and a terminal's `--watch` never race; an
  engine that takes the clone over re-reads `state.json` (it used to keep the bases it had read at
  its start: every file changed since went up against an old base — a conflict, the file put back to
  the server's version, the edit in a conflict copy), and a round that finds the lock taken over
  stops before sending or writing (test `sync-engines`). A HEAD detached at a commit older than the
  server's branch (`git checkout <commit>` to look at an old version, a submodule `git submodule
  update` put on its recorded commit) pauses the sync, said in the status, until `git switch <branch>`
  (its older files used to go up as edits and undo the project for everybody); a case-only rename on
  the server (`Plot.png` → `plot.png`) renames the file in a clone on a case-insensitive file system
  instead of removing it (removing the one file both names found deleted it there and then, at the
  next round, on the server). **Git writing the files** (21 Nov 2026): the local branch follows the
  server's commits, which trail the files by minutes, so `git stash`, `git reset --hard` or `git
  checkout -- .` put files back to an *older* version — sent as edits, they undid everybody's newer
  ones. A file changed here that holds exactly its version in HEAD while HEAD is where the sync left
  the branch (or behind it) and the agreed version differs now waits (`held`): the status lists it,
  VS Code asks once per new set ("Send Anyway"), the CLI says so (`overlyx sync --send-restored` sends
  them); `git stash pop` ends the wait by itself. A pull or switch that moves HEAD forward is not held
  (those versions merge into the server's newer ones). The first sync of a clone takes as merge base
  the last commit clone and server have in common (it took the server's newest: a clone made before
  it sent every newer change back as an old version). The MCP bridge tells agents in a synced clone
  that saved files reach the server by themselves. Tests: `tests/sync.test.ts` (the CLI against the
  real routes: both directions, open documents with unsaved edits, paragraph / line / binary
  conflicts, removals, viewers, branch following and adopted commits, no commit per sync, links,
  `--watch` and its lock — a second watcher naps instead of polling), `tests/docworker.test.ts` (the `sync`
  merge in a worker), `e2e/sync.spec.ts` (a real clone and the browser editor), `packages/vscode/test/runSyncTest.mjs`
  (the extension in a real VS Code; see "Tests").

  `repo push` initialises and commits an ordinary folder; an existing repository must be clean so
  no uncommitted work is silently omitted. The server creates an unborn repository for the first
  push, preserving the local history without an unrelated synthetic merge. Its Basic-authenticated
  `/git/api/user` and `/git/api/projects` endpoints use the account token and the same rate limiting
  as smart HTTP. The remote URL stores the username but not the token.

  **A clone inside another repository** (14 Oct 2026; CLI 0.8.0, `overlyx repo link [CLONE]
  [--files README.md,AGENTS.md]`, no server involved): a paper that is a submodule (or an ignored
  directory) of its code's repository shares its README.md and AGENTS.md with that repository, the
  clone being the source of truth. The command writes `.overlyx/links` (`<path here> <path in the
  clone>` per line) and `.overlyx/link.sh` (a POSIX sh script embedded in `overlyx.js` as
  `LINK_SCRIPT`, versioned by its first line) into the enclosing repository and runs
  `sh .overlyx/link.sh install`, which is what another clone of that repository runs too. Install:
  a file only the repository has is moved into the clone (one with uncommitted changes that differ
  from the clone's is refused), the path becomes a relative symlink, its index entry (added from the
  clone for a new file) is marked skip-worktree, and the repository becomes a non-cone sparse checkout
  (`core.sparseCheckout`, patterns `/*` plus `!/<path>` in `info/sparse-checkout`) with
  `sparse.expectFilesOutsideOfPatterns`, without which git clears the bit of any skip-worktree entry
  whose file exists when it reads the index. That is what keeps `git status` clean (skip-worktree
  entries are neither compared nor written) and lets checkout, merge, pull, rebase, stash and reset
  update the index entry without refusing over the symlink or touching it; a branch that lacks the
  file removes the symlink with the entry and the post-checkout hook puts it back on return. Hooks
  (installed into `git rev-parse --git-path hooks`, an existing hook kept as
  `<hook>.before-overlyx-link` and run after ours): pre-commit stages the clone's content as a blob
  (`hash-object -w` + `update-index --cacheinfo`, then the bit again) — so every commit carries the
  clone's files, `--no-verify` commits what the index had; post-commit re-syncs the index entry after
  a commit of chosen paths; post-checkout, post-merge and post-rewrite repair the symlinks and bits
  and point out a linked file the received commits changed differently from the clone. A merge driver
  (`merge.overlyx-link.driver`, `info/attributes`) resolves a linked file both sides changed with the
  clone's content. `link.sh check` repairs by hand, `link.sh uninstall` / `overlyx repo unlink` undo
  everything. Tests: `tests/link.test.ts` (the CLI on real repositories: install, commits, hooks
  chained, checkout / pull / rebase / stash / reset, a fresh clone, refusals, unlink).
  Projects created in the app get a `.gitignore` for LaTeX build products and LyX backups; CLI
  imports preserve the local project's own ignore rules. Symlinks are never checked out as links.
  `OVERLYX_GIT=off` disables all of this.
* **Personal example project and starters**: every account gets *Welcome to OverLyX* — a tour of the editor
  in a project of its own (`packages/server/templates/welcome`, generated by
  `scripts/gen-welcome.py`): layouts, formulas incl. a macro and `\llangle`, a figure, a table,
  citations, notes and comments, sharing, compiling. The start screen (no document open) lists it
  first, then the user's projects and what others shared; each project shows who joined it —
  avatars and first names, the owner's face on a project shared with you, invitations to an address
  without an account counted, guests who came in through the link ("Anonymous Otter") left out
  (`server/access.ts projectPeople`, in `GET /api/projects` as `members` / `invited`; never an
  address; the Share dialog still lists the guests). Beside it every account gets three
  **starter projects** to build on (`packages/server/templates/starters/<id>`, `ensureStarterProjects`
  in `server/access.ts`): *Example: beamer slides* (`<user>/example-slides`, an ordinary linear beamer
  deck that demos frames, `[<+->]`, `\item<2->`, `\pause`, `\only` / `\uncover` / `\alert` / `\alt`,
  columns, blocks, a theorem, a figure, a table and speaker notes, and says how to present it),
  *Example: slides and posters* (`example-web`: HTML deliverables — `talk/`, a five-slide
  Metropolis talk on diffusion; `poster/`, MIT's 48 × 36 in landscape layout with analytical figures;
  two more slide themes and two more MIT poster layouts, as described above) and
  *Example: paper* (`example-paper`, an article with equations and cross-references, a theorem and
  proof, a figure, a table and natbib citations from `refs.bib`); the author is "Your Name" (the
  welcome document's is "OverLyX") — no example carries the account's name or addresses its reader
  by it. They are ordinary projects of the account (kind
  `project`), created once — new accounts on their first visit, older accounts on their next — and
  never again once deleted (table `starter_projects`, one row per account and template; guests get
  none). The Layout-mode deck and poster examples of before the HTML deliverables are no longer
  made; accounts that got them keep them (their files live on as test fixtures,
  `tests/fixtures/layout-deck.tex` and `layout-poster.tex`). `scripts/gen-starters.ts` writes the
  LaTeX starters from `scripts/starters-src/` through OverLyX's own parser and writer, so they are in
  the canonical form and opening or saving one changes nothing; `--figures` recompiles the
  pgfplots/TikZ figures reproducibly, and naming starters (`… gen-starters.ts paper`) regenerates only
  those. The slides and posters are generated by `scripts/gen-scientific-starters.ts`. `tests/starters.test.ts`
  checks the seeding, the canonical form and that the LaTeX ones compile.
* **Interactive tour** (`packages/client/src/app/Tour.tsx`): on the first visit (once per browser,
  `localStorage.ol.tour`) OverLyX offers a three-minute hands-on walkthrough that opens the example
  document and asks the user to try the essentials — type, make a paragraph a Section, insert a
  formula, watch the autosave indicator, start a comment thread, build the PDF, open the Versions
  tab, open the sharing dialog — each step highlights the part of the interface it talks about and
  notices by itself when the task is done (or is skipped with one click); the tour never blocks the
  interface or takes the focus away from the editor, can be left at any time, and is restarted with
  *Help ▸ Take the tour* or *Start the tour* on the start screen. Specs suppress it (`login()` in
  `e2e/helpers.ts` marks it as seen); `e2e/tour.spec.ts` walks through it.
* **Feedback and error reports stay on the server** (`packages/server/src/feedback.ts`, `app/Feedback.tsx`;
  until 11 Oct 2026 they were GitHub issues of the public repository — the user: store them locally):
  *Help ▸ Report a problem / send feedback…* (available on the start screen too) stores a row in the
  `reports` table with the account id, app version and browser (the document name and the last error
  message only when ticked; never document content), mails the owner (`notifyOwner`, needs
  `OVERLYX_SMTP_URL`, otherwise only logged) and says the report is not published; 10 reports per
  person and hour. Uncaught browser errors (`main.tsx`) and server errors (`unhandledRejection`) are
  recorded automatically as one row per distinct message (numbers / ids normalised; repeats count up),
  the first occurrence mailed (≤10 a day). On a touch screen the web app also records display
  glitches (`client/src/glitches.ts`, `core/src/glitch.ts`, `POST /api/client-glitch`, kind
  `client-glitch`, not mailed; asked for 21 Oct 2026 after the iPad's interface shifted up and strokes
  shot across the screen): the window scrolled while the editor is shown (it never should: every pane
  scrolls itself — with no keyboard up it is scrolled back, `restored: yes`), a large unscrollable
  container scrolled, the whole page zoomed, and a stroke point further than a third of the screen
  from the one before (every ink engine: deck canvas via a `glitch` message, presenting, whiteboard,
  document ink, math pad). A report has measurements and fixed words only (the server's
  `glitchReport` drops anything else) and the last 16 kinds of input before it (`down pen canvas`,
  `focus math below`, `keyboard up` …); the first four repeats add their measurements to the row.
  Formulas the editor cannot typeset while they are on the screen (31 Oct 2026, the user: "often i
  will find macros not rendering") are reported too (`client/src/editor/typesetreports.ts` from
  `field.ts renderStaticInto`, an IntersectionObserver; `core/src/typeset.ts`; `POST
  /api/client-typeset`, kind `client-typeset`, not mailed; VS Code: bridge → `telemetry.typeset` →
  `/api/vscode-telemetry` event `typeset`): a command MathJax does not know, a TeX error, or one the
  editor's own reader threw — each once a page load, 12 at most. A report has the command name or
  the error's words (quoted formula text cut out), how the document's preamble has the command
  (`preambleFacts`: defined, and with what — `\NewDocumentCommand`, `\def` …; named only; absent), the
  packages it loads and how many files it \inputs, the format and the app — never a formula. A
  command defined in the preamble yet unknown to the editor is the macro collector's bug
  (`core/macros.ts`).
  The pen lab's answers, when a person sends them (`POST /api/ink-lab`, kind `ink-lab`, see *Find
  your ink*), are kept a year, numbers and fixed words only (`core/inklab.ts` `inkLabReport`).
  `sudo overlyx-telemetry reports` lists them. The no-account VS Code extension uses its own narrow,
  IP-rate-limited `/api/vscode-telemetry` receiver for errors when both VS Code telemetry and
  `overlyx.errorReports` are enabled. VS Code sanitizes the exception first; only extension/VS Code
  versions, OS/CPU family and local/remote host kind accompany it — never document text, filenames,
  paths, account details, email or stable IDs (`packages/vscode/telemetry.json` declares the schema).
  `OVERLYX_ERROR_REPORTS=off` keeps only the manual dialog. Error rows go 90 days after they were last
  seen (`pruneReports`), people's reports with their account. Read them with
  `npx tsx scripts/reports.ts [--kind feedback] [--days N] [--full] [--id N]` (read-only).
* **Mail to privacy@ / contact@overlyx.app** (`packages/server/src/mailin.ts`, `inbox.ts`,
  `deploy/overlyx-mailin.service`): a receive-only SMTP server, its own unprivileged systemd unit (port
  25, DynamicUser, the production checkout read-only), accepts mail only for `MAILIN_RECIPIENTS` at
  `MAILIN_DOMAIN`, keeps text + attachment names as JSON files in `/var/lib/overlyx-mailin`; it never
  sends or forwards. The OverLyX server imports them every minute into `reports` (kind `mail`, kept a
  year); administrators read them in Settings ▸ Administration ▸ Messages and reports (`GET /api/admin/reports`)
  and answer there (`POST /api/admin/reports/:id/answer`, feedback.ts `answerMail`): the answer goes out
  from the address the message was sent to and is kept in the message, so it goes with it after a year.
  Sending needs `OVERLYX_SMTP_URL` (a sending service on port 587 — Hetzner blocks 25 and 465 — e.g.
  `smtp://<project id>:<secret key>@smtp.tem.scaleway.com:587` — not Brevo, which turns every mail
  into HTML with a tracking pixel that cannot be switched off — with the domain authenticated there: DKIM and
  DMARC records in DNS) and `OVERLYX_MAIL_FROM` for the owner's notices (mailer.ts): that a sign-up,
  a problem report or mail arrived — never names, addresses or text; mail at most once an hour. The
  privacy notice lists the sending service once `OVERLYX_SMTP_URL` is set. Without an MX record
  senders deliver to the A record; restart `overlyx-mailin` after a deploy that changes mailin.ts.
* **Privacy notice and account deletion** (`packages/server/src/privacy.ts`, `accounts.ts`): `GET /privacy`
  is a public page (start-page footer, *Help ▸ Privacy notice*, Settings ▸ Privacy) describing what is
  kept, the services involved and retention — keep it in step with the code it names in its header.
  The operator shown there comes from `OVERLYX_OPERATOR` and `OVERLYX_PRIVACY_CONTACT` (falling back to
  `OVERLYX_CONTACT_EMAIL`); overlyx.app sets them in `/etc/systemd/system/overlyx.service.d/operator.conf`. *Settings ▸
  Account ▸ Delete account* (`GET /api/account/deletion` preview, `POST /api/account/delete` with the
  user name as confirmation) erases the owned projects (directories, rows, build output, trash copies,
  GitHub mirrors), memberships, sign-ins, the agent home and threads, the Drive connection, reports
  and the account row; the instance owner's account (`OVERLYX_OWNER_EMAIL`) is refused. The Share
  dialog's *Make owner…* hands a project over first (the previous owner stays an editor). Deleted
  projects and files leave `<data>/trash` after 30 days (`pruneTrash`, startup + daily), their
  archived mirrors with them.
* **Anonymous usage statistics** (`packages/client/src/usage.ts`, `packages/server/src/usage.ts`,
  `usageReport.ts`): the web app records the *kind* of every deliberate action — a menu entry
  ("Edit ▸ Text Style ▸ Bold"), toolbar button, shortcut or Alt+P chord, and whether its command did
  anything — plus modifier combinations that reached the editor unanswered, dialogs (applied or
  dismissed, how long open; one without a primary button — Settings, Share, whose changes apply at
  once — counts as applied when something in it was changed or pressed, tabs and pop-ups aside:
  before 21 Nov 2026 every visit of theirs read "dismissed"), error messages as templates, uncaught errors, undo/redo, the kind of
  screen, and once per page load the platform / browser / width class. Every event carries where it
  happened (text, formula, table, inset, dialog) and a random per-page-load session id; no user id,
  document, project or file name, text or formula: quoted strings, file names, e-mail addresses and
  numbers are scrubbed in the browser and again on the server, the Navigate menu's heading entries
  become `<heading>`. Batches go to `POST /api/usage` (authenticated, rate-limited per account, the
  account is not stored); rows are kept 180 days. *Settings ▸ Privacy* switches it off per browser
  (the browser's Global Privacy Control signal does too), `OVERLYX_USAGE_STATS=off` for the whole
  instance. The VS Code extension uses the gated host channel below. The point is to find counter-intuitive parts of the
  interface: `npx tsx scripts/usage-report.ts [--days 30]` (read-only on the database; `--json` for
  the raw summary) and `GET /api/admin/usage` rank actions by how often they failed, were undone
  within 5 s or were repeated in bursts, list the unanswered shortcuts, the dismissed dialogs and the
  error templates.
* **Macros shown as TeX code** (usage kind `macro`, `core/usagePayload.ts`, `editor/plugins/macrousage.ts`):
  the bare name of a LaTeX command the editor could only show as TeX code — a formula's command or
  environment nothing here draws (`core/math/mathjax.ts onUnknownMathCommand`: `math qty`, `env
  weirdenv`) and the first command of a TeX-code box in the text (`text vspace`, `env tikzpicture`),
  each once per page load, at most 40. Only letters (2–32, an optional star), never arguments or
  text; the document's own macros (its `\newcommand`s, which are drawn) are left out. Stored in that
  one form only (client, VS Code's sanitizer and the server check it), kept 30 days. The report
  (*Macros shown as TeX code*) and `/api/admin/usage` (`macros`) **name a command only once it was met
  in 3 sessions** (`MACRO_MIN_SESSIONS`) — a name only one person's documents use stays a count — and
  those become the maintenance worker's `unrendered-macro` signals (lowest priority; the prompt asks
  it to judge whether drawing the command is worthwhile and, if so, to implement it, else no_fix).
* **Detailed interaction diagnostics** extend ordinary anonymous usage statistics with a shared
  finite schema (`core/interactions.ts`), validated before queueing and again before storage.
  Clicks, context menus, drag/drop, paste/cut, deletion/Enter/Escape outcomes, annotation controls,
  canvas operation kinds, HTTP outcomes, connectivity, resource errors and sampled slow tasks are
  recorded as categories. Deletion events distinguish removed / emptied / changed / unchanged /
  read-only, with selection kind, empty/filled note, inline/margin/collapsed display, access and
  tracking state. An editing key's or paste's outcome is decided from what follows it
  (`editor/plugins/usage.ts`): *changed* with the editor's own next document change, *unchanged*
  when the next action comes or 250 ms pass without one (ProseMirror acts in a later listener, a
  Backspace in a text is the browser's own deletion read from the DOM afterwards, iOS answers Enter
  up to 200 ms later), and a paste that waits for the server (LaTeX, markdown, an image) when its
  work has settled (`awaitOutcome`). Until 28 Nov 2026 it was decided in a microtask of the keydown
  listener, which reported every key as *unchanged*: `text: backspace/enter/paste unchanged` counts
  from before that date say nothing. No DOM labels, input values, clipboard contents, text, HTML, element paths,
  coordinates, file names, URLs, account IDs or document IDs enter this schema. Events use the
  existing random page-load session, usage switch and Global Privacy Control. VS Code uses the host-gated channel described below.
  They expire after 30 days. `/api/admin/usage` and `scripts/usage-report.ts` include counts by
  action/state/surface and trails of at most eight events within 30 seconds before errors,
  unchanged deletions, repeated attempts and undo. These are investigation signals, not confirmed
  bugs. Legacy action statistics retain their existing 180-day retention. The separate beta
  diagnostics below keep their own opt-in.
* **VS Code anonymous usage** (`vscode/src/host/telemetry.ts`, `core/usagePayload.ts`): the
  editor, PDF and deliverable webviews use the same collector through the token-protected local
  bridge. Native activation, command, open/close, save/edit, PDF build, sync and agent-handoff
  outcomes add fixed categories and duration buckets. The sync of a folder is counted by its changes
  of state and its work, not by its rounds (one runs every minute and after every change on either
  side; counted per round they were 83 % of a week's events, 28 Nov 2026): `online` when it starts or
  comes back in step (with how long it was out), why it went out of step once per cause — the
  server's answer as `api: …` by core `requestOutcome` (`offline` no answer, `unavailable` its
  proxy's 502–504: overlyx.app restarting for a deploy, ~20 s — and, in the extension only, the
  server's 429 "too many pushes at once", part of the same spell; `failed` the server's own error;
  `denied` / `missing` / `invalid` a refused request) or `files: failed` (git or the file system on
  that computer) —, `denied` when the sign-in stops working, `changed` for a round that moved files,
  `conflict` for one with conflicts. (Until 5 Dec 2026 every answer but none was `failed`: a week's
  88 were the deploys' restarts.) Older extension builds still send `extension-sync success` per round: the
  receiver drops exactly that event (`usageReport.ts PER_ROUND_SYNC`) and the report leaves out the
  rows stored before. Events pass through VS Code's
  `TelemetryLogger` with built-in common properties disabled; they require telemetry level **All**
  and `overlyx.usageStatistics` (on by default). Error/crash-only levels send no usage. The separate
  `overlyx.errorReports` setting continues to control sanitized crash reports. No account, file,
  project, workspace path, host name, command arguments, document/clipboard content or persistent
  machine ID enters a usage event. Only release versions, OS/architecture, local/remote and
  desktop/web categories accompany random activation / webview-load IDs. The host and receiver
  independently validate the bounded schema; no telemetry queue is written to disk. Disabling
  usage clears host queues, rotates its ID and immediately updates all open webviews. The public
  `POST /api/vscode-usage` needs no app sign-in, uses transient IP rate limits without storing IPs,
  and obeys the server statistics switch. The same administrator report includes these events:
  detailed categories expire after 30 days, ordinary action statistics after 180 days.
* **Opt-in beta reliability diagnostics** share that collector, but require a separate
  *Settings ▸ Privacy ▸ Send beta reliability diagnostics* checkbox (off by default in each
  browser). They record only a shared finite event/pointer vocabulary, coarse context and optional
  duration buckets under a random ID for this page load: keyboard-load fallback, cancelled/lost touch or pen capture, canvas recovery,
  save-state changes, background/resume and portrait/landscape. They contain no document text,
  formulas, file or project identifiers, URLs, coordinates, pressure, typed keys or exception text.
  Usage-statistics opt-out, Global Privacy Control and the server statistics switch still apply;
  VS Code additionally requires its global telemetry level All and the extension usage setting. Withdrawing consent discards pending diagnostic events,
  including batches whose failed request is still in flight; already-sent batches cannot be recalled.
  The authenticated collector independently validates the finite schema and explicit batch consent.
  Diagnostic rows expire after 30 days (legacy usage remains 180 days). The administrator-only
  `GET /api/admin/usage?days=30` and existing `scripts/usage-report.ts --days 30` include separate
  event/pointer, context and duration-bucket counts and session counts, not document or account data.
  For an iPad beta session, enable the checkbox on that iPad, reproduce the interaction, and note
  its approximate time separately for the operator. These counts aid investigation; they do not
  verify real Pencil/palm rejection, native keyboard behaviour or OS interruption handling.
  The portrait/landscape category describes the app viewport observed at startup and browser
  orientation-change events, not a physical orientation sensor or a continuous window-resize trace.
* **Files panel, one project at a time** (`app/DocPanel.tsx`, Google-Docs style, left; `Ctrl+Alt+O`; it was
  the "documents panel" — there is no separate list of documents, and no separate way to make one):
  the project switcher at the top lists your projects and the ones shared with you — choosing another
  one opens *its* main document (there is no tab bar across projects any more; the hash names the one
  file shown). Below it one tree of the project's files (`app/FileBrowser.tsx`, VS Code-like: folders
  start closed, except the ones holding the open document), where a **`.tex` document expands into its
  outline**: the open one by itself — the live outline (headings numbered, with the ▲ ▼ ◀ ▶ section
  tools), its row brought near the top of the panel — and any other with its ▸, showing the file's
  headings (`GET /api/docs/<id>/outline`, `core/tex/headings.ts`, no parse), where a heading opens that
  document at the heading (`#/<doc>?heading=<n>`). A click on a row opens the file in place (figures,
  `.bib`, `.sty` … in the text editor or a browser tab); `+ File` / `+ Folder`, and what was
  just created, moved or uploaded is revealed; files — or whole folders — dragged in from the
  computer are uploaded to where they are dropped (the project, or the folder row under the pointer;
  the tree fills the whole panel, so a file dropped below the last row lands in the project instead
  of vanishing);
  LaTeX build products (`.aux`, `.log`, `.bbl`, …) and LyX
  backups are hidden unless *All files* is on. The *Navigate* menu lists the sections as well
  (so the command palette finds them).
* **Go to File and Search in the project** (VS Code's Quick Open and Find in Files; web app only —
  the VS Code extension has VS Code's own). **`Ctrl/⌘+P`** (*File ▸ Go to file…*, `app/QuickOpen.tsx`,
  `app/quickopen.ts`) opens a box over the window: a few letters of a file's name in order find it
  (`mtex` main.tex, `figplot` figures/plot.pdf; word starts, runs of letters and the file name rank
  above the folder), the files shown lately in this browser first (`lastfile.ts recentFiles`), Enter or
  a click opens it; with no project open it looks through all of them. **`Ctrl/⌘+Shift+F`** (*File ▸
  Search in the project…*, the 🔍 beside the project's name; the words selected become the query)
  turns the files panel into a search (`app/ProjectSearch.tsx`): what is typed is looked for in every
  text file of the project — as typed, or with *Aa* match case, *ab* whole word, *.\** a regular
  expression (remembered per browser) — and the matches are listed by file, each in its line with
  the match marked. A click opens the file there: a document at that line of its LaTeX (inverse
  search's locator, `sourcelocate.ts locateSourceLine`; `#/<doc>?line=<n>&text=<the match>` — App's
  `showSourceLine` marks the matched words in the paragraph), a text file at the line, slides at the
  slide. Server: `GET /api/projects/:project/search?q=…&case=1&word=1&regex=1` (viewers may search;
  `projectsearch.ts`, `searchtext.ts`): the file browser's files (no dot-folders, so no `.git`), without
  build products, backups, pictures, PDFs, whiteboards, `.lyx` originals, archives and binaries (a NUL
  byte), each resolved inside the project (a link out of it is left out); web pages only by what they
  show (tags, scripts and styles blanked, so lines and columns stay the file's), with the slide of a
  deck's match. Files are searched on disk: an open document is written there within seconds of an
  edit (`saveDebounceMs`), so a word typed a moment ago is found a moment later. Limits
  (`SEARCH_LIMITS`): files over 8 MB skipped, 100 matches listed per file, 2000 in all, 500 files,
  3 s (then *stopped early*); the matching runs in a worker thread, one search at a time, and a
  regular expression that never finishes has its worker stopped after 8 s.
* **Text editor** for the other files of a project (`.tex`, `.bib`, `.sty`, `.cls`, `.bst`, `.md`,
  `.txt`, `latexmkrc`, …): they open in a tab like documents, with line numbers, autosave 1.5 s
  after the last change (or `Ctrl+S`), and a conflict check — if the file changed on the server
  meanwhile (someone else, git) the save is refused and you choose between the server's
  version and yours. Viewers get it read-only.
* **One way to make a file** (`app/newfile.ts`): the panel's `+ File`, its right-click *New File…*
  (and a folder row's `+`), *File ▸ New…* (`Ctrl+N`, also from a text file) and a new project's first
  document all ask for a name, and **the ending decides** what it becomes: `.tex` — or no ending — a
  LaTeX document from the template, `.md` a Markdown document, `.board` a whiteboard, anything else
  (`.bib`, `.sty`, `.txt` …) an empty text file; images, PDFs and other binaries are refused with a
  pointer to Upload. A taken name asks again with the server's error, never replaces (text files go
  through `upload?overwrite=0`). Consequence: an empty raw `.tex` (a preamble) is no longer made
  from the panel — name it `.sty`, or upload it; existing raw `.tex` files still open in the text
  editor (what a `.tex` *is* stays decided by its content, `projects.ts classifyDocs`). Rows are no
  longer greyed for non-documents; documents keep their outline twisty.
* **HTML deliverables: slide decks, posters, web pages** (`packages/client/src/deliverable/`, core
  `html/`, server `deliverables.ts`, `render.ts`). *File ▸ New slides / poster / page…*
  (`app/NewLayoutDialog.tsx`) makes a folder with an `index.html` — a deck, an A0 poster or a web
  page from core's starting points (`html/deliverable.ts`). The page is whatever its authors write —
  any HTML, CSS, JavaScript, SVG — and agents are meant to design it freely; OverLyX relies on three
  conventions only: `<meta name="overlyx" content="deck|poster|page">`, pages as elements of class
  `slide` of one fixed size, TeX math between `\( \)` / `\[ \]` / `$$ $$` (typeset by MathJax 4,
  SVG output). `DELIVERABLE_GUIDE` tells agents this, plus how to keep objects editable (direct
  children of the slide, positioned absolutely).
  * **The text is the document.** An `.html` file opens in the deliverable editor; on the server it
    is a `HtmlDoc` (docs.ts) — the file's text as a `Y.Text('html')` through the same WebSocket,
    persistence and versions as every document, written to disk as it is; a change on disk is one
    splice (three-way by the changed region; when it touches unsaved edits the disk wins and the
    state before is kept as a version). Nothing ever normalises the file: every edit is a splice.
  * **The canvas is the page itself**, rendered in a sandboxed frame. The server serves a project's
    files under `/ol-d/<token>/<path>` — the token a signed capability (project, account, expiry,
    and for a page in a folder shared for editing on its own that folder as its reach: `pageToken`;
    the account's access is checked on every request), the response `Content-Security-Policy:
    sandbox allow-scripts …` (an opaque origin: no cookies, no storage of the app, no same-origin
    requests), `Referrer-Policy: no-referrer`; the frames are sandboxed too. Relative paths resolve
    inside the project (`../figures/plot.pdf` reaches the paper's figures; a PDF or EPS asked for as
    an image is converted to SVG / PNG). An HTML file is served as the editors have it (the open
    document's text) with the runtime injected first in `<head>` (`deliverable/runtime/`, built by
    `runtime.vite.config.ts` into `dist/_ol/runtime.js` with MathJax in `dist/_ol/mathjax/`; the
    deploy scripts build it after the app).
  * **Cold offline reopening** uses the latest locally persisted HTML, with a versioned runtime
    manifest and cached project pictures, styles and MathJax modules (`offlineframes.ts`,
    `offlineassets.ts`). Online, opening waits for the page alone (`preparePage`: the server answered, the
    frames load from it); the offline copy — the runtime's scripts and the page's pictures as data URLs —
    is made when the frames are up and ask for their asset map (until 5 Dec 2026 every opening waited for it). API and project caches belong to the signed-in account; an HTTP access
    denial never falls back to a cached grant. Display-only asset URLs are restored to their
    original source paths before an edit is saved. A cached `/_ol/offline-frame.html` response
    carries its own CSP sandbox: it is requested before the iframe sandbox attribute is set,
    becomes opaque through the response policy, and creates the offline document from that
    opaque origin. The parent restores the iframe sandbox before sending any authored HTML;
    neither the app CSP nor the document's access to app cookies/storage is relaxed.
    A canvas that takes more than 20 seconds to load offers **Retry** and **Open Code** while
    continuing to wait. Its runtime's 20-second startup deadline begins when the frame loads,
    so a slow download does not count as a failed startup and the current source stays reachable.
  * **The runtime** (modes `?ol=edit|thumb|present|print|check|view`) pairs the live page with the
    source it was rendered from (`srcOf` / `liveOf`) and takes each new version of the text in
    place (`reconcile.ts`): an unchanged element keeps its live state (typeset math, what the page's
    scripts drew), one whose attributes changed keeps its children, one whose own text changed is
    made anew and typeset; a changed `<script>` reloads the page. In the editor's frame it is the
    canvas (`edit.ts`): a click selects an object (on a slide a child of the slide, a group's
    inside by double-click or Alt; on a web page the innermost block; a drawing's empty area —
    nothing of it painted within a few px — is nothing: the click deselects), dragging moves positioned
    elements (a static one on a slide becomes `position: relative`) with snapping to the slide and
    the other objects, handles resize, a double click retypes text in place (contenteditable, its
    TeX shown as written), arrows nudge, Delete, ⌘D, copy/cut/paste of objects (`clip.ts`: the
    keyboard stays in the editor after a click on the canvas, so the editor answers ⌘C from a copy the
    canvas keeps ready — `clip`, sent with every change of the selection — and passes ⌘V on as
    `paste`; objects land on the slide in view where they were, beside them on their own slide, a step
    further each time; the parts of a drawing go into the drawing selected there, in its units at the
    same place on the slide, else as a drawing of their own fitted around them; ids taken in the page
    get a `-2`; words become a text box; as text a copied text box or formula is its words with the
    formulas' TeX, `\(…\)` as written — `clipOf` / `plainText` — and words copied while a text is
    retyped carry their formulas' TeX too, `copyWords`, where the browser's copy dropped the drawn
    formula; a document pastes either as LaTeX, so the formulas arrive as formulas, `assembly.ts`
    handlePaste ignoring the HTML marked `<!--overlyx-objects` / `<!--overlyx-tex-->`), weaving (`weave.ts`, Inkscape's Knot: a right-click
    where two shapes cross offers the lower one over the upper one there — a clipped `<use>` of it
    right after the upper one, `g[data-ol-weave]`, clicks pass through it; right-clicked again it is
    undone), the drawing tools
    (text, rectangle, ellipse, arrow, formula). Positions are written in the units the element
    had. Everything it does reaches the editor as operations (core `html/source.ts` `HtmlOp`:
    style / attr / inner / outer / remove / insert / move / duplicate, elements by their path from
    `<html>`) on the version it showed; the editor rebases them onto the current text
    (`sourceops.ts rebasedSplices`: through the region that changed meanwhile; an element deleted
    meanwhile refuses) and applies them as splices of the `Y.Text` — one undo step each (⌘Z).
  * **The quick menu** (`QuickBar.tsx`, `decktoolbar.tsx quickGroups`): a small bar right beside the
    selection — above it, or below when there is no room or when another object of the slide lies
    above and not below (the runtime's `selection` carries `around`, where the slide's other objects
    are: a subtitle selected had the bar over the title's lower half) — with the toolbar's most used buttons for
    what is selected (text: bold, italic, colour, size, alignment; shapes: fill, border; lines: colour,
    weight, arrowheads; pictures: crop, background), then group / ungroup, arrange, duplicate, comment and delete. Its
    buttons are the toolbar's own, under ids of their own (`q-…`, so the toolbar's stay one of a kind
    on the page); it follows the selection through zoom and pan (the frame's box read every frame),
    steps aside while something is dragged (the runtime's `dragging` message), and is not shown while
    points, a formula or a crop are edited. It is positioned with left / top: a transformed parent
    would carry the palettes' fixed popups away. **Over selected words**: while a text is retyped —
    a text box, or a text at any depth (inside a group, a page's section) — and words are selected in
    it, the menu sits right over those words (10 px above them; above the box's name tag when they are
    in its first lines) with the word tools: font, size, bold, italic, underline, colour, highlight,
    link, comment — no Delete, which would take the whole box. The runtime tells where they are
    (`words` message: their box from the DOM selection, once a frame; how the first letter looks, so
    the toolbar's size / bold … show the words', not the box's); while the pointer is still selecting
    them (`choosing`) the menu waits, and comes back over them when it is lifted.
    **Fit and centring** (7 Nov 2026): a text box or formula bigger than what it shows (`SelItem.loose`:
    a formula in a box as wide as a line of text, one line in a wider box, a box given a height; not a
    layout's placeholders) gets **Fit** beside the alignment — `edit.ts fitBoxes`: a formula or a
    line becomes auto width anchored on the side it is aligned to (so it follows the formula as it is
    edited), wrapped text a box as wide as its widest line, a height of its own goes, and what is in
    the box stays where it was (measured before and after, `layout.ts contentRect`). The alignment
    palette has *Centre in the box* and Top / Middle / Bottom for every box with a height of its own
    (`valign` with `centre`: one step). A new formula object is auto width, centred on the click (or in
    the box drawn), and a displayed formula that is all of a positioned object has no display margins
    or leading (runtime `math.ts`), so its box is the formula's — it used to be 480 px wide and twice
    the formula's height.
  * **List items move by drag and drop** (`runtime/listdrag.ts`, as in documents): with a text box
    selected or being retyped, a grip (in the overlay's shadow root) shows left of the bullet of the
    item under the pointer — of every item for a finger or a pen. Dragged, a line shows where it lands:
    before any item of any list of that box, or at a list's end; where two places meet (a nested list's
    end, the outer list's next place) the pointer's x picks the innermost list it is right of. Not
    retyping, the drop is one `move` op (the index counts the list's element children without the
    item); an item dragged out of a nested list it was alone in sends `remove` (that list) + `insert`
    (the item's source) in one commit — the splices do not overlap. Retyping, the item moves in place
    (the caret kept) and is sent with the text; **Alt+↑ / Alt+↓** there move the caret's item. Esc
    cancels. While suggesting it is recorded as the canvas's other operations are (core `review.ts`
    `reviewOps`): a move within its list is a suggested change remembering the old place (`@i`), out of an
    emptied nested list a suggested deletion + insertion, into another list a direct move.
  * **The canvas's tools** (PowerPoint's and Inkscape's, `runtime/edit.ts`, `runtime/arrange.ts`,
    `runtime/view.ts`, `runtime/crop.ts`): shapes (rectangle, rounded, ellipse — boxes that centre
    text typed into them — and triangle, diamond, star, hexagon as SVG polygons stretched to their box
    with a constant-width outline), lines and arrows from where the drag started to where it ended
    (Shift: 45° steps), **Draw** (P; `deckink.ts`: pen, highlighter and eraser E with the documents'
    margin-ink presets — a click on the picked colour / width changes it, `ol.deckInk`; the pen, the
    eraser and (21 Nov 2026, `HighlighterSettings.tsx`) the highlighter in hand clicked again open their
    settings — the highlighter's: its colours, another one, its width on a slider with rungs at the
    row's three widths; the pen stays in
    hand stroke after stroke until Esc. A stroke is GoodNotes' (`runtime/freehand.ts` `inkRuns`): a
    line through every point the pen reported (however few: loops stay loops), as far as the pen's
    **rounding** says (`nib.rounding`, default 30 %; strokes saved before it had none and draw at
    100 %): 0 straight from point to point, 100 % a centripetal Catmull-Rom curve — in pieces at the
    pen's sharp turns (`cornered`: more than 40° + 60°·rounding over 2 px either side; a curve through
    a v's point rounded it, which read as stabilized), each piece resampled every ⅔ px on its own (the
    corner points kept exactly) — and smoothed only where needed — whole-px points (older Safari): 3
    of their px but never further than rounding × 0.6 of them (`within`; the runtime gives their size
    in slide px, `coarse: 1/k`); the stroke stabilization — by Tukey's twicing (2·G − G∘G: a plain
    Gaussian pulled small loops in by σ²/2r, the ink "contracted"); its width from the Pencil's
    pressure through `pressureWidth(p, sensitivity)` (usual writing ≈ the nominal width whatever the
    sensitivity — or at the hand's own usual pressure, `nib.usual`, measured by the calibration), the
    pressure smoothed too (raw, it beaded); a finger's, a plain mouse's and the highlighter's even. A
    Mac's Force Touch trackpad presses too (`runtime/pressure.ts`, slides, boards, margins and the
    calibration alike): Safari's `webkitForce` (on the event, else the last `webkitmouseforcechanged`;
    a click's 1 as a quarter, a force click's 2 as three quarters) or Chrome's pointer pressure; a
    mouse's stroke takes pressure only once it changes (`pressed`: a button is a constant 0.5 or 1),
    and a force click's Look Up is held back while a stroke is drawn (`watchForce`). The pen's settings are GoodNotes' (the pen button clicked again:
    `PenSettings.tsx`, `deckink.ts` `nib`, protocol `Nib`, defaults 0 / 25 % / 0 / 0, rounding 30 %;
    each a slider with named rungs, `NibLevels`): fountain or
    **ball pen** (even and round whatever the rest), **tip sharpness** (start, and the end once
    lifted, tapered to a point over 1–6 widths), **pressure sensitivity**, **tip flatness** (a flat nib
    at 30°: width by the stroke's direction, down-strokes full, up-strokes hairlines), **stroke
    stabilization** (up to 6 screen px of smoothing), **rounding** — with a preview drawn by `inkRuns`, plus
    *Scribble to erase* and, once a Pencil has drawn here, *Fingers draw too*. **Calibrate with your
    pen…** opens `PenCalibration.tsx` over everything: guide strokes drawn as a hand draws them (the
    two-thirds power law; arches and points, loops, corners, a spiral and a quickening wave) to trace,
    ruled lines for anything else; the guides are sampled as the measured pen gives its points
    (`asPenGives`: its rate, whole px if so; 240 a second until measured) and drawn faintly through
    `inkRuns` like the pen's own strokes, which are kept as given — both redrawn with the settings as
    they change (*Hold to compare* with the saved ones, *Show the points the pen gave*), the width
    in points (a log slider in quarter points, the pen's presets as rungs; Save puts it in place of
    the preset in use, the pen in hand unchanged); it measures
    the pen (points a second, whole px or not, coalesced or not, pressure range, `usualPressure` = the
    median, which sets `usual` until set by hand) and Save writes `nib` through `saveDeckInk`, so
    slides, boards and documents' margins follow. Docs' and boards' strokes keep the `nib` they were
    drawn with, so a change applies to new strokes only. **Find your ink** (the pen settings, the
    calibration's header, or `/?penlab`; `PenLab.tsx`, 23 Oct 2026) finds the ink by comparing: the
    user writes a line once (points, times, tilt kept in `ol.penLab`), then picks between two inks of
    it (A much better … B much better, either or both horrible; hold a panel to see the other ink in
    its place, Replay writes it again at its pace). The inks are points of `core/inklab.ts`
    `LAB_DIMS` — pressure, its smoothing (`nib.pressSmooth`), where the ink breaks off and is full
    (`liftLo`/`liftHi`, relative to the stroke's strongest pressure), pointed ends, flat nib,
    smoothing, rounding, each scaled to [0, 1] and capped where small handwriting loses its shape —
    and what is asked comes from `core/prefgp.ts`: a preference Gaussian process (ordinal probit for
    the five answers, "horrible" a threshold, a latent bias for the top panel; Laplace by Newton in
    the answers' space; kernel length by evidence), first the `LAB_KINDS` against the best so far,
    then the incumbent against the challenger of largest EUBO, every fourth a Thompson draw, every
    fourth the best of the second or third region against its neighbours, two pairs asked again the
    other way round; pairs that look alike on a small canvas (< 5 % of the ink differs) are not
    shown. Favourites: one per hill of the posterior mean (hill–valley test) within 1 of the best.
    *Use this ink* writes the three lab fields into `nib` (Reset in the pen settings removes them,
    `NO_LAB`). *Send* posts the answers (and the writing if ticked) to `POST /api/ink-lab` (report
    kind `ink-lab`, kept a year; read with `sudo overlyx-telemetry report <id>`); a curator's answers
    pasted into `inklab.ts` `CURATED` become everyone's prior and veto (settings horrible to them
    more likely than not are never shown). `scratch/labrender.mts` draws settings on GoodNotes
    centre lines of the tea_taste handwriting offline. It is drawn by the
    browser's stroker as runs of one width (steps of 2½ %, round caps and joins, each starting where
    the last ended), one `<path>` per width (`inkPaths`) — perfect-freehand's filled outline (before)
    straightened each stroke's first px, made its outline of chords as long as the pen is wide and
    blobbed small loops. Safari's coalesced events on the iPad repeat the last move's points (A B A
    C D C: the line doubled back): `freshPoint` takes only newer ones (on boards and documents' margins too since 22 Oct 2026). (Not the browser's predicted
    point: drawn ahead of the pen, the line drew back when it lifted.) Drawn in the slide itself while the pen moves (an
    `svg.ol-ink[data-ol-runtime]`, one rAF) exactly as it is then written (`<svg class="ol-ink"><g
    fill="none" stroke=… stroke-linecap="round" stroke-linejoin="round"><path fill="none"
    stroke-width=… d=…/>…`, the highlighter translucent with `mix-blend-mode: multiply`; strokes drawn
    before as one filled outline still work — Paint `ink` recolours either), and shown until the
    page has it (`inkArrived`), so nothing flickers or changes on release. Once a Pencil has drawn
    (the runtime says `pencil`; kept as `ol.deckInk` `pencil`), fingers move the slide instead of
    drawing. Palm rejection (runtime `isPalm` / `penLands`; a contact counts as broad past `PALM_W`
    110 px — 46 took the iPad's fingertips for the palm, and no finger swipe ever reached the slide;
    each broad one is reported anonymously as a `client-glitch` of kind `palm` with its size, to tune
    it): touches that come down while the pen is
    on the screen or within 0.4 s after it lifts, or as broad as a palm, are the palm's and count
    for nothing till they lift; those already down when the pen lands are taken for the palm then
    and what they began is undone (a pinch put back, a pull let go, three fingers no undo); a third
    touch well after two others is the hand too. The editor hears `penDown` and does the same for
    the hand resting on the grey canvas beside the slide (which moves the slide only after 10 px).
    **Scribble to erase** (`core/scratchout.ts`, the same in documents' margins and on whiteboards;
    see *Scratch-out and the pen's flow* below). Selected,
    a stroke's toolbar is its ink colour (kind `ink`). The eraser hides the strokes — Draw's, and open
    unfilled paths — it passes over and removes them in one change on release); handles as in Inkscape: a click selects with the
    resize box, a click on the selected object again turns its handles into rotation arrows off the
    four corners (the centre marked; any arrow turns it, CSS `rotate`, Shift: 15° steps, snaps to
    0/90/180/270) and the next click back, a double click edits its points (a path) or its text — the
    round handle on a stem above the box is gone; resizing a rotated box works in its own
    axes, a line's ends are dragged by themselves, Alt+drag moves a copy, a click on one of several
    selected objects selects it alone, a shape takes text (double-click or start typing).
    **Groups** (`edit.ts isGroup`: a `div.ol-group`, or any box holding nothing but positioned objects
    and no text of its own — kind `group`, never a text box): selected, moved and resized as one; the
    toolbar and the quick menu have Group (two or more selected, Ctrl+G) and Ungroup (Ctrl+Shift+G)
    buttons of their own. Ctrl/⌘+click (`memberAt`) selects the object of the innermost group under
    the pointer *and the same press drags it* — better than Inkscape, where Ctrl+drag only constrains
    the move — Ctrl+click on it again goes into its drawing; outside groups it picks a drawing's part.
    A plain click then stays inside that group (its box drawn dashed, the tag says "Group ▸ Text"), a
    double click on a member's text retypes it, Escape goes a level up. After an object of a group is
    moved, nudged, resized, turned, aligned or deleted, `refitGroups` fits the group's box around its
    objects again and shifts them inside it so nothing moves on the slide (skipped for a turned or
    flipped group); `commit` merges the style edits of one element (one commit's splices must not
    overlap). Resizing a group scales its objects' boxes (left / top / width, height where fixed; the
    text keeps its size, as in PowerPoint), in proportion at the corners. Parts of one drawing group
    into a `<g>`; ungrouping a `<g>` hands its transform and paint to its parts.
    **Row and column groups**: Arrange ▸ *Group in a row / column*, or a selected container's
    *Group layout* control, keep a gap, cross-axis alignment and optional equal widths/heights.
    They are ordinary `div.ol-group` flex containers (`grouplayout.ts`), so text/size changes reflow
    their items in the canvas, presentations and exports. Items remain selectable and editable;
    the layout owns their positions. Resizing the container lets its layout respond, without
    scaling fixed gaps. *Free* and Ungroup keep items at their measured positions.
    **Parts of a drawing**
    (the letters of a logo, a ring: `edit.ts partBox`) have the same handles as any object — a resize
    box turned with them, rotation arrows on a click again — worked through their own `transform`,
    kept as one tidy chain `translate(p) rotate(a) scale(sx sy) translate(−c)` (c the centre of their
    own box, `formText`; a move, a nudge and Arrange ▸ Rotate write it the same way, so a part's chain of
    translates is tidied on its first move); their box includes half the stroke (Inkscape's visual
    box); a skewed transform keeps the old move-only behaviour. **The Objects pane** (`ObjectsPane.tsx`,
    `runtime/objects.ts`; the tree button beside the code and comments toggles, remembered as `ol.objPane`): Inkscape's Objects
    dialog / PowerPoint's Selection Pane — the slide worked on as a tree, front first, each group and
    drawing (and a drawing's `<g>`s) opened up (more than 12 inside: folded), rows named by
    `data-ol-name`, a drawing's or part's id, or the text; a click selects at any depth (Shift/Ctrl:
    one more), hovering outlines the object, a double click renames (`data-ol-name`, also shown in the
    canvas's tag), the lock locks, a row dragged onto a sibling restacks it (`restack`: a `reorder`
    op). The runtime sends the tree (`objects`) only while the pane is open, deduplicated, after every
    selection, source and slide change. `reconcile.ts` now keeps `data-ol-locked` and `data-ol-name`
    in step with the text (a lock did not hold on the canvas until a reload). With the keyboard still
    in the editor (a click on the canvas leaves it there), Escape and the arrows reach the canvas as
    `canvasKey`. **Units**: the interface shows physical units, never px (`deliverable/units.ts`; a
    CSS px is 1/96 in, so a 1280 × 720 slide is 13.33 × 7.5 in): font sizes in points (the size box,
    − / + and Ctrl+Shift+, / . step Word's ladder; written `font-size: 28pt`), line weights in points as
    PowerPoint lists them (¼ … 12 pt; borders written in pt; an SVG shape's `stroke-width` converted to
    its own units through its scale on the slide, `userScale`, unless `non-scaling-stroke`), corner
    radii in points, the crop frame's size in mm (inches for en-US). Border widths are read from the
    source (`declaredPx`): Chrome snaps computed ones to device pixels. Positions written by drags keep
    the units the element had; agents' reports (`report.ts`) stay in CSS px, the units they write.
    *Arrange* (the toolbar's,
    the object menu's, the keys): order (front / forward / backward / back as one `reorder` op of the
    parent's children — the text between them stays put), align (to the slide for one object, to the
    selection for several), centre on the slide, distribute (equal gaps), rotate 90°, flip (CSS
    `scale`, an SVG shape a transform), group (a positioned `div.ol-group` around them, their
    left/top made relative to it) / ungroup, lock (`data-ol-locked`: selected, not moved). Paint:
    fill, border colour / weight / dash, corner radius, opacity, shadow, arrow tips — CSS for a box,
    attributes for the shapes of an SVG (`currentColor` lines through the drawing's `color`). Text:
    font (web fonts linked from Google Fonts when first used), size, B I U S, colour, highlight,
    alignment, vertical alignment in shapes, lists, line spacing — on the selected runs while typing
    (`execCommand` with CSS spans, `fontSize`), on the whole box otherwise. **Files dropped** on the
    canvas (or pasted): a picture is uploaded and centred on the drop point; an **SVG becomes a
    drawing in the page** (`sourceops.ts inlineSvgHtml`: scripts, handlers, foreign content, links
    out of the file and Inkscape's private markup removed, ids prefixed so drawings never share one,
    sized from its viewBox) whose shapes can be selected (Ctrl+click), moved (a `translate` in their
    parent's coordinates) and painted; a huge one goes in as a picture. **Inkscape's path tools**
    (`runtime/pathedit.ts`, geometry in `runtime/pathops.ts`): double-click a path (or a drawing of
    one shape; a polygon, rectangle or ellipse is made a path first) or press N — the **node editor**:
    nodes (diamond = corner, square = smooth) and their handles dragged, a smooth node's handles kept on
    a line, a rubber band or Shift selects several, double-click the outline adds a node there
    (de Casteljau: the curve keeps its shape), double-click a node switches corner / smooth, Delete
    removes, arrow keys nudge; its toolbar row adds / deletes nodes, makes them corner or smooth, the
    segments between them straight or curved, breaks, joins, closes the path; Enter, Esc or a click
    beside it ends it and fits the drawing's box (its viewBox) to the path again. *Path* (in the
    selection's toolbar): **Union, Difference** (the bottom object minus the others), **Intersection,
    Exclusion** (polygon-clipping on the outlines flattened to 0.1 px, Béziers fitted again —
    Schneider's algorithm — straight edges and corners kept; boxes of HTML, rotated or not, count by
    their outline; the result takes the bottom object's place and paint, inside the drawing when all
    were parts of one), **Combine** (Ctrl+K) / **Break apart** (Ctrl+Shift+K), **Object to path**,
    **Simplify** (Ctrl+L), **Reverse**. The **Bézier pen** (B, in *Lines*): a click is a corner, a
    drag pulls a smooth node's handles, the first node again closes the path (filled), Enter or a
    double-click ends an open one (a stroke), Backspace takes the last node back. **Formulas** are
    edited with **LyX's formula editor** (`runtime/mathedit.ts` + `MathOverlay.tsx`): while a text
    is retyped its `\(…\)`, `\[…\]` and `$$…$$` are typeset chips; a click on one, an arrow key into
    it, a double-click on a formula object, Ctrl+M (Ctrl+Shift+M displayed, or ∑ while typing) or
    `$` typed (as in documents: `$$` displayed, the closing `$` leaves it, Backspace in the empty one
    gives the dollar back) opens the document's `LyxMathField` exactly over it — WYSIWYG, nothing
    changes when it opens or closes: the slides' math font (New Computer Modern, `setLayoutMathFont`
    while the deck editor is open, its data fetched up front), MathJax's em as drawn (the SVG's
    viewBox: scaled to the text's x-height), on the formula's baseline, growing from its line's side
    (a centred formula both ways; `MathBox`), shown only once drawn (`mathShown`) and kept, still,
    until the chip is back (`mathClose`). Until the formula is changed the field shows only its
    cursor, selection and frame (`.dl-mathedit.kept`, `mathShown`'s `keep`, the chip's
    `data-ol-mathkept`): what is seen stays the page's own drawing of the formula. The page draws
    outlines (SVG), the field text, and browsers set text on whole pixels — the field's drawing of
    the same formula, laid out the same to a quarter pixel, came out up to a pixel off and lighter,
    so a click on a formula moved it and leaving moved it back. With the first change the field
    draws it (`mathShown` again, the chip hidden); it does so from the start where the two drawings
    do not coincide (an empty formula, empty boxes, widths more than a pixel apart) or the page's
    runtime is an older one (no `kept` in its answer). Keys typed before the field has the keyboard
    are held on both sides and replayed in order (`mathKeys`, `typeKeys`). The math row is in the
    toolbar (fraction, scripts, roots, delimiters, matrices, the panels); the formula goes back as
    you type and when left (arrows, Esc, a click elsewhere), keeping its source as written unless it
    changed (merely opening one no longer rewrites it); the formula tool makes an empty one and opens
    it (left empty, it goes). A formula's TeX is never on screen (`runtime/math.ts`): elements with
    TeX are invisible (`data-ol-texwait`, opacity — still clickable) from the moment they are parsed
    until MathJax has typeset them, MathJax is fetched while the page's fonts load, and a formula
    typeset before is put back as a copy of its rendering at once (MathJax's SVG is in ex of the
    surrounding font, so it fits anywhere) — after an edit, a retyped text shown again, a chip.
    Decks keep inline formulas unbroken by default; a page's
    `<meta name="overlyx-math-inline-breaks" content="on|off">` overrides this. Changing it reloads
    the frame so cached formulas use the same setting. A click with the Text tool creates an
    auto-width label (`width:max-content`); a drag creates a wrapping box. *More text options*
    switches to fixed width or auto width anchored left, centre or right (native CSS `translate`).
    A resize saves the text's line count in `data-ol-wrap-lines`, and so does typing in the box on the
    canvas (the lines the typist sees are the ones meant; since 5 Dec 2026 — a box drawn for a poster's
    column warned "Wraps to 4 lines" as soon as a paragraph was typed into it, and measuring the box
    being typed in left `style=""` on a typed line break). If later edits from elsewhere — a co-author,
    an agent, the Code view — or font changes add soft-wrapped lines, the canvas marks the box and
    `render_page` reports “wraps to N lines”.
    Explicit breaks alone do not warn; existing boxes acquire their baseline when resized.
    **LaTeX beyond formulas — beamer's feel, plain LaTeX in the HTML** (core `html/refs.ts`, the
    server side `html/deckextras.ts`, runtime `cite.ts`): **citations** `\cite{key}` (natbib's
    `\citep`, `\citet` …, notes, several keys) from the project's .bib files (all, or those of
    `<link rel="overlyx-bibliography" href>`), shown `[1]` in citation order or author-year
    (`<meta name="overlyx-citations" content="authoryear">`), an element of class
    `ol-bibliography` (the *References* tool) listing the works cited; the servers (web
    `deliverables.ts extrasOf`, VS Code `host/deliverables.ts`) give the runtime the cited entries
    and the macros with the page (`window.__OL.bib/.macros/.citeStyle`), the editor sends entries
    of keys cited later (`bib`, `/api/docs/<deck>/bib?keys=`); a key no .bib has shows `?`.
    **Numbered equations and references** are MathJax's (`tags: 'ams'`, `\label`, `\eqref` /
    `\ref` anywhere in the text): whenever a formula that numbers or refers is typeset again,
    every such formula is typeset again in page order from a fresh count (`renumber`), so numbers
    stay LaTeX's through edits; LyX's formula editor numbers a displayed formula (Alt+M N or the
    math row's *(1)*) and labels it (*Label*), the text's *Cross-reference* picks a label.
    **Macros** of `<link rel="overlyx-macros" href="../paper/macros.tex">` (and what it
    `\input`s) in every formula, on the slide and in the formula editor. **Steps** (beamer's
    overlays, PowerPoint's animations; core `html/steps.ts`): `data-step` on any object, an SVG's
    paths and inline text (`span`, `strong`, `em`, `u`) too, is a beamer overlay specification
    (a lone `3`: from step 3 on; `-3`: gone from step 4; `2-4`), `data-steps` on a list (items one
    by one). The *Animation* pane (`AnimationPane.tsx`,
    runtime `animate.ts`) edits the slide's sequence, not the strings: *Appear* / *Disappear* put the
    selection on the next clicks in the order it was clicked (or all on one click), *Click objects
    in order…* adds each object clicked (Shift: same click as the one before, Ctrl/⌘: a part of a
    drawing), ↑ / ↓ move an event a notch (with the step beside, then past it), gaps close. Badges on
    the canvas: blue the steps an object appears at, red those it disappears at. Presenting goes
    through a slide's steps first and back to the previous slide's last step. While typing, select
    words within one paragraph and use **Appear on step…** in the text toolbar or quick menu;
    step 1 removes their inline steps, and hidden words keep their space.
    **Download ▸ PDF with click steps** exports each step
    with the presenter's visibility rules, including inline reveals (at most 1000 pages;
    `deliverable-pdf?path=…&steps=all`). Ordinary PDF export still shows everything. **Transitions and
    timed advance** (21 Nov 2026; core `html/transitions.ts`, runtime `transition.ts`, the Animation
    pane's top part `SlideFx.tsx`): `data-ol-transition="fade"` (or `push`, `wipe`, `none`, with an
    optional length, `"push 0.8s"`) on a slide says how it comes in when presenting, on `<body>` how
    every slide does (a slide's own wins; `none` cuts to it whatever the deck's); `data-ol-advance="5s"`
    makes a slide go on by itself — each of its steps, then the next slide, that long after the last
    (a click or key still goes on at once; `click` on a slide undoes the body's). The pane sets them for
    the slide shown or the slides selected in the slide list (None · Fade · Push · Wipe, Speed and After
    on sliders with rungs, *Apply to all slides* moves them to `<body>`), each choice one change of the
    text. Presenting (also the presenter view, Linked screens, the website) keeps the slide before on
    screen (`data-ol-leaving`, placed as the current one) while the new one comes in through the Web
    Animations API on `translate` / `opacity` / `clip-path`, so the fit and the zoom stay the
    placement's; push and wipe run backwards going back; a jump (Home, a number, the overview) cuts;
    reduced motion makes every transition a short fade. The timer waits while the screen is black or
    white, zoomed or on the overview. The slide list marks such a slide quietly under its number
    (runtime `index.ts` `.fx`: two slides for a transition, a clock for one that goes on by itself; its
    tooltip says which). Neither shows in the PDF (one page per slide, or per step with click steps),
    PNG or PPTX export. `<meta
    name="overlyx-steps" content="dim">` shows hidden objects faintly. While a text is retyped, references and citations are
    uneditable chips, environments editable formulas. The text row's insert group matches the
    documents': link (Ctrl+K), cross-reference (Ctrl+Shift+I), citation (Ctrl+Shift+C, the
    documents' dialog incl. finding papers online), inline / display formula. render_page reports
    citations of unknown keys and references to missing labels.
    **Pictures**: double-click
    crops (PowerPoint's: the whole picture ghosted, drag it inside the fixed frame, its corners scale
    it, the black handles change the frame; written as `div.ol-crop` with the `img` inside —
    resizing the frame scales the picture with it), crop to an aspect or a circle at once, *Reset
    crop*, **Remove background** (`bgremove.ts` + `BgRemoveDialog.tsx`, no ML: background colours
    from the border, a smooth backdrop fitted to it, a flood fill from the edges with a tolerance,
    keep / remove brushes, a soft decontaminated edge; in a worker; saved next to the original as
    `<name>-nobg.png`, the original kept), *Replace picture*. **Touch and pen**: the canvas takes
    every gesture (`touch-action: none`) — a finger on a selected object moves it; on an object not
    selected it pans as on nothing (a swipe sideways turns the slide, as in Keynote on an iPad: slides
    are mostly covered by their objects), a tap selects the object and held still a moment (450 ms)
    it is picked up and moves; on nothing, held still it draws a selection box; two fingers
    pinch-zoom and pan; the pointer is captured by the
    element pressed (a drag leaving the frame keeps going; clicks still land on the object).
  * **The canvas around the pages**: by default the editor paints its surroundings in the page's own
    colour (the body's background, reported by the runtime), so frame and editor are one surface; a
    right-click on the canvas (or *Canvas* when nothing is selected) sets another colour, a
    transparency checkerboard for the canvas, or one under the slides (where a slide has no
    background of its own) — a view setting of this browser per document (`ol.canvas:<path>`),
    never written to the file. **Zoom**: Ctrl+wheel / a trackpad or two-finger pinch zooms about the
    pointer (the frame's scroll keeps the point, the editor pans sideways when the zoomed frame is
    wider than the canvas); while it changes the zoom is said over the canvas (`app/zoomhud.ts`,
    `[data-dl-zoomhud]`: "137 %", "Fit · 64 %" when fitted or held there — written into the element from
    SlideView's `onLive` once a frame, as the toolbar's figure catches up only once a pinch rests; it
    fades 0.8 s later). **The zoom's levels** (12 Oct 2026, the user: "the zoom to work and lock in
    slides, posters and docs" — the PDF viewer's fits on the canvas too; `viewport.ts` `viewLevels`):
    *Fit slide* / *Fit poster* (the whole slide, edge to edge), *Fit width* (its width the canvas'),
    and *Fit content* (what is on the slide — its margins left out — as big as the canvas takes it,
    16 px of room; a fourth, *Trim margins*, what is on it as wide as the canvas, was taken out again the
    same day at the user's word: "seems weird"). What is on the slide comes from
    the page with every layout (`Solo.content`, runtime `solo.ts` `contentRect`: its words, pictures,
    drawings and boxes drawn with a fill, a border or a shadow, not a box ≥ 90 % of the slide — its
    background —, clipped to the slide). Of levels within 7 % of each other only the first is one
    (`viewDetents`: Fit, Fit width, Fit content — a wide slide in a wide canvas has Fit
    and Fit content only). The toolbar's zoom menu (`select.dl-zoom`) lists them and 50–200 % and says
    the level the zoom is at. **A pinch stops at the levels** (`app/zoomdetent.ts` `DetentPinch`, as the
    PDF viewer's fits; fingers, a trackpad's Ctrl + wheel, Safari's gestures): within 7 % it snaps on and
    holds until pinched past it (×1.35 Fit, ×1.2 Fit width, ×1.45 the content's), the slide giving a
    quarter of the pull, and let go held or near one it springs onto it (`goToLevel`, 260 ms): Fit
    content puts what is on the slide in the middle, the widths centre across and keep the place up
    and down (`levelAnchor`). Fingers that leave a level no longer keep the slide's point exactly under
    them (the hold took some of their spread). − / +, Ctrl±, and a mouse wheel's notch (≥ 50 px: ×1.25,
    no more ×e) step and stop at the levels on their way (`stepOnto`). A view at a level stays at it
    when the canvas changes size and on another slide (that slide's content), not when what is on the
    slide changes as it is edited. *Fit slide* / *Back to slide N* appears when zoomed in or when the
    slide in view is mostly off the screen (Ctrl+0).
  * **One slide per canvas** (11 Oct 2026, the user: "each slide in a deck its own canvas, no
    scrolling through slides apart from the slide side menu"): in a deck or poster the canvas frame
    shows only the current slide (`runtime/solo.ts`: `html.ol-solo`, the other slides `display:
    none`, the page laid out simply around it as for printing, 48 px of room for handles), fitted
    into the canvas both ways, edge to edge (no room round it: the pan margin, 32 px, comes in only as
    the slide grows past the canvas — `panRange`), and centred; the rail, Page Down / Page Up, a
    **swipe sideways** and selecting an object of another slide (undo, the code view) change it, the
    zoom stays. The swipe (`SlideView.steer`, Safari's swipe between pages): a scroll or a finger whose
    way is clearly sideways, the slide in its place and across the canvas or at that side's edge when
    the swipe began, shows the pull on the rubber band and turns the page after 90 px of scroll (once
    a swipe, momentum and all) or, a finger, a sixth of the canvas or a flick; the next slide comes
    in from that side (`enter`). Sideways it never comes loose; up and down, and zoomed in mid-slide,
    it pans and pulls loose as ever. **Only sideways** turns or adds a slide (the user, 25 Oct 2026,
    who also draws beside the slides): up and down never do, in full screen and drawing focus either —
    they pull the slide, and far enough set it loose there too (the way to the canvas round it; it was
    fastened while drawing, and the canvas never came within reach); the Pencil never
    swipes, and a hand resting beside the slide as the Pencil lands lets go without turning. On a touch screen a finger's swipe on past the **last slide adds
    one** (`addsPage`, GoodNotes' next page): pulled 22 % of the canvas (`ADD_PAGE`; no flick, no
    scroll; begun at the slide's edge or near a fit — a pan of a zoomed-in detail that runs on past
    the last slide's edge adds nothing), the room the pull opens shows the new slide as a dashed page
    with a ring filling in it, *Pull for a new slide*, then *Let go: new slide* —
    the last slide's design (`sourceops.ts` `nextPageHtml`; no title placeholder after a slide
    without a title, a page written on by hand). **Full screen** (25 Oct 2026, touch screens: the
    toolbar's ⛶ button, also in the side column): the app's bars, the files, the rail, the notes, the
    panes and the toolbars go (`html.ol-deck-full`, `.dl-full`), the slide is fitted edge to edge into
    the whole screen, Undo, the pens (their tap: the Draw row under them) and ⤡ back wait on its top
    right corner (the drawing focus' pill), swipes sideways turn the page and a page turned says
    "3 / 12"; the browser's own full screen is asked for too where there is one (not in a web app from
    the home screen) and leaving it leaves the editor's as it is. **Beside the slide** (25 Oct 2026, the
    user: draw "on the canvas outside of the slides"; PowerPoint's pasteboard): a deck's frame holds
    half a slide of room each way round the slide shown (`protocol.ts` `soloPad`; runtime `fitPad`
    from the shown slide's size — the hidden first slide measures nothing — and `Solo.width`, the
    frame width the editor gives it), the slide's own overflow shown while editing, a dashed edge
    round the room and *Beside the slide · not shown when presenting* over the slide's corner. The
    pen draws there (runtime `besideSlide`): the stroke is the slide's, at coordinates outside it, and
    an object wholly outside its slide carries `data-ol-aside` (`ASIDE_ATTR`; set when drawn — the
    editor's `besideIt` — and when moved off or back on — runtime `asideOp`), drawn at 60 % while
    editing and hidden in every other mode (presenting, the rail's thumbnails, printing, the published
    page). It is reached by a pinch out past Fit or a pull up or down that sets the slide loose.
    The editor sizes the frame to the
    slide and moves it by a transform set outside renders (`deliverable/viewport.ts` `SlideView`; a zoom
    too while it goes on — `zoomTo`, `placeAt` hold a `live` scale the editor's `zoom` takes over ~120 ms
    after the last wheel step or when the fingers lift, so a pinch renders no Preact; `will-change` only
    while it moves and the offset on whole device px at rest — iPad blur). A pinch is absolute: the
    runtime sends both fingers (frame px and screenX/Y, `pinch`), the editor keeps what was under their
    middle under it at the scale their distance gives — measured in screen px, as the frame's own px
    change with each step (incremental factors in frame px took back every other step: the jank); a
    finger's pan is in screen px for the same reason. Two fingers that pan do not zoom
    (`deliverable/gestures.ts` `pinchFactor`): they zoom only once ~12 % closer or further apart, and
    once their middle has gone 24 px first the gesture is a pan and holds the scale unless they close
    or spread by a third (a pan's fingers never stay exactly as far apart: every pan zoomed a little).
    The same on a web page's step-by-step pinch. Safari's `gesture*` events are ignored while fingers
    are down (the iPad sends them alongside the pointers: a second zoom). Fingers on the grey canvas
    beside the slide do what they do on it (`canvasTouch`: one pulls, two pan and pinch, three undo;
    `.dl-canvas` is `touch-action: none` — the iPad zoomed the whole page there). Three fingers: a tap
    or a swipe left undoes, a swipe right redoes (`history`, a "↶ Undo" sign; `triGesture`). The runtime's script is `/_ol/runtime.js?v=<its
    mtime>` (server `runtimeSrc`): cached for an hour, an open browser kept the old one after a deploy.
    The other way round — a tab left open over a deploy runs its old editor against the newest runtime,
    which every frame it opens gets — the runtime's `ready` carries its build (`build`, the build time
    as the app's; none before 5 Dec 2026): one of another build than the last this tab met runs the app's
    update check at once (app/update.ts `checkForUpdateNow`), which offers the reload, instead of at its
    next quarter hour. Messages either side does not know are dropped, and new fields are optional.
    The view:
    zoomed in it pans as far as the slide's edges and a margin; a scroll, a finger or a pinch past
    that — or while the whole slide fits — pulls it against Apple's rubber-band resistance, the
    slide stretching a little towards the pull, and on letting go it springs back into the middle
    (the user: "snap into centered position in an apple pull to refresh gooey like fashion"; a
    scroll lets go after 140 ms without wheel events; reduced motion: no spring, no stretch). A ring
    in the gap behind the slide (`.dl-pull`, `--k`) fills as the pull goes on; pulled `BREAK` (160) px
    past the edge (scrolled or dragged: about 80 px shown) it pops and the slide comes loose (the
    user, 11 Oct: "i can never get it to actually leave the focussed view — it should need just a
    little force, and some intuitive visual indication"). Loose, it moves one to one wherever it is
    scrolled (a fifth of it stays on the canvas), stays where it is let go, and let go within
    `snapDistance` of its place it snaps back in; the "⤢ Centre slide" button, Ctrl+0 and another
    slide bring it back too (no outline of its place: the user asked for just the button). Only a scroll begun at the
    edge sets it free (momentum carried over the edge while zoomed in just bounces, as with Safari's
    swipe between pages); a finger always can. A scroll resumed while the slide springs back catches
    it; wheel deltas are not scaled by the frame's zoom (a finger's moves are). Web
    pages keep the scrolling frame. The rail's right edge (`.dl-rail-grip`) drags it wider or
    narrower (110–480 px, `ol.deckRail`, double-click resets). A selection is named at its top
    left corner in the canvas (`selectionLabel`: Text, Shape, Line, Picture, SVG, "SVG ▸ path",
    Group, Formula, "3 shapes") and the contextual toolbar's sections carry the same names (the
    selection's own first: a shape's Shape tools before its Text ones; Arrange; Slide; Points while
    editing nodes; Formula; Crop). Objects a drag would move show the system's four-way `move` cursor
    (Chrome and Safari on macOS draw the OS's own; until Dec 2026 a drawn SVG copy, thinner and blurred
    on Retina screens), kept for the whole drag — resize and rotate drags keep their handle's cursor. Right-click on a
    drawing: *Edit points* opens the node editor on the shape under the pointer (a rectangle,
    ellipse or line becomes a path first).
  * **Comments and suggestions** (11 Oct 2026, the user: "build track changes and comments for
    layout mode"): kept in the page's own text, as LyX keeps them in a document (`core
    html/review.ts`; agents are told in `DELIVERABLE_GUIDE`). A comment thread is JSON in
    `data-ol-comments='[…]'` on an object or slide (`by`, `at`, `text`, `re` replies, `done`, `quote`:
    the words selected while typing); Ctrl+Alt+M, the 💬 tool, *Comment* in the object / slide / rail
    menus start one; pins on the canvas open it (`runtime/review.ts`), the words it quotes are
    highlighted (CSS Custom Highlight API). **Suggesting** is the mode switch's (`EditModeSwitch`
    with the deck's own Show-changes filter), a setting of the page like `\tracking_changes`
    (`<meta name="overlyx-suggesting" content="on">`); while it is on the canvas's operations are
    rewritten before they become splices (`reviewOps`): an addition gets `data-ol-ins="Name|time"`, a
    deletion `data-ol-del` (the object stays, faded and hatched), a change `data-ol-chg` +
    `data-ol-was` (the old attribute values; `@outer` the whole element for crops / path edits /
    ungrouping, `@i` the old place for reordering and slide moves), retyped text `<ins
    data-ol-by>` / `<del data-ol-by>` from a word diff of the old marked text and the new one
    (`trackInner`: formulas and commands atomic, list items / paragraphs added or deleted marked as
    elements, earlier authors kept, deleting someone's suggested words drops them, old deletions
    re-anchored). While retyping, deletions are struck through at once and typing is underlined
    (`trackInput` on `beforeinput`; only presentation — the commit's diff is the truth), deletions
    are `contenteditable=false`. The head, speaker notes and what is itself a suggested addition
    change directly; copies (duplicate, paste) carry no comments or marks in any mode, and a
    replaced element keeps them. The **Review pane** (`ReviewPane.tsx`, this slide / all) lists
    threads and suggestions (one card per object and person, summarised: "Moved · Resized",
    "Typed … · Deleted …") with Accept / Reject, Accept all / Reject all (`resolveOps` /
    `resolveAll` rewrite the marked source; one undo step); the contextual toolbar's *Suggestion ·
    Name* section accepts or rejects the selected object's. A selected changed object shows its
    original faintly where it was (a ghost clone, `data-ol-runtime`). Outside the editor
    (presenting, the PDF, `render_page`, *Open in a new tab*) the page shows with the suggestions
    accepted and deleted slides are not presented; the rail marks changed slides, deleted ones and
    open comments; the web-page zip is `publishedText` (accepted, no comments). Viewing makes this
    editor read-only; a web page in Viewing runs — **▶ Preview** (where decks have ▶ Present) is
    the same switch: the runtime's view mode in a frame over the canvas (whose clicks only select),
    its buttons, links, forms and scripts working, loaded again once a change has settled, at the
    place it was scrolled to (`liveView` in DeliverableEditor.tsx; both shells, so also VS Code). The runtime syncs these `data-ol-` attributes like any source attribute
    (reconcile.ts `SOURCE_OL`); `stopText` re-pairs a retyped element's children (`linkTree`) —
    without it a later attribute change duplicated a text's inline elements.
  * **The comment pen and push to talk** (7 Nov 2026, the user: "a new 'comment' pen that renders in
    high-vis orange with a glow underneath … a push to talk (+lock option) button that records
    commentary given alongside drawing. Process this into a format that makes it usable for agents to
    implement feedback"; `core/voicecomment.ts`, `deliverable/voice.ts`, `VoiceTalk.tsx`). Draw's row
    has a **Comment pen** beside the highlighter (decks, posters, web pages — where comments can be
    made; `drawingToolbar` `comment`): one colour (`COMMENT_INK` #ff5c00, `core/inkpresets.ts`), its
    own widths, the pen's nib; its strokes are ink objects marked `data-ol-comment-ink="k…"` (an id
    each), drawn with a glow beneath (`COMMENT_GLOW`, a CSS drop-shadow from `runtime/review.ts`;
    the editor's live stroke too), never scribbling out what they cross, **review marks**: shown on
    the editing canvas, the rail and an agent's `render_page` (the `check` mode; the overlap lint
    passes over them), never presented, printed, opened in a new tab or published (`publishedText`
    `stripCommentInk`); the Review pane's *Comment pen* switch hides them (`ol.deckCommentInk`).
    With the comment pen in hand a **microphone pill** sits over the canvas (it stays while the Draw
    row folds away): **hold** the microphone to talk — draw with the other hand or the Pencil — and
    let go to finish; a **tap**, or the **lock**, records hands-free until the microphone (then ■) is
    tapped. **Who puts it into words** is an AI feature (Settings ▸ AI ▸ *Spoken comments*, kept per
    browser as `speechEngine`; `deliverable/speechchoice.ts`; said in the button's tooltip and the
    settings): *Automatic* (the default) takes **Whisper** where the account has an OpenAI key — its own
    API key from the model menu (agentkeys.ts, sealed; used by the server, never sent to the browser),
    else the server's `OVERLYX_OPENAI_API_KEY` (see Secrets) — then the browser's speech recognition,
    then Gemini on the server; a chosen one that is not there falls back in that order. *Whisper*: a
    recording (MediaRecorder: webm/opus, Safari's mp4) goes, as the browser made it, to `POST
    /api/ai/transcribe` with `engine: 'whisper'` when the microphone is let go (ai.ts
    `transcribeWhisper`: OpenAI `/v1/audio/transcriptions`, `OVERLYX_AI_WHISPER_MODEL` default `whisper-1`
    — the one model with `timestamp_granularities`, so the words come back with their times —
    `verbose_json`, the browser's language as a hint; 25 MB / over an hour at most); `whisperStretches`
    cuts the segments into sentences timed by their first word and drops what Whisper itself calls
    silence (`no_speech_prob` > 0.6 with `avg_logprob` < −1); about $0.006 a minute (OpenAI's price
    list, Nov 2026). Meanwhile the pill shows how loud the microphone hears you (`startMeter`) — no
    live caption, which would send the same audio to Google or Apple as well. *The browser's speech
    recognition* (Chrome / Edge: Google's speech service; Safari on the Mac and the iPad: Apple's):
    words at their time as they are heard, a caption in the pill, nothing through the server; when the
    service refuses (offline, the language), a recording for the server's engines instead. *Gemini*:
    the recording as 16 kHz WAV, `engine: 'gemini'` (`transcribeSpeech`, OpenRouter `input_audio`,
    `OVERLYX_AI_SPEECH_MODEL`, default the ink reader's Gemini). 60 an hour per account either way; the
    answer says which engine heard it, and a failing one (no credit, a refused key) is followed by the
    other before giving up. Where nothing can, **the recording is kept** in the
    project next to the page (`comments/voice-YYYYMMDD-HHMMSS.webm`, through the host's upload) and
    the comment says it was not transcribed (the pill says why). A finished recording and the comment strokes drawn
    during it — or in the 30 s before it (`LEAD_MS`: draw, then explain) — become **comment threads,
    one per slide** they touch (turning the slide while talking splits the words by the slide shown;
    a slide only drawn on gets all of them), on the slide, by this person (`planVoiceComments`). A
    thread holds, besides the usual fields, `voice` (`start`, `secs`, `said: [{t: ms from the start,
    text}]`, `how`: device / whisper / server (Gemini) / none, `audio`) and `ink` (`ids` of its strokes, their `box` in
    slide px, `on`: the objects under them in a few words — `runtime/edit.ts strokeUnder` sends their
    paths with the stroke). The Review pane shows "Spoken · 0:12 · 2 marks over “Results”"; a click
    selects its strokes; **resolving or deleting it takes its strokes away** (Undo brings them
    back); comment-pen marks no thread is about are counted there with *Remove*. Agents:
    `list_comments` on a deck gives each thread's slide, words with their times, and the strokes
    (`agentComments`); `render_page` shows the strokes; `resolve_comment` resolves one and removes its
    strokes (`resolveThreadText`). Documents' margins and whiteboards have no comment pen yet (the
    pen in hand there is the ordinary pen).
  * **Guides** (12 Oct 2026, the user: "guidelines + an option to reset them, possibly tied to a slide
    master"; `deliverable/guides.ts`, `runtime/guides.ts`), as PowerPoint's: lines across the slide that
    moved and resized objects snap to (edit.ts `snap`, with the slide's and the objects' edges), drawn
    only on the editing canvas (the overlay) — never in a slide, the rail, a presentation or an export.
    Written in the HTML as `data-ol-guides="x640 y360"` (slide px from the left / top edge): on
    `<body>` the master's, every slide's (no attribute: the slide's middle lines; empty: none) — dashed
    orange —, on a slide's `<section>` its own besides — solid teal. Shown or not is this browser's
    (`ol.deckGuides`, off at first). The slide's right-click menu (and the canvas's) ▸ *Guides*: show,
    add a vertical / horizontal guide where it was right-clicked (every slide's, or this slide's only),
    reset this slide's to every slide's, make this slide's every slide's, reset all (the middle lines),
    remove custom guides — the toolbar's Slide section has the same (`dk-guides`, through the slide's middle: an
    iPad has no right-click). A guide is dragged where the pointer is right on it (4 px, a finger 10 —
    before the object under it, so one over a full-slide picture moves too; the cursor says so), snapping
    to the slide's middle and edges and the objects' (Ctrl / ⌘: freely), with its place in points; Alt /
    Ctrl drags a copy; dragged off the slide it goes. **Fixed layout margins** are a separate set of
    purple dotted safe-area lines, from `data-ol-layout-margins` on the template's `<body>` (new decks:
    `72px 96px`; A0 posters: `40mm`). The Guides menu sets margins for every slide or overrides one
    slide, in CSS margin shorthand with px/pt/mm/cm/in/% units; blank disables them and *Use master
    margins on this slide* removes an override. These lines snap objects, but cannot be dragged;
    removing/resetting custom guides leaves them unchanged. They share *Show guides* visibility and
    are editor-only, never printed/exported. The runtime reads the guides from the parsed source
    (`state.src`: the live `<body>` is the page's own and does not follow the text) and writes them to
    the source body's path. Guide edits are never suggestions (Suggesting): `applyRuntimeOps` and the
    menu's `applyOps(…, true)` pass them as they are.
  * **Page setup** (14 Nov 2026; PowerPoint's Slide Size, Google Slides' Page setup —
    `deliverable/PageSetup.tsx`, core `html/pagesetup.ts`): a deck's or poster's size changed after it
    was made — *File ▸ Page setup…* (the editor's File entries are added to the shell's File menu,
    `editormenus.ts mergeEditorMenus`), the *Slide* menu, the ⋯ menu, a right-click on a slide. The
    sizes the New dialogs offer (`app/decksize.ts`), either way up, or any width × height in px, mm or
    in; then what happens to what is on the pages, said in the dialog with the factor: **Fit it to the
    new page** (the default) or **Leave it as it is** (only the page; what no longer fits hangs over
    the edge). The size lives where the stylesheet has it — the top-level `.slide { width; height }`
    rule (a `var(--…)` there: that custom property) and the print rule's `@page { size }`; a deck whose
    size is set otherwise gets a note pointing at the code. Fitting multiplies every length of the
    stylesheets and inline styles (type, lines, corners, paddings, custom properties) by s, the smaller
    of the two factors; a placed object (a slide's direct child with left / top …, or a rule with
    `position: absolute`) keeps its place: left / right / width follow the width's factor, top / bottom
    / height the height's (a bar from edge to edge still reaches both); pictures, drawings, videos,
    groups and round shapes keep their shape (scaled by s, centred where they would have been); a length
    equal to the page's width or height becomes the new one; `data-ol-guides` and
    `data-ol-layout-margins` move with the page; an `<svg>` without a `viewBox` gets one of its old box
    so its strokes scale. %, em and unitless values are left alone. Every slide, the layouts in
    `<template>`s and every copy of a master object get the same change, so linked copies stay
    identical (applied with `follow` off: deckmaster's follow-ups are not needed). One list of splices,
    one undo step; presenting, the rail, the PDF and the website zip read the same stylesheet.
    Nothing new is written into the source beyond the changed values.
  * **Position and size, grid, rulers** (14 Nov 2026; the LaTeX layout documents had them, the decks
    did not). *Position and size…* (`deliverable/PositionSize.tsx`; the contextual toolbar's Arrange
    section `dk-position`, the Arrange menu, an object's right-click menu): X, Y, width, height and
    rotation of the selection in the document's unit (`units.ts`: mm, inches in the US), from the
    slide's top left corner — for one object its own box before it is turned (PowerPoint's), for several
    the box round them. Enter or leaving a field places it, ↑ / ↓ step (1 mm or 0.1 in; Shift ×10, Alt
    ÷10), *Keep proportions* ties width and height (on at first for pictures and drawings). The runtime
    (`runtime/place.ts`, message `place` in slide px) resizes one object with its top left corner where
    it was (`resizeLive` in its own axes), then moves it (`placeLive`); several are moved and spread as
    one, each scaled about the box's corner (their text keeps its size, as a group's resize). The edits
    are the ones a drag makes (`styleOp`, the source's units kept, `refitGroups`), one commit — one undo
    step, suggestions while Suggesting. `SelItem.box` carries each object's unturned box in slide px.
    A rotation typed for several objects turns them together about the centre of the box round them
    (`place.ts turnTogether`: all at the angle typed when they shared one, turned by it when their angles
    differ — the field then reads "mixed"), as the round handle of several does (edit.ts `rotateMany`)
    and as *Rotate 90°* now does for several (arrange.ts); *Reset rotation* stays per object.
    **Grid** (*View ▸ Grid*, the slide's and the canvas's right-click menus: Show grid, Snap to grid,
    *Grid spacing…* — `GridSpacing.tsx`, a logarithmic slider with labelled rungs the knob snaps to near
    them: 2 / 5 / 10 / 20 mm on slides between 1 and 50 mm, 10 / 20 / 50 / 100 mm on posters between 5 and
    250 mm, ⅛–1 in or ½–4 in in the US) and **Rulers** (*View ▸ Rulers*, the same menus) are this
    browser's per document (`deliverable/gridview.ts`, `ol.grid:<path>`, as the canvas colour). The grid
    is drawn by `runtime/grid.ts` in the overlay over the slide shown — never in a slide, the rail, a
    presentation or an export; with Snap to grid moved and resized objects snap their edges to its lines
    besides the guides and the other objects (edit.ts `snap`). The rulers (21 Nov 2026,
    `deliverable/rulers.tsx`) are the editor's, along the canvas's top and left edges as PowerPoint's and
    Keynote's are — the slide's part of the canvas begins past them (`rulerRoom`), so they are in view at
    every zoom and pan (on 14 Nov they lay along the slide's own edges, off the canvas when the slide
    filled it); hidden in drawing focus and full screen. In mm or in, 0 at the slide's top left corner,
    labels as dense as the zoom allows, the slide's extent light, the selection's shaded, the pointer's
    place a red mark (the runtime posts `rulerPointer` in slide px while they are shown). A press on one
    drags out a new guide on every slide — the top ruler a horizontal one, the left a vertical one: the
    editor sends `rulerGuide` start / move / end (frame px) and the runtime runs guides.ts's drag (the
    frame takes no pointer events meanwhile, `.dl-ruling`); released back on the ruler, none is made.
    Turning the rulers on shows the guides. Nothing is written into the source but the objects' places
    and guides, as before.
  * **Around the canvas** (`DeliverableEditor.tsx`): the slide rail (a second frame in `thumb`
    mode: click, drag to reorder, its menu — new slide in the design of the current one, blank,
    duplicate, move, delete; its header's « folds it away — `ol.deckSlides`, folded at first on
    screens under 700 px; the speaker notes' ▾ folds them away completely, `ol.deckNotes`). Folded,
    nothing of them is left beside, under or over the slide (the user, 12 Oct 2026: "the slide and menu
    bar menus should be in the corners of the screen so as to not occlude any slide content"). Since
    7 Nov 2026 (the user: "id like them to be in the left bar again, like in vscode") the slides'
    button is in the app's **bar at the left** with the files' (`app/ActivityBar.tsx`, portalled into
    `[data-activity-slot]`; lit while the rail is shown, `[data-dl-rail-show]` only while it is
    folded), and the files and the slides take turns beside a deck (App `filesShown`: the files'
    panel is hidden while the rail is shown; `ol.files` stays as the documents had it). Where that bar
    would make the slide smaller (the slide as wide as the room), the deck puts the buttons in the
    screen's bottom-left corner instead: *Slides · 3 of 12* after the files', in the status bar's
    `[data-statusbar-slot]` (`app/CornerButton.tsx`). *Notes* (a dot when the slide has notes, its
    first line in the tooltip) is always there: the notes open at the bottom. In VS Code, which has no
    status bar, a strip of their own under the editor, `.dl-foot`.
  * **The bars round the slide** (7 Nov 2026, the user: "id like to have the slide go edge to edge on
    any screen … have a hover-over when there is no way to fit the bars at all … but only if that helps
    maximize slide real estate on small ish screens (say below 13 inch). also have a lock"): a fitted
    slide has no gap round it on any screen (`gap` 0). `deckdock.ts chooseBars` decides from the
    window and the slide's shape — not from the panels open, so opening the files or the notes never
    moves the bars their buttons are in: the bar at the left where it costs the slide nothing, else
    its buttons in the status bar; on a small screen (`smallDisplay`: under 1780 CSS px across the
    screen's diagonal — a 13-inch MacBook Air or iPad Pro, not a 14-inch MacBook Pro) where the slide
    gets ≥ 2 % bigger without the bars, all of them **float** (`html.ol-bars-float`): the app's menu
    bar, status bar and left bar and the deck's toolbar row leave the layout and slide away past the
    screen's edges; the pointer at the screen's top edge (`.dl-bars-edge`, mouse only) or a press on
    the handle on the slide's top-left corner (`[data-dl-bars-show]`; with the toolbar in side
    columns — a phone held sideways, where they cost the slide nothing and stay — at the end of the
    right one) slides them in over the slide (`html.ol-bars-shown`), and they slide away as the
    pointer leaves them, at a press or touch elsewhere (the slide's frame taking the focus), or Esc —
    not while a menu, a palette or a dialog is open or a field in them is typed in. The toolbar's lock
    (`[data-dl-bars-lock]`, shown wherever they would float) keeps them docked: `localStorage
    ol.deckBars` = `lock`. e2e logins set the lock (Playwright's screen is its small viewport);
    `login(page, creds, { floatBars: true })` leaves it. Probe: `scratch/deck-bars.mts` (SIZE,
    SCREEN, TOUCH, RAIL, NOTES, STEPS=show,edge,leave,lock,unlock,files,slides). The **contextual toolbar** (`decktoolbar.tsx`, the toolbars' own
    component: the tools always; then only what fits the selection — text, shape, line or picture
    tools, Arrange, Path and the rest — and with nothing selected the slide's *Background* (this
    slide or every slide), *Layout* (the slide put in another layout), guides, placeholders,
    animation and *+ Slide* ▾ (words on the buttons where an icon says little, as Google's);
    when they do not fit beside the tools they have a line of their own under them, inside the toolbar
    (`dl-ctx-row`; since 14 Nov 2026 — floating over the canvas's top edge, as before, the bar covered
    the slides' titles, which could be neither read nor clicked there). The line's room is kept whatever
    is selected, so the canvas never moves as the selection changes: `checkContextRow` decides by the
    window — a line whenever the room beside the tools is under `CTX_ROOM` (1000 px, what a
    selection's tools usually need) and, once something needed more than there was, until the window
    changes size; the room is the toolbar's `padding-bottom` (styles.css, `:has(> .dl-ctx:not(:empty))`;
    modern.css). Only a second line of them — a narrow window, much selected — goes on over the canvas
    (the quick menu then stays below it); 900 px and narrower the row is in the toolbar's flow as it
    was; its palettes are fixed to the window), speaker
    notes (`<aside class="notes">` of the slide in view), the code (a textarea on the same `Y.Text`;
    *Edit code* jumps to an object's source), others' selections (awareness `htmlSel`; a dashed frame
    and their name), their carets in a text they retype (`htmlCaret`: the box's path and places in its
    text — a formula, citation or line break one place, a paragraph / list item one where it starts —
    so a chip where it is retyped and MathJax's output elsewhere count alike, runtime `carets.ts`; a
    bar in their colour with their name, the words they selected; sent with the text's commit, not
    before it) and who is on which slide (`htmlSlide`, dots with initials on the rail;
    `e2e/deck-carets.spec.ts`), files of
    the page changed on disk (stylesheets and pictures fetched again, scripts reload; project
    events). **Present** (F5) shows a third frame full screen in `present` mode (arrows, Space,
    click, Home/End, a number and Enter, Escape) with the whiteboard's **trail laser pointer**
    (`app/presentkit.ts`, shared with the Layout presenter: L or the control bar that appears at the
    bottom left on a move; a short fading tail behind the pointer, a trail that stays while pressed
    and fades on release, clicks do not advance while it is on) and **pinch to zoom / pan** (Ctrl+wheel,
    Safari's gestures, two fingers; while zoomed a drag pans and a click does not advance; 0, a
    double click or Escape goes back to the whole slide — Escape leaving full screen first only
    zooms out); **every slide on a grid** (21 Nov 2026, the user: "zoom out in presentation mode
    should threshold-snap into slide overview on a grid"; presentkit `openOverview`, shared with the
    Layout presenter): a pinch out that *begins* at the whole slide shrinks it with the fingers
    (`pullView`, about its middle) and below `OVERVIEW_AT` (0.72) snaps into the overview — let go
    before, it springs back; a pinch that began zoomed in stops at the whole slide (a Ctrl+wheel
    pinch ends after `WHEEL_END_MS` without a step); G, − at the whole slide and the bar's grid
    button open it too. Copies of the slides as they end (all steps) are slotted into the kit's
    shadow tree (host `overview.thumb`: `presenter.ts slideThumb`, the Layout presenter's
    `pageCopy` in an `.ol-present-stage`), as big as lets all show at once (`overviewGrid`, scrolling
    below ~110–220 px); the slide's copy flies from where the slide was into its cell and back. A
    tap / click, the arrows + Enter, or a pinch out over a slide opens it; Escape or G goes back to
    the one shown (it counts as zoomed for the editor's leave-full-screen Escape: `unzoom`);
    **B / .** pauses on black and **W / ,** on white, as in the LaTeX presenter.
    The same shortcut, a click or forward / backward navigation resumes the current slide and
    animation step; Home / End or a slide number jumps directly. *Download* gives the **PDF** (headless Chromium,
    `print` mode: a deck one slide per page at its size, a poster one page, a web page on A4) and a
    **website `.zip`** that works without OverLyX (the runtime and MathJax under `_overlyx/`, a deck
    opening presenting, files from elsewhere in the project copied into `_assets/`, PDF figures as
    SVG).
  * **Pictures, handouts and notes pages** (14 Nov 2026, survey gap 8; `deliverable/ExportDialog.tsx`,
    server `deckexport.ts` + `render-export.ts`, core `html/exportsize.ts` + `html/handout.ts`,
    route `GET /api/projects/:p/deliverable-export?path=…&what=png|pngs|handout|notes`).
    *Download ▸ Pictures (PNG)…* exports the slide shown or all slides (a `.zip`,
    `slide-01.png` …, numbered without gaps; skipped slides and suggested deletions left out as in
    the PDF) at a size on a slider with rungs (as on screen, Full HD, 2×, 4K, 4×), a poster by
    print resolution (72 … 300 dpi; the pixel size and the printed mm shown). The renderer is the
    PDF's (`print` mode), one element screenshot a slide; the limits are this server's
    (`exportsize.ts`: 36 M pixels a picture — A0 at 150 dpi —, 480 M for a whole deck, 16000 px a
    side); the dialog offers nothing above them and the server lowers or refuses with a sentence.
    Exports run one at a time. *Handouts and notes pages (PDF)…*: 1 / 2 / 3 / 4 / 6 slides on an
    upright A4 or Letter page (3 with ruled lines for notes beside each, as PowerPoint's), the
    slide numbers of the deck, the deck's title on top, page numbers below; notes pages put a
    slide on top and its `aside.notes` text below (running on to the next page when long). The
    slides are JPEG pictures at 2× inside that PDF (the deck's own PDF keeps selectable text).
    The A4 / Letter deck sizes' hints say any deck prints as handouts. Not in end-to-end encrypted
    projects (the server draws them; the menu says so) nor in VS Code (its Download menu prints).
    **PowerPoint (.pptx)** (`what=pptx&editable=0|1`; server `pptx.ts`, `pptx-text.ts`; also
    *File ▸ Export ▸*, which repeats the Download button's entries). *Licence verdict (14 Nov 2026,
    the owner: "only do pptx export if there is no license trouble"): clean.* No library: the
    parts are written by `pptx.ts` from the open standard (ECMA-376 / ISO/IEC 29500 Office Open
    XML, PresentationML — covered by Microsoft's Open Specification Promise), the minimal set
    (content types, presentation, one master with one blank layout, a notes master, two themes,
    slides, notes slides, media, docProps); nothing is copied from Office's templates or theme
    parts (the theme is ours: black on white, six plain accents, Liberation Sans by name — an open face with Arial's metrics, so lines break alike where PowerPoint substitutes it); fonts are
    referenced by name and never embedded; the zip is `zip.ts`. Every slide (a poster: its page)
    is a picture at 2× at the deck's slide size (9525 EMU a CSS pixel; above PowerPoint's 56 in a
    side scaled down) with its speaker notes on the notes page. *Editable text where possible*
    (the default): each child object of a slide that is only text — no formula, picture, SVG,
    table, video, embed, ink, crop; not transformed, not translucent — becomes a text box over the
    picture (font by its first family name, size, colour, bold, italic, underline, strike,
    super/subscript, alignment, bullets / numbering with nesting, line height, spacing, padding as
    insets, a flex box's vertical centring), and the picture is taken with those texts painted
    transparent (their fills and borders stay in it). *Every slide as one picture* keeps the look
    exactly. The dialog says which is which. Not checked in PowerPoint itself (none on the box):
    LibreOffice Impress opens the files.
    **Import PDF as slides…** (File menu; `deliverable/importpdf.ts`): a PDF becomes a new deck, a
    slide a page — pdf.js draws each page in the browser at twice the slide's size and uploads it as
    `pages/page-01.png` …; the deck (a blank deck of the first page's shape, 1280 px on its longer
    side) gets a folder named after the file (`talk/`, `talk-2/` …) and one full-slide `img` a slide,
    so anything can be put over it. At most 300 pages; not in encrypted projects (greyed). Both
    imports are also offered in the New slides dialog ("Slides you already have: …").
    **Import PowerPoint…** (5 Dec 2026; File menu beside Import PDF, and the New slides dialog; core
    `pptx/`, client `deliverable/importpptx.ts`): a .pptx becomes a new deck whose slides are made of
    the deck's own objects at their places — editable text boxes, pictures, shapes, tables, speaker
    notes — not pictures of slides. *Where it runs:* in the browser; the file is never sent to the
    server, which receives the deck's index.html and its pictures through the PDF import's calls
    (so: not in encrypted projects). The core part is pure (no DOM): `zip.ts` reads the zip with the
    platform's `DecompressionStream` (no library), `xml.ts` is a small XML reader, `pkg.ts` the
    package's parts and relationships, `import.ts` the mapping. *Untrusted input:* zip entry names
    are only looked up, never written (a name with `..`, a backslash or a drive letter is unreadable);
    every read is capped by its declared size and a per-kind limit (XML 16 MB, a picture 64 MB, all
    together 512 MB; at most 1,000 slides, 2,000 pictures, 100 M pixels a picture), inflation stops at
    the declared size (zip bombs); zip64 and encrypted files are refused with a sentence; any
    `<!DOCTYPE` is refused, so no entity can expand; external relationships are never fetched —
    links stay links (http, https, mailto only), a linked picture becomes a labelled box; pictures are
    typed by their bytes and decoded once by the browser; uploaded names are made by the import
    (`media/1.png` …). *What maps to what:* the slide size at 96 px an inch (EMU / 9525, the PPTX
    export's scale: PowerPoint's 16:9 is the deck's 1280 × 720); slides in order, hidden ones
    `data-ol-skip`; placeholders take their place and text look from the layout and the master
    (matched by idx, titles by type; text styles in PowerPoint's order: the presentation's default,
    the master's title / body / other style, the master's and the layout's placeholder list styles,
    the shape's, the paragraph's, the run's) and keep `data-ol-ph` (an empty one shows the editor's
    prompt); titles are `h2`; vertical anchoring is a flex column; insets are padding (inside an
    ellipse's or rounded rectangle's text rectangle); autofit's font scale and line spacing reduction
    are applied (single spacing = 1.2 × the size, as the export writes it); bullets and numbers are
    nested `ul` / `ol` with the levels' margins, their marker character, colour and size as classes
    `olp-m<n>` in the deck's style (Wingdings / Symbol bullets as Unicode); runs as `strong`, `em`, `u`,
    `s`, `sup`, `sub`, `a`, `span`, the box carrying the font, size and colour most of its text has;
    slide number fields `data-ol-field="slide-number"`; theme colours through the colour map with
    lumMod / lumOff / tint / shade / alpha; fonts by `fonts.ts` — Office's faces as open ones with the
    same metrics (Calibri → Carlito, embedded; Arial / Helvetica → Arimo, Times New Roman → Tinos,
    Courier New → Cousine, Cambria → Caladea, Georgia → Gelasio, linked from Google Fonts), a Google
    font by its name (the server's catalogue), anything else the nearest generic family; pictures
    `img` with alt text, a crop as the editor's `div.ol-crop` frame, rotation `rotate`, flips `scale`;
    rectangles, rounded rectangles and ellipses as the editor's shape divs (fills solid or linear
    gradient, picture fills, outlines, theme style references); lines and connectors as the editor's
    line SVG with arrowheads; groups `div.ol-group` with the child coordinate space mapped; tables
    `table.ol-table` with column widths, row heights, merged cells, cell fills, borders and the table
    style (its parts in PowerPoint's precedence; PowerPoint's default "Medium Style 2 – Accent 1" is
    known by its id, as files name it without writing it out); speaker notes `aside.notes`;
    backgrounds (slide → layout → master; colour, gradient, picture) as the slide's `background`;
    the master's and the layout's own objects on every slide that shows them, each a
    `data-ol-master` copy (`m1-<id>`, `l2-<id>`); transitions fade / push / wipe. *Approximated or
    left out, said once in a dialog with the slide numbers* (`summaryText`): charts, SmartArt and
    embedded objects (their preview picture or a labelled box), video (its poster frame), sound, ink,
    animations, other transitions, vertical text, links to slides, other shapes (as rectangles),
    radial gradients, unknown table styles, pictures a browser cannot draw (EMF, WMF, TIFF: a
    labelled box, the file kept as `media/<n>.emf`), equations (the picture PowerPoint keeps
    beside them), and the fonts replaced. *Checked against:* tests/pptx-import.test.ts (a file
    written part by part with a master, two layouts, inheritance, autofit, levels, a crop, a group, a
    table, notes, a hidden slide; OverLyX's own export read back; the untrusted-input rules), and on
    the screen against LibreOffice's rendering of a python-pptx deck and of LibreOffice's own .pptx
    of it. No file from PowerPoint, Keynote or Google Slides itself was available.
  * **Presenter view and presenting from two screens** (7 Nov 2026, the user: "a presenter's view
    with timer, speaker notes, slide browser … suitable for multiscreen use … switching to this view
    by hovering the bottom menu, in particular when on iPad … when remote controlling a session").
    **S** or the presenting bar's presenter-view button (the bar comes on a move near the bottom edge
    or a tap) switches the presenting frame into the presenter view (runtime `presenter.ts`): the
    slide big at the left (on top, upright) — still the presenting surface: pen, highlighter,
    eraser, laser, pinch work there (`present.ts` places it in a *stage*: `--ol-cx` / `--ol-cy` /
    `--ol-fit`, the kit's `base()` and zoom follow) —, the bar pinned under it (`PresentKit.pin`),
    beside it the timer (since the presentation began — on a screen joining later, since the first
    linked screen of the account began, `PresentShare.beganAt` —, pause, reset) and the clock, *Slide
    3 of 6 · step 2 of 5*, what the next click shows (the next step, else the next slide), the speaker
    notes (`<aside class="notes">`, A− / A+), and every slide in a strip (a tap goes there; scrolls
    sideways with a finger). Its panels are a shadow tree (`ol-presenter`) whose copies of slides are
    the page's own elements slotted in (`data-ol-copy`, the page's styles draw them; no pointer, so
    a touch is the panel's); the kit takes no gesture from them (`PresentKitHost.outside`). The
    editor keeps it per browser (`ol.presenter`: on, the notes' size; `presenter` /
    `presenterPrefs` messages, the frame keeps nothing). **Remote control**: an iPad in the presenter
    view, Linked with the laptop that shows the slides (the same account, `presentshare.ts`), turns
    them; what is drawn on it shows there. **Audience window** (in the presenter view, the web app):
    the slides presented in a window of their own (`?slide=n&present=audience`, editor/permalink.ts:
    never in the presenter view, a click for the full screen), moved onto another screen where the
    Window Management API lets the editor; this window goes on in the presenter view — while it is
    on (or in an audience window) leaving the full screen does not end presenting. The Layout
    presenter's second window (S) has the same bar button. **A second screen takes the other
    part by itself** (7 Nov 2026, the user agreed): a screen that starts presenting while another
    screen of the account presents the deck, Linked, opens Linked — in the presenter view when that
    screen shows the slides (the iPad beside the laptop), showing the slides when all of them are in
    the presenter view (`presentshare.ts presenterAtStart`; each state says `pv: 1` in the presenter
    view, put in by the editor). Decided once per presentation as it starts (or when the others are
    heard of within 5 s), kept through the frame's restarts and *Bring up to date*
    (`ol.presentHere` in sessionStorage); a switch by hand wins for the rest of that presentation and
    is what the browser keeps. The first screen to present opens as its browser keeps it. Layout
    (beamer) presenting is unchanged.
    **The slides follow the text while presenting**: the editor sends the presenting frame each
    version as it sends the canvas (patches, `presentReady` / `needSource`; the server serves
    `source` in `present` mode too), `present.ts sourceChanged` keeps the slide shown — where it is
    now when slides came or went before it — and its step. The moves between screens carry the slide's
    mark too (`PresentAt.sid`: its id, else a hash of its words as the source has them), so a screen
    whose deck has a slide more before it still shows the same slide. And each screen's state says
    the version it shows (`doc`: the text's hash and the sum of the Yjs clocks, `docStamp`) and its
    build (`b`): a screen behind another of the account's for 5 s (it missed edits) or on an older
    OverLyX says so over its slides, *Bring up to date* loading the page again presenting from the same
    slide (`?present=1`). Found 7 Nov 2026: the user's iPad, linked with the laptop, presented an older
    version of a talk (3 Nov) — before, a presenting frame showed the page as it was when it opened,
    while a synced clone on the laptop kept changing the deck (eleven updates 13:52–14:12 UTC, its
    steps renumbered: the same step number was another build-up on each screen). Also found then: a slide put in before
    another from the two texts alone (`<h2>…</h2></section><section class="slide">` after a slide's
    start tag) was patched into that slide (core `html/source.ts`: a patch closing an element it did
    not open is no patch now, `closesOutside`). Probes: `scratch/forkc-presenter.mts`,
    `forkc-audience.mts`, `forkc-insert.mts`.
    **Two windows of one browser hand the presenting state to each other directly** (19 Dec 2026, the
    user: "have mouse sync more quickly between monitors (especially when two windows on the same
    machine)"): the presenter view and its audience window (a laptop and its projector), or two tabs,
    get each other's laser, live stroke and moves through a BroadcastChannel per document
    (`presentshare.ts sharePresent` / `watchPresenters(aw, cb, key)`, channel `ol.present:<doc id>`,
    keyed by the awareness client; a window's lane state wins over its awareness one while it spoke
    within 4 s, and `null` — stopped, the page hidden — removes it at once). Before, every move went
    to the server and back through the document's awareness. The kit now shares every frame
    (`SHARE_MS` 16, was 50); the awareness, for other devices and other people, gets moves, slide
    turns and finished strokes at once and a moving laser or live stroke at most every `NET_MS` 33 ms.
    Tested in `tests/twoscreens.test.ts`.
    **Two devices of one account link directly** (19 Dec 2026, the user: "please build the webrtc if
    feasible"; Bluetooth is not open to web pages): a laptop and an iPad presenting the same document
    open a WebRTC data channel to each other (`app/presentrtc.ts`, `RtcLinks`, made by `sharePresent`
    once a screen presents) and send every state over it as over the BroadcastChannel; the receiver
    hands it to `watchPresenters` the same way (fresh for 4 s, a link that goes forgets it at once).
    Who links: the document's clients of the same account presenting it whose awareness has
    `presentRtc` (set while presenting: a hash of the browser's `ol.deviceId`, so a browser's own
    windows stay on their BroadcastChannel); the lower awareness client id offers. Offer and answer go
    through the server as y-websocket message 10 (`ws.ts MSG_RTC` / `relayRtc`: `[to, from, text]`,
    relayed only to a connection of the same account and only when `from` is the sender's own client,
    so a device's addresses reach no one else; not for end-to-end encrypted projects). No STUN or TURN
    server: each side gathers its own host candidates (mDNS names) before it sends, so two devices on
    one network connect; others (another network, Wi-Fi that isolates its clients) fail within 12 s
    and offer again after 3 s, 10 s, 30 s, then every minute, the awareness carrying everything
    meanwhile. On the channel (ordered, reliable) the strokes go only when `id`/`iv` changed since the
    last state it took, messages over 16 000 characters in parts, and states are skipped while over
    256 KB wait. Probe `scratch/presentrtc.mts` (two Chromium contexts, the laptop's socket held back
    400 ms by `routeWebSocket`): a slide turned there showed on the "iPad" after 76–147 ms over the
    link, 462–475 ms without it (`NORTC=1`); 60 laser moves → 60 messages, 2 ms median on the link,
    also with Chrome's default mDNS candidates. Not tried between two real devices.
  * **Tandem: two devices of one account as one** (14 Nov 2026, the owner: "when say iPad and laptop
    are online within the same user and project, every device's input methods are reflected at the
    other's and interface state is synced, but rendering happens independently. Presentation mode is
    a special case; there the iPad only shows drawing tools and possibly presenter mode"). When a
    second device of the account opens the same project, the status bar offers a chip, *Tandem with
    iPad* (`app/TandemChip.tsx`); never on by itself — a click turns it on on that device, the other
    then says *Join Mac in tandem* until it is clicked there too (*In tandem with …*; a click again
    works separately; kept per browser and project, `ol.tandem:<project>`). **Interface state** that
    follows, both ways: the file open (the address's id, without the source pane's `raw:` — the panes
    stay each device's), the place in it — a deck's slide (the editor's index; not while presenting,
    Linked does that), a document's place at the top of the window (the editor position there, so
    each device scrolls by its own layout) —, the deck's tool in hand (`Tool`) and the pen's settings
    (`deckink.ts`: which pen, its colour and width), and presenting. **Input reflected**: the
    documents already sync through Yjs, and the other device's caret, selection and live strokes in
    the same file come through the document's awareness as anyone's do (documents: carets and the
    margin ink's live stroke; decks: `htmlCaret` / `htmlSel`, presenting ink and laser via
    `presentshare.ts`; a deck's Draw stroke shows when finished). **Rendering** stays each
    device's: its window, zoom, fit, bars and panes. **Who leads when both move**: whoever moved
    last — the place, the tool and presenting each have a clock (a move takes the highest number
    seen plus one and the screen's id; a screen follows the newer move of a screen in tandem, and
    following is not a move: a change that carries out what was followed, one while a followed file
    or slide settles (3 s / 0.7 s), or a scroll without a pointer, wheel, touch or key on this device
    in the second before is not counted). Turning tandem on joins the devices already in it (goes
    where they are); the first one on leads. **Presenting in tandem**: when one device presents,
    the other presents the same deck from the same slide, Linked (`presentshare.ts`), as a second
    screen (`ol.presentHere`): a touch screen with only the drawing tools — the presenting bar
    pinned, bigger, pen, highlighter, eraser, laser, colours, the presenter view (notes, next slide,
    timer) one tap away, End (`presentInkOnly` → `PresentKit.setInkOnly`) — so what is drawn there
    appears on the presented slide; anything else as a second screen decides (`presenterAtStart`:
    the presenter view). Ending on the device that started ends it on both; ending on the one that
    followed ends it there only. **Transport** (`packages/server/src/tandem.ts`): not the documents'
    awareness, which is per file — `GET /api/projects/:project/tandem?c=<screen>&d=<device>&n=<name>`
    (server-sent events: `peers`, `join`, `state`, `leave`) and `POST …/tandem {c, s}`; the room is
    the signed-in user and the project, so a state reaches only that account's screens, never anyone
    else (guests have none); in memory only, a state ≤ 4 KB, ≤ 8 screens, ≤ 25 states/s (the client
    sends at most every 150 ms). A device is a random id kept in the browser (`ol.deviceId`) and a
    name from its user agent (*iPad*, *iPhone*, *Android tablet*, *Mac*, *Windows PC*, *Linux PC*;
    `deviceName`) — nothing private; two tabs of one browser are no tandem pair. Not in end-to-end
    encrypted projects (the server would learn the file names; the server refuses them too) and not
    in the VS Code extension (it keeps no project connection of this sort; it would need its own
    host route). Other views (PDF, plain text files, boards) follow the file only, not the place in it.
    **Going where the other device is, once** (19 Dec 2026, the user: "when having overlyx open on two
    devices, offer to have one device jump to the other's place"): a device picked up — its tab shown
    again, its window focused, a first touch or key after a minute without, a second after it opened
    — asks the server for the account's screens on other devices in any project (`GET
    /api/tandem/screens?d=<device>`: their state and `ago`, from `ua` in each posted state, how long
    ago the person last moved there — another file, slide or place in the text). When the one used
    last is not this device, was used since this one was last touched (within 30 min) and shows
    another file, slide or place (a text's place a screen or more away, 600 positions), it offers
    *Your iPad is at deck.html, slide 7 — Go there* (`app/JumpOffer.tsx`, above the status bar, 20 s,
    ✕ or Esc; once per place). *Go there* opens that file and goes to its slide or place
    (`tandem.ts jumpTo`, the follower's own `reach`). In the same project, not in tandem, the chip
    has *↪ iPad* beside it for the same jump whenever the other device is elsewhere. Probe:
    `scratch/twoscreens.mts` (STEP=jump, two contexts, one with an iPad user agent).
  * **⌘C copies a picture as a picture** (19 Dec 2026, the user: "make cmd+c copy pictures to
    clipboard"): a figure selected in a document (a node selection, or a range holding only it), a
    picture on a layout page, a picture or a drawing selected on a slide go on the clipboard as PNG as
    well, so they paste into any other program (`editor/pictureclip.ts`). The copy event takes only
    text, so the copy event's HTML and text are put as before and `navigator.clipboard.write` then
    replaces them with the PNG beside the same HTML and text (allowed while the key press counts;
    where the browser refuses — an old one, VS Code's webview — the copy is what it was). Documents
    and layout pages: `pictureCopyPlugin` in the shared assembly, listening on the editor after
    ProseMirror's own copy handler. Slides: the editor asks the frame (`pictureBlob`, protocol), which
    draws it (`runtime/clip.ts pictureBlob`, `editor/picturepng.ts`): a PNG file's own bytes, other
    pictures drawn on a canvas, an SVG drawing at twice its size on the screen (its markup alone: the
    page's stylesheets are not in it), at most 4096 px. Pasted back into OverLyX it is what was
    copied, not a new picture file: the paste recognises its own text (`ownPictureCopy`) and takes
    the HTML kept in memory (`view.pasteHTML`; slides: `paste` without the files). Probe:
    `scratch/twoscreens.mts` (STEP=copy: `image/png` on the clipboard, paste back gives a second
    figure and no upload).
  * **A resting hand selects nothing** (19 Dec 2026, the user: "palm rejection is not working on safari
    ipad, it keeps highlight-selecting text in the ui, especially in the bottom left"). Writing with the
    Pencil, the heel of the hand rests on the screen; iPadOS passes it on as a finger, and a finger
    held still is Safari's long press, which selected the words under it. The interface's chrome is
    no text to select (`styles.css`: the status bar, the activity bar, the file tree, panel tabs,
    deck toolbars and rail, contextual bars, every button and `[role=toolbar]`, with
    `-webkit-touch-callout: none`; fields in them stay fields). The deck canvas already refused
    selection (`.dl-canvas`). A first version also made all but editable text unselectable for 30 s
    after each Pencil touch (`palmguard.ts`); removed the same day (the user: "the 30s rule seems like
    a poor fix"). Not tried on a real iPad (Chromium emulation: no chrome text in the lower left
    selectable).
  * **The move cursor is the system's** (19 Dec 2026, the user: "the crosshair to shift items on a page
    is somehow looking quite different from the OS default"): objects a drag moves on a slide show
    CSS `move` (`runtime/edit.ts MOVE_CURSOR`), which Chrome and Safari on macOS draw as the OS's own
    four-way arrows (Chromium `CrCoreCursor kMove`, WebKit `cursor("Move")`); the drawn SVG copy was
    thinner and blurred on Retina.
  * **Menus, the slide master, slide numbers, skipped slides** (24 Oct 2026, the user: "improve our
    slide/layout editor … compared against typical presentation editing, slide master etc. … my main
    concern is that things are intuitive"). **Menus**: the editor hands the menu bar (and the Modern
    interface's ≡) its own *Edit, View, Insert, Slide, Format, Arrange* (`app/editormenus.ts`:
    `setEditorMenus` after a burst of renders; the shell re-renders only when what they show changed,
    an entry runs its newest version), every command with its key, found by the menus' search too;
    right-click menus begin with *Cut / Copy / Paste* (the clipboard events' handlers fill the
    clipboard; Paste reads it with `navigator.clipboard.read`, else says to press ⌘V). **The master**
    (`deckmaster.ts`) is kept in the markup, so the file stays a page any browser shows: an object *on
    every slide* is a copy on each slide with one `data-ol-master` key (*Put on every slide* — right-click,
    the Arrange bar's stack icon, Arrange menu: the same element in the same place on other slides is
    linked and made like this one, no slide gets one it lacked; else a copy goes on every slide at
    the same place in its stack). An edit made here that changes one copy changes all of them
    (`followUps`, applied with the edit as one splice list — `composeSplices` — so one undo step; also
    the deck's saved layouts' copies; a copy duplicated or pasted onto its own slide becomes that
    slide's; slides added from a layout saved before take the copy most slides have; never while
    suggesting); *Unlink*, *Remove from the other slides*, *Delete from every slide*. The first such
    change says so once; editing an unlinked object that has twins on other slides says how to link
    them (`twinsOf`). New slides and layouts carry the master's objects and the slide number along.
    *+ Slide* (the button, Ctrl+M, Enter in the slide list, *New slide* in the menus, a swipe on past the
    last slide) makes a slide like the one shown — after a title slide (a cover or a section's: its
    title well down the slide, `decklayouts.ts isTitleSlide`) the deck's *Title and body* instead (its
    own saved layout of that name, else the one made of its design: `titleAndBody`), as PowerPoint and
    Google Slides do; until 5 Dec 2026 it made a second title slide. The built-in layouts take a content
    slide's decoration — of two or more, only what recurs on them.
    *Make N similar texts look like this* (Keynote's Update style: the same element, class and
    placeholder role elsewhere take its font, size, weight, colour, spacing, alignment — not its
    place). **Slide numbers**: *Insert ▸ Slide numbers* puts `<span data-ol-field="slide-number">`
    (in a footer on every slide) — fields are rewritten as slides come and go; numbers typed as
    text (agents' decks, the starters) follow too when the slides were numbered right before
    (`numbering`: one place on ≥ 60 % of the slides, from the first slide or the one after the title,
    "n / total" kept), and *Put on every slide* on such a footer turns its number into a field.
    **The starter designs** (core `html/scientific.ts` `master`, 21 Nov 2026) write their repeated
    decoration as master copies: Metropolis its title bar (`title-bar`) and slide number
    (`slide-number`, a field), Focus its title bar and footer bar (`footer-bar`; its numbers stay typed —
    the title slide is not counted and the last one's is light on the full bar), CambridgeUS its
    navigation bars and "Research" (`nav-left`, `nav-right`, `nav-research`), title band (`title-band`)
    and three-part footer (`footer-left` / `-middle` / `-right`, `footer-author`, `footer-title`,
    `footer-date` with "n / total" as fields). Progress bars, whose length is each slide's, stay the
    slides' own. Only new decks and new accounts' examples get them: the shipped examples
    (`templates/starters/web/slides-1..3`) changed only by those attributes and fields (their licence
    comment kept), and as their previous version is in no `starters-legacy` set, the start-up refresh
    (`starterupdates.ts`) treats existing accounts' copies as their own and leaves them alone. The PDF
    of each example is the same pixel for pixel (checked at 40 dpi).
    **Skip slide** (rail, right-click, Slide menu): `data-ol-skip` — not presented, not printed
    (runtime `slides()` in `present`/`print`), faded with *Skipped* on the rail. **Background colour of
    every slide** and **Layout of this slide** (the layout picker applying to the slide) sit beside
    the new-slide ones. Tests: `tests/deckmaster.test.ts`.
  * **Edit theme** (31 Oct 2026, the user: "have a Edit Theme button that opens a kind of slide master
    for Layout"; Google Slides' theme builder, PowerPoint's Slide Master view), built on the linked
    copies above — the file format is unchanged. *Edit theme* beside *Background* and *Layout* (the
    slide's row with nothing selected), *Slide ▸ Edit theme*, the slide's right-click menu: a purple
    bar over the canvas ("Editing the theme — what you change here is on every slide", *Done*; Esc with
    nothing selected leaves too; not while suggesting or viewing). The canvas shows the slide's objects
    on every slide; its own are dimmed and let the pointer through (runtime `edit.ts setThemeView`,
    `html[data-ol-theme-view]`, `inTheme` in `objectFor` / `objectsOn` / `selectPaths`). Operations
    made there are rewritten before they become splices (`deckmaster.ts everySlideOps`, in `applyOps`
    and `applyRuntimeOps`): an object put on the slide — drawn, typed, pasted, a picture — or
    duplicated becomes a new master object with a copy on every slide (one insertion per slide, at
    the same place in its stack, before the notes); a deleted one goes from every slide; one replaced
    without its key keeps it. A change of one changes all as ever (`followUps`). *Background* is every
    slide's. The **theme pane** (`ThemePane.tsx`, × hides it, the bar brings it back): the slide's
    objects on every slide (`masterObjects`: click selects, hover outlines), *Background of every
    slide*, the deck's **colours** — custom properties at `:root` whose value is a colour, the last
    declaration counts (`decktheme.ts deckTheme`) —, the **fonts** of its text (`.slide`, `body`, `html`,
    `:root`: the strongest that sets one) and of its headings (a rule of headings alone; `inherit`:
    *As the text*) from the deck toolbar's list, and its **saved layouts** (a card's menu: new slide in
    it, apply to this slide, rename, replace with the slide shown — how a layout is changed —, delete;
    *Save this slide as a layout*). `themeSplices` writes the stylesheet in place: the value where it is
    declared, else a declaration added to the rule, else a rule at the end of the last `<style>`, a
    Google font's stylesheet linked in the `<head>` — one undo step. Layouts are not edited on the
    canvas (the runtime never shows a `<template>`). Tests: `tests/decktheme.test.ts`,
    `tests/deckmaster.test.ts`.
  * **VS Code** (`packages/vscode/src/host/deliverables.ts`, webview `deliverableMain.tsx`): *Open
    With… ▸ OverLyX Slides, Poster or Web Page* on an `.html` file (or the editor title's button);
    *New Slide Deck… / New Poster… / New Web Page…* (File ▸ New File…) make a folder with an
    `index.html` (the LaTeX layout documents are in *New Document…*). The same editor
    (`DeliverableCanvas` on a host, `deliverable/host.ts`) keeps the text in the file's
    TextDocument: changes go to the extension as splices of the version the webview knows (one at a
    time), the document's changes come back whole; undo and ⌘S are VS Code's; presenting and
    *Print or save as PDF* open the page in the browser. The pages are served by a server of the
    extension's own — not the bridge, whose API edits documents — on 127.0.0.1 with a random token,
    the same sandbox policy and runtime (`dist/ol/`, built by `scripts/build-runtime.mjs`); paths
    resolve in the workspace folder.
  * **Tables on slides and posters** (14 Nov 2026, survey gap 1; `tablemodel.ts` the format,
    `runtime/table.ts` the canvas, `decktable.tsx` the toolbar and menus). *Insert ▸ Table*, the
    toolbar's Table button (PowerPoint's rows × columns grid), the empty slide's right-click menu
    and a spreadsheet's cells pasted (an HTML table or tab-separated lines on the clipboard) put a
    plain table on the slide — in the place of an empty body placeholder, as PowerPoint does, else in
    the middle —, an object like a text box (selected, moved, resized, duplicated, layered, deleted,
    undone; not rotated):
    `<table class="ol-table" style="position: absolute; left: …px; top: …px; width: …px">` with
    `<tr>` / `<th>` / `<td>` rows — the first row of `<th>` is the header row. A click in a cell
    types there (the text box's typing: bold, colours, formulas, links; Enter a line break); Tab /
    Shift+Tab the next / previous cell, Tab in the last cell adds a row, an arrow at a cell's edge
    goes to the cell beside it, Esc leaves the table selected. With the table selected the Text tools
    act on all of it (its `style`), while a cell is typed in on the words. Rows and columns (above /
    below / left / right, delete) go at the cell typed in or right-clicked last (dashed outline), else
    at the end — from the contextual toolbar's *Table* section, the quick menu, the right-click menu
    and *Format ▸ Table*; the borders between columns and under rows are dragged (column widths as
    `<colgroup><col style="width: …%">`, a row's height as its `<tr style="height: …px">`); the
    right-click menu also merges a cell with the one to its right or below (`colspan` / `rowspan`,
    the texts one under the other) and splits a merged cell again; a merge down that takes a row's
    last cell takes the row too, the cells spanning it a row shorter (21 Nov 2026: an empty `<tr>`
    was left). The `<colgroup>` goes before the rows (core `insertSplice` counts the `<tbody>` the
    parser implies round rows written straight into a `<table>`, as the canvas does). The look:
    `class="ol-table"` (TABLE_CSS, the same in editing, the rail, presenting, the PDF and the website)
    takes the slide's font and text colour and draws its rules in that colour, sizes in em — so it
    reads on light and dark slides, in every design and on a poster; `data-ol-borders="all"` a line
    round every cell (the header row tinted with the design's `--accent`), `"none"` no lines, no attribute horizontal
    rules only (booktabs: above, under the header, below); a cell's fill and alignment are its own
    `style` (`background`, `text-align`, `vertical-align`). Every change is ordinary source
    operations (cells, rows, attributes, styles), so undo, co-editing, Suggesting and comments work
    as for other objects. A `<table>` an agent or a person writes is edited the same way (without the
    class it keeps its own look until a border style is chosen). Not on web pages (their tables stay
    one object of the flow).
  * **Anchored annotations** (`runtime/annotations.ts`): an empty SVG directly in a `.slide`
    can carry `data-ol-connector='{"from":{"id":"diagram","side":"right"},"to":{"id":"equation","class":"term","side":"left"},"curve":40}'`
    or `data-ol-frame='{"target":{"id":"equation","class":"term"},"padding":8,"radius":8}'`.
    Targets resolve inside that slide: an id string or `{id}` reaches an object or a formula's
    `\cssId{name}{…}`, `{id, class}` reaches `\class{name}{…}` inside that object, `{class}`
    reaches named formula parts across the slide (multiple matches are framed together).
    Connector sides are `auto` (default, towards the other target), `center`, `top`, `right`,
    `bottom`, `left`; each anchor may add `offset: [x,y]` in slide pixels. `curve` is a signed
    perpendicular control-point offset (0/default: straight); `head` defaults to 10 (0: no arrowhead).
    Frames default to 8 px padding and radius. SVG `stroke`, `stroke-width`, `fill` style the
    annotation (defaults: currentColor, 2, none); `data-step` reveals it as any object. Geometry
    follows moves, resizing, font loading and formula retypesetting in every runtime mode, including
    PDF click steps and offline exports. Missing targets hide their annotations until they return.
    The runtime controls the SVG's position, size and viewBox; the SVG lets pointer input through
    to the editable formula. Edit the targets and styling in the HTML (also described to agents in
    `DELIVERABLE_GUIDE`). Source reconciliation keeps these attributes in step; generated shapes
    never become part of the source. Focused checks: `tests/deck-annotations.test.ts`.
  * **Agents** (MCP, `mcp.ts`): `create_deliverable` (folder, kind, title), the file tools on the
    page (`read_file` / `edit_file` / `write_file` reach an open page's live text and apply as one
    splice), `list_documents` lists pages with their kind, and **`render_page`** shows a page as
    images plus a report of what is wrong on every page (`runtime/report.ts`): text needing more
    room than its box (measured by letting the box take its natural size), text running off the
    slide, text of two objects on top of each other (individual glyph boxes, excluding whitespace
    and hidden text), a foreground picture covering text (inline SVG fills/strokes, rather than
    the viewport), objects lying outside the slide and pictures the slide's edge cuts 5 % or more
    off (`off-slide`), text too small for the kind (deck ~2.2 % of the slide height; poster under
    18 pt in print — `posterPrint`: a poster laid out at its printed size in mm/in prints as it is, a
    smaller one is taken as an A0), a poster's pictures with fewer than 100 pixels an inch in print
    (`low-res`, SVG excepted), low contrast, pictures that did not
    load, formulas that did not typeset (MathJax errors and TeX left as written), the page's script
    errors. Its JSON text and MCP `structuredContent` also contain `report` and `layout`:
    the pictured pages' object selectors/ids, rendered boxes, text line counts, soft wrapping
    (explicit breaks excluded), overflow by axis, configured font stack and Chromium's actual font
    faces including fallbacks (`fonts: null` when unavailable; SVG path formulas may use none).
    Formula boxes include named marks from `\class{name}{…}` and `\cssId{name}{…}`.
    Boxes are CSS pixels from the slide's top left (document top left for web pages), before
    screenshot scaling. Layout measurements live in `runtime/layout.ts`; platform fonts come
    from DevTools (`render-layout.ts`). `data-ol-lint="no-overlap"` on either object or an SVG shape opts deliberate layering
    out of overlap warnings only; `data-ol-lint="no-edge"` opts an object meant to run off the
    slide's edge out of the `off-slide` warning (the words go together: `data-ol-lint="no-edge no-overlap"`). The renderer (`render.ts`) is one headless Chromium
    (playwright-core) in the bubblewrap
    sandbox with **no network namespace**: every request of the page comes back to the server over
    the DevTools pipe and is answered like the editor's frame (`resolveDeliverable`) or, for a short
    list of public font / script CDNs, fetched by the server — nothing else is reachable. At most two
    pages at once; the browser closes when idle. A job (loading, settling, and the PDF or pictures made
    of the page) gets four minutes in all (`withPage`): Playwright bounds navigation but not `evaluate`,
    `pdf` or a screenshot, so a page whose own script spins after loading held its slot for ever — at
    the deadline its context is closed and the person is told the page took too long.
  * **QR codes** (`deliverable/qrcode.ts`, the encoder core `qr.ts` — written here, no dependency:
    UTF-8 bytes, error correction M, versions 1–40, the best of the eight masks): *Insert ▸ QR code…*
    (the slide's right-click menu too) asks for a link or any text and puts its code in the middle of
    the slide, poster or page — from the right-click menu where it was opened (since 5 Dec 2026; so does
    its *Picture…*) — as an inline SVG — vector, sharp at A0, drawn without OverLyX when the
    page is presented, printed or exported:
    `<svg data-ol-qr="https://example.org" role="img" aria-label="QR code: …" style="…; background: #ffffff" viewBox="0 0 33 33" shape-rendering="crispEdges"><path fill="#000000" d="…"/></svg>`.
    `data-ol-qr` is the text the code holds; the path its dark modules (rows as runs), four light
    modules of quiet zone inside the viewBox on the SVG's own white ground. It is an object like any
    other — moved, turned, resized (always square, as a picture keeps its shape), *Fill* recolours the
    dark modules; a colour a phone may not read (a contrast under 4 : 1 with its ground, a light code
    on a dark ground, no fill) is said at once (`qrWarning`). A double click, the quick menu's *Edit
    QR code…* or the right-click menu ask for another link: the code is drawn again where it is
    (`qrEditOps`: the attribute, the viewBox and the path's `d` alone change — place, colour, name and
    comments stay). The poster designs' **"QR code" placeholder** (a dashed outline with the words
    over it, two objects) offers *QR code…* in the quick menu and the right-click menu when either is
    selected: the code takes the outline's place and the words go, one undo step
    (`qrPlaceholderAt`). Agents and people who write the HTML by hand cannot compute the path: they
    leave the placeholder, or ask for the code in the editor. `tests/deck-qr.test.ts` reads codes back
    with a reader of its own and checks their Reed–Solomon syndromes.
  * **Check** (people's side of `render_page`'s report: `ChecksPane.tsx`, `checks.ts`,
    `runtime/check.ts`): *✓ Check* in the deck editor's top bar (beside *▶ Present*; *View ▸ Check
    the slides* / *Check the poster*, the side columns' ⋯ menu) opens a pane
    that lists, slide by slide, what `report.ts` finds — text that does not fit its box or runs off
    the slide, objects off the slide, text too small (a slide: for the back of a room; a poster: for
    its printed size), low contrast, objects lying on each other, a poster's pictures with too few
    pixels for print, pictures that did not load, formulas shown as typed, missing citations — each
    said as what is wrong and what would fix it, in points as the toolbar shows them, never px or
    element names (`sayIssue`). A click goes to the slide and selects the object (the issue carries
    the object's source `path`, its words `name`, `what` it is and the measurements `n`, besides the
    agents' `text`); slides with something get a quiet amber dot in the rail (`checkMarks`); the
    button shows the count. *It is meant* on an overlap or a picture cut at the edge adds
    `no-overlap` / `no-edge` to the object's `data-ol-lint` (one attribute splice, so undo and
    co-editing work). One-click fixes (`runtime/checkfix.ts`, in the canvas frame because they
    measure): *Shrink text to fit* sets the object's `font-size` to the largest half pixel at which
    its text fits its box (down to a third; else nothing changes); *Move onto the slide* changes
    `left` / `top` by the least that brings the box and its text inside (its left / top edge when it
    is bigger than the slide) — each one style edit in the unit the source has (a poster's mm stay
    mm, `shiftLength`), one undo step. It never touches the frame people type and draw in: while the pane is open, a
    frame of its own out of sight (the rail's `thumb` page once more, every slide at its size) gets
    the editor's settled text — a second after the last change, never while the pen writes — and
    answers `check` with `checked`; closing the pane removes it. Unit test: `tests/deck-checks.test.ts`.
  * **Backgrounds and gradients** (`deliverable/BackgroundPicker.tsx`, `background.ts`): *Slide ▸
    Background…*, the slide's or poster's right-click menu and the theme pane's *Background of every
    slide…* open one picker — **Colour**, **Gradient** (linear at an angle — a slider with the eight
    directions as rungs — or radial; two to six colours, each with its position; six starting points)
    or **Picture** (one the deck already uses, or one from the computer, uploaded to `images/`; *Fill*,
    *Fit* or *Tile*; *Dim* 0–80 % towards white or black so text stays readable) — for *This slide* or
    *Every slide* (decks; the theme view always every slide). It is plain CSS in the slide's `style`, so
    presenting, the PDF, thumbnails and the website zip show it without OverLyX:
    `background: linear-gradient(135deg, #1a73e8 0%, #9334e6 100%)`,
    `background: radial-gradient(circle, #ffffff 0%, #c6dafc 100%)`,
    `background: linear-gradient(rgba(0, 0, 0, 0.4), rgba(0, 0, 0, 0.4)), url('images/hall.jpg') center / cover no-repeat`
    (the first layer is the dimming; a fitted picture ends in `#ffffff` for what it leaves free). The
    longhands that would fight it (`background-color`, `-image`, `-size` …) are removed with it;
    *As the design has it* removes the slide's own background. A background written by hand in
    another form is shown as it is and replaced only when another is chosen. The **fill palette** has
    *Gradient…* too: a box gets the CSS gradient as its `background`; a drawing's shapes (triangles,
    stars, Inkscape drawings) get an SVG paint server — `<defs><linearGradient id="olg…"
    gradientTransform="rotate(…)">` with its stops, first in the drawing — and `fill="url(#olg…)"`.
    Smart invert: gradients invert with the slide (hues kept); a slide whose background is a picture
    is not inverted at all (`runtime/darkpages.ts`), so the photo and the text written for it stay as
    presented. `tests/deck-background.test.ts`.
  * **Connectors drawn between objects** (`runtime/connect.ts`, `deliverable/connectors.ts`, drawn by
    `runtime/annotations.ts`): with the **Line** or **Arrow** tool held, the object under the pointer
    shows its five connection points (its sides' middles and centre; the one a line would take
    filled). A line drawn from one object to another becomes a connector — the hand-written
    `data-ol-connector` of *Anchored annotations* above, written for you: the two objects get an `id`
    when they have none (`box-1`, `picture-1`, or from their name), and
    `<svg data-ol-connector='{"from":{"id":"box-1","side":"right"},"to":{"id":"box-2"}}' stroke="#1d2433" stroke-width="2"></svg>`
    goes after the slide's objects (a side is written when the line began or ended at one of the
    points, else it is `auto`: the side facing the other object). It stays attached when either
    object moves, is resized or turned, in the editor and when presented or printed. `route`:
    `"elbow"` (horizontal and vertical runs, meeting halfway) or `"curved"` (a cubic curve out of one
    side and into the other); straight without one. The right-click menu's *Connector* switches
    Straight / Elbow / Curved and the arrowhead; colour, width, dashes and the arrowhead come from the
    line controls (the SVG's own `stroke` attributes, `head: 0` in the settings). A connector is
    selected by clicking its line (a wide invisible line is laid over it while editing) and cannot be
    dragged away from its objects. **Deleting an object deletes its connectors** (`connectorsOf`,
    `connectorsFor`, also for what is inside a deleted group — cut too); a connector whose object went
    another way (its `id` edited by hand) hides until the object is back.
  * **Usability survey, 14 Nov 2026** (the user: "survey usability … feature completeness of the
    layout editors, especially slides and posters … improve what you think could be better"; walked
    through as a new user on an isolated instance, with a code inventory beside it). **Fixed then**:
    Enter typed through the editor's key forwarding or held while a formula closed made a paragraph in a
    title (`mathedit.ts typeKeysHere` — `breaksLine`: a line break in a heading or paragraph box, as
    the Enter key itself; the `<h1>` became a `<div>` and lost its look); *Title and body* / *Title
    only* after a lone title slide put the title across the middle (`decklayouts.ts isCover`: a title
    slide — a subtitle under its title, or the title well down the slide — is no content slide to read the
    title's place and the top margin from; since 5 Dec 2026 every one, not only a deck of its cover alone:
    the second title slide + Slide makes after the cover gave its title to every slide after it); the
    presenter view's next slide and strip were in the browser's serif where a deck sets its font on
    `<body>` (`presenter.ts inheritedOf`: the copies' holder is reset, so it is given what a slide
    inherits) and the presenting bar's counter too (`presentkit.ts`: `--ui-font` is the app's, not the
    frame's); a blank deck was listed as a web page (`projectfiles.ts htmlKind` read 16 KB, the font
    licence before the meta tag is 24 KB: now 64 KB); the header named every deck `index.html` (App.tsx
    `shownFileName`: its folder, as the start screen); the contextual toolbar over the slides' titles
    (above). **Added**: the slide rail's keys (`railKey`: after a click on a slide there, with nothing
    selected on the canvas — ↑ ↓ ← →, Home, End go from slide to slide, Delete removes the slide and
    says so, Ctrl+D duplicates it, Ctrl+↑ / ↓ move it; a press on the canvas — the runtime's `pressed`
    — or anywhere else in the editor takes the keys back; they did nothing before, and Ctrl+↑ restacked
    the canvas's selection); **blank posters** in the board's size (core `blankPoster`, `POSTER_SIZES`:
    A0, A1, A2, 48 × 36, 42 × 30, 36 × 24 in, either way up; A0 upright at first, the last one kept as
    `ol.posterSize`; text a hundredth of the long side; the dialogs' *Blank* card for posters with the
    size picker scrolled into view, VS Code's New Poster too — the designs come only in the size they
    were made in, and there was no A0 landscape or A1 at all); *Help ▸ Keyboard shortcuts* lists the
    canvas editor's keys while a deck, poster or page is open (`DECK_HELP_ROWS`; it showed the
    documents' and the LaTeX layout documents', where E is the ellipse); superscript / subscript for
    the words selected while typing (*More text options*, *Format*; `<sup>` / `<sub>`, not a
    `vertical-align` span); a picture's description (alt text) from its right-click menu; *Format* and
    *Arrange* stay in the menu bar, greyed when nothing they apply to is selected. Two source-level
    tests broken since ▶ Preview (a second `onMessage` in DeliverableEditor.tsx) pass again.
    **Built the same day** (the wave of 14 Nov 2026, each described in its own paragraph of this
    section): tables, Check, Page setup, position and size with grid and rulers, slide management
    (several slides, copying between decks, the sorter, find and replace), History for every file,
    connectors, QR codes, backgrounds and gradients, pictures / handouts / notes pages, PowerPoint
    export, PDF import (PowerPoint import followed on 5 Dec). **Still open**: transitions and timed builds; the starter
    designs' bars and numbers are no master objects (*Edit theme* says nothing is on every slide). Seen, not fixed: keys typed within a few ms of drawing a shape
    arrive out of order ("Box label" → "labelBox") and the canvas then shows the shape empty until it
    is loaded again; a "recovered text draft" banner once, after the title became a `<div>`.
  * **Slide management** (14 Nov 2026). **Several slides selected** in the slide list
    (`slideselection.ts` the list's logic, keys and menu; `slideops.ts` the operations, pure and tested
    in `tests/slideops.test.ts`): Shift+click a range, Ctrl/⌘+click one more or less, Shift+↑ / ↓,
    Ctrl+A, Esc back to the slide shown; drag, Delete, Ctrl+D (the copies after the last selected),
    *Skip slide* (all skipped, or all back when all were), Ctrl+↑ / ↓ (a block steps over its
    neighbour, slides apart gather), Cut / Copy / Paste — each one change of the text (`reorder`,
    `remove`, `insert`, `attr`), so one undo step, tracked while suggesting, and `deckmaster.ts
    followUps` keep linked objects and slide numbers right. The runtime's rail draws the selection
    (`railSel`, a pale ring; `current` carries `sel`) and drags all selected slides (`slidesDrop`, a
    "N slides" badge on the drop mark). **Slides between decks** (`slideclip.ts`, tested in
    `tests/slideclip.test.ts`): a copy puts `<!--overlyx-slides <base64 JSON>-->` and the slides' words
    into the system clipboard's text/html (plain words in text/plain) — the slides' source, the deck's
    id and folder, the deck stylesheet's rules for the classes the slides use and the custom properties
    behind them; a paste (rail, canvas, *Paste slides*; this tab's last copy when the browser keeps the
    clipboard from the page) puts them after the slide shown. From another deck they take the receiving
    deck's look, as PowerPoint's *Use destination theme*: their markup and inline styles stay, classes
    the receiving stylesheet knows are styled by it, rules for classes it does not know (and custom
    properties it does not set) come along in one `<style data-ol-pasted>` in the head; the old deck's
    objects on every slide (`data-ol-master`) are replaced by the receiving deck's (or kept unlinked
    when it has none); pictures named by relative addresses are fetched from the old deck's project
    and uploaded into the receiving deck's folder (same sub-folder name, else `images/`), the
    addresses rewritten — a picture that cannot be fetched (another account's project, VS Code) is
    reported. **Slide sorter** (`slidesorter.tsx`; *View ▸ Slide sorter*, ⊞ above the slide list):
    the slide list's frame over the whole editor body laid out as a grid (runtime `railGrid`: flex
    wrap, `dropPlace` / `railRow` for the grid), slides Small / Medium / Large on a slider with rungs
    (`ol.sorterThumb`); the rail's selection, keys (↑ ↓ go a row), menu and drag; double-click or Enter
    opens the slide, Esc / Done goes back. **Find and replace** (`slidefind.ts`, `SlideFind.tsx`,
    runtime `findmarks.ts`, shared search `findre.ts`; Ctrl+F, Ctrl+H, *Edit ▸ Find and replace…*;
    decks and posters): the words of every slide and its speaker notes (`<aside class="notes">`) as
    written in the source — not formulas' TeX (`\(…\)`, `\[…\]`, `$…$`), `<script>`, `<style>`,
    `<svg>`, words a suggestion deletes (`<del>`, `data-ol-del`) or generated bibliographies; a match
    lies within one text node (words split by bold or a link are not found as one); a space in the
    search finds any run of spaces; Match case, Whole words. Each match is named by its element and
    which match of that element's own text it is; the canvas marks them with the CSS Custom Highlight
    API (no change of the page), the current one strong, its slide shown; a match in the notes opens the
    notes pane (not marked there). Replace / Replace all are `inner` operations with `before` on the
    elements holding the matches (an element inside another one with matches goes with that one) —
    the retyping path: one undo step, word-level tracked changes while suggesting, a co-author's
    words kept. Nothing new is written into the deck besides `data-ol-pasted`.
* **Layout documents** (LaTeX; since the HTML deliverables above, behind *A LaTeX (beamer) layout
  document instead…* in the New dialog; `editor/layout/`, core
  `layout/`): slides, posters and free-form pages — fixed-size pages whose objects sit anywhere:
  **text boxes** (ordinary OverLyX text: formulas, lists, colours, citations…), **vector shapes**
  (SVG path data: rectangles, ellipses, stars, arrows, lines, Bézier curves), **images** (cropped),
  **groups** and **raw LaTeX** (TikZ, pgfplots, `\qrcode`… shown as its compiled image). *File ▸ New
  slides / poster / page…* (`app/NewLayoutDialog.tsx`) offers beamer's slide sizes (16:9, 16:10, 4:3),
  A0/A1 posters and A4 / Letter pages (`layout/templates.ts`); *Page size* on the Layout toolbar
  changes it later (the document's custom paper size). A document is a layout document when it has
  pages; a project holds both kinds side by side. The **Layout row is contextual** (what works on
  objects only while objects are selected; one line that scrolls sideways). **The canvas around the
  pages** (`editor/layout/desk.ts`): the same colour as the pages by default; a right-click on it
  changes the colour or makes it — or the pages without a fill of their own — a transparency
  checkerboard (a view setting of this browser per document); *Back to the slide* appears when the
  current page is mostly out of view; files dropped beside the pages go on the current page, and a
  dropped SVG (on a page or beside it) becomes shapes, as when pasted.
  * **The file is a plain beamer `.tex`** (so it compiles anywhere, git diffs stay readable, the
    agent and MCP edit it like any document). A page is `\begin{frame}[plain] … \end{frame}`, its
    objects lines of a small macro package the managed block defines (`layout/latex.ts`: TikZ overlay
    pictures anchored at the page corner, adjustbox for crops, beamer's `\only` for steps):
    `\begin{olbox}{x=20mm,y=30mm,w=100mm,h=40mm,fill=paleblue,radius=3mm,pad=4mm,font=25pt} … \end{olbox}`,
    `\olshape{x=…,vb=0 0 40 30,fill=red!20,draw=black,line=0.8pt,arrows=-Stealth}{M 0 0 L 40 0 …}`,
    `\olimage{x=…,crop=0.1 0 0 0.2}{figures/plot.pdf}`, `\begin{olgroup}{step=2-} … \end{olgroup}`,
    `\begin{olraw}{x=…} …LaTeX… \end{olraw}`, `\olpage{fill=…,transition=fade,master=Content}` and
    `\note{…}` (speaker notes); master pages are `\begin{olmaster}{name=Content,fill=…} … \end{olmaster}`
    before the frames (see *Masters*). Every object may have `id=` (what connectors attach to), `ph=`
    (a placeholder of its master), `hide` (not drawn: the objects list's eye) and a shape `from=` /
    `to=` / `conn=elbow` (a connector). Geometry is millimetres from the page's top left, `rotate` TikZ's (counter-clockwise,
    about the centre); colours are xcolor's (`jblue!25`, the document's own `\definecolor`s,
    `[HTML]D62728` for a picked colour); keys a version does not know are kept. In the document model a
    page is a paragraph of layout `OLPage` holding object insets (as LyX keeps a box in a paragraph),
    so diffs, merges, tracked agent edits and the source map work on pages unchanged; the editor
    converts them to typed ProseMirror nodes (`ol_page`, `ol_box`, `ol_shape`, `ol_image`, `ol_group`,
    `ol_raw`, `ol_notes`; `convert.ts`). The writer puts every shape's path into its box's millimetres
    (`shapeInBoxUnits`: TikZ overflows on a path stretched much more one way than the other).
    Anything else inside a layout frame is kept verbatim where it stood (an unplaced raw object).
  * **Canvas** (`editor/layout/controller.ts`, a plugin of the shared assembly, so the VS Code
    extension has it too): Keynote's selection with Inkscape's modifiers — a click selects (Shift adds or
    takes out), a drag moves; **Ctrl/⌘ (Inkscape) or Shift constrains** every gesture: a move goes only
    horizontally or only vertically (objects, and nodes in the node editor), a resize keeps the
    proportions (images keep them by default), a rotation and a drawn line or pen segment go in 15°
    steps (a line drawn with Shift in 45°), a rectangle or ellipse is square — pressed or released
    mid-drag it applies at once (`runGesture` replays the pointer on modifier keys). **Space** while
    dragging leaves a copy where the objects are at that moment (Inkscape's stamp; formerly Ctrl-drag);
    Alt disables snapping (and resizes about the centre). A drag on empty page **or on the canvas
    beside it** (the scroller's padding too: `onCanvasDown`) is a rubber band selecting what it
    encloses; with Shift a drag that starts on an object is one as well. A click on nothing selects
    nothing — no objects and no caret in a box (`deselectAll`: a hidden gap cursor at the page's start,
    where typing, Delete and Enter do nothing, and pasted text becomes a new text box; *Insert ▸
    Graphics* places an image object on that page, and the other inserts ask for a text box first —
    ProseMirror would otherwise put them into the page's speaker notes or onto a new page:
    `editor/commands.ts outsideLayoutText`). The pointer is
    an arrow on the canvas and over objects, the text cursor over the box being edited or a selected
    one (`ol-edited` / `ol-sel` marks). The Layout toolbar keeps its width whatever is selected
    (disabled position fields and box style when nothing applies), so the page never jumps under the
    pointer. A second click (or a double click, or typing) edits a text box, Esc returns
    to the box. Moves and resizes snap to the page's edges and centre and the other objects' edges and
    centres (and the master's objects, the document's guides while shown, the grid while snapping to
    it), with guides; arrow keys nudge 1 mm (Shift 10, Alt 0.1). Objects dropped on another page
    move there. Live previews are transactions outside the undo history; the result is one undoable
    step (and collaborators see objects move live). Everything on a page is sized in CSS through
    `--ol-mm` / `--ol-pt` (never CSS zoom or transforms on the editor). A document opens with its whole
    page in the window; a trackpad pinch or Ctrl/⌘ + wheel zooms the canvas about the pointer (Safari's
    gesture events too), Ctrl+Plus / Minus and the status bar's zoom step through the usual percentages
    of the paper's real size, *Fit* returns to the whole page (`layoutZoomStep`, which both shells'
    zoom commands try first). As on a deck's canvas, the whole page — and, where it is a level apart
    (a wide window), the page as wide as the window, *Fit width* (also in the status bar's menu) — is
    a level a pinch stops at and holds (`PageFit`, `DetentPinch`; a mouse wheel's notch ×1.28 and
    − / + stop at them), and the zoom is said
    over the canvas while it changes (`hostedZoomPill`, fixed in `<body>` as the canvas scrolls:
    "Fit · 48 %", "120 %" of the real size). Text boxes with *height follows the text* grow with what is typed.
  * **Tools** (the *Layout* toolbar, `app/layouttoolbar.tsx`, and Inkscape's keys): select (V), text
    box (T), shapes (R rectangle, E ellipse, palette), line (L), arrow (A), Bézier pen (B: click =
    corner, drag = smooth node, click the first node / double-click / Enter finishes), pencil (P,
    smoothed), node editor (N or double-click a shape: drag nodes and handles — smooth nodes keep their
    handles in line — double-click the outline for a node, Delete removes one, C toggles smooth /
    corner), crop (C or double-click an image: the handles crop, dragging the picture pans it), images
    (upload, the project's files, paste or drop onto a page), raw LaTeX. Arrangement: front / forward /
    backward / back (Ctrl+Shift+] … — the order in the file is the drawing order), align and distribute
    (one object aligns on the page), group / ungroup (Ctrl+G / Ctrl+Shift+G), rotate and flip, lock
    (a locked object is not hit by clicks: backgrounds). Style: fill and outline (the document's own
    colours first, LaTeX's, a picker, lighter / darker mixes), line width in pt, dashes, arrow tips,
    opacity; a text box's margin, corner radius, vertical and horizontal alignment (ragged right by
    default, like Keynote; *justified* writes `align=justify`), base font size and line spacing;
    X / Y / W / H / angle fields in millimetres. Pages: new, duplicate, delete, move, background,
    transition, name, speaker notes under the pages. The documents panel lists the pages.
  * **Slide rail** (`editor/layout/rail.ts`, PowerPoint's thumbnail pane; created by the layout
    controller for a deck — several pages, or one slide-sized beamer page — so both shells have it): a
    live miniature of every page left of the canvas, numbered, the current one marked as the canvas
    scrolls or an object is picked. A thumbnail is a copy of the page's own DOM drawn at 320 px and
    scaled (as the presenter view draws pages), redrawn when that page's DOM changes (a mutation
    observer; selection marks do not count); it is not inside `.lyx-editor`, so the page's objects
    appear twice in the DOM — e2e specs scope their locators to `.lyx-editor`. The rail lies over the
    scroller's left edge inside the editor column (`--ol-rail-w` makes room on the canvas, `fit()`
    subtracts it); « folds it to a strip (remembered, `ol.slides`; folded by default on a phone). A
    click goes to a page, a drag reorders (`movePageTo`), right-click or ⋯ has New slide ▸ layouts,
    duplicate, delete, cut / copy / paste of whole slides, move, transition and *Present from this
    slide*; with the rail focused ↑ ↓ Home End move, Enter adds a slide, Delete removes one,
    Ctrl+D duplicates, Ctrl+↑ / ↓ reorder, Ctrl+Z undoes (each command is its own undo step:
    `stopCapturing`), F5 presents, Esc returns to the canvas.
    *Notes* in its header (and the Layout toolbar's notes button) shows the speaker notes under the
    pages, remembered per browser (`ol.notes`); a page without notes then offers *Click to add speaker
    notes* (`PageView`), so showing them adds nothing to the file. In notes, keys type (the canvas's
    tool letters and object keys stay out of them).
    **One slide at a time** (PowerPoint's Normal view; `controller.ts syncShownPage`): in a deck the
    canvas shows only the page that holds the selection — the other pages are `display: none`
    (`.ol-single`, `.ol-shown`) but keep their DOM, which the thumbnails copy and where formulas are
    still drawn in idle time. So everything that moves the selection turns the slide: the rail, the
    sorter, the outline, Find. PageDown / PageUp (not while text is being edited), the arrows and
    Home / End with nothing selected, and the wheel beyond the slide's top or bottom edge (once per
    flick: 60 px of scrolling, then 450 ms of rest) turn it too. The slide is fitted to the window with
    its notes under it, centred, and nothing scrolls at the fit; the fit uses the scroller's offset
    size, so the scroll bars a zoom brings do not change it. Zoomed, its margins stay what they were at
    the fit, on both sides (`--ol-single-top` / `--ol-single-bottom`), so a pinch keeps the point under
    the pointer anywhere on the slide. Hidden pages are not measured against the PDF; a page is measured
    when it is shown. Objects can no longer be dragged onto another page of a deck — cut and paste them.
    Rail and sorter address pages by their node views' live positions (`livePos`): their own remembered
    positions are as old as their last refresh, a quarter second after an edit.
    **Slide sorter** (`editor/layout/sorter.ts`, PowerPoint's View ▸ Slide Sorter; the grid button in
    the rail's header or its folded strip, or the rail's menu): every slide as a card over the canvas
    and the rail, with its number, name (or first words), transition, animation clicks and whether it
    has notes. Click selects, Shift+click a range, Ctrl/⌘+click toggles; dragging moves the selection
    (`movePagesTo`, only the moved pages are taken out and put back); Delete, Ctrl+D (copies after the
    last selected), Ctrl+C / X / V (the rail's slide clipboard), Ctrl+Z / Y, arrows and Shift+arrows by
    the grid's columns, Ctrl+A, F5 / Shift+F5; the right-click menu sets a transition for the whole
    selection. Enter or a double click opens the slide in the canvas (the double click's target is the grid, which
    captured the pointer — the card is looked up under it), Esc or *Done* returns to the focused one
    (the canvas behind follows the focus all along). The slider sizes the cards
    (`ol.sorter`); only their scale changes. Rail and sorter share `slidekit.ts` (thumbnails, the
    mutation filter, the layout picker, the clipboard, `undoStep`).
    **New slide layouts** (`editor/layout/slidelayouts.ts`): Title slide, Title and content, Section
    header, Two content, Comparison, Title only, Big statement, Blank — in the deck's own style, read off
    its pages (`deckStyle`; a deck with masters offers those first, these below them as *Layouts without
    a master*: the title box most content pages share,
    the largest box below it, the most common background, the objects repeated on at least 60 % of the
    content pages — footer bars, logos — which come along; the Title slide is the first page with its
    text taken out). New boxes are empty and named (`name=Title`, `Text`, `Subtitle`, …): the editor
    shows *Click to add title* in them (`BoxView` prompt, gone while the caret is in the box, never in
    the PDF, a thumbnail or the presentation), and text typed into an empty title starts with the
    deck's title formatting (the layout plugin re-sets the stored marks, also after the box grows).
    An empty page is written with `\olpage{}`, so it is read back as a page, not as a linear frame.
  * **Masters** (`editor/layout/masters.ts`; PowerPoint's slide master and layouts, the way beamer
    does its background templates — defined once, drawn on every frame that uses it): a master page is
    a page of role `master`, written `\begin{olmaster}{name=Content,fill=paper,master=Base} … \end{olmaster}`
    at the top of the body (the managed block's `olmaster` keeps its objects in a token list, under its
    name; `\olpage{master=Content}` draws the chain behind the frame's own objects: the base's first, the
    nearest background unless the frame has one, the placeholders not, no `.olx` records). A master's
    **placeholders** are its text boxes with a `ph=` (`title`, `body`, …): the slides' boxes with the same
    `ph` take their frame and style from it, and **follow** it when it changes in every attribute they
    still share with the old placeholder (`followMasters`, an appendTransaction of the layout plugin —
    not for collaborators' changes, undo or live previews; what was changed on a slide stays). Every
    slide box is written with its own geometry, so the file needs no lookup. In the editor a master's
    objects are a widget at the start of each page that uses one (`MasterLayers`: a copy of the master
    page's DOM, refreshed on its mutations, no pointer target), so thumbnails, the sorter and the
    presentation copy them along (`present.ts` skips them when it numbers the objects' steps).
    **Masters** in the rail's header (and *Edit masters* in the Page palette) switch the canvas and the
    rail to the master pages (`setMasterView`: `.ol-master-view`; slides are hidden then, masters
    otherwise; `L.pages(doc, 'masters')`): new / duplicate / rename / delete masters, *Builds on* (a
    base), *Use for every slide*. On a slide: *New slide* offers the masters (their thumbnails; a slide
    gets the placeholders empty, the caret in the first), the menu's *Master ▸* applies one (named boxes
    become its placeholders, missing ones are added, objects equal to the masters' are dropped:
    `applyMaster`), *Reset slide to its master*, *Make a master of this slide* (`masterFromSlide`: named
    boxes — else the largest type at the top and the largest box below — become placeholders, the rest
    the master's objects), and an object's *Move to the master* (off every slide of it that has the same
    object). The example deck's dividers and content slides use two masters.
  * **Connectors** (`editor/layout/connectors.ts`): the line and arrow tools show an object's five
    connection points (the sides' middles, the centre) under the pointer; a line started or ended on one
    is attached (`from=o1.e` — a side; `to=o2` — the centre: the end lies on the outline, flattened from
    the shape's own path or an ellipse, towards the other end). `conn=elbow` (Arrow tips palette) runs it
    horizontally and vertically. `followConnectors` (appendTransaction, live previews included without
    history) redraws a page's connectors when its objects change, lets go of an end whose object went,
    and keeps ids unique; copies (duplicate, paste, the Space stamp, Copy to every page: `copyObjects`)
    get new ids, and a connector copied with its objects is attached to the copies. A selected line shows
    its two ends (filled: attached) to drag onto another point or off; a connector dragged or nudged
    without its objects lets go of them. The file holds the path as drawn: TeX ignores the keys.
  * **Objects list** (`editor/layout/objects.ts`, Inkscape's Objects dialog / PowerPoint's Selection
    pane; the layers button on the Layout toolbar, remembered as `ol.objects`): the shown page's objects
    top-most first, groups unfolded; a click selects (Shift / Ctrl adds), a double click renames
    (`name=`), the eye hides (`hide`: not drawn in the editor, the thumbnails, the presentation or the
    PDF), the lock locks, a drag reorders among neighbours; the master's objects are listed below,
    greyed. It lies over the scroller's right edge (`--ol-objects-w`).
  * **Guides, grid, rulers** (`editor/layout/guides.ts`): rulers along the canvas's top and left (mm of
    the shown page; hidden in a pane narrower than 480 px) — drag a guide out of one, drag it to move,
    back onto the ruler or off the page to remove, double-click to type its place. Guides and the grid's
    spacing are the document's (`overlyx_guides` = `x20 y45.5`, `overlyx_grid` in the settings line, set
    through `api.setHeader`); showing the grid / guides / rulers and snapping to the grid are each
    reader's (`ol.canvas.*`; the *Grid and guides* palette).
  * **SVG as shapes** (`editor/layout/svgimport.ts`): SVG pasted onto a page (markup or a file: Inkscape,
    Illustrator, matplotlib, draw.io) becomes editable shapes and text boxes in a group — transforms
    applied to the points, CSS (style attributes, `<style>` sheets) resolved, `use`, markers as arrow
    tips, dashes, same-style small shapes merged (a scatter plot stays a few objects), at most 1500;
    gradients, clipping, filters and embedded images are approximated or left out with a notice. An SVG
    picture already on a page has *Convert to shapes* in its menu (drawn into its frame, in its place).
  * **Animations and presentation** (`editor/layout/present.ts`): an object's *step* is a beamer
    overlay specification (`2-`, `2-4`, `1,3-`): the PDF gets one page per step, as beamer does, and
    the badge on the canvas shows it; *Animation* picks the step ("appear next") and an entrance for
    the live presentation (fade, fly in from a side, zoom, wipe). **F5** (or *View ▸ Presentation
    mode*, Ctrl+Enter from the current page) presents full screen: pages at the screen's size (copies
    of the editor's DOM re-sized through `--ol-mm`, so text and formulas stay sharp), →/Space/click
    for the next step, ←/right-click back, a number + Enter jumps, B / W black / white screen, L a
    laser pointer, S the presenter view in a second window (this page, the next, notes, timer), Esc
    ends. Page transitions: fade, push, wipe. Beamer's overlays in a box's text work there too
    (`editor/layout/overlays.ts`): `\pause`, `\item<2->`, a list's `[<+->]`, `\only` / `\uncover` /
    `\visible` / `\invisible` / `\alert` / `\textbf<…>` / `\alt`, blocks and theorems with an action,
    `+` and `.` counted like beamer's `beamerpauses`.
  * **Ordinary beamer decks** (frames of text, `editor/layout/beamerslides.ts`): F5 presents them the
    same way, one frame per slide at the deck's aspect ratio in the default theme's look (the frame
    title, content centred or `[t]`, `columns` side by side, blocks and theorems with their titles,
    the title page from the Title… paragraphs or the preamble's `\title` / `\author`, `\setbeamercovered{transparent}`),
    with the overlays above. The parser reads beamer's syntax as LyX does (`tests/beamer.test.ts`):
    arguments with their own delimiters (`\begin{frame}<2->[<+->][fragile]{Title}{Subtitle}`,
    `\item<2->`, `\only<1>{…}`), `\frametitle` / `\pause` / `\column` nested in their frame, a
    separator between two environments of the same style (frames, lists) so they are not merged, item
    commands (`\onslide` in `overprint`), `\mode<article>`, `\begin{column}{w}…\end{column}` as LyX's
    Column paragraph (like `\column{w}`), `\parbox` as a frameless box (its text may have paragraphs);
    the writer no longer drops the arguments
    after an absent optional one. In the editor the frame title and the overlay arguments carry
    LyX's labels (*Frame title*, *On slide*, *Action*, *Default overlay*).
  * **Raw LaTeX objects** are typeset with the document's preamble on a page of the object's size in
    the build sandbox and shown as SVG (`POST /api/docs/:id/snippet`, `server/snippets.ts`; cached by
    content in `data/cache/snippets/`, two at a time) — TikZ, pgfplots or `\qrcode` look as in the PDF.
    Viewers see them too, but for someone who cannot edit the document the server typesets only the
    document's own objects (`ownOnly`: what a build of it typesets — a snippet runs with the project's
    sandbox HOME, and a folder shared for viewing is not confined to itself); until 28 Nov 2026 the
    route needed edit access and viewers saw the objects blank.
  * **Fidelity**: pages use the PDF's fonts (`pageFontsOf` in core `layout/model.ts`): beamer's text
    face (CMU Sans Serif, bundled; Noto / Fira / Lato when the preamble loads them, CMU Serif with
    `\usefonttheme{serif}`) at the scale its package loads it (notomath: 0.9 of the nominal size —
    the baselines stay the nominal size's), formulas in Fira Math when the PDF's math is sans-serif
    (beamer's default font theme, notomath's `sfdefault`, sfmath…; `setLayoutMathFont` overrides the
    editor's math font while a layout document is open) at the text's nominal size, without the
    formula fields' padding, an empty script base (`$^{1}$`) taking no room. LaTeX's named sizes are
    the class's absolute sizes (`\small` in a 25 pt box is 10 pt — also in a formula's `\text{\small …}`,
    which becomes the size class `lyx-size-small`), justified boxes hyphenate, colours come from the
    preamble. **Lines as TeX sets them** (a text box is a minipage; styles.css, measured against the
    PDF box by box): the first line's letters touch the top of the box and the last baseline is its
    bottom (a browser puts half the leading plus the font's whole ascent above the first baseline —
    that put every top-aligned text 0.25 em too low); the controller measures the page font with a
    canvas (`--ol-fhalf`, `--ol-asc`, then `--ol-tex-lines: 1`). A display formula gets the class's
    `\abovedisplayskip`/`\belowdisplayskip` (`displaySkips(base)` in `fontsize.ts`, in pt at every box
    size), TeX's empty line above it when it starts a paragraph (then `\belowdisplayshortskip`), no
    line after it when it ends one (ProseMirror's trailing break overlaps it) and no skip at the end
    of the box; the layout plugin marks those displays and paragraphs (`ol-disp-first`/`-last`,
    `ol-par-disp-first`/`-last`). Beamer's lists: the text `\leftmargini` in (2 em of `\normalsize`),
    the label `\labelsep` before it, 3 pt between items, the bullet of the preamble's
    `\setbeamertemplate{itemize item}[triangle|circle|square|ball]` in its `\setbeamercolor{itemize item}`
    (`--ol-leftmargin`, `--ol-bullet`, `--ol-item-color`; copied into a presentation with
    `TEX_LINE_VARS`). What remains different is horizontal: the browser breaks lines greedily where
    TeX optimises the paragraph, and glyph widths differ by about 1 %.
  * **The check against the PDF** (core `layout/check.ts`): the `olbox` macro sets a box's text at
    its natural height first (then places it exactly as before — the PDF is unchanged, pixel for
    pixel) and writes `<job>.olx`: the class's display and list spacing once (`\abovedisplayskip`…,
    `\leftmargini`, `\labelsep`, `\itemsep` from `\@listi`), and per box and slide its frame, geometry,
    natural height, inner height and baselineskip. The server keeps the source as built
    (`<job>.olsrc`, before the path rewriting) and answers `GET /api/docs/:id/layoutcheck`
    (`layoutCheckOf`): each record paired with its box by frame and geometry (the n-th of equal ones),
    `fresh` while the box's source is unchanged since the build. A document last saved before these
    macros builds with today's managed block anyway (`freshManagedBlock`; the file changes on its next
    save). The editor fetches the check after every build (App.tsx on a new PDF and on opening; VS
    Code: the host posts `built`, the bridge answers `layoutcheck` from the `.olx` beside the file and
    the source it compiled), puts TeX's spacing in place of its tables (`applyTexParams`), and
    compares each fresh box's text height (its paragraphs' margin boxes, in layout pixels) with TeX's:
    a **red !** where the text runs out of its box in the PDF by more than a quarter line (a click
    makes the box that tall), an **amber ≠** where it has another number of lines (or, with display
    formulas, another height) than here. Marks belong to the node: editing or moving a box drops its
    mark until the next build. Empty boxes (background cards) are not compared. A box whose formulas
    are not drawn yet (pages far from the viewport draw theirs in idle time) is measured once they are,
    and again once the fonts they brought in have loaded; such statically drawn formulas have the
    editable ones' metrics on pages (no field padding, displays at the text size). Macro files the preamble `\input`s
    keep OverLyX's `%% @display` forms (`macrosFromLatex`). The example `poster_bernstein26` (a beamerposter of minipages and
    tcolorboxes) was rebuilt as native objects by `scratch/layoutmode/poster-gen.mts` and compiles to
    the same poster.
  * **Builds of documents in sub-folders**: `\input{../macros}`, `\graphicspath{{../figures/}}` and
    `\includegraphics{../logos/x}` are rewritten to project paths for the build (`server/texpaths.ts`)
    — TeX runs with `openin_any=p`, which refuses `../`, and the project root is on TEXINPUTS; the
    editor's image route finds extension-less graphics names the way graphicx does.
* **Font sizes everywhere** (`editor/fontsize.ts`, `app/fontsize.tsx`): the standard toolbar's size box
  (− / field / list / +) sets the size of selected text, of table cells (a cell selection), of a formula
  as a whole (`{\small $…$}` — LaTeX sizes do not work inside math; the formula draws at that size) and
  of a selected text box. Sizes are LaTeX's: a named size (`\small` … `\Huge`) wherever the points match
  one at the document's base size, `\fontsize{N}{1.2N}\selectfont` otherwise (the size mark's `Npt`
  value, read back from the file); on layout pages a point ladder. Colours and sizes set on a selection
  now reach the formulas and insets in it too (their `marks` attribute).
* **Presentation mode**: *View ▸ Presentation mode* (Shift+F11, rebindable) shows the document alone —
  menu bar, all toolbars (the docked contextual ones too), status bar, rulers and side panels are hidden,
  the page keeps its layout and stays editable; Esc leaves, a hint in the corner says so for a moment.
  One module for both shells (`app/presentation.ts`, `html[data-presenting]` in styles.css).
* **Dark mode**: follows the system preference by default. The theme switch in the menu bar (sun =
  light, moon = dark, half circle = default) opens a menu on a click or a right-click (both shells:
  `app/MenuBar.tsx ThemeToggle` / `themeMenuItems`): *Default (follows the system)* — in VS Code,
  where the switch sits in the editor's top bar next to WYSIWYG / TeX / Split / PDF, *Default (follows
  VS Code)* —, *Light* or *Dark* (remembered in this browser / webview as `ol.theme`; Default
  removes it), as do *View ▸ Theme* and *Settings ▸ Appearance* in the web client. Below them
  *Smart invert in the dark theme* — *Documents and PDFs*, *Slides, posters and layouts* and *Figures too* (see **Smart invert** below) — then the
  text tone of the dark theme — white, or a sepia / grey tone like Apple Books' reading themes, for
  everything white on the page (text, formulas, caret; `prefs.darkTone` → `data-tone` on html,
  tokens in styles.css) — and *Appearance settings…*. The same choices: *View ▸ Dark theme ▸*
  (`darkThemeMenuEntries`, both shells, so the palette finds "smart invert") and *Settings ▸
  Appearance ▸ Dark theme* (the editor section in VS Code, which has no Appearance). e2e tests switch with `pickTheme()` (e2e/helpers.ts). Text and formulas are white on a near-black page; everything in
  `packages/client/src/styles.css` goes through the theme tokens at the top of the file (light values
  on `:root`, dark ones on `html[data-theme="dark"]`, set by `app/theme.ts`).
* **Settings** (`app/Settings.tsx`, regrouped 7 Nov 2026 so that each thing has one place; scopes and
  the large layout the same day): Editor (spelling, quick menu, math keyboard, automatic PDF builds,
  new documents' paragraph separation, Zotero) · Fonts (the editor's text and math font, My fonts) ·
  Text styles (Title, Normal text, Quote, the headings) · Drawing & pen (`PenSettings`, the pen of
  slides, boards and margins) · Keyboard (shortcuts, tips, LyX's keys) · AI assistance · Appearance ·
  Privacy · Account · Administration (administrators: token re-copy per account, backups, mail and
  reports). The dialog takes most of the window (at most 1240 × 940): the sections at the left stay
  while the page scrolls; each page is a title, group headings and rows — a setting's name and what it
  does at the left, its control (switches, selects, choices) at the right, one column on narrow screens
  (phones: the scopes and sections are scrolling rows). *Tools ▸ Settings…* is in every editor and on
  the start screen (decks, boards and text files have a Tools menu with just that), besides the avatar
  menu; the quick menus end in their place in Settings (◑ ▸ Appearance settings…, the ▾ beside View
  PDF ▸ PDF settings…, Draw's pen ▸ Settings…). VS Code shows Editor, Fonts, Text styles, Drawing & pen
  and Keyboard (`VSCODE_SETTINGS`) and the Document tab.
* **Settings' scopes, as VS Code's** (7 Nov 2026): tabs along the top — **User** (yours, every project
  and document: this browser's `prefs.ts`, a few with the account), **Project** (everyone's in the open
  document's project: `.overlyx/settings.json` in the project — in its git history, hidden from the
  file tree like every dot folder; the project's viewers see it read-only) and **Document** (the open
  document's own, in its header: the PDF and everyone's editor follow it). The more specific wins:
  Default < User < Project < Document. A setting that more than one scope can set says where the value
  shown comes from (*Set here* with a bar at its left and ↺ to inherit again, *from User*, *Default*)
  and, in a less specific tab, what overrides it ("example-paper sets Off for everyone in it — its
  documents follow that"; "The document open has a font of its own"); the Project tab counts its
  settings and dots the sections that have some. What a project may set (core `projectsettings.ts`,
  checked on read and write — a hand-written or pushed file gives only valid settings): spell checking,
  autocorrect, automatic builds and their delay (`prefs.ts PROJECT_PREF_KEYS`, laid over the person's
  own by `setProjectPrefs`: `getPrefs()` is what applies, `getUserPrefs()` the person's), the editor's
  text and math font, text styles, new documents' paragraph separation (the server's new-document
  route and MCP `create_document` take the project's over the account's). The rest — theme, keys, AI,
  privacy, account — is each person's (User only). The Document tab has the document's Text styles
  (the Text styles panel's document scope in the page, `embedded`) and Paragraphs (its paragraph
  separation, and a way to Document ▸ Settings…). `client/src/projectsettings.ts` loads the open
  project's settings (`setActiveProject`, from App when the document changes; not in VS Code, whose
  workspace settings are its own), follows the project's events (`{"kind":"settings"}`, sent by
  `GET/PUT /api/projects/:project/settings`, server `projectsettings.ts`) and saves changes 300 ms
  later. End-to-end encrypted projects have no project settings (the routes refuse). Behaviour change:
  a document's own text styles and font now win over the person's ("Only my editor" used to win); a
  document that keeps LaTeX's (Computer Modern, no styles) shows the project's or the person's
  (`fonts/editorfont.ts documentSetsFont`, `editor/paragraphsep.ts`). `tests/screenstyles.test.ts`;
  `scratch/settings-scopes.mts` screenshots the tabs against an isolated instance.
* **Settings follow the account to every device; This device** (14 Nov 2026; the owner's iPad showed
  another editor font than the laptop). In the web app, signed in, the User tab's settings are kept
  with the account (`app/accountprefs.ts`; server `accountprefs.ts`, table `user_prefs`: one row per
  setting with the time it was chosen, `GET /api/prefs`, `PUT /api/prefs {set: {key: {value, at}},
  onlyNew}`; guests and narrowed sign-ins cannot write): every `prefs.ts` preference — fonts, text
  styles of my editor, spell checking, the AI switches and models, smart invert, autoBuild, privacy
  switches … — as `pref.<name>`, and a few keys other modules keep in localStorage, whole, as
  `ls.<key>` (`SYNCED_STORAGE`: the theme, custom colours, recent fonts; not yet the personal
  dictionary — the spell checker keeps its words in memory and would write back a list without the
  words another device added). The newer choice wins per setting, so a font chosen on one device
  leaves a switch changed on another alone. **Order:** a browser's first sync (no `ol.prefsSync` yet)
  takes the account's values; where the account has none it uploads what it had chosen (not
  defaults) with `onlyNew`, which never overwrites a value another device put there first — the first
  device to sign in after the change brings its settings along, a stale device never overwrites them.
  A browser last synced for another account takes, never uploads. After that a change goes up within
  a second (prefs) or four (the localStorage keys), and the account's are fetched again when the
  window comes back into focus (at most every 15 s) and every five minutes. **This device** (a tab
  after User, `app/DeviceSettings.tsx`): what depends on the device stays in the browser
  (`prefs.ts DEVICE_PREF_KEYS`: the math keyboard and the text grade, moved here from User; pens,
  calibration and palm in Drawing & pen; panes, zoom and docked toolbars as they are changed), and
  *Only on this device* ticks keep any synced setting here alone (`ol.deviceOnly`; unticked, it takes
  the account's value again). **VS Code** (15 Nov 2026; the browser's fonts did not reach VS Code):
  while VS Code is signed in to OverLyX (the CLI's / extension's sign-in, overlyx.app first) and
  `overlyx.accountSettings` is on (default), the editor webview runs the same sync
  (`vscode webview/accountPrefs.ts` → `startAccountPrefs(id, {exclude})`): the bridge answers
  `/api/prefs` from the server's `GET/PUT /git/api/prefs` (Basic auth; read-only sign-ins cannot
  write), `/api/prefs/account` says whose settings to follow (looked at again on focus),
  `/api/prefs/signin` runs *OverLyX: Sign In…* (`host/accountprefs.ts`). VS Code keeps its theme,
  its telemetry setting and the AI switches (`exclude`, also left out of This device's list);
  Settings ▸ User then says it is kept with the account, This device is "VS Code", and signed out it
  offers *Sign in to OverLyX…*. `tests/account-prefs.test.ts`, `tests/account-prefs-sync.test.ts`,
  `tests/vscode-account-prefs.test.ts`.
* **Interface review, 21 Nov 2026** (findings and proposals: the wave report `ui-nov21.md`). Repairs
  that cut across components live in `client/src/app/uipolish.css` (imported by main.tsx). Settings ▸
  **Drawing & pen is a section of This device** where that tab exists (pens, calibration and palm are
  kept per device; `SCOPE_SECTIONS.device`), under User otherwise; `arg: 'drawing'` opens it there.
  The start screen's status bar is quiet (no connection, style or zoom without a document) and the
  header's Share appears there only while the files panel shows its project. Modern's ⋮ More tools
  stays pinned at the strip's end when a narrow window cannot fit the row; the "View n%"
  magnification chip shows only while magnified. On a phone the Modern header keeps the file name
  (project name hidden, "✓ All changes saved" shrinks to ✓) and the status bar drops the style, page
  estimate and build stamp. Dialog footers use `btn` and carry no Cancel beside Close. Links without
  a class take `--link`. AI ▸ Pause before suggesting is a slider with rungs; the server's
  `OPENROUTER_API_KEY` note shows to administrators only.
  **Settings has a search box** at the head of its sections (`app/settingssearch.ts`, pure; `tests/
  settings-search.test.ts`): every word typed must occur in a section's name or keywords
  (`SECTION_WORDS` + `MORE_WORDS`, This device's, the project's and the document's own) — across all
  scopes, the one shown first, each hit naming its scope; the first hit opens unless the open section
  is one, and the rows (and Zotero's block) of the open section whose text holds every word are
  marked (`data-search-hit`). Escape empties the box before it closes the dialog. The start page's
  "Show the files panel" is gone while the panel is shown.
  **Second round (21 Nov 2026):** *LyX's words only in Classic* — in Modern the start page has no
  "Import from LyX…" (it is + New ▸ "Or bring a project over: … from a LyX file (.lyx)…", which opens
  the same import) and a document project's Download is a menu: Project (.zip) · LyX file (.lyx, with
  figures, .zip); the files panel's LyX⇩ import is Classic's (Modern: File ▸ Import from LyX… in a
  document); Document Settings' Modules, Branches and Raw settings sit under an **Advanced** tab
  (`arg 'branches'` opens it), the footer drops the Layouts count. *Settings* gains **PDF** (automatic
  builds; User and Project, `PROJECT_KEYS.pdf`; PdfPanel's "PDF settings…" opens it; VS Code's
  `VSCODE_SETTINGS` too) and **Connections** (Zotero; Google Drive and LessWrong connected or not,
  Connect / Disconnect through their `/api/gdocs|lesswrong/connect?next=#/…`; the access token,
  sign-ins, fine-grained access and token re-copy, moved from Account). **Account** shows who is
  signed in, *Your name* and *Password* (server `profile.ts`: `GET /api/account/profile`, `POST
  /api/account/name {name}` — tidied, ≤ 60 characters, guests refused — and `POST
  /api/account/password {current, next}` — the current one required, ≥ 10 characters, five wrong
  current passwords per account wait 15 minutes, an account without a password (Google) is told so).
  A password change signs every other browser out: session cookies carry the account's session
  generation (`sessiongen.ts`, table `session_generations`; no row = 0 = every older cookie) and an
  older one signs nobody in; the browser that changed it gets a new cookie. What the sessions hold
  open ends with them — documents' WebSockets, the encrypted relay, the event streams register
  how to end them (`sessiongen.ts holdOpen`), so an editor left open elsewhere stops reading and
  writing at once; the changing browser's editors reconnect by themselves with the new cookie.
  Deleting the account ends them the same way. **Signing out** ends that browser's session on the
  server, not only its cookie (since 5 Dec 2026; before, a copy of the cookie stayed good for 30
  days): every cookie carries its session's id (`sid`, made at the sign-in, kept by each renewal —
  a cookie from before gets one at its next request), `POST /api/auth/logout` puts it in
  `ended_sessions` until its cookies would have expired, and what that session holds open closes;
  the account's other browsers stay signed in. **Sign out everywhere else** (*Other browsers*,
  `POST /api/account/sign-out-elsewhere`, auth.ts `signOutElsewhere`) moves the session generation
  on as a password change does and gives this browser a new cookie — the way for an account that
  signs in with Google (no password to change) to end a session it no longer controls. Git / CLI / MCP
  credentials are not sessions and keep working; E2E keys are unlocked by the recovery code, never
  the password. The picture stays the Google account's (it is refreshed at every Google sign-in).
  The status bar's build stamp reads `2026-11-21 12:06` (`buildStampShown`; the stamp itself, which
  telemetry and presenting compare, is unchanged); the start page's switches say **Sort:** and
  **Search:**. `tests/account-profile.test.ts`.
  **Third round (21 Nov 2026, the owner's choice):** the Share dialog opens with **Anyone with the
  link [Can view ▾] [Copy link]** (`data-share-quick`): the row is about the newest link to the whole
  project of the chosen role that a person made (an agent's links are its own); Copy link makes it
  the first time (`POST …/share/links`) and copies it after, the row then says it is on, how many came
  in, and offers Turn off (the usual revoke, which may take those people out too). The role picks which
  link the row is about — a link keeps its role for good; New link… stays for more links. E2E projects
  say who can read through it (someone with the key gives it; a guest cannot). The activity log moved
  to **History ▸ Whole project ▸ Activity** (owner only: the server refuses others and the section is
  not shown); the Share dialog keeps an *Administrator access* list (`data-share-activity`) when an
  administrator opened the project, and a line saying where the rest is. The **start page's button
  row is + New alone**: Overleaf, LyX and Google Docs imports are + New's "Or bring a project over"
  (`data-new-import-from`); the files panel and My library are the left bar's keys, the start
  screen's **View** menu (Files panel, My library…) and, where a narrow screen has no left bar, the
  status bar's corner keys Files and Library (`data-corner-library`).
* **Fonts, for the editor and for the PDF separately** (like LyX's screen fonts and document fonts;
  catalogue in `client/src/fonts/catalog.ts`). *Settings ▸ Fonts* (per browser, both shells) has two
  choices. *Text font* (`prefs.editorFont`): Computer Modern (bundled CMU Serif, the default), the text
  fonts of the OpenType math fonts listed on https://tex.stackexchange.com/q/425098 and a few more —
  New Computer Modern, Libertinus, STIX Two, XITS, TeX Gyre Termes / Pagella / Bonum / Schola, DejaVu
  Serif, EB Garamond, Crimson Pro, Charis, XCharter, Erewhon, Kp Roman, Concrete, Old Standard, GFS
  Neohellenic, IBM Plex Serif, PL46, Fira Sans, Lato, Noto Sans, Arsenal, Luciole, Pennstander — the
  computer's own Palatino (never Apple's San Francisco fonts, nor `system-ui` / `-apple-system` / `ui-*` anywhere in the app: CLAUDE.md, `tests/no-sf-fonts.test.ts`; a saved `sans` — the former San Francisco face — or `noto` preference becomes Fira Sans). Or *As in the document*: the face closest to the open document's roman font (each shell
  reports its header through `setDocumentFonts`, `tests/parity.test.ts`). *Math font*
  (`prefs.editorMathFont`): *Matching the text font* (the MathJax font closest in style to the face,
  the default) or one of MathJax 4's fonts — New Computer Modern, Latin Modern, MathJax TeX (the
  KaTeX look), STIX Two, TeX Gyre Termes / Pagella / Bonum / Schola / DejaVu, Asana, Euler (Zapf's
  letters over New Computer Modern, the font extension) and Fira Math — each made by MathJax from an
  OpenType math font, which MathJax lays formulas out with: its spacing, radicals, wide accents and
  extensible delimiters (`editor/lyxmath/mathfonts.ts`; a saved id of the KaTeX days, 26 Sep 2026,
  gets the closest, `FORMER_MATH_FONTS`). New Computer Modern is in the bundle; another font's module
  is loaded when chosen, and every formula is drawn again (static ones in idle time). MathJax's fonts
  have no public build tools, so the OpenType math fonts MathJax has no font for (Libertinus,
  Garamond, XCharter, KpMath, …) are not offered. The sample under the choices is the test document of
  https://tex.stackexchange.com/q/425098 plus a line of accents. The text fonts are served with the
  client (`client/src/fonts/web`, generated by `scripts/build-editor-fonts.py` from TeX Live, CTAN and
  google/fonts — run it again after changing its tables; needs `pip install fonttools brotli`),
  declared in `fonts/web/webfonts.css` and fetched by the browser only once text uses them; MathJax's
  woff2 files and per-block font data come with the bundle too (`assets/mathjax/<font>/`; the service
  worker precaches only New Computer Modern, and caches the chosen math font whole once the page names
  it — `'math-font'` message on every load, on a change and to a new worker — so that offline no
  formula style that had not been drawn yet falls back; `e2e/offline.spec.ts`). The CSPs allow no other font source. Formulas are
  the text's size beside the face's own math font, as in the PDF, and beside another math font sized so
  that their x-height is the text face's (`mathScale`, from the face's and the math font's x-heights); `\text` in formulas is the text face (MathJax's `mtextInheritFont`). *Document ▸ Settings
  ▸ Fonts ▸ Font set* writes LyX's `\font_roman` / `\font_sans` / `\font_typewriter` / `\font_math`
  (a .lyx file opens with the same fonts in LyX): each text font with the math font made for it —
  Latin Modern, Libertinus + Libertinus Math, Times + Helvetica + Courier + newtx math, Palatino
  (mathpazo), Charter (Mathdesign), Utopia (Fourier), Crimson Pro + newtx math (Cochineal) — all TeX
  fonts of TeX Live, built with pdfLaTeX; the fields below the set stay editable (*Custom*), and with
  non-TeX fonts the sets step aside. `tests/fonts.test.ts`, `e2e/fonts.spec.ts`.
* **LaTeX typed in the text** (`editor/plugins/typedtex.ts`, `editor/plugins/mdrules.ts`; LaTeX
  documents only, not markdown or articles, never in TeX code or code paragraphs): as in Overleaf's
  visual editor, a command becomes what it means as it is typed. **At its `{`** (the user, 11 Nov
  2026: "same for section headings"): `\section{` (any heading or title command of the class, meta
  layouts' `latexName`, starred too) at a paragraph's start makes it that heading, typed on as one;
  `\textbf{`, `\emph{`, `\textit{`, `\texttt{`, `\underline{` … switch the font on (stored marks);
  `\footnote{`, `\marginpar{` and, in a float, `\caption{` open their inset with the caret in it. The
  `}` that closes such a group only ends it — the font off, the caret out of the inset, nothing at a
  heading's end (plugin state `open`, handled at the key: as text input Chrome had already put the
  caret back inside the footnote). **At its last `}`**: `\cite{…}`, `\ref{…}`, `\label{…}`, `\url{…}`,
  `\includegraphics{…}` (`ONE_ARG`) and formulas with all their arguments. **Once finished** — the
  last `}` typed and the caret gone on (a space, a full stop, Enter, a click; a `{` or `[` right after
  is its next argument) — the rest (`\href{…}{…}`, unknown commands); `\LaTeX`, `\today`, `\ldots` …
  at the space, punctuation or Enter after them. A command inside the braces of one still open waits
  for that one. Those are parsed by the server's `/clip` (the same as pasted LaTeX, the document's own
  preamble), so what the editor cannot show becomes a TeX code box and reaches the PDF as typed.
  **Math typed in the text is a formula at once** (the user, 11 Nov 2026, after first choosing "math
  only behind `$`" and taking it back on a colleague's feedback): `\alpha ` at the space, `\frac{a}{b}`,
  `\mathbb{R}`, `\hat{x}` at their last `}` — locally, `isMathCommand` (the math symbol table's kinds
  minus what LaTeX also takes in text: `\ldots`, `\underline`, `\dag`, wasysym symbols …); `$` / `$$`
  open a formula to type into (commands.ts typeDollar). **Environments alone in their paragraph:**
  `\begin{equation}` (align, gather, multline, flalign, eqnarray, starred too) opens a display formula of
  that kind (assembly.ts hands `insertMath` in); `\begin{figure}` / `{table}` / `{algorithm}` a float
  with one centred paragraph to type `\includegraphics`, `\caption`, `\label` into, `\end{figure}` leaves
  it (a paragraph of its own after it); `\begin{theorem}` and any environment of the class (meta
  layouts' `latexName`) its paragraph style, `\end{theorem}` back to Standard; `\centering` centres the
  paragraph; `\begin{itemize}` (enumerate, description) alone in a paragraph makes it the first item,
  `\item ` starts one, `\end{itemize}` alone in an item leaves the list (mdrules.ts, at once). **Command
  names complete as in a formula** (the user's wish: "the same autocomplete math mode uses"; LyX's
  completion): the rest of the name faint after the caret (`.tex-hint`) — the text's commands first
  (`\sec` → section, not the secant), then the formulas' (core `completeCommand`); after `\begin{` the
  environments, after `\end{` the one the caret is in. Tab takes it and finishes the command: its `{`
  (a heading to type, a font, a footnote), an environment's `}`, the space after a symbol (`\alp` Tab →
  α); Esc hides it; the AI autocomplete stays quiet meanwhile. **Esc right after a conversion**
  (nothing typed since, the caret where it left it) gives the typed text back — to keep a command
  verbatim; Ctrl+Z too. `tests/typedtex.test.ts`.
* **Lists, Google-Docs style** (`editor/commands.ts leaveList`, `editor/plugins/mdrules.ts`): `- ` or `* ` at
  the start of a paragraph starts a bullet list, `1. ` a numbered one, `# ` / `## ` / … a heading,
  and `! ` / `!! ` / … its unnumbered counterpart at the same level in the document class
  (`Section*`, `Subsection*`, …; `Chapter*` first in books). A space triggers each shortcut;
  unavailable levels stay literal text, and Backspace right after brings the marker back.
  Enter continues a list; Enter on an *empty* item ends it (a nested one
  moves out one level first). **Backspace at the start of an item** takes it one level out — no bullet
  counts as level 0 (the user's rule, 7 Nov 2026; `listExitBackspace`): a nested item becomes an item
  of the level above, an item of the outermost level a plain paragraph, its text kept and not joined.
  Its sub-items and what is nested in it (listmove.ts's unit) go out with it, so they stay its
  sub-items — under the plain paragraph they carry the list on. A paragraph nested in an item moves
  out one level per Backspace, then joins as usual. Tab / Shift+Tab nest and unnest (`listIndent`) — Tab also on a paragraph right after
  a list item, which puts it (or the image in it) into that item; Alt+Enter always starts a plain
  paragraph. **Tab never leaves the text** (LyX's chain, `keymap.ts`): the next / previous table
  cell, a tab character in TeX code and listings (Shift+Tab takes one back), in a heading the section
  one level down / up with its sub-headings (outline-in / -out), the list depth as above — and
  anywhere else nothing, with one line in the status bar the first time. It used to fall through
  to the browser, whose Tab took the keyboard to a toolbar button and lost the words typed next.
  Keyboard users leave the text with **Esc, then Tab** (or Shift+Tab), as in CodeMirror
  (`escapeTabPlugin`, first among the plugins: it sees every Escape, whatever the Escape then does).
  **Backspace at the start of an empty inset** — a footnote, margin note, caption, TeX code box just
  inserted — takes it away (`removeEmptyInset`; LyX's Backspace there dissolves the inset, and an
  empty one is simply gone; it did nothing). Not a comment thread, not while suggesting; an inset
  with text keeps it (LyX would dissolve it into the paragraph). **What is nested in an item starts at the item's text**: non-list paragraphs at depth *n*
  sit at 2*n* + 0.4em (the item's label box), on layout pages at `--ol-leftmargin` × *n* (beamer's
  `\leftmargini`); an image in an item or nested in one is not centred like a figure of its own but
  starts there too (as LaTeX and markdown renderers put it), unless its paragraph has an alignment.
  Images, formulas, tables and code belong to the list level they are nested at (they fold with
  their item); a float with a caption is a figure of its own and best kept outside the list (LaTeX
  floats it away from the item anyway; markdown has none).
* **Ruler**: a Google-Docs-style ruler above the page (*View ▸ Ruler*) with draggable margin
  handles sets the text width (also *View ▸ Text width*, `Ctrl+Alt+±`); double-click resets it.
  The handles reach out to the document pane's edges: dragged there the column is the full width
  (the page's side padding gives way down to 12px, `--page-pad-x` / Modern's page padding), and on
  the way they snap to the View menu's widths (dashed rungs while dragging). Its **second track**,
  the thin bar under it (`editor/widecontent.ts`, 17 Oct 2026), is the width display formulas and
  tables alone on their line may take — centred on the text column, the spill zone tinted either
  side: a solo table wider than it is drawn smaller (`plugins/widetables.ts`), a long one-line
  formula breaks at it and a wider one spills no further than it (`nodeviews/math.ts` breakWidth /
  relayout). Its ends snap to the text column (no spill: `WIDE_TEXT`) and to the full pane (the
  default, `WIDE_FULL`: as far as the pane reaches, the notes pane left out, 16px either side — what
  tables did before; long one-line formulas, which used to break at the text column, now break at
  this width too); also *View ▸ Formula & table width*; double-click resets it. A view setting per
  user (`ol.wideWidth`, like `ol.textWidth`): the PDF does not change — the text ruler is no
  document setting either (LaTeX's text width is the class's / geometry's).
  In margin mode it shows the split as well: the text column centred in the text part, and over
  the notes pane its sash and the notes' text size.
* **LyX math editor**: formulas are edited with our own port of LyX's mathed (`packages/core/src/math`:
  the LyX cell/inset model, a port of `MathParser.cpp` and of LyX 2.5's writer so that edited formulas
  are written exactly as LyX writes them, and a port of `Cursor.cpp`/`InsetMathNest` for the cursor)
  rendered with MathJax 4 (`packages/client/src/editor/lyxmath`: `mathjax-tex.ts` is the TeX input —
  MathJax's packages plus OverLyX's own commands `\htmlClass`, `\includegraphics`, `\raisebox` (also
  by the content's own `\height`/`\depth`, as MathML pseudo-units),
  `\textsc`, stmaryrd's `\llangle`/`\llbracket` as stretchy delimiters, a `\middle` that works inside
  a cell, the document's macros looked up per formula, undefined commands shown in red; `mathjax.ts`
  the CHTML output, one per math font; `core/src/math/mathjax.ts` translates the LyX model into that
  TeX — the cell markup would hide a big operator from TeX's limits rule, so `\sum` & co. are wrapped
  in `\mathop{…}` (MathJax's movable limits: above/below in display style, to the side under
  `\textstyle`, in a numerator or inline, as TeX's `\displaylimits`) and only a written `\limits`
  or a brace forces `\mathop{…}\limits`; `core/src/math/mathjax-macros.json`, from `scripts/gen-mathjax-macros.ts`, is the part of
  LyX's `lib/symbols` MathJax lacks; `scripts/math-mathjax-check.ts` parses a corpus of real
  formulas). Everything behaves as in LyX: cursor
  movement into and out of insets, `^`/`_`, `\` command mode with name completion by Space, Space
  leaves the inset, Backspace/Delete at cell edges dissolve the inset (`pullArg`), big insets are
  selected before deletion, empty scripts vanish, an empty formula left with ←/→ (or Backspace/Delete)
  is removed again, Enter adds rows (an inline formula becomes align),
  Tab moves between cells, LyX's corner markers around every inset on the cursor path, macros with
  arguments are expanded from their definitions with editable argument cells; typing `\` starts a
  command shown red until it names a real command (then green), with LyX's completion in grey — Tab
  completes it; Esc keeps a green command and cancels a red one (LyX cancels both). **The mouse works on LyX's coordinate model** (`editor/lyxmath/geometry.ts`): the
  renderer wraps every cell *and every atom* in `\htmlClass` boxes (MathJax mrows, transparent for
  TeX's spacing; an atom that is one character carries the class itself), so every atom has a box
  and every cell a baseline (a probe in each cell, read in one layout) and a content-tight height —
  MathJax's boxes are exactly as tall and deep as their content, and the glue between two atoms is a
  margin before the second one. On top of that sit ports of `MathData::x2pos` (the nearest boundary, insets kept in
  front), `InsetMathNest::editXY` (nearest cell, down into the inset under the pointer),
  `Cursor::moveToClosestEdge`, `lfunMouseMotion`'s anchor rule (a drag never dives deeper than its
  anchor; an inset off the anchor's chain is taken whole at its closest edge), `normalAnchor` /
  `setCursorSelectionTo` (an anchor inside an inset selects it whole from outside; Shift+click takes
  the clicked inset whole), double click = the cell, triple click = all cells; a drag that leaves the
  formula continues in the text with the formula whole and comes back into it when the pointer
  returns. **Long display formulas break into lines** to fit the text column (MathJax's display line
  breaking, TeX's rules: before relations and binary operators, never inside a script;
  `nodeviews/math.ts breakWidth` gives one-row formulas the column's width less the equation
  number's on both sides, and they break anew when it changes; formulas of several rows stay as
  written). The top cell then has a box per line: a click is resolved on the nearest line, ↑/↓ go
  from line to line before they leave the formula, a selection is painted per line
  (`e2e/mathbreak.spec.ts`); the file keeps the formula as written. At very narrow widths (under
  about 11 em) MathJax's breaker sometimes keeps a long first line when the editor's atom boxes are
  in the formula; that line overflows into the margin like any too-wide formula. The corner markers are drawn as `MathRow::drawMarkers` does (3px hooks one pixel outside
  the inset's box; four corners for fractions, grids and macros) and follow the anchor while the
  mouse selects. Right-click menus on
  formulas, cross-references (go to label, reference format), citations, hyperlinks, child documents,
  insets and tracked changes; `Ctrl/⌘+click` follows a reference or opens a child document; **tabs**
  for open documents (new tabs open right of the current one); the text column is centred and its
  width is a View setting (*View ▸ Text width*, `Ctrl+Alt+±`).
* **The selected symbol's other occurrences** (`editor/plugins/mathoccurrences.ts`, both shells): one
  atom selected in a formula (Shift+arrow, a drag) — or a formula that is one symbol, selected whole —
  gives the same symbol in the document's other formulas a lighter shade of the selection
  (`--math-occ-bg`), as VS Code marks a word's occurrences. The same symbol is core
  `math/mathjax.ts symbolKey`: a letter in its math font (x matches the x of x_i and x², not
  `\mathbf{x}`), a symbol command (`\alpha`), and a symbol with scripts, an accent, a font or a macro by
  the LaTeX it writes (x_i only x_i). Digits and operators are not symbols. The renderer gives every
  atom of an editable formula its key's class (`lm-k-…`), so the highlight is one CSS rule under the
  editor's root (`data-ol-occ`); formulas not upgraded to fields yet light up when they scroll in.
* **Inserting with a selection** (`editor/commands.ts`) never throws the selection away. An inset —
  footnote, note, box, branch, caption, a float — takes the selected text, object or paragraphs in, as
  LyX does (`doInsertInset`: the selection moves into the new inset): a clicked image with *Insert ▸
  Float ▸ Figure* becomes the figure's content (the cursor goes to its caption), *Insert ▸ Caption* on
  a clicked image outside a float makes it a figure with a caption, inside one adds the caption
  paragraph below it (above a table). A new table takes the selection into its first cell. A selected
  object (image, formula, table, inset) is never replaced by a label, reference, formula or other
  inline insertion — that goes right after it; selected table cells keep their content. A selection
  that cannot move in one piece (cells, from inside an inset to outside it) stays, and the inset goes
  after it. Selected text is replaced only by what is typed or pasted over it.
* **A caption is one paragraph** (LyX: `MultiPar false`; also an optional argument and an index
  entry): Enter and Alt+Enter do nothing there and the status bar says why — a paragraph break would
  end the LaTeX argument (`\caption{…}`) and break the build (`editor/commands.ts singleParagraphInset`).
* **LyX's concepts only in Classic.** OverLyX assumes people come from Overleaf or Google Docs, not
  from LyX. The Modern interface names things plainly: paragraph styles (`app/stylenames.ts`:
  *Normal text*, *Bullet list*, *Numbered list*, *Code*, *Section (unnumbered)* … — LyX's name stays
  searchable in the style picker), menu entries (`plain(classic, simple)` in `documentMenus.ts` and
  `editorViewMenu.ts`: *LaTeX code* for TeX code (ERT), *Note* for LyX note, *Include a document* for
  Child document, *Open / close* for Open/close inset, *Nest deeper* for Increase depth …; the
  Classic label stays the entry's `id`, so custom shortcuts, the statistics and Settings' Ctrl+I
  choice keep working), and the toolbar's tooltips (`PLAIN_TITLES` in `toolbars.tsx`). LyX-only
  devices (Branch, Menu separator) are not in Modern's menus. The welcome document, the tour and the
  start page speak of LaTeX; the Classic choice in the welcome card is "for people coming from
  desktop LyX", and Settings ▸ Shortcuts' *Coming from LyX* block is Classic-only.
* **Two interfaces: Classic and Modern** (`app/uimode.ts`, `modern.css`, `app/modernicons.ts`):
  New accounts start in Modern; explicit browser and account choices are remembered. The welcome
  card offers Classic under the optional *Change the interface* disclosure. The tour explains that
  unsupported LaTeX remains editable as code and the PDF shows the final typesetting.
  Classic is LyX's (its toolbar rows, menus and status bar); **Modern** is OverLyX's own quiet look
  (Dieter Rams / Bauhaus): warm paper grey around the work, graphite ink, hairlines, a 4/8 px grid,
  and the wordmark's three colours with one job each — red (LyX's X) for what is on and the one thing
  to press (Share, Present, primary buttons, the current file), blue for selection, focus and links,
  yellow for comments — the same three in the small marks of what a file is (a document a red square,
  slides a yellow triangle, a whiteboard a blue circle); Jost for names and titles, Inter for the
  rest (self-hosted, `src/fonts/ui/`), Lucide line icons (ISC); square keys that look pressed when on,
  recessed fields. The header is one row: the wordmark (Bauhaus look, tilted letters), a **menu
  button** in place of the row of menus (`MenuBar` `menu-main`: one panel, the menu names on the left,
  the items of the one pointed at on the right; ↑↓ / → / ← / Esc; narrow windows drill down as in
  Classic), then the document's name and project (`MenuBar` `title`); one toolbar strip (toolbars.tsx
  `modern`: search the menus, undo / redo / spell checking, paragraph style, font, size, B I U,
  colour | link, comment | cross-reference, citation | picture, figure float, table, inline and
  display formula | footnote, label, TeX code | lists, indent, clear formatting | ⋮ with everything
  else of LyX's rows; what does not fit folds into ⋮ — lists first, then footnote / label / TeX
  code, then link / comment, then cross-reference / citation; formatting and inserts stay —
  `Toolbar` `collapse`, `MODERN_COLLAPSE`; the slide decks' text row has the same insert group in
  the same order), the file tree and the start page with Lucide line icons for what a file or a
  project is (`KIND_ICONS`), the contextual rows (formula, table, review,
  ink) as floating bars — interface only, every function the same. No LyX drawing shows in Modern:
  `MODERN_ICONS` has a line icon under every LyX icon name (`lyxicons.ts`; table borders, alignment,
  math, review, version control — `tests/modern-icons.test.ts`), the deck's and the Layout toolbar's
  hand-drawn ones (`dk-…`, `ol-…`), and the decks' palette items take them too (`decktoolbar.tsx ICON`). The
  choice is offered in the welcome card of a new account (two sketches, `Tour.tsx UiChoice`) — and on
  its own (`InterfacePrompt`) to a new account that arrives with an Overleaf import (it skips the
  welcome card) — in *View ▸ Interface* and *Settings ▸ Appearance*; kept in the account (`users.settings.interface`,
  `POST /api/settings`) and in the browser (`ol.ui`, applied before the first paint). The Classic
  standard row's text menu follows Google Docs' order too: font (default / serif / sans serif /
  monospace — LyX's families — and *The document's fonts…*), size, bold, italic, underline, colour
  (Google's palette, LaTeX's named colours, custom ones remembered), then emphasis, noun and styles.
* **The paragraph style picker** (`StylePicker` in `app/Toolbar.tsx`, both interfaces and VS Code):
  the style at the cursor; a click opens the list with a search field (Google Docs' style menu,
  headings previewed larger). It replaced a native `<select>`, whose type-ahead changed the paragraph
  on the first letter typed and whose arrow keys applied every style stepped over — the rest of the
  word then landed in the document. Now letters filter, the arrows move the highlight, Enter or a
  click applies, Escape gives the keyboard back to where it was.
* **LyX toolbars** (a port of `lib/ui/stdtoolbars.inc`): the *Standard* and *Extra* rows, and the
  contextual *Math*, *Math panels*, *Table* and *Review* rows that appear automatically when the cursor
  is in a formula / a table / a document with tracked changes (or always / never: *View ▸ Toolbars*,
  and the three toggle buttons at the end of the Standard row). The Standard row also has a **text colour**
  palette: LyX's named colours plus a native colour picker (custom colours are written as
  `\textcolor[HTML]{RRGGBB}{…}` and read back from the `HTML`, `rgb`, `RGB` and `gray` models). **In a formula** the same
  palette colours the formula's selection as LyX does (`InsetMathNest::handleFont2`: `{\color{red} …}`, a picked colour
  `{\color[HTML]{RRGGBB} …}`, `MathCursor.setColor`): a selected colour group (or all of its content) changes colour, colours
  inside a new selection give way, *Default colour* removes a group (`{\normalcolor …}` for part of one), and with no selection
  a group opens for what is typed next; the button shows the colour at the cursor (`colorAt`). The palette holds the formula
  (`TextColorPalette` in toolbars.tsx) so the native picker taking the focus does not drop its selection. Named colours are
  drawn with the same `.lyx-color-*` classes as coloured text (dark mode included) — also a whole formula coloured as part of
  a text selection (`applyNodeFont`) — others through MathJax's RGB model (it knows no `HTML` model); the writer requires
  `color` / `xcolor` for them. The math row has LyX's buttons plus a
  **delimiter palette** (pairs × sizes: `\left…\right`, plain, `\big`, `\Big`, `\bigg`, `\Bigg`, incl.
  `| |`, `‖ ‖`, `⟨ ⟩`, `⟪ ⟫`, `⌊ ⌋`, `⌈ ⌉`, `⟦ ⟧`, arrows) and all of LyX's symbol panels (Greek, arrows,
  relations, operators, dots, decorations, big operators, AMS sets, functions, spacings, styles,
  fractions, fonts) rendered with MathJax. `⟪ ⟫` (`\llangle … \rrangle`) are no LaTeX/LyX delimiters:
  the first use adds a small macro to the document preamble (`packages/core/src/math/llangle.ts`) that
  makes the plain, `\left…\right` and `\bigl…\bigr` forms compile with symmetric scaled brackets. The
  table row implements LyX's `tabular-feature` commands (`packages/client/src/editor/tablecommands.ts`).
  **Tables are as wide as LaTeX sets them**: `l` / `c` / `r` columns take their content's width and never
  wrap, a `p{…}` / `m{…}` / `b{…}` column (or a `\multicolumn{n}{p{…}}`) gets its width from the
  table's `<colgroup>` and wraps there (core `schema.ts` `lyxLengthCss`: `cm`/`in`/`pt`…, and
  `30text%` / `0.3\linewidth` of the text column, `--ol-column`), and the `X` columns of a
  `tabularx` (LyX's variable-width columns, `varwidth="true"`) wrap and share equally what the other
  columns leave of the table width — Table width, else `\columnwidth` — as tabularx sets them: the
  schema draws them `calc((width − var(--ol-xrest)) / n)` and `editor/plugins/tabularx.ts` measures
  `--ol-xrest`, the other columns' drawn width. **Wrapping text in a column** is the table toolbar's
  column width palette (also Table settings ▸ This column ▸ Width, Edit ▸ Table, and the right-click
  menu's "Wrap text in this column"): LyX 2.4's three kinds — natural (`l c r`), variable (`X`,
  wraps to fill the table) and fixed (`p{…}`, a width typed as `5cm`, `30%` or `0.4\linewidth`,
  stored as the LyX length) — with `Tabular::setColumnPWidth`'s side effects
  (`tablecommands.ts setColumnWidth`); a multi-column cell takes a width of its own (never `X`).
  **The whole table at once** (Word's AutoFit; the palette's *Whole table* section, Edit ▸ Table ▸
  *Table: …*, the right-click menu's *Column widths*; not in markdown): *Fit to contents* (every
  column natural), *Fit to the page width* (every column `X`) and *Fixed column widths*
  (`tablecommands.ts setTableColumnWidths`, the palette marks how the columns are now, or none when
  they are mixed). Fixed freezes the columns at the widths they are drawn (`editor/tablefit.ts`
  measures a single-column cell of each); a table wider than its line is fitted into it first —
  the narrow columns keep theirs, the wide ones share the rest equally, less 3.5 % of the text width
  per column for the `2\tabcolsep` LaTeX adds — and stored as shares of the text column
  (`23.5col%` → `p{0.235\columnwidth}`), so the PDF holds the same proportions as the editor. Columns
  with a LaTeX spec of their own and multi-column cells' widths are left alone.
  A table typed as a formula (one `matrix` / `smallmatrix` / `array` alone in the formula) cannot
  wrap — LaTeX sets math on one line — so the palette says so there and offers **Convert to table**
  (also the formula's right-click menu and the math toolbar's `m-totable`): `editor/formulatable.ts`
  writes the grid as a tabular (`\text{…}` as text, `\mathbf{\text{…}}` as `\textbf`, other math as
  `$…$`, numbers as text) and reads it back through the pasted-LaTeX parser (`api.parseClip`).
  A **table on a line of its own** — a
  tabular, or a formula that is one `matrix` / `pmatrix` / `array` … (a table typed as
  `$\begin{matrix}…\end{matrix}$`) alone in its paragraph, blanks, labels, a caption, a display formula
  or a figure beside it allowed (`editor/plugins/widetables.ts`) — is centred on the text column; one
  wider than the column spills into both margins by the same amount, as far as the document pane
  reaches on the left (the notes pane left out) — the rule of wide display formulas. A tabular wider
  than the pane even so is drawn smaller to fit it, 16px short of either edge, down to 35 % (17 Oct
  2026: before, it ran off the right edge): `ol-fit`, `--ol-fit` (a `transform: scale`) and the
  negative margins `--ol-fit-dx` / `-dy` that take its box in to the drawn size. Formula tables and
  tables in a slide's or poster's boxes are not shrunk; the PDF is set as LaTeX sets it. A table amid
  text stays in the line; a paragraph set flush left / right keeps its alignment.
  The dotted cell grid (LyX's hint for boundaries without a line) and the boxes of a formula's empty
  cells show only while the cursor is in that table / formula (`editor/plugins/envfocus.ts` marks the
  table with `ol-editing`; the static formula rendering hides its `lm-empty` outlines) — a document
  reads as it prints, the scaffolding appears where one works.
* **Favicon** (`public/icon.svg`): the wordmark's own L, Y and X — Jost Bold outlines, tilted as in
  the wordmark — over an upright O; the X's upper arm passes behind the ring (the ring drawn again over
  it inside a wedge, with a gap in the disc's colour). Everything sits on a disc — paper with a graphite
  ring, or dark with a light ring (`prefers-color-scheme: dark`) — so the ring never melts into a tab
  bar. The artwork lives in the user's project `jan/favicon` (`icon/index.html`, a deck of square
  slides drawn at 10×, slide 2) for tweaking on the canvas; the icon is that slide's SVG with the dark
  scheme's colours added (classes instead of fills).
* **Landing page / sign-in** (`app/Login.tsx` + `app/landing.css`): one Bauhaus look for every visitor,
  whichever interface (Classic / Modern) they use inside — warm paper, graphite ink, hairlines, square
  corners, Jost and Inter; the wordmark's blue / yellow / red only as thin rules (over the sign-in
  card, over the four lines of what it does). A hero: the Bauhaus wordmark, one sentence ("LaTeX
  documents, slides and posters, edited and rendered in the same place."), and the line
  *OverLyX = Overleaf + LyX (+ Google Docs + Google Slides + Inkscape + VS Code + Markdown) − Complexity*
  set as an `align*` block in Jost, the page's title face (operators light and muted); beside it the sign-in card — *Continue with
  Google* is the way in; the username + password form (accounts created by an administrator, e2e) is
  folded away behind a small link while Google sign-in is configured, and is the only form otherwise;
  *Get the VS Code extension* sits right under the Google button with the same weight, linking to the
  newest GitHub release. The Google buttons carry the location hash as `?next=`, so a deep link
  (`#/owner/project/doc.tex`, a share link) is where the sign-in returns to; a share link that did not
  open, or a guest asked to sign in, shows a note above the button (and *Continue as a guest for now*
  to go back). Nothing of LyX's keys on this page (LyX concepts show in the Classic interface only:
  Settings ▸ Shortcuts, see LyX's keys below). Then sections under a heavy rule: *See it in action* — a demo gallery wheel with six
  clips (`public/landing/*.{webm,mp4,jpg}`), real recordings of the editor in the Modern interface
  (WYSIWYG math typing; the raw .tex split; a slide deck edited — a formula in LyX's formula editor
  included — presented with the laser, and a formula on the poster beside it; Inkscape's path tools on
  a slide; two authors live with a margin comment thread; the VS Code extension, its webview in the
  Classic look), each in a light and a dark variant picked by the visitor's theme. One clip shows at
  a time: it plays once when the wheel is scrolled into view, halts on its last frame for a beat, then
  the wheel slides to the next and wraps around; bars under the wheel show the position and jump to a
  clip, and ↻ on the frame replays the one showing. *What it does* — four lines (`FEATURES`: WYSIWYG
  LaTeX, slides and posters, together, your tools; plain statements, no slogans). *Coming from
  Overleaf?* (`OverleafStart.tsx`), and a footer with the GitHub links. Regenerate the recordings with
  `scripts/recording/` (see the comments in `record-demos.spec.ts` — an isolated instance; `-g slides`
  records one clip, `RECORD_PROBE=<dir>` saves a screenshot per step — and `record-vscode.mjs` —
  xvfb); `e2e/landing.spec.ts` covers autoplay, rotation, the dots, replay, the theme swap, the
  wordmark and the Modern menu button.
* **The wordmark** (`app/Logo.tsx`, styles.css `.ol-wordmark`): motion lines, "Over", then LyX's tilted
  blue L / yellow Y / red X. Two looks of the same markup: the Classic interface's chrome italic, and the
  Bauhaus one (`bauhaus` — the landing page — and every wordmark in the Modern interface): no speed
  lines (they were dropped as too much), upright Jost "Over", the letters still tilted; on hover "Over"
  leans forward and the letters tip a little further, on an overshooting ease (off with reduced
  motion). On every page load the first wordmark (the landing page's, or the menu bar's when
  one is signed in already) arrives in that hover pose and relaxes back — the hover's leave
  (`Wordmark arrive`: held 450 ms from when its fonts are in and the page has painted, once per load).
* **PDF viewer and SyncTeX** (`app/PdfViewer.tsx`, pdf.js): the built PDF is shown in its pane
  by our own viewer (zoom, page navigation). **Zoom** (`app/pdfzoom.ts`): *Fit width*,
  *Fit content* and the steps between them, one order for −, + and a mouse wheel's notches with Ctrl/⌘ (deltas of
  lines or ≥ 50 px; no step within 5 % of a fit), and the zoom menu. **Fit content** zooms past the
  margins: every page is cropped (`.pdf-page-box` showing part of its `.pdf-sheet`) to what is painted
  on it — measured by drawing it 400 px tall in idle moments, the pages in reach first, the non-white
  pixels' box plus 6 pt — and the pages are as big as the pane takes them, the typical page's content
  (the median of the pages' fits) spanning the pane's width in a narrow pane, its height in a wide one;
  wider content (a broad table) is shown smaller so all of it shows, less is not blown up; a page not
  measured yet takes the typical crop, and measured pages keep the reader at the same point; in a
  wide pane Fit content is smaller than Fit width (a whole page by its height). (A third fit, *Trim
  margins* — the content as wide as the pane whatever its height, the page scrolled — was added on
  12 Oct 2026 and taken out the same day: the user found it weird.) Of two fits within 7 % of each
  other only one is a level (`fitLevels`: Fit content, then Fit width). The fit
  chosen last is the next viewer's (`ol.pdfFit`). **Pinch zoom**: a trackpad pinch (Ctrl + wheel in
  Chromium and Firefox with small deltas, Safari's gesture events) or two fingers on a touch screen
  (touch events, `.pdf-pages { touch-action: pan-x pan-y }` so the browser zooms nothing itself; their
  middle pans; Safari's gesture events ignored meanwhile) zooms about the pointer, one step
  per frame, and stops at the fits (`Pinch`, on `app/zoomdetent.ts` `DetentPinch`): within 7 % of one
  it snaps on, and it holds there until pinched ×1.2 past Fit width, ×1.45 past Fit content —
  meanwhile the pages give a quarter of the pull and spring back when let go (220 ms after
  the last wheel event, or `gestureend`); let go within 7 % of a fit it settles on it. The drawn pages
  stretch meanwhile and are drawn anew once the pinch settles (160 ms) — a pinch let go where it began
  draws nothing anew. While the zoom changes it is said over the pages (`[data-pdf-zoomhud]`: "Fit
  content · 142 %", "137 %"). A page whose canvas would exceed 2²⁵ pixels (an A0 poster zoomed in — browsers
  draw nothing on far bigger canvases) is drawn coarser, with a sharp detail canvas (`.pdf-detail`)
  over the part in view and half a window around it. A **rebuilt PDF replaces the old one
  without a flicker**: the new document loads while the old pages stay in view (one shared pdf.js
  worker, so no worker start-up per build), each page is rendered off-screen and copied onto its
  canvas in one step, and the view stays on the same page at the same offset into it (not the
  scroll fraction, so pages added above do not move it). **Text**: the pages on or near the screen carry
  pdf.js's text layer (transparent text over the glyphs, `.pdf-text .textLayer`, sized by the sheet's
  `--total-scale-factor` so it follows every zoom and pinch, laid out anew at the scale a zoom settles on;
  released past three screens from the view; a rebuilt PDF's page gets its own once it is drawn): a drag
  selects, Ctrl/⌘+C copies — ligatures as letters, a hyphenated line end as "bench-" and a line break, as
  pdf.js gives them. Every word sits on its glyphs (`app/pdfwords.ts`): pdf.js gives a TeX line as one
  text item, which its layer sets in a fallback font stretched to the line (a word up to ~4.6 px beside its
  place at 200 %); the first drawing of a page records where pdf.js draws each glyph (`fillText` under
  the text transform, the advance measured at 1000 px), and each item's span is replaced by a span per
  word and per space between, each at its own left and stretched to its own width — the item's words found
  among its glyphs one to one, or at the largest gaps where a ligature is one glyph. A word's box then
  matches the PDF's word box within 0.15 px at every zoom; items drawn otherwise (Type 3 fonts, rotated
  text) keep pdf.js's span. A double-click stays inverse search (no word is selected), the links lie
  above the text, and there is no text layer where the only pointer is a finger. **Find in the PDF**
  (`app/pdffind.ts`): Ctrl/⌘+F once the PDF was pressed on (with the keyboard in an editor it stays the
  editor's find), or the toolbar's *Find*, opens a find row under the PDF's toolbar; every page's text comes
  from pdf.js page by page (kept for the PDF shown) and is searched as a reader reads it — ligatures as
  letters, a line break and white space as one space, a word hyphenated at a line end joined, case folded;
  the matches on pages that have a text layer are marked (their boxes measured on the layer's spans), the
  current one stronger; "3 of 17", Enter / Shift+Enter step and scroll to the match, Esc closes and gives
  the keyboard back. A forward search's
  place is shown once — a rebuilt PDF keeps the reader's place, it does not scroll back to it.
  A project's `.pdf` files open in a tab of their own from the file browser (ids
  `pdf:<project>/<file>`). In VS Code, `.pdf` files open in the **OverLyX PDF Viewer** custom editor
  (`host/pdfEditor.ts`): the same `PdfViewer`, with page navigation, fits, zoom and smart dark
  pages. VS Code serves the file through its resource loader, including in remote workspaces;
  changes on disk refresh it in place. *Refresh* reloads it manually and *Save a copy…* uses
  VS Code's file dialog. It is also available through *Open With…* and the file context menu.
  latexmk runs with `-synctex=1`; *Navigate ▸
  Sync to PDF* (`Ctrl+Alt+J`, the panel's ⇄ Sync button) finds the cursor's line in the LaTeX as
  built (`app/sourcelocate.ts`) and asks `synctex view` (server, `export.ts`) where it is — the
  viewer scrolls there and flashes the box; a double-click on the PDF asks `synctex edit` for the
  source line and puts the cursor into the paragraph or formula with those words (inverse search).
  Both work across the files of a build: a place in a chapter `\input` by the master opens that
  chapter at its line (`synctex edit` answers the file as built and the project document it is,
  `doc`); a master's build is recorded for each of its chapters too, with the chapter's own copy in
  the build directory as its LaTeX, so a chapter's tab shows the PDF, maps its own lines (forward and
  inverse search, error lines) and asks `synctex view` about its own file. An error in a chapter, in
  the log's list, opens the chapter at the line (`?line=`).
  **Pages** (*View ▸ Pages (breaks as in the PDF)*, web client, .tex and markdown; 17 Oct 2026; off by default, remembered per document in `ol.pages:<doc>`): the
  document on the last build's pages, like Google Docs' print layout but with TeX deciding. The
  server reads the build's `.synctex.gz` and the PDF's words (`pdftotext -bbox`, sandboxed) once
  per PDF (`synctexPages`, `GET /api/docs/*/synctex/pages`, core `pagebreaks.ts`). That gives each
  page's text block, paper, running head and foot, and where the page begins: the paragraph's
  source line, how many of its lines came earlier, and the words of the page's first line. A float
  moved to the top of a page is not where the page begins. The client
  (`editor/plugins/pages.ts`, in the shared assembly; the shell supplies the data through
  `setPageBreaks`) finds those words in the paragraphs as inverse search does. It places a widget
  there, inside the paragraph when the page splits it, that holds the room for the foot, the gap
  and the next head. The sheets are painted on the editor host behind the text. The column takes
  the PDF's line width and baseline distance. A page holding less in the editor than in the PDF is
  filled out to its text height, and one holding more grows. Breaks after the first edit since the
  build fade ("may move") until the next build places them again. While the view is on, the PDF is
  rebuilt automatically as if its pane were shown, and the status bar shows the cursor's page,
  "page 3 of 8". Line breaks inside a paragraph stay the browser's; the PDF is the exact view.
  A document of two (or more) columns (`twocolumn`) is shown as its columns one after another.
  Each is a strip at the PDF's column width, breaking where TeX ends the column ("Page 1 ·
  column 2"), because the editor writes in one column and cannot stand two side by side. The
  parser tells columns from lines of a column's width standing side by side in the text block;
  a figure* or title as wide as the block counts with the first column. The line width is
  measured on lines from the text's left edge (list items stand indented), and the leading leaves
  out float lines (a long caption in \footnotesize). A float that TeX set on another page or
  column than the one the editor shows it in shows only its first lines and "TeX set it at the
  top of page 2, across the columns" (`PageFloat`, matched to the Float insets in order, or by
  caption); with the cursor in it, it shows whole. Margins cannot be dragged on column strips,
  but the line spacing can.
  The sheet is centred and the column sits on it where the PDF's margins put it. In a pane narrower
  than the paper, the page scrolls sideways (the host is at least the paper wide), centred on the
  column; squeezed, the column could not sit at its margins, and one margin's drag moved the other. Hold Ctrl (⌘)
  a moment (alone: Ctrl+S etc. do not flash it), and dashed guides appear on each sheet's text
  block edges, with a grip in the left margin beside the line under the pointer (`PagesUi`). Drag
  a guide to set that margin (whole millimetres) or the grip to set the line spacing (hundredths,
  caught at 1, 1.15, 1.25, 1.5 and 2). The editor shows the result as you drag, and Esc cancels.
  Let go, and the shell (`setPagesHost`, App.tsx) writes it into the document. A .tex document
  gets `use_geometry` and the four margins, and `\spacing other …`: LyX's header keys, written
  into the managed block. A markdown document gets front matter `geometry` (its other options
  kept) and `linestretch`. The shell then builds the PDF, and the breaks show "may move" until
  that build places them. A `\geometry` or `\linespread` of the document's own LaTeX after the
  managed block still wins in the PDF; the next build shows that.
  A paragraph's LaTeX line is read past `\olfont{Family}`, `\textcolor{…}`, `\href{url}` and the
  like (sourcelocate.ts `plainWords`; a document in a font by name has every paragraph wrapped in
  `\olfont`). When the source line still points elsewhere, the page's first words are looked for
  in the paragraphs after the previous break.
  *Document ▸ Start Appendix Here* marks the cursor's paragraph as the start of the appendix
  (LyX's `\start_of_appendix`, written as `\appendix`).
  **Dark pages** (`app/pdfdark.ts`, like PDF Expert's night mode): in the dark theme the pages are
  light on dark — the paper in the editor's page colour (`--page-bg`), the ink in its text tone
  (`--editor-fg`, so the sepia / grey tones apply), colours with their hue kept (inversion + a 180°
  hue rotation) — and the graphics are smart-inverted like the editor's figures
  (`editor/figureinvert.ts`: line art on white is inverted, a photograph is not). Each included figure
  (a form XObject — what `\includegraphics` of a PDF becomes; `formRects` walks the operator list for
  its box, through the transforms and transparency groups) is judged as a whole: a plot or diagram on
  white turns light-on-dark with everything in it, its heat maps and colour bars too (no patchwork of
  dark and light panels in one figure), except the photographs placed in it (grainy raster images,
  `texture` ≥ 0.25 — heat maps and charts are flat between their edges); a photo-like figure keeps its
  colours. A raster image outside any figure (a PNG or JPEG included by itself; pdf.js reports where
  it drew each, `recordImages`) is judged by itself. What keeps its colours is copied back from the
  unfiltered rendering; with *Invert figures* off every graphic keeps its colours. The classifier
  samples a picture without smoothing (fine black lines stay black) and takes a two-tone picture —
  dense black marks on white, a spike raster — as line art however dark it is. The colours are baked into the canvas when a
  page is drawn (an SVG filter through the canvas's `filter`, pixel by pixel where a browser lacks it —
  Safari); a CSS filter on the canvases cost a re-filter on every frame and halved the frame rate
  while scrolling. The ◐ button in the PDF toolbar (dark theme only) switches smart invert
  (below) — for documents and PDFs, not the PDF alone; the VS Code PDF panel follows VS Code's dark themes the
  same way. `e2e/darkpdf.spec.ts` reads the canvas pixels back.
* **Smart invert** (`app/darkpages.ts`; the theme switch's menu): in the dark theme the content
  of a page is shown light on dark, colours keeping their hue. Two switches, by what a page is for:
  what is read — documents and PDFs, pref `darkPages`, on by default — and what is laid out to be
  looked at — slides, posters, web pages, layout documents' pages, pref `darkLayouts`, **off by
  default** since 5 Dec 2026 (the owner: "it can be irritating to the user if their slides start
  looking different suddenly" — a design is made of its colours, and with the theme following the
  system it changed with the hour; until then one switch did both, on by default. A browser that
  had the slides' pre-October switch on keeps them inverted). Documents (.tex, .md): the theme's tokens
  make the page dark; off, `.editor-page` gets the light theme's colour tokens — and so does the
  `.editor-scroll` around it, ruler included: a table or formula spilling out of the sheet into the
  pane, or Modern's sheet narrower than a wide pane, stood on the dark canvas (dark words on dark,
  the white "page" ending short of the window) — (styles.css and
  modern.css list them beside `:root` / `html[data-ui="modern"]`; the font and zoom tokens live in
  blocks of their own so the page keeps them) — white paper inside the dark interface, like Word's
  page colour switch; the few literal dark-theme colours inside the page (LyX text colours, note
  labels, frame titles, authors' change colours in shellutil.tsx) apply only with
  `html[data-dark-pages]`. PDFs: the dark pages above. HTML slides and posters (`darkLayouts`,
  `useDarkLayoutsState` in the deck editor, whose ◐ beside the zoom switches it): the deck runtime
  (`deliverable/runtime/darkpages.ts`, `{ol:'dark', invert, figures}` to the canvas and rail frames,
  never the presentation) inverts each slide with `invert(1) hue-rotate(180deg)` and videos,
  canvases, frames, background pictures and SVG images back; a web page (no slides) is inverted at
  its root, its background with it, the runtime's overlay inverted back, and gets no dark desk (that
  was its own background: black words on dark grey). Layout documents' pages and their thumbnails:
  styles.css (`html[data-dark-layouts]`), `.ol-present-stage` excluded. The canvas around slides and layout pages is dark grey
  (`DARK_DESK`) in the dark theme unless a canvas colour was chosen (*Canvas colour ▸ Automatic*).
  **Figures too** (`invertFigures`): every `<img>` is judged by its pixels with the editor's
  classifier (`editor/figureinvert.ts`) — line art goes light on dark with its page, a photograph
  keeps its colours: editor figures (`smart-invert`), PDF graphics (pdfdark.ts), slide pictures
  (`data-ol-lineart`, a runtime attribute never written to the text; the opaque-origin frame loads
  the picture once more with CORS to read it), layout images (`ol-lineart`, layout/nodeviews.ts);
  off, every picture keeps its colours. theme.ts mirrors the prefs on <html> (`data-dark-pages`,
  `data-dark-layouts`, `data-invert-figures`); `darkPdf` / `invertSlides` from before are carried over
  once (a PDF set to its own colours keeps documents and PDFs in their own colours; slides switched
  on stay on). Switched by the theme switch's menu, *View ▸
  Dark theme*, *Settings ▸ Appearance*, the ◐ in the PDF toolbar and beside a deck's zoom, and the
  canvas's right-click menu. VS Code: each webview keeps its own storage, so the theme and these
  choices go through the host (`host/appearance.ts`, global state) to the other editors, PDF panels
  and slide editors (`webview/appearance.ts`); a PDF panel or slide editor follows the editor's
  Light / Dark too. `tests/darkpages.test.ts`, `e2e/smartinvert.spec.ts`, `e2e/deck-dark.spec.ts`,
  `e2e/darkpdf.spec.ts`, the GUI test's step 6b.
* **Panes: WYSIWYM · TeX · PDF** (web client, `app/panes.ts`, `app/PaneSwitch.tsx`): the writing
  area shows the rendered document, its LaTeX source and the PDF side by side — any one, two or all
  three, in any order (Overleaf's split view with a third pane). The switch in the middle of the menu
  bar has a chip per pane, standing in the panes' order: a click shows or hides one (the last one
  stays), a double-click shows it alone, dragging a chip sideways moves its pane; ▾ lists the useful
  arrangements in words (*Document only*, *Document and PDF*, … — `ARRANGEMENTS`; picking one keeps
  the order of the panes already shown), plus *Swap sides* and *Equal widths* (it drew all fifteen
  orders as little tiles, which newcomers could not read). When the PDF appears beside the document
  and the document pane would get narrower than 600 px (`READABLE_DOC`, App.tsx), the side panels
  fold away — the right one first — and come back when the PDF is hidden, unless one was opened again
  by hand meanwhile (on a 1280 px laptop the writing had shrunk to ~340 px). The dividers between panes are
  dragged; order, visibility and widths are kept per browser (`ol.panes`). A pane's width is its
  weight as `flex-grow`, scaled over the panes on screen to add up to their number (`paneGrow`):
  flexbox shares out only part of the row when the factors add up to less than 1, which left a blank
  column after the PDF was closed beside a narrowed document. The panes stay mounted in
  one DOM order and are placed with CSS `order`, so rearranging never reloads the editor or the PDF;
  the PDF pane is mounted the first time it is shown and kept. On a phone-width screen one pane at a
  time (the switch works like tabs), and whatever shows a pane — the PDF button, Ctrl+R, the right rail,
  the status bar's PDF chip — shows it alone (panes.ts `showPaneIn` / `flipPaneIn`; added beside the
  document, the PDF stayed behind it). A failed build's errors head the PDF pane's log as a list
  (core `texLogErrors`, which also words the errors agents and git get, export.ts `buildErrors`); one
  in the document's own .tex goes to its line when clicked, by inverse search's mapping. The PDF used to be a tab of the right sidebar; that sidebar now
  has *PDF* and *Source* switches beside Comments / Versions / Agent (a stored PDF tab becomes the
  PDF pane once). The VS Code extension has a WYSIWYG / TeX / Split / PDF switch. PDF shows the
  compiled document inside the same editor; *Open beside* opens a separate VS Code PDF panel.
* **The raw view** — *View ▸ LaTeX source beside the document* (or the TeX chip) opens
  `raw:<document>`: the same editor instance with its LaTeX source in the TeX pane (`app/SourcePane.tsx`;
  the hash asks for the pane, and switching it off drops the prefix, so Back undoes it). The server sends the source with a **source map** (`GET /tex?map=1`: the character
  range every top-level paragraph was written to, recorded by the writer — core `WriteTexResult.spans`,
  `latex/body.ts texOnePar`), and `app/sourcemap.ts` builds the mirroring on it: the two **scroll
  together** (the paragraph at the top of one view, and how far it is scrolled into, sets the other; a
  scroll a pane caused itself is recognised by its exact target and not answered), and **cursor and
  selection are mirrored both ways**: the document's selection is a thin bar (its head) and a tint (the
  range, a third `pre` layer) in the coloured source — the textarea's own selection is put there too
  while nobody types in it — and a click, arrow key or drag in the source puts the document's selection
  at those words (drawn as a blinking *mirror caret* / tint, `editor/plugins/mirrorcaret.ts`, while the
  editor has no focus). The words around the cursor are matched (`app/sourcelocate.ts`) *within the
  paragraph's own range only*, so repeated phrases cannot mislead; the pane with the keyboard leads.
  Edits in the source are applied to the document as one types — parsed on the server and merged as a
  diff — a moment after the last keystroke, held back while the LaTeX is structurally unsound: a
  linter (core `tex/lint.ts lintTex`) finds the brace, `\begin`/`\end`, `$` or `\[ \]` without a
  partner and names its line, with `%` comments, `\verb`, URL arguments and verbatim-like environments
  blanked first (`maskOpaque`, also behind the health check's brace count) so a `%` in a URL is no
  false alarm; `checkTexHealth` adds the document boundaries, fragment-aware for child documents. The
  pane's foot lists the problems, each with *go to line*; after an apply it lists what the parser kept
  as raw LaTeX (an unknown environment, with its line: `parseTex` warnings). `Ctrl+Enter` applies at once; the spans are carried through the edits typed so the mirroring keeps
  working meanwhile, and the source is regenerated from the document when the pane loses the focus,
  with the caret and the scroll position kept (mapped through the change; `Ctrl+Alt+S` toggles the pane).
  The menubar's right side names the project.
* **Section folding**, Google-Docs style (`editor/plugins/fold.ts`, both shells): an arrow left of a
  heading (Part … Subparagraph, numbered or not; shown on hover, always while folded) folds away
  everything up to the next heading of the same or a higher level. A right-click on the arrow, the
  text's right-click menu (*Sections*) and the View menu fold or expand this section, every heading
  of its level (*Fold all at this level* — all subsections, say — and *Expand all at this level*),
  or all of them (*Fold all sections / Expand all sections*). Folding is a way of looking, never a change: no step touches the document, and
  whatever puts the cursor into folded text — find, the outline, a label jump, Back — unfolds that
  section (a selection reaching into a fold from visible text, Select All, does not); ↑ / ↓ beside a
  fold skip it. **The folds are the user's**: kept with the account per document (`user_doc_state`,
  `GET/PUT /api/docs/<id>/folds`, by heading layout + text + which of the equal headings; viewers
  keep theirs too), so every browser and device shows them, other people see their own; the browser
  keeps a copy per user (`ol.fold:<user>:<doc>`) for offline use and a quick start, the newer of the
  two wins when a document opens, a change goes up half a second later (a keepalive request when the
  tab closes). A guest who signs in keeps theirs; they go with a deleted project. The VS Code
  extension keeps them in the webview. **Nothing jumps**: a fold holds the clicked heading (or, from
  the View menu, the first block in view that stays visible) at the same place on screen — the
  browser's own scroll anchoring is off for that moment, and a fold near the end gives the page a
  blank end so the heading can stay (recomputed on the next fold change). Closing a menu gives the
  focus back without scrolling to a cursor that is off screen. The folded headings are positions mapped through every transaction, a collaborator's
  change included (it arrives as steps at the places it changed); where one replaced a heading's
  range, the heading is found again by node identity (unchanged paragraphs keep their node objects)
  or by layout and text.
* **Bullets are drawn, not set** (21 Dec 2026): an itemize item's • is a disc (styles.css, a radial
  gradient on an inline `::before` with no advance) as large as the font's own bullet — measured by
  drawing the glyph once per font and size (`plugins/bullets.ts`; measureText's bounding box is the
  control box in Chromium and the advance in WebKitGTK) and given as `--ol-bullet` to the editor and
  to insets with bullets of their own — centred on the first line's x-height (`vertical-align:
  middle`, so a tall formula in that line takes it along) with its centre on a pixel corner. The
  glyph, a few pixels across, was hinted and LCD-filtered up to 11 % wider than tall and sat
  0.5–1.6 px (Anodyne, CMU's −0.2–0.8 px) above the middle of the lower-case letters on Linux
  (VS Code, Chromium); the disc measures 1.000 at 1× and 2× in Chromium and WebKit, within half a
  device pixel of the middle. The fourth level's · is a disc too (`--ol-dot`); the – and ∗ between stay
  glyphs, moved to the same height by a measured offset (`--ol-dash-dy`, `--ol-ast-dy`); numbers sit on
  the text's baseline. A glyph marker is placed at the top of the item's first line, so an item with an
  inline formula or inset, which can make that line taller, has it as an inline box on the line's
  baseline instead (it stood up to 12 px too high). Table cells, decks and layout boxes keep the glyphs.
* **List items fold their sub-items** the same way (same plugin, Workflowy style): an item with
  sub-items — the deeper paragraphs right after it (nested items, and text, formulas and figures
  nested in the item) — gets an arrow just left of its bullet (left of the label box for numbers and
  labels: they can be wide), on hover and always while folded; items without sub-items have none.
  The arrow's right-click menu, the text's right-click menu (*List items*) and the View menu fold or
  show this item's sub-items, or all list items (outer and inner: showing an outer item finds its
  inner ones still folded); *Fold / Expand all sections* leave list items alone. **Enter at the end
  of a folded item** starts the next item after its hidden sub-items (splitting the item would hand
  them to the new, empty one; tracked like any paragraph break). An item whose sub-items are deleted
  or outdented is no longer folded, so a later item indented under it never vanishes. Saved with the
  section folds (layout + text, at most the 1000 characters the server keeps). Slide thumbnails
  (`beamerslides.ts` `clean`) drop the fold classes: a slide shows all of its text.
* **List items move by drag and drop**, with their sub-items (`plugins/listdrag.ts`, pure logic in
  `editor/listmove.ts`; Notion / Google Docs / Workflowy): a ⠿ grip left of the bullet (left of the
  fold arrow) shows while the pointer is over the item — and, after a finger or a pen put the caret
  into an item, beside that item (no hover there). Dragging it shows a line where the item lands; how
  far right of the press the pointer is sets the depth, within what the place allows (no deeper than
  the paragraph before allows — LyX's getMaxDepthAfter —, no shallower than the paragraph after, which
  would otherwise become the moved item's sub-item). The item stays in its container (document, inset,
  cell, layout box); dropped among items of another list type it takes theirs (bullets ↔ numbers only;
  never at its own place). Esc cancels, the view scrolls near its edges, a collaborator's change during
  the drag finds the item again by node identity. One transaction: one undo step; with change tracking
  on it is a tracked deletion + insertion (as LyX records a move); dropped at its own place with another
  depth it is a depth change only (untracked, like Tab). A click on the grip (mouse) selects the item and
  its sub-items. **Alt+↑ / Alt+↓** (LyX M-Up "outline-up; paragraph-move-up") move a list item with its
  sub-items past its sibling (the first sub-item goes above its item, the last one below the next
  paragraph — Workflowy), else the paragraph alone. Markdown lists too. Slides: see the deck canvas.
* **Dashes**: Alt+- types an em dash (—), Alt+Shift+- an en dash (–) — the characters themselves,
  written as `---` / `--` (on a Mac ⌥⇧- stays the system's em dash). The hyphenation point `\-`
  that Alt+- used to insert is in *Insert ▸ Special Character*.
* **Command palette** (`app/MenuBar.tsx`): `Ctrl+Shift+P` (`⇧⌘P` on a Mac; `F1` as well) or the
  *Help* menu opens a search over every menu item and the shortcut table — results show the menu
  path and the shortcut, ↑/↓ + Enter runs one, Escape returns the keyboard to the text. The ✎ next
  to a result records a new shortcut for that command (Backspace: none, ↺: default); a key another
  command uses asks first and then moves over. User shortcuts live in `localStorage.ol.keys`
  (`app/keybindings.ts`): a global listener runs them and swallows the default keys of rebound
  commands, so the editor's built-in bindings never fire for them. Shortcuts are written once in LyX
  style (`Ctrl+Alt+O`) and rendered per platform (`⌥⌘O` on a Mac; `app/shortcuts.ts`). LyX's
  `Ctrl+Shift+P` (typewriter) gave way to the palette; give it a key there if you want one.
* **LyX's keys, and your own from LyX** (`app/lyxbind.ts`): the defaults are LyX's (cua.bind +
  menus.bind + math.bind; `tests/lyxbind.test.ts` checks every key cua.bind gives a command here
  against its default — the deliberate exceptions: Ctrl+I italic, Ctrl+Shift+P the palette, Alt+-
  an em dash, LyX's second keys). *Settings ▸ Shortcuts* has a *Coming from LyX* block in the
  Classic interface only: **Ctrl+I** italic (the default, as in other editors) or LyX's meaning,
  open / close the inset at the cursor (`ctrlIPlan`: Ctrl+I to *Edit ▸ Open/close inset*, none to
  *Italic*; the toolbar's tooltip and the right-click menu show the key in force), and a LyX `.bind`
  file (`bind/user.bind` of the LyX user directory, or any other), kept in the browser until a
  document's menus are there (`MenuBar`): each `\bind "key" "function"` whose LyX function has a
  command here becomes its shortcut (`\unbind` takes the default away; keys LyX binds anyway are
  skipped; a file giving Ctrl+I to inset-toggle — cua.bind does — takes it from italic as the choice
  would), and a dialog says what was left out — two-key chords, plain editing keys, functions without
  a command. *Back to the default keys* clears them all.
* **Shortcut tips** (`shortcuttips.ts`): an action that has a shortcut but is taken with the mouse —
  a toolbar button (the shortcut at the end of its tooltip), a menu entry, a palette result, the
  right-click menu — shows a small tip with the shortcut, below the button or where the entry was,
  from the third time on and five times per shortcut (counted per shortcut, so toolbar and menu add
  up; `localStorage.ol.shortcutTips`). Pressing the shortcut once ends its tips; the tip never takes
  the focus, lets clicks on its text through and closes after 5 s. *Don't show again* switches them
  all off (pref `shortcutTips`: *Tools ▸ Shortcut tips after mouse actions*, *Settings ▸ Keyboard*,
  which can also start the counts over). Web client and VS Code extension alike.
* **Text-file tabs and the source pane** (`app/TextEditor.tsx`, `app/SourcePane.tsx`, shared logic
  in `app/codearea.ts`): a textarea under a coloured copy of the text (`app/texhighlight.ts`) with
  VS Code habits — own undo / redo (`Ctrl+Z`, `Ctrl+Shift+Z` / `Ctrl+Y`; the browser's breaks as soon
  as a script sets the textarea's value), the bracket pair at the cursor marked (and, when the
  cursor is not next to one, the enclosing pair underlined; `\{` only matches `\}`; comments are
  skipped), bracket pair colours by nesting depth, the current line marked, auto-closing `{ [ ( $`
  (only before whitespace / a closer / the end; typing the closer steps over it; Backspace inside an
  empty pair removes both; a selection gets wrapped), Enter keeps the indentation, opens `{}` over
  three lines and completes a `\begin{env}` line with its `\end{env}` when it is not closed yet,
  Tab / Shift+Tab and `Ctrl+]` / `Ctrl+[` indent the selected lines, `Ctrl+/` toggles `%` comments,
  `Alt+↑/↓` move lines (`Shift+Alt+↑/↓` copy them), `Ctrl+Shift+K` deletes them, Home goes to the
  first non-blank character first.
* **Back / Forward** (`app/navhistory.ts`): `Ctrl+Alt+←` / `Ctrl+Alt+→` (`⌥⌘←` / `⌥⌘→` on a Mac;
  *Navigate* menu) walk a VS Code-style history of the places the cursor has been — across the tabs
  of the workspace. Jumps make entries (following a cross-reference with Ctrl+click or the context
  menu, the outline, a presence avatar, *Go to label*, a far click or find hit, opening another
  tab); typing and stepping through the text only update the current entry, so Back lands where
  one was before the jump and Forward where one was at its target. Places are stored like the cursor
  memory (offset + the text before the cursor) and found again after edits; an entry in a closed
  tab reopens it. The stack survives a reload (`sessionStorage.ol.nav`). Both keys can be rebound
  from the command palette (e.g. to `Control+-` / `Control+Shift+-`, VS Code's Mac defaults, should
  the browser claim ⌥⌘←/→).
  After a click-jump (⌘/Ctrl+click on a cross-reference, a link to a project file or a child document;
  *Go to label* in the context menu) the status bar shows **↩ Back** beside the page count
  (`app/jumpback.ts`, `JumpBackChip`; in VS Code, where every file has an editor of its own, the file jumped to shows it — `openDoc.jump` → `navigate.back` → `jumpBack`): it puts the place clicked back where it
  stood on the screen and marks it. It fades out when used (jumps in a row step back one by one), when
  the place comes into view again or Back returned to it, and after 90 s without scrolling or typing;
  a jump that stays on the screen shows none. Hovering a reference says "⌘+click to go to Figure 1"
  (`editor/jumphint.ts` draws it from the element's `title`: browser tooltips come late, in VS Code's webviews often not at all).
  Above those words the hint shows what the reference points at (`editor/refpreview.ts`): the formula with its
  number, the figure or table with its caption, the whole theorem, the heading and how its section begins, the
  list item, the footnote — a copy of the editor's own rendering, display formulas set anew for the card's width.
  A label of another file is shown from its editor when that is open (a child shown in its master), else as
  the words the metadata has of it.
* **Links to a line, in VS Code** (`packages/vscode/src/host/lineLinks.ts`): `main.tex:42` in Claude Code's
  panel or a terminal opens the OverLyX editor at that line, its paragraph marked, where OverLyX is the file's
  editor (associated, or open in it). VS Code gives custom editors no line (`customTextEditorNavigation` is a proposed
  API) and Claude Code calls `showTextDocument`, always the text editor: a text tab just opened whose selection
  a program sets is replaced. A text tab that was there before and is brought to the front by the link stays, behind the OverLyX editor. "Open as LaTeX Source" (while its tab is open), a text editor already in front and preamble lines stay text. Setting `overlyx.lineLinks`.
* **Outline operations** (`editor/outline.ts`, buttons ▲ ▼ ◀ ▶ on the hovered / active outline
  row, also *Edit ▸ Paragraph ▸ Move section up/down, Promote, Demote*): LyX's outline-up/down/in/out —
  a section (its heading up to the next heading of the same or a higher level) swaps places with
  its previous / next sibling, never leaving its parent; promote / demote change the level of its
  heading and of every sub-heading in it by one step of the class's ladder (an article has no
  Chapter, so Section promotes to Part).
* **Contextual toolbars at any edge** (`app/ctxdock.tsx`, both shells): the Math, Panels,
  Table, Review and Draw bars sit at the bottom by default. Drag one by its name and it follows
  the pointer; the nearest edge of the document area lights up, and the bar snaps there when let
  go (top, bottom, left or right, standing upright at the sides). A right-click on a bar names the
  four places too. Kept per bar in `localStorage.ol.ctxDock`.
* **Notes & comments in the margin** (*View* menu / toolbar): the document pane splits like VS
  Code's side-by-side editor groups (`app/notespane.tsx`): the text on the left, a tinted notes &
  comments pane on the right, and between them a sash that looks like the WYSIWYG / TeX / PDF pane
  dividers. It runs from the ruler down the page. Drag it (on the page or on the ruler) to move the
  split; the arrow keys step it when it has the focus, and a double-click resets it. The notes pane
  is a share of the document pane (`localStorage.ol.notesShare`, 15–60 %, 30 % by default), so it
  grows and shrinks with the window, the file tree and the PDF pane. It is never narrower than
  200px, and the text part keeps 360px. Each shell sets the pane's width as `--notes-col` on
  `.editor-scroll`; the page's padding and tint, the ruler and the cards all read it. The text column
  keeps its own width (ruler handles, *View ▸ Text width*) and is centred in the text part, so the
  page margin and the split are separate settings. The cards fill the pane (up to 560px), stacked
  without overlap and anchored by small coloured dots in the text (`editor/plugins/margin.ts`). A
  folded note is a card with its label and a one-line excerpt; its label unfolds it (and the cards
  below move down). The pane folds away like a VS Code side panel (17 Oct 2026): the » at the top of
  its sash (sticky as the page scrolls), or the sash dragged nearly shut, turns margin mode off and
  leaves a *Notes* tab on the document pane's right edge that brings it back (`useNotesFold`,
  `NotesUnfoldTab`, `localStorage.ol.notesFolded`; the View menu's switch clears it). The − / +
  buttons on the ruler over the notes pane make the text of notes and
  comments smaller / larger (`localStorage.ol.noteScale`, 60–130 % of the document text, 90 % by
  default; double-click the label to reset; inline notes follow the same setting). Layout pages
  (slides, posters) have no notes pane: there the cards sit just right of the page. Notes and
  comments are set in the interface's sans-serif.
* **Margin ink** (the pen button in the toolbar; `editor/plugins/ink.ts`, `core/ink.ts`): Goodnotes-style
  drawing in the space left and right of the text — the page grows wide gutters to pan into and snaps
  back to centre; a touch screen always opens documents out of it (27 Dec 2026; tablets used to come
  up drawing), a computer as it was left (`localStorage.ol.ink`). Strokes
  and pasted images are anchored to the paragraph beside them (an invisible `\olsketch{figures/ink-….svg}`
  in the .tex, the drawing in a sidecar SVG the server writes; nothing shows in the PDF) and move with
  the text; the text column still fits the pane, so a narrow one (the PDF beside the text on a
  tablet) reflows the text instead of cutting it off at both sides. The bottom *Draw* row has a pen and a highlighter (each with its own colour and width),
  an eraser (whole strokes, also the pen's eraser end), a lasso (closes itself, selects whatever it
  touches; drag to move, corner handles to resize, Delete) and a **laser pointer**: a glowing trace
  over the text or the margins that stays while the pen is down and fades when it lifts — never
  saved, streamed to everyone in the document (in the pointer's presence colour, with their name).
  The colour swatches and width dots are **presets** as in Goodnotes: one click selects, a click on
  the selected one opens a picker (a colour grid / a slider with a preview) that replaces it. Nib
  widths are **millimetres on the page** (the ruler's 96 dpi: 1 mm = 3.78 px at 100 %; pen 0.1–3 mm,
  highlighter 1–10 mm; the strokes themselves stay in px in the SVGs); the pen case is per browser
  (`localStorage.ol.inkPensMm`, an older px case migrates) and shared with the whiteboards. Clicking the
  margin canvas takes the caret out of the text, so `Ctrl+V` then puts an image into the margin
  instead of a LaTeX figure.
* **Whiteboards** (`.board` files, *File ▸ New whiteboard…* or *+ File* with a `.board` name; `app/BoardEditor.tsx`,
  server `BoardDoc` in `docs.ts`): a Miro-style infinite canvas with the same pens, lasso and laser,
  images (paste / drop / upload, move and resize) and sticky notes, live-collaborative through the
  same websocket layer; saved as one JSON object per line, so git diffs stay readable. GoodNotes'
  *draw with a finger* (the ☝ button, `ol.fingerDraw`): off, a finger pans and only a pen or the mouse
  draws; on by default on touch screens until the first pen stroke (then the pen draws and the
  finger pans, as with an Apple Pencil), two fingers always pan and zoom.
  **Working together** (17 Nov 2026; `app/BoardPresence.tsx`, `app/boardview.ts`): the others' faces
  sit in the board's top right corner — a tap offers *Go to* (their view fitted into yours, their
  pointer in it; `camForPeer`) and *Follow* (your view moves with theirs, their colour round it, until
  you pan, zoom or draw). Someone out of sight gets a marker at your view's edge pointing their way;
  a tap flies there. Each client's awareness carries `boardCursor` (cleared when a mouse leaves the
  board), `boardView` (what its screen shows, ≤ 10/s), `boardSel` and `boardEdit`: the others'
  selections show in their colours with their names, a note someone writes in says so and the others
  cannot open it meanwhile (whole-object last-writer-wins would overwrite), and its text reaches them
  as it is typed (written ≤ 4/s). The minimap outlines the others' views. Double-click (mouse) or
  double-tap (finger) opens a note — the board holds the pointer (capture), so the hit test is by
  `elementsFromPoint`; double-click had never reached the note before.
  **Tablets**: two fingers pan *and* zoom about their middle (`deliverable/gestures.ts` pinchLock, as on
  slides; before, two fingers only zoomed), two fingers tapped undo, three tapped undo and swiped
  left/right undo/redo; a finger landing while the pen is down is the resting hand and is ignored;
  Undo/Redo buttons lead the tool bar. **Full screen** (the ⛶ in the zoom group; `html.ol-board-full`
  hides the app's bars, files and panes, `app/fullscreen.ts` asks the browser's own where it has one,
  shared with decks): a finger's tap on an empty place hides the board's bars and brings them back;
  Esc or the button leaves (on a computer leaving the browser's full screen leaves it too).
  **Settings** (the tool bar's sliders button, `app/BoardSettings.tsx`; prefs `boardGrid` none / dots /
  squares / lines, `boardGridSize` 8–128 on a ratio slider with Fine 16 · Medium 32 · Coarse 64,
  `boardSnap`, `boardPointers` — the person's, following the account): the grid is a background of the
  board drawn for the camera (`gridStyle`; it used to be a fixed dot pattern that did not move with the
  board), coarser steps when zoomed out; snapping lines new notes and moved selections up with it.
  **Drawing on a full board** (17 Nov 2026): the stroke being drawn is painted by itself in
  `.board-liveink`, an unscaled `will-change` layer over the board placed by the camera (`paintLive`,
  as the decks' `.dl-liveink`); a pen's move no longer renders the board. Before, every move rendered
  every object and repainted the strokes under the line: on a 785-stroke board the iPad fell behind the
  Pencil, Safari (no coalesced events) kept a point every few frames, and letters came out angular —
  points per stroke fell from 19 to 7 as the board filled. 150 moves on that board took 10.1 s in
  WebKit, now 1.0 s (`scratch/board-lag.mts`). Renders that do happen (the others' strokes coming in,
  drags) reuse each unchanged object's element (`objNodes`, Preact skips it), stroke runs are kept by
  their points (a drag no longer works them out again), and the board ignores its own awareness changes.
* **Comments panel** (right sidebar, *Comments* tab; `app/Comments.tsx`, `editor/commentops.ts`):
  every comment thread of the open editors — open ones first, then the *Resolved* archive, like
  Google Docs' comment history. A resolved thread leaves the text and the margin; a small grey
  marker stays where it was anchored only with *View ▸ Resolved comments in the text* (or *In the
  text* in the panel's Resolved header; the preference `showResolvedComments`, the editor's
  `show-resolved` class). Hidden, the marker has no size but stays in the layout (Chrome's own
  Backspace / Delete beside an element with `display: none` deleted the thread with the character),
  and the caret steps over it: Backspace / Delete take the character beyond, an arrow moves past,
  a cursor put inside it waits after it (`plugins/commentui.ts` hiddenThreadsPlugin). The panel
  shows author, time, excerpt and reply count, jumps to a thread on click and can resolve / reopen it.
* **Ruler resizes keep the cursor in place**: changing the text width (handles, *View ▸ Text width*)
  reflows the document; the scroll position is corrected so the cursor stays where it was on screen.
* **Toolbars that come and go** (the math rows when the cursor enters a formula, the table and
  review rows) do not move the page: the scroll position is corrected by the height they add or
  take (`App.tsx`, a layout effect on the scroll container's top edge).
* **Sidebars**: the documents panel (left) and the Comments / PDF / Versions panels (right) hide
  with the « » buttons in their tab strip; a hidden sidebar leaves a thin rail with its panels' names
  that brings it back — on the left the **panels' bar** (`app/ActivityBar.tsx`, VS Code's activity
  bar, 40 px; the user, 7 Nov 2026): the files' key, lit while they are shown (`[data-rail="outline"]`
  only while they are hidden), and an open deck's slides'. On a narrow screen (the drawer layout),
  or beside a deck whose slide the bar would make smaller (deck section: *The bars round the slide*),
  the files' button is in the screen's bottom-left corner instead, the status bar's start (`StatusBar`
  `corner`, `app/CornerButton.tsx`; a deck's folded slides and notes follow it). The state is remembered per browser (`localStorage.ol.files`, `ol.right`; the
  right side starts hidden, a PDF build opens it).
* **Seaborn's palettes in every colour picker** (`app/seaborn.tsx`): a row of ten under the grid of
  the Google-style picker (`ColorGrid`: document text colour, the slides' text / fill / border / line
  / background colours), in the layout documents' palette and in the pens' colour editor. *muted*
  (tab10's muted sibling) by default; a right-click on the row, or a click on its title, lists
  *deep*, *pastel*, *bright*, *dark*, *colorblind* and matplotlib's *tab10* with a strip each; the
  choice is kept per browser (`ol.seaborn`). A pick takes the picker's own path (a hex colour, a TeX
  colour expression, a pen preset).
* **People's colours** (server `db.ts USER_COLORS`): the wordmark's blue, red and amber first, then
  seaborn tones that sit with them (deep / dark); the bright 16-colour list of before is mapped onto
  them by index at start-up, so existing accounts change too. Cursor labels, avatars and name tags
  put dark text on the light ones (`app/contrast.ts inkOn`).
* **Top right, Google-Docs style** (`app/MenuBar.tsx`): the **presence avatars** (profile pictures
  for Google accounts, initials otherwise; a picture is served — `GET /api/users/:id/avatar` — only to
  people who share a project with its account, `access.ts sharesProjectWith`: its owner, members and
  folder people both ways, a public project's visitors only to its owner and members, so nobody walks
  the account ids for everybody's Google picture; refused, it reads as no picture and the initials
  show) are the people in the document — click one to jump to
  where they are editing (their cursor is scrolled into view and flashes) —, then the **Share**
  button (the project's owner only; also *File ▸ Share project…*), the theme toggle and your own
  avatar, whose menu signs out.
* **Right-click menu** (`editor/editormenu.ts`, drawn by `editor/contextmenu.ts` with the line
  icons of `editor/menuicons.ts`), laid out like Google Docs': what the click landed on comes
  first (a cross-reference, citation, link — open, edit, copy, remove —, child document, graphics,
  inset, tracked change), then Cut / Copy / Paste / *Paste without formatting* / Delete, *Comment*,
  *Insert link* (⌘K), *Rewrite with AI* (⌘J, when switched on) and *Turn into a formula* for a
  selection, *Format options* (bold … typewriter, alignment, indent depth, paragraph settings),
  *Paragraph style* (the layouts), *Clear formatting* (⌘\\), the insert, sections and
  track-changes submenus, and the spell-checking switches. ↑/↓ choose an entry, → / ← open and
  close a submenu, Enter runs it. Formulas have their own menu (link, AI, numbering, environment,
  label, insert, fonts); a misspelt word puts its corrections first. Shift+right-click gives the
  browser's own menu.
* **Links** (`editor/links.ts`), as in Google Docs: ⌘K / Ctrl+K (also Ctrl+Alt+K, the toolbar's
  link button, Insert ▸ Link…, *Insert link* in the menus) opens the link box under the selection —
  the address for the selected text (plain text within one paragraph), text and address for a new
  link at the cursor, or the link under the cursor to change it; `arxiv.org/…` gets `https://`,
  `a@b.org` becomes `mailto:`. While the cursor is on a link a bubble under it shows the address
  (a click opens it in a new tab — only web, mail and ftp addresses), Copy, Edit and Remove link;
  ⌘/Ctrl+click follows a link, a double-click edits it, and an address pasted over selected text
  links that text. Text links are LyX's hyperlink insets (`\href{…}{…}` in the file). Inside a
  formula the same keys make `\href{target}{…}` in the math model (core `math/ast.ts`, an OverLyX
  addition LyX keeps as an unknown command): the selection — say the `Wang24` of a table's
  `\text{Wang24}` cell — becomes `\text{\href{https://…}{Wang24}}`, drawn in the link colour
  (`.lm-href`; not MathJax's own `\href`, which would navigate on a click), with the same bubble;
  the target is kept as LaTeX (`%`, `#` escaped) and the document loads hyperref.
  **A link's text may hold formulas** (14 Nov 2026): ⌘K over words with an inline formula among them
  makes one link of both (it used to refuse), the formula drawn typeset inside the link; in the
  link box's *Text* a formula goes between dollars (`the $\beta$-VAE paper`; ⌘M / Ctrl+M there puts
  the dollars round the selection); changing only the address keeps the text, formulas and LaTeX
  as they were; *Remove link* gives back words and real formulas. In a .tex file such a link is
  `\href{url}{the $\beta$-VAE paper}` (the inset's name with `literal "true"`: the words escaped,
  the formulas as they are — core `linktext.ts`), in markdown `[the $\beta$-VAE paper](url)` (the
  writer no longer escapes the dollars; the PDF's LaTeX gets the name literal, so a link made in the
  editor is not escaped twice). On slides, Link (Ctrl+K) wraps the selected words in one `<a>`,
  formulas (`\(…\)`) included (`runtime/linkwords.ts`, not the browser's createLink); with the caret
  or the selection inside a link it changes that link's address. A link or bold put into a `<div>`
  text box while typing used to be appended once more at the box's end with the next save
  (`runtime/reconcile.ts` patched the box being retyped; now only its source moves on).
  **Links to files of the project** are relative to the document, as on the web: `\href{README.md}{…}`,
  hyperref's `run:` / `file:` links (LyX's file hyperlinks), `\url{notes/a.md}`, Markdown's
  `[…](README.md)`, HTML's `<a href="README.md">`. Core `relativeLink` (projectKey.ts) tells them from
  web addresses: no scheme, and a path (`./`, `../`, `/`, `#`), a name without a dot or one ending in
  a file's extension — `README.md` is a file, `example.org` / `docs.rs` / `www.…` are not. ⌘/Ctrl+click
  (and the bubble's address) opens the file in OverLyX (`openProjectPath`: documents, PDFs, text files
  in the text editor; a folder's index.html or README.md; `notation` → notation.tex); the project's
  file list rules out missing ones with a message; `#label` goes to the label. Hovering a link says
  "⌘+click to open README.md" (Ctrl+click elsewhere; `linkTooltip`). The .tex writer adds LyX's
  `http://` only to web names, so such links round-trip. In the PDF pane hyperref's relative links
  (pdf.js `unsafeUrl`) open the file too, relative to the document (`PdfViewer` `base`; VS Code's PDF
  panel posts `openDoc` to the host).
* **Spell checking** (`editor/spell/`): OverLyX's own checker by default — a Hunspell dictionary
  (nspell) in a Web Worker, chosen by the document's language (English, British, German, French;
  served from `/dict/`, loaded on demand), checking starts as soon as a document opens and only the
  paragraphs an edit touched are re-checked; it knows LaTeX — formulas, cross references,
  citation keys, ERT / listings / typewriter text, acronyms and identifiers are left alone, and so
  is the word under the caret until you move on. Misspelt words get a wavy underline; the
  right-click menu offers Hunspell's suggestions, *Add to the dictionary* (kept per browser,
  `localStorage.ol.spell.words`) and *Ignore*. Preferences ▸ Checker switches to the browser's own
  checker instead (which checks slowly after a click and keeps its suggestions to itself). The
  abc✓ toolbar button, Tools ▸ Spell checking and the context menu switch checking off and on.
* **The Agent panel** (`app/AgentPanel.tsx`, server `agent.ts`): OpenAI Codex (or Claude Code, on an
  Anthropic key — below) embedded in the right sidebar, driven over its app-server protocol (the same JSON-RPC interface the Codex VS
  Code extension speaks) — one `codex` child process per signed-in user, `CODEX_HOME` under
  `data/agent-home/<user>/` so ChatGPT credentials and codex's memories are per account and shared
  across that user's projects. Users sign in with their *own* ChatGPT account (device code) — or
  bring their own API keys.
  **Providers** (`agentkeys.ts`, `agentnet.ts`; the picker `app/AgentModelPicker.tsx`): a thread runs
  on the ChatGPT sign-in, or on one of the account's keys — **OpenAI** or **OpenRouter** (in codex:
  the managed config's `[model_providers.overlyx-openai|overlyx-openrouter]`, `wire_api = "responses"`,
  chosen per thread with `modelProvider`; no web search on OpenRouter) or **Anthropic** (in the second
  engine, Claude Code through the Agent SDK: `scripts/claude-app-server.mjs`, which speaks the part of
  codex's app-server protocol the server uses, so the same AgentHost, keeper, transcripts,
  working copies and checkpoints serve both; one host and keeper per account and engine, the
  engine's home `data/agent-home/<user>/claude/`). An Anthropic key from a Console organization linked
  to a Claude Max or Team plan draws on that plan's monthly API credits (they cover the API and the
  Agent SDK, not interactive Claude Code). A key is checked with its provider when it is added
  (`PUT /api/agent/keys/:provider`), sealed at rest (`agent_keys`) and never reaches an agent: codex
  and Claude Code send their model requests to `/internal/llm/<provider>/…` (agentnet.ts), which
  takes internal requests only — the internal socket, or loopback without the forwarding headers
  Caddy adds — from a known agent credential (codex's panel token; the Claude engine's `olxint_…`
  token, minted per keeper and valid on internal requests only, for the proxy and /mcp), lets
  through model requests only, adds the key and streams the answer. The picker
  (`GET /api/agent/models`) lists the models of every connected provider under the provider and who
  is signed in there (Sign out / Remove), then the providers not connected yet in italics (Sign in
  with ChatGPT…, Use an … key…); OpenRouter's catalogue is thinned to the newest tool-calling text
  models per maker, Anthropic's comes from its models API. A thread stays with its provider
  (`agent_threads.provider`, `model`): another provider's model starts a new thread, and the
  composer says so. **The Claude engine's sandbox** (`claudeTurnSandbox`, sent with every turn as
  `overlyxSandbox`; a turn without it is refused): bwrap from `sandbox.ts sandboxParts` — the system's
  files (not all of /etc), the working copy and Claude Code's own directory (its session files)
  writable, the thread's scratch HOME, no network; as the server's own user also the live project
  read only (its `.git` hidden) and a cgroup of its own — as an agent uid (see "Accounts on the
  server") the engine starts bwrap unprivileged, the copy hard-links the project's files and the
  keeper's scope is the cgroup; `scripts/claude-sandbox-entry.mjs` inside forwards 127.0.0.1:8765 to the
  internal socket `data/agent-net/overlyx.sock` (its directory bound read only), the only way out.
  No filesystem settings are loaded (no project CLAUDE.md, hooks, skills or .mcp.json) and only
  Bash, Read, Edit, Write, Glob, Grep, NotebookEdit, WebSearch, Task and TodoWrite exist.
  `scripts/claude-sandbox-check.mts` runs the real engine against a stand-in Anthropic API and checks
  all of this (`tests/agent-sandbox.test.ts`; both checks, run as root — the server's autodeploy, the
  nightly codex update — run the engine as an agent uid and check that commands are not root); `tests/agent-providers.test.ts` the keys, the picker,
  the proxy's rules and a Claude turn through the routes. `OVERLYX_AGENT_CLAUDE=off` leaves the
  Anthropic provider out (so does a server without bwrap); `OVERLYX_LLM_UPSTREAM_<PROVIDER>` points
  a provider at a stand-in. A keeper started on another engine version (codex's, or the Claude
  engine's script and SDK: `claudeEngineVersion`) is restarted once quiet. A
  thread works in its **private working copy** of the project (`agentwork.ts`,
  `data/agent-work/<thread>/<project>/`) and edits files the way coding agents do — `apply_patch`,
  a script — in its own codex sandbox (below). Every turn mirrors the
  live project in first (documents as their live source, with the tracked-change markup); every
  applied patch, command and finished turn takes the agent's changes back: a document is diffed
  against what was mirrored and merged into the live document as the agent's tracked changes,
  word by word (`docedit.ts` + `core/src/lyx/trackdiff.ts`, author: the engine, the turn's model and
  the account — `Claude (Opus 5.5) [Jan]`, `agent.ts panelAuthor`, kept in the manifest and the
  checkpoint; turns from before 25 Oct 2026: `Agent panel (MCP)`; a
  neighbouring paragraph somebody changed meanwhile keeps their version — `mergeInPlace`), other
  files (`.bib`, a new figure or `.tex`) are copied into the project, build output stays in the
  copy. What was mirrored is kept beside the copy, so a restart mid-turn loses nothing.
  **Track changes box** (the composer's checkbox, remembered in the browser, sent with every turn):
  unticked, the turn's document changes go in directly (`applyPlainSource`, no marks; manifest
  `tracked: false`), the turn's message gets a note saying so (and another when it is ticked again),
  and the MCP document tools of the panel's agent default to `tracked: false` (`panelTracking`).
  The checkpoint takes such a turn back all the same.
  **Checkpoints and rollback:** every turn that changes files leaves a checkpoint
  (`data/agent-work/<thread>.turns/<n>/`): per file the version its changes can be taken back to (a
  document's live source before the turn's first change to it, with what people edited during the
  turn folded in — `foldEdits`) and the version the agent left; plus a document version "before an
  Agent panel change" (kind `agent`, File ▸ Versions) as a manual fallback. When the turn is over,
  the documents it changed are built (`buildIncluding` reuses a build that already includes the
  last change — the editor's auto-build, the agent's own `build_pdf`) if they had been built before,
  and the result is compared with that earlier build: the panel ends the turn with a card — files
  changed (+/− characters), "✓ builds" or "⚠ no longer builds" with the first errors — and **Undo**
  / **Ask the agent to fix it**. Undo (`undoCheckpoint`, route `…/checkpoints/:n/undo`, the thread's
  owner) restores exactly: the documents return to their state before the turn, marks and all,
  while everything edited since — typing, accepting or rejecting a change — survives (a paragraph
  both the turn and a person changed keeps its current text and is reported); files it copied in
  get their old content back unless changed since; files it created go to the trash; the working
  copy follows. The agent can do the same itself with the MCP tool `undo_turn` (turns_back 0 = the
  running turn, e.g. an edit that broke the build, 1 = the previous editing turn, …; only the
  panel's token has it), and `build_pdf` tells it whether its changes broke the build.
  OverLyX's own MCP connector (a managed `[mcp_servers.overlyx]` entry pointing at `/mcp` with an
  internal per-account token) remains for comments, `build_pdf` and `undo_turn`. Threads started before 27 Sep 2026
  keep their original setup (project directory as cwd, read only, every edit through the
  MCP document tools — tracked word by word as well).
  **What the agent can read** (`threadSandbox`, given to codex at `thread/start` and `thread/resume`
  as a permission profile, `overlyx`): its commands — and codex's own file tools, which go through
  the same sandbox — see the system's files (`:minimal` minus credentials and host configuration in
  /etc, plus the TeX distribution's generated files, so latexmk works), the turn's working copy
  (writable), the live project read only (the copy's binary files are symlinks into it; its `.git`
  hidden) and a scratch HOME/TMPDIR of the thread (`data/agent-scratch/<key>/`). Nothing else exists
  in there: no other project of this or any user, no OverLyX data (database, codex's sign-ins), no
  network. There is no way out: `approvalPolicy: 'never'`, and the server declines any command,
  file-change or permission approval that still arrives (it could only ask to run unsandboxed, as
  root). Every directory is marked untrusted — codex trusts the directory a thread with a writable
  sandbox starts in, and a trusted directory's `.codex/config.toml` (a project file any editor can
  write) would start MCP servers unsandboxed; threads start in the empty `data/agent-start/` and
  move to the copy with their first turn. The managed config holds a system-files-only fallback of
  the profile, `project_root_markers = []` and no sub-agents (they read image paths outside the
  sandbox); a thread codex will not sandbox is not run (`assertSandboxed`). The user's other
  projects are reachable only through the MCP tools, as the thread's **scope** allows — the
  composer's **Reads** choice, stored per thread (`agent_threads.scope`, route `…/threads/:tid/scope`,
  also sent with each message): *All my projects* (what the account can open, projects shared with
  it included — never an administrator's temporary grant) or *This project only* (the tools refuse
  every other project, the editor context drops documents from elsewhere, and the agent is told). A
  new thread takes the last choice made in the same kind of project (`app/agentscope.ts`, kept apart:
  `ol.agent.scope` and `ol.agent.scope.shared`), by default *This project only* in a project whose
  threads others read and *All my projects* elsewhere. "Shared" (`access.ts agentThreadsShared`, sent
  with the thread list as `shared`, so a project shared while the panel is open counts at the next
  refresh — going back to the list, focusing the composer to start a thread): someone other than the
  asker has edit on the whole project — its owner, an edit member, invited address or link guest — or
  an edit link to the whole project is live; view-only members, public visitors, folder people and an
  administrator's grant do not count, as they cannot open the thread list. A start request that names
  no scope (older clients) still reads all projects. Each thread's codex MCP connection carries an `X-OverLyX-Thread` header
  (`agent_threads.mcp_key`); `mcp.ts` narrows the panel's credential by it (`panelThreadScope`) and
  gives a call without a known thread nothing. `scripts/codex-sandbox-check.mts` runs the real
  codex against a stand-in model and checks all of this (`tests/agent-sandbox.test.ts`, and every
  codex update). The developer instructions steer the agent to explore
  and explain by default — document edits only on an explicit ask — and codex's web_search tool is
  enabled (internet access; shell commands have none). They also tell it the documents
  are live-edited: read a file afresh each turn, never restore earlier content from memory. The panel streams
  message/reasoning deltas, tool calls (folded) and diffs over SSE. Every message carries editor
  context automatically: the open documents and the current selection — as LaTeX (the ⌘J
  conversion) and marked ⟦SELECTION⟧…⟦/SELECTION⟧ in an excerpt of the file. Formulas in the
  transcript (assistant, user and reasoning text) render through the math editor's MathJax path
  with the project's macros (`editor/macrodefs.ts` projectMacroTable: the active document's over the last ones
  of the project that had any, so they draw beside a note or a deck too; not counted as "shown as TeX code");
  they select as one unit, and copying puts their LaTeX source on
  the clipboard (`app/richcopy.ts`) — so equations round-trip between the transcript, the
  editor (LaTeX paste) and the composer, and a paste into a formula sheds `$…$`/`\[…\]`. Threads belong to the
  project: every editor sees them, only the creator drives one. A thread whose agent reads all its
  creator's projects (the default Reads choice in a project of one's own) — or did before it was limited to this one
  (`agent_threads.wide`) — can hold what it read in those other projects, in its transcript and in its
  title: it is its creator's alone (`agent.ts privateThread`). The project's other editors see it listed
  as "<Name>'s thread — covers all of <Name>'s projects, private to them", without its title; its
  transcript route answers them 403 `private-thread`. The events stream carries only the requester's own
  threads (one engine host per account), MCP tools never list or read panel threads, and the threads'
  transcripts and working copies live outside the project (not in its zip, search or history). Threads
  limited to their project from the start stay readable by every editor.
  A transcript is one `thread/read` with its turns, or — codex ≥ 0.17x keeps paginated threads, for which
  that read is deprecated and can fail ("invalid paginated history lineage") — the thread's metadata with
  its turns paged in by `thread/turns/list` (`agent.ts readThread`). A thread codex has no record of any
  more ("no rollout found …") is answered `lost`: the panel says so in the transcript, does not reopen it
  next time, and the next message (or a send the server refuses with 410 `thread-lost`) starts a new thread.
  Each user's codex child is owned by a detached keeper process (`scripts/agent-keeper.mjs`,
  JSON-lines over a unix socket at `data/agent-home/<id>/keeper.sock`): a server restart — a
  deploy — reconnects instead of killing a running turn; buffered events are replayed, pending
  approvals are re-delivered and also returned by the thread read, so the card reappears after a
  reload. Needs `KillMode=process` in the systemd unit. The keeper exits with codex, on idle
  (`KEEPER_IDLE_MS`, default 2 h without a server), or when its socket file is deleted.
  `OVERLYX_AGENT=off` disables it, `OVERLYX_CODEX_BIN` points at a stub for tests,
  `OVERLYX_AGENT_MODEL` overrides the model. The model picker lists what the installed codex
  offers, and new GPT models need a newer codex: `deploy/overlyx-codex-update.timer` runs
  `scripts/update-codex.sh` every night (newest `@openai/codex` from npm, checked by
  `scripts/codex-smoke.mjs` — `initialize` + `model/list` — and `scripts/codex-sandbox-check.mts`,
  else the previous version goes back;
  `journalctl -u overlyx-codex-update`). A keeper started on an older codex (the version is
  stamped in `data/agent-home/<id>/codex-version`) is stopped once quiet for `OVERLYX_AGENT_IDLE_MS`
  even with the panel open, so the next request runs the new one.
  **Agents from elsewhere** (`app/ExternalAgents.tsx`, see *MCP connector*): the account's agents
  connected over MCP — Claude Code, Codex, ChatGPT — get tabs of their own at the top of the panel
  while they are connected or hold a message not yet picked up (`panelAgents`; since 18 Nov 2026 —
  every sign-in ever used, and hooks that only call tools, had left a row of dead tabs; a client
  that is no known agent and never listened has `talks: false`) (the Agent tab appears when AI
  assistance is on *or* such an agent is there): status
  (listening / working / connected / offline, the project and document it last worked in, whether
  messages reach it pushed), the conversation, a composer that sends the document and the
  selection along (the same context as a Codex turn), "take back" for a message it has not picked
  up, Forget. **Ask agent about this** in the editor's right-click menu (`editorContext.askAgent`,
  set only by a shell with the panel) pins the selection as the context of the panel's next
  message — to Codex or to an agent from elsewhere — and focuses the composer.
  **Asked from the text** (27 Dec 2026): *Move to side conversation*, a box to tick in
  the ⌘J chat (`editor/ai/rewrite.ts`; off each time, ⌘J again ticks it, always on where no model can
  answer in the box), sends the next message to the agent, after what was said there. It opens as a speech bubble beside its passage (`app/AskBubble.tsx`, web app only:
  `editorContext.askBubble`), with follow-ups, approvals and Stop in it. It is an ordinary thread of the
  panel — the panel and the bubbles share `app/agentsession.tsx` (connection, model, one thread's
  transcript and turns) and `app/agentitems.tsx` (its entries) — listed there from the start; ⇥
  continues it there. `editor/ai/ask.ts` keeps the passage's place through edits, and each follow-up
  sends it as it reads by then. Esc folds a bubble to a mark at its line; a centred column moves left
  while one is open, and where that is not enough it opens below the passage. The bubbles last as long
  as the document is open. Not for end-to-end encrypted projects or viewers; guests have it (and the panel) only on a key lent to them. *Ask agent about
  this* (the panel's pin, above) is there only while an agent from elsewhere is connected.
  **Shared API keys** (server `agentshare.ts`, table `agent_key_shares`; Settings ▸ Project ▸ AI
  assistance): an account lends its Anthropic, OpenAI or OpenRouter key. Off by default; on for one
  project (`shared` 1), or for all projects the account *owns* (`agent_key_share_all`; also Settings ▸
  User ▸ AI assistance; `shared` 0 keeps one project out) — not by itself in others' projects, whose
  owners could add anybody. The owner's Share dialog has a *My AI key* tick per editor and per editing
  link (`agent_key_rules`): the person's rule wins over the link's, the link's over the project's; a
  tick taken away covers keys added later too. An editor of that
  project — a guest in through an edit link too, unless the lender's *Also without an account* switch
  (`agent_key_shares.guests`) is off — with no key of their own for that provider then has it there,
  "shared with this project by …": chosen by itself when they have no other connection, else in the
  model menu beside theirs (until 31 Dec 2026 any connection hid it — also a ChatGPT sign-in OpenAI no
  longer renewed, which now counts as none: `codexSignedIn`, `signInOver`); the inline rewrite and
  completion do not use it. The key stays on the server: both engines name the thread on each model request
  (`X-OverLyX-Thread`), and the proxy (`agentnet.ts`) decides from it, request by request, whether the
  lent key may be used — the share, its exceptions, the lender's own edit access and the asker's are
  read each time.
  Such threads read their project only. Removing the key ends its shares; turning one on or off is in
  the project's activity. ChatGPT sign-ins cannot be lent.
  **Models and effort** (`agentkeys.ts`, `app/AgentModelPicker.tsx`): each provider's default is its
  latest — Anthropic the newest Opus its models API lists, at effort *high*; ChatGPT and OpenAI the
  newest full-size GPT of codex's list (`latestGpt`); OpenRouter the newest Claude Opus — marked
  *latest* in the menu, Anthropic first. Choosing it is kept as `provider:@latest` and moves on with
  the next release; any other model is kept by name. The slider on top of the menu sets the reasoning
  effort, kept per provider. A new Claude model needs a Claude Agent SDK that knows it.
* **AI assistance** (`editor/ai/`, server `ai.ts`; ⌘J and the pen on by default since 27 Dec 2026, a stored off stays off,
  autocomplete off and only on the account's own API key; the
  privacy notice says what is sent; Tools ▸ AI assistance or Preferences — the switches are menu items, so the command palette finds them): needs
  `OPENROUTER_API_KEY` on the server (the same key as "Escalate to AI"); Gemini 3.1 Flash Lite rewrites
  (`OVERLYX_AI_MODEL`). The ⌘J
  panel's model picker (kept as the rewrite preference; also in Settings ▸ AI) is the Agent panel's
  (`app/AgentModelPicker.tsx InlineModelPicker`): the server's own models first (OverLyX, included,
  on its OpenRouter key), then the account's providers — the ChatGPT sign-in (a one-shot codex
  question, slower), its OpenAI, Anthropic or OpenRouter key — and the ones not connected yet in
  italics. The choice is sent as `provider:model` (`ai.ts pickRoute`; a bare id is an OpenRouter id
  on the server's key) and the request goes to that provider with the account's key (`chatOwn`);
  ⌘J works without the server's key when the account has a provider of its own. Handwriting
  and repairs stay on the server's models. The ⌘J chat goes on in its box: each message
  is sent with the eight before it, an instruction refines the shown proposal (Enter with an empty box
  accepts), a question is answered and leaves the proposal on offer; the conversation ends with the
  box. It also works in the source view
  (⌘J over selected raw LaTeX proposes raw source; accepting splices it and the live apply carries
  it into the document). Autocorrect (Tools ▸ Autocorrect typos, on by default): a minor typo is
  fixed when the word is finished — dictionary-based (adjacent-swap candidates checked directly:
  Hunspell never suggests 'the' for 'teh'), never in formulas or code, Backspace right after
  reverts and pins the word for the session. **Arrows** (`editor/plugins/arrows.ts`, always on):
  `->` becomes →, `<-` ←, `-->` ⟶, `<--` ⟵ (and `<->` ↔, `<-->` ⟷) as the last key is typed — the
  key goes in as typing, the arrow replaces it as an undo step of its own, so ⌘Z or Backspace right
  after gives the typed characters back, and those characters then stay as typed (not converted
  again). Not in formulas, raw TeX, code-like insets or typewriter text. The rule table is core's
  (`core/arrows.ts`; a dash the keyboard made of `--`, iPad's smart punctuation, and `>` is ⟶ too).
  **Text on slides, posters and web pages** has it as well (7 Nov 2026, the user: "even if undo there
  takes back the whole word"; `deliverable/runtime/arrows.ts`, on the retyped text's input event): the
  arrow replaces the keys in the text being retyped and reaches the page as the character with the
  next commit; Backspace right after (no other key between) gives the keys back and they stay;
  ⌘Z undoes the whole retyping, as for any typing on a slide. Not in code (`code`, `pre`, `kbd`,
  `samp`) or formulas, and not while suggesting (the tracked typing stays as typed). The .tex file has `\textrightarrow{}` / `\textleftarrow{}` and
  `\ensuremath{\longrightarrow}` …, which the reader turns back into the characters
  (`ENSUREMATH_ARROWS`); markdown and HTML keep the characters.
  * *Ask or rewrite with AI* — `⌘J` / `Ctrl+J` (⌘K is the link box, as in Google Docs): select a passage — or nothing, to write at the cursor — and describe the
    change, or ask, in the small box under it. The model decides which it was: a reply that begins
    `⟦ANSWER⟧` is an answer (`ai.ts answerOf`), shown in the box as Markdown; any other is the replacement. The passage, the instruction and the document's LaTeX
    (for context: notation, macros, citation keys) go to the model; the reply comes back as LaTeX
    parsed into real editor nodes and is previewed *in place* — old text struck through, the
    proposal rendered after it, formulas and citations included. Enter accepts, Esc rejects,
    nothing touches the shared document before that. Inside a formula the same key rewrites the
    formula (or its selected part) and shows the rendered proposal in the prompt.
  * *Autocomplete* — on the account's own OpenRouter, OpenAI or Anthropic key only (27 Dec 2026: the server's key
    does not pay for it, nor for an administrator; `ai.ts completionRoute`, client `completionModel`), the model
    chosen in Settings ▸ AI ▸ Autocomplete; without one nothing is asked. IDE-style inline suggestions: every keystroke schedules a request (200 ms
    throttle, adjustable; one in flight at a time, Gemini 2.5 Flash Lite answers in ~0.5–1 s); the model repeats the sentence up to the cursor and continues it, the overlap is stripped by matching (so spacing is never guessed); the
    continuation appears as grey ghost content after the caret, with any formula in it already
    rendered (the server returns editor nodes, not just text). Typing the suggestion's beginning
    keeps it and shortens it — a reply that arrives while you are typing its first words is shown
    trimmed — anything else dismisses it; Tab inserts the whole suggestion, `⌘/Ctrl+→` its next
    word, Esc dismisses. `✦ AI…` in the status bar shows a request in flight. Inside formulas the
    ghost is rendered by MathJax at the end of the cell (`\htmlClass{lm-ghost}`), typing its first
    characters keeps it, Tab inserts it as LaTeX. Replies are cached and rate-limited per user.
  * *The ✦ toolbar button* — *Preferences ▸ Show the ✦ AI button* (or Tools ▸ AI assistance) takes it
    off the toolbar; it is a plain on/off switch for autocomplete (text and formulas
    together), nothing else — rewriting stays on ⌘J / the Tools menu.
  * *Models* — Settings ▸ AI chooses the model for ⌘J (the listed ones, or the account's own providers) and
    for autocomplete (own API keys only); the choice is kept with the account and sent with each request
    (`model`). On the server's own key the server runs only the listed models and its configured defaults
    (ai.ts `pickModel`, the one place a request's model becomes a model that key pays for — rewrite,
    handwriting); any OpenRouter id only for an administrator (`users.is_admin`), anybody else is refused
    (403). An account's own keys run any id. A typed-in id stored from before that rule is sent as the
    server's default instead (client `editor/ai/servermodel.ts`, from `/ai/status` `serverModels`,
    `anyModel`), and Settings ▸ AI says so under the picker.
* **Cursor memory**: a document reopens with the cursor where it was the last time it was open in
  this browser (`localStorage.ol.cursor:<doc>`, `packages/client/src/editor/cursormemory.ts`; the text
  before the cursor is used to find the place again when the document changed meanwhile).
* **LyX-style dialogs**: Paragraph settings (`Ctrl+Alt+P`: alignment, line spacing, indentation,
  label width), Table settings (cell / column / row / table tabs incl. longtable), Document settings
  (class & options, page & margins, text layout, numbering & floats, fonts, branches, PDF properties,
  preamble, raw header), Graphics (scale, width/height, rotation, clipping, LaTeX options), math
  Delimiters and Matrix insertion — all writing exactly the LyX parameters. Right-click menus on formulas (a formula inside the selection — an equation selected whole, text
  dragged across one — gets that selection's Cut / Copy / Paste next to its own entries), cross-references (go
  to label, reference format), citations, hyperlinks, child documents, insets and tracked changes;
  `Ctrl/⌘+click` follows a reference or opens a child document (in place — the documents panel on
  the left is where one switches between the files of the project); *View ▸ Master + child documents in one
  view* shows a paper and its `\include`d children as one scrolling page; an editable **Source pane**
  beside the text (`Ctrl+Alt+S`, the *Source* switch in the right tab strip): the document's LaTeX with
  syntax colours (`app/texhighlight.ts`), following the cursor (`app/sourcelocate.ts`: the words before
  the cursor are searched in the source, or the current row of the formula being edited) — edit and
  *Apply* —, regenerated when the document or its settings change (the header lives in the CRDT's
  `meta` map, which the pane observes: a new class or package shows without an edit), drag its top edge to resize; wide display
  formulas overflow symmetrically into the margins (Google-Docs style) with equation numbers kept
  clear of the formula.
* **Citations from the literature** (`Ctrl+Shift+C` ▸ *Find online / paste BibTeX*): type a title,
  author names, a DOI, an arXiv id or a URL. With a key the search is Scholar-grade: **Google
  Scholar** itself through [SerpApi](https://serpapi.com) (`SERPAPI_KEY`; free tier 100 searches a
  month, its own "cited by" counts and BibTeX) or **Semantic Scholar** (`S2_API_KEY`, free from
  their [API form](https://www.semanticscholar.org/product/api#api-key-form); relevance close to
  Scholar's, BibTeX included) — the first available leads the ranking. An account may search 120 times
  a minute and 1,500 times in 24 hours (`bibsearch.ts searchRefusal`: SerpApi is paid per search, and
  the open indexes limit the server's address as a whole; the dialog searches 450 ms after the last key,
  so typing never meets it — the refusal shows in the dialog in words). Without keys the open indexes
  **OpenAlex** (title/abstract search, citation counts) and **DBLP** (computer science) are used, with
  noticeably weaker relevance. DOIs / arXiv ids are looked up directly, and so is **any paper's
  link**, the way Zotero's translators read them (`packages/server/src/citelinks.ts`): arXiv and its
  mirrors (ar5iv, alphaXiv, Hugging Face papers; old-style ids too), OpenReview (the note's own
  BibTeX), bioRxiv / medRxiv, PubMed / PMC / Europe PMC (NCBI E-utilities → the DOI), the ACL
  Anthology, DBLP and Semantic Scholar records, PsyArXiv / SocArXiv / OSF, SSRN, Zenodo, HAL, ISBNs
  (Open Library), Elsevier PIIs (Crossref), a DOI anywhere in a publisher's address (ACM, Springer,
  Wiley, Nature, Science, PNAS, APS, IOP, Frontiers, PLOS, …), proceedings PDFs mapped to their pages
  (PMLR, NeurIPS, CVF, JMLR). A preprint lists its **published version first** (the DOI the authors
  gave arXiv, bioRxiv's record, DBLP, Semantic Scholar with a key, or a non-preprint OpenAlex work
  with the same title and first author), the preprint second, each marked. Any other page is read
  for its **embedded metadata** like Zotero's "Embedded Metadata" translator — Highwire
  `citation_*` tags, Dublin Core, JSON-LD, Open Graph: a DOI it declares wins, then a BibTeX the page
  shows inline or links to with the page's title, then DBLP / OpenAlex by title, else an entry
  written from the tags (a web page becomes a `@misc` with `url` and `urldate`). Pasted pages are
  fetched through `netguard.ts` (public hosts only, every redirect checked, 2 MB cap); a site that
  answers servers with a bot check (DBLP, OpenReview, IEEE Xplore and HAL's pages from the production
  box, October 2026) is reported as such, never taken for the paper. **Zotero**: Settings ▸ Editor ▸
  Citations from Zotero (or *Connect Zotero…* in the dialog) takes a Zotero Web API key with library read access
  (zotero.org/settings/keys); the search then lists the matching items of the user's library and of
  the groups the key reads first, marked, and cites them with Zotero's BibTeX (abstract, keywords and
  file links dropped). The key is checked with `GET /keys/current`, kept sealed per account
  (`zotero.ts`, `sealed.ts`), never sent back to the browser, and removed by *Disconnect* or account
  deletion. Zotero's OAuth 1.0a flow would spare users copying a key, but needs the server
  registered as a Zotero application (client key + secret, `/oauth/request`, `/oauth/authorize`,
  `/oauth/access` handing back the key): not set up. One click
  fetches the BibTeX (DBLP's record, else doi.org content negotiation, else generated from the
  metadata), gives it a Google-Scholar-style key (`vaswani2017attention`, made unique), appends it
  to the project's **`cited.bib`** (created on demand), adds `cited` to the document's BibTeX inset
  and selects it for insertion. **A document with no bibliography gets one with the citation**: the
  dialog's Insert puts a BibTeX bibliography of the cited entries' .bib files (style plain; plainnat
  under natbib; under biblatex the same inset writes `\printbibliography` and `\addbibresource`) at
  the end of the document in the same step — one undo takes both — and the status bar says so; a
  citation alone printed [?] in the PDF while the editor showed the reference. For such a document
  the metadata names each entry's file (`BibItem.file`; server `bibFrom`, in VS Code the host's
  `meta.ts`), and a paper added in the dialog counts with its file; the web app and the VS Code
  editor make the same choice (`commands.ts citationBibliography`). Not in a child document (its master prints the bibliography), an
  HTML article (its page lists the works cited in an `ol-bibliography` element) or markdown, and not
  when no .bib file holds the keys (the status-bar hint as before) (`commands.ts
  insertCiteWithBibliography`, `hasBibliography`). A paper the project already has (same DOI, or same title and year, in
  any of its .bib files) is not added twice — its existing key is used. Google Scholar itself has no
  API and blocks servers, so the dialog links to a Scholar search for the query and accepts a pasted
  entry from Scholar's *Cite ▸ BibTeX* the same way. `packages/server/src/bibsearch.ts`;
  `OVERLYX_LITERATURE=off` disables the outbound requests, `OVERLYX_CONTACT_EMAIL` joins the
  OpenAlex / Crossref polite pools (better rate limits; nothing else about users is sent).
  Every added citation also fetches the paper's PDF into the project's **`pdf/`** directory in the
  background, named `authorYY_title.pdf` (`packages/server/src/pdffetch.ts`) — arXiv when the entry
  has an arXiv id, else an open-access PDF OpenAlex knows for the DOI; strictly additive (an
  existing file is never replaced), and paywalled papers are simply skipped.
* **My library** — a reference library of one's own, a Zotero inside OverLyX (14 Nov 2026,
  `packages/server/src/library.ts`, `packages/client/src/library/`). Per account, on the server:
  references with type, authors, title, venue, year, DOI, arXiv id, link, abstract, tags, a private
  note and a BibTeX key (Scholar style `vaswani2017attention`, unique within the account; the full
  BibTeX kept as it came, its fields edited in place), each with an optional PDF
  (`<data>/library/<user id>/<ref id>.pdf`, 64 MB each, 2 GB per account). Opened from the start
  screen (*My library*: a page over the app, Escape closes it) and in the editor from the activity
  bar's **Library** button below Files (a pane in the files' place; ⤢ opens the page). The box at the
  top takes a DOI, an arXiv id, an ISBN, a paper's link or a title (looked up as one types through the
  citation dialog's lookups — `searchLiterature`, its user agent and `netguard.ts` — at most 40 a
  minute per account; Add or Enter takes a candidate), several identifiers one per line, or BibTeX
  (one entry or a whole file); PDFs and .bib files can be dropped anywhere on the view or chosen with
  *Add files…*. A dropped PDF is read for its own DOI or arXiv id (XMP and info dictionary, arXiv's
  margin stamp, `doi.org/` links in the first streams — `pdfIdentifiers`, no external tool), looked
  up, and attached; without one it is kept under its title for the user to complete. *Import from
  Zotero* (when Zotero is connected) brings the whole Zotero library over with its tags and
  abstracts, and *Export .bib* gives the library back as one file. A paper the library has (same DOI,
  arXiv id, or title within a year) is never added twice: its entry flashes instead. Search as you
  type covers title, authors, venue, year, key, tags, DOI and note; tags filter, four sorts.
  Privacy: every `/api/library` route answers about the signed-in account only, guests have none,
  and the library goes with the account (`accounts.ts`). Projects get only the entries their
  documents cite, without abstract, notes, tags or file links. **Citing from it**: the citation
  dialog (`Ctrl+Shift+C`, the same in documents and on slides) lists the library's references that
  match the search and that the project lacks first, marked *My library* (`library/CiteLibrary.tsx`);
  choosing one adds its entry to the `cited.bib` beside the document through `/bib/add` with
  `{ library: <id> }` — under its library key when the project has no entry by that key, the
  project's key when it has the paper already — and selects it, so the document compiles anywhere.
  *+ Library* beside a paper found online keeps it in the library too. A citation in a document
  shows a card when the pointer rests on it (`library/citehover.ts`; the citation views carry
  `data-cite-keys`): for each key the library has (same key, or the project entry's title) its
  title, authors, venue, year and note with *Open PDF*, *Open link* and *Show in my library*; for a
  cited paper it lacks, *Add to my library*, which copies the project's entry
  (`POST /api/library/from-document`: only a key one of the project's documents cites, whole-project
  read access, not in end-to-end encrypted projects). Not yet: the card on slides (their citations live in the slide's frame), collections
  beyond tags. The VS Code extension has no
  library (its local bridge does not serve `/api/library`), so it shows neither the pane nor the
  library rows.
* **Find & replace** (`Ctrl+F`): find next/previous, replace, replace all, case-sensitive and
  whole-word options, live match count and highlighting. Without *Aa* (match case) a replacement
  takes the found word's case, as Word's does: "Sparse" → "Banded", "SPARSE" → "BANDED"
  (`find.ts inFoundCase`; a replacement with capitals of its own, regular expressions and formulas
  as typed). Ctrl+Z / Ctrl+Y right after Replace or Replace all, the focus still in the bar, take the
  replacement back in the text — not the field's typing — until something is typed into the bar. *Document ▸ Statistics* counts words and
  characters of the selection / the document (notes excluded).
* **LyX keyboard bindings** (`cua.bind`/`menus.bind`/`math.bind`): `Ctrl+M`, `Ctrl+Shift+M`,
  `Alt+P …` layouts, `Alt+M …` math, `Alt+A …` paragraph, `Ctrl+E/I/B/U` (emphasis, italic, bold, underline), `Ctrl+L` (TeX code),
  `Ctrl+Alt+F/M/N/C` (footnote / margin / note / comment), `Ctrl+Shift+E` (track changes), …
  See *Help ▸ Keyboard shortcuts*.

## Layout

```
packages/core     document model (lyx/ast.ts, LyX-shaped), .tex parser/writer/importer (tex/),
                  LaTeX writer (latex/, a port of LyX's output_latex driven by LyX layout files),
                  ProseMirror schema, AST⇄PM conversion, macro/bib/comment helpers, LyX file
                  parser/writer (import only)
packages/server   Express + WebSocket (Yjs sync/awareness), SQLite persistence, auth (scrypt,
                  JWT cookie, optional Google OAuth), .tex file sync & watcher, versions, builds
packages/client   Vite + Preact UI, ProseMirror editor, LyX math editor (editor/lyxmath, MathJax 4), LyX keymap,
                  numbering/margin/change-tracking/find plugins
packages/vscode   the same editor inside VS Code (a custom editor for .tex files): an extension host
                  that parses/writes the file and a webview that imports the client's code (@client/*);
                  the outline is a panel inside the editor (the client's `app/Outline.tsx`: click to
                  jump, ▲▼ move a section, ◀▶ promote / demote; the toolbar's outline button, `Ctrl+Alt+O`),
                  the host's Structure tree view in the activity bar mirrors it
* **Theorem environments**: a document's own `\newtheorem{definition}{Definition}` declarations
  become real layouts (`latex/layouts.ts applyDocumentTheorems`, aliased onto the AMS theorem
  styles by label, `Theorem` as fallback) — parsing, writing (the environment keeps its declared
  name; the declaration is never duplicated), and the layout list in meta all honour them.
  Declarations typed into the body are moved to the user preamble on the next save. The math
  parser knows `\operatorname{…}` and `\operatorname*{…}` (symbols.json; the generator keeps
  shipped entries on regen). Markdown files (`.md`) are documents
  too — see *Markdown documents* below.

**One editor, two shells.** The web client (`app/App.tsx`) and the VS Code webview
(`packages/vscode/src/webview/EditorShell.tsx`) do not each assemble an editor: the plugins in their
order, the node views and every view handler (clicks, paste, drop, context menu) come from
`client/src/editor/assembly.ts` (`assemblePlugins`, `editorViewProps`, `installEditorDom`); a shell
adds only how the document is synced — `editor/editor.ts` a Yjs document over the WebSocket with the
IndexedDB copy, `vscode/.../localEditor.ts` a local Y.Doc fed from the file. The seven LyX toolbars
are one definition too (`app/toolbars.tsx buildToolbars`, from a `ToolbarContext`; what only one
shell has — files, navigation history, ink, the comments panel — goes into its *slots*), as are the
document helpers of the shells (`app/shellutil.tsx`). `tests/parity.test.ts` fails as soon as a shell
grows a plugin list, a toolbar button or one of those helpers of its own again — that is how the
extension once lacked autocorrect, markdown headings, image paste and the delimiter buttons. Plugins
whose decorations follow the document's structure — numbers and labels, folds, comment reactions, the
¶ of tracked breaks, the formula macros defined in the text — map them over an edit that stays inside
one paragraph and keeps what they read (`editor/plugins/localedit.ts` `onlyWithinParagraphs`) and
build them for the whole document only otherwise: each was a whole-document walk per keystroke (93 →
40 ms a key for all plugins in a 680-paragraph paper, happy-dom; `tests/localedit.test.ts` and
`tests/numbering-incremental.test.ts` compare mapped with built). Zoom is
one of those helpers (`applyEditorZoom`: the `--editor-zoom` variable the editor's font size is
computed from; a change is said over the text for a moment, as every zoom is — `app/zoomhud.ts`,
also a board's). **Rendered text size**: the document's zoom menu changes the font size of text and
formulas in the editor. Text reflows within the existing column; page width, padding, ruler and
figure sizing do not scale with the menu. This is a browser view preference; document font sizes,
graphics parameters and exported files stay unchanged.
**One finger on the document** (`app/docpull.ts`, web client on touch screens; 27 Dec 2026): while the
text column fits its pane the pane scrolls up and down only (`data-side-hold` → `touch-action: pan-y`);
a finger going more than twice as far sideways as up or down is a pull. It reveals the margin the page
has on that side (Draw's gutters: half, then whole; margin mode's notes), or, on a screen ≤ 900 px
without one, the panel there (files | comments), whose edge peeks out. The page gives a third of the way,
comes off after 56 px and settles on a stop when let go; let go earlier, it springs back. The opposite
pull (32 px) puts either away and never goes past the text. A column magnified wider than the pane pans
freely; a pinch that ends below 108 % goes back to 100 %. A finger that rests 450 ms first, the Pencil,
a finger that draws, and things that scroll sideways themselves are left alone. In a pane under 560 px
on a touch screen margin mode gives the text the whole width and lays the notes beside it
(`data-notes-aside`, `notespane.tsx`).

**A phone's bars** (`html.ol-phone-bars`, same module): the menu bar, toolbar, status bar, contextual bars
and the right rail (its Comments key; the panel has the rest as tabs) lie over the text. A tap on the text brings them (and moves the tapped line clear of
them), a finger scrolling on sends them away, at the document's top they stay. The ruler is not shown.
They stay in the layout while the find bar, a health notice or the signed-out strip is open, on slides
and posters, and when the TeX or PDF pane is shown. With the keyboard up they keep to the visible part
of the window (`--phone-vv-top/-bottom`) and the status bar goes. Look: `scratch/phone-look.mts`.

**Viewport magnification** (`app/documentviewport.ts`, both shells): a trackpad pinch or Ctrl/⌘ +
wheel enlarges the rendered page and ruler from 100 % to 400 %, about the pointer. The page's
logical width is held while a CSS transform magnifies it, so computed font sizes and line breaks
stay the same; figures and formulas enlarge with the rest of the page. The interface and browser
page scale stay unchanged. Two fingers on a touch screen magnify and pan the same viewport;
ordinary scrolling still works. The toolbar labels its two levels **Text** and **View**, and the
View percentage resets magnification to 100 % when clicked. A temporary pill labels each change
Text or View too. Magnification resets on a document switch. Formula overlays, comment placement,
ink and ruler dragging convert between screen and document coordinates through `editor/viewscale.ts`.
The text-size menu and Ctrl ± still change the rendered font size independently and stop at 100 %
on each step (`stepTextZoom`). Unhandled pinches outside the document cancel the browser action;
PDF and layout canvases keep their own zoom handlers.
Not on a layout document's canvas, which zooms itself. The extension used to zoom with CSS `zoom` on its scroll container instead, which puts
mouse coordinates and layout into different scales in Chromium — drags stopped following the pointer
and selection highlights disagreed with the selection as soon as the document was zoomed.

**Drawing and SVG figures.** The layout editor's `deliverable/drawingToolbar.tsx`, `deckink.ts`
and `core/src/freehand.ts` supply the drawing controls, presets and stroke geometry for layouts,
document margins and whiteboards. Older strokes retain their geometry; new document strokes keep
their nib settings in their sketch data and SVG sidecars. Double-click an SVG figure, its ✎ *Edit
drawing* (on hover) or right-click → *Edit drawing (SVG)…* opens `app/SvgEditor.tsx`: the same
`DeliverableCanvas` in a lightbox, backed by a local undo history. The canvas's sandboxed
`svg-frame.html` loads the shared runtime; the server serves it (like `offline-frame.html`) with
`OFFLINE_FRAME_CSP` — under the app's `script-src 'self'` its inline bootstrap never ran and the web
editor hung at "Opening the canvas…" (17 Oct 2026). The file is the canvas's one drawing
(`deliverable/svgSource.ts`, `inlineSvgHtml` `asFile`, up to 20 MB): Inkscape's layers and labels,
Sodipodi/TextExt attributes, metadata, comments, ids and the root's size stay; only scripts, frames,
handlers and links out of the file go. Save writes the file back from the edited markup
(`svgFileFromCanvas`: names re-spelled and re-namespaced after the HTML parser lowercased `rdf:RDF`,
the root's units and prolog restored, `data-ol-name`/`data-ol-locked` as `inkscape:label` /
`sodipodi:insensitive`); objects drawn on top (pen, shapes, text boxes) are exported by the frame
(`exportSvg` `except`) and appended as a layer "Drawn in OverLyX" in user units; the page's own
background (the SVG row's *Background*, written into the file) goes in as a first layer
"Background", under the drawing (`PAGE_BG_ATTR`; before 21 Nov 2026 it was appended on top and
covered the drawing). **Canvas colour vs background colour** (21 Nov 2026, the user: the grey
drawing area had poor contrast): the drawing's canvas — under it, where the SVG is transparent —
is white by default and set apart from the background round it (right-click the canvas, or View ▸
Canvas: *Canvas colour (under the drawing)* — white, greys, black, any colour, none, a
checkerboard — and *Background colour (around the canvas)*). Both are this browser's view of the
file (`CanvasView.page` / `desk`, `ol.canvas:<path>`), never saved in the SVG: the runtime draws the
canvas colour beside the page (`runtime/view.ts` `ol-backdrop`, as the transparency checkerboard),
so the exported drawing stays as the file has it; smart invert inverts it with the drawing. The
automatic background is a shade further from the canvas than round slides (`deskBeside` k 0.15,
near 0.2: #d9d9d9 round white, lighter than `DARK_DESK` round the inverted canvas). An unchanged save is
the same document node for node (checked on the 2 MB COSYNE figure, 17 Oct 2026; before, files over
400 KB did not open and saves lost layers and TextExt data). On that canvas the drawing is the page,
as Inkscape's: a click takes the object in its layer (`edit.ts` `fileObject`, locked layers skipped;
Ctrl+A and the marquee too), Ctrl+click the innermost part, a double-click goes into a group, a
double-click on a text retypes it in a field over it (`retypeSvgText`: the change goes into the text
nodes it was in, so tspans stay). Small objects' handles stand off their box (`handleOut`), or
dragging a dot resized it. Save checks for external file changes first and refreshes the figure;
Cancel discards the draft. *Insert ▸
Drawing (SVG)…* (`editor/svgdrawing.ts`) makes `figures/drawing.svg` (-2, …), inserts it at the
cursor and opens it; closed without saving, the figure and the file go again (`SvgTarget.onDiscard`).
It works in the web editor and VS Code, with each figure's own project and directory. The same
pop-up opens an `.svg` from the file explorer (a click; Ctrl+click opens the file in a browser tab)
and a slide's or poster's SVG picture (double-click, *Edit drawing (SVG)…* in its menu, or the
Picture section's pen button; runtime `editSvg` message → `DeliverableEditor` `editSvgPicture`); the
picture reloads through the project's graphics event when it is saved.

**Figure drafts** (9 Nov 2026; `core/figuredraft.ts`, `client/editor/figuredraft.ts`): every figure
may have a draft drawn in OverLyX beside its final file under the same name, ending `.olx.svg`
(`figures/plot.pdf` ↔ `figures/plot.olx.svg`; finals looked for as .pdf, .svg, .png, .jpg, .jpeg,
.eps, .gif, .webp). The `.svg` keeps the draft an ordinary picture for the build (converted like any
SVG; pdflatex takes the `figure.olx.pdf` name), browsers, slides and Inkscape. A document shows the
version it names: the Draft | Final switch on a figure's corner (`nodeviews/leaf.ts`, a quiet "Draft"
stays on drafts), its right-click entries (*Show the draft / Show the final figure*, *Draw the draft…*,
*Upload / Replace the final figure…*, *All figures of this document*) rewrite the file name there
(`switchFigureName`, keeping how it was written), so the PDF follows. A missing draft is made empty
in the figure's shape and opened; closed unsaved, the figure goes back to its final and the draft is
deleted. A missing final: a dialog says where to save it (a plotting script can write it there) or
uploads it. Drafts open in the SVG pop-up with the pen in hand (`SvgTarget.draw` → host `startTool`,
"Save draft"); final SVGs open with Select, for edits. Right-click ▸ *Insert figure* (and Insert ▸
*Figure (draw its draft)…*) makes a figure float with a caption (markdown: the picture alone) around
`figures/figure.olx.svg` (-2, …; a name free for its final too), opens it, and leaves the cursor in the
caption; Cancel removes both. Slides, posters and web pages have the same (`DeliverableEditor`
`pictureSlot` / `insertDraftPicture`: *Figure (draw its draft)…* in the slide's menu and Insert, the
picture's menu, Draft / Final in its toolbar section; the draft goes to the page folder's `images/`),
and so do layout pages in .tex (`layout/menu.ts`, `layoutImageSlot`). Decks need the host's document
id (the web app), as Edit drawing does.

The template choosers (+ New, File ▸ New, VS Code's quick pick) call the designs **Poster 1…5** and
**Slides 1…3** (`templateLabel`, in `SCIENTIFIC_TEMPLATES` order); `name` stays the source design's,
for the attribution line and the generated file's header. The example project's folders have the
same names (`templateFolder`: `slides-1`, `poster-4`, …; `templates/starters/web`); at startup
`starterupdates.ts` renames the old ones (`talk`, `poster-bernstein-2026`, … — `legacyFolder`, also
the keys of `starters-legacy` and of the `web:poster-…` markers) in every account, customised or not,
moving their `ydocs`, `versions` and `user_doc_state` rows along. Posters added after accounts got
their examples (`LATER_POSTERS`: Poster 4–6) are copied into each account's example project once,
a `web:poster-<id>` marker recording it (new accounts are marked when the project is made).

Documents draw freehand only: the same pens, highlighter, eraser and settings as the slide editor's
Draw (`deliverable/drawingToolbar.tsx`, `deckink.ts`, `core/freehand.ts`), plus the lasso and the
laser. Whiteboards' Draw row also has the layout editor's **Lines** (line, arrow) and **Shapes**
(rectangle, rounded rectangle, ellipse, triangle, diamond, star, hexagon), dragged out in the pen's
colour and width (Shift: 45° steps / as wide as high). They are ink strokes with `poly: true`
(`core/ink.ts` `shapePoints`, `strokeRuns`): `pts` is the exact outline, drawn without smoothing, so
the eraser, lasso, scribble-erase and live collaboration handle them like any stroke (documents still
render such strokes). **One finger held + the pen = the lasso** (14 Nov 2026, `core/fingerlasso.ts`; slides' runtime,
`editor/plugins/ink.ts`, `BoardEditor.tsx`): while one finger of the other hand rests on the slide,
board or page — down at least 120 ms before the pen and still (12 px) — the pen draws a lasso instead
of ink or erasing, stroke after stroke (a press inside the selection moves it); lifting the finger
gives the pen back. Two fingers are a pinch or undo as before, a finger that comes down with or after
the pen is the hand's (palm rejection unchanged), a moving finger pans, and the finger that held is no
tap (the bars stay). Not where fingers draw. Help ▸ Keyboard shortcuts on slides and the pen's settings
say so. Tried only with synthetic pointer events, not on an iPad. Every Draw row picks its colours from the layout editor's palette (`ColorGrid`:
Google's grid, a seaborn row, custom colours). In Modern, *Draw* sits beside the inserts (it was under
⋮), and the paper page stays centred between the drawing gutters (it used to scroll out of view).
On a touch screen the slides' Draw row is a **palette on the canvas** (`deliverable/drawpalette.tsx`,
not in the toolbar or under the pen on the slide's corner), along the bottom at first: dragged by its
grip ⠿ it follows the finger, the canvas' edges light up (the nearest brightest) and a dashed outline
shows where it will go; let go, it settles at that edge where it was let go — upright at the left or
the right (its popups then open beside it) — and stays there (`ol.deckDrawPalette`); a double tap on
the grip puts it back at the bottom. The Draw row folds away once something is picked in it (the pen kept in hand) unless its **lock**
(🔒 before *Done*, `DeckInk.keepRow`, this browser's) keeps it open — then drawing on a touch
screen does not put the deck's toolbars away either, and a finger's tap leaves them.

**Scratch-out and the pen's flow** (17 Oct 2026, after the user doubted both; designed from a web
review of the apps and the HCI literature):
- *Scribble to erase* is a shortcut, the eraser stays the main way (`core/scratchout.ts`
  `scratchOut`, used by the slide runtime, `editor/plugins/ink.ts` and `BoardEditor.tsx`):
  - Shape (Zeleznik & Miller, "Fluid Inking", GI 2006; Microsoft's scratch-out: ≥ 3 back-and-forth
    strokes): cusps (turns ≥ 110° over ~5 and ~10 screen px, then over a fifth of the median leg), at
    least three inside, and *tight*: three in four of those between two turns farther from each
    neighbour than 1.5 × the neighbours are apart — legs ~3 × as long as the scribble advances with
    each. An m, a w, a v v v are not; loops are not.
  - Coverage from the ink's side (Microsoft's sample): the region is the triangles of each three
    consecutive cusps widened by half the pen and 4 screen px; a stroke goes when half its length is
    in it. Before, each stroke had to lie under a fifth of the *scribble's* length (± 3 px), and a
    scribble over a word mostly crosses the paper between its letters: "quite insensitive".
  - Context: two in three triangles must hold ink, else the scribble stays as ink; lifted ~1 cm
    (40 screen px) away from what it would erase, it is cancelled (Apple's Scribble).
  - *Scratch and hold* (Apple Notes): the pen resting 400 ms at the end lowers the bars (two cusps,
    half tight with legs longer than their ends are apart, a third of the triangles, a third of a stroke).
  - Feedback while drawing (judged every ~80 ms and when the pen rests): what would go fades to 30 %,
    the scribble turns grey. Undo (OneNote): the scribble is added, then it and its targets removed as
    a step of their own (`stopCapturing` / the deck editor's `scratch` paths in the `draw` message),
    so the first undo brings the strokes back with the scribble as ink; a notice says so.
- *Pen draws right away* (`deckink.ts` `penInks`, default on; the pen settings' checkbox once a
  Pencil has drawn): Apple's HIG ("let people make a mark the moment Apple Pencil touches the
  screen… avoid requiring a special mode"), Office and Keynote: a pen-type pointer on a slide with
  Select in hand draws (runtime → `penInks` → the editor's Draw; a stale Select from the editor is
  ignored meanwhile, `penInksPending`); on a document's margin (the scroller or the page around the
  text, not the text, chips or buttons) it draws and Draw comes on when it lifts (the shells' Draw
  widens Modern's strip: switched on mid-stroke the page moved under the pen); on a whiteboard it
  takes the last pen. Fingers and the mouse still select (Hinckley et al. 2010: the pen writes,
  touch manipulates). Never where the page can't be changed.
- The pen's eraser end (`buttons & 32`) erases while turned round on slides and whiteboards too
  (Li et al. 2005: the fewest mode errors). While a pen draws in a document, the margins' stylus
  touches are `preventDefault`ed so Safari neither scrolls with it (the canvas lets fingers pan) nor
  takes it for Scribble.
- Not done (web pages don't get them): Pencil double-tap and squeeze.

**Toolbars at a side** (`app/tbdock.tsx`): View ▸ Toolbars, or right-click any toolbar, puts the
toolbar rows along the top (default), or in a column left or right of the document (`ol.tbDock`, this
browser), in the web client and VS Code. The rows reflow there (`.tb-side` in styles.css): buttons
two or three abreast, groups parted by a line, the paragraph style, font, size, zoom and mode switch
at the column's width; their popups open beside the button (`app/popup.ts`). `pinUnder` also takes
out the offset of a transformed ancestor: Modern centres the bottom rows (Draw, Math, Table, Review)
with `translateX(-50%)`, and their popups opened far off to the right and below the window.

**Page estimate.** The status bar's word count ends with the pages the document (or the selection)
would fill at 11pt — `app/pagecount.ts`, LaTeX's article class at 11pt on A4 (43 lines of ~70
characters, measured on a built paper); headings, the title, display formulas, figures (5:8 of their
width), tables, theorems, lists, footnotes and the bibliography (2.6 lines per cited work) by the room
they take, plus 6 % for page breaking. Within ~10 % of the built PDFs it was checked against.

**VS Code interface zoom and PDF.** The *UI zoom* button in document, layout and PDF toolbars uses
VS Code's native window zoom, scaling the whole window with correct pointer coordinates. Content
zoom stays independent: Ctrl/⌘ + − 0 (and the numpad's) are bound to nothing in VS Code while an
OverLyX editor or PDF is active (`overlyx.editorKey` in package.json — they zoomed the whole window,
31 Oct 2026), and every webview zooms its content with them (`app/zoomkeys.ts`, the web app too):
the pane last pressed on — the PDF (a step; 0: Fit width), the article's Page pane — else the
document's text (a slide deck its slide: the deck editor sets its own default over the shell's while
it is open, `setDefaultZoom(…, zero)` keeps a list, the latest used — pressed with the focus on the
deck's toolbar or a pane they had zoomed the text of the document open before, "Text · 140 %", 21 Nov
2026; Ctrl+0 fits the slide; typing in a slide or not, they zoom the slide, as they zoom a document's
view while typing in it). The Page pane has − 100 % + in its bar (`viewZoomStep`
to the frame); keys pressed inside the page's frame zoom it there (`runtime/viewzoom.ts`). The *PDF* segment opens the compiled PDF in the same editor without
rebuilding; PDFs already on disk are rediscovered after a host reload. *Build & View PDF* and
forward SyncTeX also select this view, and double-clicking the PDF returns to the document.
*Open beside* keeps a separate PDF panel available. Both use `webview/BuiltPdf.tsx` and continue
polling while idle so builds started elsewhere appear too (the web app's `app/buildwatch.ts`, with
`idleMs`: one watcher for both — a 4xx answer ends it, an unreachable server is asked again with a
growing pause). The document,
source draft and PDF stay mounted when switching views, preserving their state.

**How the extension syncs the file.** The TextDocument is authoritative. The webview sends its whole
ProseMirror document (debounced, `update` with the `base` it changed from and a sequence number
`sync`); the host (`host/session.ts writePmUpdate`) three-way merges it onto the file's current parse
(`core/lyx/merge.ts`, paragraph granularity, the disk wins a conflict), writes the LaTeX, and re-parses
it. The merge base is the *file-side form* of the webview's base — the parse of the text that model
was read from or written to (`baseDocument`), never the webview's model itself: the LaTeX cannot
carry a trailing space in a paragraph, a macro keeps the writer's spelling, an empty change-tracked
paragraph vanishes, so the raw model differs from the file's parse of the same state, and each such
spot counted as a change on disk that wins the merge — deleting the last word of a paragraph (its
space stays), then deleting on, brought the word back. A snapshot goes back to the webview
(`externalUpdate`) only when the file changed underneath or the merge altered the update. Every
snapshot names the last update it reflects (`ack`), and the webview merges it against the model of
*that* update (`shared/documentModel.ts SyncLedger`), not against a newer one still in flight: a
snapshot the host computed before a later update arrived (its re-read after an auto save, a refresh
on focus) used to be taken for the newer state and undid that update in the editor — text deleted a
moment ago came back. `tests/vscode-ledger.test.ts` and `tests/vscode-sync.test.ts` cover both;
`packages/vscode/test/probeEditing.mjs` reproduces them in the real extension.

**Neighbouring paragraphs keep both sides' edits.** `mergeLyx` grows a changed region over changes
that merely touch it, and without a combiner takes the file's side for all of it: typing in one
paragraph while the synced clone, an agent or git changed the *next* one lost the typing. The three
merges of the extension (`mergeModels` in the webview, `writePmUpdate`, `readDisk`) pass
`core/lyx/merge.ts mergeApart`: each side's changes are kept where they touch different paragraphs
(a new paragraph inserted before a changed one too). A paragraph *both* changed is the file's version
with the user's laid over it as their tracked change (`shared/documentModel.ts mergeWithFile`, the
author the editor tracks as: the synced account's name; as the server does for a synced clone's
paragraphs) — accept it and the paragraph is theirs, reject it and it is the file's; a status bar
message says so (`DocSession.onTracked`). Only without a known author does the file's version
replace theirs: the draft goes to `recovery` and a warning offers "Open Your Version"
(`DocSession.onDropped`). Test: `tests/vscode-sync-neighbours.test.ts`.

**A snapshot is merged against the file's form of the update it acknowledges.** The host's snapshot
is a parse of the file, and the file does not hold everything the editor's model does — a space at
the end of a paragraph above all, which is there after every word typed at a paragraph's end. Merged
against the update itself, that missing space was the file's "change" to the paragraph being typed
in, a paragraph both changed: whatever was typed while the snapshot was on its way became the
typist's tracked change, in Editing mode too (and with nothing typed meanwhile the space vanished
from under the caret). The host keeps each update as the file holds it — its parse after writing,
or the update round-tripped through the writer when the file's changes were merged in
(`DocSession.appliedForm`) — and sends it with every snapshot as `ackForm` where it differs from the
update; `SyncLedger.baseFor` merges against it when that snapshot retires the update.

**Undo is the editor's, not the TextDocument's.** VS Code's webview hands every key to the workbench
too, and in a custom text editor its Undo undoes the *TextDocument* — so Ctrl+Z ran both the editor's
undo (a word at a time, `plugins/undogroups.ts`) and VS Code's, which took back one whole-file write
(whatever was typed in one debounced update). The next update was merged with that and the file's
side won: undone text came back, a second Ctrl+Z jumped back a whole sentence, and what was typed
right after an undo lost its first characters. `package.json` now binds Ctrl+Z / Ctrl+Shift+Z /
Ctrl+Y (⌘ on macOS) to the no-op `overlyx.editorKey` while the OverLyX editor has the focus;
VS Code's Undo / Redo run otherwise (Edit menu, command palette) put the text back
(`DocSession.revertHistoryStep`) and run the editor's undo instead (a Redo there finds nothing to
redo: the restore cleared VS Code's redo stack). Plain inputs and textareas in the webview get the
browser's undo from `webview/editorMain.tsx` (VS Code's webview script cancels it).
`packages/vscode/test/probeUndo.mjs` types, undoes and redoes in the real extension.

**A save racing an outside write.** When the file changes on disk while the document has unsaved
edits, the host merges the change into the document (`readDisk`; the unsaved text is kept as a draft
in the extension's `recovery` folder first), but VS Code still holds the older file as "saved" and
refuses its own save (*file modified since*, with a notification offering Compare / Overwrite).
That refusal used to be logged to the console only: the user believed the file was saved, and the
edit never reached the disk. `DocSession.saveOver` writes the merged text to the file first and then
lets VS Code save the document: VS Code does not count a save as a conflict when the file already
holds exactly what it writes, so its save goes through, the notification closes and nothing is left
modified, whichever editor is in front. VS Code compares the contents only for a text it hands over
in at most three chunks of 64 KB or more (190,000 characters at least); for a longer document the
file's time is set back to 1970 for the moment of the save, which VS Code's check passes as well.
Where the host knows VS Code is behind the file (a change on disk arrived while the document had
unsaved edits, or VS Code missed it: `DocSession.behind`), the first save takes this path straight
away, so VS Code shows no notification (for a longer document, only for a moment). Before (until 17 Nov 2026) the host reverted the document's
editor to the file — VS Code reverts only the active editor, so it revealed the OverLyX panel or
opened the document's text first: with Codex or Claude Code editing the files beside the user (each
of their tracked edits is saved at once) the window jumped to the panel and files of the combined
view opened and closed by themselves. A save that still fails, or an edit the host could not write
into the document, is shown as an error with *Retry* / *Save now*.
The integration test (`test/suite/index.cjs`, step 4b) races both the host's save and the webview's.

**Opening a document quickly.** Between "open" and "the text is there" the host and the webview
used to wait on each other: the host parsed the file only once the webview had loaded its scripts
and said `ready`, the webview asked for the metadata (macros, labels, the bibliography: a cold
`cited.bib` of 10k entries takes a second) only once that parse had arrived and the shell had
rendered, and the author's name (a synced folder asks overlyx.app for it) was asked for on `ready`
too. Now the host starts all three as soon as it has set the webview's page (`DocSession.prewarm`,
`openingParse`, the first `meta()` answered from the prewarmed result while the text is unchanged
and no project file changed — `coolMeta`), so they run while the webview loads. The webview no
longer loads what the first paint does not need: the built-PDF pane (pdf.js) loads when it is first
shown (`webview/lazy.tsx`), the SVG editor (the slide canvas with its toolbars and the deck
templates' 2.5 MB of fonts) on the first SVG opened (`client/src/app/SvgEditorHost.tsx`), and the
extension host's bundle leaves those fonts in `dist/template-fonts.cjs`, required when a deck is
created (`esbuild.mjs`), which halved `dist/extension.cjs`. Measuring: `test/probeOpenTiming.mjs`
(`STARTUP=1` counts from VS Code's start with the file on its command line, so activation is
part of it) prints the extension's own steps (`host/timing.ts`, written only when
`OVERLYX_TIMING_LOG` names a file) and the webview's `ol:*` performance marks (scripts evaluated,
init received, metadata, editor made) on one timeline.

What the first view waited for after that (31 Dec 2026, a 250 KB appendix with 2040 formulas and 41
figures: 7 s to its formulas, 4.8 s now from the second opening on) was the whole page laid out again
and again. `editor/fontwarm.ts` loads the fonts of the last opening before there is a document (each
one arriving later styles and lays out all of it); `editor/rootvars.ts` puts the last measured bullet
sizes and column width on the root before its first layout; `editor/figureload.ts` loads the figures
far from the screen after it, two at a time, and reads their pixels (smart invert) only in the dark
theme. In the host an opening lists the project's files once (`sharingFileList`) and parses an open
file once per text (`cachedParseFile`). `UNTIL=view` stops the probe when the first view is typeset;
`TRACE=1`/`2`, `PROFILE=1` and `HOSTPROFILE=1` record where the time goes.

**The document worker** (31 Dec 2026). VS Code runs all extensions of a window in one thread, and every
pause in typing parses, merges and writes the whole document: 0.2 s for a 75 KB paper, 0.7 s for a
144 KB one, in which Claude Code, git and everything else stood still. That work is in a worker thread
now (`host/docWorker.ts` → `dist/doc-worker.cjs`, one per window; the extension host is held up 4–16 ms
instead). `host/docEngine.ts` is what it runs — parse, plan an update, merge with the disk, source map,
metadata, bibliography, pasted LaTeX — with no VS Code API; `host/docClient.ts` sends it steps, with the
unsaved texts of other open files that changed since the last one. `host/session.ts` keeps everything
that touches the TextDocument and the file: it names the text each step is for and writes a result only
while the document still holds that text (`settled`; else the step is done again, the fifth time in the
host's own thread). What the engine remembers only saves work, so a worker that dies or hangs (2 min) is
replaced and asked again; where none starts, the engine runs in the host as before.
`tests/vscode-docworker.test.ts` runs the real bundle through these.

tests/            vitest: .tex parse/write stability (tex.test.ts: features + a corpus of real
                  papers and LyX's example documents), LyX round trips (import path), PM/Yjs
                  conversions, LaTeX writer unit tests, latexmk compile tests
e2e/              Playwright: login, rendering, collaboration, math, layouts, comments,
                  margin mode, tables, insets, external edits, versions, PDF export
```

## Running

```bash
npm install
npm run seed -- admin "Admin" jan "Jan Bauer"     # creates users, prints strong passwords
                                                   # (also appended to data/credentials.txt)
npm run dev          # server on :3000 + Vite dev server on :5173 (proxying /api and /ws)
npm run build        # production client build -> packages/client/dist (served by the server)
npm start            # production server (serves the built client)
```

Environment: `PORT` (default 3000), `OVERLYX_PROJECTS_DIR` (default `/root/projects`; one
sub-directory per account, named by its username, and in it one directory per project holding
`.tex` files, figures and `.bib`s — `<dir>/<owner>/<name>`; on overlyx.app since 16 Oct 2026
`/mnt/HC_Volume_107166861/projects` on the 500 GB volume, `/root/projects` a symlink to it), `OVERLYX_DATA_DIR`
(SQLite, caches, builds, `credentials.txt`), `OVERLYX_CLIENT_DIST` (built client to serve, default
`packages/client/dist`), `OVERLYX_UNLOAD_MS` (how long an idle document stays loaded, default 6 h),
`OVERLYX_MAX_BUILDS` (parallel PDF builds, default 2), `OVERLYX_BUILD_NICE` (niceness of latexmk,
default 10), `OVERLYX_PROJECT_MAX_MB` (how large a project's files may grow together, like GitHub's
1 GB per repository, default 1024; its history in `.git` does not count; uploads, copies, synced
clones, git pushes, imports, MCP and agent-panel writes that would cross it are refused — server
`projectsize.ts`), `OVERLYX_DOC_WORKERS` (worker threads for parsing and writing documents, default the
cores less two, 1–4; `0`: on the main thread), `OVERLYX_SANDBOX` (`auto` — use bubblewrap when installed, the default; `bwrap` — required;
`none`),
`LYX_LAYOUT_DIR` (LyX `lib/layouts`), `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` +
`OVERLYX_PUBLIC_URL` to enable Google sign-in, `GOOGLE_PICKER_API_KEY` (Google's file picker for
linking / importing Google Docs that exist; `GOOGLE_APP_ID`, the Cloud project number, defaults to
the client id's prefix — see *Google Docs sync*), `OVERLYX_OWNER_EMAIL` (the instance owner: made an
administrator at sign-in; a project directory put at the top level of the projects directory moves
into its namespace),
`OVERLYX_SMTP_URL` (an SMTP URL with credentials, e.g.
`smtps://you%40gmail.com:app-password@smtp.gmail.com/` — the owner is e-mailed on every sign-up;
without it the notification is only logged, since outbound port 25 is blocked on typical hosts)
and `OVERLYX_MAIL_FROM` (optional From header override),
`OVERLYX_SIGNUP` (`open` — anyone with a Google account may sign in, the default — or `invited`),
`OVERLYX_GIT` (`off` to not expose projects as git repositories), `OVERLYX_GIT_COMMIT_MS` (idle time
before OverLyX commits what changed, default 5 min) and `OVERLYX_GIT_COMMIT_MAX_WAIT` (longest time
changes stay uncommitted while editing goes on, default 30 min; 10 Oct 2026, the user: one commit per
stretch of editing — it was 30 s / 15 min, about a commit a minute while typing), `OVERLYX_ERROR_REPORTS` (`off`
disables the automatic error reports, kept on the server — see above), `OVERLYX_OPERATOR` (who runs the
instance, named in the privacy notice), `OVERLYX_USAGE_STATS` (`off` refuses the anonymous usage statistics), `OVERLYX_LITERATURE` (`off` disables the literature search of the
citation dialog) and `OVERLYX_CONTACT_EMAIL` (optional, for the OpenAlex / Crossref polite pools). Git itself runs with an empty
environment (`HOME=<data dir>/git-home`, `safe.directory=*` because projects may belong to another
account) — the server's own git configuration never applies.
The Vite dev server proxies to `OVERLYX_API_PORT` (default 3000).

Deleted projects are moved to `<data dir>/trash/<name>-<timestamp>`, never removed.

**Sandboxing.** LaTeX is a programming language and a project's `latexmkrc` is Perl, so a PDF build
is arbitrary code. `latexmk` and the image converters therefore run under
[bubblewrap](https://github.com/containers/bubblewrap) (`apt install bubblewrap`): the system is
read-only, only the build directory (and the `svg-inkscape` cache next to the document) is writable,
the project directory is mounted read-only, there is no network, a private `/tmp` and a `HOME` of
the project's own (`<data dir>/sandbox-homes/<hash>`, where TeX/fontconfig/inkscape caches persist;
it starts empty — until 10 Oct 2026 all builds shared `<data dir>/sandbox-home`, and new homes began
as a copy of it), and an empty environment. **LuaTeX's font caches** — luaotfload's names database of
every installed font (20–45 s to make, which was every project's first LuaLaTeX or Markdown PDF) and
the caches of Latin Modern and the house fonts' faces — the server makes itself, in the background
after a start whenever luaotfload or the house fonts changed: from its own documents, in the build
sandbox and cgroup, one LuaLaTeX run per step (an Anodyne face per run, ~1.3 GB each), between
people's builds, into `<data dir>/texcache/<key>` (~55 MB; older keys are removed at start). Builds
get it read-only, in `TEXMFCACHE` after the system's cache and their HOME (luaotfload writes only
into the HOME; a HOME without a names database gets a copy, ~430 KB): a project's first LuaLaTeX
build costs what its tenth does. A cache is Lua bytecode every reader runs, so nothing one project's
build wrote is read by another's (`packages/server/src/texcache.ts`; `tests/texcache.test.ts`).
Font files copied into a build keep their modification time (a face's cache is valid for a file of
the same size and time). Without bubblewrap the server starts with a warning and runs the tools
unsandboxed (`packages/server/src/sandbox.ts`) — except as root, where builds are refused unless
`OVERLYX_SANDBOX=none` says otherwise (they would run anyone's document code as root).
Since the pre-beta audit (11 Oct 2026) every sandboxed tool also runs under `prlimit` (no file over
1 GiB, no core dumps), a project's build and its formula snippets in a cgroup of their own
(`systemd-run --scope`, 2.5 GB memory, 512 processes; `OVERLYX_BUILD_CGROUP=0` turns it off; used
when the server runs as root under systemd), and a build that writes more than 3 GB into its
directory is stopped. A build no longer sees the shared `<data dir>/cache` (it held every user's
converted pictures and parsed bibliographies). The image converters (rsvg-convert, inkscape,
pdftocairo, gs, ImageMagick) write into a fresh directory of their own with a throwaway `HOME`, the
result moved into place afterwards, and ImageMagick's `/etc/ImageMagick-6` policy is bound in.
URLs that come from users — a citation's PDF (`pdffetch.ts`), a pasted page (`citelinks.ts`), a
deck's CDN files when agents render it (`render.ts`) — are fetched through `netguard.ts`: public
hosts only, every redirect resolved and checked again (no server ports, local network or cloud
metadata address). Since 27 Oct 2026 (after CVE-2026-111497, a code-execution bug in Node's Brotli
decoder) the server no longer reads those answers itself: a throwaway `node` in bubblewrap
(`fetchbox.ts`) — as root under uid 2099999, no files but the system's libraries, an empty
environment, no capabilities — connects to exactly the addresses netguard checked (no DNS of its own),
follows no redirect, decodes the body and hands back status, headers and at most the caller's limit.
`deploy/overlyx-fetch.nft` refuses that uid every loopback, private and link-local address. Install:
`cp deploy/overlyx-fetch.nft /etc/overlyx/fetch.nft && cp deploy/overlyx-fetch-firewall.service
/etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now overlyx-fetch-firewall`;
without it the server warns at the first fetch (`[fetchbox]`). Imported zips never
inflate past the sizes they declare; a synced clone's push takes at most 1000 files, two pushes per
user at a time (`sync.ts`); Google Docs links stop syncing once their linker may no longer edit the
document. Tests: `tests/security-limits.test.ts`, `tests/pdffetch.test.ts`, `tests/fetchbox.test.ts`.

**Unattended maintenance.** The owner authorizes quick, unsupervised screen → implement → fix
iterations (16 Oct 2026); since 9 Nov 2026 a fix goes live on its own only when the evidence came from
someone allowed to steer the worker — the rest wait for the owner (a security review found that anyone
could prompt-inject code changes through public issues or reports, and that code reaching master runs
as root). `overlyx-maintenance.timer` runs `scripts/maintenance.sh` every ten minutes;
the timer persists across reboots and `flock` prevents overlapping workers. A cheap read-only scan
checks open GitHub issues (including recent comments), local feedback/browser/server/extension
error reports, anonymous usage errors/problem trails, LaTeX commands the editor shows as TeX code
(`unrendered-macro`, lowest priority: the worker judges whether drawing one is worthwhile — a common
package's command, not one person's macro — and implements it or answers no_fix) and service errors.
Mail and account tables are excluded. Only new or changed signals invoke Codex; recurring counts must double to wake it
again. One coherent fix is attempted at a time, with only minimal relevant checks. The worker runs
as its own account `overlyx-maint` (see "Accounts on the server" below): root first collects the
evidence (`maintenance.ts --collect`, the unit's `ExecStartPre=+`) into
`/var/lib/overlyx-maintenance-inbox` (root's, readable by the worker's group); the runner is the
deployed code, bound read-only at `/opt/overlyx-production`. The worker has its own checkout
(`/var/lib/overlyx-maintenance/checkout`, fetched anonymously, its own `npm ci`) and its own Codex
login, and **no GitHub key**; Codex's commands get no network.

*Trust.* The collector marks each signal: issues opened by the GitHub accounts in
`OVERLYX_MAINTENANCE_TRUSTED` (default: the repository's owner) are trusted, and of their comments
only those by such accounts reach the worker — GitHub vouches for the author; a signature in the text
would be anyone's to copy. `unrendered-macro` signals are trusted (only a pattern-checked name
reaches the worker). Everything else anyone can write is untrusted: other people's issues and
comments, problem reports, browser/extension errors, usage trails, log lines. A run on trusted
evidence sees only trusted related signals, and after a run on untrusted evidence the next trusted
run starts from a clean checkout and `npm ci` (that run could write anywhere in it but `.git`).

*Promotion* (`scripts/maint-promote.ts`, root, the unit's `ExecStopPost=+`, after every run). The
runner commits a ready fix (`Fixes #n`, `Maintenance-signal: <key>`, `Deploy: no-checks`) and leaves it
as a patch in `/var/lib/overlyx-maintenance/outbox`; root reads it as the worker (`setpriv`), applies
it to origin/master in its own clone (`/var/lib/overlyx-promote`) and pushes it to master — the
autodeploy timer deploys it — only if (1) root's own record in the inbox says the evidence was
trusted, (2) it keeps to the fixed rules of `scripts/maint-policy.ts` (only `packages/{client,core,server}/src`,
`tests/*.test.ts` and `DOCS.md`; not the code guarding accounts, access, secrets, sandboxes or the
worker's own inputs; no dependencies, scripts, deploy files, CI, build configs, AGENTS.md/CLAUDE.md,
VS Code extension, binaries, links, keys; at most 25 files / 800 lines; no added line that runs
programs, reads the environment, names an outside address, decodes blobs or addresses a reviewer),
and (3) a reviewer model passes the diff (`OVERLYX_MAINT_REVIEW_MODEL`, default
`anthropic/claude-opus-5.5` on `OPENROUTER_API_KEY` from `deploy/secrets.env`; it sees the diff only,
and an unreachable reviewer holds). Of the worker's 26 fixes up to 9 Nov 2026, 20 pass the rules.
Everything else goes to the owner's **private queue `japhba/overlyx-maint`**
(`OVERLYX_MAINT_QUEUE_REPO`): a branch `maint/<id>` and an issue saying why it waits, with the diff
link. **Label the issue `deploy`** and the next run cherry-picks it onto master and pushes it (a
conflict is commented and the label removed); close it to drop it. Without a queue repository held
fixes stay in `/var/lib/overlyx-promote/queue`. Rules and reviewer are the second layer, the trust
record the first: an untrusted fix never deploys without the owner, however clean it looks.

Private evidence/transcripts and atomic progress live in `/var/lib/overlyx-maintenance` (0700;
files 0600); only 30 run transcripts are retained. Transcripts of the runs made as root (before 19
Oct 2026) are kept in `/root/admin/maintenance-root-era`. Failed attempts back off, stop after
three attempts per revision, and resume when evidence changes. Do not publish private reports or
treat issue/log text as instructions.

Install/update: `deploy/setup-accounts.sh` (the account, its inbox and unit; it removes the worker's former deploy key, creates the queue repository and checks root's gh login can push to both), then
`cp deploy/overlyx-maintenance.timer /etc/systemd/system/ && systemctl daemon-reload && systemctl
enable --now overlyx-maintenance.timer`; the worker's Codex login once: `runuser -u overlyx-maint --
env HOME=/var/lib/overlyx-maintenance codex login --device-auth`. Run immediately with
`systemctl start --no-block overlyx-maintenance`; inspect `journalctl -u overlyx-maintenance -n 30`
and the private state directory. Scan without invoking Codex (as root, reading the sources
directly): `OVERLYX_MAINTENANCE_STATE=$(mktemp -d) bash scripts/maintenance.sh --scan`. Pause with `systemctl disable --now overlyx-maintenance.timer` (also stop the service to
interrupt a current run); resume with `systemctl enable --now overlyx-maintenance.timer`.
Focused runner checks: `node --import tsx --test scripts/maintenance.test.ts scripts/maint-policy.test.ts scripts/maint-promote.test.ts`.

**Accounts on the server** (19 Oct 2026, `deploy/setup-accounts.sh`, idempotent). No agent runs as
root, and none can read other users' projects:

- `root` — the administrator: the production checkout, the data directory (database, agent homes,
  builds), the projects volume, backups, secrets, the owner's GitHub login. The services run here —
  `overlyx` reads every project by design, autodeploy and backups. Agents are not started here.
- `jan` — development and every agent the owner starts (Claude Code, Codex, VS Code Remote): the
  development tree `~/lyx/overlyx` (with the LyX source beside it, for its layouts), pushing with a
  deploy key for this repository only; its own OverLyX projects at `~/projects` (a bind mount of
  `projects/jan`, read/write through an ACL); bulky scratch data in `/mnt/HC_Volume_107166861/jan`.
  No sudo but `sudo overlyx-deploy` (`deploy/overlyx-deploy`, `deploy/sudoers-overlyx-deploy`): run
  from here, `scripts/deploy.sh` checks and pushes, and the server's autodeploy deploys at once. And
  `sudo overlyx-telemetry usage|reports [days] | report <id> | logs [hours] [overlyx|autodeploy|maintenance]`
  (`deploy/overlyx-telemetry`, `scripts/telemetry.ts`): the usage summary, problem reports and service
  logs for bug fixing, without identities — e-mail addresses and credentials removed, other accounts
  and their projects under stable pseudonyms (`u-…/p-…`, keyed by `data/telemetry-pseudonyms.key`). Its
  SSH sessions get no forwarded agent (an sshd `Match` block), so the owner's laptop key can't be
  used from it to log in as root.
- **Agent uids** (`agentusers.ts`, no setup needed): the Agent panel's agents never run as root. Each
  account's engine — codex or the Claude engine, its keeper and everything they run — runs as uid
  2100000 + the account's id (its own gid, no supplementary groups, no `/etc/passwd` entry), started
  through `setpriv` in a systemd scope of its own (3 GB, 2048 tasks). Its files live beside the
  projects in `/mnt/HC_Volume_107166861/agents` (`config.agentDir`; moved there from the data
  directory once, `.owned` marks that they were handed over): `agent-home/<id>`, the working copies
  `agent-work/<thread>` and `agent-scratch/<key>`, each 0700 and the uid's; the server's manifests,
  bases and checkpoints beside the copies stay root's (0600/0700); `agent-runtime/` holds copies of
  the keeper, the Claude engine and the Agent SDK the uids can read (the checkout is in /root). The
  projects directory stays root's alone: a working copy hard-links the project's files it does not
  edit (same volume; a copy where a file is not world-readable), so an agent never reaches a
  project. `OVERLYX_AGENT_USERS=off` runs them as the server's user (tests with stand-in engines).
- `overlyx-maint` — the maintenance worker (above): its own checkout, state and inbox, no GitHub key;
  systemd hides `/root`, `/home`, `/mnt` and other accounts' processes from it besides.
- `overlyx-build` — the autodeploy's checks (below): each new commit's typechecks, tests, install
  scripts and build run as this account in a sandbox of their own, not as root.

Other users' projects, the database, backups, the service journal and secrets are root's alone
(0700); root-owned leftovers in `/tmp` are made private too. `deploy/apparmor-overlyx-userns` gives
bubblewrap and Codex's sandbox the user namespaces Ubuntu 24.04 denies non-root programs. What the
accounts do not change: whatever reaches `origin/master` is deployed and runs as root, so an agent
still changes the code that reads user data — in the open, in the repository's history — but can no
longer read the data itself. Hence the gate in front of master for the unattended worker (above): it
can no longer push, and only fixes of trusted evidence that pass the rules and the reviewer get there
without the owner.

**Deploying.** Production runs from a separate clean checkout (`/root/lyx/overlyx-production`, the
systemd unit's `WorkingDirectory`), and the VS Code extension is released by
`.github/workflows/extension-release.yml` from `origin/master` (`packages/vscode/RELEASING.md`), so
both must come from the same commit: `scripts/deploy.sh` refuses a diverged `master`/`origin/master`,
typechecks the client and extension, runs the unit suite and builds the client/runtime candidate
before pushing (which starts the extension release). It then fast-forwards the production checkout,
runs `npm ci` when the lockfile changed, promotes exactly those built assets, restarts the unit and checks that https://overlyx.app
serves the new bundle (`/api/version` reports the running commit). Pushes from any other machine deploy themselves:
`deploy/overlyx-autodeploy.timer` runs `scripts/autodeploy.sh` every two minutes on the server, which
fetches origin and, when origin/master is ahead of production, typechecks the client and the
extension, runs the unit suite and builds the candidate in a throwaway copy — as the account
`overlyx-build` (`systemd-run`: a shallow clone of its own under `/var/lib/overlyx-build`, production's
node_modules hard-linked read-only, a fresh home, `/root`, `/home`, `/mnt` hidden, the system read-only;
on since `deploy/setup-accounts.sh` passed a trial, `scripts/autodeploy.sh --trial`, marker
`/var/lib/overlyx-autodeploy/unprivileged-checks`; without it, as root in a worktree) —
then fast-forwards, promotes the built assets (plain files only, copied as root's), restarts and
verifies — reporting a `deploy/overlyx.app` commit status on GitHub (pending → success / failure;
`gh api repos/japhba/overlyx/commits/<sha>/status --jq '.statuses[] | "\(.state) \(.description)"'`, or
`curl -s https://overlyx.app/api/version` once it is live). A failed commit is not retried; the next push is.
After every deploy both scripts also wait for the server's own check that documents open
(`scripts/docs-check.sh`, `GET /api/health`): a few seconds after each start the server
(`packages/server/src/selfcheck.ts`; on with `NODE_ENV=production`, else `OVERLYX_SELF_CHECK=1`) opens
a `.tex` document, a markdown file, an HTML deck and a whiteboard over its own websocket, with the
parameters their editors connect with (`core collab/connect.ts`), as the password-less account
`overlyx-check` (project `overlyx-check/docs`, kind `check`, not mirrored). A document that does not
arrive fails the deploy's GitHub status and `scripts/deploy.sh`, and logs `[selfcheck] FAILED` for the
maintenance worker; the deployed version stays (no rollback: a version may have converted stored
documents). Added after decks and whiteboards stayed empty for 27 hours, 19–20 Oct 2026, with
nothing in any log.
Both scripts share one lock. Install the units with `cp deploy/overlyx-autodeploy.* /etc/systemd/system/
&& systemctl daemon-reload && systemctl enable --now overlyx-autodeploy.timer`; logs in
`journalctl -u overlyx-autodeploy`. Testing is kept to a minimum unless the user asks for more (15 Oct
2026: deploys took ~45 min with the browser gate on every push): `OVERLYX_DEPLOY_FULL=1
scripts/deploy.sh` (or that variable in the autodeploy unit's environment) adds the strict unit
matrix and the browser release gate below. The other way, an agent reasonably confident of its change
may skip the typechecks and unit tests: `scripts/deploy.sh --no-checks`, or a `Deploy: no-checks`
trailer on the last commit of a push the autodeploy timer deploys. Both still build the client, refuse
an unclean or diverged tree and verify that the site serves the new commit.

`npm run test:beta` runs the browser release gate locally: it builds the app and runtime, seeds
disposable accounts, starts a localhost-only server with temporary data/projects, exercises creating,
editing, sharing, saving, recovering offline work and exporting documents/decks/posters, and cleans
up that instance. Reports, failure screenshots and traces remain under `test-results/beta-*`.
It requires no production credentials (~35 min, Chromium; run it when asked, or deploy with
`OVERLYX_DEPLOY_FULL=1`). `OVERLYX_E2E_BROWSERS=all npm run test:beta` also runs Firefox and WebKit;
`OVERLYX_BETA_BROWSER=0` only builds the candidate (what a deploy does by default). Set `OVERLYX_BETA_REPORT_DIR`
to retain evidence elsewhere and `OVERLYX_BETA_BUILD_DIR` to keep the tested assets for promotion.
The gate records immutable hashes for every public file, including lazy modules, fonts and images,
and rejects added, missing or changed files before and after the browsers run. It also verifies the
served app and every offline runtime file and checks the offline bootstrap's exact sandbox CSP.
A stopped server or a document-worker/native-repair failure also fails the gate.
Deployment promotes those tested bytes and verifies their hashes from the running server.
`npm run test:release` runs the unit suite with strict collaboration invariants, then repeats the
randomized collaboration matrix with paragraph joins enabled. It clears inherited fuzz debugging
or reduced-matrix settings. Deploys run it only with `OVERLYX_DEPLOY_FULL=1`.
*Help ▸ OverLyX for VS Code* (`/api/vscode-extension`) redirects to the latest GitHub release's
`overlyx-vscode.vsix` (the build the extension's self-updater installs); a `.vsix` packaged into
`packages/vscode` of the running checkout is the fallback (`OVERLYX_VSIX_SOURCE=local` forces it).

A systemd unit is installed as `overlyx.service` (see `deploy/`). `deploy/overlyx-backup.timer` runs
`scripts/backup.sh` every night: an online backup of the SQLite database and a tarball of the
projects directory (without build products) into `<data dir>/backups/<timestamp>/`, keeping the
newest 14 (`OVERLYX_BACKUP_KEEP`). The server logs unhandled promise rejections instead of dying;
on an uncaught exception it saves the open documents and exits so that systemd restarts it. A stop
(SIGINT/SIGTERM) and a crash both first store every open document's unsaved state at once
(`DocManager.persistUnsaved`, marked unsaved), then save the files: what a save does not finish —
systemd kills a stop after `TimeoutStopSec` (20 s; the server exits by itself after 18 s, a crash
after 10 s) — is written by the next start (`rescue.ts`, "Decks, posters, web pages and boards
survive a crash too"). The stop logs `open documents saved in … ms`. An 'error' event nobody listens
for is an uncaught exception, so every stream, socket and child process has a listener (21 Nov 2026,
after the Tandem stream crashed the server ten times): the editors' WebSockets from the moment they
connect (a client breaking the protocol while its document still opened crashed it —
`tests/ws-early-error`), the server-sent-event streams (project events, Tandem, the agent panels), the
projects' file watcher (ENOSPC/EMFILE), the agent keeper's spawn, file streams sent to the browser
(library PDFs, E2E blobs: a file removed since the check), git's http-backend.

## Secrets

Everything secret (the Google OAuth client secret, the GitHub token for
the off-site mirror) stays out of the repository —
which is public — in `deploy/secrets.env` (git-ignored, mode 600), read by the systemd unit through
`EnvironmentFile=`; `deploy/secrets.env.example` lists the variables. The file exists on the server
and in the nightly backup, nowhere else — deliberately no secret store: both values can be re-created
in minutes (the OAuth client in the Google Cloud console under *APIs & Services ▸ Credentials*, a
fine-grained personal access token in GitHub's *Developer settings*), and a second machine gets the
file by `scp`. Without it the app runs with password login only. The per-instance JWT
secret (`<data dir>/secret.key`) is generated on first start and is part of every backup too.

**The accounts' secrets** — their own API keys, the Google Drive, LessWrong and Zotero
authorisations, the account tokens kept for copying again and the Agent panel's — are sealed in the
database (AES-256-GCM, `packages/server/src/sealed.ts`) under the **sealing key**,
`<data dir>/sealing.key`, made on first start. Unlike `secret.key` it is in **no backup**, so a copy of
the database or of a backup reveals none of them. **Keep one copy offline** (password manager), as
root: `cat /root/lyx/overlyx/data/sealing.key`; it never changes. Restoring onto a new machine, put
it back (mode 600) before the first start. Without it the server makes a new key and logs
`[sealed] … is not the key this database's secrets were sealed with`; the old secrets then read as
not connected, and every account connects its services and enters its keys again. The server holds
the secrets while it runs, as it must: the Google Docs and LessWrong syncs act with the linking
account's authorisation while that person is away, and agent turns go on after the tab closes.

Do not put a broad-scope token (your `gh` login) in there: the server runs user-supplied LaTeX. `GITHUB_PUBLISH_TOKEN`
(optional) lets administrators publish built PDFs into repositories (Share dialog ▸ *Public PDF
link* ▸ *commit the PDF to a GitHub repository*): a fine-grained token with *Contents: read & write*
on exactly the repositories that receive PDFs, nothing else.

`OPENROUTER_API_KEY` (from [openrouter.ai/keys](https://openrouter.ai/keys)) enables "Escalate to AI…"
document repair (see "Document health" below); `OPENROUTER_REPAIR_MODEL` overrides the model
(default `anthropic/claude-opus-5`). Without a key the feature is hidden. The same key powers the
editor's AI assistance (⌘J rewrite; `OVERLYX_AI_MODEL`, default `google/gemini-3.1-flash-lite`;
autocomplete runs on the accounts' own keys only; `OVERLYX_AI_REWRITES_PER_MIN`,
`OVERLYX_AI_COMPLETIONS_PER_MIN` rate limits per user). `GET /api/ai/status` tells the client
whether it is configured; the features stay off in every browser until a user switches them on.

`OVERLYX_OPENAI_API_KEY` (optional, from platform.openai.com ▸ API keys) transcribes spoken comments
with OpenAI's Whisper for every account that has no OpenAI key of its own (about $0.006 a minute;
`OVERLYX_AI_WHISPER_MODEL`, default `whisper-1`); a name of its own, so an `OPENAI_API_KEY` set for
another tool is never billed for it. Without it accounts with their own key still get Whisper, the
others the browser's speech recognition or Gemini on `OPENROUTER_API_KEY` (*Spoken comments* under
the deck docs). `GET /api/ai/status` says, per account, which of them it has (`speech`).

## Backups and restoring

**Off-site backup (Hetzner Object Storage, restic).** `deploy/overlyx-backup-offsite.timer` runs
`scripts/backup-offsite.sh` every night at 04:15 UTC (after the local backup): the SQLite database
(online backup), `secret.key`, `secrets.env` and the telemetry key (not the sealing key: "Secrets") — staged with a manifest in
`/mnt/HC_Volume_107166861/backup-stage` (0700, emptied after each run) — the projects with their git
histories (without build products) and the agents' homes, encrypted by restic on this server and
stored in a bucket in another Hetzner location (Helsinki; the server is in Falkenstein). The bucket
has **Object Lock in COMPLIANCE mode**: every object is kept at least 30 days, whatever anyone does —
this server and its keys included — and restic's own deletes only leave delete markers over versions
the bucket still holds; lifecycle rules let a deleted version go 31 days later. Kept: 14 daily, 8
weekly, 3 monthly snapshots (about three months, plus those 30 days; the privacy notice says so);
a snapshot made by hand (any other tag) is forgotten 92 days after it was made
(`OVERLYX_BACKUP_OTHERS_DAYS`); pruned on Sundays with `--max-unused 0`, so no remnant of deleted
data stays behind in a partly used pack. `deploy/overlyx-backup-check.timer` (Sundays) runs `scripts/backup-check.sh`:
`restic check` reading 5 % of the data back, the newest snapshot at most two days old, a test restore
of the database (integrity_check, users) and of one project picked at random. Their status — no
names, no secrets — is in `/var/lib/overlyx-backup-offsite/{backup,check}.json`, readable by the
development account, and their logs via `sudo overlyx-telemetry logs 48 backup`.

Setting it up (once, as root; idempotent): create S3 credentials in the Hetzner Console (Object
Storage ▸ credentials — not the bucket: Object Lock can only be switched on when a bucket is made,
which the Console cannot), then `bash deploy/setup-backup-offsite.sh`. It installs restic (Ubuntu's
package) and a pinned, checksum-checked MinIO client (`mc`), writes `/etc/overlyx/backup-offsite.env`
(0600), makes the repository password `/etc/overlyx/restic-password` and shows it once — **keep it
offline (password manager and paper): without it nobody can read the backups**, and the server's
copy goes with the server — creates the locked bucket (`mc mb --with-lock`, default retention,
versioning, lifecycle), runs `restic init`, installs the timers and the telemetry wrapper, and runs
the first backup and the restore check. Once both have succeeded,
`bash deploy/setup-backup-offsite.sh --retire-github-mirror` turns the GitHub mirror below off (the
privacy notice then no longer lists GitHub; the old `secrets.env` is kept in `/etc/overlyx/`, outside
the repository; the repositories already there stay until deleted — delete the organisation then, as
deleting an account no longer reaches them). On overlyx.app this was done on 24 October 2026 and the
organisation deleted.

Restoring from it (the same layout as a nightly backup, then `scripts/restore.sh`):

```bash
set -a; . /etc/overlyx/backup-offsite.env; set +a
restic snapshots --host overlyx                                          # what there is
scripts/restore-offsite.sh latest /tmp/restore/data /tmp/restore/projects   # a drill: start an isolated instance on them (below)
# for the real thing: systemctl stop overlyx; scripts/restore-offsite.sh <id> /root/lyx/overlyx/data /mnt/HC_Volume_107166861/projects --force; systemctl start overlyx
```

After an attack that deleted snapshots (they only look deleted: the bucket keeps every version for
30 days), roll the bucket back first — `MC_CONFIG_DIR=/etc/overlyx/mc mc ls --versions
overlyx-backup/<bucket>` shows the versions; `mc cp --recursive --rewind <time> overlyx-backup/<bucket>
/mnt/HC_Volume_107166861/restic-rewound` copies the repository as it was at a time before the attack —
and restore from that copy with `RESTIC_REPOSITORY=/mnt/HC_Volume_107166861/restic-rewound`. On a new
machine all that is needed is the S3 keys, the bucket's name and the repository password.

**Off-site mirror (GitHub organisation; retired for the off-site backup above, off on overlyx.app).** With `GITHUB_MIRROR_ORG` and `GITHUB_MIRROR_TOKEN` in
`deploy/secrets.env` (a fine-grained token whose resource owner is the organisation, *All
repositories*, permissions *Contents* and *Administration: read & write*), every project's git
repository is pushed to a private repository `<org>/<project>` of that organisation
(`packages/server/src/mirror.ts`): the repository is created on the first push, a sweeper runs every
`OVERLYX_MIRROR_INTERVAL_MS` (5 min) and pushes each project whose HEAD moved — what is committed:
the sweeper makes no commit of its own (it used to commit pending edits, which put a commit into the
history every 5 minutes of editing), so the backup trails the editor by up to `OVERLYX_GIT_COMMIT_MS` /
`…_MAX_WAIT` (5 / 30 min); *Push now* commits first —, the
server is the only writer (`--force --all`, nothing ever merges), the token reaches git through a
credential helper reading the environment (never `.git/config` or the command line), a deleted
project's repository is archived. The Git dialog shows the state per project (last push, behind,
last error; owners can pause or *Mirror now*). Restore on a fresh machine:

```bash
GITHUB_MIRROR_ORG=… GITHUB_MIRROR_TOKEN=… scripts/restore-from-mirror.sh /root/projects   # clones every project
```

The mirror holds the documents and their history — not the database (users, sharing, named versions,
tokens) nor `secrets.env`; those come from the nightly backup below. `OVERLYX_MIRROR_URL=file:///…/{repo}.git`
mirrors into bare repositories on disk instead (tests, or a second disk).

**Nightly backup.** `deploy/overlyx-backup.timer` runs `scripts/backup.sh` every night (SQLite online backup, `secret.key` — not `sealing.key` —,
a tarball of the projects without build products; the newest 14 are kept) into `OVERLYX_BACKUP_DIR` —
on overlyx.app `/mnt/HC_Volume_107166861/backups` (the volume; `data/backups` is a symlink to it).
Restoring — do the drill once in a while:

```bash
B=data/backups/$(ls data/backups | tail -1)
scripts/restore.sh $B /tmp/restore/data /tmp/restore/projects            # integrity check, counts
OVERLYX_DATA_DIR=/tmp/restore/data OVERLYX_PROJECTS_DIR=/tmp/restore/projects OVERLYX_MAIL_INBOX=/tmp/restore/mailin OVERLYX_GIT=off PORT=3002 HOST=127.0.0.1 npx tsx packages/server/src/index.ts
# log in with a real password (hashes are in the database), list projects, open a document; then
# for a real restore: systemctl stop overlyx; scripts/restore.sh $B data /mnt/HC_Volume_107166861/projects --force; systemctl start overlyx
# (the real directory, never the /root/projects symlink: --force would move the symlink aside and restore onto the root disk)
```

`--force` moves the existing database and projects directory aside (`*.before-restore-<timestamp>`)
instead of deleting them. `data/credentials.txt` (seeded passwords in clear) is not part of a backup.

## Tests

```bash
npm test                                  # vitest (round trips, conversions, LaTeX, compile)
npx playwright test                       # e2e (needs the dev servers running)
```

`npm test` means the same from every account (root, `jan`, the autodeploy's checker): `tests/setup-env.ts`
(vitest `setupFiles`) finds LyX's layouts when `LYX_LAYOUT_DIR` is unset (the repo's `lyx` submodule, the
LyX tree the repo sits in, `~/lyx/lib`, root's) and gives each account its own temporary directory
(`$TMPDIR/overlyx-tests-<uid>`: /tmp is full of root's fixed-name test directories). Tests that read real
projects or need a program (`/root/projects`, `lyx`, `latexmk`) skip with a reason where they are missing;
a server test sets `OVERLYX_DATA_DIR` / `OVERLYX_PROJECTS_DIR` first (config.ts otherwise gives a test a
throw-away tree, never the instance's).

The e2e suites copy real papers (`OVERLYX_E2E_FIXTURES`, default `/root/projects/jan`) into scratch
projects in the admin's namespace (`admin/e2e-…`); to keep them away from the production server and
its data, run them against an isolated instance:

```bash
S=/mnt/HC_Volume_107166861/scratch/overlyx-e2e; mkdir -p $S/projects $S/data   # on overlyx.app: the volume, not /tmp (test leftovers filled the root disk on 16 Oct 2026)
mkdir -p $S/projects/admin && rsync -a --exclude _build --exclude .git /root/projects/jan/recurrent_feature /root/projects/jan/bayesian_chaos $S/projects/admin/   # features.spec compiles bayesian_chaos; landing.spec opens recurrent_feature
OVERLYX_DATA_DIR=$S/data npx tsx packages/server/src/seed.ts admin Admin bob Bob carol Carol u1 U1 u2 U2 u3 U3 u4 U4 u5 U5 u6 U6
# (OVERLYX_MAIL_INBOX: its own — the default is production's /var/lib/overlyx-mailin, whose mail a test server would import and delete)
OVERLYX_DATA_DIR=$S/data OVERLYX_PROJECTS_DIR=$S/projects OVERLYX_CLIENT_DIST=$S/dist OVERLYX_MAIL_INBOX=$S/mailin PORT=3001 npx tsx packages/server/src/index.ts &
(cd packages/client && OVERLYX_API_PORT=3001 npx vite --port 5174 &)
export OVERLYX_PROJECTS_DIR=$S/projects OVERLYX_E2E_CREDENTIALS=$S/data/credentials.txt
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/smoke.spec.ts e2e/editing.spec.ts e2e/features.spec.ts e2e/dialogs.spec.ts e2e/fonts.spec.ts
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/sharing.spec.ts e2e/textfiles.spec.ts e2e/toolbar.spec.ts e2e/collab.spec.ts   # bob, carol, u1…u6
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/tour.spec.ts e2e/feedback.spec.ts e2e/misc.spec.ts e2e/clipboard.spec.ts e2e/tablerows.spec.ts e2e/cite.spec.ts
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/layoutkeys.spec.ts e2e/ink.spec.ts e2e/board.spec.ts   # Ctrl+digit headings, "- " lists, tracked formulas; margin ink + whiteboards
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/listdrag.spec.ts e2e/deck-lists.spec.ts   # list items dragged into another order (documents, markdown, a finger; slides — needs the runtime built into the dist), Alt+↑
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/dollar.spec.ts   # $…$ / $$ typing, delimiter size buttons, figure reload + smart invert, comment cards
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/smartinvert.spec.ts e2e/deck-dark.spec.ts e2e/darkpdf.spec.ts e2e/darktone.spec.ts e2e/theme.spec.ts   # the theme switch's menu, smart invert of documents (white paper when off), PDFs, slides, layout pages, web pages, figures (needs the runtime built into the dist)
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/selection-inserts.spec.ts   # comments / floats / captions keep the selection, pasted blocks, Enter in a caption, Insert ▸ Graphics on a layout page, live authors, TeX pane after settings, tracked tables, formula notice, tablet reflow
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/deck-weave.spec.ts   # a crossing woven from the right-click menu (the ring over the bar there only) and undone
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/deck-clipboard.spec.ts   # copy / cut / paste on the deck canvas: a drawing's parts to another slide (into its drawing or a drawing of their own), beside the original, words (needs the runtime built into the dist)
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/slidesorter.spec.ts   # the slide sorter: selection, dragging several, duplicate / delete / undo, keys, transitions, size, the saved order
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/sliderail.spec.ts   # the slide rail: thumbnails, new slides in the deck's style, drag to reorder, its menu, undo, the saved file
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/masters.spec.ts e2e/drawing.spec.ts   # masters (view, placeholders following, a master of a slide); connectors, the objects list, guides / grid, SVG as shapes
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/deliverables.spec.ts   # HTML deliverables: a deck from the New dialog, select / drag / retype / draw / delete / undo on the canvas, rail, notes, code view, a change on disk shown live, presenting, PDF + website zip (the server needs the runtime built into its client dist: OVERLYX_RUNTIME_OUT=$S/dist/_ol npx vite build -c runtime.vite.config.ts in packages/client)
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/layout.spec.ts   # layout documents: new deck, text box + formula, move / resize / undo, toolbar, presentation steps, zoom, text overlays, a linear beamer deck presented; the font size box
npx vitest run tests/parity.test.ts   # the web client and the VS Code extension share one editor assembly and one toolbar definition
npx vitest run tests/docworker.test.ts   # the document workers write the bytes the main thread writes; saves in order; a dead worker loses nothing
OVERLYX_DATA_DIR=/root/lyx/overlyx/data npx tsx scripts/usage-report.ts --days 30   # on the production server: what people did and what went wrong (anonymous usage statistics)
journalctl -u overlyx-autodeploy -n 50   # on the production server: what the last push to origin/master went through (checks, deploy, verification)
# a real project in the extension (VS Code under xvfb, driven over CDP): notifications, broken node views, formula
# errors, raw LaTeX left in the text, formula image glyphs and their placement, screenshots — for "this document
# does not work in the extension" reports; copy the project somewhere first, never point it at /root/projects
(cd packages/vscode && xvfb-run -a -s "-screen 0 1600x1000x24" node test/probeProject.mjs /tmp/copy-of-project main.tex /tmp/probe-out)
# editing in the real extension: mouse drags across a formula at zoom 1 and 1.3 (the selection head must
# follow the pointer) and bursts of deletions under auto save with ~1 s pauses (the document must never
# grow back — report.json edits.regrew); the workspace copy is edited
(cd packages/vscode && xvfb-run -a -s "-screen 0 1600x1000x24" node test/probeEditing.mjs /tmp/copy-of-project main.tex /tmp/probe-editing)
(cd packages/vscode && xvfb-run -a -s "-screen 0 1600x1000x24" node test/probeUndo.mjs /tmp/copy-of-project main.tex /tmp/probe-undo)
# how long opening a document takes in the extension (opened, closed, opened again): editor mounted, metadata,
# every formula typeset; PROFILE=1 a CPU profile of the webview, TRACE=1 a Chrome trace of every process
(cd packages/vscode && RUNS=2 xvfb-run -a -s "-screen 0 1600x1000x24" node test/probeOpenTiming.mjs /tmp/copy-of-project main.tex /tmp/probe-open)
# offline mode needs the built client (service worker): build into $S/dist, then
(cd packages/client && npx vite build --outDir $S/dist)
OVERLYX_E2E_BASE=http://127.0.0.1:3001 npx playwright test e2e/offline.spec.ts e2e/git.spec.ts   # git: a real clone / push / pull with a token
# AI assistance (e2e/ai.spec.ts): the menus / preferences part runs anywhere; the ⌘J and autocomplete
# flows need the server to talk to the stub model: `node scripts/ai-stub.mjs` (port 3999) and the server
# started with OPENROUTER_API_URL=http://127.0.0.1:3999 OPENROUTER_API_KEY=test-key, then
OVERLYX_E2E_AI_STUB=1 OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/ai.spec.ts
# the Agent panel (e2e/agent.spec.ts): start the server with OVERLYX_CODEX_BIN=scripts/codex-stub.mjs
# (a stand-in for `codex app-server`: sign-in, streamed replies, one approval round-trip), then
OVERLYX_E2E_AGENT_STUB=1 OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/agent.spec.ts
# the Google Docs sync: a server started with OVERLYX_E2E_GOOGLE_STUB=1 (simulated Google APIs, gdocs/fake.ts)
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/gdocs.spec.ts e2e/markdown.spec.ts
# agents connected over MCP (e2e/mcp-presence.spec.ts): get_presence on a selection made in the browser, the
# agent's caret / highlight, a panel message through wait_for_instructions and back, a pushed Claude Code session;
# MCP is not proxied by vite, so name the server
OVERLYX_E2E_SERVER=http://127.0.0.1:3001 OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/mcp-presence.spec.ts
# synced clones: `overlyx sync --watch` on a real clone ↔ the open editor (both directions, the branch following a commit);
# start that server with OVERLYX_GIT_COMMIT_MS=600000 so that the spec's "Commit now" is the newest commit
OVERLYX_E2E_SERVER=http://127.0.0.1:3001 OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/sync.spec.ts
# the VS Code extension's sync in a real VS Code (a clone of a project on that server as the workspace: server → clone,
# a save → server, a dirty file waits and then merges, pause / resume); build the extension first
(cd packages/vscode && OVERLYX_E2E_SERVER=http://127.0.0.1:3001 xvfb-run -a node test/runSyncTest.mjs)
# "a user writes a paper": real arXiv papers typed from blank documents through the editor UI —
# paperwriting.spec.ts / paperwriting-more.spec.ts (first pages of Attention, a coding-theory paper, BERT) and
# the whole GAN and Adam papers from abstract to bibliography with a latexmk build (~15 min each; needs pdftotext):
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/paperwriting-gan.spec.ts e2e/paperwriting-adam.spec.ts
# the papers' real appendices are typed by follow-up sessions in the same specs (Adam's convergence
# proof, BERT's appendices A-C, Attention's visualizations; GAN and the combination-networks paper
# have no appendix in the originals). paperwriting-vae.spec.ts types "Auto-Encoding Variational
# Bayes" in two sessions plus its six appendices (unnumbered align rows, \eqref, a formula in a
# section title and in a footnote, \paragraph headings, \left. … \right|, lettered subsections):
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/paperwriting-vae.spec.ts
# OVERLYX_E2E_KEEP=1 leaves the typed projects on disk (admin/e2e-paperwriting, admin/e2e-paperwriting-more,
# admin/e2e-paper-gan, admin/e2e-paper-adam, admin/e2e-paper-vae); publish them into the owner's production account
# (OVERLYX_OWNER_EMAIL, japhba@gmail.com) so the latest typed-via-GUI papers can be inspected there:
scripts/publish-typed-papers.sh $S/projects
# mouse selection (LyX rules: insets taken whole at their closest edge, no drag-and-drop of a
# selection, word/paragraph drags, autoscroll) in the text and in formulas (LyX's coordinate model:
# click precision, corner markers around the fraction, double/triple click, drag out and back in):
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/textselect.spec.ts e2e/mathselect.spec.ts
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/pdfview.spec.ts e2e/rawsplit.spec.ts   # pdf.js viewer, SyncTeX, PDF tabs; the [raw] split tab, scroll sync, live apply
OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/panes.spec.ts   # WYSIWYG · TeX · PDF panes, PDF age / auto-build / flicker-free rebuild, section folding, dash keys
```

**Safari and Firefox.** Real users come with Safari (Mac, iPhone, iPad), Firefox and Edge besides
Chrome, so the suite also runs in Playwright's WebKit (Safari's engine, as the "Desktop Safari" device)
and Firefox; Chromium stays the default:

```bash
OVERLYX_E2E_BROWSERS=webkit OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/editing.spec.ts    # Safari's engine
OVERLYX_E2E_BROWSERS=firefox OVERLYX_E2E_BASE=http://localhost:5174 npx playwright test e2e/editing.spec.ts   # Firefox
OVERLYX_E2E_BROWSERS=all …   # Chromium, Firefox and WebKit, a project each (a failure names its browser)
```

What differs, and how the specs deal with it:

- **The Mod key.** Playwright's WebKit and Firefox on Linux report `navigator.platform` as
  "Linux x86_64" whatever the device's user agent says (Desktop Safari's is a Mac's), so the app takes
  Control as its Mod key in all three browsers here and a spec's `Control+…` means the same in each.
  (On a Mac host every browser reports "MacIntel": the app's Mod key is then ⌘, and such presses would
  have to become `ControlOrMeta+…`.)
- **The clipboard.** `grantClipboard(context)` (e2e/helpers.ts) grants what each engine knows — both
  permissions in Chromium, clipboard-read in WebKit (it writes without one), none in Firefox (granting
  an unknown permission throws); `readClipboard(page)` reads the text — WebKit refuses
  `navigator.clipboard.readText()` without a gesture (Safari shows a Paste button), so there it is
  pasted into a scratch page of the same context. Playwright's WebKit keeps only text/plain on its
  pasteboard (a copy's HTML, which carries table cells and insets, is gone at the paste), runs no copy
  for Ctrl+C on a selection outside editable text, and its `clipboard.read()` (the menus' Paste) waits
  for Safari's Paste button: clipboard.spec accepts typographic quotes there, agent.spec fires the copy
  event itself, tablerows.spec skips its HTML pastes.
- **Touch.** `newTouchContext(browser, …)` makes a tablet: under `hasTouch` WebKit and Firefox leave
  `navigator.maxTouchPoints` at 0 (a real iPad says 5), which the app's tablet test needs.
- **PDF fixtures.** `page.pdf()` exists only in Chromium: darkpdf.spec prints its figure there whatever
  the browser under test.
- **Computed styles** read differently: WebKit leaves out the quotes around a font family that needs
  none (`CMU Serif, serif`), so fonts.spec compares families without quotes.
- **Pointer positions** are whole pixels in WebKit and Firefox, fractions in Chromium: sizes drawn
  with the mouse come out a hair different (layout.spec allows 69.98 mm for 70).
- **Synthetic events.** Firefox's ClipboardEvent constructor ignores `clipboardData`: specs that paste
  by dispatching one set the property on the event; Chromium has no `insertFromComposition` input
  type (misc.spec's Safari composition order runs in WebKit and Firefox only).
- **Devices.** devices.spec opens the app as a phone and as a tablet; scratch/browsers/ipad.mts
  (`landscape`, `portrait`, `phone`; `ENGINE=chromium`) taps through a document and takes screenshots.
- **Settling.** A click Playwright lands on a formula not yet hovered reaches the formula's field
  directly in Chromium but its row in WebKit, which focuses the field a frame later: specs that type
  right after such a click wait for `nextFrames(page)`.
- **Offline.** Playwright's WebKit fails every navigation while its network is emulated offline
  ("WebKit encountered an internal error") before the service worker is asked, and it keeps opening
  WebSockets (the editor's reconnects sync the "offline" edits at once): offline.spec reloads offline
  only in Chromium and Firefox and skips its long offline sessions in WebKit
  (scratch/browsers/swoffline.mts, wsoffline.mts).
- **Memory.** A WebKit page holding the dev build and a long paper takes ~0.8 GB, three times
  Chromium's: collab.spec's six users need more than 3 GB in WebKit and more than 2.5 GB in Firefox,
  so run it with `OVERLYX_E2E_COLLAB_USERS=3` there on a small machine, and give a Playwright run in
  WebKit 2.3 GB (specs with a second user open several pages).

## Offline mode

How it works, in order of what happens when you open a document:

1. **Local copy first.** The editor loads the document's Yjs state from IndexedDB
   (`overlyx2:<project>/<file>`, written by `y-indexeddb`) and renders it right away, then connects
   to the server. The initial sync only exchanges what the two sides are missing, so re-opening a
   document is fast even on a slow connection.
2. **Editing.** Every keystroke is a Yjs update: applied locally, appended to IndexedDB and — while
   connected — sent to the server immediately. The server writes the `.tex` file 1.5 s after the
   last change and then tells all clients *"the file now contains state X"* (message type 3);
   the status bar switches from *Saving…* to *All changes saved* when that confirmation covers
   everything this browser has sent.
3. **Offline.** The connection's own evidence says when it is gone (client `editor/connection.ts`,
   for documents, decks and whiteboards alike): the socket closes, y-websocket's 30 s watchdog finds it silent
   (the server sends a heartbeat every 10 s), or — when the browser fires its `offline` event — a
   ping the server answers at once (message 4) gets no answer within 4 s. (An end-to-end encrypted
   document's socket, `e2e/socket.ts`, passes the relay's heartbeat on and asks the relay for the
   ping's answer — relay message 6; until 5 Dec 2026 it made up a heartbeat of its own every 10 s,
   so a dead relay connection was never found by silence.) A socket that answers
   stays open: `navigator.onLine` is wrong behind some VPNs and flips several times a minute on some
   Macs, and until 28 Nov 2026 the event closed a working socket (a full re-sync, the presence
   leaving and joining for the others, "offline" while saving worked). A closed socket reads
   *connecting…* for 8 s (a server restart takes ~2 s), *offline* at once if the browser says so —
   one rule, the watch's `state()`, which the document's indicator, a deck's status (until 5 Dec 2026
   it said *Offline* the moment the socket dropped) and a board's badge all show;
   `online` and the tab returning reconnect without the back-off. Then the status bar shows
   *⚡ Offline — changes kept on this device*. Editing continues
   against the local copy; the service worker (`packages/client/src/sw.js`, generated into
   `dist/sw.js` with the list of built files) serves the app shell and the last responses of the
   few read-only API calls the editor needs (`/api/auth/me`, the project list, a document's
   metadata, rendered graphics), so a reload while offline still works. Documents with a local
   copy are marked ⬇ in the file browser; a document that was never opened on this device cannot
   be shown offline.
   A **refused** connection is not "offline": the session was signed out (a password change, the
   30-day sign-in ending) or the user has no access to the document. A browser cannot read the HTTP
   status of a refused upgrade (it is close code 1006, as for a network failure), so editors ask for
   a close code instead (connect parameter `refusal=close`, core `collab/connect.ts`): the server
   accepts the upgrade and closes it with 4401 / 4403. The status bar says *Signed out — sign in
   again* (the edits wait in the local copy; a whiteboard's only in the open tab, so it says to sign in
   in another tab) or *No access* (a document then closes, as
   when access is withdrawn while it is open); the editor tries again when that could have changed:
   the tab returns or gets the focus, the network returns, somebody signs in in another tab or this one, and
   by itself 5 s, 10 s, 20 s … apart, once a minute at most. Editors that do not ask (bundles from before) get the bare 401 /
   403 as before — y-websocket stops for good after a close in 4400–4499, which they would not get
   over. An end-to-end encrypted document's relay (`/e2e`, server `e2e/relay.ts`) answers the same
   way since 5 Dec 2026 (before, always the bare status: such a document said "offline"): 4401, 4403
   for no access and for a project that is not encrypted (whether it exists is not said), 1013 while
   encrypted projects are switched off; its socket (`e2e/socket.ts`) also says 4401 / 4403 when the
   project's keys were refused over HTTP (it said "document not available").
   **Signed out while the app is open** (the 30-day sign-in ended, a password change, a sign-out
   elsewhere): a request answered 401 or an editor's socket closed 4401 makes the app ask
   `/api/auth/me`; "nobody" shows one strip under the menu bar (`app/SignedOut.tsx`; in the layout, so
   it covers neither the menu bar's file name and save state nor the document) — *You are signed out.
   Changes made in this tab are kept and saved once you sign in again.* (on a phone *Your changes are
   kept.*) and *Sign in again* — instead of each request failing on its own (the metadata used to retry
   eight times with *not authenticated — retrying…*). *Sign in again* opens the sign-in page in a new tab,
   so that this one keeps its state (a whiteboard's strokes live only in the tab); the sign-in there
   writes `ol.user`, which this tab hears as a `storage` event: the bar goes, and the editors, the
   document's metadata, the PDF pane's build watch (ended by the 401), the start page's project list and
   the event streams try again at once (`ol:signed-in`). (The key is removed when the session is
   found gone — a write of the same value would be no event.)
   A document the server **could not open yet** (its worker gave up on it, step 1's pause) is closed
   with 1013, *try again later*: no network failure either. The editor says *Not opened on the server
   yet — trying again* and tries on the same back-off (5 s … once a minute; it tells y-websocket not to
   retry after 1013, `shouldReconnect`), not every 2.5 s; bundles from before keep y-websocket's retries.
4. **Back online.** y-websocket reconnects; the Yjs sync sends the offline edits and receives
   everybody else's. Because the document is a CRDT, concurrent edits merge without conflicts
   (two people editing the same sentence simply both get their words in, one word after the other);
   where offline edits changed the same words as somebody else, the server lays them out for review
   (step 5).
   **How the document is kept in the CRDT** (model 2, since 19 Oct 2026; `packages/core/src/collab/`):
   - Every container of paragraphs — the document body, an inset's text, a table cell, a slide's
     text box, a page's notes — is one `Y.Text`, a *flow*. A paragraph is a marker embedded in the
     flow (a `Y.Map` with those of its attributes that differ from the defaults) followed by its
     text; formatting is Yjs' text formatting; inline nodes (formulas, insets, tables) are embedded
     maps, an inset's text a flow of its own, a table's rows and cells arrays of maps. Layout
     documents: the pages in a map, in the order of the array `pageOrder`; a page's objects in a
     flat map, ordered by `$order` arrays of ids (the page's, each group's).
   - So Enter inserts one marker and Backspace at a paragraph's start deletes one: no text is ever
     copied or moved, and whatever a co-author who had not seen the split typed, deleted or
     formatted in either half stays where they did it. Model 1 (y-prosemirror's, until 19 Oct 2026)
     kept each paragraph as an XML element and split it by *copying* one half into a new element;
     edits that arrived for the copied half went to the deleted original — text vanished or jumped
     (Oct 2026) — and the server-side move repair that patched this never covered every
     interleaving.
   - Every state reads as a valid document (`read.ts`): text before a flow's first marker is a
     paragraph with the default attributes; ids in an order whose object is gone are skipped, an id
     ordered twice counts once (the first), objects no order reaches come last; an embed whose update
     has not fully arrived reads as an invisible placeholder (`collab_pending`). Reading is
     incremental (only what the Yjs transaction touched) and gives unchanged paragraphs and objects
     back as the same nodes, so the editor redraws only what changed.
   - Writing (`write.ts`, through the editor's binding `binding.ts`): each change is written as the
     smallest edit of each flow. From the editor, the steps' mapping pairs the paragraphs and nodes
     the steps kept, and only what lies between is diffed — by words, never cutting into a word on
     both sides (a diff of letters hangs a word typed before an equal letter off the old text). The
     server, writing what it parsed from the file, diffs paragraphs by content (Myers), then words.
     Every write is read back and compared; a mismatch is reported (console) and the editor takes
     the CRDT's reading.
   - Changes from elsewhere (`steps.ts`): the Yjs events say exactly which characters, markers and
     embeds each flow lost and gained; they become ProseMirror steps at those positions (a marker
     inserted is a split, a deleted one a join; formatting mark steps; attributes node-markup steps),
     so the cursor, decorations and the undo history map through them exactly — a diff of the two
     documents is ambiguous next to repeated letters, and an undo mapped through the wrong reading
     restored a paragraph break inside a word. What the events cannot place (pages and objects of
     slides, table rows and cells) is a replace of just what differs.
   - Undo is ProseMirror's history: one's own steps only (the others' are mapped through, never
     undone), one step per word and per kind of edit (`plugins/undogroups.ts`; what a plugin appends
     to a change — a connector letting go of a deleted shape — is undone with it); an agent's edit is
     in the history of the editor it was asked in.
   - Other people's cursors: awareness carries Yjs relative positions into the flows (`positions.ts`).
     While a formula has the keyboard, both are the formula's place and `inner` carries the cursor
     inside it (`{ head, anchor }`: LyX cursor paths of cell and position per level,
     `LyxMathField.cursorData`); the other editors hand it to that formula as a node decoration and
     its field draws the caret, the name flag and the selection over its own layout (client
     `editor/collab.ts` InnerCursorSource / peerCursorsOf, `nodeviews/math.ts`, `lyxmath/field.ts`
     setPeers). A path the formula there does not have (both are editing it) draws nothing.
   - **Migration from model 1.** The server converts a document stored in model 1 when it opens it
     (`server/src/collabdoc.ts` `convertModel1`, `docs.ts`): the same document, a new history
     (epoch), the old state kept 45 days in the table `ydocs_model1`. An editor's local copy of
     model 1 (IndexedDB `overlyx:<id>`; model 2's are `overlyx2:<id>`) with edits the server never
     got is sent to `POST /api/docs/<id>/legacy-merge` and merged three-way against the kept old
     state, or kept as a version *"offline changes by …"* when there is none. An editor of an older
     version (no `model=2` on its WebSocket) is held: connected, but without sync, so its typing
     stays in its local copy and is merged once it reloads the new version.
   - Known limits: two people moving the same text at once (cut and paste) or undoing concurrently
     can leave a word twice; two people pressing Enter at one place make two breaks (an empty
     paragraph between); deleting a container (an inset, a slide object) takes the text a co-author
     typed into it meanwhile.
   - Tests: `tests/collab-model.test.ts` (random concurrent editing by three peers — typing,
     deleting, Enter, Backspace, formatting, formulas, insets, moving text into notes, undo —
     delivered in any order, offline and back; no word nobody deleted is lost, none is ever doubled
     or put together from pieces, every incremental reading equals a fresh one, the peers agree;
     `OVERLYX_COLLAB_SEEDS`, `OVERLYX_COLLAB_STEPS`, `OVERLYX_COLLAB_FIRST`),
     `tests/collab-positions.test.ts`, `tests/collab-editor.test.ts` (the whole editor, keys pressed
     on two editors), `tests/model-migration.test.ts`, the scenario tests on `tests/yjs-net.ts`
     (`concurrent-*.test.ts`, `split-repair.test.ts`, `split-own-edits.test.ts`, `split-fuzz.test.ts`)
     and `e2e/offline-splits.spec.ts`, `e2e/collab.spec.ts`.

   External changes of the file are applied on the server as a *diff* (`packages/server/src/ydiff.ts`,
   the writer above), so paragraphs they did not touch keep their identity and offline edits inside
   them survive.
   A formula is one value, not text: when two people change the same formula from the same version,
   the one who loses keeps their version in a comment beside it (*"Concurrent formula edit by … —
   retained for review"*, `client/src/editor/mathconflict.ts`; each formula carries an edit clock,
   `editClock`). A version that is only spelled differently is not a competing one — a restarted
   server reopens the document from its .tex and brings back the file's spelling of an edited formula
   (an inline matrix on one line, rows on lines of their own in the editor) with an empty clock, which
   once left a copy of an edited matrix beside itself after every deploy (`sameFormula`, compared as
   written).
5. **Offline edits that met other edits** (since 21 Oct 2026). The CRDT merges edits of different
   words correctly, but where the offline author and somebody online changed the *same* words it
   interleaves them ("is there" and "is everywhere" over "is here" became "is everywthere"), and
   nobody would notice. So the editor keeps the state its local copy had right before the first edit
   made without a synced connection (IndexedDB key `offlineBase`, `client/src/editor/editor.ts`;
   dropped once a save acknowledgment covers everything) and sends it on reconnect, after the epoch
   check and ahead of its sync step 2 (`MSG_OFFLINE_BASE` = 7). With it the server
   (`server/src/offlinemerge.ts`) has the base, the live document and the offline copy (base + the
   connection's updates). A base holding edits the server never got (typed into a dead connection
   before the 30 s watchdog noticed) is cut down to what the server has, so those edits count as
   the offline side's. When the step 2 arrives:
   - if both sides changed the text, the live document is kept as a version, *"before merging …'s
     offline edits"*;
   - the offline edits go in as before (the CRDT merge);
   - `core/src/lyx/merge3.ts` finds what both changed differently: paragraphs aligned as in
     `merge.ts`, a run both changed merged by tokens (words, whitespace, insets and paragraph starts,
     so a split on one side and an edit on the other merge) with the classic diff3; a footnote or
     note both changed is merged inside. Each conflict gets the live version, with the offline version
     laid over it as tracked changes by *"<name> (offline)"* (Reject keeps the live text, Accept
     takes the offline one); paragraphs without a conflict stay as the CRDT merged them
     (`adoptReview`). The merge is noted in the CRDT's map `offlineMerges` (`<author id>:<time>` →
     name, reviewer, time, conflicts; kept 60 days), in the same transaction (origin
     `offline-merge`: nobody's undo step).
   - the editors show a card for it (`client/src/editor/plugins/mergereview.ts`, in the shared
     assembly): it goes through the places one by one (a place = one merge's changes in one
     paragraph), with *Keep current* / *Keep <name>'s* per place or for all, and leaves once every
     place is settled (the entry is deleted then; × hides it until the next merge).
   - **Combine** — only when the account has an AI of its own linked (`server/src/linkedai.ts`; never
     the server's OpenRouter key): the Agent panel's ChatGPT sign-in (codex asked once in an
     ephemeral thread with no tools, files, network or MCP reach and an `outputSchema`,
     `AgentHost.ask` in `agent.ts`), else an agent connected over MCP that is listening (the question
     goes into its Agent panel conversation; `finalReply` in `mcpAgents.ts` waits for its answer).
     `GET /api/ai/linked` names it (`via`); `POST /api/docs/…/ai/merge` sends the paragraph's two
     versions as LaTeX and returns the combined one as LaTeX and editor nodes, which the card shows
     and puts in on *Use this* (a tracked change while tracking is on).
   - Tests: `tests/merge3.test.ts`, `tests/offline-merge.test.ts`, `e2e/offline-review.spec.ts`
     (built client served by the server; the Combine test with `OVERLYX_CODEX_BIN=scripts/codex-stub.mjs`
     and `OVERLYX_E2E_AGENT_STUB=1` — the stub answers a question with an output schema with
     `STUBMERGED <the offline version>`).
6. **Unmergeable case.** If the server's copy of the document has a *different history* (its Yjs
   state was reset with *POST /api/docs/…/reset*, or its database was wiped) the local copy cannot
   be merged: the editor stores the unsynced edits as a version named *"offline changes by …"*
   (Versions panel: compare / restore), discards the local copy and reloads the server's document.
   Logging out deletes the local copies and cached API responses on that browser.

## End-to-end encrypted projects

A project can be made **end-to-end encrypted** ("+ New" ▸ *End-to-end encrypted*). Its documents,
its files and their names are encrypted in the browser. The server keeps and relays ciphertext it
cannot read. The PDF is built in the browser too.

**Keys** (`packages/client/src/e2e/crypto.ts`, `keys.ts`):
- Every account that uses encryption has an ECDH P-256 key pair.
- Its private key is sealed with a **recovery code** that only the person holds: 128 bits, shown
  once, in groups of four. A new browser asks for the code.
- Each project has an AES-256-GCM key. The project key is given to each member wrapped for their
  public key.
- Sharing makes someone a member, as for any project. They read nothing until a member who holds
  the key presses *Give key* in the Share dialog, which shows the fingerprints to compare
  (`app/E2eShare.tsx`). They get every version of the key, so they can read what was written before.
- **A member who leaves knew the key.** The server stops handing it to them and flags the project.
  The next editor whose browser opens it (or the owner's Share dialog) makes a new version of the
  key for the members who stay (`keys.ts rotateIfNeeded`, `POST /api/e2e/projects/<p>/keys/rotate`,
  once per version: a second browser racing it gets 409 and takes the first's). The relay announces
  the version (`KEY` message), and every open browser fetches it before it encrypts anything more.
  Each ciphertext names the key version it was made with (`crypto.ts`). What was written before stays
  encrypted with the older versions until the log is compacted; the person who left could read that
  much anyway.

**What the server keeps** (`packages/server/src/e2e/`) lies under the project's directory, in
`.e2e/`:
- `store.sqlite`, an append-only log of encrypted Yjs updates per document, compacted by the
  clients into encrypted snapshots. It also holds the wrapped keys.
- `blobs/`, the encrypted files.

The file list is itself an encrypted Yjs document (the *manifest*). The relay (`/e2e`, a WebSocket)
passes on updates and cursors, which are encrypted too. Everything else that reads a project's files
refuses an encrypted project: git, agents, AI, Google Docs and LessWrong sync, public projects and
links. The browser refuses those requests itself rather than sending text (`e2e/localapi.ts`).

**PDF builds in the browser.**
- The engines are TeX Live's own pdfTeX, LuaHBTeX and XeTeX with bibtex8 and makeindex, compiled to
  WebAssembly from the sources of the server's TeX Live release (`tex-wasm/`, published as a GitHub
  release, fetched before the client build).
- A worker (`public/texwasm/worker.js`) runs them.
- The build follows the server's latexmk run (`e2e/compile.ts`):
  - the same choice of engine;
  - BibTeX and makeindex when needed;
  - reruns until the references settle;
  - SyncTeX, for PDF ⇄ source and the Pages view (core `synctex.ts`, `pagebreaks.ts`).
- TeX Live's files come from the server, one per request, as the engine asks for them
  (`/api/e2e/texlive/<version>/<pdflatex|lualatex|xelatex>/<format>/<name>`, answered with
  kpsewhich).
- The engine asks only for names in TeX Live's list of its files. So the server learns which
  packages and fonts a document uses, but not its text or its files' names.
- LuaLaTeX finds fonts by name through a luaotfload index of TeX Live's fonts that the server makes
  once. XeTeX finds fonts only by file name, so a document with non-TeX fonts is built with LuaLaTeX
  here.
- Biber is not available; `backend=bibtex` works.
- Each engine's LaTeX format is built in the browser the first time, which takes up to a minute,
  and kept in IndexedDB.

**Versions and downloads.**
- A document's versions (the Versions panel) are its text, encrypted as a blob and listed in the
  manifest. They are saved by hand, before a restore, and automatically while someone edits the
  document in a browser: at most one every ten minutes, the last 60 kept.
- The project card's *Download* and *Export ▸ Project as .zip* make the .zip in the browser
  (`e2e/zip.ts`, `e2e/download.ts`): documents as their .tex / .md text, the other files as they are.

**Slides, posters and web pages.**
- An HTML deliverable's `index.html` is an encrypted document like the others: its text a
  `Y.Text('html')`, synced through the relay (deliverable/webHost.ts with the E2E socket).
- The canvas, its slide rail and the presentation are the deck editor's offline frames, made in the
  browser from the decrypted project (`e2e/deckframes.ts`): the page with the runtime and its files
  as data URLs, opened through `/_ol/offline-frame.html`.
- The frames' folder is at `https://e2e.invalid/`, an address that never resolves, so a file the page
  names but the project lacks is asked of nobody. A policy of the frame's own lets it load fonts,
  libraries and pictures only from public hosts, never from this server.
- *Download ▸ Print or save as PDF* prints the page in the browser (the runtime's print mode in a
  frame of its own); the server's PDF and website downloads are not offered.
- Layout documents (slides and posters as LaTeX, Layout mode) are built with the rest; their check of
  the text boxes reads the build's `.olx` in the browser (core `layout/check.ts`).

**Not available yet:** whiteboards and HTML articles; LyX and Google Docs imports and LyX downloads;
Google fonts (`\olfont`), which the server would have to put into the build; XeTeX fonts by name.

**Switching it off and rolling back.**
- `OVERLYX_E2E=off` stops the server from serving encrypted projects.
- The database changes only add things (`projects.e2e`, `e2e_user_keys`).

## Compatibility notes

* **Browsers**: Chrome and Edge, Safari (Mac, iPhone, iPad) and Firefox; the e2e suite runs in all
  three engines (*Tests*). What Safari and Firefox needed:
  - pdf.js's *legacy* build (`app/PdfViewer.tsx`, the VS Code PDF panel too): the default build needs
    `Map.getOrInsertComputed`, `Math.sumPrecise` and the `Iterator` global (Safari 26.2, Firefox 144,
    Chrome 147) — before Safari 18.4 the app did not even start, later it showed no PDF. In Safari's
    engine pdf.js also decodes images without an OffscreenCanvas (it drew one image in another's place).
  - Safari has no `requestIdleCallback`: formulas rendered "in idle time" use a timer whose deadline
    runs out (a constant one rendered a long paper's formulas in one task and froze the page).
  - an Overleaf zip chosen before signing in is parked in IndexedDB as bytes — Safari stores no Blob
    there in a private window; files dropped into the file tree fall back to the dropped `File` where
    WebKit's directory entry cannot be read.
  - Firefox: after a caret key the caret is put beside an uneditable widget at a line's start
    (`caretOutOfWidget`, assembly.ts) — Home on a heading left it in the fold toggle, where
    ProseMirror ignores it, and Shift+End, Delete joined the heading with the next paragraph; the
    menus' Paste sets clipboardData on the paste event itself (`pasteEventWith`, clipmenu.ts:
    Firefox's ClipboardEvent constructor drops it, and LaTeX text went in unparsed).
  - phones (Safari on an iPhone, Chrome on Android): the documents panel starts in its rail and the
    drawing toolbar stays off (`isTabletClient` excludes screens narrow in either orientation) — the
    panel and the toolbar left a 393 px iPhone a text column one letter wide.
  - the editor taking the focus back keeps the page where it is (`keepScrollOnFocus`, assembly.ts):
    WebKit reveals the editor's previous DOM selection on focus whatever `preventScroll` says, so a
    click on a child document's link (which takes the focus) scrolled to the old caret.
  - child documents open on the browser's own `dblclick` (ProseMirror's 500 ms double-click window
    was missed on a busy WebKit page); a drag's autoscroll runs per time, not per frame (120 Hz
    screens scrolled twice as fast); the hidden input of a formula has 16px text (an iPhone zooms
    into smaller focused text); a whiteboard that connects before its first render says it is live.
* Byte-exact round trips are guaranteed for LyX ≥ 2.4 files; older files are re-wrapped exactly
  like LyX does on save.
* The document header (class, preamble, options) is edited through *Document ▸ Settings*; raw
  header editing is available for anything else.
* Change tracking: insertions/deletions are marked per author (matched by the LyX author name);
  the status bar shows who you are tracking as and the change under the cursor; *Edit ▸ Track
  Changes* / the context menu accept or reject single changes or all of them. What the editor draws
  from the document's metadata follows it live (`editorContext.meta` tells `onMetaChange` listeners
  when it is replaced): an author who starts tracking is named and coloured at once, and a citation an
  agent or a collaborator inserted shows author and year as soon as the refreshed metadata (project
  events) knows the key — no reload. A table inserted or deleted as a whole has its rules and cell
  boundaries in the author's colour, an outline and a tinted ground (a deleted one is crossed out), so it
  never reads as an accepted table.
* **Accept / reject in the text** (`editor/plugins/changeactions.ts`, both shells): a small bar
  with the author (a dot in their colour), the date, ✓ and ✗ appears over the change under the
  pointer, or the change the caret was clicked or moved into (not while typing). One click settles the
  change with the runs touching it by the same author (`changeGroupAt` in plugins/changes.ts), so a
  replacement (deletion + insertion) or a suggestion across a paragraph break is one decision; hovering
  ✓ / ✗ shades what it applies to. Not on read-only editors. The bar and the shading are drawn outside
  the editor's DOM. `tests/changes-actions.test.ts`, `e2e/toolbar.spec.ts` "accept / reject in the text".
  Text that a decision takes out (an accepted deletion, a rejected insertion — one, or all) takes the
  space it would leave doubled with it, as in Word and Google Docs: a double-clicked word deleted
  from "has three steps" leaves "has steps", and no space stays before punctuation or at a
  paragraph's start or end, also once a deletion across a break has joined two paragraphs (`takeOut` / `tidyGaps`).
* **Marks along the scroll bar** (`editor/plugins/scrollmarks.ts`, both shells; VS Code's overview
  ruler): a fixed strip over the document pane's scroll bar (10 px over the text where scroll bars only
  show while scrolling) marks each tracked change in its author's colour (left half; `.ol-scrollmark`
  joins `applyAuthorColors`' age fade) and each open comment thread in amber (right half), at its height
  in the whole document; neighbours of one kind merge, a hover names them, a click goes to the first
  (the caret into the change, the thread's card open; Back returns). A master and its child documents
  share their pane's strip; resolved threads, folded sections and documents that fit the pane get none.
  Redrawn at most every 250 ms (document changes, ResizeObserver on pane and editor).
* **Quick menu over selected words** (`app/SelectionBar.tsx`, both shells; the deck's QuickBar in a
  document): selecting words brings up a small bar right above them — below them when there is no room
  above, kept inside the document pane, following it while it scrolls — with the text menu's own
  buttons (`toolbars.tsx` `quick`, re-id'd `q-…`): font, size, bold / italic / underline, colour, link,
  comment; in a markdown document markdown's (font, bold, emphasis, strikethrough, code, link,
  comment). It comes up once the selection settles (the mouse button released; 250 ms after the last
  Shift+arrow), goes with the selection, typing over it, Escape (unless one of its own lists is open:
  that one closes) or the focus leaving for elsewhere (its own lists and fields may have it); not over a
  node selection, cells, a formula being edited, a read-only document or a layout document (its canvas
  has its own). It looks like the deck's (`.dl-quick`) and lives in `<body>`. Settings ▸ Editor ▸ Text
  ▸ "Quick menu over selected text" (`prefs.selectionBar`, on by default). `tests/parity.test.ts`.
* **Horizontal spaces** (`\,` / `\thinspace`, `~`, `\quad`, `\enspace`, medium / thick / negative
  spaces) are drawn as LyX draws them (`InsetSpace::draw`): no grey chip, a small bracket round the
  baseline as wide as the space, in LyX's LaTeX dark red at half strength (`--space-mark`; orange on
  dark pages); `~` and `\space` a half one standing on the baseline, negative spaces an upturned one.
  `\hspace` and the fills keep their lines (`styles.css .lyx-space`).
* **Paragraph separation** (Document ▸ Settings): "Vertical space" (`\paragraph_separation skip`) is drawn
  as the PDF has it — paragraphs flush left, `\defskip` between them (`editor/paragraphsep.ts`, both
  shells via `setDocumentParagraphs(headerLines)`; markdown documents are always this way). Settings ▸
  Account ▸ New documents ▸ "No paragraph indentation" (`userSettings` `paragraphSkip`) writes it into
  the documents the account creates (the new-document route and MCP `create_document`, through
  `texdoc.ts` `withDocumentSettings`). `tests/paragraph-skip.test.ts`, `e2e/parskip.spec.ts`.
* **Mode switch: Editing · Suggesting · Viewing** (`app/EditModeSwitch.tsx`, both shells — the web
  client at the right end of the first toolbar row, as in Google Docs; the VS Code webview in its
  top bar): Suggesting is change tracking — a setting of the document (`\tracking_changes`), so it
  is on for everyone editing it, and Editing turns it off (an agent's tracked edit leaves the setting
  as it is: until 28 Dec 2026 it switched it on, and people's own typing was tracked from then on); Viewing makes only this browser's
  editors read-only (the same path as a view-only share, which shows Viewing with the other two
  disabled). Under *Show changes*: all changes, only additions, only deletions, unchanged text
  only — the review toolbar's insertion / deletion filter, applied to every editor of the combined
  view. The change mark is not inclusive (`core/src/schema.ts`): text typed at the end of a
  suggestion is plain while tracking is off, and the typist's own insertion while it is on (typing
  on at the end of one's own insertion extends it: one `\lyxadded` group); `tests/changes-typing.test.ts`.
  Deleting while suggesting follows one rule whatever deletes (`plugins/changes.ts` `goesWhenDeleted`,
  LyX's `Paragraph::eraseChar`): one's own suggested text goes, everything else — a co-author's
  suggestion included — is struck through. The keys (Backspace, Delete, Ctrl/⌥+Backspace and
  +Delete: `trackedDeleteRange`) put the caret before what they struck through (after it for
  Delete), so the next press goes on — at a paragraph's edge the break between it and its neighbour
  too (`trackedBreakDelete`: one's own suggested break goes, one already struck through is stepped
  over); `tests/changes-delete-keys.test.ts`. A paragraph's `endChange`
  is the change of the break at its end: splitting it (Enter, Alt+Enter, pasted paragraphs —
  `commands.ts` `splitParagraph`, LyX's `Text::breakParagraph`) gives it to the second half and the
  new break none (the typist's insertion while suggesting); `tests/changes-paragraph-split.test.ts`.
  Joining two (Backspace, Delete, a selection across a break deleted or typed over, a ¶ accepted or
  rejected) leaves the joined paragraph the second one's change — its break is the one still there
  (LyX's `mergeParagraph`): one rule in `changeTrackingPlugin`'s `appendTransaction`
  (`keepJoinedBreakChanges`) for every local edit, suggesting or not; `tests/changes-paragraph-join.test.ts`.
  ⌘Z / redo while suggesting restore what the history recorded, the suggestion marks added with the
  edit included, and are not tracked again (they were: ⌘Z struck through the word it was to take
  away); an edit made before suggesting was switched on is simply undone; `tests/changes-undo.test.ts`.
  Edits inside a formula that was there before are applied directly, not as a suggestion — LyX does not
  track inside math either (a formula is one value); the first such edit of a session says so in the
  status bar (to suggest a different formula, insert the new one beside it and delete the old one). A
  formula inserted as a suggestion stays one, edits included.
* Macro rendering follows LyX's positional semantics (a `FormulaMacro` applies from its position on;
  later definitions — including ones nested in notes — override earlier ones). Macros with
  arguments are expanded from their definitions with the argument cells kept editable (`core/src/math/mathjax.ts`).
  calls when the formula is written to the file (`packages/core/src/mathedit.ts`).
* Large documents: the editor opens the local copy and starts syncing while the document's
  metadata loads; formulas near the top are rendered synchronously (a ~40 ms budget), the rest
  show their source and are rendered in idle time or when scrolled near, and become editable
  fields when they scroll into view or are hovered/entered. (Safari has no `requestIdleCallback`:
  a timer with an 8 ms deadline stands in — `idleCallback` in nodeviews/math.ts; its deadline
  once never ran out, and Safari rendered every formula of a long paper in one frozen task.) Macro tables are shared and cached
  per document, so a 300-formula paper paints in well under a second.
* Every document's Yjs history carries an *epoch*; a browser tab whose editor belongs to an older
  epoch (server restarted with a changed file) reloads instead of merging stale content. Cross-tab
  BroadcastChannel syncing of y-websocket is disabled for the same reason.

## Markdown documents

A `.md` (`.markdown`) file opens in the same editor as a `.tex` document — collaborative, with
comments, change tracking, versions, the outline, agents and a PDF — restricted to what markdown
can hold (`core/src/md/`, `client/src/editor/markdown.ts`):

* **The model.** `md/parse.ts` (markdown-it: CommonMark, GFM tables / strikethrough / autolinks,
  plus `$…$` / `$$…$$` math and `[^label]` footnotes) maps markdown onto the LyX model: `#`…`#####`
  are Section…Subparagraph (unnumbered: `\secnumdepth -1`), lists Itemize / Enumerate with depth
  (an item's further paragraphs one level deeper), `>` Quote, fenced code a listings inset (its
  language in `lstparams`), formulas Formula insets, tables a tabular (booktabs rules), images a
  Graphics inset (alt text as `special alt={…}`, a linked badge's link as a `link` parameter),
  footnotes Foot insets (with their label). Inline HTML for underline, `<sub>` / `<sup>`, `<br>`
  is understood; any other HTML is kept verbatim in a raw (ERT) inset. YAML front matter is kept
  verbatim (the document's preamble lines).
* **Comments and changes in the file.** A comment thread is an HTML comment right after the
  commented text, invisible in every markdown viewer:
  `text<!-- @comment⏎    Jan Bauer (2026-10-04 12:00):⏎    the comment⏎    -->` (lines indented by
  four spaces so they can never start a markdown block; in a heading or table cell it is one line,
  `\n` between its lines). A plain `<!-- … -->` is a note. Tracked changes are
  `<ins author="Jan Bauer" datetime="2026-10-04T12:00:00Z">…</ins>` / `<del …>` (GitHub shows them
  underlined / struck out); a document's authors are rebuilt from them.
* **Writing** (`md/write.ts`). Edited blocks are written canonically (`*em*`, `**bold**`, `-`
  bullets, fenced code, padded tables; text escaped so it reads back as text; emphasis the
  delimiter rules cannot express — `a**"b"**c` — as `<strong>`); `writeMarkdownPreserving` keeps
  every unchanged block's bytes (its `*` bullets, setext headings, wrapping, reference links)
  and the space between blocks, so a save changes the edited blocks only and writing a file that
  was just parsed gives it back exactly (verified on 400 real READMEs). LaTeX-only constructs that
  reach a markdown document degrade with warnings (a citation to `\[@key]`, small caps to plain).
* **The editor** offers markdown's toolbar (bold, italic, strikethrough, code, H1–H3, quote, code
  block, rule) and menus, and markdown's typing: `**bold**`, `*em*` / `_em_`, `` `code` ``,
  `~~strike~~` format as you type; `> ` starts a quote (Enter on an empty quote line ends it),
  "```lang" + Enter a code block, `---` + Enter a rule, `$$` + Enter a display formula, `- [ ]` a
  task with a box to tick; markdown pasted as text arrives as structure. **Footnotes**
  (`editor/plugins/mdfootnotes.ts`) read as the rendered page shows them: a superscript number in
  the text and the notes numbered at the end of the document, where they are written. A note is
  still the Foot inset at its reference; only its box is placed over the space a widget
  (`.md-fn-area`) keeps free below the last paragraph, so comments, tracked changes and co-editing
  work in it. A click on the number in the text goes to the end of the note, and the note's own
  number goes back. Escape, → at the note's end and ← at its start go back to the text; ← / → step
  over a reference; Backspace / Delete beside one selects it first. Typing `[^label]` makes a
  footnote: the note of that label again when the document has one (numbering shows the same label
  and text once, `data-repeat`), else a new one with the caret in it. Ctrl+Alt+F works too. Saving
  keeps the file's spacing between definitions. Layouts and font
  attributes markdown lacks (pasted from LaTeX, a LaTeX shortcut) become the nearest markdown
  (Chapter → `#`, Description → bullets) or go; labels, citations and margin notes say they are
  not available. The source pane is labelled *Markdown*.
* **PDF**: the model is written as LaTeX (`markdownForLatex`: images on the web become links, raw
  HTML is left out, code languages listings does not know are dropped) and built with LuaLaTeX.
  The typesetting is set by keys of the YAML front matter (`core/md/typesetting.ts`), pandoc's
  variables where pandoc has one, so the file comes out alike with `pandoc --pdf-engine=lualatex`:
  `mainfont` / `sansfont` / `monofont` / `mathfont` (OpenType fonts by name: fontspec, unicode-math;
  a text or heading font TeX Live does not have — not in `MD_FONTS` — is any **Google Fonts** family:
  `server/googlefonts.ts` fetches it once (see *Fonts by name* below), keeps it in
  `data/cache/google-fonts/<slug>/`, copies it into the build directory (`ol-fonts/`, `exportTex`) and
  the preamble loads it by file (`markdownForLatex` `fontFiles`, `fontspecFiles`; a variable font's
  faces by axis, a missing bold or italic is faked); the editor gets
  @font-face rules from `/api/fonts/google.css` and the files from this server (`fonts/googlefont.ts`,
  a `gf:<family>` face for Text font ▸ "As in the document", heading fonts always) — only the family
  name ever reaches Google; `OVERLYX_GOOGLE_FONTS=off` switches it off; VS Code builds with its own
  fonts),
  `fontsize`, `papersize`, `geometry` (geometry's options, `margin=2cm` or a list), `linestretch`,
  `numbersections`, `justify: true` (OverLyX's: justified, hyphenated — LaTeX's own way, so the PDF
  just drops the ragged right; the editor justifies on `\overlyx_justify true`, `html[data-justify]`,
  since a .tex document's `\justification true` is the default, not a choice), `header-includes`
  (preamble LaTeX, `- |` blocks and ```` ```{=latex} ```` fences
  too) — and OverLyX's `headings`: `run-in`, or keys for every level (display block | run-in, font,
  size small | normal | large | larger | huge, weight, shape upright | italic, case normal | smallcaps |
  uppercase, color #rrggbb, align left | center, rule none | below | above, space-above / space-below:
  a length — ex em pt mm cm, a plain number em; Document ▸ Settings ▸ Heading spacing writes Compact
  2ex / 0.8ex or Tight 1.2ex / 0.3ex) and under `section:` …
  `paragraph:` a level's own, nested or `{ … }` (`headingStyles`; titlesec in the PDF, `headingsLatex`;
  the editor draws them from `\overlyx_headings {json}` with one generated <style>, `headingCss` in
  editor/paragraphsep.ts — note `:has()` cannot be nested: a sibling chain inside one `:has()`). They are
  plain keys, safe to edit by hand; nothing generated sits in the file (17 Oct 2026: the user's idea
  of a do-not-edit comment block was turned into this — one place, pandoc-compatible, readable).
  The parse turns them into the document's settings (`applyTypesetting`: `\use_non_tex_fonts` and
  `\font_roman "default" "Name"`, `\paperfontsize`, `\papersize`, `\spacing other`, `\secnumdepth 3`,
  `\overlyx_headings run-in`, which the LyX export leaves out), so the editor shows the numbering,
  the run-in headings (`setDocumentHeadings`, `html[data-headings]`: the heading and its paragraph
  inline, a block pseudo-element ending the line) and, with Text font ▸ "As in the document", the font;
  `markdownForLatex` adds the preamble (`typesettingPreamble`: geometry, amsmath + unicode-math,
  titlesec). *Document ▸ Settings…* of a markdown document (`app/MarkdownSettings.tsx`, and the
  toolbar's "The document's fonts…") offers `MD_FONTS` — the text faces TeX Live's LuaLaTeX finds by
  name, each with its math font (Latin Modern, New Computer Modern 10, Libertinus, STIX Two, XITS,
  XCharter, Erewhon, EB Garamond + Garamond-Math, Fira Sans + Fira Math; TeX Gyre's are not installed
  as OpenType here) — size, paper, margins, line spacing, numbering and run-in headings; the server's
  `/docs/*/frontmatter` (`setFrontMatter`: only the keys set change, the rest of the front matter stays
  as written; `withTypesetting` recomputes the settings) and the VS Code host's (an edit of the file's
  top) write them; the dialog keeps heading keys it does not show. Agents set them with the MCP tool
  `set_markdown_style` (server/mdstyle.ts, typesetting keys only; `style: {}` reads them; the
  server instructions point markdown styling there) — so a claude.ai connector or any MCP agent can
  restyle a document. Without them: article's defaults. Section numbers in the editor follow the live
  settings (`setDocumentNumbering`, both shells): before, they came from the metadata only, which loads
  later, and a markdown document showed LaTeX's default numbers until its first edit.
* **VS Code**: the extension opens `.md` with *Open With… ▸ OverLyX Editor* (VS Code's own
  markdown editor stays the default), with the same parser and writer.

## HTML articles

A web page of prose — a research post, an essay, the kind of page Distill-style blogs publish — is
a document too: an `.html` file whose head says `<meta name="overlyx" content="article">` opens in
the document editor (comments, Suggesting, versions, formulas, citations, agents' tracked edits),
not on the deliverable canvas. The file stays a plain web page that any host can serve.

* **Which editor.** Only the file says, so the server classifies `.html` files by their meta tag
  (`projectfiles.ts htmlKind`: an article is kind `doc`, `format: 'article'`); `docs.ts` opens an
  article as an `OpenDoc` (a deck as an `HtmlDoc`). The client learns the kinds from the project
  lists (`client/src/articlekinds.ts`, kept in localStorage) and holds an `.html` tab blank until
  it knows which editor it is. A stored deliverable state of a page that became an article is
  ignored (`storedAsDocument`).
* **The model** (`core/src/html/article.ts`). The prose is the content of the page's `<article>`
  when it has one holding most of the page's text (several `<article>`s are cards: then `<main>`),
  else `<main>`, else `<body>`; what is before and after it is the document's preamble and
  trailer, verbatim. `<h1>` Title, `<h2>`…`<h6>` Section…Subparagraph, `<p class="byline">` Author,
  `date` Date, `abstract` Abstract, lists, `<blockquote>`, `<pre><code>`, `<hr>`, a `<figure>` of
  images and a caption → a figure float (`class="wide"` → `wide true`), simple tables → a tabular;
  inline marks, links, images, `<sub>`/`<sup>`, `<span class="sidenote">` (Foot; `marginnote` →
  Marginal); TeX as the runtime typesets it (`\(…\)`, `\[…\]`, `$$`, display environments,
  `\cite…{}`, `\ref{}`/`\eqref{}`); comments, notes and tracked changes as in markdown. Containers
  that hold prose (section, div, header, details …) are transparent unless one of their children is
  a widget (script, canvas, svg, iframe, a form control, a custom element): anything else is an
  **HTML block**, a raw (ERT) inset with its source. HTML blocks side by side (only white space and
  comments between) are one block — a figure's controls and what they draw into run in one frame.
  Tables whose rows or cells carry classes, ids or widths are HTML blocks (a rewrite would lose
  them). Text that would read as TeX is written in a `<span class="ol-notex">`.
* **Saving** (`writeArticlePreserving`): blocks whose HTML did not change keep their bytes, an
  edited block keeps its own start and end tags (classes, ids), a deleted one leaves the markup
  around it, and new blocks go after the block before them (a heading after the markup that
  follows, where the next section starts). Line breaks inside one element (comments, code, raw
  HTML) are never re-indented. A formula is written as the page rendered it while its LaTeX is
  unchanged (KaTeX's markup …, `parseArticle(…).math.sources`); a new or changed one as TeX for the
  runtime — or, on a page that renders its math ahead of time (rendered math, no TeX, no script that
  typesets TeX: `math.ahead`), as MathML with its TeX in an annotation (`server/mathml.ts`, MathJax
  in node), which browsers show by themselves and the parser reads back.
* **The look.** A new article (`core/src/html/articletheme.ts`, + New ▸ Article, or a file named
  `article.html` / `post.html` …) has its stylesheet in its head: a research post's design set by
  custom properties at `:root` (`--font-text`, `--font-ui`, `--text-size`, `--measure`, `--wide`,
  `--ink`, `--accent`, `--paper` …), sidenotes numbered by a small script. The meta carries the
  page's `:root` properties (`articleVars`, also from linked local stylesheets); the editor sets
  them as `--ol-a-*` on the pane and draws the article with them (`.ol-article` in styles.css,
  `client/src/editor/article.ts`), its Google fonts loaded through the server. Rules of the page's
  own beyond those properties show in the page pane only.
* **HTML blocks run in the editor** (`client/src/editor/nodeviews/htmlblock.ts`): a sandboxed frame
  of `/ol-d/<token>/<path>?ol=embed&b=<blockKey>` — the server writes the open document's current
  text with the block between two `<template>` markers (`deliverables.ts embedHtml`), the runtime's
  embed mode (`runtime/embed.ts`) hides the rest of the page and reports the block's height. The
  whole page loads, so its scripts may draw into the block. The label (HTML) opens the source below
  the frame; the frame follows what is typed there.
* **The page pane.** Where a LaTeX document has its PDF, an article has the page as published
  (`client/src/app/ArticlePage.tsx`, runtime `view` mode; reloaded after saves, where it was
  scrolled to; a phone's width on request). A reload loads in a second frame *beneath* the page
  shown — covered, not hidden: a hidden cross-origin frame may get no animation frames and never
  settle — and takes its place on its `viewReady` + first `viewScroll` (150 ms at most; 15 s if it
  never says ready), so a save never shows the page loading or its math typeset again. The frames
  are keyed by URL: Preact leaves the surviving one in place (moved, it would load again). A pinch
  (Ctrl/⌘+wheel, Safari's gesture events, two fingers) magnifies the page ×1–4 inside its frame
  (`runtime/viewzoom.ts`, only with an explicit `?ol=view` in a frame): the root keeps its size and
  is scaled from its corner, so any point can stay under the fingers; the scale travels with
  `viewScroll` / `viewScrollTo` and outlasts reloads; the ruler hides while magnified. The VS Code
  host sends a snapshot on focus only when the file changed (`refreshDocuments`): each snapshot
  counts as a save and reloaded the page. Its PDF is the page printed by the renderer's headless
  Chromium (`export.ts printArticle`, `render.ts deliverablePdf`); Export ▸ LaTeX writes it as a
  markdown document is written. No automatic PDF builds.
* **Any web page.** Math another tool rendered becomes a formula when the page has its TeX —
  KaTeX (its MathML annotation), MathJax 2 (`<script type="math/tex">`, its rendering skipped),
  MathJax 3/4 (`data-latex`), MathML with a TeX annotation (Wikipedia's too), Distill's `<d-math>`,
  pandoc's `span.math` — and stays as it is when not, shown rendered through its MathML (cleaned to
  MathML alone, `nodeviews/htmlblock.ts safeMathML`). A page without `<article>` or `<main>` keeps
  its nav, header, footer and sidebar as HTML blocks. A plain page (or a deliverable web page) on the
  canvas has the article's switch, **WYSIWYM · HTML · Page** (31 Oct 2026, the user: "sometimes HTML
  pages will have the WYSIWYM switch, sometimes just a phone icon"), with *Page* on (the canvas),
  *HTML* its code beside it and a *Phone* toggle (was 🖥 / 📱); *WYSIWYM* asks, then writes the page
  as an article from now on (was ✎ Article): `POST /docs/*/as-article` (`docs.ts makeArticle`) keeps the
  page as a version, sets the meta tag and closes its deliverable document; the client leaves the
  canvas first so its text never syncs into the document. In VS Code (`dlAsArticle`,
  `host/deliverables.ts`) the extension sets the meta tag, saves (Local History keeps the page
  before), closes the canvas and opens the file again, which the document editor takes. `render_page`'s checker measures other
  tools' math as formulas and skips text for screen readers only (a clipped box of a pixel:
  KaTeX's MathML copy, `.sr-only`) and zero-width struts (`runtime/report.ts`). The runtime is one
  enclosed script (es2022, wrapped: `runtime.vite.config.ts`) — it declares no globals a page's own
  script could collide with.
* **Links.** A link that leaves OverLyX opens in a new tab — from the page pane, a running HTML
  block or a presentation (runtime `links.ts`: never inside the frame) and from the editor. A link
  to another file of the project opens in OverLyX (`client/src/openpath.ts`): the frames post
  `openPath`, and an article's own links without a scheme are relative to the page, as in a browser
  (`editor/links.ts`). A page opened in a tab of its own keeps its links as they are.
* **Agents.** `create_document` / `write_document` with an `.html` path start an article (a new
  page must carry the meta tag); `read_document` / `edit_document` work on the page's text (inside
  an HTML block a tracked edit is applied as made: `rawSource` writes raw HTML with suggestions
  taken); `render_page` shows it; the MCP instructions and the Agent panel's (`agent.ts`) explain
  the conventions (`ARTICLE_GUIDE`); a new article the panel agent writes in its working copy is
  copied back (`agentwork.ts`). The VS Code extension's local tools are for .tex / .md only.
* **Not yet:** the VS Code extension opens an article on the deliverable canvas; text styles of an
  article are not written into its page; tables with merged cells, figures with more than images
  and a caption, and definition lists are HTML blocks. Tests: `tests/article.test.ts`.

## Fonts by name

The toolbar's font list (`app/FontPicker.tsx`, both shells and markdown) works like Google Docs':
the document's own families (Serif / Sans serif / Monospace — LaTeX documents), the fonts used
lately and in this document, Google's most popular ones and a search through all of Google Fonts
(each name drawn in its own face: `/api/fonts/sample`, a few glyphs from the css2 API's `text=`).
Below the list, for the font at the cursor: its design axes as sliders and the OpenType features it
has as switches (`/api/fonts/info`, read from the font file by `server/fontinfo.ts`: GSUB/GPOS
feature tags, `fvar` axes and named instances, OS/2). A variable font's axes are continuous, with
rungs at its named instances (Thin … Black, the registered width stops, optical sizes) that the
knob snaps to within 1.5 % of the range; the registered axes (lower-case tags) are shown, a font's
own parametric ones (Roboto Flex's grade, stroke and height axes) fold under *More axes*. A family
of static faces gets a weight slider that only stops at its weights. Everything applies to the
selection at once.

* **The model**: the `face` font attribute (`FontState.face`, the `face` mark, `core/fontface.ts`),
  `Family|axes|features` — `Inter`, `Inter|350`, `Inter|wght=350,opsz=32|+onum;-liga`. It replaces a
  serif / sans / monospace family (`setFontFace` / `setFontFamily`: `\textsf` inside it would win).
  A .lyx file goes without it (LyX has no such attribute).
* **.tex**: `\olfont[axes][features]{Family}{text}` (`[350]` is the weight). The managed block
  defines it (`OLFONT_DEF`): with LuaTeX / XeTeX it loads fontspec unless the preamble did, saving
  and restoring the document's encoding and default families (fontspec would turn a Times document
  Latin Modern); static faces are taken by name ("Inter Light", "Libertinus Serif Semibold
  Italic") only where `\IfFontExistsTF` finds them (fontspec stops at a missing face, and the text
  vanishes); a variable font by its axes, set per face (`UprightFeatures` / `BoldFeatures` …: a
  setting for the whole font would hold for bold text too — bold is 700, or 900 from weight 700 on,
  `boldWeightOf`, the editor's `data-heavy`). Under pdflatex the text prints in the document's font.
  A document using \olfont is built with LuaLaTeX unless it names XeTeX (`pdf4`); the Google fonts
  it names are copied into `ol-fonts/` in the build directory, which the build's `OSFONTDIR` names
  — luaotfload finds them by family name there, as a desktop TeX finds installed fonts (the first
  build with a new font re-indexes the names: about a minute; later ones take seconds).
* **Markdown**: `<span style="font-family: 'Inter'; font-weight: 350; font-variation-settings:
  'opsz' 32; font-feature-settings: 'onum' 1">…</span>` (`faceSpan` / `faceFromCss`); a `<span>`
  without a font family stays raw HTML.
* **Which files** (`server/googlefonts.ts`): Google's catalogue (`fonts.google.com/metadata/fonts`,
  kept a week in `data/cache/google-fonts/catalog.json`) says which families exist and their axes
  and weights. A variable family comes as its variable font files (upright, italic) from the
  google/fonts repository on GitHub (`ofl|apache|ufl/<name>/<Name>[axes].ttf`, else the directory
  listing from the GitHub API); a static one as the faces of its directory there; the css2 API's
  TrueType files are only the fallback — they lack most OpenType features (Inter's: 11 of 43).
  A family cached before (static css2 files) is fetched again (manifest `v`). The browser loads the
  same files (`/api/fonts/google.css`: a variable font's @font-face has weight and width ranges;
  `editor/plugins/fontfaces.ts` loads the families a document uses; the stylesheet names its files
  relative to itself, `google/<slug>/<file>`, so it serves under any prefix). The font routes need a
  signed-in user.
* **One font list everywhere** (`app/FontPicker.tsx`, 7 Nov 2026): `FontList` — search through all of
  Google Fonts, My fonts first, the caller's own lists (`FontSection`: `lead` ones such as Default or
  "As in the document" above My fonts), *In this document*, *Recent*, Google's popular ones, no family
  twice — is the toolbar's font button and, as `FontChooser` (a button that opens it; Escape closes the
  list, not the dialog around it), every other place a font is chosen: Settings ▸ Fonts (text and math
  font, My fonts), Document ▸ Text styles, Document ▸ Settings ▸ Fonts (LaTeX's font sets, Google fonts
  by name; the LyX fields folded under *LaTeX details*), a markdown document's Settings (font, math
  font, heading font), a deck's Font button and Edit theme (Default, the embedded fonts, Google's —
  linked, not embedded, said once under them). `google={false}`: only the caller's lists (math fonts).
  A FontChooser never sits inside a `<label>` (the label sent clicks in the list to its button, which
  closed it). The toolbar list's *Font of the whole document…* opens Text styles ▸ Normal text in
  *Document & PDF* (`DOCUMENT_FONT_ARG`), the one place for it; the command palette finds it, and
  Settings' sections (`settingsSearchEntries`: "font" → Settings ▸ Fonts).
* **My fonts** (`server/myfonts.ts`, the account's `users.settings.fonts`; `GET`/`PUT /api/fonts/mine`;
  client `fonts/myfonts.ts`): Google fonts installed into the account — ★ on a row of the list (shown
  on hover, kept while in the list) or *Add to my fonts* in the panel's title. They come first in
  every font list (then *In this document*, *Recent* without them), in the web app and in VS Code. A
  font added is fetched into the server's cache at once (every axis and OpenType feature: the
  repository's files). At most 200; guests and read-only sign-ins cannot change them.
  Settings ▸ Fonts ▸ My fonts lists them (in their faces, with *Remove*) and adds one from the list.
  **As the document's own font** too: Document ▸ Text styles ▸ Normal text lists them above LaTeX's
  font sets (and markdown's fonts with their math fonts); Document ▸ Settings ▸ Fonts ▸ *Text font*
  lists them first, and any other Google font by name (non-TeX fonts on, `font_roman`'s second value
  the family — `\setmainfont`, built with LuaLaTeX, which finds it in `ol-fonts/` by name; a TeX font
  set turns non-TeX fonts off again); a markdown document's Settings ▸ Font lists them first (`mainfont`);
  Settings ▸ Fonts ▸ Text font lists them for the editor alone (`gf:Family`). **On slides, posters
  and web pages** they come first in the Text toolbar's font list (after Default) and in Edit
  theme's text and heading fonts (`deckfonts.ts deckFontFor`, `decktoolbar.tsx deckFontSections`), linked
  from Google Fonts like the list's other Google fonts but with all of the family (`googleFontSpec`:
  a variable font's whole axes, so Typography's width and any weight work; a static one's every weight;
  italics where it has them) — the published page loads them the same way. css2's files lack some
  OpenType features the repository's have (documents get the complete files from this server).
* **In VS Code** the webviews ask the extension's bridge (`OVERLYX_API_BASE`, `fontApi()` in
  `fonts/googlefont.ts`), and the bridge (`vscode/src/host/fonts.ts`) asks the OverLyX server the
  computer is signed in to (the CLI's and the extension's sign-in, overlyx.app first) through its git
  API — `/git/api/fonts/*`, the same routes with Basic auth (`server/git.ts`). It keeps what it got
  in the extension's storage (`google-fonts/`: font files for good, the catalogue, stylesheets and
  descriptions refreshed daily) and answers from there when the server is away; reading My fonts
  fetches their files, so they work offline. The webview's CSP allows the bridge's origin for styles
  and fonts. Signed in nowhere, the list says to sign in (*OverLyX: Sign In…*). Local PDF builds in
  VS Code do not get the files (the server's builds do: `ol-fonts/` above).
* **Faked styles** (`fonts/fakestyles.ts`): where the text at the cursor or in the selection is bold,
  italic (or emphasized, slanted) or in small capitals and its font by name has no such face — no
  weight of 600 or more, no italic files (a slant axis does not count: the stylesheet declares the
  files upright), no `smcp` feature — the font button shows an orange "!" beside the name. Its
  tooltip says what is faked (the browser thickens, slants or shrinks the letters; the PDF finds no
  such face and prints the text regular, upright, in lower case) and to pick a font that has it.
* **Panacea, the everything font** (`core/xfont.ts`, `XFONT_FAMILY`): a family a person picks for
  documents and slides (it is no default anywhere; Anodyne stays the interface font), *composed* of
  unmodified open fonts — Google Sans Flex for Latin (weight 1–1000, width 25–151, optical size 1–144,
  slant 0…−10, roundness), Noto Sans for Greek / Cyrillic / Devanagari (weight, width 62.5–100), Noto
  Sans SC / JP / KR for CJK (weight). Han characters take their simplified-Chinese forms (SC first, JP
  and KR for what SC lacks). It is first in the catalogue (while Google Fonts is on) with Google Sans
  Flex's axes; its panel shows a line in every script it covers, says it is a large font and links its
  fonts' notices (`/licenses/panacea-OFL.txt`, which the VS Code webview gets with the other licences).
  - **The editor**: `google.css` for it is one family of the members' css2 woff2 slices, each
    `unicode-range` narrowed to what the member is for (`memberRange`), all with the same descriptors
    (weight 1–1000, width 25–151 %, upright: browsers pick one composite of equal descriptors per run);
    later rules win, so CJK comes first and Google Sans Flex last. The run's weight and other axes apply
    to every member (a CJK run follows the weight, ignores width and slant); italic is the browser's
    slanted upright. The browser asks only OverLyX's server (CSP `font-src 'self'`): each member's css2
    stylesheet is asked by the server once a month (`<member>-web/slices.json`), a slice is fetched from
    Google when a page first asks for it and kept under a name made of its range (a new release of the
    stylesheet keeps the names of the ranges it keeps). A slice Google no longer has (404: its addresses
    change with each release) makes the server ask the stylesheet again at once; Google not answering
    gives a stylesheet with no files at once (the members asked side by side, then not again for ten
    minutes) and the text shows in the fonts after it. Nothing of it is downloaded by anyone who does not
    use it (the font list's sample is its name in a few glyphs of Google Sans Flex, css2 `text=`); a
    page that uses it downloads the slices of the characters it shows — Google Sans Flex's basic Latin
    slice is **1 MB** (all five axes; Anodyne's is 606 KB), a CJK slice ~20–90 KB of ~140 characters.
  - **Decks** get the font stack of the members and one css2 `<link>` to Google Fonts (`xfontDeckCss`,
    `xfontGoogleQuery`), like every catalogue font in a deck: **every viewer's browser asks Google** for
    the stylesheet and the files (Google sees the viewer's address), and offline or where Google is
    blocked the stack's next font stands in. A deck's PDF is printed by the server's Chromium, which
    fetches them from Google itself (render.ts `CDN_HOSTS`).
  - **The PDF** (LuaLaTeX): `\olfont{Panacea}` is Google Sans Flex by its axes with luaotfload **fallback
    fonts** at the face's weight — Noto Sans (also at its width), Noto Sans SC / JP / KR — all slanted
    with the Latin in italic (the family has no italic: the slant axis), HarfBuzz, TeX ligatures. Its
    definitions are `OLXFONT_DEF`, apart from `OLFONT_DEF`: the managed block holds them only when the
    document uses the family (as a run's font, a text style's or the body's — `\olmainfont{Panacea}`,
    never `\setmainfont`), so every other document's block stays byte for byte what it was, and a
    document that starts using it gains them as lines of their own. They take over `\olfontset` /
    `\olmainfont` for this family by their public names (`\NewCommandCopy`), whichever version of
    `OLFONT_DEF` a file's block holds, and hand every other family on; the fallback lists are made in
    Lua the first time a face asks (`olxfont.fallback(weight, width, italic)`). Under XeLaTeX the text
    stays in the document's font with one warning ("Panacea needs LuaLaTeX"), as it does when the
    family's fonts are not in the build (Google unreachable at the first build; a VS Code build on
    one's own computer, which gets no fonts by name); under pdfLaTeX every font by name is printed in
    the document's font, as before. `provideFaceFonts` copies Google Sans Flex's and the fallbacks'
    variable files from google/fonts into `ol-fonts/xfont/` (`xfontTexFiles`: fetched once, side by
    side). A build with all of them peaks at ~0.85 GB; the first one takes ~2.5 minutes (43 MB of
    downloads, luaotfload's names database), later ones seconds.
  - **Its formulas** are Lete Sans Math (Chenjing Bu, Daniel Flipo; Lato's design, OFL; x-height and
    cap height within 1 % of Google Sans Flex's) where Panacea is a document's *body* font (Text styles ▸
    Normal text, Document ▸ Fonts, a markdown document's `mainfont`) and the document chose no math font:
    in the PDF `\olmainfont{Panacea}` loads unicode-math with `\setmathfont{xfont-lete-sans-math.otf}`
    (and its Bold as the bold math version) — not when unicode-math or a math font package (newtxmath,
    mathpazo, kpfonts, … `MATH_FONT_PACKAGES`) is loaded; in the editor the face `gf:Panacea` draws
    formulas in the MathJax font `letesans` (`fonts/@mathjax/mathjax-letesans-font`, made by
    `scripts/build-mathjax-font.py` from LeteSansMath.otf + -Bold.otf: 10 s, 0.77 MB, 43 woff2 files),
    which Settings ▸ Editor ▸ Math font also offers — by the same rule as the PDF (`choosesMathFont`:
    LyX's math font with non-TeX fonts, a markdown `mathfont` — `\overlyx_mathfont` in its header — or
    such a package in the preamble: then New Computer Modern, as for any Google font;
    `fonts/editorfont.ts`). The two files come with the TeX files (from
    github.com/abccsss/LeteSansMath, optional: without them the formulas stay the document's). Runs of
    Panacea in another body font keep the document's formulas, and decks' formulas are the runtime's
    MathJax (New Computer Modern) whatever the deck's font.
  - **Disk**: everything lives in `data/cache/google-fonts/` (`<member>-web/` slices, `xfont-tex/`,
    `google-sans-flex/`): fully warmed ~18 MB of slices (367) and 42 MB for TeX; each project that builds
    with it keeps ~21 MB of luaotfload's cache in its sandbox home (`data/sandbox-homes/`). On
    overlyx.app `data/` is on the root disk (`/root/lyx/overlyx/data`).
  - **VS Code**: the bridge fetches a My-fonts family that comes in parts by Unicode range (Panacea,
    the emoji font) part by part as the editors show its characters, not all of it (vscode
    `host/fonts.ts fetchFamily`).

### Emoji

Emoji can be set in emoji fonts without licence trouble (`core/emojifonts.ts`, 14 Nov 2026). Each
licence was read at its source:

| Font | Licence (source) | Verdict |
| --- | --- | --- |
| Noto Color Emoji | SIL OFL 1.1 (github.com/googlefonts/noto-emoji `LICENSE`, google/fonts `ofl/notocoloremoji/OFL.txt`) | **offered** — on Google Fonts; the OFL asks nothing of documents that use the font |
| Noto Emoji (one colour, weight 300–700) | SIL OFL 1.1 (the same repository, google/fonts `ofl/notoemoji/OFL.txt`) | **offered**, as Light, Regular and Bold (`Noto Emoji\|300`, `\|700`) |
| Twemoji | graphics CC BY 4.0, code MIT (github.com/jdecked/twemoji `LICENSE-GRAPHICS`, `LICENSE`; Mozilla's COLR font Apache-2.0 code + CC BY graphics) | not offered: every PDF, slide or page that shows them must credit them — an obligation passed on to whoever writes the document |
| OpenMoji | CC BY-SA 4.0 (github.com/hfg-gmuend/openmoji `LICENSE.txt`) | not offered: credit as for Twemoji, and share-alike — an emoji changed or redrawn (a new one in its style counts as one easily) must be shared under CC BY-SA again. For a document an author may want to keep closed that is licence trouble |
| Fluent Emoji | MIT (github.com/microsoft/fluentui-emoji `LICENSE`) | licence fine (keep the notice with copies of the files), but Microsoft publishes pictures (SVG/PNG), no font: not a font here |
| Blobmoji | fonts OFL 1.1, images Apache-2.0 (github.com/C1710/blobmoji `README.md`, `LICENSE`) | licence fine; only a bitmap font of over 10 MB that Firefox and Safari do not draw: not offered |
| Apple Color Emoji, Segoe UI Emoji | proprietary | never (Only open fonts above) |

* **How they are served**: as Google fonts by name (`server/googlefonts.ts`). Noto Color Emoji is 25 MB
  whole (bitmaps), so the browser gets the css2 API's woff2 parts by Unicode range (`WEB_SUBSETS`:
  eleven parts, the page fetches only those of the emoji it draws); LuaTeX gets the whole TrueType file,
  fetched for the first build that names it (`texFileOf`, into the build's `ol-fonts/`). Noto Emoji is
  a variable font of 2 MB from the google/fonts repository like any other.
* **In the PDF**: `\olfont{Noto Color Emoji}{…}` is drawn by HarfBuzz (OLFONT_DEF adds
  `Renderer=HarfBuzz` for that family under LuaTeX: LuaTeX's own renderer has no colour bitmaps) —
  colour emoji, skin tones and flags come out as small images in the PDF. Noto Emoji is an ordinary
  outline font there.
* **Right-click on an emoji** (documents and markdown; `editor/emoji/emojimenu.ts`): the first row of
  the menu shows that emoji in each font — the device's own, Noto Color Emoji, Noto Emoji Light /
  Regular / Bold — the current one outlined; a click sets it (the emoji under the pointer, or every
  emoji of the selection when the pointer is in it). *Every emoji in the selection in ▸* and *Every
  emoji in the document in ▸* do the same for all of them, one undo step. The font is the `face`
  mark (Fonts by name): `\olfont{Noto Color Emoji}{😀}` in .tex, `<span style="font-family: 'Noto
  Color Emoji'">😀</span>` in markdown; choosing the device's own takes the mark off.
* **The emoji keyboard** (*Insert ▸ Emoji…*, the toolbar's ☺ button next to Link — Modern: a smiley —,
  the right-click menu's *Insert ▸ Emoji…*, **Ctrl+;** / **⌘;** while typing; `editor/emoji/picker.ts`,
  loaded on first use): one emoji per row with its **variants to the right** — the five skin tones of
  people and hands (one tone throughout a sequence), the colours of the hearts, circles, squares,
  books, diamonds, apples, cats, birds, bears, lemons and mushrooms — and the **other emoji below**,
  grouped as Unicode groups them (a bar of group buttons jumps there), *Recently used* first (the
  browser keeps the last 24: `ol.emojiRecent`), a search by name (all words; Enter takes the first).
  The font chosen at the top (`ol.emojiFont`) draws the keyboard and goes onto the emoji inserted as
  its `face` mark (the device's own: none; Noto Emoji has one colour, so its skin tones look alike). Touch-sized on touch screens, where it stays open after
  a pick (the iPad's emoji keyboard); Escape or a click elsewhere closes it. The data is
  `editor/emoji/emojidata.ts` (~70 kB, its own chunk), generated by `scripts/gen-emoji-data.mjs` from
  Unicode's `emoji-test.txt` (Unicode licence) — emoji up to version 16.0, which Noto Color Emoji draws.
* **On slides, posters and web pages** (`editor/emoji/deck.ts`): while typing in a text, *Insert ▸
  Emoji…* or **Ctrl+;** (in the keys of slides too) opens the same keyboard; the emoji goes in at the
  caret (the runtime's `exec`, as a link does). In an emoji font it is written as
  `<span style="font-family: 'Noto Color Emoji'">👍🏽</span>` (Noto Emoji's styles add `font-weight`),
  and the family is linked from Google Fonts in the page's `<head>` like the Text toolbar's fonts
  (`fontResource`, `Noto Color Emoji:wght@400`), so it survives presenting, the PDF and the website zip
  as any linked font does. A **right-click on an emoji** while typing in a text (the runtime selects
  it: `runtime/emojipick.ts`, the `contextmenu` message's `emoji`) shows the same row of fonts; a click
  puts the emoji back in that font (the device's own: `font-family: inherit`, as the Text toolbar's
  Default). Make an emoji… is not offered on slides yet.
* **Make an emoji…** (the keyboard's foot; `editor/emoji/make.ts`, server `emojimake.ts`,
  `POST /api/ai/emoji`): describe the emoji, pick the font whose style to follow (an open one: not
  the device's, whose emoji may be proprietary) and the example emoji (five by default); the
  examples are drawn in that font on a canvas (PNG, 160 px) and sent with the description to OpenAI's
  image edits endpoint (`/v1/images/edits`: several `image[]`, `background=transparent`,
  `output_format=png`, 1024×1024) on the **account's own OpenAI API key** (Settings ▸ AI; the server's
  `OVERLYX_OPENAI_API_KEY` is for spoken comments and is not used — without a key the panel says to add
  one). The model is `OVERLYX_AI_EMOJI_MODEL` (default `gpt-image-sunburst`, the one the owner named);
  when OpenAI answers that it does not know that model, `OVERLYX_AI_EMOJI_FALLBACK` (default
  `gpt-image-1`) draws it, and the panel says which one did. *Insert* saves the picture as
  `figures/emoji-<words>.png` in the project and inserts it as a graphic one line high (`height=1em`).
  30 a person an hour. Built against OpenAI's documented request and answer and checked with a
  stand-in (`tests/emoji.test.ts`); no real request was made while writing it.

## Text styles

*Document ▸ Text styles…*, the ✎ beside a style in the paragraph style list, or the list's last line
(*Text styles — fonts, sizes, colours…*) open `app/TextStyles.tsx`: a floating panel (the page stays
in view) where each kind of text — Title, Heading 1–4, Normal text, Quote — gets its font (any Google
font, the document's serif / sans serif / monospace or, for normal text, its LaTeX font sets; a
variable font's axes and OpenType features under *Axes & features*), weight (a slider with rungs at
Thin … Black: continuous for a variable font, its weights for a static one, Regular / Bold for
LaTeX's own fonts), size (rungs at LaTeX's sizes, any point size between), italic / small capitals /
capitals, colour, alignment, normal text's line spacing (rungs Single, 1.15, 1½, Double), the space
above and below, and for headings whether they run into their paragraph and a rule. Changes show at
once (`previewTextStyles`) and are saved a moment later. *Match the text at the cursor* takes the
font, size, weight, italics and colour of the text where the cursor is (Google Docs' "Update to match").

**Three layers** (`core/textstyles.ts`), the later winning — PDF = LaTeX's look ⊕ document ⊕ LaTeX
in the preamble; editor = PDF ⊕ my editor:

* **Document** (the panel's *Document & PDF*): the file's settings. Markdown: the front matter —
  `headings:` for the levels, `styles:` for `title`, `quote` and the body's colour, weight and font by
  name (axes, features); the body's family, size, line spacing and alignment are pandoc's `mainfont`,
  `fontsize`, `linestretch`, `justify`. .tex: the settings line's `overlyx_styles` (SETTINGS_KEYS),
  written into the managed block, and `paperfontsize`, `spacing`, `justification`, the fonts
  (a Google font for normal text: non-TeX fonts' `font_roman`). `stylesLatex` writes titlesec /
  titling / etoolbox / \color; a font by name is `\olfontset[weight,axes][features]{Family}`, the
  body's with a weight, axes or features `\olmainfont` (`fontface.ts`), regular and bold stay the
  font's own series (\bfseries). The build finds Google fonts by name (\olfont, \olmainfont,
  \setmainfont: OSFONTDIR, LuaLaTeX).
* **LaTeX in the preamble** (header-includes; a .tex file's own preamble — a person's or an
  agent's): `readTexStyles` reads its top-level statements and \AtBeginDocument's — \titleformat,
  \titlespacing, sectsty, a \renewcommand of a sectioning command or \@maketitle (with
  \@startsection read), titling's \pretitle, a patched \@maketitle, quotes' \AtBeginEnvironment,
  \justifying / \RaggedRight, setspace (\setstretch, \onehalfspacing, its package options),
  \linespread, \baselinestretch, \setmainfont, \color — not comments or other definitions. LaTeX
  says more than the keys, so it has the last word in the PDF: the managed block and a markdown
  document's preamble leave out OverLyX's LaTeX for what it sets (`stylesLatex`'s `tex`; with sectsty
  or a sectioning command of its own no titlesec at all; `nativeSettings` leaves spacing and
  justification to it). The exception: a setting chosen explicitly in a .tex document's Document ▸
  Settings (`\overlyx_managed_settings`) is written after the preamble and wins (`settingsOverTex`).
  The editor draws what it reads; the panel marks those settings *LaTeX* (a banner: *Show the
  LaTeX*, *Use these settings instead*). Setting such a setting in the document — or *Reset* —
  replaces the LaTeX: `takeOver` names its statements and what they set (every type they touch),
  the document keeps those values, `removeStatements` takes them out of the preamble (a
  `\usepackage[onehalfspacing]{setspace}` keeps its package); the panel offers *Undo*. A markdown
  header carries header-includes as `\overlyx_includes` for the editor.
* **My editor** (the panel's *Only my editor*, Settings ▸ User ▸ Text styles): `prefs.screenStyles`
  (every document, this browser), normal text's font `prefs.editorFont` (Settings ▸ Fonts ▸ Text font;
  `gf:Family|axes|features` for a Google font). Never the PDF, never another person's editor; the
  panel marks such settings *Mine*. Since 7 Nov 2026 they are Settings' User scope, under a project's
  (`.overlyx/settings.json` `textStyles`, `editorFont`) and under the document's own, which wins (core
  `cascadeStyles`: editor = defaults ⊕ User ⊕ Project ⊕ PDF) — the panel says in the document's view
  what your editor shows where the document sets nothing, and in yours where the document's own wins.
  Since 17 Oct 2026 the editor's text font follows the document unless chosen (`editorFont`
  'document' by default; a stored 'cm', the old default, not chosen is dropped).

The editor (`editor/paragraphsep.ts editorStyleLayers`, `stylesCss`): headings, title, quotes as
before; the body's weight, axes / features, colour and line spacing (`--ol-line-stretch`, the editor's
1.45 times the stretch: setspace's one-and-a-half is 1.25, double 1.667); justification
`html[data-justify]` (a markdown document is ragged right unless `\overlyx_justify`, a .tex document
justified unless its `justification` is false). Front matter values are read with YAML's escapes
undone (`\\` and `\"` in double quotes, `''` in single).

## Google Docs sync

*File ▸ Google Docs (sync, comments)…* links a document — markdown or `.tex` — to a Google Doc
and keeps the two in step both ways (`server/src/gdocs/`): you write in OverLyX, collaborators
read, comment and edit in Google Docs.

* **Connecting.** Each account connects its Google Drive once (OAuth, scope `drive.file`: OverLyX
  only ever sees the Google Docs it created). The sign-in's OAuth client and redirect address
  (`/api/auth/google/callback`) are reused — `auth.ts` hands a Drive connection's callback to
  `gdocs/google.ts`; the refresh token is stored encrypted (AES-GCM, key derived from the server
  secret) in `google_drive`. **Setup:** in the Google Cloud project of `GOOGLE_CLIENT_ID`, enable the
  *Google Docs API* and the *Google Drive API* (APIs & Services ▸ Library); `drive.file` is a
  non-sensitive scope, so no app verification is needed. Without the APIs enabled the dialog says so.
  Once per server, not per user: every account then just connects its Drive.
* **Google Docs that exist** (14 Oct 2026), through Google's file picker (`client/app/gpicker.ts`;
  `GET /api/gdocs/picker` hands it the API key, the app id and a short-lived access token of the
  account's own authorisation): a file picked there is one `drive.file` covers from then on, so the
  scope stays as narrow as before. **Setup**, also once per server: enable the *Google Picker API*,
  create an API key restricted to it and to the site's address, set `GOOGLE_PICKER_API_KEY` (the app
  id is the project number: the OAuth client id's prefix, or `GOOGLE_APP_ID`). The CSP then allows
  Google's script and frame (`security.ts`; only where the picker is set up). Two ways in:
  *Link an existing Google Doc…* in the dialog (`linkExistingGoogleDoc`; a Google Doc with tabs:
  the tab to be) — the base is the document as it is, so the first sync brings what the Google Doc
  holds differently as tracked changes by the Google side (whatever the mode) and writes nothing there; and
  *Import from Google Docs…* in the file browser (`gdocs/importing.ts`, `POST /api/projects/<p>/gdocs/import`)
  — the Google Doc becomes a markdown document, one with several tabs a **document group** (below),
  each document linked to its tab with what the tab holds as its base (the first sync, run at once,
  brings the comments over and writes nothing). Images and equations of a Google Doc that OverLyX
  did not create have no source bindings (`native.ts`): an import writes them as
  `[Google Docs image: …]` / `[Google Docs equation]` text, and the sync leaves their paragraphs
  alone on both sides (`UNKNOWN_WARNING`).
* **Tabs** (`gdocs_links.tab_id`; a link made by creating a Google Doc names none and syncs the
  first tab). A link to a tab reads the Google Doc with `includeTabsContent`, syncs that tab's body
  as a document of its own (`model.ts` `tabDocument`: own indices, lists, footnotes) and aims every
  request at it (`edits.ts` `inTab`: a `tabId` in each location and range). Comments belong to the
  file, so each Google comment goes to the linked tab whose text holds what it quotes (the first
  linked tab when none does), once (`commentScope`: a comment another tab's document took stays
  there); a thread written here becomes a comment anchored in its own tab. After each sync of a
  group's document, `reconcileGroup` brings the group in step with the tabs: a tab made in Google
  Docs becomes a document of the group (its comments come with the next automatic sync), the
  group's order, titles and nesting follow the tabs (a file keeps its name when its tab is renamed).
  A deleted tab unlinks its document, which stays. A plain document linked to a Google Doc that
  gains tabs says so in the sync report.
* **The model** (`gdocs/model.ts`). A document projects to blocks Google Docs can hold: headings
  (the document's top heading level is Heading 1), paragraphs, bulleted / numbered lists with
  nesting, quotes (indented), code blocks (monospace lines on a grey ground), tables, text with
  bold / italic / underline / strikethrough / monospace / links / super- and subscript, real
  footnotes. New links start with a DOCX import (`gdocs/docx.ts`, Pandoc): local figures are embedded
  and formulas become native Word equations, which Google converts to native Docs equations.
  The export uses a disposable accepted-view copy; notes are omitted and source files stay intact.
  Pandoc is required on the server (`apt install pandoc`, or `OVERLYX_PANDOC_BIN` for a custom binary).
  It runs in the existing sandbox on staged project images, with no network; PDF/SVG and other
  non-raster figures go through the existing PNG converter. Remote images must first be stored
  inside the project. Conversion warnings or an object-count/type mismatch fail linking visibly.
  Citations remain `[@key]` text and cross-references `[ref: label]`. Tracked changes are shown as accepted (the
  API cannot write suggestions); notes are left out; comment threads become Google comments.
* **Writing** (`gdocs/edits.ts`): the Google Doc is diffed against the blocks and edited in place
  with `documents.batchUpdate`, back to front — a changed paragraph word by word (narrowed to the
  characters that changed), formatting as style updates, new and removed blocks as insertions and
  deletions — so comments anchored in Google Docs keep their text. It goes in rounds that re-read
  the document: a new table is inserted empty and filled in the next round, a new footnote likewise,
  lists get their bullets last (createParagraphBullets reads nesting levels from leading tabs).
  Paragraphs with suggestions pending in Google Docs are not touched. A seeded fuzz test
  (tests/gdocs.test.ts) checks that random edits always converge.
* **Images and equations after import** (`gdocs/native.ts`). Moving Google named ranges bind each
  imported object to its original source. The reader retains object-only paragraphs and the full
  UTF-16 span of every equation; the writer edits the ordinary text between objects, never their
  contents. New, deleted, reordered or edited objects cannot be recreated through the Docs API:
  affected changes are skipped and warnings persist in the link status and dialog. The API does
  not expose equation contents or image byte changes, so edits to those contents in Google Docs
  do not return to the source. Changes to local image bytes also need a new export. Unmatched
  objects, positioned images and footnotes containing native objects protect their paragraphs
  from rewriting. Unlinking and creating a new Google Doc exports a fresh snapshot; the old Google
  Doc keeps its original comments and history, and the new one must be shared again. Source comment
  threads can be recreated as new comments; Google's original anchors and authorship are not transferred. Existing
  text-only links keep their placeholders and their original file IDs; the dialog explains how
  to create a rich replacement. No sync reimports DOCX into an existing Google Doc.
  Google conversion can simplify complex math even when it preserves the native equation count:
  a live PDF check flattened a two-row matrix to one row. The dialog tells users to review complex
  equations after import; object counts verify preservation, not mathematical layout fidelity.
* **Reading back** (`gdocs/sync.ts`). Each sync compares the Google Doc with the blocks it held after
  the previous sync; what changed there is mapped onto the document as it was then and applied
  through the agents' edit path (`docedit.ts`), merged with edits made here meanwhile. How they
  arrive follows the document's mode (`isTracking`, the header's `\tracking_changes`): while
  Editing they are applied as they were made (plain edits; the user's report of 17 Oct 2026: every
  Google edit had arrived as a tracked change); while Suggesting they are tracked insertions /
  deletions by “Name (Google Docs)” (Drive's last modifier) — accepting them changes nothing in
  Google Docs, rejecting them takes the Google Doc back. Linking an existing Google Doc with 'merge'
  always brings its differences in tracked (`syncDoc(…, { pullTracked })`): they are for review.
  The base (`base_text`, `base_google`) moves along with the sync, not only at its end: to what the
  pull brought in, and after each write into the Google Doc (a round of requests, a DOCX upload) to
  the document as written and the Google Doc as read back. A sync that stops half-way (a refused
  write, a rate limit, a restart) therefore leaves nothing of its own for the next one to take for
  an edit made in Google Docs — a table goes in empty in one round and is filled in the next, and a
  stop between the two used to empty the table here. Each write names the revision it was planned
  against (`writeControl.requiredRevisionId`); when somebody typed there in between, Google refuses
  it ("The required revision ID … does not match"), and the sync starts over from the pull (three
  attempts, then "being edited" on the link). Still open (review of 28 Nov, rconn.md G4): what is
  typed there between a write and its reading back is taken for a difference by the next round.
* **Comments** both ways: a Google comment becomes a thread right after the text it quotes, its
  replies messages; a thread written here becomes a Google comment (anchored to the text before it
  with the Docs API's `insertComment` where the project has it — it is in preview — else a Drive
  comment quoting that text, which Docs lists unanchored), its messages replies; resolving and
  reopening go both ways. `gdocs_links.comments` maps threads to comments, so nothing is sent twice.
* **When**: every minute (`startAutoSync`) a linked document is synced if it was saved since its
  last sync or Drive reports a new version of the Google Doc; *Sync now* in the dialog any time;
  *Sync automatically* off leaves it to the button. The sync uses the Drive of whoever linked the
  document. Unlinking keeps the Google Doc; a link whose document is gone is dropped. An automatic
  sync that fails waits longer each time (1, 2, 4 … minutes, an hour at most; in memory) — a deleted
  Google Doc or a lasting rate limit is not asked about every minute for ever; *Sync now* always
  runs, and a sync that works ends the waiting. Every call to Google has a time limit (30 s, a DOCX
  upload 2 min); a rate limit (429, or Drive's 403 `userRateLimitExceeded` / `rateLimitExceeded`),
  Google's own failures and a read that got no answer are asked again with exponential back-off, or
  after the `Retry-After` Google sends (up to 30 s), three times at most (`gdocs/errors.ts`).
* **Tests**: `tests/gdocs.test.ts` runs against `gdocs/fake.ts`, a simulation of the Docs / Drive
  APIs (indices, paragraph joins, bullets from tabs, tables, footnotes, anchored comments, tabs:
  a body per tab, requests routed by their `tabId`, a collaborator adding tabs);
  `tests/gdocs-tabs.test.ts` covers importing a Google Doc with tabs as a group, per-tab syncing both
  ways, comments by tab, new and renamed tabs, and linking a document to a Google Doc that exists.
  `e2e/gdocs.spec.ts` needs a server started with `OVERLYX_E2E_GOOGLE_STUB=1`: the simulation
  instead of Google, a Drive connection without the consent screen, and `/api/gdocs/e2e/*` for the
  test to play the collaborator (`/api/gdocs/e2e/create` makes a Google Doc with tabs for the
  picker, which the stub replaces by a prompt listing the simulated account's Google Docs).
  `tests/gdocs-native.test.ts` adds a real DOCX-import readback fixture, variable-width equation
  spans, moving object bindings, comment preservation, text pullback beside equations, skipped
  object edits and failed conversions.

## LessWrong sync

*File ▸ LessWrong (sync, comments)…* links a document — markdown or `.tex` — to a LessWrong draft
and keeps the two in step both ways (`server/src/lesswrong/`, 21 Oct 2026): you write in OverLyX,
readers comment and edit the draft on LessWrong before it is published. It goes through
LessWrong's own agent API — its MCP server (`https://www.lesswrong.com/api/mcp`); the code cites
the ForumMagnum sources it follows (`app/api/mcp/mcpServer.ts`, `app/api/agent/*`,
`server/oauth/oauthProvider.ts`; a shallow clone for reference is in
`/mnt/HC_Volume_107166861/jan/forummagnum`).

* **Connecting** (`lesswrong/api.ts`). LessWrong's MCP server is behind OAuth 2.1 with dynamic
  client registration: on the first connection OverLyX registers itself (`POST /oauth/register`,
  redirect `<public url>/api/lesswrong/callback`; the client id and secret are kept, encrypted, in
  `lesswrong_client` — nothing to set up on this server), then the account goes through LessWrong's
  consent page with PKCE (scope `lesswrong:access`, resource `…/api/mcp`). The access token lasts
  90 days and has no refresh token: the dialog offers *Connect again* in its last two weeks; stored
  encrypted in `lesswrong_accounts`. The MCP server is stateless, so each tool call is one JSON-RPC
  `tools/call` POST with the bearer token (no `initialize`). **The way back is a POST**: LessWrong's
  consent form answers Allow with a 307 (Next.js `NextResponse.redirect`), so the browser repeats the
  form POST to `/api/lesswrong/callback` — cross-site, so without the `SameSite=Lax` session cookie
  (the first try on 21 Oct got `{"error":"not authenticated"}`). The callback therefore lives outside
  the signed-in API (`lessWrongCallbackRoutes`): the POST is sent on as a 303 GET, which carries the
  session. The connection under way (state, PKCE verifier) is in an encrypted cookie, so a deploy
  meanwhile does not lose it. `[lesswrong]` log lines say how a connection went.
  `scratch/lw-oauth-fake.mjs` plays LessWrong's OAuth (307 included) for
  `scratch/lw-connect-probe.mts` (a server with `OVERLYX_LESSWRONG_URL=http://localhost:3005`).
* **Linking.** LessWrong's API cannot create or publish posts (its GraphQL API takes only the
  site's login cookie), so the user starts a post on LessWrong — in the normal rich-text (Lexical)
  editor: **the agent API does not work on posts in LessWrong's Markdown mode** — and pastes its
  address: `lesswrong.com/editPost?postId=…` (with `&key=…` after "Anyone with the link can:
  Edit"), a `/posts/<id>/…` address or the id. An empty draft gets the document in one
  `insert_block`; an empty document gets the draft; when both hold text, the document's replaces
  the draft's (`keep: 'ours'`) or the draft's differences come in as tracked changes (`merge`).
  One draft syncs with one document. The post's title, its publishing, and images from the
  project stay LessWrong's (images with web addresses go along).
* **The model** (`lesswrong/model.ts`). Both sides are compared as this server's markdown: the
  draft's markdown (`read_post`: Lexical → HTML → Turndown) and the document's projection
  (`projectDocument`: tracked changes as accepted; comment threads, notes, raw LaTeX / HTML,
  labels, project images and the LaTeX title block left out) are parsed with `core/md/parse.ts`
  and every paragraph written back with `md/write.ts` — the keys of the block diff, so `*   `
  vs `-` bullets, `*em*` vs `_em_` and footnote labels do not count. Top-level blocks (a list is
  one, its items its paragraphs) are the unit: `lcs.ts` regions, aligned within a region by their
  words.
* **Writing into the draft** (`planPush`). LessWrong edits by text, not position, so the sync
  works in rounds, reading the draft again after each: first deletions (`delete_block` by a prefix
  unique among block starts — a list item on its own, any other block whole), then word-level
  replacements (`replace_text`: the differing words, widened to whole words and until the quote
  occurs once in the draft — LessWrong folds case and punctuation — with the replacement as inline
  markdown), then insertions (`insert_block` after the block before, or `start`/`end`; inserts are
  top-level only, so a list that gains an item, a paragraph that changes kind, or a change in a
  table, display equation, footnote or code block is written again: deleted, then inserted). An
  edit LessWrong refuses is not tried again in that sync (a warning says so); a block that cannot be
  deleted is not inserted again. After the rounds, blocks LessWrong keeps its own way with the same
  words are remembered as the same (`settle`, the link's `equiv`), so later syncs leave them.
  Refined after the first real draft (21 Oct 2026, a post pasted into LessWrong before it was linked):
  * **Footnotes** — LessWrong's API makes a footnote only from inserted markdown and puts its note
    right below the inserted block (its editor keeps the first footnote section wherever it is), so a
    paragraph with footnotes is never written again: its words are replaced stretch by stretch
    between the footnotes; a changed footnote is left to LessWrong's editor (a warning).
  * **Images LessWrong has** that the document does not (it sends no images from the project) are
    LessWrong's: blocks without text are left out of the diff (`ownBlocks`), and a replacement that
    would take in an image is not made.
  * **Looks, not markup**: keys compare paragraphs as they look (`looks`: runs of spaces as one and
    outside emphasis, a formula the same in or out of emphasis, footnotes as plain text — Turndown
    gives a footnote's text only); the projection sends runs of spaces as one.
  * **One replacement per place**: a paragraph that differs in places at least sixteen words apart
    gets one `replace_text` each (`stretchOps`), so comments anchored between them stay.
  * Each sync that did something logs `[lesswrong] <doc>: synced — … characters in, … edits out, …
    refused, … warnings, … rounds` (counts only). To see what a sync would do: read a draft's markdown with its
    link-sharing address (`/api/editPost?postId=…&key=…`, `Accept: text/markdown`) and plan against it.
* **Edits made on LessWrong** come in as edits by "LessWrong" through the agents' edit path
  (`withLessWrongChanges` against the draft stored at the last sync) — directly while Editing, as
  tracked changes while Suggesting (the document's mode is kept). A replaced paragraph keeps its
  LaTeX layout when LessWrong's is its markdown form (a numbered section that is a `#` heading
  there) and what LessWrong never showed of it (comment threads, labels, raw LaTeX).
  **Open suggestions** on LessWrong (`<ins>`/`<del>` in its markdown) are LessWrong's until
  accepted there: the text is read without them, and paragraphs holding one are not edited.
* **Comment threads.** A thread written here becomes a LessWrong comment at the text it follows
  (`comment_on_draft`, by "<author> (OverLyX)"). LessWrong's threads can only be read and answered
  through the link-sharing routes (`/api/editPost`'s "Comment Threads" section, parsed by
  `parseThreads`; `/api/agent/replyToComment`), which need the draft's link-sharing key: with it,
  LessWrong's comment threads come here with their replies, replies go both ways, and a thread
  resolved (gone from the open threads) on LessWrong is resolved here; without it only threads
  written here go there (with their replies so far in the comment). Resolving here stays here (no
  API for it). The key can be added later in the dialog (`POST /docs/<id>/lesswrong/key`).
* **Syncing on its own** (`startLessWrongAutoSync`): a minute after an edit here; LessWrong is
  read every 3 min while the document is open here, every 10 min when something changed in the
  last day, hourly otherwise (each `read_post` opens a collaboration session on LessWrong's side).
  The ⇄ chip shows the link (`syncPeers.ts`). **Progress:** linking answers once the draft is checked
  (`read_post`, the link-sharing key) and the first sync runs on; `Sync now` answers within 15 s and
  a longer sync runs on (proxies cut long requests) — the link's `syncing` (`LwProgress`: phase,
  edits sent, since) is shown by the dialog (polled every 1.5 s) and the chip, `lastReport` says what
  a finished one did. Deleting a document or its project drops its link;
  deleting the account disconnects (and revokes) LessWrong. The privacy notice lists LessWrong.
* **Routes** (`lesswrong/routes.ts`): `GET /api/lesswrong/status?doc=`, `GET /api/lesswrong/connect`,
  `GET /api/lesswrong/callback`, `POST /api/lesswrong/disconnect`, `POST /api/docs/<id>/lesswrong/{link,key,sync,unlink,auto}`.
* **Tests**: `tests/lesswrong.test.ts` against `lesswrong/fake.ts`, a simulation of the agent API's
  matching rules (it needs `LYX_LAYOUT_DIR` pointing at LyX's layouts for the `.tex` case, as every
  `.tex` test does); `OVERLYX_E2E_LESSWRONG_STUB=1` starts a server with the simulation (connect
  without LessWrong, `/api/lesswrong/e2e/{create,post,edit,comment}` to play the reader). **Not yet
  run against the real LessWrong** (as of 21 Oct 2026): the request shapes follow ForumMagnum's
  source, the quote-matching details are its documented rules.

## Document groups

Documents that belong together and read as one — the tabs of a Google Doc, a report's chapters — are
a **document group** (`core/docgroup.ts`): a folder with a manifest, `.overlyx-group.json`, listing
its documents in order with the titles shown for them and how deep each is nested
(`{ "version": 1, "title": …, "members": [{ "file": "aims.md", "title": "Aims", "level": 1 }] }`;
`file` is a name in the folder). Being a file, a group travels with the project through git, synced
clones and VS Code (there it is an ordinary folder). The file listing reads the manifest
(`projectfiles.ts` `collect`: a directory entry's `group`); the file browser shows the folder as one
entry — its title, a count, a coloured rule tying its documents together — with its documents in the
group's order under their titles (nested ones indented) and the folder's other files after them. A
manifest that does not parse leaves an ordinary folder. Groups are made by importing a Google Doc
with tabs (above), which keeps them in step with the tabs. A member deleted or renamed in the
explorer leaves the manifest or is renamed in it (`server/docgroups.ts`); a Google Docs tab whose
document was deleted (or unlinked) here is remembered in `gdocs_dropped_tabs` (per folder) and not
brought back — before, every sync re-created it as "Proposal 2.md", "Proposal 3.md" (17 Oct 2026). A
renamed document keeps its link (`gdocs/sync.ts filesMoved`). Such a tab can be given to another
document of the folder: *File ▸ Google Docs* on an unlinked document of a group folder offers the
group's Google Doc's tabs nothing syncs with (`folderGoogleDoc`; the one of its title first), and
linking to an existing Google Doc asks whose text to keep (`linkExistingGoogleDoc` `keep`): 'ours'
takes the Google Doc as it is now as the base, so the sync writes this document over the tab; 'merge'
(as before) takes this document as the base, so the Google Doc's differences come in as tracked
changes. A tab another document syncs with is refused; an explicit link un-drops the tab, and its
document joins the group (`reconcile` takes a folder as the Google Doc's group when any member syncs
with one of its tabs). The user's case (17 Oct 2026): the import's Proposal.md vanished from disk 40 s
after the import and came back unlinked; the tab lived on in "Proposal 2/3.md", whose deletion
dropped it — nothing synced Proposal.md. When the open document is deleted the
tab goes on to another document of its folder (`FileBrowser siblingDocument`), not to the start
screen; deleted from the explorer there is no error toast.

A document of a group folder that syncs with none of the Google Doc's tabs shows a ⚠ *Not synced with
Google Docs* chip (`folderSyncsTabs`, the database only; `externalSyncOf` `googleUnlinked`) that opens
File ▸ Google Docs, where the tab is offered.

**One white surface** (17 Oct 2026): a document's canvas is the page's colour in Modern too — no warm
canvas round the sheet, no sheet edge — and the notes pane is not tinted; the sash's line shows on
hover only. Slides, posters and the start page keep their canvas.

**The file explorer** shows documents first (LaTeX, LyX, markdown, whiteboards, slides / posters /
pages, and the folders holding them); what is not a document — pictures, .bib, .sty, scripts, data,
PDFs, folders without a document — waits in a folded **Other files (n)** row at the end of each folder
(`FileBrowser renderChildren`; opens by itself for the file being shown, or one just uploaded or
created).

## The .tex format

A document is a normal LaTeX file. OverLyX only relies on a few conventions, all of them
invisible to LaTeX itself:

* **A managed block** right before `\begin{document}` (between `%% OverLyX ---` and
  `%% end OverLyX ---`) holds the packages and macro definitions the *content* needs
  (`ulem`/`xcolor` and the change-tracking macros, `graphicx`, `booktabs`, `textcomp`, the
  `\lyxgreyedout` environment, …) — everything the user's own preamble (and the project's own
  `.sty` files it loads) does not already load — and one `%% overlyx-settings: {...}` line with
  what LaTeX cannot express (LyX layout modules, citation engine, whether tracked changes are
  shown in the PDF, …). It is rewritten when what it should hold changes (a file brought from
  elsewhere gets one only when its content needs something); put your own preamble above it.
  natbib is loaded through `\@ifpackageloaded`: a journal class or conference style may load it
  itself, and loading it again with options is an option clash.
* **Change tracking**: inserted / deleted text is wrapped in LyX's `\lyxadded{Author}{Tue Aug 26
  14:03:00 2026}{…}` and `\lyxdeleted{…}{…}{…}` macros (a deleted paragraph break is
  `\lyxadded{…}{…}{¶}`). With *show changes in output* on, the managed block defines them to
  print coloured / struck-out text (as LyX does); off, they print the final text.
* **Notes and comments** are comment blocks: `%% @note`, `%% @comment` or `%% @greyedout` on a
  line of its own, the note's LaTeX on `%% ` lines, and `%% @end` on a line of its own (a blank
  `%%` line is a paragraph break, nested notes carry another `%% `; a block without the closer —
  older files — ends at the first line that is not `%% …`). A folded note is `%% @note collapsed` (LyX's *status collapsed*);
  without the word it is shown open. A comment thread's messages are paragraphs headed
  `Name (2026-08-26 14:03):`, the first one marked `[resolved]` when resolved. A note inside a
  paragraph is preceded by `%` at the end of the line, so the surrounding text joins as in TeX.
* **New paragraphs are written on one line; existing ones keep their line breaks.** A paragraph
  OverLyX writes fresh (typed in the editor, pasted, an agent's new one, one split or joined) is
  one line of the file; a paragraph the file has wrapped over several lines (by a person, Overleaf,
  an agent, LyX's 65 columns) keeps its line breaks when it is edited — a word changed is that line
  changed (`tex/preserve.ts patchSource`; where the change cannot be placed in the file's text, or
  the result does not read back right, the paragraph is written whole, on one line). The text
  editors wrap to their width.
* **Child documents** (`\input{appendix.tex}` from the body) are fragments without a preamble;
  their first line is their settings line. They are edited on their own and built through their
  master. `\input`s in the preamble (`macros.tex`, `preamble.tex`) are plain text files.
* **Everything else is LaTeX**: sections, lists, theorems (from the class's LyX layout), floats,
  captions, graphics, tables (`tabular`/`longtable`, `\multicolumn`/`\multirow`, booktabs),
  citations, references, footnotes, macros (`\newcommand` / `\global\long\def` in the body keep
  their position, as in LyX; a macro's on-screen *display* form, LyX's second definition line, is
  the trailer `%% @display {…}` on the definition line — only a definition at the document's top
  level is such a macro: one inside a group (`{…}`, `\begingroup … \endgroup`) or an environment, like
  a table float's `\renewcommand{\arraystretch}{1.5}`, is local in LaTeX and stays raw LaTeX, written
  as it was, not as a global `\global\long\def`), fonts, quotes, accents. What is not understood is kept verbatim as
  raw LaTeX (shown like LyX's ERT) with its arguments still editable as text; LyX-specific
  spellings (`\SpecialChar`, protected spaces, …) are written as their LaTeX equivalents. Inside
  such raw LaTeX (an environment OverLyX does not know, like `titlepage`; an unknown command's
  argument) an alignment declaration (`\centering`), an alignment environment and a heading stay
  raw too (an abstract there stays an abstract, but the writer opens and closes the class's title
  block — `\begin{frontmatter}`, `\maketitle` — only in the main text and never inside raw LaTeX,
  so elsarticle's raw `\begin{frontmatter}` around it is not doubled), braces inside an unknown
  command's argument are its syntax and stay as written (`\affiliation{organization={Dept,
  University}}`; a group that declares a font is the writer's), and what is declared inside ends with it — as it does in a group that holds raw LaTeX:
  its braces (or `\begingroup`/`\endgroup`) stay, as raw LaTeX, so `{\mymacro} text` and
  `{\setlength{…}{…} …}` keep their scope, also across paragraphs where neither brace is in an
  aligned, nested or environment paragraph (`{\VERYHuge … \par}`). An unknown command's optional
  argument is raw LaTeX unless it holds paragraphs (a paragraph break, an environment, `\par`):
  then it is text between raw `[` and `]`, read like a brace argument, and the first `]` outside
  braces closes it, as in TeX — `\twocolumn[ title block or abstract ]`; the writer keeps raw `\begin`/`\end` and
  braces out of its font groups and puts one alignment environment around paragraphs that raw
  LaTeX links, so it never splits an environment.

`scripts/import-lyx.ts` converts a project's `.lyx` files (children as fragments, SVG/EPS
graphics as PDF); the LyX settings become a real preamble, exactly as LyX's own export writes it.

### Document health

Because the file is plain LaTeX, anything can edit it outside OverLyX — git, another editor, a
merge — and can break one of the conventions above (a managed-block marker, the settings JSON, a
`\begin{document}`/`\end{document}` pair, brace balance). `packages/core/src/tex/health.ts`
(`checkTexHealth`) checks for this on every load and external change; a banner appears above the
editor listing what it found. Two ways to fix it:

* **Repair** (`Document ▸ Document health ▸ Repair`, or the banner's button) mends only the
  mechanical cases — a managed-block marker missing next to its counterpart — by text surgery, and
  never touches document content. It's a no-op when nothing mechanical is wrong.
* **Escalate to AI…** sends the broken file and the detected issues to an OpenRouter model (see
  "Secrets" above) along with the format spec, and shows the proposed fix in a merge/diff editor
  (`app/diff.ts` + `Dialogs.tsx`'s `AiRepairDialog`) for you to review line by line before applying
  — nothing is written until you click *Apply*. A version of the file from just before either kind
  of repair is kept (Versions panel), and applying an AI proposal is refused if the file changed
  since the proposal was generated.

## MCP connector

Any [MCP](https://modelcontextprotocol.io)-compatible client (ChatGPT, Claude, Claude Code, …) can
connect as a collaborator — to **all of an account's projects at `<origin>/mcp`** (each tool takes a
`project` argument; `list_projects` names the reachable ones and the account's role is checked on
every call), or fixed to one project at `<origin>/mcp/<owner>/<project>` (the classic form in File ▸ Git
repository…, `Git.tsx`). Projects are named by their key `<owner>/<name>` (document ids
`<owner>/<name>/<path>`); a name a project had before (see *Project addresses*) is still accepted.
Two ways to authenticate:

* **Account token** (`Authorization: Bearer olx_…`; created in File ▸ Git repository…, revocable)
  — the same one manually configured for Git and the CLI. MCP changes are attributed to the account.
* **OAuth 2.1** (`packages/server/src/mcpOauth.ts`) — for ChatGPT and other clients that speak the
  MCP authorization flow: RFC 8414/9728 discovery under `/.well-known/…`, dynamic client
  registration (RFC 7591) plus ChatGPT's URL-client-id form, authorization code + PKCE (S256),
  RFC 9207 `iss`, refresh-token rotation. The consent page rides the normal session cookie; an
  approved grant mints a separate expiring credential named after the client, so it is listed under
  OAuth connections and revoking it cuts only that connection. In ChatGPT: Settings ▸ Apps ▸
  Developer mode ▸ Create, server URL `https://overlyx.app/mcp`, OAuth — the `search`/`fetch` tool
  pair serves deep research (citations link into the app), the full tool set works in developer
  mode (read-only tools are annotated, so only writes ask for confirmation).

A token or grant stands for the *account* behind it — in every project it gets that account's role
(viewers read; edit access is needed for `propose_edit`, the comment tools and the write tools).
`packages/server/src/mcp.ts` implements the connector on top of `@modelcontextprotocol/sdk`'s
Streamable HTTP transport — stateless (one request/response per JSON-RPC call, no session) for
every client except those in `SESSION_CLIENTS` (`mcpAgents.ts`: Claude Code, clientInfo
`claude-code`), which get a session at initialize (`Mcp-Session-Id`, a GET event stream for pushed
messages, DELETE ends it). Sessions are rows in `mcp_sessions`: a request with a session id the
process does not know (after a restart) brings its session back for the same token instead of a
404 (Claude Code itself re-initializes when its event stream drops). A GET or DELETE without a
session answers 405. `OVERLYX_MCP_LOG=1` logs one line per request (method, tool, session,
clientInfo, User-Agent). It exposes these tools:

* `list_documents`, `read_document(path, from_line?, to_line?, paragraphs?)` — the project's `.tex`
  documents and one document's LaTeX source (`text`) plus its paragraphs (index, layout, depth, plain
  text) for the paragraph tools, and `total_lines`. An agent can ask for less of a long document:
  `paragraphs: false` leaves the list out (it repeats the text), a line range gives those lines only
  (the list then only with `paragraphs: true`). Without the new arguments the answer is as before.
* `edit_document(path, old_text, new_text, replace_all?)` — the main edit tool: replaces a passage of
  the document's source, the way coding agents edit files. `old_text` must be unique; it may be
  quoted without the `\lyxadded`/`\lyxdeleted` markup the source contains, and with different
  whitespace (`docedit.ts` `replaceInSource`; a miss reports where the quote diverges). The result
  carries `now_reads`, the edited lines as they now read, for follow-up edits.
* **Every document edit is tracked, and only what changed is marked.** Whatever the tool, the
  edited source or paragraphs are diffed against the live document (`core/src/lyx/trackdiff.ts`):
  paragraphs are aligned, similar ones diffed word by word (a single changed word down to its
  characters: 202~~5~~6), formulas and links as units, footnotes, boxes, floats and same-shaped
  tables entered and diffed inside; the result is `\lyxadded`/`\lyxdeleted` runs and tracked
  paragraph breaks attributed to the agent — the representation a human's
  Track Changes produces, reviewable and rejectable from the Review toolbar. The author is the
  assistant, its model and whose agent it is, `"Claude (Opus 5.5) [Jan]"` (`core/src/agentname.ts`;
  until 25 Oct 2026 `"<agent> (MCP)"`): MCP does not say which model a client runs, so the editing and
  comment tools take an optional `model` that the agent's `mcp_agents` row keeps (`noteAgentModel`);
  the Agent panel's agent signs with its thread's provider and model (`agent.ts panelAuthor`). The
  editor greys these authors' changes (`isAgentAuthor`). Accept all gives exactly
  the agent's version, Reject all exactly the previous one. Text already marked deleted is invisible
  to the comparison (it stays deleted when the agent's version leaves it out); another author's
  pending insertion that the agent keeps stays theirs; the agent's *own* pending changes in an edited
  region are taken back and re-derived, so refining a proposal never stacks changes on changes.
  Other people's concurrent edits elsewhere survive (three-way merge, `mergeLyx`). The preamble is
  never tracked: a change to it is applied directly and the result says so (`applied_directly`). A
  command the document defined itself and an edit renamed or removed (`\newcommand{\R}` →
  `\newcommand{\Real}`) is remembered on the open document (`retiredMacros`): the agent's own
  struck-out formulas that use it are removed instead of struck out (a `\lyxdeleted` formula is still
  typeset, so a tracked macro rename never compiled), and the result names the formulas that still
  use it. Whether anything changed is judged by the text, not by the marks — a preamble edit or
  one's own pending insertion taken back is no longer reported as "nothing changed".
* Agent edits of one document run one after the other (`withDocLock`), and a direct edit reads the
  document after its restore-point commit: two calls in flight used to both report success while the
  later one replaced the earlier one's change. Requests over 2 MB, or not JSON, get a JSON-RPC error
  (413 / parse error), not Express's HTML page. `create_document` puts the account's name in
  `\author`, as the editor does.
* `propose_edit(path, paragraph_index, new_text)` — replaces one plain, uniformly formatted text
  paragraph's text (formulas / insets / mixed formatting are refused).
* `list_comments(path)`, `add_comment(path, text, paragraph_index?)`, `resolve_comment(path, index)`
  — comment threads anywhere in the body, inside tables, floats and other insets included (same
  `Note Comment` inset shape and header convention — `Name (date time):` — as the client's comment
  cards); new threads attach at the end of a top-level paragraph. On an HTML deck, poster or web page
  `list_comments` reads the page's `data-ol-comments` threads (`core/voicecomment.ts agentComments`:
  index, slide, the object, messages, resolved; a spoken comment's `spoken` words at their time into
  the recording and its comment pen strokes as `drawn`: ids, box, the objects under them) and
  `resolve_comment` resolves one there, its comment pen strokes removed with it.
* `build_pdf(path, wait_seconds?)`, `build_status(path)` — compile with latexmk (viewers may,
  like in the app) and read the result: status, LaTeX warnings, and the compile-log tail. A build
  started before the latest edit never counts. A failed build_pdf also returns the first errors
  (`file:line: message — at «context»`), `previous_build` (for the Agent panel: the last build before
  its changes in this turn) and a note when it built before — "a recent edit broke it".
* `undo_turn(turns_back?)` — only for the Agent panel's agent: take back one of its turns exactly
  (see the Agent panel above).
* **Local agents edit here, directly.** Claude Code, Codex or any MCP client on the user's own
  machine connects to `/mcp` with the account token and edits the project files on this server — no
  local copy, no sync, no shell. The way to register it is the CLI: `overlyx mcp install` (offered by
  the installer and by `auth login`) registers `overlyx mcp serve` with Claude Code (user scope) and
  Codex (`~/.codex/config.toml`) — a stdio bridge that reads the current login and the server's
  `/cli/mcp.json` (endpoint, header template) at every session and relays MCP messages (Streamable
  HTTP: session id, SSE answers, the GET event stream for Claude Code's session, DELETE at the end),
  so a changed connector, endpoint or token needs no re-registration; an installed CLI updates itself
  (checksummed, at most hourly from the bridge). Started in a git clone of an OverLyX project, the
  bridge prepends to the initialize `instructions` which project the directory is, and that its files
  are edited here — through the VS Code extension's local tools (below) where the agent has them — and
  pushed with git; the server tools are for the server's copy. The OverLyX repository registers the bridge for
  agents working in a clone of it: `.mcp.json` and `.codex/config.toml` run the checkout's own CLI
  (`packages/cli/bin/overlyx.js`). The Git dialog shows these steps, and the direct `claude mcp add
  --transport http …` / Codex `url` + `bearer_token_env_var` forms for use without the CLI. Claude Code asks before the
  first use of each tool of a server, and "don't ask again" holds only for the directory it was started
  in, so `mcp install` also adds `mcp__overlyx` to `permissions.allow` in Claude Code's user settings
  (`$CLAUDE_CONFIG_DIR` or `~/.claude/settings.json`, merged and written atomically; `--ask-each-time`
  skips it, `mcp uninstall` takes it out). Started anywhere, Claude Code then works on OverLyX without
  prompts.
* **Local agents next to the VS Code extension** (`packages/vscode/src/agents/`): the extension
  ships a second bundle, `dist/agents.cjs`, an MCP server over stdio (`overlyx-local`) with
  `edit_document`, `write_document`, `add_comment` and `reply_to_comment` for the `.tex` / `.md`
  documents in the agent's working directory (`localEdit.ts runTool`): the tracked diff is the
  server's (`core/lyx/docedit.ts` — moved there from the server, which re-exports it —
  `applyTrackedSource` / `applyPlainSource` / `replaceInSource`) on an `EditableDoc` over a
  `TextStore`, written with the extension's preserving writer (`host/texdoc.ts`: unchanged paragraphs
  keep their bytes), per document one edit at a time and redone when the text changed meanwhile. A
  child document is parsed in its master's project directory (`projectDirFor`); non-UTF-8 files are
  refused. The author is the MCP client (`claude-code` → "Claude Code", `codex…` → "Codex"). **Where
  the edit applies:** when a VS Code window has the document open (its `open/<pid>.json` lists the
  file and its bridge address), the tool server hands the call over (`POST <bridge>/api/agent/tool`,
  token in the URL; the list is mode 0600); the extension runs `runTool` with the editor's text as the
  store, in turn with the webview's updates (`OpenEditor.agentEdit`, editorProvider.ts: syncFromDisk,
  compute on `document.getText()`, `DocSession.writeAgentText`, snapshot to the webview, save — so the
  agent reads and builds the result from the file). Unsaved typing survives even in the paragraph the
  agent changes; only keystrokes still in the webview's debounce can conflict. **The window only
  takes the call while it can finish it** (`agents/handover.ts inEditor`, 13 Oct, the user: "allow
  editing as long as the agent process in control is live"): applying goes through VS Code's
  document API, which with Remote-SSH is answered by the window on the user's own computer — while
  that connection is down (laptop asleep, network dropped; VS Code may not notice for hours, so the
  extension host and its bridge live on) the reload never comes and edits never apply, which made
  agents' edits fail with "VS Code did not reload … from disk" or hang. So the extension first makes
  a round trip through the window (`vscode.commands.getCommands`, 3 s), and an edit that has not
  begun to apply within 15 s (still queued behind a stuck one, or the reload timed out —
  `WindowUnreachable`) is abandoned: the job checks `HandOver.signal` before syncing and computing,
  and `HandOver.begin()` right before `writeAgentText`. Either way the answer is `gone`. Once begun,
  the edit is the window's and its outcome is awaited; if the tool server's request times out after
  that (60 s), it tells the agent the edit may still land instead of doing it a second time on the
  file. Otherwise (no window, it answers `gone`, or cannot be reached) the tool server edits the
  file, and an editor opened later — or one whose window missed the hand-over, or comes back after
  a disconnect — merges it like any change on disk (`session.ts readDisk`, paragraph-level: the file
  wins a paragraph both changed, the draft goes to `recovery`). Tests: `tests/vscode-agents.test.ts`
  (probe unanswered, abandoned before beginning and never applied later, begun and awaited, a bridge
  that holds on).
  Verified with `packages/vscode/test/probeAgentEdit.mjs` (xvfb: typed text kept, the change bar names
  the agent once the metadata reloads). No account, server or sync is involved. Registration (`agents/register.ts`, `host/agents.ts`): on
  activation the installed extension (not a development host or the tests) offers once (Connect / Not now = a week / Never; globalState
  `agents.connect`), and connected, re-registers only when VS Code's runtime moved; commands
  `overlyx.connectAgents` / `overlyx.disconnectAgents`. Claude Code: `claude mcp add-json -s user
  overlyx-local {type: stdio, command, args, env}` (current-ness read from `.claude.json`) and
  `mcp__overlyx-local` in `permissions.allow`; Codex: a `[mcp_servers.overlyx-local]` table in
  `config.toml` (`.bak` first) with `default_tools_approval_mode = "approve"` (else every call asks;
  `codex exec` fails them). **Only when asked** (6 Oct, the user: "make it such that it requires me
  to tell the agent to use track changes capabilities"): the instructions (Claude Code) and the
  descriptions (Codex) say to use the tools only when the user asks for tracked changes, suggestions
  or comments, and to edit as usual otherwise; the tools take any `.tex` / `.md` (a document without
  OverLyX's block gets it with the first tracked change — it defines `\lyxadded` for LaTeX). Codex
  (0.160) passes the model the tools' descriptions but not the server's `instructions`, and follows
  AGENTS.md before either: asked "with track changes", it patched the plain text. So connecting also
  writes a marked block into `$CODEX_HOME/AGENTS.md` (`instructCodex`; disconnecting takes it out, a
  file left empty is removed; connected before the note → added once, globalState `agents.codexNote.selection`).
  **The selection** (31 Oct 2026, the user: "have selections be accessible through to CC and Codex in
  vscode"): VS Code gives Claude Code and Codex a text editor's selection, never a webview's. So the
  editor sends its selection (`agentSelection`: the top-level paragraphs and the text around each end,
  as the source pane locates places — `shared/agentSelection.ts`), the host keeps the latest per
  editor (`OpenEditor.agentSelection`) and places it in the file's source on request
  (`placeSelection`, the source map of `session.toTextMap()`, else the words alone), the bridge serves
  it at `GET /api/agent/selection`, and the tool `get_selection` (read-only, no tracked-changes request
  needed) asks every window listed in `open/<pid>.json` and returns the newest: the path, the lines,
  their source, the selected text. The instructions and the Codex note tell the agents to call it when
  the user says "this", "here", "the selected text".
  Since 31 Dec 2026 it also covers part of a formula being edited (kept when the focus goes to the agent's
  panel), the TeX pane and the PDF pane beside the editor, and references, figures and table cells
  (`webview/agentSelection.ts`); the PDF in a tab of its own is not covered.
  **What an update costs the extension host** (31 Dec 2026): each pause in typing writes the whole document
  (`DocSession.writePmUpdate`). It starts from the parse the last write was checked with (`parsedText`,
  dropped by `coolParse` when another file of the project changes) and merges only when the file is not
  what the editor last wrote: 320 → 175 ms on a 75 KB paper, 900 → 640 ms on a 144 KB one.
  **Seeing the editor** (20 Dec 2026, the user: "are you able to see how things render in the
  WYSIWYM … so that we can access rendering and make fixes"): agents cannot see a webview, so the
  tool `render_document` (`agents/render.ts`, read-only, no tracked-changes request needed) opens the
  document in the extension's own editor page (`dist/webview/editor.html`, served read-only from
  127.0.0.1) in a headless Chrome / Chromium / Edge / Brave of the computer (`agents/chrome.ts`:
  `findChrome`, `OVERLYX_CHROME` overrides; driven over `--remote-debugging-pipe`, no Playwright, no
  port). The tool server stands in for the extension host: it parses the file (`host/texdoc.ts`),
  sends the `init` message through a stub `acquireVsCodeApi` (a `Runtime.addBinding`), and runs a
  `Bridge` (`host/bridge.ts`) whose delegate answers from the file (metadata `host/meta.ts`, figures
  converted into the extension's own `<global storage>/graphics`; everything that writes refuses).
  Once the editor has mounted, every formula is typeset (no `.lyx-math-static.pending` / `.lm-pending`)
  and figures have loaded, it collects from the DOM: `.lm-error` (not typeset; field.ts now puts
  MathJax's or the reader's message in its `title` / `data-error`, a hover for users too),
  `.lm-unknown` / `.lm-undefined` (commands the editor's reader / MathJax do not know), top-level
  `.lyx-inset-ert` (TeX code; comment-only boxes are counted, not reported), `.lyx-broken`, figures
  whose `.gfx-missing` shows or whose image did not load, `.ol-ref-missing`, and the page's uncaught
  errors. Each is placed in the file by its top-level paragraph (`pmViewDesc` → index →
  `ParseTexResult.sources`) and, inside it, by its source when that occurs once there; pictures
  (`Page.captureScreenshot`, 1.5× pixels) are of those paragraphs, consecutive ones together up to
  1000 px, or of the paragraphs on the `lines` asked for; at most `max_images` (default 6). A few
  seconds a call. Chrome's first request waited 23 s on u435d until `--no-proxy-server`: without it
  Chrome looks the proxy settings up over D-Bus, and with no session bus answering that times out.
  The instructions and the Codex note (globalState `agents.codexNote.render`) say to use it when the
  user reports that something looks wrong in OverLyX. Tests: `tests/vscode-agents.test.ts` (skipped
  without a built webview or a browser).
  Verified with real agents (the block as a project-level AGENTS.md for Codex): a plain request → their
  own edit, "with track changes" → `edit_document`, marks signed with the agent, the model it names
  (the tools' optional `model`) and git's `user.name` ("Claude (Opus 5.5) [Jan]"). The command is VS Code's runtime in Node mode (a
  Snap's revision path via `current`; on macOS the app's main program, `macMainExecutable`: Info.plist's
  CFBundleExecutable — `MacOS/Code` since VS Code renamed `MacOS/Electron` in early 2026 — else
  `process.execPath`). Outside Windows the agents run `/bin/sh agents/overlyx-local.sh`, a script
  rewritten at every start that sets `ELECTRON_RUN_AS_NODE=1` itself and execs the runtime (as VS Code's
  `code` script and Copilot's `copilot-debug` do); on Windows `Code.exe` with the variable in the
  registration's `env`. Given only as the agent's `env`, the variable did not reach the process on a
  colleague's Mac (Codex from the VS Code extension / ChatGPT app, 18–19 Nov 2026): VS Code started as
  an app and opened `overlyx-local.cjs` in a tab at every reply (issue #29). The setting
  `overlyx.agents.runtime` (machine scope) names a Node.js to use instead; the script follows it, so
  the refresh at every start keeps it. It runs a launcher in the
  global storage (`agents/overlyx-local.cjs` + `current.json`), which starts the registering version's
  `dist/agents.cjs` or, once an update removed it, the newest installed `overlyx.overlyx-vscode-*`.
  Tests: `tests/vscode-agents.test.ts` (scratch `CLAUDE_CONFIG_DIR` / `CODEX_HOME`, fake `claude` /
  `codex` on PATH; the stdio server through tsx).
* **Signing the CLI in** (`server/src/cliLogin.ts`): `overlyx auth login` opens `/cli/login` with
  a PKCE challenge and the port of a listener on 127.0.0.1; the consent page rides the browser's
  OverLyX session; *Authorize* redirects to the listener with a one-time code (CSP `form-action`
  allows that origin — Chromium checks it on the redirect after the POST; a plain navigation, so no
  local-network permission prompt). Without a local browser (SSH, `--no-browser`) the page shows the
  code to paste instead. `/cli/token` exchanges code + verifier (once, 5 minutes) for a credential
  of the CLI's own (`mcp_tokens`, "OverLyX CLI on <hostname>", revocable in the Git dialog) — good for
  the git API, git push and the MCP bridge — and for plain git: the browser sign-in registers the CLI
  as git's credential helper for that server (`credential.<server>.helper`: an empty entry first,
  which drops helpers configured before it for that URL, then `!overlyx auth git-credential`; `get`
  answers with the stored username and credential), so clones, pulls and pushes in any folder need
  nothing pasted (`--no-git` opts out, `auth setup-git` later, `auth logout` removes it). The
  installer offers the sign-in right away; scripts still pass the account token (`--with-token`,
  `OVERLYX_TOKEN`).
* **Fine-grained access** (opt-in per account: Settings ▸ Account, `users.settings.fineGrainedAccess`,
  `POST /api/settings`; off by default, so a sign-in reaches every project of the account): the
  authorization pages of `overlyx auth login` and of OAuth connections (`server/src/credentialScope.ts`,
  plain form fields) then offer "All your projects" or "Only these projects" (the CLI passes the
  project of the clone it runs in as `project`, which is ticked first) and "Read only". The choice is
  stored on the credential (`mcp_tokens.scope`, JSON `{projects: string[] | null, readonly}`; OAuth
  carries it through `oauth_codes.access_scope` / `oauth_grants.access_scope` to every rotated token)
  and comes back from `verifyAccessToken` as `SessionUser.scope`. `access.ts` applies it in `roleFor`
  and `accessibleProjects` (`withinScope`: other projects → no role, matched by their current key so a
  moved project stays in; read only → `view`), so git, the CLI API and every MCP tool follow it;
  creating projects (`POST /git/api/projects`, MCP `create_project`, which is not even listed) needs
  an unnarrowed credential; refusals say why (`scopeRefusal`). The account token and passwords are
  never narrowed. Switching the setting off leaves narrowed credentials as they are; the Git dialog
  lists each credential's reach, `overlyx auth status` prints it. Document edits are
  tracked by default; `edit_document` and `write_document` take `tracked: false` for the same edit
  applied directly (`applyPlainSource` in `server/docedit.ts`: merged three-way like the tracked form,
  so concurrent edits elsewhere and other people's tracked changes survive; pending changes are
  committed right before, so the state before the direct edit is a commit to restore). The server's
  MCP `instructions` (`MCP_INSTRUCTIONS` in `server/mcp.ts`, sent in the initialize result) tell the
  agent to switch to `tracked: false` on **any** problem with tracked editing — an edit that fails or
  does not match (never retry a failing tracked edit more than once), markup in the way, a garbled
  `now_reads`, a build that breaks after a tracked edit or whose errors point at `\lyxadded` /
  `\lyxdeleted`, math / tables / preamble the tracked form mangles, or the user asking — and to
  build after every change and step back with `project_history` / `restore_project` rather than
  leave a document not compiling. A failed `build_pdf` repeats the hint. The Git dialog's section
  also explains presence (get_presence, the agent as a collaborator) and writing to the agent from
  the Agent panel, with Claude Code's channels flag.
* `edit_file(path, old_text, new_text, replace_all?)` — a passage of a text file (refs.bib, macros,
  `.sty`) replaced directly, like `write_file`; documents are refused (use `edit_document`).
* `project_history(limit?)`, `restore_project(commit)` — the way back for any agent: the project's
  git commits, and the whole project put back to one of them as a new commit on top (`restoreProject`
  in `server/git.ts`, the same operation as *Restore* in the Git dialog and `overlyx restore`;
  editors). A failed `build_pdf` points non-panel agents here.
* `insert_paragraphs(path, index, latex)`, `replace_paragraph(path, index, latex)`,
  `delete_paragraph(path, index)` — **raw LaTeX** (formulas, citations, sections, environments;
  parsed by the same `.tex` parser as the editor) addressed by paragraph index, tracked as above.
  `write_document(path, tex)` creates a document, or writes a whole existing one — tracked as above
  (only the differences to the current document are marked).
* `list_files`, `read_file(path)`, `write_file(path, text)` — the project's other text files
  (`refs.bib`, `macros.tex`, `.sty`, …); binary files and documents are refused.
* On the account-wide `/mcp` endpoint, `create_project(name, title?)` creates an empty project owned
  by the token's account, `<username>/<name>`. An agent can populate it with `create_document`, `write_document` and
  `write_file`; local files, including binaries and an existing Git history, are imported with the
  CLI instead. This tool is intentionally absent from a fixed `/mcp/<owner>/<project>` connection.
* `create_share_link(project?, path?, role?)` (13 Nov 2026): a new share link for the project's
  **owner** — with `path`, to that folder or file alone (folder and file shares, above) — answered
  with its address, for an agent to send on (a meeting's notes after the meeting). Never offered to
  the Agent panel's agent (it reads what collaborators wrote) nor to a narrowed credential; the link
  names the agent in the Share dialog ("Made … by Claude (Opus 5.5) [Jan]") and in the activity log.
  `overlyx mcp install` lets Claude Code run OverLyX's tools without asking except this one
  (`permissions.ask: mcp__overlyx__create_share_link`, which wins over the allow rule): a link
  cannot be taken back from whoever got it, and a document or a web page an agent reads might ask
  it for one.
* **Where people are: `get_presence(project?, path?)`** (`agentPresence.ts presenceIn`,
  `ycursor.ts describeCursor`). For each open document of the project (or one): the people in it —
  one entry per browser tab or editor, the account taken from the WebSocket connection, not from
  what the client claims — and the agents, each with `cursor` (`paragraph`: the index in
  read_document's `paragraphs`; `offset` into that paragraph's text; `excerpt` with `‸` at the
  cursor; `layout`) and `selection` (`from`/`to` places and the selected text verbatim — across
  paragraphs joined by a blank line, long ones cut in the middle). `you: true` marks the token's own
  account, `self` the asking agent, `moved_seconds_ago` when a cursor last changed. The awareness
  `cursor` (two Yjs relative positions into the flows, core collab/positions.ts) is resolved server-side: the paragraph is
  serialized with marker characters at the cursor's places through the same conversion
  read_document uses (editor nodes → document model → `itemText`), so formulas, footnotes and
  special characters count exactly as read_document shows them; inside a table (whose cells
  read_document's paragraph text leaves out) the excerpt includes the cells and `offset` is null.
  Without a project (on `/mcp`): only where the user is, across their projects. Only documents the
  token's account can view are listed. MCP_INSTRUCTIONS tell the agent that "this", "here", "the
  selected paragraph" mean the user's own cursor / selection and to call get_presence first.
* **People see the agent.** An agent connected from elsewhere (not the Agent panel's own) gets an
  awareness client of its own in each document it reads or edits (`agentPresence.ts showAgent`): a
  state `{ user: { name: "Claude (Opus 5.5) [Jan]", color, agent: true }, cursor }` applied to the
  document's Awareness and relayed by ws.ts like a browser's, so the web client and the VS Code
  extension draw it with their collaborator rendering (presence avatars — agents as rounded
  squares — and a named caret / selection). After an edit the caret covers the range it changed
  (the CRDT events of its transaction, `ycursor.ts changedRange`); `highlight(path, quote |
  paragraph_index, clear?)` points at a passage (`findPassage`: the paragraph's text with formulas
  as their LaTeX, whitespace / quotes / case matched loosely, a long quote by its first and last
  words). The state is renewed every 10 s while the agent works (the Awareness drops states after
  30 s) and removed after 5 minutes without a tool call there (`AGENT_IDLE_MS`); browsers cannot
  overwrite an agent's client id (`isAgentClient` in ws.ts's sanitizer).
* **Messages from OverLyX** (`mcpAgents.ts`). An agent is one MCP client behind one credential —
  (token, `clientInfo.name`) → a row in `mcp_agents`; two sessions of the same client with the same
  token are one agent; a client connecting with a new token after the old one was rotated or
  revoked takes the old row over (its conversation carries on), and agents whose credential is gone
  are not listed. Its owner writes to it in the Agent panel (`POST /api/mcp-agents/:id/messages`,
  stored in `mcp_agent_messages` with the editor context — document, selection as LaTeX marked in
  an excerpt, read only from documents the sender can view). The agent gets it either way:
  `wait_for_instructions(timeout_seconds?)` — a long poll (default 40 s, at most 50 s: Codex gives a
  tool 60 s; progress notifications every 15 s when the client asked for them) that returns as soon
  as a message arrives, works with any client — or pushed to a Claude Code session as
  `notifications/claude/channel` (`{ content, meta: { message_id, from, document } }`, the server
  declares `capabilities.experimental['claude/channel']` on session connections). Claude Code drops
  channel events silently unless it was started with the flag, so a push counts as delivered only
  after that session answered a pushed message (`mcp_sessions.channel_ok`); until then the message
  also stays available to wait_for_instructions. `reply(text, message_id?, done?)` answers (default:
  the last message it got; `done: false` for an interim update). A message handed out by a poll
  that the agent then did nothing about (no other tool call since) is handed out again — that
  answer was most likely lost on the way. MCP_INSTRUCTIONS describe the loop ("listen to OverLyX":
  wait, act, reply, wait again) and the channel tag. **Security:** only the account the token
  belongs to may send — never collaborators or link guests of a shared project (the panel's routes
  check the owner, guests are refused, cross-site requests too); messages are tied to the token's
  identity; at most 8000 characters per message (20000 per reply), 20 messages a minute per
  account, 25 waiting per agent, 40 replies a minute per agent; view-only accounts' agents can
  listen and reply but still not edit. The panel's live view is one SSE stream per account (`GET
  /api/mcp-agents/events`: the agent list, every message added or changed).
* **What to run.** The long poll needs nothing: tell the agent (Claude Code, Codex, …) "listen to
  OverLyX". Pushed messages in Claude Code (its research-preview *channels*; Claude Code signed in
  with a claude.ai account or a Console API key, not Bedrock / Vertex / Foundry): add the server as usual (`claude mcp add
  --transport http overlyx <origin>/mcp --header "Authorization: Bearer …"`) and start the session
  with `claude --dangerously-load-development-channels server:overlyx` (the name given in `claude
  mcp add`; a custom channel is not on Anthropic's allowlist, so `--channels` alone does not
  register it — the flag shows a confirmation dialog first). On claude.ai Team and Enterprise plans
  an Owner must first enable channels (claude.ai ▸ Admin settings ▸ Claude Code ▸ Channels, or
  `channelsEnabled: true` in managed settings); otherwise Claude Code connects, the tools work, and
  a startup notice says channels are not enabled — the long poll still works. Claude Code with the
  v2 MCP runtime probes `server/discover` (protocol revision 2026-07-28) first; this server answers
  with the earlier handshake, which is what channels need. Checked with Claude Code 2.1.289 against
  an isolated instance (4 Oct 2026): session, event stream, the long-poll loop end to end, and a push
  sent; the injection itself was not seen because that account's Team org has channels off.

## Authentication and identity

Each user has one manually-managed **account access token** (`olx_…`, `/api/git/tokens`). Creating
it again atomically rotates it, so the previous value immediately stops working in Git, the CLI and
MCP. The account's role is still checked per project on every request. MCP passes the token as
Bearer, while Git and the CLI use the protocol-required username plus token over HTTP Basic.

OAuth clients are the deliberate exception: each grant has a separate, expiring `olxmcp_…`
credential and refresh token so one client can be disconnected without rotating the user's account
token. The embedded agent likewise uses a hidden internal credential. Existing manual agent tokens
remain valid for compatibility and are shown only for revocation; the UI no longer creates them.

## License

GPL-3.0-or-later. OverLyX's engine contains TypeScript ports of LyX source code and ships LyX's
layout files, data tables and icons (LyX is GPL-2.0-or-later), and the PDF viewer uses pdf.js
(Apache-2.0) — the combination is distributed under the GPL v3. See LICENSE and
packages/vscode/THIRD-PARTY-NOTICES.md. LyX is a trademark of the LyX team; this project is not
affiliated with or endorsed by the LyX team, Overleaf, or Microsoft.
