/**
 * An address this account may not open: a project not shared with it, or one that does not exist (the
 * server answers both alike, so that nobody learns which projects exist). Said at the address itself,
 * in place of the editor — not as a notice on the start page that fades before it is read — with what
 * the person can do about it: who to ask (the owner's username is in the address), what to tell them
 * (their own username), a request to send ready to copy (OverLyX sends no mail), another account.
 */
import { useState } from 'preact/hooks';
import { docPathOf, projectOfDoc, splitProjectKey } from '@overlyx/core';
import type { User } from '../api';

/** the request a person sends to a project's owner, by whatever way the address reached them */
export function accessRequestText(project: string, user: Pick<User, 'username'>, address: string): string {
  const { name } = splitProjectKey(project);
  return `Could you share the project “${name}” with me on OverLyX? My username there is ${user.username} (Share ▸ add it under “Username or e-mail address”). The address: ${address}`;
}

export function NoAccess({ id, user, onHome, onSignIn, onSignOut }: {
  /** the address refused: a document, a file, or a project */
  id: string; user: User; onHome: () => void;
  /** a guest: sign in with an account, which may have access */
  onSignIn: () => void;
  /** another account: sign out first */
  onSignOut: () => void;
}) {
  const bare = id.replace(/^(raw|text|pdf):/, '');
  const project = projectOfDoc(bare);
  const { owner, name } = splitProjectKey(project);
  const file = docPathOf(bare);
  const [copied, setCopied] = useState(false);
  const address = location.href;
  const request = accessRequestText(project, user, address);
  const copy = async () => {
    try { await navigator.clipboard.writeText(request); } catch { document.querySelector<HTMLTextAreaElement>('[data-no-access-request]')?.select(); document.execCommand('copy'); }
    setCopied(true);
  };
  return (
    <div class="home no-access" data-no-access={project}>
      <h1>No access</h1>
      <div class="sub">
        {file ? <>“{file}” is in the project “{name}”{owner ? <> of <b>{owner}</b></> : null}. </> : <>The project “{name}”{owner ? <> of <b>{owner}</b></> : null}. </>}
        {user.guest
          ? <>You are here as a guest, through a link to another project — this one has not been shared with that link, or it does not exist.</>
          : <>Your account, <b>{user.name}</b> ({user.username}), cannot open it: it has not been shared with you, or it does not exist (any more).</>}
      </div>
      {user.guest ? (
        <>
          <p>If your account has access to it, sign in with that account.</p>
          <div class="home-actions">
            <button class="btn primary" data-no-access-signin onClick={onSignIn}>Sign in</button>
            <button class="btn" onClick={onHome}>Back</button>
          </div>
        </>
      ) : (
        <>
          <p>To get access, ask {owner ? <b>{owner}</b> : 'its owner'} to share it with you: in the project’s <i>Share</i> dialog they add your username, <b>{user.username}</b>. A share link from them opens it too. OverLyX does not pass requests on: send this one to them yourself — by e-mail or chat, wherever the address came from:</p>
          <textarea class="no-access-request" readOnly rows={3} data-no-access-request value={request} onFocus={e => (e.target as HTMLTextAreaElement).select()} />
          <div class="home-actions">
            <button class="btn primary" data-no-access-copy onClick={() => void copy()}>{copied ? 'Copied ✓' : 'Copy the request'}</button>
            <button class="btn" onClick={onHome}>Your projects</button>
            <button class="btn" data-no-access-switch title="Sign out, then sign in with the account the project was shared with" onClick={onSignOut}>Use another account…</button>
          </div>
        </>
      )}
    </div>
  );
}
