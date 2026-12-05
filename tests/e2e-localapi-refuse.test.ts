/**
 * The app's requests about an end-to-end encrypted project are answered in the browser or refused
 * there (client e2e/localapi.ts routeLocal) — never sent: the server must not receive its content.
 * A document's action the browser's list does not name (one added to the server later) used to go to
 * the server, body and all; now it is refused like any other request it cannot answer.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../packages/client/src/e2e/project', () => ({
  isE2eProject: (p: string) => p === 'jan/secret',
  isE2eDocId: (id: string) => id.startsWith('jan/secret/'),
  openE2eProject: async () => { throw Object.assign(new Error('opened'), { status: 499 }); },
  markE2eProject: () => {}, noteProjects: () => {}, e2eUser: () => ({ id: 1 }), isHtmlDoc: () => false, tex: {},
}));
vi.mock('../packages/client/src/e2e/keys', () => ({ forgetProjectKey: async () => {}, KeyMissing: class extends Error {} }));

const { routeLocal } = await import('../packages/client/src/e2e/localapi');

describe('requests about an encrypted project', () => {
  it('refuses a document action it does not know, whichever way the id is written', async () => {
    for (const path of ['/api/docs/jan%2Fsecret%2Fmain.tex/some-new-action', '/api/docs/jan/secret/main.tex/some-new-action', '/api/docs/jan%2Fsecret%2Fmain.tex/versions/3/part']) {
      const r = routeLocal('POST', path, { content: 'the text' }, undefined);
      expect(r, path).toBeInstanceOf(Promise);
      await expect(r).rejects.toMatchObject({ status: 403, data: { code: 'e2e' } });
    }
  });

  it('answers the actions it knows in the browser, and leaves other projects to the server', async () => {
    await expect(routeLocal('GET', '/api/docs/jan%2Fsecret%2Fmain.tex/meta', undefined, undefined)).rejects.toMatchObject({ message: 'opened' });
    expect(routeLocal('POST', '/api/docs/jan%2Fpaper%2Fmain.tex/some-new-action', {}, undefined)).toBeUndefined();
    expect(routeLocal('POST', '/api/docs/jan/paper/main.tex/some-new-action', {}, undefined)).toBeUndefined();
  });
});
