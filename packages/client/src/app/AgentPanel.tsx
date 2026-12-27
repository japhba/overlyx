/**
 * The Agent panel (right sidebar): an agent embedded in OverLyX — OpenAI Codex on the user's own
 * ChatGPT account (device code) or OpenAI / OpenRouter key, or Claude Code on their Anthropic key
 * (the server keeps sign-ins and keys per account, shared across their projects). A thread runs in
 * a working copy of the project on the server; its transcript streams in over SSE (message/reasoning
 * deltas, command output, file-change diffs) and the agent's approval requests are answered from
 * here — with an optional comment that steers the running turn. The model picker
 * (AgentModelPicker.tsx) lists the models of every connected provider, and offers the others in
 * italics; a thread stays with its provider (another provider's model starts a new thread). Model
 * and reasoning effort are sent per turn. Assistant text renders LaTeX through the math editor's MathJax path with
 * the open document's macros. Completed diffs collapse to a summary and only unfold by
 * themselves when they look important (small, or touching the open document); the transcript
 * follows the stream while you are at the bottom. Threads belong to the project: every editor
 * sees them, the one who started a thread drives it. A turn that changed files ends with a
 * checkpoint card (the server's agentwork.ts): what it changed, whether the PDF still builds,
 * and Undo — the turn's changes taken back exactly, edits made since kept. Agents connected from
 * elsewhere over MCP (Claude Code, Codex on the user's machine …) get tabs of their own at the top
 * (ExternalAgents.tsx): the owner writes to them here and reads their replies.
 * The thread itself — events, sending, undo, approvals — is agentsession.tsx, the transcript's
 * entries agentitems.tsx: the speech bubbles beside the text (AskBubble.tsx) are the other view of them.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { api, type AgentProvider, type AgentScope, type AgentTurnContext } from '../api';
import { ModelPicker, ConnectRows, PROVIDER_LABEL, connectedProviders, missingProviders, providerOf, providerWho, modelKey } from './AgentModelPicker';
import { editorContext } from '../editor/context';
import { transcriptCopy } from './agentText';
import { Transcript } from './agentitems';
import { selKey, store, stored, useAgentSession } from './agentsession';
import { useExternalAgents, panelAgents, ExternalAgentView, AgentChip, NoExternalAgents, ago } from './ExternalAgents';

/** The editor context sent with every message: the open documents and the current selection
 *  (the server turns it into LaTeX and marks it in an excerpt of the file). */
export function selectionContext(): AgentTurnContext | undefined {
  const view = editorContext.activeView;
  const docId = (view?.dom.dataset.docId ?? editorContext.docId)?.replace(/^(text|pdf):/, '');
  if (!docId) return undefined;
  const ctx: AgentTurnContext = { docId };
  const open = editorContext.openDocs?.() ?? [];
  if (open.length) ctx.openDocs = open.slice(0, 8);
  const sel = view?.state.selection;
  if (sel && !sel.empty) {
    ctx.content = (sel.content().toJSON() as { content?: any[] } | null)?.content ?? [];
    ctx.layout = String(sel.$from.parent.attrs?.layout ?? 'Standard');
  } else {
    // a selection inside a formula is the math field's own, not ProseMirror's
    const f = editorContext.mathField;
    const msel = f?.cursor?.selection ? f.cursor.grabSelection() : '';
    if (msel) ctx.mathLatex = msel;
  }
  return ctx;
}

function CodexPanel({ project, notify, pinned, onUnpin }: { project: string; notify: (msg: string, kind?: 'info' | 'error') => void; pinned: AgentTurnContext | null; onUnpin: () => void }) {
  const s = useAgentSession(project, notify, { remember: true, contextNow: selectionContext });
  const { status, sel, mine, busyTurn, threads, models, model, threadAt, connect, disconnect, loginBox, keyDialog, openThread } = s;
  const [text, setText] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (pinned) inputRef.current?.focus(); }, [pinned]);
  const stick = useRef(true);   // follow the stream while the user is at the bottom
  // auto-advance: keep the newest content in view unless the user scrolled up to read
  useEffect(() => { const el = scrollRef.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [s.items, s.approvals, busyTurn]);
  useEffect(() => { stick.current = true; }, [sel]);
  const onScroll = () => { const el = scrollRef.current; if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120; };
  // "Open in the Agent panel" (a speech bubble): its thread, here
  useEffect(() => {
    if (!s.ready) return;
    const take = () => {
      const want = pendingThread;
      if (!want) return;
      pendingThread = null;
      if (want === sel) return;
      void api.agentThreads(project).then(r => { const t = r.threads.find(x => x.id === want); if (t) openThread(t); }).catch(() => { /* the list shows it */ });
    };
    take();
    window.addEventListener(THREAD_EVENT, take);
    return () => window.removeEventListener(THREAD_EVENT, take);
  }, [s.ready, project, sel]);
  const send = () => {
    if (!text.trim() || busyTurn === 'pending') return;
    stick.current = true;
    s.send(text, pinned ?? undefined);
    onUnpin();
    setText('');
  };

  if (!status) return <div class="agent-panel"><div class="empty">Connecting…</div></div>;
  if (!status.enabled) return <div class="agent-panel"><div class="empty">The agent is not enabled on this server.</div></div>;

  if (!status.authenticated) {
    return (
      <div class="agent-panel" data-agent="signin">
        <div class="agent-signin">
          <p>The agent works on this project’s files with an AI you connect: your own <b>ChatGPT</b> account (it runs as OpenAI Codex), or an API key of yours — <b>Anthropic</b> (Claude Code), <b>OpenAI</b> or <b>OpenRouter</b>. It is kept for your account (all your projects).</p>
          {!loginBox ? <div class="agent-connects"><ConnectRows providers={missingProviders(status)} onConnect={connect} buttons /></div> : loginBox}
        </div>
        {keyDialog}
      </div>
    );
  }

  const curModel = models.find(m => modelKey(m) === model);
  const efforts = curModel?.efforts?.length ? curModel.efforts : ['low', 'medium', 'high'];
  // the next message goes to another provider than the open thread's: it starts a new thread
  const switching = !!(sel && mine && curModel && threadAt && providerOf(curModel) !== threadAt.provider);
  const headWho = (() => {
    const p = curModel ? providerOf(curModel) : connectedProviders(status)[0];
    if (!p) return '';
    const who = providerWho(p, status);
    return `${PROVIDER_LABEL[p]}${who ? ` · ${who}` : ''}`;
  })();
  const modelName = (prov: AgentProvider | undefined, id: string | null | undefined) => (id && models.find(m => providerOf(m) === (prov ?? 'chatgpt') && m.id === id)?.label) || id || '';

  return (
    <div class="agent-panel" data-agent="panel">
      <div class="agent-head">
        {sel && <button class="small-btn" data-agent-back title="All threads of this project" onClick={s.leave}>‹</button>}
        <span class="who" title={sel && threadAt ? `${PROVIDER_LABEL[threadAt.provider]}${threadAt.model ? ` · ${modelName(threadAt.provider, threadAt.model)}` : ''}` : headWho}>
          {sel ? (threads.find(t => t.id === sel)?.title ?? 'Thread') : headWho}
        </span>
      </div>
      {loginBox && <div class="agent-signin">{loginBox}</div>}
      {!sel ? (
        <div class="agent-scroll agent-threads" ref={scrollRef} onScroll={onScroll}>
          {threads.map(t => (t.private
            // someone else's thread over all their projects: it can hold what their agent read elsewhere
            ? <div key={t.id} class="row private" data-agent-thread data-agent-private aria-disabled="true">
                <div class="title">{t.user.name ?? 'Another editor'}’s thread</div>
                <div class="meta">Covers all of {t.user.name ? `${t.user.name}’s` : 'their'} projects — private to them · {new Date(t.updatedAt).toLocaleDateString()}</div>
              </div>
            : <div key={t.id} class="row" data-agent-thread onClick={() => openThread(t)}>
              <div class="title">{t.title ?? 'New thread'}</div>
              <div class="meta">{t.mine ? 'you' : t.user.name ?? 'someone'} · {new Date(t.updatedAt).toLocaleDateString()}{t.provider && t.provider !== 'chatgpt' || t.model ? ` · ${modelName(t.provider, t.model) || PROVIDER_LABEL[t.provider ?? 'chatgpt']}` : ''}</div>
            </div>
          ))}
          {!threads.length && <div class="empty">No agent threads in this project yet — ask below to start one.</div>}
        </div>
      ) : (
        <div class="agent-scroll" ref={scrollRef} onScroll={onScroll} onCopy={transcriptCopy}>
          <Transcript s={s} project={project} notify={notify} />
        </div>
      )}
      {(!sel || mine) && (
        <div class="agent-compose">
          {pinned && <div class="ext-pin" data-ext-pin>About the passage you pinned <button class="mini" title="Do not send it" onClick={onUnpin}>×</button></div>}
          {switching && !busyTurn && <div class="agent-switch-note" data-agent-switching>Sends in a new thread on {PROVIDER_LABEL[providerOf(curModel!)]} — this conversation stays with {PROVIDER_LABEL[threadAt!.provider]}</div>}
          <textarea
            ref={inputRef}
            value={text}
            placeholder={busyTurn && busyTurn !== 'pending' ? 'Steer the running turn… (Enter to send)' : sel && !switching ? 'Reply… (Enter to send)' : 'Ask the agent… (Enter to send)'}
            onInput={e => setText((e.target as HTMLTextAreaElement).value)}
            // (about to start a thread: the list again — the project may have been shared since, and the new thread's default with it)
            onFocus={() => { if (!sel) void s.refreshThreads(); }}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
          />
          <div class="row">
            <ModelPicker models={models} status={status} value={model} onChange={m => s.choose(m)} onConnect={connect} onDisconnect={p => void disconnect(p)} />
            {curModel && (
              <select class="agent-select" data-agent-effort title="Reasoning effort" value={s.effort}
                onChange={e => s.setEffort((e.target as HTMLSelectElement).value)}>
                {efforts.map(ef => <option key={ef} value={ef}>{ef}</option>)}
              </select>
            )}
            <label data-agent-scope-label title={s.lentBy ? `This conversation runs on the key ${s.lentBy} shares with this project, so the agent reads only this project` : s.scope === 'project'
                ? 'The agent reads only this project: its overlyx tools refuse every other one, and its commands only ever see this project’s files. The project’s other editors can read such a thread'
                : 'The agent may read all your projects, and those shared with you, through its overlyx tools (to look something up in another paper, say); its commands only ever see this project’s files. Projects you cannot open are never within its reach. Such a thread is yours alone: the project’s other editors see only that it exists — also after you limit it to this project'}>
              Reads
              <select class="agent-select" data-agent-scope value={s.scope} disabled={!!s.lentBy}
                onChange={e => s.setScope(((e.target as HTMLSelectElement).value === 'project' ? 'project' : 'all') as AgentScope)}>
                <option value="all">All my projects</option>
                <option value="project">This project only</option>
              </select>
            </label>
            <label data-agent-tracked title={s.tracked ? 'The agent’s edits to documents arrive as tracked changes you accept or reject — untick to let it edit the text directly (a turn can still be taken back)' : 'The agent edits the documents directly, without tracked changes (a turn can still be taken back) — tick to review its edits as tracked changes'}>
              <input type="checkbox" checked={s.tracked} onChange={e => s.setTracked((e.target as HTMLInputElement).checked)} />
              Track changes
            </label>
            <span class="spacer" />
            {busyTurn && busyTurn !== 'pending' && sel && <button class="small-btn" data-agent-stop onClick={s.stop}>Stop</button>}
            <button class="small-btn" data-agent-send disabled={!text.trim() || busyTurn === 'pending'} onClick={send}>{busyTurn && busyTurn !== 'pending' ? 'Steer' : 'Send'}</button>
          </div>
        </div>
      )}
      {sel && !mine && <div class="agent-readonly">Started by {threads.find(t => t.id === sel)?.user.name ?? 'another editor'} — you can read it, not drive it.</div>}
      {keyDialog}
    </div>
  );
}

/* ------------------------------------------------------------------ the panel: the embedded agent and the agents from elsewhere */

/** a passage pinned with "Ask agent about this" before the panel was showing (taken by the panel when it mounts) */
let pendingPin: AgentTurnContext | null = null;
const PIN_EVENT = 'ol:ask-agent';

/**
 * "Ask agent about this" (the editor's right-click menu; App.tsx sets editorContext.askAgent): the
 * current selection is pinned as the context of the next message to whichever agent the panel
 * shows, and its composer takes the keyboard.
 */
export function askAgentAbout(): void {
  pendingPin = selectionContext() ?? null;
  window.dispatchEvent(new CustomEvent(PIN_EVENT));
}

/** a bubble's thread to show here (taken by the panel once it is ready) */
let pendingThread: string | null = null;
const THREAD_EVENT = 'ol:agent-thread';
/** "Open in the Agent panel" in a speech bubble (AskBubble.tsx): the shell shows the panel, this its thread. */
export function showAgentThread(project: string, tid: string): void {
  pendingThread = tid;
  store('ol.agent.which', 'codex');
  store(selKey(project), tid);
  window.dispatchEvent(new CustomEvent(THREAD_EVENT));
}

/**
 * The Agent panel: the embedded agent (Codex or Claude Code on the server — when AI assistance is on, `codex`) and
 * the account's agents connected from elsewhere (ExternalAgents.tsx), one at a time, chosen in a
 * row of tabs at the top (kept per browser).
 */
export function AgentPanel({ project, notify, codex }: { project: string; notify: (msg: string, kind?: 'info' | 'error') => void; codex: boolean }) {
  const ext = useExternalAgents();
  const agents = panelAgents(ext.agents);
  const [which, setWhich] = useState<string>(() => stored('ol.agent.which') ?? '');
  const [pinned, setPinned] = useState<AgentTurnContext | null>(null);
  const [focusKey, setFocusKey] = useState(0);
  useEffect(() => {
    const take = () => { if (pendingPin) { setPinned(pendingPin); pendingPin = null; } setFocusKey(k => k + 1); };
    if (pendingPin) take();
    window.addEventListener(PIN_EVENT, take);
    return () => window.removeEventListener(PIN_EVENT, take);
  }, []);
  useEffect(() => {
    const builtIn = () => setWhich('codex');
    window.addEventListener(THREAD_EVENT, builtIn);
    return () => window.removeEventListener(THREAD_EVENT, builtIn);
  }, []);
  const choose = (w: string) => { setWhich(w); store('ol.agent.which', w); };
  const current = which.startsWith('ext:') ? agents.find(a => `ext:${a.id}` === which) ?? null : null;
  // nothing chosen (or the choice is gone): the embedded agent, else the agent from elsewhere seen last
  const shown = current ? which : codex ? 'codex' : agents[0] ? `ext:${agents[0].id}` : '';
  const agent = shown.startsWith('ext:') ? agents.find(a => `ext:${a.id}` === shown) ?? null : null;
  return (
    <div class="agent-wrap">
      {agents.length > 0 && (
        <div class="agent-switch" role="tablist">
          {codex && <button role="tab" class={shown === 'codex' ? 'active' : ''} data-agent-tab="codex" title="The agent built into OverLyX: Codex or Claude Code on this server, with your ChatGPT sign-in or your API keys" onClick={() => choose('codex')}>Built-in agent</button>}
          {agents.map(a => (
            <button key={a.id} role="tab" class={shown === `ext:${a.id}` ? 'active' : ''} data-agent-tab={`ext:${a.id}`} title={`${a.label} — ${a.status === 'offline' ? 'last seen ' + ago(a.lastSeen) : a.status}`} onClick={() => choose(`ext:${a.id}`)}>
              <AgentChip a={a} />
            </button>
          ))}
        </div>
      )}
      {shown === 'codex' ? <CodexPanel project={project} notify={notify} pinned={pinned} onUnpin={() => setPinned(null)} />
        : agent ? <ExternalAgentView agent={agent} notify={notify} onMessage={ext.onMessage} resync={ext.resync} pinned={pinned} onUnpin={() => setPinned(null)} contextOf={selectionContext} focusKey={focusKey} />
        : <div class="agent-panel"><NoExternalAgents /></div>}
    </div>
  );
}
