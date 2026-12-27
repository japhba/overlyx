/**
 * Questions to the built-in agent asked from the text: ⌘J's *Move to side conversation* (rewrite.ts) opens one as a
 * speech bubble in the margin beside its passage (app/AskBubble.tsx, in a shell that has the agent:
 * editorContext.askBubble). Here the passages: this plugin keeps where each bubble's is while the text
 * changes — by anyone — and tints the open one's. The conversation itself is an ordinary thread of the
 * Agent panel; nothing of it is in the document.
 */
import { Plugin, PluginKey, type EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import type { AgentTurnContext } from '../../api';

/** a bubble's passage; `from === to`: asked at the cursor */
export interface AskMark { id: string; from: number; to: number; open: boolean }
/** what a shell opens a bubble with: `context` holds what a formula's own selection was (a text passage is read from the document at each message) */
export interface AskRequest { view: EditorView; from: number; to: number; question: string; context?: Pick<AgentTurnContext, 'mathLatex'> }

type AskMeta = { set: AskMark } | { remove: string };
export const askKey = new PluginKey<AskMark[]>('ai-ask');

const listeners = new Set<() => void>();
/** `fn` after every update of an editor that has bubbles (they follow their passages); returns the unsubscribe */
export function onAskUpdate(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }

export function askPlugin(): Plugin<AskMark[]> {
  return new Plugin<AskMark[]>({
    key: askKey,
    state: {
      init: () => [],
      apply(tr, marks) {
        const meta = tr.getMeta(askKey) as AskMeta | undefined;
        if (!marks.length && !meta) return marks;
        let out = marks;
        if (tr.docChanged) out = out.map(m => {
          const from = tr.mapping.map(m.from, m.from === m.to ? -1 : 1), to = tr.mapping.map(m.to, -1);
          return { ...m, from, to: Math.max(from, to) };
        });
        if (meta && 'set' in meta) out = [...out.filter(m => m.id !== meta.set.id), meta.set];
        if (meta && 'remove' in meta) out = out.filter(m => m.id !== meta.remove);
        return out;
      },
    },
    props: {
      decorations(state) {
        const open = askKey.getState(state)?.filter(m => m.open && m.to > m.from) ?? [];
        return open.length ? DecorationSet.create(state.doc, open.map(m => Decoration.inline(m.from, m.to, { class: 'ask-passage' }))) : null;
      },
    },
    view: () => ({
      update(view, prev) {
        const now = askKey.getState(view.state) ?? [];
        if ((now.length || askKey.getState(prev)?.length) && (view.state.doc !== prev.doc || now !== askKey.getState(prev))) for (const fn of [...listeners]) fn();
      },
      destroy() { for (const fn of [...listeners]) fn(); },
    }),
  });
}

export const askMark = (state: EditorState, id: string): AskMark | undefined => askKey.getState(state)?.find(m => m.id === id);
export function setAskMark(view: EditorView, mark: AskMark): void { if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(askKey, { set: mark } satisfies AskMeta)); }
export function removeAskMark(view: EditorView, id: string): void { if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(askKey, { remove: id } satisfies AskMeta)); }
