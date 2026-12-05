/**
 * The Agent panel's default for a new thread's "Reads" choice: this project only where others read the
 * project's threads (server access.ts agentThreadsShared — edit on the whole project by someone else:
 * the owner, an edit member or invited address or link guest, a live edit link), all one's projects
 * elsewhere; the last choice is remembered per kind of project (client app/agentscope.ts).
 */
import { describe, it, expect } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const ROOT = join(process.env.OVERLYX_SCRATCH ?? tmpdir(), 'overlyx-agent-scope-default-test');
rmSync(ROOT, { recursive: true, force: true });
for (const p of ['solo', 'viewed', 'team', 'invited', 'linked', 'viewlink', 'folderlink', 'open', 'folders']) mkdirSync(join(ROOT, 'projects', 'ada', p, 'talk'), { recursive: true });
process.env.OVERLYX_DATA_DIR = join(ROOT, 'data');
process.env.OVERLYX_PROJECTS_DIR = join(ROOT, 'projects');

const access = await import('../packages/server/src/access.ts');
const { createUser, toSessionUser } = await import('../packages/server/src/auth.ts');
const { newThreadScope, scopeKey } = await import('../packages/client/src/app/agentscope.ts');

const user = (name: string) => toSessionUser(createUser(name, name, 'pw'));
const ada = user('ada'), bob = user('bob'), cat = user('cat');
for (const p of ['solo', 'viewed', 'team', 'invited', 'linked', 'viewlink', 'folderlink', 'open', 'folders']) access.registerProject(`ada/${p}`, ada.id);
access.addMember('ada/viewed', 'bob', 'view', ada);
access.addMember('ada/team', 'bob', 'edit', ada);
access.addMember('ada/invited', 'someone@example.com', 'edit', ada);
access.createLink('ada/linked', 'edit', ada);
access.createLink('ada/viewlink', 'view', ada);
access.createLink('ada/folderlink', 'edit', ada, 'talk');
access.setPublic('ada/open', true);
access.joinPublic('ada/open', cat);
access.addFolderMember('ada/folders', 'talk', 'cat', 'edit', ada);
const shared = (p: string, u = ada) => access.agentThreadsShared(`ada/${p}`, u);

describe('a project counts as shared when someone else can read its Agent panel threads', () => {
  it('not for its owner alone, nor with people who cannot open the thread list', () => {
    expect(shared('solo')).toBe(false);
    expect(shared('viewed')).toBe(false);       // a view-only member
    expect(shared('viewlink')).toBe(false);     // a view link
    expect(shared('folderlink')).toBe(false);   // an edit link to a folder
    expect(shared('open')).toBe(false);         // public (view) and a visitor
    expect(shared('folders')).toBe(false);      // an edit share of a folder
  });
  it('with an edit member, an invited address or a live edit link — and for a member, by its owner', () => {
    expect(shared('team')).toBe(true);
    expect(shared('invited')).toBe(true);
    expect(shared('linked')).toBe(true);
    expect(shared('team', bob)).toBe(true);
    expect(shared('viewed', bob)).toBe(true);   // (for anybody but the owner, the owner is someone else who reads the threads)
  });
});

describe('a new thread\'s scope in the panel', () => {
  it('defaults per kind of project and keeps the last choice of each kind apart', () => {
    expect(newThreadScope(false, null)).toBe('all');
    expect(newThreadScope(true, null)).toBe('project');
    expect(newThreadScope(true, 'all')).toBe('all');
    expect(newThreadScope(false, 'project')).toBe('project');
    expect(newThreadScope(true, 'junk')).toBe('project');
    expect(scopeKey(false)).toBe('ol.agent.scope');   // (the key of before: a choice made so far stays the unshared projects')
    expect(scopeKey(true)).not.toBe(scopeKey(false));
  });
});
