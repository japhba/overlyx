/**
 * The per-account limit of the cite dialog's literature search (bibsearch.ts searchRefusal, used by
 * GET /api/bib/search): a person typing never meets it — the dialog searches 450 ms after the last
 * key — while a script spending the paid search is stopped at 120 a minute and 1500 a day.
 */
import { describe, it, expect } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const ROOT = join(process.env.OVERLYX_SCRATCH ?? tmpdir(), 'overlyx-bib-search-limit-test');
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(join(ROOT, 'data'), { recursive: true });
process.env.OVERLYX_DATA_DIR = join(ROOT, 'data');
process.env.OVERLYX_PROJECTS_DIR = join(ROOT, 'projects');
const { searchRefusal, SEARCHES_PER_MINUTE, SEARCHES_PER_DAY } = await import('../packages/server/src/bibsearch.ts');

describe('literature searches per account', () => {
  it('typing — a search as often as the dialog makes one (450 ms after a key), pauses between words — is never refused', () => {
    let t = 1e12;
    for (let i = 0; i < 400; i++) { expect(searchRefusal(1, t)).toBeNull(); t += 450 + (i % 7 === 6 ? 2000 : 30); }
  });

  it('121 searches within a minute: the last is refused, in words; another account is not affected; a minute later it goes on', () => {
    const t = 2e12;
    for (let i = 0; i < SEARCHES_PER_MINUTE; i++) expect(searchRefusal(2, t + i)).toBeNull();
    expect(searchRefusal(2, t + 200)).toMatch(/one minute — wait a moment/);
    expect(searchRefusal(3, t + 200)).toBeNull();
    expect(searchRefusal(2, t + 60_001)).toBeNull();
  });

  it('1500 in a day, then the day\'s refusal until searches leave the 24 hours', () => {
    const t = 3e12;
    for (let i = 0; i < SEARCHES_PER_DAY; i++) expect(searchRefusal(4, t + i * 1000)).toBeNull();
    expect(searchRefusal(4, t + SEARCHES_PER_DAY * 1000)).toMatch(/1,500 times in the last 24 hours/);
    expect(searchRefusal(4, t + 86_400_000 + 5000)).toBeNull();
  });
});
