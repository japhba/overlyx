/**
 * Whose picture a signed-in person may fetch (GET /api/users/:id/avatar, access.ts sharesProjectWith):
 * their own, and that of people they share a project with — its owner, its members, people with a
 * folder of it — so presence, comments, the share dialog and the project list keep their pictures,
 * while a stranger can no longer walk the account ids for everybody's Google picture. A visitor of a
 * public project is seen by its owner and members, not by every other visitor.
 */
import { describe, it, expect } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const ROOT = join(process.env.OVERLYX_SCRATCH ?? tmpdir(), 'overlyx-avatar-access-test');
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(join(ROOT, 'projects', 'ada', 'paper', 'talk'), { recursive: true });
mkdirSync(join(ROOT, 'projects', 'ada', 'open'), { recursive: true });
process.env.OVERLYX_DATA_DIR = join(ROOT, 'data');
process.env.OVERLYX_PROJECTS_DIR = join(ROOT, 'projects');

const access = await import('../packages/server/src/access.ts');
const { createUser, createGuest, toSessionUser } = await import('../packages/server/src/auth.ts');

const user = (name: string) => toSessionUser(createUser(name, name, 'pw'));
const ada = user('ada'), bob = user('bob'), cat = user('cat'), dan = user('dan'), eve = user('eve'), fay = user('fay');
access.registerProject('ada/paper', ada.id);
access.addMember('ada/paper', 'bob', 'edit', ada);
access.addFolderMember('ada/paper', 'talk', 'cat', 'view', ada);
access.registerProject('ada/open', ada.id);
access.setPublic('ada/open', true);
access.joinPublic('ada/open', dan);
access.joinPublic('ada/open', fay);
const sees = (a: typeof ada, b: typeof ada) => access.sharesProjectWith(a, b.id);

describe('whose picture one sees', () => {
  it('one\'s own, and the people of a project one shares: owner, members, folder people, both ways', () => {
    expect(sees(eve, eve)).toBe(true);
    for (const [a, b] of [[ada, bob], [bob, ada], [ada, cat], [cat, ada], [bob, cat], [cat, bob]]) expect(sees(a, b)).toBe(true);
  });

  it('not a stranger\'s — nor a stranger seeing anybody who shares nothing with them', () => {
    expect(sees(eve, bob)).toBe(false);
    expect(sees(eve, cat)).toBe(false);
    expect(sees(bob, eve)).toBe(false);
  });

  it('a public project: everybody sees its owner; its owner and members see its visitors, other visitors do not', () => {
    expect(sees(eve, ada)).toBe(true);    // the owner of a project anybody can open
    expect(sees(ada, dan)).toBe(true);
    expect(sees(fay, dan)).toBe(false);
    expect(sees(eve, dan)).toBe(false);
    expect(sees(bob, dan)).toBe(false);   // (a member of another of ada's projects)
  });

  it('a guest who came in through a link sees the project\'s people, and they see the guest', () => {
    const link = access.createLink('ada/paper', 'edit', ada);
    const guest = toSessionUser(createGuest('Visitor'));
    access.acceptLink(link.token, guest);
    expect(sees(guest, ada)).toBe(true);
    expect(sees(guest, bob)).toBe(true);
    expect(sees(ada, guest)).toBe(true);
    expect(sees(guest, eve)).toBe(false);
  });
});
