/**
 * One interface to the project's agent threads: what the Agent panel (AgentPanel.tsx) and each
 * speech bubble beside the text (AskBubble.tsx) run on. The hook holds the account's connections and
 * models, the open thread — its transcript, streamed in over the project's events — and everything
 * that acts on it: sending (a running turn is steered), undo, approvals, stop. Both are views of the
 * same threads, so a question asked in a bubble is in the panel's list, and one open in both is
 * followed by both. The panel reopens its last thread (`remember`); a bubble starts with none.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { api, type AgentStatus, type AgentLogin, type AgentThreadInfo, type AgentItem, type AgentEventMsg, type AgentTurnContext, type AgentModel, type AgentCheckpoint, type AgentScope, type AgentProvider } from '../api';
import { KeyDialog, PROVIDER_LABEL, connectedProviders, defaultModel, providerOf, providerWho, modelKey, parseModelKey, type KeyProvider, type PickerModel } from './AgentModelPicker';
import { liveStream, type LiveStream } from '../eventstream';
import { uiConfirm } from './Dialogs';
import { newThreadScope, scopeKey } from './agentscope';
import { baseName, cpItem, turnErrorItems, userText, type Notify } from './agentitems';

export interface Approval { requestId: string; method: string; params: any }

const errText = (e: unknown) => (e as Error)?.message ?? String(e);

export const stored = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
export const store = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
/** the thread the panel shows, per project */
export const selKey = (project: string) => 'ol.agent.sel:' + project;

/* one event stream per project, however many views follow it (a browser has few connections to spare) */
interface Feed { stream: LiveStream; subs: Set<{ message(e: MessageEvent): void; open(again: boolean): void }> }
const feeds = new Map<string, Feed>();
function followEvents(project: string, sub: { message(e: MessageEvent): void; open(again: boolean): void }): () => void {
  let f = feeds.get(project);
  if (!f) {
    const subs: Feed['subs'] = new Set();
    f = { subs, stream: liveStream(`/api/projects/${encodeURIComponent(project)}/agent/events`, {
      message: e => { for (const s of [...subs]) s.message(e); },
      open: again => { for (const s of [...subs]) s.open(again); },
    }) };
    feeds.set(project, f);
  }
  const feed = f;
  feed.subs.add(sub);
  return () => { feed.subs.delete(sub); if (!feed.subs.size) { feed.stream.close(); if (feeds.get(project) === feed) feeds.delete(project); } };
}

export type AgentSession = ReturnType<typeof useAgentSession>;

/** `remember`: the panel — the thread open here is reopened next time; `contextNow`: the editor context of a message sent without one */
export function useAgentSession(project: string, notify: Notify, { remember, contextNow }: { remember: boolean; contextNow: () => AgentTurnContext | undefined }) {
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [login, setLogin] = useState<AgentLogin | null>(null);
  const [threads, setThreads] = useState<AgentThreadInfo[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [mine, setMine] = useState(true);
  const [items, setItems] = useState<AgentItem[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [busyTurn, setBusyTurn] = useState<string | null>(null);
  /** the running turn's checkpoint (shown below the transcript until the turn is over) */
  const [liveCp, setLiveCpState] = useState<AgentCheckpoint | null>(null);
  const liveCpRef = useRef<AgentCheckpoint | null>(null);
  const setLiveCp = (cp: AgentCheckpoint | null) => { liveCpRef.current = cp; setLiveCpState(cp); };
  const [models, setModels] = useState<AgentModel[]>([]);
  /** the chosen model, as `provider:id` (AgentModelPicker modelKey) */
  const [model, setModel] = useState(stored('ol.agent.model') ?? '');
  /** the open thread's provider and model: a conversation stays with the provider it started on */
  const [threadAt, setThreadAt] = useState<{ provider: AgentProvider; model: string | null } | null>(null);
  /** an API key being added (KeyDialog) */
  const [keyFor, setKeyFor] = useState<KeyProvider | null>(null);
  const [effort, setEffort] = useState(stored('ol.agent.effort') ?? '');
  /** the agent's document edits as tracked changes (the default) or straight into the text */
  const [tracked, setTracked] = useState(stored('ol.agent.tracked') !== '0');
  /** others read this project's threads (the thread list's `shared`): new threads default to this project only (agentscope.ts) */
  const [shared, setShared] = useState(false);
  const newScope = (sh: boolean) => newThreadScope(sh, stored(scopeKey(sh)));
  /** what the agent may read: all the user's projects or only this one — a new thread takes the last
   *  choice made in this kind of project (agentscope.ts), an open thread shows (and changes) its own */
  const [scope, setScope] = useState<AgentScope>(() => newScope(false));
  const selRef = useRef(sel); selRef.current = sel;
  const lostRef = useRef<string | null>(null);   // a thread codex no longer has (its next message goes to a new thread)
  /** what a first message waits for: the thread list (its `shared` decides what a new thread reads) and the models */
  const [listed, setListed] = useState(false), [modelled, setModelled] = useState(false);
  const keep = (tid: string) => { if (remember) store(selKey(project), tid); };

  const refreshStatus = () => api.agentStatus(project).then(setStatus).catch(e => { setStatus({ enabled: false, authenticated: false }); notify(errText(e), 'error'); });
  /** the thread list, and whether the project is shared: with no thread open, the next new thread's scope follows it */
  const takeThreads = (r: { threads: AgentThreadInfo[]; shared?: boolean }) => {
    const sh = !!r.shared;
    setThreads(r.threads); setShared(sh);
    if (!selRef.current) setScope(newScope(sh));
  };
  const refreshThreads = () => api.agentThreads(project).then(takeThreads).catch(() => { /* no access yet */ });

  useEffect(() => { void refreshStatus(); }, [project]);
  useEffect(() => {
    setSel(null); setItems([]); setApprovals([]); setLiveCp(null);
    if (!status?.authenticated) return;
    // reopen the thread that was open here last time (kept per project, survives reloads)
    void api.agentThreads(project).then(r => {
      takeThreads(r);
      if (!remember) return;
      const want = stored(selKey(project));
      const row = want ? r.threads.find(t => t.id === want && !t.private) : null;
      if (row) openThread(row);
    }).catch(() => { /* no access yet */ }).finally(() => setListed(true));
  }, [project, status?.authenticated]);

  /** the models of every provider the account has connected; keep the stored choice while it exists */
  const connectedKey = connectedProviders(status).map(p => p + (status?.providers?.[p]?.sharedBy ? '~' : '')).join(',');
  useEffect(() => {
    if (!status?.authenticated) { setModels([]); return; }
    api.agentModels(project).then(r => {
      setModels(r.models);
      const want = parseModelKey(stored('ol.agent.model'));
      const cur = (want && r.models.find(m => providerOf(m) === want.provider && m.id === want.id)) ?? defaultModel(r.models);
      if (cur) {
        setModel(modelKey(cur));
        const ef = stored('ol.agent.effort');
        setEffort(ef && cur.efforts.includes(ef) ? ef : (cur.defaultEffort ?? ''));
      }
    }).catch(() => { /* the picker stays empty */ }).finally(() => setModelled(true));
  }, [project, connectedKey]);

  /** codex's live events for this user + project */
  useEffect(() => {
    // after a dropped stream (laptop sleep, a server restart mid-deploy — opened again: eventstream.ts)
    // events were missed: reload the open thread instead of showing a frozen transcript
    const open = (again: boolean) => {
      if (!again) return;
      void refreshStatus(); void refreshThreads();
      if (selRef.current) syncThread(selRef.current).catch(() => { /* the next events tell more */ });
    };
    const message = (e: MessageEvent) => {
      let msg: AgentEventMsg;
      try { msg = JSON.parse(e.data); } catch { return; }
      const p = msg.params ?? {};
      if (msg.kind === 'checkpoint') {
        if (p.threadId === selRef.current && p.checkpoint) showCheckpoint(p.checkpoint as AgentCheckpoint);
        return;
      }
      if (msg.kind === 'request') {
        // re-delivered after a reconnect (the keeper replays unanswered approvals): count once
        if (p.threadId === selRef.current && msg.requestId) setApprovals(a => a.some(x => x.requestId === msg.requestId) ? a : [...a, { requestId: msg.requestId!, method: msg.method ?? '', params: p }]);
        return;
      }
      if (msg.kind !== 'notification') return;
      if (msg.method === 'account/login/completed') {
        setLogin(null);
        p.success ? void refreshStatus() : notify(p.error || 'Sign-in failed', 'error');
        return;
      }
      if (p.threadId !== selRef.current) {
        // (a question asked in a bubble, or in another window, joins the list)
        if (msg.method === 'turn/started' || msg.method === 'turn/completed') void refreshThreads();
        return;
      }
      const upsert = (item: AgentItem) => setItems(list => {
        const i = list.findIndex(x => x.id === item.id);
        return i >= 0 ? [...list.slice(0, i), item, ...list.slice(i + 1)] : [...list, item];
      });
      const append = (itemId: string, patch: (it: AgentItem) => AgentItem, fallback: AgentItem) => setItems(list => {
        const i = list.findIndex(x => x.id === itemId);
        return i >= 0 ? [...list.slice(0, i), patch(list[i]), ...list.slice(i + 1)] : [...list, patch(fallback)];
      });
      // the stream echoes the user's message as a real item — it replaces the optimistic local one,
      // but ONLY when it carries visible text (codex may echo the hidden [context] input as its own
      // item holding the client id; that one must neither show nor swallow the local bubble)
      const mergeUser = (item: AgentItem) => {
        const txt = userText(item);
        if (!txt) return;
        setItems(list => {
          const cid = (item as { clientId?: string | null }).clientId;
          const rest = list.filter(x => !(x.id.startsWith('local-') && (x.id === cid || userText(x) === txt)));
          const i = rest.findIndex(x => x.id === item.id);
          return i >= 0 ? [...rest.slice(0, i), item, ...rest.slice(i + 1)] : [...rest, item];
        });
      };
      switch (msg.method) {
        case 'turn/started': setBusyTurn(p.turn?.id ?? null); break;
        case 'turn/completed': setBusyTurn(null); setApprovals([]); turnErrorItems(p.turn ?? {}).forEach(upsert); void refreshThreads(); break;
        case 'error':
          // codex reports its retries ("Reconnecting... 2/5") as errors too — the turn goes on
          if (p.willRetry) break;
          setBusyTurn(null);
          if (p.turnId && p.error?.message) upsert({ type: 'error', id: `error-${p.turnId}`, text: p.error.message });
          else notify(p.error?.message ?? 'The agent reported an error', 'error');
          break;
        case 'item/started': if (p.item?.type !== 'userMessage') upsert(p.item); break;   // user echoes only count once complete
        case 'item/completed': p.item?.type === 'userMessage' ? mergeUser(p.item) : upsert(p.item); setApprovals(a => a.filter(x => x.params?.itemId !== p.item?.id)); break;
        case 'item/agentMessage/delta':
          append(p.itemId, it => ({ ...it, text: (it.text ?? '') + (p.delta ?? '') }), { type: 'agentMessage', id: p.itemId, text: '' });
          break;
        case 'item/reasoning/textDelta':
        case 'item/reasoning/summaryTextDelta':
          append(p.itemId, it => ({ ...it, summary: [((it.summary ?? [''])[0] ?? '') + (p.delta ?? '')] }), { type: 'reasoning', id: p.itemId, summary: [''] });
          break;
        case 'item/commandExecution/outputDelta':
          append(p.itemId, it => ({ ...it, aggregatedOutput: ((it.aggregatedOutput ?? '') + (typeof p.chunk === 'string' ? p.chunk : p.delta ?? '')) }), { type: 'commandExecution', id: p.itemId, command: '', status: 'inProgress' });
          break;
      }
    };
    return followEvents(project, { message, open });
  }, [project]);

  /** A checkpoint arrived: the running turn's shows below the transcript; a finished one takes its
   *  place in it (after its turn's items — the turn just ended), or is updated where it is. */
  const showCheckpoint = (cp: AgentCheckpoint) => {
    const put = (c: AgentCheckpoint) => setItems(list => {
      const i = list.findIndex(x => x.id === 'cp-' + c.n);
      return i >= 0 ? [...list.slice(0, i), cpItem(c), ...list.slice(i + 1)] : [...list, cpItem(c)];
    });
    const live = liveCpRef.current;
    if (!cp.finished) {
      if (live && live.n !== cp.n) put(live);   // (taken back mid-turn: the turn goes on in a new checkpoint)
      setLiveCp(cp);
      return;
    }
    if (live && live.n === cp.n) setLiveCp(null);
    put(cp);
  };

  /** (Re)load a thread from the server: items, whether a turn is running, pending approvals —
   *  used on open and to resync after the events stream reconnected (laptop sleep, a deploy). */
  const syncThread = (tid: string) => api.agentThread(project, tid).then(r => {
    const cps = r.checkpoints ?? [];
    const done = cps.filter(c => c.finished || c.undone);
    const list = r.thread.turns.flatMap(turn => [...turn.items, ...turnErrorItems(turn), ...done.filter(c => c.turnId === turn.id).map(cpItem)]);
    const placed = new Set(list.map(x => x.id));
    // codex lost the conversation: said where it was, not as an alarm each time the panel reopens it
    if (r.lost) { lostRef.current = tid; if (stored(selKey(project)) === tid) store(selKey(project), ''); }
    setItems([...list, ...done.filter(c => !placed.has('cp-' + c.n)).map(cpItem), ...(r.lost ? [{ type: 'error', id: 'thread-lost', text: r.lost } as AgentItem] : [])]);
    setLiveCp(cps.find(c => !c.finished && !c.undone) ?? null);
    setMine(r.mine);
    if (r.scope) setScope(r.scope);
    setThreadAt({ provider: r.provider ?? 'chatgpt', model: r.model ?? null });
    setApprovals((r.approvals ?? []).map(a => ({ requestId: a.requestId, method: a.method, params: a.params })));
    const last = r.thread.turns[r.thread.turns.length - 1] as { id?: string; status?: string } | undefined;
    setBusyTurn(last?.status === 'inProgress' ? last.id ?? null : null);
  });

  const openThread = (t: AgentThreadInfo) => {
    setSel(t.id); setMine(t.mine); setItems([]); setApprovals([]); setLiveCp(null);
    // the picker follows the thread: its provider, its model (when that is still offered)
    const prov = t.provider ?? 'chatgpt';
    setThreadAt({ provider: prov, model: t.model ?? null });
    const m = models.find(x => providerOf(x) === prov && x.id === t.model);
    if (m) choose(m, false);
    keep(t.id);
    syncThread(t.id).catch(e => notify(errText(e), 'error'));
  };

  const undo = async (cp: AgentCheckpoint) => {
    const tid = selRef.current;
    if (!tid || !(await uiConfirm('Undo Turn', `Take back the changes of this turn (${cp.files.map(f => baseName(f.path)).join(', ')})? Whatever was edited since stays.`, { okLabel: 'Undo' }))) return;
    api.agentUndo(project, tid, cp.n)
      .then(r => { showCheckpoint(r.checkpoint); if (r.kept.length) notify(`Taken back, except: ${r.kept.map(k => `${baseName(k.path)} — ${k.why}`).join('; ')}`); })
      .catch(e => notify(errText(e), 'error'));
  };

  /** Send a message — into the running turn (steering it), the open thread, or a new one. */
  const send = (text: string, about?: AgentTurnContext) => {
    const t = text.trim();
    if (!t) return;
    const localItem: AgentItem = { type: 'userMessage', id: 'local-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), content: [{ type: 'text', text: t }] };
    const context = about ?? contextNow();
    // while a turn runs, the composer steers it instead of queueing a new turn
    if (busyTurn && busyTurn !== 'pending' && selRef.current) {
      setItems(list => [...list, localItem]);
      void api.agentSteer(project, selRef.current, busyTurn, t, localItem.id, context).catch(e => notify(errText(e), 'error'));
      return;
    }
    if (busyTurn) return;
    const chosen = models.find(m => modelKey(m) === model) ?? null;
    void (async () => {
      try {
        let tid = selRef.current;
        // another provider's model than the open thread's: a new thread on that provider
        if (tid && chosen && threadAt && providerOf(chosen) !== threadAt.provider) {
          tid = null;
          notify(`A new thread on ${PROVIDER_LABEL[providerOf(chosen)]}: a conversation stays with the provider it started on`);
        }
        const fresh = async () => {
          const prov = (chosen ? providerOf(chosen) : 'chatgpt') as AgentProvider;
          const r = await api.agentStartThread(project, scope, prov, chosen?.id);
          setSel(r.id); setMine(true); setItems([]); setLiveCp(null); setApprovals([]);
          setThreadAt({ provider: r.provider ?? prov, model: r.model ?? chosen?.id ?? null });
          keep(r.id); void refreshThreads();
          return r.id;
        };
        // a conversation codex no longer has (agent.ts LOST_THREAD) cannot take the message: a new thread does
        if (!tid || tid === lostRef.current) tid = await fresh();
        setItems(list => [...list, localItem]);
        setBusyTurn('pending');
        const turn = (id: string) => api.agentTurn(project, id, { text: t, context, clientMessageId: localItem.id, tracked, scope, ...(chosen ? { model: chosen.id } : {}), ...(effort ? { effort } : {}) });
        try { await turn(tid); }
        catch (e) {
          if ((e as { data?: { code?: string } }).data?.code !== 'thread-lost') throw e;
          notify('The agent no longer had that conversation: your message started a new thread');
          lostRef.current = tid;
          tid = await fresh();
          setItems(list => [...list, localItem]);
          setBusyTurn('pending');
          await turn(tid);
        }
      } catch (e) { setBusyTurn(null); notify(errText(e), 'error'); }
    })();
  };

  const decide = (a: Approval, decision: string, feedback: string) => {
    setApprovals(list => list.filter(x => x.requestId !== a.requestId));
    void (async () => {
      try {
        if (!selRef.current) return;
        await api.agentApprove(project, selRef.current, a.requestId, decision);
        if (feedback.trim() && busyTurn && busyTurn !== 'pending') await api.agentSteer(project, selRef.current, busyTurn, feedback.trim());
      } catch (e) { notify(errText(e), 'error'); }
    })();
  };

  /** Pick a model (the picker, or the thread just opened): its effort list follows. */
  function choose(m: PickerModel, remember = true) {
    const k = modelKey(m);
    setModel(k);
    const ef = m.defaultEffort ?? '';
    setEffort(e => (m.efforts.includes(e) ? e : ef));
    if (remember) { store('ol.agent.model', k); store('ol.agent.effort', m.efforts.includes(effort) ? effort : ef); }
  }

  /** A provider not connected yet, chosen in the picker or on the first screen: the ChatGPT device code, or a key. */
  const connect = (p: AgentProvider) => {
    if (p === 'chatgpt') { api.agentLogin().then(setLogin).catch(e => notify(errText(e), 'error')); return; }
    setKeyFor(p);
  };
  const disconnect = async (p: AgentProvider) => {
    const what = p === 'chatgpt' ? `Sign ${providerWho(p, status) || 'this ChatGPT account'} out of the agent?` : `Remove your ${PROVIDER_LABEL[p]} key from OverLyX? Threads on it stay readable; new turns there need a key again.`;
    if (!(await uiConfirm(p === 'chatgpt' ? 'Sign Out' : 'Remove Key', what, { okLabel: p === 'chatgpt' ? 'Sign out' : 'Remove', danger: p !== 'chatgpt' }))) return;
    (p === 'chatgpt' ? api.agentLogout() : api.agentRemoveKey(p)).then(() => refreshStatus()).catch(e => notify(errText(e), 'error'));
  };
  const keyDialog = keyFor && <KeyDialog provider={keyFor} onClose={() => setKeyFor(null)} onDone={() => { notify(`${PROVIDER_LABEL[keyFor]} key added`); setKeyFor(null); void refreshStatus(); }} />;
  const loginBox = login && (
    <div class="code-box" data-agent="chatgpt-login">
      <p>Open <a href={login.verificationUrl} target="_blank" rel="noreferrer">{login.verificationUrl.replace(/^https?:\/\//, '')}</a> and enter:</p>
      <div class="code" data-agent-code>{login.userCode}</div>
      <p class="wait">Waiting for the sign-in to finish…</p>
      <button class="small-btn" onClick={() => { void api.agentLoginCancel(login.loginId).catch(() => { /* gone */ }); setLogin(null); }}>Cancel</button>
    </div>
  );

  /** back to no thread: the next message starts one */
  const leave = () => { selRef.current = null; setSel(null); setItems([]); setApprovals([]); setThreadAt(null); setScope(newScope(shared)); keep(''); void refreshThreads(); };
  const stop = () => { if (sel && busyTurn && busyTurn !== 'pending') void api.agentInterrupt(project, sel, busyTurn).catch(e => notify(errText(e), 'error')); };

  /** whose key the open thread — or a new one on the chosen model — runs on, when it is lent to the project (server agentshare.ts): it reads this project only */
  const chosenNow = models.find(m => modelKey(m) === model);
  const at = sel && threadAt ? threadAt.provider : chosenNow ? providerOf(chosenNow) as AgentProvider : null;
  const lentBy = (at && status?.providers?.[at]?.sharedBy) || null;

  return {
    status, models, model, choose, effort, setEffort: (v: string) => { setEffort(v); store('ol.agent.effort', v); }, connect, disconnect,
    loginBox: loginBox as ComponentChildren, keyDialog: keyDialog as ComponentChildren,
    threads, refreshThreads, sel, mine, items, approvals, busyTurn, liveCp, threadAt, openThread, leave,
    lentBy, scope: lentBy ? 'project' as AgentScope : scope, setScope: (v: AgentScope) => {
      setScope(v); store(scopeKey(shared), v);
      // an open thread changes at once: the agent's next tool call already keeps to it
      if (sel && mine) void api.agentSetScope(project, sel, v).catch(err => notify(errText(err), 'error'));
    },
    tracked, setTracked: (v: boolean) => { setTracked(v); store('ol.agent.tracked', v ? '1' : '0'); },
    send, decide, undo, stop,
    /** the account's connections, models and the project's threads are known: a message can go */
    ready: listed && modelled && !!status?.authenticated,
  };
}
