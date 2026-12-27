/** The ⌘J chat's two kinds of reply (server ai.ts): an answer in the box, or a replacement; and the conversation sent along. */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
process.env.OVERLYX_DATA_DIR = mkdtempSync(join(tmpdir(), 'overlyx-inline-chat-'));
const { answerOf, historySection } = await import('../packages/server/src/ai.ts');

describe('the inline chat', () => {
  it('tells an answer from a replacement by its first line', () => {
    expect(answerOf('⟦ANSWER⟧\nBecause $x>0$.')).toBe('Because $x>0$.');
    expect(answerOf(' ⟦answer⟧: Yes.\n⟦/ANSWER⟧')).toBe('Yes.');
    expect(answerOf('A shorter sentence.')).toBeNull();
    expect(answerOf('The marker ⟦ANSWER⟧ in the text.')).toBeNull();
  });
  it('sends questions and proposals in order; an instruction refines the last proposal, if there was one', () => {
    const s = historySection([{ instruction: 'why?', answer: 'because' }, { instruction: 'shorter', tex: 'Short.' }, { instruction: '' }]);
    expect(s.indexOf('Your answer 1\nbecause')).toBeGreaterThan(0);
    expect(s.indexOf('Your proposal 2 for this passage\nShort.')).toBeGreaterThan(s.indexOf('because'));
    expect(s).toContain('LAST proposal');
    expect(historySection([{ instruction: 'why?', answer: 'because' }])).not.toContain('LAST proposal');
    expect(historySection([])).toBe('');
  });
});
