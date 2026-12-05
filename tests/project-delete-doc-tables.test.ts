/**
 * A deleted project's rows go with it — every table keyed by a document (db.ts DOC_TABLES), not a list
 * of its own: the notices ("a change on disk won over your edits — kept in History") were left, and a
 * project made again under the same name showed them on its documents of the same paths for a week,
 * pointing at versions that were deleted.
 */
import { it, expect, vi } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = vi.hoisted(() => {
  const root = (process.env.TMPDIR ?? '/tmp') + '/overlyx-project-delete-doc-tables-test';
  process.env.OVERLYX_DATA_DIR = root + '/data';
  process.env.OVERLYX_PROJECTS_DIR = root + '/projects';
  return root;
});
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(join(ROOT, 'projects', 'u', 'p'), { recursive: true });

const { createUser } = await import('../packages/server/src/auth.ts');
const { recordNotice, unseenNotices, markNoticeSeen } = await import('../packages/server/src/docnotices.ts');
const { cleanupProjectData } = await import('../packages/server/src/export.ts');
const { db, DOC_TABLES } = await import('../packages/server/src/db.ts');

it('a deleted project leaves no rows under its documents, its notices included', () => {
  const ann = createUser('ann', 'Ann', null);
  recordNotice('u/p/a.tex', 7, 'disk', 2);
  recordNotice('u/p/b.tex', 8, 'disk', 1);
  recordNotice('u/other/a.tex', 9, 'disk', 1);
  markNoticeSeen(unseenNotices('u/p/b.tex', ann.id)[0].id, ann.id, 'u/p/b.tex');
  cleanupProjectData('u/p');
  expect(unseenNotices('u/p/a.tex', ann.id)).toEqual([]);
  for (const [t, c] of DOC_TABLES) expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE ${c} LIKE 'u/p/%'`).get()).toEqual({ n: 0 });
  expect(db.prepare('SELECT COUNT(*) AS n FROM doc_notices_seen').get()).toEqual({ n: 0 });
  expect(unseenNotices('u/other/a.tex', ann.id)).toHaveLength(1);   // another project's stay
});
