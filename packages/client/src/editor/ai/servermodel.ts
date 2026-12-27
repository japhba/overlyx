/**
 * A stored model choice of ⌘J (prefs aiModel) as it can be sent. On
 * the server's key the server runs only its own models (/ai/status `serverModels`) — any id for an
 * administrator (`anyModel`) — and refuses the rest (server ai.ts pickModel). A choice typed in
 * before that rule (Settings ▸ AI "Other model id…") is therefore sent as the server's default
 * instead, so ⌘J keeps working; `dropped` names it for Settings ▸ AI to say so.
 * Choices on the account's own providers (`openrouter:id`, `anthropic:id` …) go as they are.
 */
import type { AiStatus } from '../../api';

/**
 * The model autocomplete runs on (prefs aiCompletionModel): one on an API key of the account's own —
 * the server refuses its own key for it (server ai.ts completionRoute). Undefined: nothing is asked;
 * a choice from when the server paid (a bare OpenRouter id) counts as none.
 */
export function completionModel(stored: string): string | undefined {
  const v = stored.trim();
  return /^(openrouter|openai|anthropic):./.test(v) ? v : undefined;
}

export function usableModel(stored: string, ai: Pick<AiStatus, 'serverModels' | 'anyModel'> | null | undefined): { model: string | undefined; dropped: string | null } {
  const v = stored.trim();
  if (!v) return { model: undefined, dropped: null };
  // `provider:` before any slash (an OpenRouter id may carry a colon after it: `x/y:free`)
  const prefix = /^([a-z]+):/.exec(v)?.[1];
  if (prefix && prefix !== 'overlyx') return { model: v, dropped: null };
  const id = prefix ? v.slice(prefix.length + 1) : v;
  if (!ai?.serverModels || ai.anyModel || ai.serverModels.includes(id)) return { model: v, dropped: null };
  return { model: undefined, dropped: id };
}
