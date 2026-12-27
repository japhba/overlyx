/**
 * Speech bubbles beside the text: a question asked about a passage (⌘J ▸ Move to side
 * conversation) opens in the margin next to it, the agent's answer streams in, and follow-ups go in the same
 * box. Each is a thread of the Agent panel in another place (agentsession.tsx): it is in the panel's
 * list from the start, ⇥ shows it there, and closing the bubble leaves it there. A follow-up brings the
 * passage as it reads by then (editor/ai/ask.ts keeps where it is).
 *
 * One bubble is open at a time in a document; the others are folded to a small round mark at their
 * lines, which pulses while the agent works. Right of the text column (over the notes pane in margin
 * mode); a centred column moves left for it when the two margins together have the room; else below
 * the passage at the pane's right edge. They last as long as the
 * document stays open in this window.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import type { EditorView } from 'prosemirror-view';
import type { AgentTurnContext } from '../api';
import { editorContext, viewDocId, viewProject } from '../editor/context';
import { askMark, onAskUpdate, removeAskMark, setAskMark, type AskRequest } from '../editor/ai/ask';
import { projectOfDoc } from '@overlyx/core';
import { ConnectRows, inlineModelLabel, missingProviders, modelKey, providerOf } from './AgentModelPicker';
import { Transcript, type Notify } from './agentitems';
import { transcriptCopy } from './agentText';
import { useAgentSession } from './agentsession';

interface Bubble extends AskRequest { id: string; project: string; docId: string; open: boolean }

/** what the agent is told of the passage: the document, and the passage as it reads now */
function passageContext(b: Bubble): AgentTurnContext {
  const ctx: AgentTurnContext = { docId: b.docId };
  const docs = editorContext.openDocs?.() ?? [];
  if (docs.length) ctx.openDocs = docs.slice(0, 8);
  const m = b.view.isDestroyed ? undefined : askMark(b.view.state, b.id);
  if (b.context?.mathLatex) ctx.mathLatex = b.context.mathLatex;
  else if (m && m.to > m.from) {
    ctx.content = b.view.state.doc.slice(m.from, m.to).content.toJSON() ?? [];
    ctx.layout = String(b.view.state.doc.resolve(m.from).parent.attrs?.layout ?? 'Standard');
  }
  return ctx;
}

const GAP = 14, EDGE = 12, WIDE = 380, NARROW = 240, MARK = 28;

/** Move the centred column left while a bubble is open and the right margin alone is too narrow for it (its width stays, so no line moves). */
function makeRoom(view: EditorView, host: HTMLElement, open: boolean): void {
  let pad = 0;
  const page = view.dom.closest<HTMLElement>('.editor-page');
  if (open && page && !host.matches('.margin-mode, .ink-pan, .ol-article-host') && !page.querySelector('.ol-layout, .ol-pages')) {
    const col = view.dom.getBoundingClientRect().width, left = parseFloat(getComputedStyle(page).paddingLeft) || 0;
    const w = Math.min(WIDE, host.clientWidth - col - left - GAP - EDGE);
    if (w >= NARROW && (host.clientWidth - col) / 2 - GAP - EDGE < WIDE) pad = Math.floor(w) + GAP + EDGE;
  }
  if (pad) { host.dataset.askRoom = ''; host.style.setProperty('--ask-room', `${pad}px`); }
  else if (host.dataset.askRoom !== undefined) { delete host.dataset.askRoom; host.style.removeProperty('--ask-room'); }
}

/** Put every bubble and mark of `view` beside its passage; `layer`: their positioned parent at the scroller's origin. */
function place(view: EditorView, layer: HTMLElement, bubbles: Bubble[], els: Map<string, HTMLElement>): void {
  const host = layer.parentElement;
  if (!host || view.isDestroyed) return;
  makeRoom(view, host, bubbles.some(b => b.open));
  const o = layer.getBoundingClientRect(), pane = host.getBoundingClientRect(), text = view.dom.getBoundingClientRect();
  const page = view.dom.closest<HTMLElement>('.margin-mode > .editor-page');
  const right = pane.left + host.clientLeft + host.clientWidth;
  // the notes pane when it is there (it starts where the page's text part ends), else what is right of the column
  const notes = page && !host.dataset.notesAside ? parseFloat(getComputedStyle(page).getPropertyValue('--notes-col')) || 0 : 0;
  const start = notes ? Math.max(right - notes, text.right) : text.right;
  const room = right - start - GAP - EDGE;
  const taken: number[] = [];
  for (const b of bubbles) {
    const el = els.get(b.id), m = askMark(view.state, b.id);
    if (!el || !m) continue;
    let a: { top: number; bottom: number }, z: { top: number; bottom: number; left: number };
    try { a = view.coordsAtPos(m.from, 1); z = view.coordsAtPos(m.to, -1); } catch { continue; }
    if (b.open) {
      const beside = room >= NARROW;
      const width = Math.min(WIDE, beside ? room : pane.width - 2 * EDGE);
      el.style.width = `${Math.round(width)}px`;
      el.style.left = `${Math.round((beside ? start + GAP : right - EDGE - width) - o.left)}px`;
      // near the pane's end it moves up as far as needed (the tail stays at the passage): the follow-up line is in sight
      const h = el.offsetHeight, end = pane.bottom - EDGE, seen = z.bottom > pane.top && a.top < pane.bottom;
      let top = beside ? a.top - 10 : z.bottom + GAP;
      if (beside && seen) top = Math.max(Math.min(top, end - h), Math.min(top, pane.top + 44));
      const above = !beside && seen && top + h > end && a.top - GAP - h > pane.top + 40;
      if (above) top = a.top - GAP - h;
      el.style.top = `${Math.round(top - o.top)}px`;
      el.style.setProperty('--tail-y', `${Math.round(Math.max(10, Math.min(h - 24, a.top + 4 - top)))}px`);
      el.classList.toggle('above', above);
      el.classList.toggle('below', !beside);
      // (below: the tail points at the passage's end, or stays at the corner nearest to it)
      el.style.setProperty('--tail', `${Math.round(Math.max(14, Math.min(width - 28, z.left - 6 - (right - EDGE - width))))}px`);
    } else {
      let y = a.top + (a.bottom - a.top - MARK) / 2;
      while (taken.some(t => Math.abs(t - y) < MARK + 2)) y += MARK + 2;
      taken.push(y);
      el.style.width = '';
      el.style.left = `${Math.round(Math.min(start + 6, right - MARK - 4) - o.left)}px`;
      el.style.top = `${Math.round(y - o.top)}px`;
    }
  }
}

/** All bubbles of the window's documents; the shell mounts it once and gets questions through editorContext.askBubble. */
export function AskBubbles({ notify, onShowThread }: { notify: Notify; /** show the thread in the Agent panel */ onShowThread: (project: string, tid: string) => void }) {
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const layers = useRef(new Map<EditorView, HTMLElement>());
  const els = useRef(new Map<string, HTMLElement>());
  const now = useRef(bubbles); now.current = bubbles;

  /** `id` open and the others of its editor folded, or `id` folded (null: every one of the view) */
  const show = (view: EditorView, id: string | null) => {
    for (const b of now.current) if (b.view === view && !view.isDestroyed) { const m = askMark(view.state, b.id); if (m && m.open !== (b.id === id)) setAskMark(view, { ...m, open: b.id === id }); }
    setBubbles(list => list.map(b => (b.view === view ? { ...b, open: b.id === id } : b)));
  };
  const close = (b: Bubble) => { setBubbles(list => list.filter(x => x.id !== b.id)); removeAskMark(b.view, b.id); if (!b.view.isDestroyed) b.view.focus(); };

  useEffect(() => {
    editorContext.askBubble = r => {
      const id = 'ask-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      show(r.view, null);
      setAskMark(r.view, { id, from: r.from, to: r.to, open: true });
      const docId = viewDocId(r.view);
      setBubbles(list => [...list, { ...r, id, docId, project: viewProject(r.view) || projectOfDoc(docId), open: true }]);
    };
    return () => { editorContext.askBubble = undefined; };
  }, []);

  /** the layer in the document's scroller that holds a view's bubbles: they scroll with the text */
  const layerOf = (view: EditorView): HTMLElement | null => {
    let l = layers.current.get(view);
    const host = view.isDestroyed ? null : view.dom.closest<HTMLElement>('.editor-scroll');
    if (!host) return l ?? null;
    if (!l) { l = document.createElement('div'); l.className = 'ask-layer'; layers.current.set(view, l); }
    if (l.parentElement !== host) host.appendChild(l);
    return l;
  };

  const views = [...new Set(bubbles.map(b => b.view))];
  const placeAll = () => {
    if (now.current.some(b => b.view.isDestroyed)) { setBubbles(list => list.filter(b => !b.view.isDestroyed)); return; }
    for (const v of new Set(now.current.map(b => b.view))) { const l = layerOf(v); if (l) place(v, l, now.current.filter(b => b.view === v), els.current); }
  };
  useLayoutEffect(placeAll);
  useEffect(() => {
    for (const [v, l] of layers.current) if (!views.includes(v)) { if (l.parentElement) makeRoom(v, l.parentElement, false); l.remove(); layers.current.delete(v); }
    if (!views.length) return;
    let raf = 0;
    const later = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(placeAll); };
    const off = onAskUpdate(later);
    const ro = new ResizeObserver(later);
    for (const v of views) { ro.observe(v.dom); const s = v.dom.closest('.editor-scroll'); if (s) ro.observe(s); }
    for (const el of els.current.values()) ro.observe(el);   // (an answer makes its bubble taller)
    window.addEventListener('resize', later);
    return () => { off(); ro.disconnect(); window.removeEventListener('resize', later); cancelAnimationFrame(raf); };
  }, [bubbles]);

  return <>{bubbles.map(b => {
    const layer = layerOf(b.view);
    return layer && createPortal(
      <BubbleView key={b.id} b={b} notify={notify} at={el => { if (el) els.current.set(b.id, el); else els.current.delete(b.id); }}
        onOpen={() => show(b.view, b.id)} onFold={() => { show(b.view, null); if (!b.view.isDestroyed) b.view.focus(); }} onClose={() => close(b)}
        onShowThread={tid => { onShowThread(b.project, tid); close(b); }} />,
      layer);
  })}</>;
}

function BubbleView({ b, notify, at, onOpen, onFold, onClose, onShowThread }: {
  b: Bubble; notify: Notify; at: (el: HTMLElement | null) => void; onOpen: () => void; onFold: () => void; onClose: () => void; onShowThread: (tid: string) => void;
}) {
  const s = useAgentSession(b.project, notify, { remember: false, contextNow: () => passageContext(b) });
  const [text, setText] = useState('');
  const asked = useRef(false);
  const scroll = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  // the question goes as soon as the connection is known — or has been made, from here
  useEffect(() => { if (s.ready && !asked.current) { asked.current = true; s.send(b.question); } }, [s.ready]);
  useEffect(() => { const el = scroll.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [s.items, s.approvals, s.busyTurn, b.open]);
  useEffect(() => { if (b.open) input.current?.focus({ preventScroll: true }); }, [b.open, s.ready]);
  const send = () => { if (!text.trim() || s.busyTurn === 'pending') return; stick.current = true; s.send(text); setText(''); };
  const chosen = s.models.find(m => modelKey(m) === s.model);
  const name = (s.threadAt?.model && (s.models.find(m => providerOf(m) === s.threadAt!.provider && m.id === s.threadAt!.model)?.label ?? inlineModelLabel(`${s.threadAt.provider}:${s.threadAt.model}`) ?? s.threadAt.model)) || chosen?.label || 'Agent';
  const working = !!s.busyTurn;
  const signedOut = s.status && !s.status.authenticated;

  if (!b.open) return (
    <button ref={at} type="button" class={'ask-mark' + (working ? ' working' : '')} data-ask-mark title={`${b.question}\n${s.approvals.length ? 'The agent is asking you something' : working ? `${name} is working…` : 'Show the conversation'}`} onClick={onOpen}>
      {s.approvals.length ? '?' : '✦'}
    </button>
  );
  return (
    <div ref={at} class="ask-bubble" data-ask-bubble role="dialog" aria-label="Conversation with the agent about this passage"
      onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}
      onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); onFold(); } }}>
      <div class="ask-head">
        <span class="who" title={s.lentBy ? `On the key ${s.lentBy} shares with this project` : undefined}>✦ {name}{s.lentBy && <span class="lent"> · {s.lentBy}’s key</span>}</span>
        {s.sel && <button type="button" data-ask-panel title="Continue in the Agent panel" aria-label="Continue in the Agent panel" onClick={() => onShowThread(s.sel!)}>⇥</button>}
        <button type="button" data-ask-fold title="Fold to a mark beside the text (Esc)" aria-label="Fold" onClick={onFold}>–</button>
        <button type="button" data-ask-close title="Close — the conversation stays in the Agent panel" aria-label="Close" onClick={onClose}>✕</button>
      </div>
      <div class="ask-scroll" ref={scroll} onCopy={transcriptCopy}
        onScroll={() => { const el = scroll.current; if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}>
        {!s.items.length && <div class="agent-msg user">{b.question}</div>}
        {!s.items.length && !signedOut && !working && <div class="agent-item reasoning">{s.status ? 'Asking…' : 'Connecting…'}</div>}
        {s.status && !s.status.enabled && <div class="agent-item error">The agent is not enabled on this server.</div>}
        {signedOut && s.status!.enabled && (s.loginBox ? <div class="agent-signin">{s.loginBox}</div> : <div class="ask-connect">
          <p>Connect an AI of yours to get an answer. It is kept for your account, in all your projects.</p>
          <div class="agent-connects"><ConnectRows providers={missingProviders(s.status)} onConnect={s.connect} buttons /></div>
        </div>)}
        <Transcript s={s} project={b.project} notify={notify} />
      </div>
      {!signedOut && <div class="ask-compose">
        <textarea ref={input} rows={1} value={text} data-ask-input placeholder={working ? 'Add to it while it works…' : 'Follow up…'}
          onInput={e => { const t = e.target as HTMLTextAreaElement; setText(t.value); t.style.height = 'auto'; t.style.height = `${Math.min(120, t.scrollHeight + 2)}px`; }}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); (e.target as HTMLTextAreaElement).style.height = ''; } }} />
        {working && s.busyTurn !== 'pending' && !text.trim()
          ? <button type="button" class="small-btn" data-ask-stop onClick={s.stop}>Stop</button>
          : <button type="button" class="small-btn" data-ask-send disabled={!text.trim() || s.busyTurn === 'pending'} onClick={send}>Send</button>}
      </div>}
      {s.keyDialog && createPortal(s.keyDialog, document.body)}
    </div>
  );
}
