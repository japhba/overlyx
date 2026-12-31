import express from 'express';
import { describeModules } from '@overlyx/core/latex/layouts.ts';
import { markEditedSettings } from '@overlyx/core/tex/preamble.ts';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.ts';
import { cachedBib } from './bibcache.ts';
import { setSecurityHeaders } from './security.ts';
import { requestAiRepair, AiRepairError } from './airepair.ts';
import { makeEmoji } from './emojimake.ts';
import { aiStatus, aiAvailable, pickRoute, completionRoute, usesServerKey, rewrite as aiRewrite, HISTORY_MAX, complete as aiComplete, recognizeInk, transcribeSpeech, transcribeWhisper, speechOptions, pickSpeech, allow as aiAllow, AiError, selectionToTex, texToPm } from './ai.ts';
import { linkedAi, combineVersions } from './linkedai.ts';
import { mcpRouter } from './mcp.ts';
import { mcpAgentRoutes, pruneAgents } from './mcpAgents.ts';
import { agentRoutes, disconnectAgents, agentAvailable, forgetGuestAgent } from './agent.ts';
import { llmProxy, listenInternal } from './agentnet.ts';
import { oauthRoutes, wellKnownRoutes } from './mcpOauth.ts';
import { listMcpTokens, deleteMcpToken } from './mcpTokens.ts';
import { cliDownloadRoutes } from './cliDownload.ts';
import { cliLoginRoutes } from './cliLogin.ts';
import { userSettings, setUserSettings, userKeys, setUserKeys, docFolds, setDocFolds, docPlace, setDocPlace, markDocOpened, lastOpenedByProject, lastFileByProject, openedFilesByProject } from './userSettings.ts';
import { authMiddleware, authRouter, requireAuth, createUser, createGuest, generatePassword, setSessionCookie, signOutElsewhere, toSessionUser, sessionOf, type SessionUser } from './auth.ts';
import { attachWebSocket, originAllowed } from './ws.ts';
import { manager, docWorkers, projectChangedListeners, graphicsChangedListeners, DocumentPaused } from './docs.ts';
import { writeRescuedEdits } from './rescue.ts';
import { mountDeliverables, pageToken, splitEntry, createDeliverable, deliverableZip } from './deliverables.ts';
import { deliverablePdf } from './render.ts';
import { deckExport } from './deckexport.ts';
import { starterFor, pageSize, isHtmlPath, DELIVERABLE_KINDS, type DeliverableKind } from '@overlyx/core/html/deliverable.ts';
import { newArticleText } from '@overlyx/core/html/articletheme.ts';
import { refreshScientificStarters } from './starterupdates.ts';
import { nameVersion, replacePassage, projectHistory, gitChanges, gitFileAt, restoreDeletedFile, HistoryError } from './history.ts';
import { listProjects, resolveProjectPath, assertWritableRelPath, projectDir, createProject, newDocumentText, newMarkdownText, fileKind, isBackupFile, isDocumentFile, writeFileAtomic } from './projects.ts';
import { isMarkdownPath } from '@overlyx/core/md/index.ts';
import { markdownStyle, setMarkdownStyle } from './mdstyle.ts';
import { googleFontRoutes } from './googlefonts.ts';
import { myFontRoutes } from './myfonts.ts';
import { snippetSvg, snippetFile, SnippetRefused } from './snippets.ts';
import { importLyxFile, parseFragmentText, newLayoutDocumentText, withDocumentSettings, NO_INDENT_SETTINGS } from './texdoc.ts';
import { readProjectSettings, writeProjectSettings, projectSettingsListeners } from './projectsettings.ts';
import { importLyxUpload } from './lyximport.ts';
import { toPdf } from './graphics.ts';
import { extractZip, bundledZips, projectNameFromZip, writeZip } from './zip.ts';
import { pdfLinkByToken, pdfLinksOf, createPdfLink, deletePdfLink, countHit, pdfForLink, pdfLinkFileName, linkableDocs } from './pdflinks.ts';
import { publishAvailable, publishTargetsOf, setPublishTarget, deletePublishTarget, publishPdf, startPublishing } from './pdfpublish.ts';
import { overleafProjectId, cloneOverleafProject } from './overleaf.ts';
import { toPng, isDirectImage } from './graphics.ts';
import { buildPdf, exportTex, texExportDir, lastBuild, requestBuild, currentJob, cancelBuild, publicJob, cleanupProjectData, synctexView, synctexEdit, synctexPages, layoutCheckOf, run, buildsIdle, BUILD_CGROUP } from './export.ts';
import { sendFileAt, readFileAt, isRegularFileAt } from './confined.ts';
import { db, type ProjectRow } from './db.ts';
import { accessibleProjects, adoptProjects, roleFor, atLeast, isRole, registerProject, projectRow, shareInfo, addMember, setMemberRole, removeMember, memberRow, createLink, revokeLink, shareLinkOf, linkPreview, acceptLink, setPublic, joinPublic, newOwner, setOwner, trashProject, ensureWelcomeProject, ensureStarterProjects, roleAt, foldersOf, reachesProject, addFolderMember, folderMemberRow, setFolderMemberRole, removeFolderMember, groupLanding, type Role } from './access.ts';
import { foldersMoved, withinPath } from './foldershares.ts';
import { canonicalProject, canonicalDocId } from './namespaces.ts';
// document routes: each says what it needs (docaccess.ts)
import { needDoc, docId, deny, refuseE2e } from './docaccess.ts';
import { gdocsRoutes } from './gdocs/routes.ts';
import { startAutoSync, filesMoved } from './gdocs/sync.ts';
import { lessWrongRoutes, lessWrongCallbackRoutes } from './lesswrong/routes.ts';
import { startLessWrongAutoSync, lwFilesMoved } from './lesswrong/sync.ts';
import { groupFileMoved } from './docgroups.ts';
import { ownProjectKey } from './projectCreate.ts';
import { sandboxAvailable } from './sandbox.ts';
import { pruneTexCache, warmTexCache } from './texcache.ts';
import { grantAdminAccess, projectsForAdmin, activityOf, logAccess, pruneAccessLog, pruneGuests, projectPeople, sharesProjectWith } from './access.ts';
import { statusOf as mirrorStatus, pushProject as mirrorPush, setMirrorEnabled, archiveMirror, startMirrorSweeper } from './mirror.ts';
import { feedbackRoutes, vscodeTelemetryRoutes, reportServerError, pruneReports, listReports, deleteReport, answerMail, appVersion, appCommit } from './feedback.ts';
import { startInboxImport } from './inbox.ts';
import { deletionPreview, deleteAccount, pruneTrash } from './accounts.ts';
import { profileOf, changeDisplayName, changePassword, ProfileError } from './profile.ts';
import { holdOpen } from './sessiongen.ts';
import { privacyPage } from './privacy.ts';
import { termsPage } from './terms.ts';
import { usageRoutes, vscodeUsageRoutes } from './usage.ts';
import { searchProject, searchAllProjects, SearchError } from './projectsearch.ts';
import { accountPrefs, setAccountPrefs } from './accountprefs.ts';
import { allow as rateLimit } from './feedback.ts';
import { addressKey } from './ratelimit.ts';
import { searchLiterature, searchRefusal, bibtexFor, addToCitedBib, sourcesAvailable, normTitle, type Hit } from './bibsearch.ts';
import { identify } from './citelinks.ts';
import { zoteroRoutes, zoteroStatus, searchZotero } from './zotero.ts';
import { libraryRoutes, bibtexForProject } from './library.ts';
import { fetchPdfForEntry } from './pdffetch.ts';
import { gitRouter, ensureAllRepos, ensureRepo, repoInfo, cloneUrl, commitProject, restoreProject, touchProject, createToken, listTokens, deleteToken, flushCommits } from './git.ts';
import { syncRouter } from './sync.ts';
import { assertRoom, bytesAt, noteWritten, ProjectFullError, directoryBytes, formatBytes } from './projectsize.ts';
import { runSelfCheck, selfCheckEnabled, selfCheckState } from './selfcheck.ts';
import { externalSyncOf } from './syncPeers.ts';
import { mountTandem } from './tandem.ts';
import { e2eRoutes } from './e2e/routes.ts';
import { guestMay } from './guests.ts';
import { kickE2e } from './e2e/relay.ts';
import { isE2eProject, markE2e, e2eEnabled, closeE2eStore, dropKeys } from './e2e/store.ts';
import { texHeadings, parseBibtex, lyxToPm, exportLyx, splitDocId, projectOfDoc, docPathOf, splitProjectKey, isProjectKey } from '@overlyx/core';

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
// the Agent panel's agents reach their AI provider through OverLyX (agentnet.ts): internal requests only, before any cookie or body handling
app.use('/internal/llm', llmProxy());
app.use(authMiddleware);
app.use((_req, res, next) => {
  setSecurityHeaders(res, undefined, _req.path);
  next();
});
app.use(cliDownloadRoutes());
app.use(cliLoginRoutes());   // `overlyx auth login` through the browser (after authMiddleware: the consent rides the session)
// The desktop extension has no OverLyX account/session. Its narrow, rate-limited error endpoint
// therefore lives outside the authenticated API; all ordinary feedback remains authenticated.
app.use('/api', vscodeTelemetryRoutes());
app.use('/api', vscodeUsageRoutes());
// coming back from LessWrong's consent page: a cross-site POST without the session (lesswrong/api.ts callbackPost)
app.use('/api', lessWrongCallbackRoutes());

// a guest who signs in: their open editors hold the guest's identity — reconnect them as the account
app.use('/api/auth', authRouter({ onGuestLeaving: forgetGuestAgent, onGuestAdopted: (projects, guestId) => { for (const p of projects) manager.kick(p, [guestId], 'signed in'); } }));
// git over HTTP (Basic auth, see git.ts) — before the API's cookie auth and JSON parsing
app.use('/git/api/sync', syncRouter());   // before the repositories: /git/<owner>/<name>.git
app.use('/git', gitRouter());
app.use('/mcp', mcpRouter());
// OAuth for the MCP connector (ChatGPT and other spec-compliant MCP clients; mcpOauth.ts)
app.use(wellKnownRoutes());
app.use('/oauth', oauthRoutes());

/**
 * Open a share link: join the project and learn what to open. Without a session the visitor comes
 * in as a **guest** — a temporary account that holds what the link granted until they sign in
 * (auth.ts createGuest, access.ts adoptGuest) — which is why this route lives outside the
 * authenticated router. Guests exist only on instances open to everyone (`OVERLYX_SIGNUP`).
 */
const guestBudget = new Map<string, { n: number; until: number }>();
/** A guest session for a visitor without one (answered with an error and null when there is none to be had); `name`: what they want to be called. */
function admitGuest(req: express.Request, res: express.Response, name?: string | null): SessionUser | null {
  // a cross-site page must not be able to plant a guest session in somebody's browser
  if (!originAllowed(req) || req.headers['sec-fetch-site'] === 'cross-site') { res.status(403).json({ error: 'forbidden' }); return null; }
  // no account mills: a handful of guests per address and hour (an IPv6 address: its /64)
  const ip = addressKey(req.ip);
  if (guestBudget.size > 5000) { const now = Date.now(); for (const [k, v] of guestBudget) if (v.until < now) guestBudget.delete(k); }
  const b = guestBudget.get(ip);
  if (b && b.until > Date.now() && b.n >= 30) { res.status(429).json({ error: 'too many guests from this address, try again later' }); return null; }
  guestBudget.set(ip, b && b.until > Date.now() ? { n: b.n + 1, until: b.until } : { n: 1, until: Date.now() + 60 * 60 * 1000 });
  const user = toSessionUser(createGuest(name));
  setSessionCookie(req, res, user);
  return user;
}
/**
 * What a share link or a public project's address opens: the main document, and the file the
 * address names — only when the project has it (moved or deleted: the main document). The main
 * document: main.tex, another LaTeX document, a deck or page (index.html first), markdown — an
 * agents' notes file last.
 */
const landingRank = (f: { path: string; kind: string }) =>
  /(^|\/)main\.tex$/.test(f.path) ? 0 : f.path.endsWith('.tex') ? 1 : f.kind === 'html' ? (/(^|\/)index\.html?$/i.test(f.path) ? 2 : 3) : /(^|\/)(AGENTS|CLAUDE)\.md$/i.test(f.path) ? 5 : 4;
function landing(project: ProjectRow, role: Role, wanted: unknown, user: SessionUser | null, folder: string | null = null) {
  // a link to a folder lands in it, also for someone who has the whole project
  const files = (listProjects().find(p => p.name === project.name)?.files ?? []).filter(f => !folder || withinPath(f.path, folder));
  const lyx = files.filter(f => (f.kind === 'doc' || f.kind === 'html') && !isBackupFile(f.name)).sort((a, b) => landingRank(a) - landingRank(b) || a.path.length - b.path.length || a.path.localeCompare(b.path));
  const f = typeof wanted === 'string' && wanted ? files.find(x => x.path === wanted && x.kind !== 'dir') : undefined;
  // a folder that is a document group opens on its first tab
  const first = folder ? groupLanding(project.name, folder) : null;
  if (first) lyx.unshift(...files.filter(x => x.path === first));
  return { project: project.name, title: project.title, role, doc: lyx[0] ? `${project.name}/${lyx[0].path}` : null, file: f ? { path: f.path, name: f.name, kind: f.kind } : null, folder, ...(user ? { user } : {}) };
}
/**
 * What a share link opens, joining nothing: a visitor without a session sees it on the page that
 * offers signing in or coming in as a guest (client app/Guest.tsx ShareInvite); `guests`: whether
 * this instance has the second way.
 */
app.get('/api/share/:token', (req, res) => {
  const p = linkPreview(String(req.params.token));
  if (!p) { res.status(404).json({ error: 'This link is not valid (any more). Ask the owner to share the project again.' }); return; }
  res.json({ ...p, guests: config.signup !== 'invited' });
});
app.post('/api/share/:token/accept', express.json({ limit: '4kb' }), (req, res) => {
  try {
    const token = String(req.params.token);
    let user = req.user;
    let joined = false;
    if (!user) {
      if (config.signup === 'invited') { res.status(401).json({ error: 'Sign in to open this shared project' }); return; }
      if (!shareLinkOf(token)) { res.status(404).json({ error: 'This link is not valid (any more). Ask the owner to share the project again.' }); return; }
      user = admitGuest(req, res, typeof req.body?.name === 'string' ? req.body.name : null) ?? undefined;
      if (!user) return;
      joined = true;
    }
    const { project, role, path: folder } = acceptLink(token, user);
    // a link to one file of the project (`#/<owner>/<project>/<path>?share=<token>`): the whole project (or the
    // link's folder) is shared, the file is where the visitor lands
    res.json(landing(project, role, req.query.path, joined ? user : null, folder));
  } catch (e) { res.status(404).json({ error: (e as Error).message }); }
});
/**
 * Open a project at its address (`#/<owner>/<project>/<path>`): a public one lets anybody in as a
 * viewer — without a session as a guest, also on instances where only invited people may sign up
 * (its owner made it public) — and goes on their project list (access.ts joinPublic). 404 for
 * everything else, whether it exists or not.
 */
app.post('/api/public/:project/visit', (req, res) => {
  let project: string;
  try { project = canonicalProject(String(req.params.project)); } catch { res.status(404).json({ error: 'not found' }); return; }
  const row = isProjectKey(project) ? projectRow(project) : undefined;
  if (!row || (!req.user && !row.public)) { res.status(404).json({ error: 'not found' }); return; }
  const user = req.user ?? admitGuest(req, res);
  if (!user) return;
  const role = joinPublic(project, user);
  if (!role) { res.status(404).json({ error: 'not found' }); return; }
  res.json({ ...landing(row, role, req.query.path, req.user ? null : user), public: !!row.public });
});

const api = express.Router();
api.use(requireAuth);
/**
 * `/projects/<owner>/<name>/…` with the key's slash as it is (a script, a URL typed by hand): the
 * routes take the key as one path segment, `jan%2Fthesis`, as the client sends it. First, so that
 * the guest rule below sees the one form.
 */
api.use((req, _res, next) => {
  const q = req.url.indexOf('?');
  const m = /^\/projects\/([^/]+)\/([^/]+)(\/.*)?$/.exec(q < 0 ? req.url : req.url.slice(0, q));
  if (m && !/%2f/i.test(m[1])) {
    let key = '';
    try { key = decodeURIComponent(m[1]) + '/' + decodeURIComponent(m[2]); } catch { /* not a key */ }
    if (key && projectRow(key)) req.url = `/projects/${encodeURIComponent(key)}${m[3] ?? ''}${q < 0 ? '' : req.url.slice(q)}`;
  }
  next();
});
/**
 * Guests act only inside the projects their links opened (their role in a project is checked like
 * everybody's, below): what they may reach at all is the list in guests.ts — everything else is refused here.
 */
api.use((req, res, next) => {
  if (req.user!.guest && !guestMay(req.method, req.path)) { res.status(403).json({ error: 'Sign in to do this' }); return; }
  next();
});
// a text file saved from the built-in text editor may be bigger (TEXT_MAX); everything else is small
const smallJson = express.json({ limit: '5mb' }), textJson = express.json({ limit: '24mb' });
// (and a spoken comment's recording, ai.ts SPEECH_MAX_AUDIO)
api.use((req, res, next) => ((req.method === 'PUT' && /^\/projects\/[^/]+\/text\//.test(req.path)) || (req.method === 'POST' && req.path === '/ai/transcribe') ? textJson : smallJson)(req, res, next));
// a request body that could not be read (too large, not JSON) is logged with who sent it where — it
// used to reach Express's default handler and the person only saw "Could not save"; registered here for
// the parsers above and again after the routes for their own (an upload over 100 MB read "413 Payload Too Large")
const unreadableBody = (err: { type?: string; status?: number; message?: string; limit?: number }, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (!err || typeof err.type !== 'string' || !err.type.startsWith('entity.')) { next(err); return; }
  const status = err.status ?? 400;
  console.warn(`[http] ${req.user?.username ?? '?'} ${req.method} ${req.originalUrl.slice(0, 200)}: ${status} ${err.message ?? err.type}`);
  res.status(status).json({ error: status === 413 ? `This is too large to send to the server${typeof err.limit === 'number' ? ` (at most ${formatBytes(err.limit)} at a time)` : ''}` : 'The request could not be read' });
};
api.use(unreadableBody);
api.use(feedbackRoutes());
// Google fonts a markdown document names, served to the editor from here (googlefonts.ts)
api.use(googleFontRoutes());
// the account's own Google fonts, first in every font list (myfonts.ts)
api.use(myFontRoutes());
api.use(usageRoutes());
api.use(agentRoutes());
// agents connected over MCP from elsewhere: the account's list, and messages to them (mcpAgents.ts)
api.use(mcpAgentRoutes());
// end-to-end encrypted projects: key pairs, wrapped keys, encrypted blobs, the public TeX Live / LyX files (e2e/routes.ts)
api.use(e2eRoutes());

/* ----------------------------------------------------------------- access */

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { role?: Role; /** only folders of the project are shared with the user (access.ts folderOnly): what is outside them is not shown */ partial?: boolean } }
}

/**
 * Project routes: the user needs at least `min` in `:project` — a project key `<owner>/<name>`, one
 * path segment (the client encodes the slash); an old name (namespaces.ts) stands for the project.
 */
const needProject = (min: Role) => (req: express.Request, res: express.Response, next: express.NextFunction) => {
  req.params.project = canonicalProject(String(req.params.project ?? ''));
  const role = roleFor(req.user!, req.params.project);
  if (!atLeast(role, min)) { deny(res, role); return; }
  if (isE2eProject(req.params.project) && !e2eAllows(req)) { refuseE2e(res); return; }
  req.role = role!;
  next();
};

/**
 * Project routes on paths of the project (`paths`: project-relative): the user needs at least `min` in
 * the project — or on each of the paths, through a folder of it shared with them on their own
 * (access.ts roleAt). Everything else of a project stays closed to people who have only a folder.
 */
const needPaths = (min: Role, paths: (req: express.Request) => unknown[]) => (req: express.Request, res: express.Response, next: express.NextFunction) => {
  req.params.project = canonicalProject(String(req.params.project ?? ''));
  const project = req.params.project;
  const role = roleFor(req.user!, project);
  if (atLeast(role, min)) { needProject(min)(req, res, next); return; }
  let wanted: string[];
  try { wanted = paths(req).map(p => String(p ?? '')); } catch { wanted = []; }
  const roles = wanted.map(p => roleAt(req.user!, project, p));
  if (!wanted.length || !roles.every(r => atLeast(r, min))) { deny(res, roles.find(Boolean) ?? role); return; }
  req.role = roles.reduce((a, b) => (atLeast(b, a!) ? a : b))!;
  req.partial = !role;
  next();
};
/** Project routes everybody who reaches something of the project may use (its event stream, its settings): the project, or a folder of it. */
const needReach = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  req.params.project = canonicalProject(String(req.params.project ?? ''));
  if (roleFor(req.user!, req.params.project)) { needProject('view')(req, res, next); return; }
  if (!reachesProject(req.user!, req.params.project)) { deny(res, null); return; }
  req.role = 'view';
  req.partial = true;
  next();
};
/** the path of a wildcard route (`/file/*`, `/text/*`, `/graphics/*`) */
const wildPath = (req: express.Request) => [decodeURIComponent((req.params as any)[0] ?? '')];
/** for someone who has only folders of the project (`req.partial`): whether `rel` lies in one of them */
const reaches = (req: express.Request, project: string, rel: string) => !req.partial || !!roleAt(req.user!, project, rel);

/**
 * What the server still does for an end-to-end encrypted project (e2e/store.ts): who is in it
 * (sharing, its activity, deleting it) and its event stream. Every route that reads or writes its
 * files or documents is refused — they are ciphertext, served by /api/e2e.
 */
function e2eAllows(req: express.Request): boolean {
  const rest = /^\/projects\/[^/]+(\/.*)?$/.exec(req.path)?.[1] ?? '';
  if (rest === '') return req.method === 'DELETE';
  return /^\/(events|activity|share(\/(members|links|owner)(\/[^/]+)?)?)$/.test(rest);
}

// the Google Docs sync (gdocs/)
api.use(gdocsRoutes());
// the LessWrong sync (lesswrong/): the same
api.use(lessWrongRoutes());
// the account's Zotero library for the citation dialog (zotero.ts)
api.use(zoteroRoutes());
// the account's own reference library (library.ts): its owner's alone
api.use(libraryRoutes());

// what keeps the document in step from elsewhere right now — synced clones of its project, its
// Google Docs link (syncPeers.ts): the web interface's "⇄ in sync" chip
api.get('/docs/*/external', needDoc('view'), (req, res) => {
  const id = docId(req);
  res.setHeader('Cache-Control', 'no-store');
  // (the project's clones and links are its people's business)
  if (req.partial) { res.json({ clones: [], google: null }); return; }
  res.json(externalSyncOf(id, projectOfDoc(id), req.user!));
});

/* ---------------------------------------------------------------- projects */

api.get('/projects', (req, res) => {
  ensureWelcomeProject(req.user!);
  ensureStarterProjects(req.user!);
  // when this user last opened each project (the start screen sorts by recency)
  const opened = lastOpenedByProject(req.user!.id);
  // and which file they were in last (the project reopens on it)
  const lastFile = lastFileByProject(req.user!.id);
  // and when they opened each file (the files' Recent order)
  const openedFiles = openedFilesByProject(req.user!.id);
  const people = projectPeople();
  res.json({ projects: accessibleProjects(req.user!).map(p => ({ name: p.name, title: p.title, kind: p.kind, role: p.role, via: p.via, public: p.public, owner: p.owner, files: p.files, lastOpened: opened.get(p.name) ?? null, lastFile: lastFile.get(p.name) ?? null, opened: openedFiles.get(p.name) ?? {},
    ...(p.e2e ? { e2e: true } : {}),
    ...(p.folders ? { folders: p.folders } : {}), ...(p.partial ? { partial: true } : {}),
    // (who else is in it is the project's people's business, not of someone with a folder of it)
    members: p.partial ? [] : people.get(p.name)?.people ?? [], invited: p.partial ? 0 : people.get(p.name)?.invited ?? 0 })) });
  void ensureAllRepos();   // directories that appeared since (created by hand, the welcome and starter projects) get their repository
});

/**
 * The current id of a document (or project) that an old link names — from before projects lived in
 * their owner's namespace, or before one changed owner (namespaces.ts): the client puts it into its
 * URL. Only for people who can open it; anything else comes back unchanged.
 */
const resolveId = (user: NonNullable<express.Request['user']>, id: string) => { const cur = canonicalDocId(id); return cur !== id && roleFor(user, projectOfDoc(cur)) ? cur : id; };
api.get('/resolve', (req, res) => { res.json({ id: resolveId(req.user!, String(req.query.id ?? '')) }); });
/** Many at once (the documents a browser keeps local copies of): `{ ids }` → `{ ids: { old: current } }`, only those that changed. */
api.post('/resolve', (req, res) => {
  const ids: unknown[] = Array.isArray(req.body?.ids) ? req.body.ids.slice(0, 1000) : [];
  const out: Record<string, string> = {};
  for (const id of ids) if (typeof id === 'string') { const cur = resolveId(req.user!, id); if (cur !== id) out[id] = cur; }
  res.json({ ids: out });
});

/** A new project of the user, `{ name }` in their namespace: answers with its key as `name`. */
api.post('/projects', (req, res) => {
  try {
    let name: string;
    try { name = ownProjectKey(req.user!.id, String(req.body?.name ?? '')); } catch (e) { res.status(400).json({ error: (e as Error).message }); return; }
    if (fs.existsSync(projectDir(name)) || projectRow(name)) { res.status(409).json({ error: 'a project with this name exists already' }); return; }
    // end-to-end encrypted (e2e/store.ts): no repository, nothing the server could read
    const e2e = req.body?.e2e === true;
    if (e2e && !e2eEnabled) { res.status(503).json({ error: 'End-to-end encrypted projects are switched off on this server' }); return; }
    const p = createProject(name);
    registerProject(name, req.user!.id);
    if (e2e) markE2e(name);
    else ensureRepo(name).catch(e => console.error('[git] init failed:', e));
    res.json({ project: { name: p.name, title: null, kind: 'project', role: 'owner', via: 'owner', files: p.files, ...(e2e ? { e2e: true } : {}) } });
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

/**
 * Import projects from Overleaf (start page ▸ Import from Overleaf). Git: each selected project
 * is cloned from git.overleaf.com with the user's Overleaf Git token (never stored) into a new
 * project; results come back per project. Zip: an archive downloaded from Overleaf (or anywhere)
 * becomes a project.
 */
api.post('/import/overleaf', async (req, res) => {
  const token = String(req.body?.token ?? '').trim();
  const items: { id?: unknown; name?: unknown }[] = Array.isArray(req.body?.projects) ? req.body.projects : [];
  if (!token) { res.status(400).json({ error: 'the Overleaf Git token is missing' }); return; }
  if (!items.length || items.length > 25) { res.status(400).json({ error: 'select between 1 and 25 projects' }); return; }
  const results: { id: string; name: string; ok: boolean; error?: string }[] = [];
  for (const it of items) {
    const ref = String(it.id ?? ''), short = String(it.name ?? '').trim();
    const id = overleafProjectId(ref);
    if (!id) { results.push({ id: ref, name: short, ok: false, error: 'not an Overleaf project link or id' }); continue; }
    let name: string;
    try { name = ownProjectKey(req.user!.id, short); } catch { results.push({ id, name: short, ok: false, error: 'invalid project name (letters, digits, space, . _ -)' }); continue; }
    if (fs.existsSync(projectDir(name)) || projectRow(name)) { results.push({ id, name, ok: false, error: 'a project with this name exists already' }); continue; }
    try {
      await cloneOverleafProject(id, token, projectDir(name));
      const bytes = directoryBytes(projectDir(name));
      if (bytes > config.projectMaxBytes) {
        fs.rmSync(projectDir(name), { recursive: true, force: true });
        throw new Error(`the project holds ${formatBytes(bytes)}, more than the ${formatBytes(config.projectMaxBytes)} a project may hold`);
      }
      registerProject(name, req.user!.id);
      await ensureRepo(name).catch(e => console.error('[git] repo setup after Overleaf clone failed:', e));
      touchProject(name, req.user!.id);
      results.push({ id, name, ok: true });
      console.log(`[import] ${req.user!.username} imported Overleaf project ${id} as “${name}”`);
    } catch (e) { results.push({ id, name, ok: false, error: (e as Error).message }); }
  }
  res.json({ results });
});
api.post('/import/lyx', express.raw({ type: '*/*', limit: '300mb' }), async (req, res) => {
  try {
    const name = ownProjectKey(req.user!.id, String(req.query.name ?? ''));
    if (projectRow(name) || fs.existsSync(projectDir(name))) { res.status(409).json({ error: 'A project with this name already exists' }); return; }
    if (!Buffer.isBuffer(req.body)) { res.status(400).json({ error: 'No file received' }); return; }
    const r = await importLyxUpload(name, String(req.query.filename ?? ''), req.body, toPdf);
    registerProject(name, req.user!.id);
    await ensureRepo(name).catch(e => console.error('[git] init after LyX import failed:', e));
    touchProject(name, req.user!.id);
    res.json({ ok: true, name, ...r });
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});

api.post('/projects/:project/import-lyx', needProject('edit'), express.raw({ type: '*/*', limit: '300mb' }), async (req, res) => {
  try {
    if (!Buffer.isBuffer(req.body)) { res.status(400).json({ error: 'No file received' }); return; }
    const filename = String(req.query.filename ?? '');
    const base = filename.replace(/\.(lyx|zip)$/i, '').replace(/[^A-Za-z0-9._ -]/g, '-').replace(/^[. ]+|[. ]+$/g, '') || 'lyx-import';
    const dir = String(req.query.dir ?? '');
    let folder = path.posix.join(dir, base);
    for (let i = 2; fs.existsSync(resolveProjectPath(req.params.project, folder)); i++) folder = path.posix.join(dir, `${base}-${i}`);
    assertWritableRelPath(folder);
    const r = await importLyxUpload(req.params.project, filename, req.body, toPdf, folder);
    touchProject(req.params.project, req.user!.id);
    res.json(r);
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});

api.post('/import/zip', express.raw({ type: '*/*', limit: '300mb' }), (req, res) => {
  let name: string;
  try { name = ownProjectKey(req.user!.id, String(req.query.name ?? '')); } catch { res.status(400).json({ error: 'invalid project name (letters, digits, space, . _ -)' }); return; }
  if (!Buffer.isBuffer(req.body) || !req.body.length) { res.status(400).json({ error: 'no archive received' }); return; }
  const unpack = (project: string, buf: Buffer): { name: string; files: number; skipped: string[] } => {
    if (fs.existsSync(projectDir(project)) || projectRow(project)) throw new Error('a project with this name exists already');
    const dir = projectDir(project);
    try {
      const { files, skipped } = extractZip(buf, dir, { maxBytes: config.projectMaxBytes });
      if (!files.length) throw new Error('the archive contains no files');
      registerProject(project, req.user!.id);
      ensureRepo(project).catch(e => console.error('[git] init failed:', e));
      touchProject(project, req.user!.id);
      return { name: project, files: files.length, skipped };
    } catch (e) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* nothing */ }
      throw e;
    }
  };
  let bundle: ReturnType<typeof bundledZips>;
  try { bundle = bundledZips(req.body); } catch (e) { res.status(400).json({ error: (e as Error).message }); return; }
  if (bundle) {
    // "Overleaf Projects -3 items.zip" (the project list's download): one project per zip inside,
    // each named after its file — a single one takes the name the user chose
    const projects: { name: string; files: number; skipped: string[] }[] = [];
    const errors: { name: string; error: string }[] = [];
    for (const z of bundle) {
      const project = bundle.length === 1 ? name : ownProjectKey(req.user!.id, projectNameFromZip(z.name));
      try { projects.push(unpack(project, z.data())); }
      catch (e) { errors.push({ name: project, error: (e as Error).message }); }
    }
    if (!projects.length) { res.status(400).json({ error: errors[0]?.error ?? 'the archive contains no projects' }); return; }
    console.log(`[import] ${req.user!.username} imported an Overleaf bundle: ${projects.map(p => `“${p.name}”`).join(', ')}${errors.length ? ` (${errors.length} failed)` : ''}`);
    res.json({ ok: true, name: projects[0].name, files: projects[0].files, skipped: projects[0].skipped, projects, errors });
    return;
  }
  try {
    const r = unpack(name, req.body);
    res.json({ ok: true, ...r, projects: [r], errors: [] });
  } catch (e) {
    res.status(fs.existsSync(projectDir(name)) && /exists already/.test((e as Error).message) ? 409 : 400).json({ error: (e as Error).message });
  }
});

/**
 * Server-sent events: `{"kind":"files"}` — the project's file list changed on disk (another user,
 * the agent, a git push, a LaTeX build — see projectChangedListeners; the file browser reloads
 * itself, so it needs no refresh button) — and `{"kind":"graphics","path":…,"v":mtime}` — a
 * graphics file was written (a plot script ran, an upload landed; the editors reload the image) —
 * and `{"kind":"settings"}`: the project's settings changed (Settings ▸ Project, projectsettings.ts).
 */
api.get('/projects/:project/events', needReach, (req, res) => {
  const project = String(req.params.project);
  res.on('error', () => { /* a write after the end: never the server's crash (Tandem, 21 Nov) */ });
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write(': connected\n\n');
  const hb = setInterval(() => res.write(': hb\n\n'), 20000);
  const cleanup = () => { clearInterval(hb); projectChangedListeners.delete(listener); graphicsChangedListeners.delete(graphics); projectSettingsListeners.delete(settings); };
  const allowed = () => { if (reachesProject(req.user!, project)) return true; cleanup(); res.end(); return false; };   // access revoked since the connect
  const listener = (p: string) => {
    if (p !== project || !allowed()) return;
    res.write('data: {"kind":"files"}\n\n');
  };
  const graphics = (p: string, file: string, v: number) => {
    // (asked now, not as at the connect: someone made folder-only meanwhile hears only their folders' figures)
    if (p !== project || !allowed() || !roleAt(req.user!, project, file)) return;
    res.write(`data: ${JSON.stringify({ kind: 'graphics', path: file, v })}\n\n`);
  };
  const settings = (p: string) => {
    if (p !== project || !allowed()) return;
    res.write('data: {"kind":"settings"}\n\n');
  };
  projectChangedListeners.add(listener);
  graphicsChangedListeners.add(graphics);
  projectSettingsListeners.add(settings);
  req.on('close', cleanup);
  req.on('close', holdOpen(req.user!.id, () => res.destroy(), sessionOf(req.user)));   // ends when the session is signed out (sessiongen.ts)
});

/** Tandem: the account's screens in the project tell each other what they show (tandem.ts) */
mountTandem(api, needReach);

/**
 * Search in the project's files (the files panel's Search; projectsearch.ts): `q`, and `case`, `word`,
 * `regex` = 1 for match case, whole word, a regular expression. Viewers may search.
 */
api.get('/projects/:project/search', needProject('view'), async (req, res) => {
  if (!rateLimit(`search:${req.user!.id}`, 600)) { res.status(429).json({ error: 'Too many searches — try again in a while' }); return; }
  const flag = (k: string) => req.query[k] === '1';
  try {
    res.json(await searchProject(req.user!, String(req.params.project), { q: String(req.query.q ?? ''), matchCase: flag('case'), wholeWord: flag('word'), regex: flag('regex') }, () => req.destroyed));
  } catch (e) {
    if (!(e instanceof SearchError)) console.error('[search]', e);
    res.status(e instanceof SearchError ? e.status : 500).json({ error: e instanceof SearchError ? e.message : 'The search failed' });
  }
});
/** The same in all the projects the user can open (the start page's Search inside files; projectsearch.ts searchAllProjects). */
api.get('/search', async (req, res) => {
  if (!rateLimit(`search:${req.user!.id}`, 600)) { res.status(429).json({ error: 'Too many searches — try again in a while' }); return; }
  const flag = (k: string) => req.query[k] === '1';
  try {
    res.json(await searchAllProjects(req.user!, { q: String(req.query.q ?? ''), matchCase: flag('case'), wholeWord: flag('word'), regex: flag('regex') }, () => req.destroyed));
  } catch (e) {
    if (!(e instanceof SearchError)) console.error('[search]', e);
    res.status(e instanceof SearchError ? e.status : 500).json({ error: e instanceof SearchError ? e.message : 'The search failed' });
  }
});

/** Remove a project (owner): the directory is moved to <data>/trash, never deleted. */
api.delete('/projects/:project', needProject('owner'), async (req, res) => {
  try {
    await manager.closeProject(req.params.project);
    kickE2e(req.params.project);
    closeE2eStore(req.params.project);
    const dest = trashProject(req.params.project);
    cleanupProjectData(req.params.project);
    void archiveMirror(req.params.project);
    res.json({ ok: true, trash: dest });
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

/* ----------------------------------------------------------------- sharing */

api.get('/projects/:project/share', needProject('owner'), (req, res) => {
  res.json(shareInfo(req.params.project));
});
api.post('/projects/:project/share/members', needProject('owner'), (req, res) => {
  try {
    const role = req.body?.role;
    if (!isRole(role)) { res.status(400).json({ error: 'role must be view or edit' }); return; }
    // `path`: only that folder of the project (foldershares.ts)
    if (req.body?.path) {
      const f = addFolderMember(req.params.project, String(req.body.path), String(req.body?.who ?? ''), role, req.user!);
      logAccess(req.params.project, req.user!.id, 'share', `shared ${f.path} with ${memberLabel(f)} as ${role === 'edit' ? 'editor' : 'viewer'}`);
      res.json({ member: f, share: shareInfo(req.params.project) });
      return;
    }
    const m = addMember(req.params.project, String(req.body?.who ?? ''), role, req.user!);
    logAccess(req.params.project, req.user!.id, 'share', `added ${memberLabel(m)} as ${role === 'edit' ? 'editor' : 'viewer'}`);
    res.json({ member: m, share: shareInfo(req.params.project) });
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});
api.post('/projects/:project/share/members/:id', needProject('owner'), (req, res) => {
  const role = req.body?.role;
  if (!isRole(role)) { res.status(400).json({ error: 'role must be view or edit' }); return; }
  const m = memberRow(req.params.project, Number(req.params.id));
  setMemberRole(req.params.project, Number(req.params.id), role);
  logAccess(req.params.project, req.user!.id, 'share', `made ${memberLabel(m)} ${role === 'edit' ? 'an editor' : 'a viewer'}`);
  // their open editors reconnect with the new role
  if (m?.user_id != null) manager.kick(req.params.project, [m.user_id]);
  if (m?.user_id != null) kickE2e(req.params.project, [m.user_id]);
  res.json({ share: shareInfo(req.params.project) });
});
api.delete('/projects/:project/share/members/:id', needProject('owner'), (req, res) => {
  const m = memberRow(req.params.project, Number(req.params.id));
  removeMember(req.params.project, Number(req.params.id));
  logAccess(req.params.project, req.user!.id, 'share', `removed ${memberLabel(m)}`);
  if (m?.user_id != null) manager.kick(req.params.project, [m.user_id]);
  // the server stops handing them the encryption key (what they saw before, they may have kept)
  if (m?.user_id != null && isE2eProject(req.params.project) && !roleFor({ id: m.user_id } as SessionUser, req.params.project, false)) { dropKeys(req.params.project, m.user_id); kickE2e(req.params.project, [m.user_id]); }
  res.json({ share: shareInfo(req.params.project) });
});
/** Someone a folder of the project is shared with on their own: another role (body { role }), or removed. */
api.post('/projects/:project/share/folder-members/:id', needProject('owner'), (req, res) => {
  const role = req.body?.role;
  if (!isRole(role)) { res.status(400).json({ error: 'role must be view or edit' }); return; }
  const m = folderMemberRow(req.params.project, Number(req.params.id));
  if (!m) { res.status(404).json({ error: 'no such member' }); return; }
  setFolderMemberRole(req.params.project, m.id, role);
  logAccess(req.params.project, req.user!.id, 'share', `made ${memberLabel(m)} ${role === 'edit' ? 'an editor' : 'a viewer'} of ${m.path}`);
  if (m.user_id != null) manager.kick(req.params.project, [m.user_id]);
  res.json({ share: shareInfo(req.params.project) });
});
api.delete('/projects/:project/share/folder-members/:id', needProject('owner'), (req, res) => {
  const m = folderMemberRow(req.params.project, Number(req.params.id));
  if (!m) { res.status(404).json({ error: 'no such member' }); return; }
  removeFolderMember(req.params.project, m.id);
  logAccess(req.params.project, req.user!.id, 'share', `stopped sharing ${m.path} with ${memberLabel(m)}`);
  if (m.user_id != null) manager.kick(req.params.project, [m.user_id]);
  res.json({ share: shareInfo(req.params.project) });
});
/**
 * A new share link: body { role: 'view' | 'edit' }, the link's role for good (another role is another
 * link); `path`: a folder of the project, which the link shares alone (foldershares.ts).
 */
api.post('/projects/:project/share/links', needProject('owner'), (req, res) => {
  try {
    const role = req.body?.role;
    if (!isRole(role)) { res.status(400).json({ error: 'role must be view or edit' }); return; }
    const link = createLink(req.params.project, role, req.user!, req.body?.path ? String(req.body.path) : null);
    logAccess(req.params.project, req.user!.id, 'share', `made a share link for ${role === 'edit' ? 'editors' : 'viewers'}${link.path ? ` of ${link.path}` : ''}`);
    res.json({ link, share: shareInfo(req.params.project) });
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});
/** Turn a share link off; `?remove=1` also takes out the people who came in through it. */
api.delete('/projects/:project/share/links/:token', needProject('owner'), (req, res) => {
  const r = revokeLink(req.params.project, String(req.params.token), req.query.remove === '1');
  if (!r) { res.status(404).json({ error: 'no such link' }); return; }
  if (r.removed.length) manager.kick(req.params.project, r.removed);
  const n = r.removed.length;
  logAccess(req.params.project, req.user!.id, 'share', `turned off a share link for ${r.role === 'edit' ? 'editors' : 'viewers'}${n ? ` and removed the ${n === 1 ? 'person' : `${n} people`} who came in through it` : ''}`);
  res.json({ share: shareInfo(req.params.project) });
});
/** Public: body { public: boolean } — anyone may view it and clone it; off removes who came in because it was. */
api.post('/projects/:project/share/public', needProject('owner'), (req, res) => {
  try {
    const on = req.body?.public === true;
    const affected = setPublic(req.params.project, on);
    if (affected.length) manager.kick(req.params.project, affected);
    logAccess(req.params.project, req.user!.id, 'share', on ? 'made the project public' : 'made the project private');
    res.json({ share: shareInfo(req.params.project) });
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});
/**
 * Public PDF links (pdflinks.ts): `https://<server>/pdf/<token>/<name>.pdf` serves the latest
 * build of a document to anyone. Owner only; one link per document.
 */
const pdfLinkInfo = (project: string) => {
  const title = shareInfo(project).title ?? null;
  return pdfLinksOf(project).map(l => {
    const b = lastBuild(l.doc_id);
    return { doc: l.doc_id.slice(project.length + 1), token: l.token, hits: l.hits, lastHitAt: l.last_hit_at, createdAt: l.created_at, fileName: pdfLinkFileName(l.doc_id, title), built: !!(b?.pdf_path && fs.existsSync(b.pdf_path)) };
  });
};
const publishInfo = (project: string) => publishTargetsOf(project).map(t => ({
  doc: t.doc_id.slice(project.length + 1), repo: t.repo, path: t.path, branch: t.branch, lastPushedAt: t.last_pushed_at, lastAttemptAt: t.last_attempt_at, lastError: t.last_error,
  htmlUrl: `https://github.com/${t.repo}/blob/${encodeURIComponent(t.branch ?? 'HEAD')}/${t.path.split('/').map(encodeURIComponent).join('/')}`,
}));
api.get('/projects/:project/pdf-links', needProject('owner'), (req, res) => {
  res.json({ docs: linkableDocs(req.params.project), links: pdfLinkInfo(req.params.project), publish: publishInfo(req.params.project), publishAvailable: publishAvailable() && !!req.user!.isAdmin });
});
/** Publishing the PDF into a GitHub repository (pdfpublish.ts): administrators, with the server's GITHUB_PUBLISH_TOKEN. */
const needPublisher = (req: express.Request, res: express.Response): boolean => {
  if (!req.user!.isAdmin) { res.status(403).json({ error: "only administrators can publish PDFs into repositories (the server's token is used)" }); return false; }
  if (!publishAvailable()) { res.status(400).json({ error: 'GITHUB_PUBLISH_TOKEN is not configured on this server (deploy/secrets.env)' }); return false; }
  return true;
};
api.post('/projects/:project/pdf-publish', needProject('owner'), async (req, res) => {
  const project = req.params.project;
  if (!needPublisher(req, res)) return;
  const doc = String(req.body?.doc ?? '').trim();
  if (!doc || !linkableDocs(project).includes(doc)) { res.status(400).json({ error: 'not a document of this project' }); return; }
  try {
    setPublishTarget(`${project}/${doc}`, { repo: String(req.body?.repo ?? ''), path: String(req.body?.path ?? ''), branch: req.body?.branch == null ? null : String(req.body.branch) }, req.user!.id);
    logAccess(project, req.user!.id, 'share', `publishes the PDF of ${doc} to ${String(req.body?.repo ?? '').trim()}`);
    await publishPdf(`${project}/${doc}`, 'published');
    res.json({ publish: publishInfo(project) });
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});
api.post('/projects/:project/pdf-publish/push', needProject('owner'), async (req, res) => {
  const project = req.params.project;
  if (!needPublisher(req, res)) return;
  const doc = String(req.body?.doc ?? '').trim();
  await publishPdf(`${project}/${doc}`, 'pushed by hand');
  res.json({ publish: publishInfo(project) });
});
api.delete('/projects/:project/pdf-publish/*', needProject('owner'), (req, res) => {
  const project = req.params.project;
  if (!req.user!.isAdmin) { res.status(403).json({ error: 'only administrators can change this' }); return; }
  const doc = decodeURIComponent(String((req.params as any)[0] ?? ''));
  if (deletePublishTarget(`${project}/${doc}`)) logAccess(project, req.user!.id, 'share', `stopped publishing the PDF of ${doc}`);
  res.json({ publish: publishInfo(project) });
});
api.post('/projects/:project/pdf-links', needProject('owner'), (req, res) => {
  const project = req.params.project;
  const doc = String(req.body?.doc ?? '').trim();
  if (!doc || !linkableDocs(project).includes(doc)) { res.status(400).json({ error: 'not a document of this project' }); return; }
  const link = createPdfLink(`${project}/${doc}`, req.user!.id);
  logAccess(project, req.user!.id, 'share', `turned on the public PDF link of ${doc}`);
  res.json({ link: pdfLinkInfo(project).find(l => l.token === link.token), links: pdfLinkInfo(project) });
});
api.delete('/projects/:project/pdf-links/:token', needProject('owner'), (req, res) => {
  const project = req.params.project;
  const link = pdfLinkByToken(String(req.params.token));
  if (!link || projectOfDoc(link.doc_id) !== project) { res.status(404).json({ error: 'no such link' }); return; }
  deletePdfLink(link.doc_id);
  logAccess(project, req.user!.id, 'share', `turned off the public PDF link of ${link.doc_id.slice(project.length + 1)}`);
  res.json({ ok: true, links: pdfLinkInfo(project) });
});
/**
 * Hand the project to another account: it moves into their namespace (`<new owner>/<name>`; the
 * old key keeps working as an alias). Open editors are disconnected first and reconnect under the
 * new key. Answers with the new key as `project`.
 */
api.post('/projects/:project/share/owner', needProject('owner'), async (req, res) => {
  try {
    const from = req.params.project;
    const owner = newOwner(String(req.body?.username ?? ''));
    await commitProject(from).catch(e => console.error('[git] commit before the owner change failed:', e));
    await manager.closeProject(from);
    const project = setOwner(from, owner);
    logAccess(project, req.user!.id, 'share', `made ${owner.username} the owner`);
    res.json({ share: shareInfo(project), project });
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});
/** The owner's activity log: who opened, built, pulled/pushed, shared — and administrator access. */
api.get('/projects/:project/activity', needProject('owner'), (req, res) => {
  res.json({ entries: activityOf(req.params.project, Number(req.query.limit ?? 50) || 50) });
});
function memberLabel(m: { user_id: number | null; email: string | null } | undefined): string {
  if (!m) return 'a member';
  if (m.user_id != null) { const u = db.prepare('SELECT username FROM users WHERE id = ?').get(m.user_id) as { username: string } | undefined; if (u) return u.username; }
  return m.email ?? 'a member';
}

/* ------------------------------------------------------------ administration */

/** Every project on the instance (administrators): who owns it, whether the administrator can open it now. */
api.get('/admin/projects', (req, res) => {
  if (!req.user?.isAdmin) { res.status(403).json({ error: 'admin only' }); return; }
  res.json({ projects: projectsForAdmin(req.user) });
});
/** Open somebody else's project as administrator for a while (default 60 min) — logged in that project's activity. */
api.post('/admin/projects/:project/access', (req, res) => {
  if (!req.user?.isAdmin) { res.status(403).json({ error: 'admin only' }); return; }
  try { res.json({ until: grantAdminAccess(req.user, req.params.project, Number(req.body?.minutes ?? 60)) }); }
  catch (e) { res.status(400).json({ error: (e as Error).message }); }
});

/** Switch a per-account setting for a user (Settings ▸ Account; currently: allowRecopyTokens). */
api.post('/admin/users/:id/settings', (req, res) => {
  if (!req.user?.isAdmin) { res.status(403).json({ error: 'admin only' }); return; }
  const id = Number(req.params.id);
  if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) { res.status(404).json({ error: 'no such user' }); return; }
  if (typeof req.body?.allowRecopyTokens !== 'boolean') { res.status(400).json({ error: 'allowRecopyTokens must be a boolean' }); return; }
  res.json({ settings: setUserSettings(id, { allowRecopyTokens: req.body.allowRecopyTokens }) });
});

/* ------------------------------------------------------------------ mirror */

/** The project's off-site mirror (GitHub organisation): where, when it was pushed last, whether it is behind. */
api.get('/projects/:project/mirror', needProject('view'), async (req, res) => {
  try { res.json(await mirrorStatus(req.params.project)); } catch (e) { res.status(400).json({ error: String(e) }); }
});
/** Owner: pause/resume the mirror ({ enabled }) or push right now ({ now: true }). */
api.post('/projects/:project/mirror', needProject('owner'), async (req, res) => {
  try {
    if (typeof req.body?.enabled === 'boolean') setMirrorEnabled(req.params.project, req.body.enabled);
    if (req.body?.now) await mirrorPush(req.params.project, { force: true });
    res.json(await mirrorStatus(req.params.project));
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

/* --------------------------------------------------------------------- git */

/** The project's repository: clone URL, recent commits, what is not committed yet. */
api.get('/projects/:project/git', needProject('view'), async (req, res) => {
  try {
    const info = await repoInfo(req.params.project);
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user!.id) as { password_hash: string | null } | undefined;
    res.json({ ...info, url: cloneUrl(req, req.params.project), username: req.user!.username, role: req.role, hasPassword: !!row?.password_hash });
  } catch (e) { res.status(400).json({ error: String(e) }); }
});
/** Commit what changed, now (editors). */
api.post('/projects/:project/git/commit', needProject('edit'), async (req, res) => {
  try {
    const committed = await commitProject(req.params.project, { message: typeof req.body?.message === 'string' && req.body.message.trim() ? req.body.message.trim().slice(0, 500) : undefined, by: req.user!.id });
    res.json({ committed, ...(await repoInfo(req.params.project)) });
  } catch (e) { res.status(400).json({ error: String(e) }); }
});
/** Step back: the whole project as it was at an earlier commit, as a new commit (editors). */
api.post('/projects/:project/git/restore', needProject('edit'), async (req, res) => {
  try {
    const r = await restoreProject(req.params.project, String(req.body?.commit ?? ''), req.user!.id);
    res.json({ ...r, ...(await repoInfo(req.params.project)) });
  } catch (e) { res.status(400).json({ error: (e as Error).message ?? String(e) }); }
});
/** The account's one manually-managed token (valid for Git, CLI and MCP). POST rotates it. */
api.get('/git/tokens', (req, res) => { res.json({ tokens: listTokens(req.user!.id, userSettings(req.user!.id).allowRecopyTokens) }); });
api.post('/git/tokens', (req, res) => {
  const allow = userSettings(req.user!.id).allowRecopyTokens;
  const t = createToken(req.user!.id, 'Account access token', allow);
  res.json({ id: t.id, token: t.token, tokens: listTokens(req.user!.id, allow) });
});
api.delete('/git/tokens/:id', (req, res) => {
  deleteToken(req.user!.id, Number(req.params.id));
  res.json({ tokens: listTokens(req.user!.id, userSettings(req.user!.id).allowRecopyTokens) });
});

/* ----------------------------------------------------------------- account */

/** What deleting the account would erase (Settings ▸ Account ▸ Delete account). */
api.get('/account/deletion', (req, res) => { res.json(deletionPreview(req.user!)); });
/** Delete the signed-in account ({ confirm: <user name> }): its projects, sign-ins and data go at once (accounts.ts). */
api.post('/account/delete', async (req, res) => {
  const u = req.user!;
  if (String(req.body?.confirm ?? '').trim().toLowerCase() !== u.username.toLowerCase()) { res.status(400).json({ error: 'Type your user name to confirm.' }); return; }
  const refused = deletionPreview(u).refused;
  if (refused) { res.status(403).json({ error: refused }); return; }
  try {
    const projects = await deleteAccount(u, manager);
    res.clearCookie('ol_session', { path: '/' });
    res.json({ ok: true, projects });
  } catch (e) {
    console.error('[account] deletion failed:', e);
    res.status(500).json({ error: 'The account could not be deleted completely: ' + (e as Error).message });
  }
});

/** Settings ▸ Account: the name, and whether there is a password to change (profile.ts). */
api.get('/account/profile', (req, res) => { res.json(profileOf(req.user!)); });
/** a new display name ({ name }) */
api.post('/account/name', (req, res) => {
  try { const name = changeDisplayName(req.user!, req.body?.name); res.json({ user: { ...req.user!, name } }); }
  catch (e) { if (e instanceof ProfileError) res.status(e.status).json({ error: e.message }); else throw e; }
});
/** a new password ({ current, next }): every other browser signed out, this one gets a new cookie */
api.post('/account/password', async (req, res, next) => {
  try { await changePassword(req.user!, req.body?.current, req.body?.next); setSessionCookie(req, res, req.user!); res.json({ ok: true }); }
  catch (e) { if (e instanceof ProfileError) res.status(e.status).json({ error: e.message }); else next(e); }
});

/** Settings ▸ Account ▸ Sign out everywhere else (auth.ts signOutElsewhere): this browser stays signed in */
api.post('/account/sign-out-elsewhere', (req, res) => { signOutElsewhere(req, res); res.json({ ok: true }); });

/** The signed-in account's server-side settings (userSettings.ts) — the Settings panel. */
api.get('/settings', (req, res) => { res.json({ settings: userSettings(req.user!.id) }); });
/** The settings a user switches for themselves (fineGrainedAccess, paragraphSkip, interface); token re-copy stays an administrator's. */
api.post('/settings', (req, res) => {
  if (req.user!.guest) { res.status(403).json({ error: 'sign in first' }); return; }
  const patch: { fineGrainedAccess?: boolean; paragraphSkip?: boolean; interface?: 'classic' | 'modern' } = {};
  for (const key of ['fineGrainedAccess', 'paragraphSkip'] as const) {
    const v = req.body?.[key];
    if (v === undefined) continue;
    if (typeof v !== 'boolean') { res.status(400).json({ error: `${key} must be a boolean` }); return; }
    patch[key] = v;
  }
  if (req.body?.interface !== undefined) {
    if (req.body.interface !== 'classic' && req.body.interface !== 'modern') { res.status(400).json({ error: 'interface must be classic or modern' }); return; }
    patch.interface = req.body.interface;
  }
  if (!Object.keys(patch).length) { res.status(400).json({ error: 'nothing to change' }); return; }
  res.json({ settings: setUserSettings(req.user!.id, patch) });
});

/** The account's custom keyboard shortcuts — keybindings.ts on the client syncs them across browsers. */
api.get('/keys', (req, res) => { res.json({ keys: userKeys(req.user!.id) }); });
api.post('/keys', (req, res) => { res.json({ keys: setUserKeys(req.user!.id, req.body?.keys) }); });
/** The preferences that follow the account to every device, each with the time it was chosen (accountprefs.ts; client app/accountprefs.ts). */
api.get('/prefs', (req, res) => { res.json({ prefs: req.user!.guest ? {} : accountPrefs(req.user!.id) }); });
api.put('/prefs', (req, res) => {
  // (guests have no account to keep them in; a narrowed sign-in — an agent's — does not change a person's settings)
  if (req.user!.guest || req.user!.scope) { res.status(403).json({ error: 'sign in first' }); return; }
  res.json({ prefs: setAccountPrefs(req.user!.id, req.body?.set, req.body?.onlyNew === true) });
});

/** OAuth connections and legacy agent tokens. New manual clients use the single account token. */
api.get('/mcp-tokens', (req, res) => {
  const tokens = listMcpTokens(req.user!.id, userSettings(req.user!.id).allowRecopyTokens)
    .filter(token => token.name !== 'Agent panel');
  res.json({ tokens });
});
api.post('/mcp-tokens', (req, res) => {
  res.status(410).json({ error: 'Use the account access token for Git, CLI and MCP. Creating it again rotates the previous one.' });
});
api.delete('/mcp-tokens/:id', (req, res) => {
  deleteMcpToken(req.user!.id, Number(req.params.id));
  const tokens = listMcpTokens(req.user!.id, userSettings(req.user!.id).allowRecopyTokens)
    .filter(token => token.name !== 'Agent panel');
  res.json({ tokens });
});

/**
 * The project's settings (Settings ▸ Project: `.overlyx/settings.json`, projectsettings.ts) — what
 * everyone's editor in the project takes over their own. Read by anyone in the project, written by editors.
 */
api.get('/projects/:project/settings', needReach, (req, res) => { res.json({ settings: readProjectSettings(req.params.project) }); });
api.put('/projects/:project/settings', needProject('edit'), (req, res) => {
  try {
    const settings = writeProjectSettings(req.params.project, req.body?.settings);
    touchProject(req.params.project, req.user!.id);
    logAccess(req.params.project, req.user!.id, 'write', '.overlyx/settings.json');
    res.json({ settings });
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});

api.post('/projects/:project/new', needPaths('edit', req => [req.body?.path ?? 'untitled.tex']), (req, res) => {
  try {
    let rel = String(req.body?.path ?? 'untitled.tex');
    if (rel.endsWith('.lyx')) rel = rel.slice(0, -4) + '.tex';
    const markdown = isMarkdownPath(rel);
    // an .html document is an article (core html/article.ts): a web page written in the document editor
    const article = isHtmlPath(rel);
    if (!rel.endsWith('.tex') && !markdown && !article) rel += '.tex';
    assertWritableRelPath(rel);
    const abs = resolveProjectPath(req.params.project, rel);
    if (fs.existsSync(abs)) { res.status(409).json({ error: 'file exists' }); return; }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const layout = typeof req.body?.layout === 'string' ? req.body.layout : null;
    if (markdown) fs.writeFileSync(abs, newMarkdownText(req.body?.title), 'utf8');
    else if (article) fs.writeFileSync(abs, newArticleText({ title: req.body?.title, author: req.user?.name }), 'utf8');
    else if (layout) fs.writeFileSync(abs, newLayoutDocumentText(req.params.project, rel, layout, { title: req.body?.title, author: req.user?.name }), 'utf8');
    else {
      const text = newDocumentText({ textclass: req.body?.textclass, title: req.body?.title, author: req.user?.name });
      // (the project's choice over the account's: Settings ▸ Project ▸ New documents)
      const skip = readProjectSettings(req.params.project).paragraphSkip ?? userSettings(req.user!.id).paragraphSkip;
      fs.writeFileSync(abs, skip ? withDocumentSettings(text, req.params.project, rel, NO_INDENT_SETTINGS) : text, 'utf8');
    }
    touchProject(req.params.project, req.user!.id);
    res.json({ id: `${req.params.project}/${rel}` });
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

/* ------------------------------------------------------------------ HTML deliverables (deliverables.ts) */

/** A new deck / poster / web page: the folder `dir` with an index.html to start from. */
api.post('/projects/:project/deliverables', needPaths('edit', req => [String(req.body?.dir ?? '').replace(/^\/+|\/+$/g, '') + '/index.html']), (req, res) => {
  try {
    const kind = String(req.body?.kind ?? 'deck') as DeliverableKind;
    if (!DELIVERABLE_KINDS.includes(kind)) { res.status(400).json({ error: 'kind: deck, poster or page' }); return; }
    const dir = String(req.body?.dir ?? '').replace(/^\/+|\/+$/g, '');
    if (dir) assertWritableRelPath(dir + '/index.html');
    const template = req.body?.template === undefined ? undefined : String(req.body.template);
    // (a blank deck's page size: the device's, a common slide or paper size — NewLayoutDialog)
    const size = req.body?.size === undefined ? undefined : pageSize(req.body.size);
    const rel = createDeliverable(req.params.project, dir, starterFor(kind, String(req.body?.title ?? ''), template, size));
    touchProject(req.params.project, req.user!.id);
    res.json({ id: `${req.params.project}/${rel}`, path: rel });
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});

/** The sandboxed address of a deliverable's folder for this account (the editor's frames, a presentation). */
api.get('/projects/:project/deliverable-link', needPaths('view', req => [req.query.path]), (req, res) => {
  const rel = String(req.query.path ?? '');
  if (!isHtmlPath(rel)) { res.status(400).json({ error: 'not an HTML file' }); return; }
  // the whole project under the token, the page at its own path: `../figures/plot.pdf` resolves
  // to the project's figures (a token per folder would be climbed out of by the URL itself) —
  // unless the page lies in a folder shared for editing on its own (deliverables.ts pageToken)
  const token = pageToken(req.params.project, rel, req.user!.id);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ base: `/ol-d/${token}/`, entry: rel, expires: Date.now() + 12 * 3600 * 1000 - 60000 });
});

/** The deliverable as a PDF (rendered by headless Chromium, render.ts). */
api.get('/projects/:project/deliverable-pdf', needPaths('view', req => [req.query.path]), async (req, res) => {
  const rel = String(req.query.path ?? '');
  if (!isHtmlPath(rel) || !fs.existsSync(resolveProjectPath(req.params.project, rel))) { res.status(404).json({ error: 'not found' }); return; }
  try {
    const pdf = await deliverablePdf(req.params.project, rel, req.user!.id, { steps: req.query.steps === 'all' });
    const name = (splitEntry(rel).dir.split('/').pop() || splitProjectKey(req.params.project).name).replace(/[^A-Za-z0-9._ -]+/g, '-') || 'deliverable';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${name}.pdf"`);
    res.end(pdf);
  } catch (e) { console.error('[deliverables] pdf', e); res.status(500).json({ error: (e as Error).message }); }
});

/** A deck's slides or a poster as pictures, handouts, notes pages (deckexport.ts; rendered like the PDF). */
api.get('/projects/:project/deliverable-export', needPaths('view', req => [req.query.path]), (req, res) => {
  const rel = String(req.query.path ?? '');
  if (!isHtmlPath(rel) || !fs.existsSync(resolveProjectPath(req.params.project, rel))) { res.status(404).json({ error: 'not found' }); return; }
  void deckExport(req.params.project, rel, req.user!.id, req.query, res);
});

/**
 * The deliverable's folder as a .zip that works on its own: its files, its page(s) with the OverLyX
 * runtime (presenting, math) included under _overlyx/ — open index.html in any browser, or host it
 * (deliverables.ts deliverableZip).
 */
// (the deliverable's whole folder goes into the zip)
api.get('/projects/:project/deliverable-zip', needPaths('view', req => [splitEntry(String(req.query.path ?? '')).dir]), async (req, res) => {
  const rel = String(req.query.path ?? '');
  if (!isHtmlPath(rel)) { res.status(400).json({ error: 'not an HTML file' }); return; }
  try {
    const { name, entries } = await deliverableZip(req.params.project, rel, config.clientDist, r => reaches(req, req.params.project, r));
    res.setHeader('Content-Disposition', `attachment; filename="${(name || splitProjectKey(req.params.project).name).replace(/[^A-Za-z0-9._ -]+/g, '-') || 'deliverable'}.zip"`);
    res.setHeader('Content-Type', 'application/zip');
    res.end(writeZip(entries));
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});

/** Upload a file (raw body) into a project, e.g. figures/plot.png */
api.post('/projects/:project/upload', needPaths('edit', req => [req.query.path]), express.raw({ type: '*/*', limit: '100mb' }), (req, res) => {
  try {
    const rel = String(req.query.path ?? '');
    if (!rel) { res.status(400).json({ error: 'bad path' }); return; }
    assertWritableRelPath(rel);
    const abs = resolveProjectPath(req.params.project, rel);
    // overwrite=0 (editor image paste/drop): never replace — the client counts up to a free name
    if (req.query.overwrite === '0' && fs.existsSync(abs)) { res.status(409).json({ error: 'file exists' }); return; }
    assertRoom(req.params.project, (req.body as Buffer).length, bytesAt(abs), 'This upload');
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, req.body as Buffer);
    touchProject(req.params.project, req.user!.id);
    res.json({ ok: true, path: rel, kind: fileKind(rel) });
  } catch (e) { res.status(e instanceof ProjectFullError ? e.status : 400).json({ error: e instanceof ProjectFullError ? e.message : String(e) }); }
});

/** File operations behind the explorer's context menu (VS Code-like). Deleted files go to the data
 * directory's trash, never into the void — project files are the user's documents. */
api.post('/projects/:project/fileops', needPaths('edit', req => [req.body?.from, req.body?.to].filter(p => p !== undefined)), async (req, res) => {
  try {
    const project = req.params.project;
    const op = String(req.body?.op ?? '');
    // a folder or file shared on its own stays where its owner put it (what is inside a folder its people may move)
    if (req.partial && foldersOf(req.user!, project).some(f => f.path === path.posix.normalize(String(req.body?.from ?? '')).replace(/\/+$/, ''))) { res.status(403).json({ error: 'What is shared with you can only be renamed or deleted by the project’s owner' }); return; }
    const guard = (rel: string) => { assertWritableRelPath(rel); return resolveProjectPath(project, rel); };
    const moveOut = (abs: string, rel: string) => {   // to the trash; a rename across file systems falls back to copy + delete
      const trash = path.join(config.dataDir, 'trash', 'files', `${project}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
      const dest = path.join(trash, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      try { fs.renameSync(abs, dest); }
      catch { fs.cpSync(abs, dest, { recursive: true }); fs.rmSync(abs, { recursive: true, force: true }); }
    };
    if (op === 'mkdir') {
      fs.mkdirSync(guard(String(req.body?.to ?? '')), { recursive: true });
    } else if (op === 'delete') {
      const rel = String(req.body?.from ?? '');
      const abs = guard(rel);
      if (!fs.existsSync(abs)) throw new Error('not found');
      await manager.closeUnder(abs);   // the trashed file has the typing of the last seconds
      const bytes = bytesAt(abs);
      moveOut(abs, rel);
      noteWritten(project, -bytes);
      // a Google Docs tab's document stays deleted (its tab is not synced back in); its group forgets it
      manager.filesMoved(project, rel, null); filesMoved(project, rel, null); lwFilesMoved(project, rel, null); groupFileMoved(project, rel, null);
    } else if (op === 'rename' || op === 'copy') {
      const fromRel = String(req.body?.from ?? ''), toRel = String(req.body?.to ?? '');
      const from = guard(fromRel);
      const to = guard(toRel);
      if (!fs.existsSync(from)) throw new Error('not found');
      if (fs.existsSync(to)) { res.status(409).json({ error: 'a file with that name exists' }); return; }
      fs.mkdirSync(path.dirname(to), { recursive: true });
      if (op === 'rename') {
        await manager.closeUnder(from, to);   // the renamed file has the typing of the last seconds; its editors follow it to `to`
        if (fs.existsSync(to) || !fs.existsSync(from)) { res.status(409).json({ error: 'the files changed meanwhile — try again' }); return; }
        fs.renameSync(from, to);
        manager.filesMoved(project, fromRel, toRel); filesMoved(project, fromRel, toRel); lwFilesMoved(project, fromRel, toRel); groupFileMoved(project, fromRel, toRel); foldersMoved(project, path.posix.normalize(fromRel), path.posix.normalize(toRel));
      } else { assertRoom(project, bytesAt(from), 0, 'This copy'); await manager.saveUnder(from); fs.cpSync(from, to, { recursive: true }); }
    } else throw new Error('unknown operation');
    touchProject(req.params.project, req.user!.id);
    res.json({ ok: true });
  } catch (e) { res.status(e instanceof ProjectFullError ? e.status : 400).json({ error: (e as Error).message ?? String(e) }); }
});

/** File types a browser may render in place; everything else (html, svg, …) is offered as a download — a project's files are user content and must not run as a page of our origin. */
const INLINE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.pdf', '.txt']);

/** Serve a project file (bib, pdf, images, ...). */
api.get('/projects/:project/file/*', needPaths('view', wildPath), (req, res) => {
  try {
    const rel = decodeURIComponent((req.params as any)[0]);
    const abs = resolveProjectPath(req.params.project, rel);
    if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) { res.status(404).end(); return; }
    if (!INLINE_EXT.has(path.extname(abs).toLowerCase()) || req.query.download === '1') res.attachment(path.basename(abs));
    res.sendFile(abs);
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

/**
 * The whole project as a .zip — the backup button Overleaf has and OverLyX didn't (persona-p7 F6):
 * respects the caller's access (needProject('view'): a viewer can still back up what they can see),
 * skips `.git` (listProjects' own walk already does — directories starting with "." are not
 * listed) and LaTeX build byproducts (ZIP_EXCLUDE_EXT, the client's own "aux file" list, api.ts) —
 * the PDF itself stays in, since that is usually exactly what someone downloading a backup wants.
 */
const ZIP_EXCLUDE_EXT = new Set(['olx', 'olsrc', 'aux', 'log', 'bbl', 'blg', 'fls', 'fdb_latexmk', 'out', 'toc', 'lof', 'lot', 'nav', 'snm', 'bcf', 'dvi', 'xdv', 'spl', 'idx', 'ind', 'ilg', 'glo', 'gls', 'glg', 'acn', 'acr', 'alg', 'ist', 'loa', 'lol', 'thm', 'vrb', 'xcp', 'upa', 'upb', 'synctex']);
api.get('/projects/:project/zip', needProject('view'), async (req, res) => {
  try {
    const project = listProjects().find(p => p.name === req.params.project);
    if (!project) { res.status(404).json({ error: 'not found' }); return; }
    const files = project.files.filter(f => f.kind !== 'dir' && !ZIP_EXCLUDE_EXT.has(path.extname(f.name).slice(1).toLowerCase()) && !isBackupFile(f.name));
    const native = req.query.format === 'lyx';
    const documents = new Map(files.filter(f => native && (f.kind === 'doc' || isDocumentFile(project.name, f.path))).map(f => [f.path, f.path.replace(/\.[^.]+$/, '.lyx')]));
    if (native && !documents.size) { res.status(400).json({ error: 'This project has no LaTeX or Markdown documents to export to LyX' }); return; }
    const entries = await Promise.all(files.filter(f => !native || ![...documents.values()].includes(f.path)).map(async f => {
      if (!documents.has(f.path)) return { name: f.path, data: fs.readFileSync(resolveProjectPath(project.name, f.path)) };
      const doc = await manager.open(`${project.name}/${f.path}`);
      const text = exportLyx(doc.toLyxDocument(), fn => {
        const rel = path.posix.normalize(path.posix.join(path.posix.dirname(f.path), fn));
        const target = documents.get(rel) ?? documents.get(rel + '.tex');
        return target ? path.posix.relative(path.posix.dirname(f.path), target) : undefined;
      });
      return { name: documents.get(f.path)!, data: Buffer.from(text) };
    }));
    const buf = writeZip(entries);
    res.setHeader('Content-Disposition', `attachment; filename="${splitProjectKey(req.params.project).name.replace(/[^A-Za-z0-9._ -]+/g, '-')}${native ? '-lyx' : ''}.zip"`);
    res.setHeader('Content-Type', 'application/zip');
    res.end(buf);
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

/* ------------------------------------------------------------ text files */

const TEXT_MAX = 16 * 1024 * 1024;
const MB = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
/** when a text file's saves were last logged (per person and file): one line per five minutes of editing, every failure */
const textSaveLogged = new Map<string, number>();
function logText(req: express.Request, rel: string, what: string, failed = false): void {
  const line = `[text] ${req.user?.username ?? '?'} → "${req.params.project}": ${rel} ${what}`;
  if (failed) { console.warn(line); return; }
  const k = `${req.user?.id}\0${req.params.project}\0${rel}`, now = Date.now();
  if (now - (textSaveLogged.get(k) ?? 0) < 5 * 60_000) return;
  textSaveLogged.set(k, now);
  if (textSaveLogged.size > 2000) textSaveLogged.clear();
  console.log(line);
}

/** A text file of the project (.tex, .bib, .sty, …) for the built-in text editor. */
api.get('/projects/:project/text/*', needPaths('view', wildPath), (req, res) => {
  try {
    const rel = decodeURIComponent((req.params as any)[0]);
    if (rel.endsWith('.lyx') || isDocumentFile(req.params.project, rel)) { res.status(400).json({ error: 'Documents are opened as documents, not as text' }); return; }
    const abs = resolveProjectPath(req.params.project, rel);
    if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) { res.status(404).json({ error: 'not found' }); return; }
    const st = fs.statSync(abs);
    if (st.size > TEXT_MAX) { logText(req, rel, `not opened: ${MB(st.size)}, more than the text editor takes (${MB(TEXT_MAX)})`, true); res.status(413).json({ error: `file too large for the text editor (${MB(st.size)}; at most ${MB(TEXT_MAX)})` }); return; }
    const buf = fs.readFileSync(abs);
    if (buf.includes(0)) { res.status(415).json({ error: 'not a text file' }); return; }
    res.json({ text: buf.toString('utf8'), mtime: st.mtimeMs, size: st.size, role: req.role ?? 'edit' });
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

/**
 * Save a text file. `mtime` is the modification time the client loaded; if the file changed since
 * (someone else, desktop LyX, git), the save is refused with 409 and the current content.
 */
api.get('/bib/sources', (req, res) => { res.json({ enabled: config.literature, sources: config.literature ? sourcesAvailable() : [], zotero: zoteroStatus(req.user!.id) }); });
/**
 * Literature search for the citation dialog: the open indexes, or the one paper an identifier or a
 * link names (bibsearch.ts, citelinks.ts) — with the account's Zotero library alongside, its items first (zotero.ts).
 */
api.get('/bib/search', async (req, res) => {
  if (!config.literature) { res.status(503).json({ error: 'Literature search is switched off on this server (OVERLYX_LITERATURE=off).' }); return; }
  const q = String(req.query.q ?? '').trim().slice(0, 300);
  if (!q) { res.json({ hits: [] }); return; }
  const refused = searchRefusal(req.user!.id);
  if (refused) { res.status(429).json({ error: refused }); return; }
  const limit = Math.min(25, Number(req.query.limit) || 10);
  const [lit, zot] = await Promise.all([
    searchLiterature(q, limit).then(r => ({ ok: true as const, r }), (e: Error) => ({ ok: false as const, e })),
    // (a link names one paper: Zotero is not asked)
    identify(q) ? null : searchZotero(req.user!.id, q).catch((e: Error) => ({ hits: [] as Hit[], warnings: [`Your Zotero library did not answer: ${e.message}`] })),
  ]);
  if (!lit.ok && !zot?.hits.length) { res.status(502).json({ error: lit.e.message }); return; }
  const mine = zot?.hits ?? [];
  const known = (h: Hit) => mine.some(z => (z.doi && h.doi && z.doi.toLowerCase() === h.doi.toLowerCase()) || normTitle(z.title) === normTitle(h.title));
  res.json({
    hits: [...mine, ...(lit.ok ? lit.r.hits.filter(h => !known(h)) : [])],
    warnings: [...(zot?.warnings ?? []), ...(lit.ok ? lit.r.warnings : [lit.e.message])],
    sources: sourcesAvailable(), zotero: !!zot,
  });
});
/** Add a paper to the project's cited.bib: either a search hit (BibTeX fetched here) or pasted BibTeX. */
api.post('/projects/:project/bib/add', needProject('edit'), async (req, res) => {
  try {
    const project = req.params.project;
    const dir = projectDir(project);
    let bibtex = typeof req.body?.bibtex === 'string' ? req.body.bibtex : '';
    // a reference of the citer's own library (library.ts): the project gets its entry, under its key when free
    const fromLibrary = !bibtex && req.body?.library != null ? bibtexForProject(req.user!.id, Number(req.body.library)) : null;
    if (req.body?.library != null && !bibtex && !fromLibrary) { res.status(404).json({ error: 'That reference is not in your library' }); return; }
    if (fromLibrary) bibtex = fromLibrary.bibtex;
    if (!bibtex && req.body?.hit) {
      if (!config.literature) { res.status(503).json({ error: 'Literature search is switched off on this server.' }); return; }
      bibtex = await bibtexFor(req.body.hit as Hit);
    }
    if (!bibtex.trim()) { res.status(400).json({ error: 'No BibTeX entry given' }); return; }
    if (bibtex.length > 20000) { res.status(413).json({ error: 'BibTeX entry too long' }); return; }
    // the document it is cited in: the entry goes into the cited.bib beside it
    const doc = typeof req.body?.doc === 'string' && req.body.doc.startsWith(project + '/') ? req.body.doc.slice(project.length + 1) : '';
    if (doc) resolveProjectPath(project, doc);   // (inside the project, or it throws)
    const r = addToCitedBib(dir, bibtex, { docDir: doc ? path.posix.dirname(doc) : '', key: fromLibrary?.key, commit: () => touchProject(project, req.user!.id) });
    console.log(`[bib] ${req.user!.username} → "${project}"${doc ? ` (${doc})` : ''}: ${r.existed ? `${r.key} is in ${r.file} already` : `${r.key} added to ${r.file}${r.copiedFrom ? ` (the entry ${r.copiedFrom} has)` : ''}`}`);
    if (!r.existed) logAccess(project, req.user!.id, 'bib-add', `${r.key} → ${r.file}`);
    // fetch the paper's PDF into <project>/pdf/ in the background (additive; open copies only)
    if (config.literature) {
      void fetchPdfForEntry(dir, bibtex, req.body?.hit as Hit | undefined, bytes => assertRoom(project, bytes, 0, "The paper's PDF"))
        .then(saved => { if (saved && !saved.existed) touchProject(project, req.user!.id); })
        .catch(e => console.warn('[pdffetch]', (e as Error).message));
    }
    res.json(r);
  } catch (e) {
    console.warn(`[bib] ${req.user?.username ?? '?'} → "${req.params.project}": could not add a reference — ${(e as Error).message}`);
    res.status(400).json({ error: (e as Error).message });
  }
});

api.put('/projects/:project/text/*', needPaths('edit', wildPath), (req, res) => {
  try {
    const rel = decodeURIComponent((req.params as any)[0]);
    // (a new markdown file may be written as text: it is a document once it exists)
    const newMarkdown = isMarkdownPath(rel) && !fs.existsSync(resolveProjectPath(req.params.project, rel));
    if (rel.endsWith('.lyx') || (!newMarkdown && isDocumentFile(req.params.project, rel))) { res.status(400).json({ error: 'Documents are opened as documents, not as text' }); return; }
    assertWritableRelPath(rel);
    const abs = resolveProjectPath(req.params.project, rel);
    const text = req.body?.text;
    if (typeof text !== 'string') { logText(req, rel, 'not saved: no text in the request', true); res.status(400).json({ error: 'text missing' }); return; }
    if (Buffer.byteLength(text) > TEXT_MAX) { logText(req, rel, `not saved: ${MB(Buffer.byteLength(text))}, more than ${MB(TEXT_MAX)}`, true); res.status(413).json({ error: `file too large (at most ${MB(TEXT_MAX)})` }); return; }
    const expected = typeof req.body?.mtime === 'number' ? req.body.mtime : undefined;
    if (expected !== undefined && fs.existsSync(abs)) {
      const cur = fs.statSync(abs);
      if (Math.abs(cur.mtimeMs - expected) > 1) {
        logText(req, rel, 'not saved: changed on the server since it was loaded (the editor offers both versions)', true);
        res.status(409).json({ error: 'The file was changed on the server since you loaded it', text: fs.readFileSync(abs, 'utf8'), mtime: cur.mtimeMs });
        return;
      }
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    writeFileAtomic(abs, text);
    const st = fs.statSync(abs);
    touchProject(req.params.project, req.user!.id);
    logText(req, rel, `saved (${MB(st.size)})`);
    logAccess(req.params.project, req.user!.id, 'write', rel);
    res.json({ ok: true, mtime: st.mtimeMs, size: st.size });
  } catch (e) {
    logText(req, decodeURIComponent((req.params as any)[0] ?? ''), `not saved: ${(e as Error).message ?? e}`, true);
    res.status(400).json({ error: String(e) });
  }
});

/** Graphics rendered to PNG for the editor (svg/pdf/eps/... converted; png/jpg passed through). */
api.get('/projects/:project/graphics/*', needPaths('view', wildPath), async (req, res) => {
  try {
    const rel = decodeURIComponent((req.params as any)[0]);
    const find = (r: string): string | null => {
      const abs = resolveProjectPath(req.params.project, r);
      if (fs.existsSync(abs)) return abs;
      // \includegraphics{fig} names no extension: the first file graphicx would take
      return path.extname(abs) ? null : ['.pdf', '.png', '.jpg', '.jpeg', '.eps', '.svg'].map(e => abs + e).find(f => fs.existsSync(f)) ?? null;
    };
    let abs = find(rel);
    // not beside the document: where its \graphicspath leads (?alt=, project-relative, in order — the client's figureCandidates)
    for (const alt of ([] as unknown[]).concat(req.query.alt ?? []).slice(0, 8)) {
      if (abs) break;
      if (!reaches(req, req.params.project, String(alt))) continue;
      try { abs = find(String(alt)); } catch { /* outside the project */ }
    }
    if (!abs) { res.status(404).json({ error: 'not found' }); return; }
    const width = Math.min(4000, Math.max(100, Number(req.query.w ?? 1200)));
    const download = req.query.download === '1';
    if (isDirectImage(abs) && !download) { res.sendFile(abs); return; }
    const png = await toPng(abs, width);
    if (download) res.setHeader('Content-Disposition', `attachment; filename="${path.basename(abs, path.extname(abs))}.png"`);
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.sendFile(png);
  } catch (e) { res.status(500).json({ error: String(e) }); }
});

/* -------------------------------------------------------------------- docs */

/** bib files used by a document (filled by the meta route) for the /bib search endpoint */
const bibIndex = new Map<string, { files: string[]; fallbackProject: string | null; docDir?: string }>();
/**
 * Entries of a .bib file offered to a document that has no bibliography of its own (every .bib file of
 * the project): each says which file it is in, relative to the document and without `.bib` — what the
 * citation dialog's Insert puts into the bibliography it adds (client commands.ts insertCiteWithBibliography).
 */
const bibFrom = (abs: string, docDir: string | undefined) => {
  const file = docDir ? path.relative(docDir, abs).split(path.sep).join('/').replace(/\.bib$/, '') : undefined;
  return cachedBib(abs).map(e => (file ? { ...e, file } : e));
};

/** Search the bibliography of a document: ?q=words (matches key/author/year/title) or ?keys=a,b */
api.get('/docs/*/bib', needDoc('view'), async (req, res) => {
  try {
    const id = docId(req);
    if (!bibIndex.has(id)) { await manager.open(id); }
    let idx = bibIndex.get(id);
    if (!idx) {
      // metadata not requested yet in this process: use all .bib files of the project
      const doc = await manager.open(id);
      idx = { files: [], fallbackProject: doc.project, docDir: path.dirname(path.join(projectDir(doc.project), doc.relPath)) };
    }
    let entries: ReturnType<typeof parseBibtex> = [];
    const proj = projectDir(projectOfDoc(id));
    // (someone with only a folder of the project: the bibliographies in it)
    const seen = (abs: string) => reaches(req, projectOfDoc(id), path.relative(proj, abs));
    for (const f of idx.files) if (seen(f)) entries.push(...cachedBib(f));
    if (!entries.length && idx.fallbackProject) {
      for (const f of listProjects().find(p => p.name === idx!.fallbackProject)?.files ?? []) if (f.kind === 'bib' && !isBackupFile(f.name) && reaches(req, idx.fallbackProject, f.path)) entries.push(...bibFrom(path.join(proj, f.path), idx.docDir));
    }
    const keysSeen = new Set<string>();
    entries = entries.filter(e => (keysSeen.has(e.key) ? false : (keysSeen.add(e.key), true)));
    const keys = String(req.query.keys ?? '').split(',').map(k => k.trim()).filter(Boolean);
    if (keys.length) { res.json({ entries: entries.filter(e => keys.includes(e.key)), total: entries.length }); return; }
    const terms = String(req.query.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const limit = Math.min(500, Number(req.query.limit ?? 100) || 100);
    const hits = terms.length
      ? entries.filter(e => terms.every(t => e.key.toLowerCase().includes(t) || (e.fields?.author ?? '').toLowerCase().includes(t) || e.authorShort.toLowerCase().includes(t) || e.year.includes(t) || e.title.toLowerCase().includes(t)))
      : entries;
    res.json({ entries: hits.slice(0, limit), total: entries.length, matches: hits.length });
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

/** Document metadata for the editor: class, layouts, macros, bib entries, labels, authors. */
api.get('/docs/*/meta', needDoc('view'), async (req, res) => {
  const t0 = performance.now();
  const timings: Record<string, number> = {};
  let tPrev = t0;
  const lap = (name: string) => { const t = performance.now(); timings[name] = Math.round(t - tPrev); tPrev = t; };
  try {
    const id = docId(req);
    const doc = await manager.open(id);
    lap('open');
    // the document's part (its state, the project's files): in the document worker
    const m = await doc.metaAsync();
    lap('doc');
    const proj = projectDir(doc.project);
    const docDir = path.dirname(path.join(proj, m.master ? m.master.slice(doc.project.length + 1) : doc.relPath));
    const safe = (fn: string) => { const abs = path.resolve(docDir, fn); return abs.startsWith(proj) ? abs : null; };
    // someone with only a folder of the project sees the files in it, nothing else
    const shown = (rel: string) => reaches(req, doc.project, rel);
    const bibFiles = new Set(m.bibFiles), citedKeys = new Set(m.citedKeys);
    const bib: (ReturnType<typeof parseBibtex>[number] & { file?: string })[] = [];
    for (const f of bibFiles) {
      const abs = safe(f.endsWith('.bib') ? f : f + '.bib');
      if (abs && fs.existsSync(abs) && shown(path.relative(proj, abs))) bib.push(...cachedBib(abs));
    }
    const files = (listProjects().find(p => p.name === doc.project)?.files ?? []).filter(f => shown(f.path));
    // also offer all .bib files of the project when none is referenced
    if (!bib.length) {
      for (const f of files) {
        if (f.kind === 'bib' && !isBackupFile(f.name)) bib.push(...bibFrom(path.join(proj, f.path), docDir));
      }
    }
    lap('bib');
    if (req.query.debug) console.log('meta', id, { ...m.timings, ...timings }, 'total', Math.round(performance.now() - t0), 'ms');
    // de-duplicate bibliography entries by key; large bibliographies are searched through /bib instead of shipped whole
    const seenKeys = new Set<string>();
    const bibAll = bib.filter(e => (seenKeys.has(e.key) ? false : (seenKeys.add(e.key), true)));
    const bibUnique = bibAll.length > 400 ? bibAll.filter(e => citedKeys.has(e.key)) : bibAll;
    bibIndex.set(id, { files: [...bibFiles].map(f => safe(f.endsWith('.bib') ? f : f + '.bib')).filter((x): x is string => !!x), fallbackProject: bibFiles.size ? null : doc.project, docDir });
    res.json({
      id, project: doc.project, path: doc.relPath, master: m.master,
      format: m.format,
      ...(m.article ? { article: m.article } : {}),
      role: req.role ?? 'edit',
      labels: m.labels,
      textclass: m.textclass, modules: m.modules,
      availableModules: describeModules(config.layoutDir, req.partial ? [docDir] : [proj, docDir]),
      language: m.language,
      useRefstyle: m.useRefstyle,
      citeEngine: m.citeEngine,
      citeEngineType: m.citeEngineType,
      trackingChanges: m.trackingChanges,
      bibTotal: bibAll.length,
      secnumdepth: m.secnumdepth,
      tocdepth: m.tocdepth,
      authors: m.authors,
      macros: m.macros,
      macroList: m.macroList,
      bib: bibUnique.slice(0, 30000).map(e => ({ key: e.key, author: e.authorShort, year: e.year, title: e.title, ...(e.file ? { file: e.file } : {}) })),
      layouts: m.layouts, flexInsets: m.flexInsets,
      graphicsPath: m.graphicsPath,
      files,
      health: m.health,
    });
  } catch (e) {
    // the editor stays read-only until this answers: why it did not belongs in the log (a pause was logged when it began)
    if (!(e instanceof DocumentPaused)) console.error(`[docs] ${docId(req)}: the editor's metadata failed: ${e instanceof Error ? e.message : String(e)}`);
    res.status(400).json({ error: String(e) });
  }
});

/** Mend mechanically-fixable structural damage (managed-block markers) left by an external edit. */
/** A web page (a deliverable) made an article: written in the document editor from now on (docs.ts makeArticle). */
api.post('/docs/*/as-article', needDoc('edit'), async (req, res) => {
  try {
    if (!atLeast(req.role, 'edit')) { res.status(403).json({ error: 'view-only' }); return; }
    const id = docId(req);
    if (!isHtmlPath(id)) { res.status(400).json({ error: 'not an HTML page' }); return; }
    await manager.makeArticle(id, req.user!.name);
    res.json({ ok: true, id });
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

api.post('/docs/*/repair', needDoc('edit'), async (req, res) => {
  try {
    if (!atLeast(req.role, 'edit')) { res.status(403).json({ error: 'view-only' }); return; }
    const doc = await manager.open(docId(req));
    res.json(doc.repair());
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

/** Parse a LaTeX fragment against this document's own preamble (pasting LaTeX text into the
 *  editor): the ProseMirror blocks to insert. Nothing is written — the client inserts them. */
api.post('/docs/*/clip', needDoc('edit'), async (req, res) => {
  try {
    if (!atLeast(req.role, 'edit')) { res.status(403).json({ error: 'view-only' }); return; }
    const latex = String(req.body?.latex ?? '');
    if (!latex.trim() || latex.length > 256 * 1024) { res.status(400).json({ error: 'no LaTeX' }); return; }
    const doc = await manager.open(docId(req));
    const r = parseFragmentText(latex, doc.project, doc.relPath, doc.getMeta().headerLines);
    res.json({ blocks: (lyxToPm(r.doc) as { content?: unknown[] }).content ?? [], warnings: r.warnings });
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

/** Ask the configured OpenRouter model to propose a fix for structural damage the mechanical
 *  repair can't handle. Never applied automatically — see POST .../ai-repair/apply. */
api.post('/docs/*/ai-repair', needDoc('edit'), async (req, res) => {
  try {
    if (!atLeast(req.role, 'edit')) { res.status(403).json({ error: 'view-only' }); return; }
    if (!config.openrouter.apiKey) { res.status(503).json({ error: 'AI repair is not configured on this server (OPENROUTER_API_KEY is unset).' }); return; }
    const uid = req.user!.id, HOUR = 3600_000, DAY = 24 * HOUR;
    if (!aiAllow(`repair:${uid}`, config.ai.repairsPerHour, HOUR) || !aiAllow(`repair-day:${uid}`, config.ai.repairsPerDay, DAY) || !aiAllow('repair-day', config.ai.repairsPerDayTotal, DAY)) {
      res.status(429).json({ error: 'That is the limit of AI repairs for now — try again later, or fix the document by hand.' }); return;
    }
    const doc = await manager.open(docId(req));
    const original = doc.fileText ?? await doc.textAsync();
    const issues = doc.health();
    const proposed = await requestAiRepair(original, issues);
    res.json({ original, proposed, issues });
  } catch (e) { res.status(e instanceof AiRepairError ? 502 : 400).json({ error: (e as Error).message ?? String(e) }); }
});

/** Apply an AI-proposed fix once the user has approved it in the merge editor. */
api.post('/docs/*/ai-repair/apply', needDoc('edit'), async (req, res) => {
  try {
    if (!atLeast(req.role, 'edit')) { res.status(403).json({ error: 'view-only' }); return; }
    const { original, proposed } = req.body ?? {};
    if (typeof original !== 'string' || typeof proposed !== 'string') { res.status(400).json({ error: 'original/proposed missing' }); return; }
    const doc = await manager.open(docId(req));
    const r = doc.applyAiRepair(proposed, original);
    if (!r.ok) { res.status(409).json({ error: r.error }); return; }
    res.json({ ok: true, remaining: r.remaining });
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

/* ---------------------------------------------------------- AI assistance (ai.ts) */

/** Whether ⌘K rewriting / autocomplete can work on this server (a key is configured) and with which models; `speech`: what can transcribe this account's spoken comments (Whisper on its own OpenAI key or the server's, Gemini). */
api.get('/ai/status', (req, res) => {
  // (a guest gets none of it: the server's keys are for accounts — guests.ts)
  if (req.user!.guest) { res.json({ ...aiStatus(), available: false, guest: true, speech: { ...speechOptions(), whisper: null, gemini: false } }); return; }
  res.json({ ...aiStatus(req.user!), speech: speechOptions(req.user?.id) });
});

/** The math keyboard's pen: handwriting (a PNG) read as LaTeX — up to three readings, most likely first; `notes`: the lasso's Convert to text, read as text with $…$ math. */
api.post('/ai/ink', async (req, res) => {
  try {
    if (!aiAvailable()) { res.status(503).json({ error: 'Handwriting recognition is not configured on this server (OPENROUTER_API_KEY is unset).' }); return; }
    if (!aiAllow(`ink:${req.user!.id}`, config.ai.inkPerMinute)) { res.status(429).json({ error: 'Too much handwriting at once — wait a moment.' }); return; }
    const body = req.body ?? {};
    const ac = new AbortController();
    req.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const candidates = await recognizeInk({ image: String(body.image ?? ''), before: typeof body.before === 'string' ? body.before : undefined, after: typeof body.after === 'string' ? body.after : undefined, text: body.text === true, notes: body.notes === true, model: body.model, user: req.user! }, ac.signal);
    res.json({ candidates });
  } catch (e) {
    if (e instanceof AiError) { if (e.status !== 499) res.status(e.status).json({ error: e.message }); return; }
    res.status(400).json({ error: (e as Error).message ?? String(e) });
  }
});

/** The emoji keyboard's Make an emoji…: a description and example emoji (PNG) → a new emoji in their style (emojimake.ts, the account's own OpenAI key). */
api.post('/ai/emoji', async (req, res) => {
  try {
    if (!aiAllow(`emoji:${req.user!.id}`, 30, 3600_000)) { res.status(429).json({ error: 'That is the limit of new emoji for now — try again later.' }); return; }
    const ac = new AbortController();
    req.on('close', () => { if (!res.writableEnded) ac.abort(); });
    res.json(await makeEmoji({ description: req.body?.description, font: req.body?.font, examples: req.body?.examples }, req.user!.id, ac.signal));
  } catch (e) {
    if (e instanceof AiError) { if (e.status !== 499) res.status(e.status).json({ error: e.message }); return; }
    res.status(400).json({ error: (e as Error).message ?? String(e) });
  }
});

/**
 * The comment pen's push to talk: a recording (base64) put into words — its stretches at their seconds.
 * `engine` 'whisper' (OpenAI's Whisper on the account's own OpenAI key, else the server's; the browser's
 * webm / mp4 as it is) or 'gemini' (the server's OpenRouter model; 16 kHz WAV); one the account does
 * not have falls back to the other (ai.ts pickSpeech). The answer says which one heard it.
 */
api.post('/ai/transcribe', async (req, res) => {
  try {
    const engine = pickSpeech(req.body?.engine, speechOptions(req.user!.id));
    if (!engine) { res.status(503).json({ error: 'Speech recognition is not set up on this server: an OpenAI API key for Whisper (yours, from the model menu in Settings ▸ AI) or the server’s OPENROUTER_API_KEY.' }); return; }
    if (!aiAllow(`speech:${req.user!.id}`, config.ai.speechPerHour, 3600_000)) { res.status(429).json({ error: 'That is the limit of spoken comments for now — try again later.' }); return; }
    const ac = new AbortController();
    req.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const audio = { audio: String(req.body?.audio ?? ''), lang: req.body?.lang };
    res.json({ said: engine === 'whisper' ? await transcribeWhisper(audio, req.user!.id, ac.signal) : await transcribeSpeech(audio, ac.signal), engine });
  } catch (e) {
    if (e instanceof AiError) { if (e.status !== 499) res.status(e.status).json({ error: e.message }); return; }
    res.status(400).json({ error: (e as Error).message ?? String(e) });
  }
});

/** ⌘J: a message about the selected passage (or a formula): a replacement, which the client previews, or the answer to a question. */
api.post('/docs/*/ai/rewrite', needDoc('edit'), async (req, res) => {
  try {
    if (!atLeast(req.role, 'edit')) { res.status(403).json({ error: 'view-only' }); return; }
    const body = req.body ?? {};
    // the picker's choice: the server's key (needs it configured) or one of the account's own providers
    if (usesServerKey(pickRoute(body.model, config.ai.model, req.user!)) && !aiAvailable()) { res.status(503).json({ error: 'AI assistance is not configured on this server (OPENROUTER_API_KEY is unset) — choose one of your own providers in the model menu.' }); return; }
    if (!aiAllow(`rewrite:${req.user!.id}`, config.ai.rewritesPerMinute)) { res.status(429).json({ error: 'Too many AI requests — wait a moment.' }); return; }
    if (typeof body.instruction !== 'string') { res.status(400).json({ error: 'instruction missing' }); return; }
    const doc = await manager.open(docId(req));
    const ac = new AbortController();
    req.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const r = await aiRewrite(doc, { instruction: body.instruction, content: Array.isArray(body.content) ? body.content : [], layout: typeof body.layout === 'string' ? body.layout : undefined, before: typeof body.before === 'string' ? body.before : undefined, after: typeof body.after === 'string' ? body.after : undefined, model: body.model, user: req.user!, math: body.math && typeof body.math.latex === 'string' ? body.math : undefined, source: body.source && typeof body.source.text === 'string' ? { text: String(body.source.text).slice(0, 30000), before: typeof body.source.before === 'string' ? body.source.before : undefined, after: typeof body.source.after === 'string' ? body.source.after : undefined } : undefined, history: Array.isArray(body.history) ? body.history.slice(-HISTORY_MAX).map((h: any) => ({ instruction: String(h?.instruction ?? '').slice(0, 1000), tex: String(h?.tex ?? '').slice(0, 8000), ...(typeof h?.answer === 'string' ? { answer: h.answer.slice(0, 8000) } : {}) })) : undefined }, ac.signal);
    res.json(r);
  } catch (e) {
    if (e instanceof AiError) { if (e.status !== 499) res.status(e.status).json({ error: e.message }); return; }
    res.status(400).json({ error: (e as Error).message ?? String(e) });
  }
});

/** The account's own AI (linkedai.ts: the Agent panel's ChatGPT sign-in, or a listening MCP agent): its name, null when none is linked. */
api.get('/ai/linked', (req, res) => { res.json({ via: linkedAi(req.user!)?.via ?? null }); });

/** A place of an offline merge (editor plugins/mergereview.ts): one version of the paragraph made from both — by the account's own AI, never the server's key. */
api.post('/docs/*/ai/merge', needDoc('edit'), async (req, res) => {
  try {
    if (!atLeast(req.role, 'edit')) { res.status(403).json({ error: 'view-only' }); return; }
    const ai = linkedAi(req.user!);
    if (!ai) { res.status(409).json({ error: 'No AI is linked to your account: sign in with ChatGPT in the Agent panel, or connect an agent.' }); return; }
    if (!aiAllow(`merge:${req.user!.id}`, 10)) { res.status(429).json({ error: 'Too many requests — wait a moment.' }); return; }
    const body = req.body ?? {};
    const doc = await manager.open(docId(req));
    const layout = typeof body.layout === 'string' ? body.layout : 'Standard';
    const current = selectionToTex(doc, Array.isArray(body.current) ? body.current : [], layout).slice(0, 20000);
    const offline = selectionToTex(doc, Array.isArray(body.offline) ? body.offline : [], layout).slice(0, 20000);
    if (!current && !offline) { res.status(400).json({ error: 'nothing to combine' }); return; }
    const ac = new AbortController();
    req.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const r = await combineVersions(req.user!, ai, { current, offline, name: String(body.name ?? 'a co-author').slice(0, 80), before: String(body.before ?? '').slice(0, 800), after: String(body.after ?? '').slice(0, 800) }, ac.signal);
    res.json({ tex: r.merged, nodes: texToPm(doc, r.merged), note: r.note, via: ai.via });
  } catch (e) {
    if (e instanceof AiError) { if (e.status !== 499) res.status(e.status).json({ error: e.message }); return; }
    if (!res.headersSent) res.status(502).json({ error: (e as Error).message ?? String(e) });
  }
});

/** Autocomplete: a short continuation at the cursor (text: parsed nodes for the ghost; math: LaTeX). */
api.post('/docs/*/ai/complete', needDoc('edit'), async (req, res) => {
  try {
    if (!atLeast(req.role, 'edit')) { res.status(403).json({ error: 'view-only' }); return; }
    const body = req.body ?? {};
    // (never on the server's key: a request every few keystrokes is the writer's own bill — ai.ts completionRoute)
    completionRoute(body.model, req.user!);
    if (!aiAllow(`complete:${req.user!.id}`, config.ai.completionsPerMinute)) { res.status(429).json({ error: 'Too many completion requests — wait a moment.' }); return; }
    const kind = body.kind === 'math' ? 'math' : 'text';
    const doc = await manager.open(docId(req));
    const ac = new AbortController();
    req.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const r = await aiComplete(doc, { kind, before: String(body.before ?? ''), after: String(body.after ?? ''), formula: typeof body.formula === 'string' ? body.formula : undefined, paragraph: typeof body.paragraph === 'string' ? body.paragraph : undefined, model: body.model, user: req.user! }, ac.signal);
    res.json(r);
  } catch (e) {
    if (e instanceof AiError) { if (e.status !== 499) res.status(e.status).json({ error: e.message }); return; }
    res.status(400).json({ error: (e as Error).message ?? String(e) });
  }
});

/** The document's LaTeX source (what the file on disk contains once saved); `?map=1`: as JSON with the source map (paragraph → character range). */
/** A raw LaTeX object of a layout page, typeset with the document's preamble (snippets.ts): the URL of its SVG. */
api.post('/docs/*/snippet', needDoc('view'), async (req, res) => {
  try {
    const latex = String(req.body?.latex ?? '');
    const w = Number(req.body?.w), h = Number(req.body?.h);
    if (!latex.trim() || latex.length > 64 * 1024 || !(w > 0) || !(h > 0)) { res.status(400).json({ error: 'bad snippet' }); return; }
    // (viewers see the document's own objects: what a build of it typesets)
    const key = await snippetSvg(docId(req), latex, w, h, { ownOnly: !atLeast(req.role, 'edit') });
    res.json({ url: `/api/snippets/${key}.svg` });
  } catch (e) { res.status(e instanceof SnippetRefused ? 403 : 422).json({ error: String((e as Error).message ?? e) }); }
});
api.get('/snippets/:key.svg', (req, res) => {
  const f = snippetFile(String(req.params.key));
  if (!f) { res.status(404).end(); return; }
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.type('image/svg+xml').sendFile(f);
});

api.get('/docs/*/tex', needDoc('view'), async (req, res) => {
  try {
    const doc = await manager.open(docId(req));
    if (req.query.map === '1') { res.json(await doc.textMapAsync()); return; }
    const text = await doc.textAsync();
    res.setHeader('Content-Type', 'application/x-tex; charset=utf-8');
    if (req.query.download === '1') res.setHeader('Content-Disposition', `attachment; filename="${path.basename(doc.relPath)}"`);
    res.send(text);
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

api.get('/docs/*/lyx', needDoc('view'), async (req, res) => {
  try {
    const doc = await manager.open(docId(req));
    res.attachment(path.basename(doc.relPath).replace(/\.[^.]+$/, '.lyx'));
    res.type('application/x-lyx').send(exportLyx(doc.toLyxDocument()));
  } catch (e) { res.status(400).json({ error: (e as Error).message }); }
});

/** The headings of a document from its file on disk (no parse, no loading): the document panel's outline of documents that are not open. */
api.get('/docs/*/outline', needDoc('view'), (req, res) => {
  try {
    const id = docId(req);
    const { project, path: rel } = splitDocId(id);
    const abs = resolveProjectPath(project, rel);
    if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) { res.status(404).json({ error: 'not found' }); return; }
    const st = fs.statSync(abs);
    const text = fs.readFileSync(abs, 'utf8');
    const depth = /\\setcounter\{secnumdepth\}\{(-?\d+)\}/.exec(text);
    res.json({ headings: texHeadings(text, depth ? Number(depth[1]) : 3), mtime: st.mtimeMs });
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

/** Replace the document by LaTeX source edited by hand (applied as a diff: untouched paragraphs keep their identity). */
api.post('/docs/*/source', needDoc('edit'), async (req, res) => {
  try {
    const text = req.body?.text;
    if (typeof text !== 'string') { res.status(400).json({ error: 'text missing' }); return; }
    if (text.length > 20_000_000) { res.status(413).json({ error: 'too large' }); return; }
    const doc = await manager.open(docId(req));
    const warnings = await doc.loadText(text, 'source');
    doc.scheduleSave();
    res.json({ ok: true, warnings });
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

/** Import a .lyx file of the project (and the children it includes) into .tex documents next to it. */
api.post('/projects/:project/import', needProject('edit'), async (req, res) => {
  try {
    const rel = String(req.body?.path ?? '');
    if (!/\.lyx$/i.test(rel) || rel.includes('..')) { res.status(400).json({ error: 'a .lyx file of the project is expected' }); return; }
    const abs = resolveProjectPath(req.params.project, rel);
    if (!fs.existsSync(abs)) { res.status(404).json({ error: 'not found' }); return; }
    const r = await importLyxFile(req.params.project, rel, toPdf);
    touchProject(req.params.project, req.user!.id);
    res.json(r);
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

/** Admin: start a fresh collaboration history for a document (see DocManager.reset). */
api.post('/docs/*/reset', needDoc('edit'), async (req, res) => {
  if (!req.user?.isAdmin) { res.status(403).json({ error: 'admin only' }); return; }
  try { await manager.reset(docId(req)); res.json({ ok: true }); } catch (e) { res.status(400).json({ error: String(e) }); }
});

api.post('/docs/*/save', needDoc('edit'), async (req, res) => {
  try {
    const doc = await manager.open(docId(req));
    const ok = await doc.saveToFile();
    res.json({ ok });
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

/** The document settings (header lines) — for clients that need the master's settings. */
api.get('/docs/*/header', needDoc('view'), async (req, res) => {
  try { const doc = await manager.open(docId(req)); res.json({ headerLines: doc.getMeta().headerLines }); }
  catch (e) { res.status(400).json({ error: String(e) }); }
});

/** Update header (document settings): full header lines list, or preamble text. */
/** Header updates are read-modify-write on one value: run them one at a time per document. */
const headerQueue = new Map<string, Promise<unknown>>();
api.post('/docs/*/header', needDoc('edit'), async (req, res) => {
  const id = docId(req);
  const prev = headerQueue.get(id) ?? Promise.resolve();
  const job = prev.catch(() => {}).then(async () => {
  try {
    const doc = await manager.open(id);
    const meta = doc.getMeta();
    let lines: string[] = [...meta.headerLines];
    if (Array.isArray(req.body?.headerLines)) lines = req.body.headerLines.map(String);
    if (typeof req.body?.preamble === 'string') {
      const start = lines.indexOf('\\begin_preamble');
      const content = req.body.preamble.replace(/\r\n/g, '\n').split('\n');
      if (start >= 0) { const end = lines.indexOf('\\end_preamble', start); lines.splice(start + 1, end - start - 1, ...content); }
      else { const idx = lines.findIndex(l => l.startsWith('\\textclass')); lines.splice(idx + 1, 0, '\\begin_preamble', ...content, '\\end_preamble'); }
    }
    if (req.body?.set && typeof req.body.set === 'object') {
      for (const [k, v] of Object.entries(req.body.set as Record<string, string>)) {
        const i = lines.findIndex(l => l === '\\' + k || l.startsWith('\\' + k + ' '));
        if (i >= 0) lines[i] = `\\${k} ${v}`; else lines.push(`\\${k} ${v}`);
      }
    }
    lines = markEditedSettings(meta.headerLines, lines, Object.keys(req.body?.set ?? {}));
    doc.ydoc.transact(() => { doc.meta.set('header', JSON.stringify(lines)); }, 'header');
    res.json({ ok: true, headerLines: lines });
  } catch (e) { res.status(400).json({ error: String(e) }); }
  });
  headerQueue.set(id, job);
  await job;
  if (headerQueue.get(id) === job) headerQueue.delete(id);
});

/**
 * A markdown document's typesetting (core md/typesetting.ts): its front matter's keys — GET them, or
 * POST `{ set: { key: value | null } }` (null takes a key out). The front matter is rewritten around
 * them (the rest stays as written) and the settings it amounts to follow, in one change: the editor
 * shows the fonts, numbering and headings at once, and the file is saved with the new front matter.
 */
api.get('/docs/*/frontmatter', needDoc('view'), async (req, res) => {
  try { res.json(await markdownStyle(docId(req))); }
  catch (e) { res.status(400).json({ error: (e as Error).message ?? String(e) }); }
});
api.post('/docs/*/frontmatter', needDoc('edit'), async (req, res) => {
  const id = docId(req);
  const prev = headerQueue.get(id) ?? Promise.resolve();
  const job = prev.catch(() => {}).then(async () => {
    try {
      const set = req.body?.set;
      if (!set || typeof set !== 'object') { res.status(400).json({ error: 'nothing to set' }); return; }
      res.json({ ok: true, ...(await setMarkdownStyle(id, set as Record<string, unknown>)) });
    } catch (e) { res.status(400).json({ error: (e as Error).message ?? String(e) }); }
  });
  headerQueue.set(id, job);
  await job;
  if (headerQueue.get(id) === job) headerQueue.delete(id);
});

/**
 * A local copy kept by an editor of the CRDT's old model (its whole Yjs state, client
 * editor/legacycopy.ts): its offline edits merged into the document (docs.ts legacyMerge).
 */
api.post('/docs/*/legacy-merge', needDoc('edit'), express.raw({ type: 'application/octet-stream', limit: '64mb' }), async (req, res) => {
  try {
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || !body.length) { res.status(400).json({ error: 'a Yjs state is expected' }); return; }
    const r = await manager.legacyMerge(docId(req), new Uint8Array(body), req.user!.name);
    console.log(`[docs] legacy copy of ${docId(req)} from ${req.user!.name}: ${r.merged ? 'merged' : r.reason}`);
    res.json(r);
  } catch (e) {
    console.error('[docs] legacy merge failed', e);
    res.status(400).json({ error: String(e) });
  }
});

/* ---------------------------------------------------------------- versions */

api.get('/docs/*/versions', needDoc('view'), (req, res) => {
  res.json({ versions: manager.listVersions(docId(req)) });
});
api.post('/docs/*/versions', needDoc('edit'), async (req, res) => {
  try {
    // `lyx` = explicit content (a client's offline edits that could not be merged), else the current state
    const lyx = typeof req.body?.lyx === 'string' && req.body.lyx.length < 20_000_000 ? req.body.lyx : undefined;
    const id = await manager.createVersion(docId(req), String(req.body?.name ?? 'version'), req.user!.name, lyx ? 'offline' : 'manual', lyx);
    res.json({ id });
  } catch (e) { res.status(400).json({ error: String(e) }); }
});
api.get('/docs/*/versions/:vid', needDoc('view'), (req, res) => {
  const v = manager.getVersion(docId(req), Number(req.params.vid));
  if (!v) { res.status(404).json({ error: 'not found' }); return; }
  res.json(v);
});
api.post('/docs/*/versions/:vid/restore', needDoc('edit'), async (req, res) => {
  try { await manager.restoreVersion(docId(req), Number(req.params.vid), req.user!.name); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: String(e) }); }
});
// the History pane (history.ts): name a version, restore one part of it, the project's versions across files
api.patch('/docs/*/versions/:vid', needDoc('edit'), (req, res) => {
  try { res.json({ ok: nameVersion(docId(req), Number(req.params.vid), String(req.body?.name ?? '')) }); }
  catch (e) { res.status(e instanceof HistoryError ? e.status : 400).json({ error: (e as Error).message }); }
});
api.post('/docs/*/versions/:vid/part', needDoc('edit'), async (req, res) => {
  const b = req.body ?? {};
  if (typeof b.cur !== 'string' || typeof b.text !== 'string' || !Number.isInteger(b.at) || b.cur.length + b.text.length > 20_000_000) { res.status(400).json({ error: 'at, cur and text expected' }); return; }
  try { res.json(await replacePassage(docId(req), { at: b.at, cur: b.cur, text: b.text })); }
  catch (e) { res.status(e instanceof HistoryError ? e.status : 400).json({ error: (e as Error).message }); }
});
api.get('/projects/:project/history', needProject('view'), (req, res) => {
  res.json(projectHistory(req.params.project));
});
api.get('/projects/:project/history/git', needProject('view'), async (req, res) => {
  try { res.json({ commits: await gitChanges(req.params.project) }); } catch (e) { res.status(400).json({ error: String(e) }); }
});
api.get('/projects/:project/history/git/:hash/file', needProject('view'), async (req, res) => {
  const data = await gitFileAt(req.params.project, req.params.hash, String(req.query.path ?? ''), req.query.parent === '1');
  if (!data) { res.status(404).json({ error: 'not in that commit' }); return; }
  res.setHeader('Cache-Control', 'no-store');
  res.type('text/plain; charset=utf-8').send(data);
});
api.post('/projects/:project/history/git/:hash/restore', needProject('edit'), async (req, res) => {
  try { await restoreDeletedFile(req.params.project, req.params.hash, String(req.body?.path ?? ''), req.user!.id); res.json({ ok: true }); }
  catch (e) { res.status(e instanceof HistoryError ? e.status : 400).json({ error: (e as Error).message }); }
});
api.delete('/docs/*/versions/:vid', needDoc('edit'), (req, res) => {
  db.prepare('DELETE FROM versions WHERE id = ? AND doc_id = ?').run(Number(req.params.vid), docId(req));
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ export */

api.post('/docs/*/export', needDoc('view', { built: true }), async (req, res) => {
  try {
    const id = docId(req);
    if (!docPathOf(id)) { res.status(400).json({ error: 'A project has no PDF of its own: open one of its documents to build it' }); return; }
    const format = String(req.body?.format ?? 'pdf');
    const engine = 'overlyx';
    if (format === 'tex') {
      const r = await exportTex(id, { into: texExportDir(id) });
      res.json({ ok: true, tex: r.tex, warnings: r.warnings });
      return;
    }
    logAccess(projectOfDoc(id), req.user!.id, 'build', docPathOf(id));
    if (req.body?.wait) {
      // synchronous variant (scripts): wait for the build to finish
      const r = await buildPdf(id, { engine, requestedBy: req.user!.name });
      res.json({ ok: r.ok, log: r.log, warnings: r.warnings, pdf: r.pdfPath ? `/api/docs/${encodeURIComponent(id)}/pdf?t=${Date.now()}` : null, tex: r.tex });
      return;
    }
    // background job: returns at once, poll GET /build for progress and the result
    const job = requestBuild(id, engine, req.user!.name, { auto: req.body?.auto === true });
    res.json({ ok: true, job: publicJob(job) });
  } catch (e) { res.status(500).json({ error: String(e) }); }
});

api.post('/docs/*/export/cancel', needDoc('view', { built: true }), (req, res) => {
  res.json({ ok: cancelBuild(docId(req)) });
});

api.get('/docs/*/pdf', needDoc('view', { built: true }), (req, res) => {
  const b = lastBuild(docId(req));
  if (!b?.pdf_path || !isRegularFileAt(b.pdf_path)) { res.status(404).json({ error: 'no pdf built yet' }); return; }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Cache-Control', 'no-store');
  if (req.query.download === '1') res.setHeader('Content-Disposition', `attachment; filename="${path.basename(b.pdf_path)}"`);
  if (!sendFileAt(res, b.pdf_path)) { res.removeHeader('Content-Disposition'); res.status(404).json({ error: 'no pdf built yet' }); }
});

/** SyncTeX forward search: the PDF boxes of a line (1-based) of the .tex as built (`?line=`). */
api.get('/docs/*/synctex/view', needDoc('view', { built: true }), async (req, res) => {
  const line = Number(req.query.line), column = Number(req.query.column ?? 0);
  if (!Number.isFinite(line) || line < 1) { res.status(400).json({ error: 'line required' }); return; }
  try { res.json({ boxes: await synctexView(docId(req), Math.floor(line), Number.isFinite(column) ? column : 0) }); }
  catch (e) { res.status(500).json({ error: String(e) }); }
});
/** SyncTeX inverse search: the source line under a point of the PDF (`?page=&x=&y=`, points from the page's top-left). */
api.get('/docs/*/synctex/edit', needDoc('view', { built: true }), async (req, res) => {
  const page = Number(req.query.page), x = Number(req.query.x), y = Number(req.query.y);
  if (!(page >= 1) || !Number.isFinite(x) || !Number.isFinite(y)) { res.status(400).json({ error: 'page, x, y required' }); return; }
  try { res.json(await synctexEdit(docId(req), Math.floor(page), x, y) ?? { line: null }); }
  catch (e) { res.status(500).json({ error: String(e) }); }
});

/** The Pages view: where each page of the last build begins in the built .tex, with the pages' geometry (core pagebreaks.ts); null before a build. */
api.get('/docs/*/synctex/pages', needDoc('view', { built: true }), async (req, res) => {
  try { res.json({ breaks: await synctexPages(docId(req)) }); }
  catch (e) { res.status(500).json({ error: String(e) }); }
});

/** The user's folded sections of a document (client editor/plugins/fold.ts): per user, on every browser. */
api.get('/docs/*/folds', needDoc('view'), (req, res) => { res.json(docFolds(req.user!.id, docId(req))); });
api.put('/docs/*/folds', needDoc('view'), (req, res) => { res.json(setDocFolds(req.user!.id, docId(req), req.body?.folds, req.body?.at)); });
/** Where the user was in a document — a deck's slide (client deliverable/slidememory.ts): it reopens there, on every browser. */
api.get('/docs/*/place', needDoc('view'), (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json(docPlace(req.user!.id, docId(req))); });
api.put('/docs/*/place', needDoc('view'), (req, res) => { res.json(setDocPlace(req.user!.id, docId(req), req.body?.slide, req.body?.at)); });
/** A file shown without a connection of its own (the text editor, the PDF viewer; client app/lastfile.ts) counts as opened: its project reopens on it. */
api.put('/docs/*/opened', needDoc('view'), (req, res) => { markDocOpened(req.user!.id, docId(req), req.body?.view === 'pdf' ? 'pdf' : 'text'); res.json({ ok: true }); });

/**
 * Last build result + the current job (running / queued / just finished), for the PDF panel.
 * `pdf_at` is when the PDF file was written (a failed build can leave the previous PDF), `now` the
 * server's clock — the client shows the PDF's age with it, whatever its own clock says.
 */
api.get('/docs/*/build', needDoc('view', { built: true }), (req, res) => {
  const id = docId(req);
  const b = lastBuild(id);
  const job = currentJob(id);
  const tex = req.query.tex === '1' && b?.tex_path ? readFileAt(b.tex_path, 16 * 1024 * 1024)?.toString('utf8') : undefined;
  let pdfAt: number | null = null;
  try { if (b?.pdf_path) { const st = fs.lstatSync(b.pdf_path); if (st.isFile()) pdfAt = Math.round(st.mtimeMs); } } catch { /* gone */ }
  res.json({
    build: b ? { ...b, pdf: pdfAt !== null ? `/api/docs/${encodeURIComponent(id)}/pdf?t=${b.updated_at}` : null, pdf_at: pdfAt, tex } : null,
    job: job ? publicJob(job) : null,
    now: Date.now(),
  });
});

/** A layout document's text boxes as TeX set them in the last build, for the editor's check against the PDF (export.ts layoutCheckOf). */
api.get('/docs/*/layoutcheck', needDoc('view', { built: true }), async (req, res) => {
  try { res.json(await layoutCheckOf(docId(req))); } catch (e) { res.status(500).json({ error: String((e as Error).message ?? e) }); }
});

/* ------------------------------------------------------------------- users */

/** A user's profile picture (fetched from the identity provider once and cached on disk). */
api.get('/users/:id/avatar', async (req, res) => {
  try {
    // only for people who share a project with the account (else as if it had no picture: no oracle, no walking the ids)
    if (!sharesProjectWith(req.user!, Number(req.params.id))) { res.status(404).end(); return; }
    const row = db.prepare('SELECT avatar_url FROM users WHERE id = ?').get(Number(req.params.id)) as { avatar_url: string | null } | undefined;
    if (!row?.avatar_url) { res.status(404).end(); return; }
    const file = path.join(config.dataDir, 'cache', `avatar-${Number(req.params.id)}`);
    const metaFile = file + '.json';
    let type = 'image/png';
    let fresh = false;
    try {
      const m = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as { url: string; type: string; at: number };
      fresh = m.url === row.avatar_url && Date.now() - m.at < 7 * 24 * 3600 * 1000 && fs.existsSync(file);
      type = m.type;
    } catch { /* not cached */ }
    if (!fresh) {
      const r = await fetch(row.avatar_url, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) { if (fs.existsSync(file)) { res.setHeader('Content-Type', type); res.sendFile(file); } else res.status(502).end(); return; }
      type = r.headers.get('content-type') ?? 'image/png';
      fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
      fs.writeFileSync(metaFile, JSON.stringify({ url: row.avatar_url, type, at: Date.now() }));
    }
    res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.sendFile(file);
  } catch (e) { res.status(502).json({ error: String(e) }); }
});

/** Administrators: problem reports, error records and mail to privacy@ / contact@ (feedback.ts, inbox.ts), newest first. */
api.get('/admin/reports', (req, res) => {
  if (!req.user?.isAdmin) { res.status(403).json({ error: 'admin only' }); return; }
  const kind = typeof req.query.kind === 'string' && /^[a-z-]{1,20}$/.test(req.query.kind) ? req.query.kind : undefined;
  res.json({ reports: listReports({ kind, limit: Number(req.query.limit) || 200 }) });
});
/** Administrators: how the off-site backup (scripts/backup-offsite.sh) and its weekly restore check (scripts/backup-check.sh) went — their status files, no secrets. */
api.get('/admin/backups', (req, res) => {
  if (!req.user?.isAdmin) { res.status(403).json({ error: 'admin only' }); return; }
  const dir = process.env.OVERLYX_BACKUP_STATUS ?? '/var/lib/overlyx-backup-offsite';
  const read = (f: string) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as Record<string, unknown>; } catch { return null; } };
  res.json({ configured: fs.existsSync('/etc/overlyx/backup-offsite.env'), backup: read('backup.json'), check: read('check.json') });
});
api.delete('/admin/reports/:id', (req, res) => {
  if (!req.user?.isAdmin) { res.status(403).json({ error: 'admin only' }); return; }
  res.json({ ok: deleteReport(Number(req.params.id)) });
});
/** Administrators: answer mail to privacy@ / contact@ from that address (feedback.ts answerMail); the answer is kept with the message. */
api.post('/admin/reports/:id/answer', async (req, res) => {
  if (!req.user?.isAdmin) { res.status(403).json({ error: 'admin only' }); return; }
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text || text.length > 20000) { res.status(400).json({ error: 'Write an answer (at most 20 000 characters)' }); return; }
  try { res.json({ ok: true, ...(await answerMail(Number(req.params.id), text)) }); }
  catch (e) { res.status(502).json({ error: (e as Error).message }); }
});

api.get('/users', (req, res) => {
  if (!req.user?.isAdmin) { res.status(403).json({ error: 'admin only' }); return; }
  const rows = db.prepare('SELECT id, username, display_name AS name, color, is_admin AS isAdmin, email FROM users ORDER BY username').all() as { id: number }[];
  res.json({ users: rows.map(u => ({ ...u, allowRecopyTokens: userSettings(u.id).allowRecopyTokens })) });
});
api.post('/users', (req, res) => {
  if (!req.user?.isAdmin) { res.status(403).json({ error: 'admin only' }); return; }
  try {
    const username = String(req.body?.username ?? '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{2,32}$/.test(username)) { res.status(400).json({ error: 'invalid username' }); return; }
    const password = String(req.body?.password || generatePassword());
    const u = createUser(username, String(req.body?.name || username), password, { email: req.body?.email });
    res.json({ user: { id: u.id, username: u.username, name: u.display_name, color: u.color }, password });
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

/** The VS Code extension (.vsix) built on this server: downloadable for signed-in users
 *  (Help ▸ OverLyX for VS Code). Not on the marketplace yet — this is the distribution channel. */
/*
 * Help ▸ OverLyX for VS Code: the extension is released by the GitHub Action on every push to
 * master (packages/vscode/RELEASING.md), so the download is the stable asset of the latest release
 * of the configured repository — the same build the extension's self-updater installs. A .vsix
 * packaged into packages/vscode of this checkout is the fallback (offline / self-hosted instances,
 * or OVERLYX_VSIX_SOURCE=local), checked for a few minutes at a time.
 */
const VSIX_RELEASE_URL = config.github.repo && process.env.OVERLYX_VSIX_SOURCE !== 'local' ? `https://github.com/${config.github.repo}/releases/latest/download/overlyx-vscode.vsix` : null;
let vsixReleaseOk: { at: number; ok: boolean } | null = null;
async function vsixReleaseAvailable(): Promise<boolean> {
  if (!VSIX_RELEASE_URL) return false;
  if (vsixReleaseOk && Date.now() - vsixReleaseOk.at < 10 * 60 * 1000) return vsixReleaseOk.ok;
  let ok = false;
  try {
    const r = await fetch(VSIX_RELEASE_URL, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(4000) });
    ok = r.ok;
  } catch { ok = false; }
  vsixReleaseOk = { at: Date.now(), ok };
  return ok;
}
function localVsix(): string | null {
  const dir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../vscode');
  let files: string[] = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith('.vsix')); } catch { return null; }
  if (!files.length) return null;
  const file = files.map(f => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.m - a.m)[0].f;
  return path.join(dir, file);
}
api.get('/vscode-extension', async (_req, res) => {
  if (await vsixReleaseAvailable()) { res.redirect(302, VSIX_RELEASE_URL!); return; }
  const file = localVsix();
  if (!file) { res.status(404).json({ error: 'The VS Code extension is not available from this server — install it from the GitHub releases.' }); return; }
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${path.basename(file)}"`);
  res.sendFile(file);
});

/**
 * The PDF behind a public link — for anyone, no account (a web page links or embeds it). The last
 * build is served straight away; a project that changed since is rebuilt in the background, a
 * document never built is built now (pdflinks.ts). `?download=1` saves instead of showing.
 */
app.get(['/pdf/:token', '/pdf/:token/:name'], async (req, res) => {
  const link = pdfLinkByToken(String(req.params.token).replace(/\.pdf$/i, ''));
  const project = link ? projectOfDoc(link.doc_id) : undefined;
  const row = project ? projectRow(project) : undefined;
  if (!link || !row || !fs.existsSync(projectDir(project!))) { res.status(404).type('text').send('No PDF here: the link was turned off or the project is gone.'); return; }
  // embedding on other sites is the point of the link: no frame restrictions, no scripts
  res.removeHeader('X-Frame-Options');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors *");
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Referrer-Policy', 'no-referrer');
  let pdf: Awaited<ReturnType<typeof pdfForLink>>;
  try { pdf = await pdfForLink(link, row.title); }
  catch (e) { console.error('[pdf-link] build failed:', e); pdf = null; }
  if (!pdf) {
    const job = currentJob(link.doc_id);
    const busy = !!job && (job.status === 'queued' || job.status === 'exporting' || job.status === 'compiling');
    res.status(503).setHeader('Retry-After', '30');
    res.type('text').send(busy ? 'The PDF is being built — try again in a moment.' : 'The PDF could not be built. The owner can see the errors in the editor.');
    return;
  }
  const st = fs.lstatSync(pdf.path);
  const etag = `"${st.size.toString(16)}-${Math.floor(pdf.updatedAt).toString(16)}"`;
  res.setHeader('ETag', etag);
  res.setHeader('Last-Modified', new Date(pdf.updatedAt).toUTCString());
  res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${pdf.fileName}"`);
  if (pdf.building) res.setHeader('X-OverLyX-Rebuilding', '1');
  if (req.headers['if-none-match'] === etag) { res.status(304).end(); return; }
  if (!sendFileAt(res, pdf.path)) { res.removeHeader('Content-Disposition'); res.status(503).type('text').send('The PDF is being built — try again in a moment.'); return; }
  countHit(link.token);
});

// which commit runs here — public, so a deploy (scripts/deploy.sh, scripts/autodeploy.sh) and a
// developer on another machine can confirm that their push is live
app.get('/api/version', (_req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json({ commit: appCommit, version: appVersion }); });
// whether documents open on this server (selfcheck.ts) — scripts/docs-check.sh waits for it after a deploy
app.get('/api/health', (_req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json({ commit: appCommit, ...selfCheckState() }); });
api.use(unreadableBody);
app.use('/api', api);

/* ------------------------------------------------------------------ static */

// HTML deliverables' sandboxed pages (/ol-d/<token>/…) and the runtime's CORS (/_ol/…): before the app's catch-all
mountDeliverables(app);

/** The privacy notice (privacy.ts) and the terms of use (terms.ts): public, readable without signing in. */
app.get('/privacy', privacyPage);
app.get('/terms', termsPage);

if (fs.existsSync(config.clientDist)) {
  app.use(express.static(config.clientDist, { index: false, maxAge: '1h' }));
  app.get(/^(?!\/api\/|\/ws).*/, (_req, res) => res.sendFile(path.join(config.clientDist, 'index.html')));
} else {
  app.get('/', (_req, res) => res.type('text').send('OverLyX server running. Build the client (npm run build) or use the Vite dev server.'));
}

// before anything reads the projects: the flat layout's projects move into their owners' namespaces
// (namespaces.ts) — synchronously, so the file watcher (docs.ts, scanning asynchronously) sees the result
adoptProjects();
refreshScientificStarters();
sandboxAvailable();
pruneTexCache();
startPublishing();
void ensureAllRepos().then(() => startMirrorSweeper());
pruneAccessLog();
pruneGuests(undefined, forgetGuestAgent);
pruneAgents();
pruneReports();
// mail received by the separate receiver (deploy/overlyx-mailin.service) into the reports
startInboxImport();
// deleted projects and files leave the trash after 30 days (the server rarely runs that long, but may)
const pruneTrashNow = () => { pruneTrash().catch(e => console.error('[trash] pruning failed:', e)); };
pruneTrashNow();
setInterval(pruneTrashNow, 24 * 60 * 60 * 1000).unref();

const server = http.createServer(app);
attachWebSocket(server);
// the sandboxed agents' way to the provider proxy and the MCP tools (agentnet.ts)
if (agentAvailable()) listenInternal(mcpRouter());

server.listen(config.port, config.host, () => {
  startAutoSync();
  startLessWrongAutoSync();
  console.log(`OverLyX server listening on http://${config.host}:${config.port}  (projects: ${config.projectsDir}, data: ${config.dataDir}, document workers: ${docWorkers.enabled ? docWorkers.size : 'none'})`);
  docWorkers.warm();
  // LuaTeX's font caches for every project's builds, when this TeX has none yet (between builds)
  void warmTexCache({ run, idle: buildsIdle, cgroup: BUILD_CGROUP });
  if (selfCheckEnabled()) setTimeout(() => void runSelfCheck(config.port), 3000).unref();
  // edits stored but not written before the last stop (a crash, a hard kill): written now, not only at their next open
  setTimeout(() => { writeRescuedEdits().catch(e => console.error('[rescue] failed:', e)); }, 5000).unref();
});

// A stop or a crash first stores every document's unsaved state at once (marked unsaved: nothing is
// lost if the saves below do not finish — systemd kills after TimeoutStopSec, 20 s — the next start
// writes it, rescue.ts), then writes the files.
let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    console.log('shutting down, saving open documents…');
    const t0 = Date.now();
    manager.persistUnsaved();
    disconnectAgents();   // the keepers keep codex (and running turns) alive across the restart
    setTimeout(() => { console.error(`[server] saving took over 18 s — stopping anyway; the next start writes the rest`); process.exit(0); }, 18000).unref();
    manager.saveAll().then(() => console.log(`[server] open documents saved in ${Date.now() - t0} ms`)).then(() => flushCommits()).finally(() => process.exit(0));
  });
}
// A promise nobody awaited must not take the server (and everybody's session) down: log it.
process.on('unhandledRejection', (reason) => { console.error('[server] unhandled rejection:', reason); reportServerError(reason); });
// A real crash: save what can be saved, then let systemd restart us.
let crashed = false;
process.on('uncaughtException', (err) => {
  console.error('[server] uncaught exception — saving open documents and exiting:', err);
  if (crashed) return;   // another one while saving: the first handler exits
  crashed = true;
  try { manager.persistUnsaved(); } catch (e) { console.error('[server] storing the open documents failed:', e); }
  const bail = setTimeout(() => process.exit(1), 10000);
  manager.saveAll().finally(() => { clearTimeout(bail); process.exit(1); });
});
