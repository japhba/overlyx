/** Which model a provider's list starts from, and what the agent's stored choice stands for (server agentkeys.ts, client AgentModelPicker.tsx). */
// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { agentModel, defaultModel, effortOf, modelKey, storeAgentModel, storeEffort } from '../packages/client/src/app/AgentModelPicker';
import { latestGpt } from '../packages/server/src/agentkeys.ts';

const m = (provider: string, id: string, isDefault = false) => ({ id, label: id, description: '', efforts: ['low', 'medium', 'high'], defaultEffort: provider === 'anthropic' ? 'high' : 'medium', isDefault, provider }) as never as Parameters<typeof storeAgentModel>[0];
const now = [m('chatgpt', 'gpt-6', true), m('anthropic', 'claude-opus-5-6', true), m('anthropic', 'claude-opus-5-5')];
const lent = { enabled: true, authenticated: true, providers: { anthropic: { connected: true, sharedBy: 'Jan' } } } as never;
beforeEach(() => localStorage.clear());

describe('the agent’s model', () => {
  it('starts at Anthropic’s latest, at high effort; a key lent by someone else only where there is nothing of one’s own', () => {
    expect(modelKey(agentModel(now)!)).toBe('anthropic:claude-opus-5-6');
    expect(effortOf(agentModel(now))).toBe('high');
    expect(modelKey(defaultModel(now, lent)!)).toBe('chatgpt:gpt-6');
    expect(modelKey(defaultModel(now.slice(1), lent)!)).toBe('anthropic:claude-opus-5-6');
  });
  it('the latest, chosen, moves on; another model stays', () => {
    const later = [m('anthropic', 'claude-opus-6', true), ...now.slice(1).map(x => ({ ...x, isDefault: false }))];
    storeAgentModel(now[1]);
    expect(agentModel(later)!.id).toBe('claude-opus-6');
    storeAgentModel(now[2]);
    expect(agentModel(later)!.id).toBe('claude-opus-5-5');
    expect(agentModel(later.slice(0, 2))!.id).toBe('claude-opus-6');   // no longer offered
  });
  it('the old default, stored by name, becomes the latest — once', () => {
    localStorage.setItem('ol.agent.model', 'anthropic:claude-opus-5-5');
    expect(agentModel(now)!.id).toBe('claude-opus-5-6');
    storeAgentModel(now[2]);
    expect(agentModel(now)!.id).toBe('claude-opus-5-5');
  });
  it('the effort is kept per provider', () => {
    storeEffort(now[1], 'low');
    expect([effortOf(now[2]), effortOf(now[0])]).toEqual(['low', 'medium']);
  });
});

it('codex’s models: the newest full-size GPT', () => {
  const l = (...ids: string[]) => ids.map((id, i) => ({ id, isDefault: i === 0 }));
  expect(latestGpt(l('gpt-5.5', 'gpt-6', 'gpt-6-mini'))).toBe('gpt-6');
  expect(latestGpt(l('gpt-6-codex', 'gpt-6'))).toBe('gpt-6-codex');
  expect(latestGpt(l('stub-model', 'stub-mini'))).toBe('stub-model');
  expect(latestGpt([])).toBeNull();
});
