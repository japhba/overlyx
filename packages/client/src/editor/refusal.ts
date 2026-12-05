/**
 * Why the server does not take an editor's connection (editor/connection.ts), and how the editors'
 * indicators say it: the session was signed out, the user has no access to the document, or the
 * server could not open the document yet (it tries again).
 */
export type Refusal = 'signed-out' | 'no-access' | 'try-later';

/**
 * Said on the window when this tab finds its session gone — a request answered 401 (api.ts), an
 * editor's socket closed as signed out (connection.ts): the app checks and says it once (app/SignedOut.tsx).
 */
export const SIGNED_OUT_EVENT = 'ol:signed-out';
/** Said on the window when this tab is signed in again (app/SignedOut.tsx): editors and the document's metadata try again at once. */
export const SIGNED_IN_EVENT = 'ol:signed-in';

const LABELS: Record<Refusal, string> = {
  'signed-out': 'Signed out — sign in again',
  'no-access': 'No access',
  'try-later': 'Not opened on the server yet — trying again',
};
const TITLES: Record<Refusal, string> = {
  'signed-out': 'This browser’s sign-in has ended (signed out elsewhere, or it expired). Changes made since are kept in this browser: sign in again (the bar at the top, or reload the page) and they are saved.',
  'no-access': 'You do not have access to this file (any more): changes made here cannot be saved. It reconnects by itself if access is given back.',
  'try-later': 'The server could not open this document just now (it took too long; the server pauses it for a few minutes). Your connection is fine: changes made here are kept in this browser and saved once the server opens it. It tries again by itself.',
};
/** an editor whose changes live only in the open tab (the whiteboard: no local copy) — a reload would lose them */
const TAB_ONLY: Partial<Record<Refusal, [string, string]>> = {
  'signed-out': ['Signed out — sign in in another tab', 'This browser’s sign-in has ended (signed out elsewhere, or it expired). Changes made since are only in this tab: keep it open, sign in again in another tab (the bar at the top opens one), and they are saved.'],
  'try-later': [LABELS['try-later'], 'The server could not open this file just now (it took too long; the server pauses it for a few minutes). Your connection is fine: keep this tab open — changes made here are saved once the server opens it. It tries again by itself.'],
};
/** the status bar's word beside its dot */
const WORDS: Record<Refusal, string> = { 'signed-out': 'signed out', 'no-access': 'no access', 'try-later': 'not opened yet' };

/** `tabOnly`: the editor keeps its changes only in the open tab, not in the browser's storage */
export const refusalLabel = (r: Refusal, tabOnly = false): string => (tabOnly && TAB_ONLY[r]?.[0]) || LABELS[r];
export const refusalTitle = (r: Refusal, tabOnly = false): string => (tabOnly && TAB_ONLY[r]?.[1]) || TITLES[r];
export const refusalWord = (r: Refusal): string => WORDS[r];
