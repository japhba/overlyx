/**
 * What a guest may do under /api — somebody in through a share link or a public project's address
 * without an account (auth.ts createGuest). A guest costs nothing to make: anybody on the internet can
 * be one, as often as they like, so whatever is open to guests is open to everybody. Guests work in
 * the projects their links opened and use what the editor around them needs — that is this list, and
 * everything else is for accounts: refused before it is reached (index.ts), so that a route added later
 * is closed to guests until it is listed here. Not for guests in particular: anything that spends the
 * server's own keys (the AI on OpenRouter, Whisper, the paid literature indexes), anything kept in an
 * account (tokens, agents of their own, a library, Zotero / Google Drive / LessWrong connections, preferences,
 * shortcuts, problem reports mailed to the owner), projects or imports of their own, administration.
 *
 * Express matches routes regardless of case and of a trailing slash: so does this list (the rule it
 * replaced, a list of denied paths, let `/PROJECTS` and `/git/tokens/` through to their routes).
 */

/** [methods ('*': any), path under /api] — the project and document routes check the guest's role there, as everybody's */
const GUEST_ROUTES: [string, RegExp][] = [
  // their projects: the list, and each project's routes (needProject / needPaths / needReach) — not its agent's
  ['GET', /^\/projects\/?$/i],
  ['*', /^\/projects\/[^/]+(\/(?!agent(\/|$))[^]*)?\/?$/i],
  // the built-in agent, on a key an editor lends to the project and to guests (agentshare.ts) — nothing else
  // runs it for them (agent.ts guestAgent): its threads and events, not signing in, keys or lending
  ['GET', /^\/agent\/(status|models)\/?$/i],
  ['GET', /^\/projects\/[^/]+\/agent\/events\/?$/i],
  ['GET POST', /^\/projects\/[^/]+\/agent\/threads(\/[^]*)?$/i],
  // a document's routes (needDoc) — not the AI's, which run on the server's key
  ['*', /^\/docs\/[^]+$/i],
  // the encrypted projects they are in: their key pair, the project's keys and blobs (e2e/routes.ts `need`), the public TeX Live / LyX files
  ['*', /^\/e2e\/[^]*$/i],
  // old links to documents they can open; search in their projects
  ['GET POST', /^\/resolve\/?$/i],
  ['GET', /^\/search\/?$/i],
  // what the editor around them reads: (empty) settings and shortcuts, fonts, faces, typeset snippets, whether there is AI (there is not, for them)
  ['GET', /^\/(settings|keys|prefs|ai\/status|ai\/linked|bib\/sources|gdocs\/status|lesswrong\/status|feedback\/info|vscode-extension)\/?$/i],
  ['GET', /^\/fonts\/[^]+$/i],
  ['GET', /^\/users\/\d+\/avatar\/?$/i],
  ['GET', /^\/snippets\/[^/]+\/?$/i],
  // the app's automatic error reports (capped for everybody together, feedback.ts) and anonymous usage statistics
  ['POST', /^\/(client-error|client-glitch|client-typeset|usage)\/?$/i],
];
/** the AI's document routes (the server's key, or an account's own AI) */
const DOC_AI = /^\/docs\/[^]+\/(ai\/[^/]+|ai-repair(\/apply)?)\/?$/i;

/** Whether a guest may make this request (`path`: under /api, as the api router sees it). */
export function guestMay(method: string, path: string): boolean {
  if (DOC_AI.test(path)) return false;
  const m = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  return GUEST_ROUTES.some(([methods, re]) => (methods === '*' || methods.split(' ').includes(m)) && re.test(path));
}
