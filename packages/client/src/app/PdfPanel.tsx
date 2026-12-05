/**
 * The PDF pane: the last build of the document in the pdf.js viewer, the build button (Ctrl+R)
 * with the auto-build settings under its ▾, how old the PDF is (and whether the document has
 * changed since), the log, the LaTeX as built, download and the public link. Builds are background
 * jobs on the server; while one runs the previous PDF stays in view, a thin line runs along the
 * top and a small note floats over the pages — nothing moves, and the new PDF takes the old one's
 * place at the same page (PdfViewer). The log opens by itself only after a build you asked for.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { isE2eDocId } from '../e2e/known';
import { encId, type BuildJob, type BuildInfo } from '../api';
import { PdfViewer, type PdfTarget } from './PdfViewer';
import { pdfStatus, useTicker, AUTO_BUILD_CHOICES, AUTO_BUILD_DELAYS } from './pdfstatus';
import { getPrefs, setPref, subscribePrefs, type Prefs } from '../prefs';
import { editorContext } from '../editor/context';
import { jobActive } from './buildwatch';
import { texLogErrors, texLogUndefined } from '@overlyx/core';

export interface PdfState {
  url: string | null; log: string; busy: boolean; ok: boolean | null; warnings: string[]; tex?: string;
  /** the running / queued job (builds run in the background on the server) */
  job?: BuildJob | null;
  /** when the last build finished (server time) */
  builtAt?: number;
  /** when the PDF file shown was written (server time; a failed build can leave the previous PDF) */
  pdfAt?: number | null;
  /** when the last build read the document (server time): a save after it is not in that build */
  sourceAt?: number | null;
  /** server clock − browser clock (ms), from the build status */
  skew?: number;
  /** the running / last build was started by the auto-build setting, not by the user */
  auto?: boolean;
  /** the build status of this document has been fetched at least once (auto-build waits for it) */
  known?: boolean;
}

export const EMPTY_PDF: PdfState = { url: null, log: '', busy: false, ok: null, warnings: [] };

const PHASE: Record<string, string> = { queued: 'waiting for a free build slot', exporting: 'exporting LaTeX', compiling: 'running latexmk' };


export function PdfPanel({ docId, state, savedAt, onBuild, onCancel, onShowTex, syncTarget, onForward, onInverse, onErrorLine, errorDoc, onErrorDoc, onErrorRunaway, onPublicLink, onClose }: {
  docId: string; state: PdfState;
  /** when the document's .tex file was last written (server time): a later save makes the PDF outdated */
  savedAt: number;
  onBuild: () => void; onCancel: () => void; onShowTex: () => void;
  /** SyncTeX: the place to show (forward search), and the double-clicked place (inverse search) */
  syncTarget?: PdfTarget | null; onForward?: () => void; onInverse?: (page: number, x: number, y: number) => void;
  /** a build error's line (1-based) of the LaTeX the build compiled: shown in the document */
  onErrorLine?: (line: number) => void;
  /** the other document of the project a file named by an error is (a chapter \input by the master …), if any — and showing a line of it */
  errorDoc?: (file: string) => string | null; onErrorDoc?: (doc: string, line: number) => void;
  /** an error TeX could not place, with the beginning of the argument that ran away (a `}` missing): shown where it begins */
  onErrorRunaway?: (runaway: string) => void;
  /** the owner: a public address for this PDF (opens the Share dialog) */
  onPublicLink?: () => void;
  /** hide the pane */
  onClose?: () => void;
}) {
  const [showLog, setShowLog] = useState(false);
  const [menu, setMenu] = useState(false);
  const [prefs, setPrefs] = useState<Prefs>(getPrefs);
  useEffect(() => subscribePrefs(setPrefs), []);
  const menuRef = useRef<HTMLDivElement>(null);
  const job = state.job;
  const st = pdfStatus(state, savedAt, useTicker());

  // a build you asked for that failed opens the log; the next good build closes it again (an automatic one never opens it)
  const openedByError = useRef(false);
  useEffect(() => {
    if (state.busy) return;
    if (state.ok === false && !state.auto) { setShowLog(true); openedByError.current = true; }
    else if (state.ok === true && openedByError.current) { setShowLog(false); openedByError.current = false; }
  }, [state.ok, state.builtAt, state.busy]);

  useEffect(() => {
    if (!menu) return;
    const down = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false); };
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('mousedown', down, true); window.removeEventListener('keydown', key, true); };
  }, [menu]);

  // nothing moves while a build runs (no spinner, no running seconds or LaTeX output): it would pull
  // the eye from the writing; latexmk's last line is in the tooltip
  const progress = state.busy ? (
    <div class="build-progress" title={job?.progress}>
      {job ? `Building the PDF · ${PHASE[job.status] ?? job.status}${job.rerun ? ' · then again with your latest changes' : ''}` : 'Building the PDF…'}
    </div>
  ) : null;
  const autoLabel = AUTO_BUILD_CHOICES.find(c => c[0] === prefs.autoBuild)?.[1] ?? 'Off';
  // a failed build's errors, each a way to its line in the document (the built .tex has the document's name)
  const errors = state.ok === false && state.log ? texLogErrors(state.log, 8) : [];
  const builtName = (docId.split('/').pop() ?? '').replace(/\.[^.]+$/, '') + '.tex';
  // a good build that left references or citations undefined: its PDF prints "??" / "[?]" there — said in the bar, not only in the log
  const undef = state.ok === true && !state.busy && state.log ? texLogUndefined(state.log) : null;
  const undefCount = undef ? undef.refs.length + undef.cites.length : 0;

  return (
    <div class="pdf-panel" data-pdf-pane>
      <div class="bar">
        <div class="pdf-build-split" ref={menuRef}>
          <button class="small-btn primary" data-pdf-build disabled={state.busy} onClick={() => onBuild()} title="Build the PDF with latexmk in the background (Ctrl+R)">{state.busy ? 'Building…' : 'View PDF'}</button>
          <button class={'small-btn caret' + (prefs.autoBuild !== 'off' ? ' auto-on' : '')} data-pdf-build-menu aria-haspopup="menu" aria-expanded={menu} title={`Automatic builds: ${autoLabel}`} onClick={() => setMenu(m => !m)}>▾</button>
          {menu && (
            <div class="pdf-build-menu" role="menu">
              <div class="head">Build automatically</div>
              {AUTO_BUILD_CHOICES.map(([v, label, hint]) => (
                <label key={v} class="choice" data-auto-build={v}>
                  <input type="radio" name="ol-autobuild" checked={prefs.autoBuild === v} onChange={() => setPref('autoBuild', v)} />
                  <div>{label}<div class="sub">{hint}</div></div>
                </label>
              ))}
              <label class="delay">Start
                <select data-auto-build-delay value={String(prefs.autoBuildDelay)} disabled={prefs.autoBuild === 'off'} onChange={e => setPref('autoBuildDelay', Number((e.target as HTMLSelectElement).value))}>
                  {AUTO_BUILD_DELAYS.map(d => <option key={d} value={String(d)}>{d === 0 ? 'right' : `${d} s`}</option>)}
                </select>
                after the document is saved
              </label>
              <div class="sub foot">The document is saved 1.5 s after you stop typing. Builds run on the server in the background; the PDF keeps its page and zoom.</div>
              {/* (every quick menu ends in its place in Settings) */}
              {editorContext.ui && <button type="button" class="pdf-build-settings" data-pdf-settings onClick={() => { setMenu(false); editorContext.ui!.openDialog('preferences', 'pdf'); }}>PDF settings…</button>}
            </div>
          )}
        </div>
        {state.busy && <button class="small-btn" onClick={onCancel} title="Stop this build">Cancel</button>}
        <span class={'pdf-age ' + st.kind} data-pdf-age={st.kind} title={st.title}>{st.label}</span>
        {undef && undefCount > 0 && <button type="button" class="pdf-undefined" data-pdf-undefined onClick={() => setShowLog(true)}
          title={`The PDF prints ?? for ${[undef.refs.length && 'references to ' + undef.refs.join(', '), undef.cites.length && '[?] for the citations ' + undef.cites.join(', ')].filter(Boolean).join(', and ')} — no \\label or bibliography entry of that name. Click for the log.`}>· ?? {undefCount} undefined</button>}
        <div class="pdf-bar-fill" />
        <button class={'small-btn' + (showLog ? ' active' : '') + (state.ok === false ? ' warn' : '')} onClick={() => { setShowLog(!showLog); openedByError.current = false; }} title="The build log">{showLog ? 'Hide log' : 'Log'}</button>
        <button class="small-btn" onClick={onShowTex} title="Show the LaTeX source as built">LaTeX</button>
        {state.url && (isE2eDocId(docId)
          // (an end-to-end encrypted document's PDF was built in this browser: its blob: URL)
          ? <a class="small-btn" href={state.url} download={(docId.split('/').pop() ?? 'document').replace(/\.[^.]+$/, '') + '.pdf'} title="Download the PDF">⤓</a>
          : <a class="small-btn" href={`/api/docs/${encId(docId)}/pdf?download=1`} target="_blank" title="Download the PDF">⤓</a>)}
        {onPublicLink && <button class="small-btn" data-pdf-public-link onClick={onPublicLink} title="A stable public address for this PDF — link it from your web page (Share dialog ▸ Public PDF link)">🔗</button>}
        {onClose && <button class="small-btn close" onClick={onClose} title="Hide the PDF pane">✕</button>}
      </div>
      {state.url ? <PdfViewer url={state.url} base={docId} target={syncTarget} onSync={onInverse} hint="Double-click the PDF to jump to that place in the document" overlay={progress}
        toolbar={onForward && <button class="small-btn" onClick={onForward} title="Show the cursor's place in the PDF (SyncTeX forward search, Ctrl+Alt+J)" data-pdf-sync>⇄ Sync</button>} />
        : <div class="pdf-empty">{progress}{state.busy ? 'Building the PDF in the background — you can keep editing.' : state.ok === false ? 'The build failed — see the log.' : 'No PDF yet — click “View PDF” (Ctrl+R).'}</div>}
      {showLog && (
        <div class="log">
          {errors.length > 0 && (
            <div class="log-errors" data-log-errors>
              {errors.map(e => {
                const here = !!onErrorLine && e.line > 0 && e.file.split('/').pop() === builtName;
                const other = !here && !!onErrorDoc && e.line > 0 && e.file ? errorDoc?.(e.file) ?? null : null;
                const ran = !here && !other && e.line === 0 && !!e.runaway && !!onErrorRunaway;
                return (
                  <button type="button" class="log-error" key={e.file + e.line + e.message} disabled={!here && !other && !ran} data-log-error={e.line || undefined}
                    title={here ? 'Show this line in the document' : other ? `Open ${e.file.replace(/^\.\//, '')} at this line` : ran ? 'Show where this argument begins — a } is missing after it' : e.file ? `In ${e.file}, not a document of this project` : 'TeX did not say where'}
                    onClick={() => { if (here) onErrorLine?.(e.line); else if (other) onErrorDoc?.(other, e.line); else if (ran) onErrorRunaway?.(e.runaway!); }}>
                    {e.file && <span class="where">{e.file.split('/').pop()}:{e.line}</span>}<span class="msg">{e.message}</span>{e.at && <span class="at">at «{e.at}»</span>}
                    {e.runaway && !e.at && <span class="at">— the argument began «{e.runaway.length > 60 ? e.runaway.slice(0, 60) + '…' : e.runaway}»</span>}
                  </button>
                );
              })}
            </div>
          )}
          {state.warnings.length ? 'Exporter warnings:\n' + state.warnings.join('\n') + '\n\n' : ''}{state.log || '(no log)'}
        </div>
      )}
    </div>
  );
}


/** PdfState from the server's last build + job (`now`: the server's clock when it answered). */
export function stateFromBuild(prev: PdfState, r: { build: BuildInfo | null; job: BuildJob | null; now?: number }): PdfState {
  const busy = jobActive(r.job);
  const b = r.build;
  const skew = typeof r.now === 'number' ? r.now - Date.now() : prev.skew;
  // while a build runs, keep showing the previous PDF
  if (busy) return { ...prev, busy: true, job: r.job, skew, url: prev.url ?? b?.pdf ?? null, pdfAt: prev.url ? prev.pdfAt : b?.pdf_at ?? prev.pdfAt };
  if (r.job?.status === 'cancelled') return { ...prev, busy: false, job: r.job, skew, ok: prev.ok, log: prev.log };
  if (!b) return { ...prev, busy: false, job: r.job ?? null, skew };
  // a build without a PDF (the first run failed) keeps whatever is in view
  return {
    url: b.pdf ?? prev.url, pdfAt: b.pdf ? b.pdf_at ?? b.updated_at : prev.pdfAt, sourceAt: b.source_at ?? null, log: b.log, busy: false, ok: b.status === 'ok', warnings: b.warnings ?? [],
    tex: b.tex ?? (b.tex_path === prev.tex ? prev.tex : undefined), job: r.job ?? null, builtAt: b.updated_at, skew, auto: prev.auto, known: prev.known,
  };
}
