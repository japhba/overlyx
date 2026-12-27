/**
 * The entries of an agent thread's transcript, as the Agent panel (AgentPanel.tsx) and the speech
 * bubbles beside the text (AskBubble.tsx) show them: messages, reasoning, commands and tool calls,
 * file changes as diffs, a turn's checkpoint card with its Undo, and the agent's approval requests.
 */
import { useEffect, useState } from 'preact/hooks';
import { api, type AgentItem, type AgentChange, type AgentCheckpoint, type LitHit } from '../api';
import { editorContext } from '../editor/context';
import { bibRefs, type BibRef } from './bibrefs';
import { RichText } from './agentText';
import type { AgentSession, Approval } from './agentsession';

const errText = (e: unknown) => (e as Error)?.message ?? String(e);

/** codex concatenates the turn's input items into ONE string when echoing/storing the user
 *  message, so the hidden editor-context block cannot be filtered as a separate part: strip the
 *  [context]…[/context] span from the joined text instead (and, for threads from before the
 *  terminator existed, the exact legacy header + optional selection fence). */
const CONTEXT_RE = /\[context\][\s\S]*?\[\/context\]\s*/g;
const LEGACY_CONTEXT_RE = /\[context\] The user is editing [^\n]*? in OverLyX\.(?:\nTheir current selection in that document:\n```latex\n[\s\S]*?\n?```)?\s*/g;
export const userText = (it: AgentItem): string =>
  (it.content ?? []).map(c => c.text ?? '').join('\n').replace(CONTEXT_RE, '').replace(LEGACY_CONTEXT_RE, '').trim();

/* ------------------------------------------------------------------ diffs */

function diffStats(c: AgentChange): { add: number; del: number } {
  let add = 0, del = 0;
  for (const l of (c.diff || '').split('\n')) {
    if (l.startsWith('+') && !l.startsWith('+++')) add++;
    else if (l.startsWith('-') && !l.startsWith('---')) del++;
  }
  return { add, del };
}

function Diff({ changes }: { changes: AgentChange[] }) {
  return (
    <div class="agent-diff">
      {changes.map(c => (
        <div key={c.path}>
          <div class="path">{c.kind === 'delete' ? '− ' : c.kind === 'add' ? '+ ' : '± '}{c.path.split('/').slice(-2).join('/')}</div>
          {(c.diff || '').split('\n').slice(0, 400).map((l, i) => <div key={i} class={l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : ''}>{l || ' '}</div>)}
        </div>
      ))}
    </div>
  );
}

/** A file change: always folded to its one-line +/− summary — click for the diff. */
function FileChangeView({ it }: { it: AgentItem }) {
  const changes = it.changes ?? [];
  const [open, setOpen] = useState(false);
  return (
    <div class="agent-item" data-agent="filechange">
      <div class="agent-diff-summary" onClick={() => setOpen(o => !o)} title="Show / hide this diff">
        <span class="chev">{open ? '▾' : '▸'}</span>
        {changes.map(c => { const s = diffStats(c); return <span key={c.path} class="file">{c.path.split('/').pop()} <span class="add">+{s.add}</span> <span class="del">−{s.del}</span></span>; })}
        {it.status === 'declined' && <span class="declined">declined</span>}
        {it.status === 'failed' && <span class="declined">failed</span>}
      </div>
      {open && <Diff changes={changes} />}
    </div>
  );
}

export type Notify = (msg: string, kind?: 'info' | 'error') => void;

/** Author–year labels for bare DOI / arXiv references, resolved once per id. */
const hitCache = new Map<string, Promise<LitHit | null>>();
function resolveRef(doi: string): Promise<LitHit | null> {
  let p = hitCache.get(doi);
  if (!p) { p = api.literatureSearch(doi).then(r => r.hits[0] ?? null).catch(() => null); hitCache.set(doi, p); }
  return p;
}
/** "Vaswani et al. 2017" from a hit (surname of the first author). */
function hitLabel(h: LitHit): string | null {
  const first = h.authors[0];
  if (!first) return null;
  const surname = (first.includes(',') ? first.split(',')[0] : first.split(/\s+/).pop() ?? first).trim();
  if (!surname) return null;
  return surname + (h.authors.length > 1 ? ' et al.' : '') + (h.year ? ` ${h.year}` : '');
}

/** One reference spotted in an agent reply: a click adds it to the project's cited.bib.
 *  Shown as "Author et al. year" where known — bare ids are resolved through the literature
 *  search (which answers DOI / arXiv queries from doi.org) — with the raw id as a small chip. */
function AddBibButton({ r, project, notify }: { r: BibRef; project: string; notify: Notify }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [hit, setHit] = useState<LitHit | null>(null);
  useEffect(() => {
    let on = true;
    if (!r.bibtex && !r.nice && r.doi) void resolveRef(r.doi).then(h => { if (on) setHit(h); });
    return () => { on = false; };
  }, [r.doi, r.bibtex, r.nice]);
  const add = () => {
    if (state !== 'idle') return;
    setState('busy');
    const data = r.bibtex ? { bibtex: r.bibtex }
      : { hit: hit ?? { id: r.doi!, title: '', authors: [], year: null, venue: '', type: '', doi: r.doi!, arxiv: null, url: null, citations: null, sources: [] } };
    api.bibAdd(project, { ...data, doc: editorContext.docId?.replace(/^(text|pdf):/, '') })
      .then(res => { setState('done'); notify(res.existed ? `${res.key} was already in ${res.file}` : `Added ${res.key} to ${res.file}`); })
      .catch(e => { setState('idle'); notify(errText(e), 'error'); });
  };
  const nice = r.nice ?? (hit && hitLabel(hit)) ?? null;
  const chip = nice ? (r.kind === 'doi' ? 'doi' : r.label) : null;   // the raw identifier, small, after the name
  return (
    <button class="small-btn agent-bib-add" data-agent-bib={r.label} disabled={state !== 'idle'} onClick={add}
      title={(r.bibtex ? 'Add this BibTeX entry to the project’s cited.bib' : 'Fetch the BibTeX for this reference and add it to cited.bib') + (r.doi ? `\n${r.doi}` : '')}>
      {state === 'done' ? '✓ ' : '+ '}{nice ?? r.label}{chip && <span class="bib-kind">{chip}</span>}
    </button>
  );
}

/** The transcript entry for a turn that failed — nothing else shows why the agent did not answer. */
export const turnErrorItems = (turn: { id?: string; status?: string; error?: { message?: string } | null }): AgentItem[] =>
  turn.status === 'failed' && turn.error?.message ? [{ type: 'error', id: `error-${turn.id}`, text: turn.error.message }] : [];

function ItemView({ it, project, notify }: { it: AgentItem; project?: string; notify?: Notify }) {
  const [open, setOpen] = useState(false);
  switch (it.type) {
    case 'userMessage': {
      const t = userText(it);
      return t ? <div class="agent-msg user" data-agent="user"><RichText text={t} /></div> : null;
    }
    case 'agentMessage': {
      // references in the reply (BibTeX, DOIs, arXiv ids) get one-click buttons into cited.bib
      const refs = project && notify ? bibRefs(it.text ?? '') : [];
      return (
        <div class="agent-msg assistant" data-agent="assistant">
          <RichText text={it.text ?? ''} />
          {refs.length > 0 && <div class="agent-bib-row">{refs.map(r => <AddBibButton key={r.label} r={r} project={project!} notify={notify!} />)}</div>}
        </div>
      );
    }
    case 'reasoning': {
      const t = (it.summary ?? it.content ?? []).join('\n').trim();
      if (!t) return <div class="agent-item reasoning">Thinking…</div>;
      const toggle = () => { if (window.getSelection()?.isCollapsed !== false) setOpen(o => !o); };
      return <div class="agent-item reasoning" onClick={toggle} title="The agent's reasoning summary">{open ? <RichText text={t} /> : t.split('\n')[0].slice(0, 90) + (t.length > 90 ? ' …' : '')}</div>;
    }
    case 'commandExecution':
      // folded to one line by default — click for the output
      return (
        <div class="agent-item tool" data-agent="cmd">
          <div class="line" onClick={() => setOpen(o => !o)}>
            <span class="chev">{open ? '▾' : '▸'}</span> $ {it.command}
            {it.status === 'inProgress' ? ' …' : it.exitCode != null && it.exitCode !== 0 ? <span class="err"> ✗ {it.exitCode}</span> : null}
          </div>
          {open && it.aggregatedOutput ? <div class="out">{it.aggregatedOutput.slice(-4000)}</div> : null}
        </div>
      );
    case 'mcpToolCall':
      return (
        <div class="agent-item tool" data-agent="mcptool">
          <div class="line" onClick={() => setOpen(o => !o)}>
            <span class="chev">{open ? '▾' : '▸'}</span> {it.server}: {it.tool}
            {it.status === 'inProgress' ? ' …' : it.status === 'failed' ? <span class="err"> ✗</span> : null}
          </div>
          {open && (it as any).arguments !== undefined ? <div class="out">{JSON.stringify((it as any).arguments, null, 1).slice(0, 2000)}</div> : null}
        </div>
      );
    case 'toolCall':
      // the Claude engine's other tools (Read, Grep, WebSearch, Task …): one line — click for what came back
      return (
        <div class="agent-item tool" data-agent="toolcall">
          <div class="line" onClick={() => setOpen(o => !o)}>
            <span class="chev">{open ? '▾' : '▸'}</span> {it.tool}{it.detail ? `: ${it.detail}` : ''}
            {it.status === 'inProgress' ? ' …' : it.status === 'failed' ? <span class="err"> ✗</span> : null}
          </div>
          {open && it.output ? <div class="out">{it.output.slice(0, 4000)}</div> : null}
        </div>
      );
    case 'fileChange':
      return <FileChangeView key={it.id} it={it} />;
    case 'plan':
      return <div class="agent-msg assistant plan"><RichText text={it.text ?? ''} /></div>;
    case 'error':
      // a turn that failed (usage limit, expired sign-in…): codex's message, its links clickable
      return (
        <div class="agent-item error" data-agent="error" role="alert">
          {(it.text ?? '').split(/(https?:\/\/[^\s)]+[^\s).,])/).map((part, i) => i % 2 ? <a key={i} href={part} target="_blank" rel="noopener">{part}</a> : part)}
        </div>
      );
    default:
      return null;
  }
}

export const cpItem = (cp: AgentCheckpoint): AgentItem => ({ type: 'overlyxCheckpoint', id: 'cp-' + cp.n, checkpoint: cp });
export const baseName = (p: string) => p.split('/').slice(-2).join('/');

/** The message "Ask the agent to fix it" sends. */
export function fixRequest(cp: AgentCheckpoint): string {
  const broken = cp.builds.filter(b => b.broke);
  const errs = (b: AgentCheckpoint['builds'][number]) => (b.errors.length ? b.errors : ['(no error message in the log)']).map(e => '  ' + e).join('\n');
  return `The PDF no longer builds after your changes:\n${broken.map(b => `${b.doc}:\n${errs(b)}`).join('\n')}\nPlease fix it — or take your changes back with undo_turn if you cannot.`;
}

/**
 * The end of a turn that changed files: what it changed, whether the documents still build, and
 * the way back. `actions`: the viewer drives the thread and no turn is running.
 */
function CheckpointCard({ cp, actions, onUndo, onFix }: { cp: AgentCheckpoint; actions: boolean; onUndo: () => void; onFix: () => void }) {
  const broke = cp.builds.some(b => b.broke);
  return (
    <div class={`agent-checkpoint${broke && !cp.undone ? ' broke' : ''}${cp.undone ? ' undone' : ''}`} data-agent="checkpoint" data-n={cp.n}>
      <div class="files">
        {cp.undone ? 'Took back' : cp.finished ? 'Changed' : 'Changing'}{' '}
        {cp.files.map((f, i) => (
          <span key={f.path} class="file">
            {i > 0 && ', '}
            <b title={f.path}>{baseName(f.path)}</b>
            {f.created && ' (new)'}
            {!!(f.inserted || f.deleted) && <span class="stats"> <span class="add">+{f.inserted}</span> <span class="del">−{f.deleted}</span></span>}
          </span>
        ))}
      </div>
      {!cp.undone && cp.builds.map(b => (
        <div key={b.doc} class={`build ${b.status}${b.broke ? ' broke' : ''}`} data-agent-build={b.status} data-broke={b.broke ? '1' : '0'}>
          {b.status === 'building' ? `Checking that ${baseName(b.doc)} still builds…`
            : b.status === 'ok' ? `✓ ${baseName(b.doc)} builds${b.before === 'error' ? ' again' : ''}`
            : b.broke ? `⚠ ${baseName(b.doc)} no longer builds`
            : `${baseName(b.doc)} did not build before this turn either`}
          {b.status === 'error' && b.errors.length > 0 && <div class="errors">{b.errors.slice(0, 3).map(e => <div key={e}>{e}</div>)}</div>}
        </div>
      ))}
      {cp.undone?.kept.map(k => <div key={k.path} class="kept">{baseName(k.path)}: {k.why}</div>)}
      {actions && cp.finished && !cp.undone && (
        <div class="row">
          <button class="small-btn" data-agent-undo title="Take this turn's changes back: the files as they were before it, with everything edited since kept" onClick={onUndo}>Undo</button>
          {broke && <button class="small-btn" data-agent-fix onClick={onFix}>Ask the agent to fix it</button>}
        </div>
      )}
    </div>
  );
}

/** The tool arguments of an MCP elicitation (codex gating an MCP tool call), compactly. */
function ElicitParams({ meta }: { meta: any }) {
  const rows: { name?: string; display_name?: string; value?: unknown }[] | null = Array.isArray(meta?.tool_params_display) ? meta.tool_params_display : null;
  const obj = !rows && meta?.tool_params && typeof meta.tool_params === 'object' ? meta.tool_params as Record<string, unknown> : null;
  const entries: [string, unknown][] = rows ? rows.map(r => [String(r.display_name ?? r.name ?? ''), r.value] as [string, unknown]) : obj ? Object.entries(obj) : [];
  if (!entries.length) return null;
  const show = (v: unknown) => { const t = typeof v === 'string' ? v : JSON.stringify(v); return t.length > 400 ? t.slice(0, 400) + '…' : t; };
  return <div class="agent-item cmd">{entries.map(([k, v]) => <div class="line" key={k}>{k}: {show(v)}</div>)}</div>;
}

/** The diff + accept view of a pending approval, with an optional comment back to the agent. */
function ApprovalCard({ a, onDecide }: { a: Approval; onDecide: (d: string, feedback: string) => void }) {
  const [fb, setFb] = useState('');
  const p = a.params ?? {};
  const isCmd = /commandExecution|execCommand/.test(a.method);
  const isElicit = /elicitation/.test(a.method);
  return (
    <div class="agent-approval" data-agent="approval">
      <div class="what">
        <b>{isCmd ? 'Run this command?' : isElicit ? (p.message || 'Allow this tool call?') : 'Apply these changes?'}</b>
        {p.reason && <div class="reason">{p.reason}</div>}
        {!isCmd && !isElicit && (p.changes ?? []).some((c: { path?: string }) => c.path?.endsWith('.tex')) && (
          <div class="reason">⚠ A direct file write — it bypasses Track Changes. Deny (with a note) to make the agent propose it as a reviewable tracked edit instead.</div>
        )}
        {isCmd ? <div class="agent-item cmd"><div class="line">$ {p.command}</div></div> : isElicit ? <ElicitParams meta={p._meta} /> : <Diff changes={p.changes ?? []} />}
      </div>
      <input class="fb" placeholder="Optional: tell the agent what to do differently…" value={fb} onInput={e => setFb((e.target as HTMLInputElement).value)} />
      <div class="btns">
        <button class="small-btn" data-approve="accept" onClick={() => onDecide('accept', fb)}>Allow</button>
        <button class="small-btn" data-approve="acceptForSession" onClick={() => onDecide('acceptForSession', fb)} title="Allow this and similar actions for the rest of this session">Allow for session</button>
        <button class="small-btn" data-approve="decline" onClick={() => onDecide('decline', fb)}>Deny</button>
      </div>
    </div>
  );
}

/** A thread's transcript, live: its entries, the running turn's changes so far, what the agent asks, and that it is working. */
export function Transcript({ s, project, notify }: { s: AgentSession; project: string; notify: Notify }) {
  return (
    <>
      {s.items.map(it => it.type === 'overlyxCheckpoint' && it.checkpoint
        ? <CheckpointCard key={it.id} cp={it.checkpoint} actions={s.mine && !s.busyTurn} onUndo={() => void s.undo(it.checkpoint!)} onFix={() => s.send(fixRequest(it.checkpoint!))} />
        : <ItemView key={it.id} it={it} project={project} notify={notify} />)}
      {s.liveCp && <CheckpointCard cp={s.liveCp} actions={false} onUndo={() => undefined} onFix={() => undefined} />}
      {s.approvals.map(a => <ApprovalCard key={a.requestId} a={a} onDecide={(d, fb) => s.decide(a, d, fb)} />)}
      {s.busyTurn && !s.approvals.length && <div class="agent-item reasoning" data-agent="busy">Working…</div>}
    </>
  );
}
