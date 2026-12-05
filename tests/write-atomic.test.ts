/**
 * Files the server writes into a project go through one atomic write (projectfiles.ts writeFileAtomic:
 * a temporary `<file>.overlyx-tmp` renamed into place). Six copies of it — project settings, an agent's
 * files, the text-file save, a citation added to a .bib, a LaTeX file made from a LyX one, an agent
 * workspace's files — left the temporary copy in the project when the write or the rename failed (a
 * full disk); the document save already removed it.
 */
import { it, expect, vi } from 'vitest';
import fs, { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = vi.hoisted(() => {
  const root = (process.env.TMPDIR ?? '/tmp') + '/overlyx-write-atomic-test';
  process.env.OVERLYX_DATA_DIR = root + '/data';
  process.env.OVERLYX_PROJECTS_DIR = root + '/projects';
  return root;
});
rmSync(ROOT, { recursive: true, force: true });
const dir = join(ROOT, 'projects', 'u', 'p');
mkdirSync(join(dir, '.overlyx'), { recursive: true });

const { writeProjectSettings } = await import('../packages/server/src/projectsettings.ts');

it('a project settings write that fails leaves the file as it was and no temporary copy', () => {
  const file = join(dir, '.overlyx', 'settings.json');
  writeFileSync(file, '{"spellcheck": true}\n');
  vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw Object.assign(new Error('ENOSPC: no space left on device, rename'), { code: 'ENOSPC' }); });
  expect(() => writeProjectSettings('u/p', { spellcheck: false })).toThrow(/ENOSPC/);
  expect(existsSync(file + '.overlyx-tmp')).toBe(false);
  expect(readFileSync(file, 'utf8')).toBe('{"spellcheck": true}\n');
  writeProjectSettings('u/p', { spellcheck: false });
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ spellcheck: false });
});
