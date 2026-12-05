/**
 * The session ended while the app was open (the 30-day sign-in ran out, a password change or a
 * sign-out in another browser): said once for the whole app, instead of each request failing on its
 * own ("Could not load document metadata: not authenticated — retrying…") while the editors say
 * "Signed out". A request answered 401 or an editor's socket closed as signed out (SIGNED_OUT_EVENT)
 * makes the app ask the server who is signed in; only "nobody" shows the bar.
 *
 * Signing in again happens in another tab, so that this one stays as it is — a document's and a
 * deck's changes are in the browser's storage, a whiteboard's only in the open tab. The other tab
 * writes the user to localStorage (`ol.user`, App.tsx), which this tab hears as a `storage` event —
 * which is why the key is removed here once the session is known to be gone (a write of the same
 * value is no event). Then the bar goes, and SIGNED_IN_EVENT has the editors and the document's
 * metadata try again at once.
 */
import { useEffect, useState } from 'preact/hooks';
import { api, type User } from '../api';
import { SIGNED_OUT_EVENT, SIGNED_IN_EVENT } from '../editor/refusal';

const USER_KEY = 'ol.user';

/** whether `user`'s session is known to have ended in this tab (null: no one is signed in here) */
export function useSignedOut(user: User | null): boolean {
  const [out, setOut] = useState(false);
  useEffect(() => {
    if (!user) return;
    // (`gone`: said already — the 401s that follow, a poll's every 20 s, ask nothing more)
    let live = true, asking = false, gone = false;
    const ask = () => {
      if (asking || gone) return;
      asking = true;
      api.me().then(r => {
        if (!live || r.user) return;
        gone = true;
        setOut(true);
        try { localStorage.removeItem(USER_KEY); } catch { /* private mode */ }
      }).catch(() => { /* the server out of reach: no verdict */ }).finally(() => { asking = false; });
    };
    const back = (ev: StorageEvent) => {
      if (ev.key !== USER_KEY || !ev.newValue) return;
      api.me().then(r => {
        if (!live || !r.user) return;
        // somebody else signed in in that tab: this workspace was the other account's
        if (r.user.id !== user.id) { location.reload(); return; }
        gone = false;
        setOut(false);
        window.dispatchEvent(new Event(SIGNED_IN_EVENT));
      }).catch(() => {});
    };
    window.addEventListener(SIGNED_OUT_EVENT, ask);
    window.addEventListener('storage', back);
    return () => { live = false; window.removeEventListener(SIGNED_OUT_EVENT, ask); window.removeEventListener('storage', back); };
  }, [user?.id]);
  return out;
}

/** A strip of its own under the menu bar (Workspace places it): in the layout, so it covers nothing — the file
 * name and the save state in the menu bar, the document, a deck's toolbar — and on a phone it stays where the
 * eye starts, not under the on-screen keyboard as a toast at the bottom would. */
export function SignedOutBar() {
  // (the start page in a new tab: the sign-in page there, and after it nothing opened twice)
  const signIn = () => { window.open(location.origin + location.pathname + '#/', '_blank'); };
  return (
    <div class="signed-out-bar" role="alert" data-signed-out
      title="A sign-in lasts 30 days from its last use; it also ends when you sign out in another browser or change your password.">
      <span class="so-text"><strong>You are signed out.</strong> <span class="so-more">Changes made in this tab are kept and saved once you sign in again.</span><span class="so-short">Your changes are kept.</span></span>
      <button type="button" class="btn primary small" onClick={signIn} title="The sign-in page opens in a new tab; this one stays as it is and saves once you are signed in">Sign in again</button>
    </div>
  );
}
