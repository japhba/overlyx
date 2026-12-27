/**
 * ⌘J / Ctrl+J, the AI chat at the selection (Tools ▸ AI assistance): a small box appears under it;
 * what is written there and the selected passage go to the server (ai.ts), where the model decides
 * what it is — a question, answered in the box, or an instruction, answered with the replacement as
 * LaTeX and as editor nodes. It goes on in the box, questions and changes mixed: each message is sent
 * with the ones before it, and a proposal stays on offer while questions about it are answered. The
 * conversation ends with the box. A proposal is previewed in place — the old
 * text struck through, the new content rendered after it (formulas included) — and applied only
 * on Accept (Enter); Esc rejects. Nothing reaches the document before that, so co-authors never
 * see a half-finished rewrite.
 *
 * *Move to side conversation* (a box to tick, off each time; ⌘J again ticks it), in a shell with the
 * built-in agent: the next message goes to the agent, with what was said here before it, and opens as
 * a speech bubble in the margin beside the passage (editorContext.askBubble, app/AskBubble.tsx) — a
 * conversation of the Agent panel, by an agent that reads the project. Where no model can answer in
 * the box it is ticked for good.
 *
 * Inside a formula the same panel rewrites the formula (or its selected part); the proposal is
 * rendered in the panel and replaces the formula on Accept.
 */
import { Plugin, PluginKey, TextSelection, NodeSelection, type Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import { Fragment, Slice } from 'prosemirror-model';
import { schema } from '@overlyx/core';
import { h, render } from 'preact';
import { api, type PMJSON } from '../../api';
import { RichText, transcriptCopy } from '../../app/agentText';
import { InlineModelPicker, inlineModelLabel, ownInlineAi } from '../../app/AgentModelPicker';
import { getPrefs, setPref } from '../../prefs';
import { editorContext, viewDocId, viewProject } from '../context';
import { usableModel } from './servermodel';
import { currentParagraph } from '../commands';
import { nodeText } from '../cliptext';
import { renderFragment, isInlineFragment } from './render';
import type { LyxMathField } from '../lyxmath/field';
import { renderStaticHtml } from '../lyxmath/field';

/** where a message can go: answered in the box, by the agent in a side conversation, or either */
type Where = { inline: boolean; side: boolean };
/** one message of the conversation and what came back */
interface Turn { instruction: string; tex?: string; answer?: string }
const AGENT_MODEL_KEY = 'ol.agent.model';
const readLocal = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const writeLocal = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

interface RewriteState { preview: { from: number; to: number; deco: DecorationSet } | null }
export const aiRewriteKey = new PluginKey<RewriteState>('ai-rewrite');

export function aiRewritePlugin(): Plugin<RewriteState> {
  return new Plugin<RewriteState>({
    key: aiRewriteKey,
    state: {
      init: () => ({ preview: null }),
      apply(tr: Transaction, st: RewriteState): RewriteState {
        const meta = tr.getMeta(aiRewriteKey);
        if (meta === 'clear') return { preview: null };
        if (meta && typeof meta === 'object') return { preview: meta as RewriteState['preview'] };
        if (st.preview && tr.docChanged) {
          // remote edits: the preview follows the text
          const from = tr.mapping.map(st.preview.from, 1), to = tr.mapping.map(st.preview.to, -1);
          return { preview: { from, to: Math.max(from, to), deco: st.preview.deco.map(tr.mapping, tr.doc) } };
        }
        return st;
      },
    },
    props: { decorations(state) { return aiRewriteKey.getState(state)?.preview?.deco ?? DecorationSet.empty; } },
  });
}

/* ------------------------------------------------------------------ the panel */

let panel: RewritePanel | null = null;
export function closeRewrite(): void { panel?.close(); }
export function rewriteOpen(): boolean { return !!panel; }

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
export const REWRITE_KEY = isMac ? '⌘J' : 'Ctrl+J';

type Target =
  | { kind: 'text'; view: EditorView; from: number; to: number; content: PMJSON[]; layout: string; before: string; after: string }
  | { kind: 'math'; field: LyxMathField; view: EditorView | null; latex: string; display: boolean; selection?: string; wrap: (tex: string) => string }
  /** raw LaTeX selected in the source pane: the reply is raw source, spliced back on Accept */
  | { kind: 'source'; docId: string; host: HTMLElement; textarea: HTMLTextAreaElement; from: number; to: number; onAccept: (tex: string, from: number, to: number) => void };

class RewritePanel {
  dom: HTMLDivElement;
  private input: HTMLTextAreaElement;
  private status: HTMLDivElement;
  private preview: HTMLDivElement;
  private actions: HTMLDivElement;
  private ctrl: AbortController | null = null;
  private result: { tex: string; nodes: PMJSON[] } | null = null;
  /** the conversation so far */
  private turns: Turn[] = [];
  /** the message being answered */
  private asking: string | null = null;
  private log!: HTMLElement;
  private host: HTMLElement;
  /** where the model picker (preact) is rendered */
  private picker!: HTMLElement;

  /** the next message goes to a side conversation */
  private side: boolean;

  constructor(private target: Target, anchor: DOMRect, private where: Where = { inline: true, side: false }) {
    this.side = !where.inline;
    const view = target.kind === 'source' ? null : target.view;
    this.host = target.kind === 'source' ? target.host : (view?.dom.closest('.editor-scroll') as HTMLElement | null) ?? document.body;
    this.dom = document.createElement('div');
    this.dom.className = 'ai-panel';
    this.dom.dataset.aiPanel = target.kind;
    this.dom.innerHTML = `
      <div class="ai-log" hidden></div>
      <div class="ai-preview" hidden></div>
      <div class="ai-actions" hidden>
        <button type="button" class="btn primary ai-accept" data-ai-accept>Accept <kbd>⏎</kbd></button>
        <button type="button" class="btn ai-reject" data-ai-reject>Reject <kbd>Esc</kbd></button>
        <button type="button" class="btn ai-retry" data-ai-retry title="Ask again, e.g. with a refined instruction">Try again</button>
        <button type="button" class="btn ai-copy" data-ai-copy title="Copy the proposal's LaTeX to the clipboard">Copy</button>
      </div>
      <div class="ai-row">
        <span class="ai-model"></span>
        <textarea class="ai-input" rows="1"></textarea>
        <button type="button" class="ai-close" title="Close (Esc)">✕</button>
      </div>
      <div class="ai-status"></div>
      ${where.side ? `<label class="ai-side" title="${where.inline ? `Your next message goes to the agent, with this conversation: it opens beside the text and is kept in the Agent panel (${REWRITE_KEY})` : 'No model is connected for answers in this box: the agent answers beside the text'}"><input type="checkbox" data-ai-side ${where.inline ? '' : 'checked disabled'}> Move to side conversation</label>` : ''}`;
    this.input = this.dom.querySelector('.ai-input')!;
    // the model for this rewrite (kept in the prefs): the Agent panel's picker — the server's own
    // models first (each with its AA intelligence index and measured response time), then the
    // account's providers (app/AgentModelPicker.tsx)
    this.picker = this.dom.querySelector('.ai-model') as HTMLElement;
    const project = target.kind === 'source' ? '' : (view && viewProject(view)) || editorContext.project || '';
    const pick = () => render(this.side
      ? h(InlineModelPicker, { key: 'ask', agent: project, server: null, value: readLocal(AGENT_MODEL_KEY) ?? '', placement: 'down', onChange: (k: string) => { writeLocal(AGENT_MODEL_KEY, k); pick(); } })
      : h(InlineModelPicker, { key: 'rewrite', server: editorContext.ai ?? null, value: usableModel(getPrefs().aiModel, editorContext.ai).model ?? '', placement: 'down', onChange: (k: string) => { setPref('aiModel', k); pick(); } }), this.picker);
    this.pick = pick;
    this.status = this.dom.querySelector('.ai-status')!;
    this.preview = this.dom.querySelector('.ai-preview')!;
    this.actions = this.dom.querySelector('.ai-actions')!;
    this.log = this.dom.querySelector('.ai-log')!;
    this.log.addEventListener('copy', transcriptCopy);
    this.dom.querySelector('[data-ai-side]')?.addEventListener('change', ev => this.setSide((ev.target as HTMLInputElement).checked));
    this.dom.querySelector('.ai-close')!.addEventListener('click', () => this.close());
    this.dom.querySelector('[data-ai-accept]')!.addEventListener('click', () => this.accept());
    this.dom.querySelector('[data-ai-reject]')!.addEventListener('click', () => this.close());
    this.dom.querySelector('[data-ai-retry]')!.addEventListener('click', () => {
      // the message that led to the proposal is taken back, into the box
      const i = this.lastProposal();
      if (i >= 0) this.input.value = this.turns.splice(i)[0].instruction;
      this.clearPreview(); this.drawLog(); this.showMode(); this.input.focus(); this.input.select();
    });
    this.dom.querySelector('[data-ai-copy]')!.addEventListener('click', () => {
      const r = this.result;
      if (!r) return;
      navigator.clipboard.writeText(r.tex)
        .then(() => this.setStatus('LaTeX copied to the clipboard.'))
        .catch(() => this.setStatus('Could not write to the clipboard.', 'error'));
    });
    // keys stay in the panel (the editor's own bindings must not fire); Enter asks / accepts, Esc rejects
    this.dom.addEventListener('keydown', ev => {
      ev.stopPropagation();
      if (this.where.side && this.where.inline && (isMac ? ev.metaKey : ev.ctrlKey) && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === 'j') { ev.preventDefault(); this.setSide(!this.side); return; }
      if (ev.key === 'Escape') { ev.preventDefault(); this.close(); return; }
      if (ev.key === 'Enter' && !ev.shiftKey) {
        if ((ev.target as HTMLElement).tagName === 'SELECT' || (ev.target as HTMLElement).closest('.agent-mp')) return;   // Enter in the model picker picks, it does not ask
        if ((ev.target as HTMLElement).closest('button, .ai-side')) return;   // (the focused button's own Enter)
        ev.preventDefault();
        // a proposal is on show: Enter with an empty box accepts it, typed text is a follow-up
        if (this.result && !this.input.value.trim()) this.accept();
        else void this.ask();
      }
    });
    // keep the keyboard in the prompt when panel chrome is clicked — but the model <select>
    // needs its native mousedown (or its dropdown never opens), and a press in the preview
    // starts a text selection (so the proposal can be copied)
    this.dom.addEventListener('mousedown', ev => {
      const el = ev.target as HTMLElement;
      const t = el.tagName;
      if (t === 'TEXTAREA' || t === 'SELECT' || t === 'OPTION' || el.closest('.ai-preview, .ai-log, .ai-side')) return;
      ev.preventDefault();
    });
    this.input.addEventListener('input', () => { this.input.style.height = 'auto'; this.input.style.height = Math.min(120, this.input.scrollHeight) + 'px'; });
    this.host.appendChild(this.dom);
    this.place(anchor);
    this.showMode();
    // the keyboard goes to the prompt at once (a key typed right after ⌘J must not land in the editor)
    this.input.focus();
    requestAnimationFrame(() => { if (document.activeElement !== this.input && this.dom.isConnected) this.input.focus(); });
    // the passage is tracked in the plugin state from now on, so that it follows edits made meanwhile
    if (target.kind === 'text') target.view.dispatch(target.view.state.tr.setMeta(aiRewriteKey, { from: target.from, to: target.to, deco: DecorationSet.empty }));
  }
  /** draws the picker of the models that answer (the box's, or the agent's) */
  private pick: () => void = () => undefined;

  private setSide(on: boolean) {
    if (!this.where.side || !this.where.inline) return;
    this.side = on;
    this.dom.querySelector<HTMLInputElement>('[data-ai-side]')!.checked = on;
    this.showMode();
    this.input.focus();
  }

  /** the box's words for where the next message goes, and what it may be */
  private showMode() {
    const t = this.target, what = t.kind === 'math' ? 'the formula' : t.from === t.to ? '' : 'the selection';
    this.input.placeholder = this.side ? (this.turns.length ? 'Go on beside the text…' : `Ask the agent about ${what || 'this place'}…`)
      : this.result ? 'Follow up — or Enter to accept…' : this.turns.length ? 'Follow up…' : what ? 'Ask, or say what to change…' : 'Ask, or say what to write…';
    this.picker.title = this.side ? 'The agent’s model (the Agent panel’s choice)' : 'The model that answers here (kept)';
    this.pick();
    if (this.asking !== null) return;
    this.setStatus(this.side ? (this.turns.length ? 'Your next message opens beside the text, with this conversation, and is kept in the Agent panel.' : 'The answer opens beside the text and is kept in the Agent panel.')
      : this.turns.length ? '' : 'A question is answered here; a change is shown in the text for you to accept.');
  }

  private lastProposal(): number { return this.turns.map(t => t.tex !== undefined).lastIndexOf(true); }

  /** the conversation above the box: messages, answers, and a word where a proposal was made (the last one is in the text) */
  private drawLog() {
    const last = this.lastProposal();
    const bits = this.turns.flatMap((t, i) => [
      h('div', { key: 'q' + i, class: 'agent-msg user' }, t.instruction),
      t.answer !== undefined ? h('div', { key: 'a' + i, class: 'agent-msg assistant', 'data-ai-answer': '' }, h(RichText, { text: t.answer }))
        : h('div', { key: 'p' + i, class: 'ai-proposed' }, i === last && this.result ? 'Proposed a change' : 'Proposed a change (replaced)'),
    ]);
    if (this.asking !== null) bits.push(h('div', { key: 'now', class: 'agent-msg user' }, this.asking));
    // a first change needs no log: the proposal in the text says it all
    const show = this.turns.some(t => t.answer !== undefined) || this.turns.length + (this.asking !== null ? 1 : 0) > 1;
    this.log.hidden = !show;
    render(show ? bits : null, this.log);
    this.log.scrollTop = this.log.scrollHeight;
    const q = this.log.querySelectorAll<HTMLElement>('.agent-msg.user');
    // a long answer is read from its question on
    if (this.asking === null && q.length) this.log.scrollTop = Math.min(this.log.scrollTop, q[q.length - 1].offsetTop - 4);
  }

  /** the box grew: keep its input line in sight */
  private keepInSight() { requestAnimationFrame(() => { if (this.dom.isConnected) this.dom.scrollIntoView({ block: 'nearest' }); }); }

  /** the side conversation: the question goes, after what was said here, to a speech bubble beside the passage (where it is by now) */
  private askAgent(question: string) {
    const t = this.target, open = editorContext.askBubble;
    if (t.kind === 'source' || !t.view || !open) return;
    const view = t.view;
    let from: number, to: number, context: { mathLatex: string } | undefined;
    if (t.kind === 'math') {
      try { from = view.posAtDOM(t.field.dom, 0); } catch { from = view.state.selection.from; }
      to = from;
      context = { mathLatex: t.selection ?? t.latex };
    } else {
      const now = aiRewriteKey.getState(view.state)?.preview;
      from = now?.from ?? t.from; to = now?.to ?? t.to;
    }
    const said = this.turns.map(x => `**Me:** ${x.instruction}\n\n**You:** ${x.answer ?? `(a proposed replacement, not applied)\n\`\`\`latex\n${x.tex}\n\`\`\``}`).join('\n\n');
    this.close();
    open({ view, from, to, question: said ? `${question}\n\n---\n\nWhat we said about it before:\n\n${said}` : question, context });
  }

  private place(anchor: DOMRect) {
    const hr = this.host.getBoundingClientRect();
    const scrollTop = this.host === document.body ? window.scrollY : this.host.scrollTop;
    const scrollLeft = this.host === document.body ? window.scrollX : this.host.scrollLeft;
    const width = Math.min(460, hr.width - 16);
    let left = anchor.left - hr.left + scrollLeft;
    left = Math.max(8 + scrollLeft, Math.min(left, hr.width - width - 8 + scrollLeft));
    this.dom.style.width = width + 'px';
    this.dom.style.left = left + 'px';
    this.dom.style.top = anchor.bottom - hr.top + scrollTop + 6 + 'px';
  }

  private setStatus(text: string, kind: '' | 'busy' | 'error' = '') { this.status.textContent = text; this.status.className = 'ai-status' + (kind ? ' ' + kind : ''); }

  private clearPreview() {
    this.result = null;
    this.actions.hidden = true;
    this.preview.hidden = true; this.preview.replaceChildren();
    // keep tracking the passage, drop the decorations
    if (this.target.kind === 'text') { const v = this.target.view; const p = aiRewriteKey.getState(v.state)?.preview; if (p) v.dispatch(v.state.tr.setMeta(aiRewriteKey, { from: p.from, to: p.to, deco: DecorationSet.empty })); }
  }

  async ask() {
    let instruction = this.input.value.trim();
    if (!instruction) { this.input.focus(); return; }
    // written while the last message is being answered: both are answered together
    if (this.asking !== null) instruction = `${this.asking}\n${instruction}`;
    if (this.side) { this.askAgent(instruction); return; }
    this.ctrl?.abort();
    // (a proposal on show stays there, and can be accepted, until another replaces it)
    this.asking = instruction;
    this.input.value = ''; this.input.style.height = 'auto';
    this.drawLog(); this.showMode(); this.keepInSight();
    const ac = this.ctrl = new AbortController();
    // the busy status names the model and counts the seconds (a thinking model can take 10 s+)
    const model = usableModel(getPrefs().aiModel, editorContext.ai).model;
    const modelId = model || editorContext.ai?.model || '';
    const label = inlineModelLabel(modelId) ?? editorContext.ai?.models.find(m => m.id === modelId)?.label ?? (modelId.replace(/^\w+:/, '') || 'the model');
    const t0 = Date.now();
    this.setStatus(`Asking ${label}…`, 'busy');
    const tick = window.setInterval(() => { if (this.ctrl === ac) this.setStatus(`Asking ${label}… ${Math.round((Date.now() - t0) / 1000)} s`, 'busy'); }, 1000);
    const t = this.target;
    const docId = t.kind === 'text' ? viewDocId(t.view) : t.kind === 'source' ? t.docId : (t.view ? viewDocId(t.view) : editorContext.docId ?? '');
    try {
      const history = this.turns.length ? this.turns.slice(-8) : undefined;
      const r = t.kind === 'text'
        ? await api.aiRewrite(docId, { instruction, content: t.content, layout: t.layout, before: t.before, after: t.after, model, history }, ac.signal)
        : t.kind === 'source'
          ? await api.aiRewrite(docId, { instruction, content: [], model, history, source: { text: t.textarea.value.slice(t.from, t.to), before: t.textarea.value.slice(Math.max(0, t.from - 600), t.from), after: t.textarea.value.slice(t.to, t.to + 600) } }, ac.signal)
          : await api.aiRewrite(docId, { instruction, content: [], model, history, math: { latex: t.latex, display: t.display, selection: t.selection } }, ac.signal);
      if (ac.signal.aborted) return;
      this.asking = null;
      if (r.answer !== undefined) {
        this.turns.push({ instruction, answer: r.answer || '(no answer)' });
        this.drawLog(); this.showMode(); this.keepInSight();
        return;
      }
      this.setStatus('');
      if (this.showResult(r)) { this.turns.push({ instruction, tex: r.tex }); this.drawLog(); this.armFollowUp(); }
      else { this.drawLog(); if (!this.input.value) this.input.value = instruction; }
    } catch (e) {
      if (ac.signal.aborted) return;
      // the message is back in the box, to be sent again
      this.asking = null; this.drawLog();
      if (!this.input.value) this.input.value = instruction;
      this.setStatus((e as Error).message || 'The request failed.', 'error');
    } finally { clearInterval(tick); if (this.ctrl === ac) this.ctrl = null; }
  }

  /** After a proposal: the box invites a follow-up; Enter alone accepts. */
  private armFollowUp() {
    this.input.placeholder = 'Follow up — or Enter to accept…';
    this.actions.hidden = false;
    if (this.target.kind !== 'text') this.keepInSight();
  }

  /** show a proposal; false: there is nothing to show (the status says so) */
  private showResult(r: { tex: string; nodes: PMJSON[] }): boolean {
    const t = this.target;
    if (t.kind === 'source') {
      if (!r.tex.trim()) { this.setStatus('The model returned nothing — try a different instruction.', 'error'); return false; }
      this.result = r;
      this.preview.hidden = false;
      this.preview.replaceChildren(Object.assign(document.createElement('pre'), { className: 'ai-src', textContent: r.tex }));
      this.setStatus(t.from === t.to ? 'Proposed source for the cursor:' : 'Proposed replacement for the selected source:');
      return true;
    }
    if (t.kind === 'math') {
      if (!r.tex.trim()) { this.setStatus('The model returned nothing for this formula — try a different instruction.', 'error'); return false; }
      this.result = r;
      this.preview.hidden = false;
      this.preview.innerHTML = renderStaticHtml(t.display ? t.wrap(r.tex) : '$' + r.tex + '$', t.display, t.field.macros);
      this.preview.title = r.tex;
      this.setStatus(t.selection !== undefined ? 'Proposed replacement for the selected part:' : 'Proposed formula:');
      return true;
    }
    let frag: Fragment;
    try { frag = Fragment.fromJSON(schema, r.nodes); } catch { this.setStatus('The reply could not be shown as document content.', 'error'); return false; }
    if (!frag.size) { this.setStatus('The model returned nothing to insert.', 'error'); return false; }
    this.result = r;
    const { view } = t;
    const tracked = aiRewriteKey.getState(view.state)?.preview;
    const from = tracked?.from ?? t.from, to = tracked?.to ?? t.to;
    const decos: Decoration[] = [];
    if (to > from) decos.push(Decoration.inline(from, to, { class: 'ai-old' }));
    decos.push(Decoration.widget(to, (v) => {
      const span = document.createElement('span');
      span.className = 'ai-new' + (isInlineFragment(frag) ? '' : ' block');
      span.contentEditable = 'false';
      span.appendChild(renderFragment(v, frag, to));
      return span;
    }, { side: 1, key: 'ai-new:' + to + ':' + r.tex, ignoreSelection: true }));   // a fresh key: the widget of an earlier proposal at the same place must not be reused
    view.dispatch(view.state.tr.setMeta(aiRewriteKey, { from, to, deco: DecorationSet.create(view.state.doc, decos) }));
    this.setStatus(to > from ? 'Proposed change shown in the text — Enter accepts, Esc rejects, or type a follow-up.' : 'Proposed text shown at the cursor — Enter accepts, Esc rejects, or type a follow-up.');
    // the panel moves below the proposal so that it never covers it
    requestAnimationFrame(() => { const el = view.dom.querySelector('.ai-new') as HTMLElement | null; if (el && this.dom.isConnected) { this.place(el.getBoundingClientRect()); this.keepInSight(); } });
    return true;
  }

  accept() {
    const r = this.result;
    if (!r) { void this.ask(); return; }
    const t = this.target;
    if (t.kind === 'source') {
      t.onAccept(r.tex, t.from, t.to);
      this.close();
      return;
    }
    if (t.kind === 'math') {
      const f = t.field;
      f.focus();
      if (t.selection !== undefined) f.execute('replace', r.tex);
      else f.execute('replaceFormula', t.wrap(r.tex));
      this.close();
      return;
    }
    const { view } = t;
    const st = aiRewriteKey.getState(view.state)?.preview;
    const from = st?.from ?? t.from, to = st?.to ?? t.to;
    const frag = Fragment.fromJSON(schema, r.nodes);
    let tr = view.state.tr;
    if (isInlineFragment(frag)) tr = tr.replaceWith(from, to, frag);
    else if (frag.childCount === 1 && from === to) tr = tr.replaceWith(from, to, frag.firstChild!.content);
    else tr = tr.replaceRange(from, to, new Slice(frag, 1, 1));
    const end = tr.mapping.map(to, 1);
    try { tr = tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(end, tr.doc.content.size)), -1)); } catch { /* keep */ }
    tr = tr.setMeta(aiRewriteKey, 'clear').scrollIntoView();
    this.close(false);
    view.dispatch(tr);
    view.focus();
  }

  close(clear = true) {
    this.ctrl?.abort();
    if (clear && this.target.kind === 'text') { const v = this.target.view; if (aiRewriteKey.getState(v.state)?.preview) v.dispatch(v.state.tr.setMeta(aiRewriteKey, 'clear')); }
    render(null, this.picker);
    render(null, this.log);
    this.dom.remove();
    if (panel === this) panel = null;
    if (this.target.kind === 'text') this.target.view.focus(); else if (this.target.kind === 'math') this.target.field.focus(); else this.target.textarea.focus();
  }
}

function escapeAttr(s: string): string { return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }

/** True when ⌘J opens the box: it is switched on and there is an AI to ask (VS Code's local editor has none: the key stays VS Code's), or the shell's agent can be asked. */
export function rewriteEnabled(): boolean { return (getPrefs().aiRewrite && editorContext.ai?.available !== false) || !!editorContext.askBubble; }

/** The menus' name for the box. */
export function aiPromptLabel(hasSel: boolean, formula = false): string {
  return formula && !hasSel ? 'Ask about or rewrite formula…' : hasSel ? 'Ask or rewrite with AI…' : 'Ask or write with AI…';
}

/** Where messages can go here; `inline`: a model can answer in the box. */
const whereNow = (inline: boolean): Where => ({ inline, side: !!editorContext.askBubble });

function notConfigured(): void {
  editorContext.notify?.(editorContext.ai?.guest ? 'Sign in to use AI assistance — it is not open to guests' : 'AI assistance is not configured on this server (no OPENROUTER_API_KEY) — see Tools ▸ AI', 'error');
}

/** Open the rewrite prompt for the editor's selection (a selected formula node counts as math). */
export function openRewrite(view: EditorView): boolean {
  // without the server's own key, the account's providers (the model menu's) can still rewrite
  if (!editorContext.ai?.available) { void ownInlineAi().then(own => (own || editorContext.askBubble ? openRewriteOwn(view, own) : notConfigured())); return true; }
  return openRewriteOwn(view, true);
}

function openRewriteOwn(view: EditorView, inline: boolean): boolean {
  closeRewrite();
  // a cursor moved by the browser a moment ago (End, a click) may not be in the state yet
  try { (view as any).domObserver?.flush(); } catch { /* ignore */ }
  const sel = view.state.selection;
  if (sel instanceof NodeSelection && (sel.node.type.name === 'math_inline' || sel.node.type.name === 'math_display')) {
    const nv = (view.nodeDOM(sel.from) as any)?.pmViewDesc?.spec as { ensureField?: () => LyxMathField } | undefined;
    const f = nv?.ensureField?.();
    if (f) { openRewriteMath(f, view); return true; }
  }
  const content = sel.content().toJSON()?.content ?? [];
  const layout = String(currentParagraph(view.state)?.node.attrs.layout ?? 'Standard');
  // where the cursor is, for an empty selection: the paragraph's text around it
  const $c = sel.$from, par = $c.parent;
  const before = par.isTextblock ? nodeText(par.cut(0, $c.parentOffset)) : '', after = par.isTextblock ? nodeText(par.cut(sel.$to.parentOffset)) : '';
  const c = view.coordsAtPos(sel.to);
  const start = view.coordsAtPos(sel.from);
  const anchor = new DOMRect(Math.min(start.left, c.left), c.top, Math.abs(c.left - start.left), c.bottom - c.top);
  panel = new RewritePanel({ kind: 'text', view, from: sel.from, to: sel.to, content, layout, before, after }, anchor, whereNow(inline));
  return true;
}

/** Open the rewrite prompt over the source pane's selection (Ctrl/⌘+K in the source view). */
export function openSourceRewrite(t: { docId: string; host: HTMLElement; textarea: HTMLTextAreaElement; anchor: DOMRect; onAccept: (tex: string, from: number, to: number) => void }): void {
  if (!editorContext.ai?.available) { notConfigured(); return; }
  if (!rewriteEnabled()) { editorContext.notify?.('Ask or rewrite with AI is off — switch it on under Tools ▸ AI assistance', 'error'); return; }
  closeRewrite();
  panel = new RewritePanel({ kind: 'source', docId: t.docId, host: t.host, textarea: t.textarea, from: t.textarea.selectionStart, to: t.textarea.selectionEnd, onAccept: t.onAccept }, t.anchor);
}

/** Open the rewrite prompt for a formula being edited (⌘J inside the field, or its context menu). */
export function openRewriteMath(field: LyxMathField, view: EditorView | null = editorContext.activeView ?? null): void {
  if (editorContext.ai?.available) openRewriteMathOwn(field, view, true);
  else void ownInlineAi().then(own => (own || (view && editorContext.askBubble) ? openRewriteMathOwn(field, view, own) : notConfigured()));
}

function openRewriteMathOwn(field: LyxMathField, view: EditorView | null, inline: boolean): void {
  closeRewrite();
  // the writer surrounds display formulas with newlines; the form is judged on the trimmed source
  const full = field.latex.trim();
  const c = field.cursor;
  const selection = c.selection ? c.grabSelection() : undefined;
  // how a bare formula body is wrapped back into this formula's form ($…$, \[…\], \begin{env}…)
  let wrap: (tex: string) => string;
  let latex = full;
  const env = /^\\begin\{([^}]+)\}/.exec(full);
  if (env) wrap = tex => (/^\\begin\{/.test(tex) ? tex : `\\begin{${env[1]}}\n${tex}\n\\end{${env[1]}}`);
  else if (full.startsWith('\\[')) wrap = tex => (/^\\begin\{|^\\\[/.test(tex) ? tex : `\\[\n${tex}\n\\]`);
  else { latex = full.replace(/^\$|\$$/g, ''); wrap = tex => '$' + tex.replace(/^\$+|\$+$/g, '') + '$'; }
  panel = new RewritePanel({ kind: 'math', field, view, latex, display: field.display, selection, wrap }, field.dom.getBoundingClientRect(), view ? whereNow(inline) : { inline, side: false });
}
