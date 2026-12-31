import Database from 'better-sqlite3';
import path from 'node:path';
import { config } from './config.ts';

export const db = new Database(path.join(config.dataDir, 'overlyx.sqlite'));
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  password_hash TEXT,
  color TEXT NOT NULL,
  email TEXT,
  google_sub TEXT UNIQUE,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ydocs (
  id TEXT PRIMARY KEY,
  state BLOB NOT NULL,
  file_hash TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id TEXT NOT NULL,
  name TEXT NOT NULL,
  author TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  lyx TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS versions_doc ON versions(doc_id, created_at);
CREATE TABLE IF NOT EXISTS projects (
  name TEXT PRIMARY KEY,
  title TEXT,
  owner_id INTEGER,
  kind TEXT NOT NULL DEFAULT 'project',
  link_token TEXT UNIQUE,
  link_role TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS project_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  user_id INTEGER,
  email TEXT,
  role TEXT NOT NULL,
  via TEXT NOT NULL,
  added_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS project_members_user ON project_members(project, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS project_members_email ON project_members(project, email) WHERE email IS NOT NULL;
CREATE TABLE IF NOT EXISTS share_links (
  token TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  role TEXT NOT NULL,
  created_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS share_links_project ON share_links(project);
CREATE TABLE IF NOT EXISTS git_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE TABLE IF NOT EXISTS mcp_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  token_plain TEXT,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE TABLE IF NOT EXISTS builds (
  doc_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  log TEXT NOT NULL,
  pdf_path TEXT,
  tex_path TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mirrors (
  project TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_head TEXT,
  last_push_at INTEGER,
  last_attempt_at INTEGER,
  last_error TEXT
);
CREATE TABLE IF NOT EXISTS admin_grants (
  project TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  until INTEGER NOT NULL,
  PRIMARY KEY (project, user_id)
);
CREATE TABLE IF NOT EXISTS access_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  user_id INTEGER,
  action TEXT NOT NULL,
  detail TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS access_log_project ON access_log(project, at);
CREATE TABLE IF NOT EXISTS pdf_links (
  token TEXT PRIMARY KEY,
  doc_id TEXT UNIQUE NOT NULL,
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0,
  last_hit_at INTEGER
);
-- per user and document: how they look at it (the folded sections — client editor/plugins/fold.ts);
-- never the document itself
CREATE TABLE IF NOT EXISTS user_doc_state (
  user_id INTEGER NOT NULL,
  doc_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, doc_id, key)
);
-- per user: the preferences that follow them to every device, a key each with the time it was
-- chosen (accountprefs.ts; client app/accountprefs.ts)
CREATE TABLE IF NOT EXISTS user_prefs (
  user_id INTEGER NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);
CREATE TABLE IF NOT EXISTS pdf_publish (
  doc_id TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  path TEXT NOT NULL,
  branch TEXT,
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  last_pushed_at INTEGER,
  last_attempt_at INTEGER,
  last_sha TEXT,
  last_error TEXT
);
`);

// documents get an "epoch" (random id of their Yjs history); clients holding a different epoch are stale
try { db.exec('ALTER TABLE ydocs ADD COLUMN epoch TEXT'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE users ADD COLUMN avatar_url TEXT'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE builds ADD COLUMN warnings TEXT'); } catch { /* column exists */ }
// when the build read the document (export.ts BuildJob.sourceAt): a save after it is not in that build
try { db.exec('ALTER TABLE builds ADD COLUMN source_at INTEGER'); } catch { /* column exists */ }
// per-account server-side settings (userSettings.ts) and re-copyable tokens (plaintext kept only
// for accounts with the allowRecopyTokens setting)
try { db.exec('ALTER TABLE users ADD COLUMN settings TEXT'); } catch { /* column exists */ }
// per-account keyboard shortcuts (userSettings.ts userKeys/setUserKeys; client keybindings.ts syncs)
try { db.exec('ALTER TABLE users ADD COLUMN keybindings TEXT'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE git_tokens ADD COLUMN token_plain TEXT'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE mcp_tokens ADD COLUMN token_plain TEXT'); } catch { /* column exists */ }
// One manually-managed account token per user. On older installations that created several,
// preserve the newest and revoke the rest before enforcing the invariant.
db.exec(`DELETE FROM git_tokens
  WHERE id NOT IN (SELECT MAX(id) FROM git_tokens GROUP BY user_id)`);
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS git_tokens_user ON git_tokens(user_id)');
// guests: temporary accounts for visitors who open a share link without signing in (auth.ts
// createGuest); their memberships move to the real account at sign-in (access.ts adoptGuest)
try { db.exec('ALTER TABLE users ADD COLUMN is_guest INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
// 2026-10-16: when the share link was made (the Share dialog shows it; Reset link makes a new one).
// Links from before: the first "turned on link sharing" in the activity log since it was last off
try {
  db.exec('ALTER TABLE projects ADD COLUMN link_created_at INTEGER');
  db.exec(`UPDATE projects SET link_created_at = (
      SELECT MIN(a.at) FROM access_log a WHERE a.project = projects.name AND a.action = 'share' AND a.detail LIKE 'turned on link sharing%'
        AND a.at > COALESCE((SELECT MAX(b.at) FROM access_log b WHERE b.project = projects.name AND b.action = 'share' AND b.detail = 'turned off link sharing'), 0))
    WHERE link_token IS NOT NULL`);
} catch { /* column exists */ }
// 2026-10-22: public projects — anyone may view them at their address and clone them, without an
// account (access.ts setPublic, joinPublic)
try { db.exec('ALTER TABLE projects ADD COLUMN public INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
// 2026-10-26: a project has any number of share links, each with its own role for good (access.ts
// createLink), and the people who came in through one remember which. The one link of before
// (projects.link_token / link_role, unused since) moves over with its people.
try { db.exec('ALTER TABLE project_members ADD COLUMN link_token TEXT'); } catch { /* column exists */ }
// 2026-10-31: end-to-end encrypted projects (e2e/store.ts): the server keeps only ciphertext for them.
// Each account's key pair: the public key, and the private key sealed with the account's recovery
// code (both made in the browser; the server never sees the code or the private key in the clear).
try { db.exec('ALTER TABLE projects ADD COLUMN e2e INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
// 2026-11-12: folder shares (foldershares.ts) — a folder of a project shared on its own, with people
// (`folder_members`, apart from `project_members` so that nothing asking about the whole project
// sees them) or through a share link that names it (`share_links.path`; null: the whole project)
try { db.exec('ALTER TABLE share_links ADD COLUMN path TEXT'); } catch { /* column exists */ }
// 2026-11-13: the agent that made a share link over MCP (mcp.ts create_share_link), shown in the Share dialog
try { db.exec('ALTER TABLE share_links ADD COLUMN agent TEXT'); } catch { /* column exists */ }
db.exec(`CREATE TABLE IF NOT EXISTS folder_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  path TEXT NOT NULL,
  user_id INTEGER,
  email TEXT,
  role TEXT NOT NULL,
  via TEXT NOT NULL,
  link_token TEXT,
  added_by INTEGER,
  created_at INTEGER NOT NULL
)`);
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS folder_members_user ON folder_members(project, path, user_id) WHERE user_id IS NOT NULL');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS folder_members_email ON folder_members(project, path, email) WHERE email IS NOT NULL');
db.exec('CREATE INDEX IF NOT EXISTS folder_members_person ON folder_members(user_id)');
// 2026-11-14: whether the file holds a document's stored state (docs.ts writeState, written with the
// `ydocs` row): `saved` 0 = edits stored here are not in the file yet, and `base` (when `base_hash` is
// `file_hash`) the file text that state was based on — the next open keeps such a state and writes it,
// merging a file that changed meanwhile three-way against `base`. No row: as before (saved).
db.exec(`CREATE TABLE IF NOT EXISTS ydocs_saved (
  id TEXT PRIMARY KEY,
  file_hash TEXT NOT NULL,
  saved INTEGER NOT NULL,
  base_hash TEXT,
  base TEXT
)`);
// 2026-11-21: notices to a document's editors that a change on disk was merged with edits made in the
// editor and, where both changed the same place, the file's version was kept — theirs is the version
// `version_id` in History (docnotices.ts). `kind`: 'disk' (while open or at an open), 'restart' (edits
// the server had not written before it stopped), 'stale' (such edits kept whole, the file loaded).
// Each person is told once (`doc_notices_seen`): at once when connected, else at their next open.
db.exec(`CREATE TABLE IF NOT EXISTS doc_notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id TEXT NOT NULL,
  version_id INTEGER,
  kind TEXT NOT NULL,
  places INTEGER,
  created_at INTEGER NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS doc_notices_doc ON doc_notices(doc_id, created_at)');
db.exec(`CREATE TABLE IF NOT EXISTS doc_notices_seen (
  notice_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  PRIMARY KEY (notice_id, user_id)
)`);
/**
 * Every table keyed by a document's id (`<project>/<path>`), with that column: what follows a
 * document when its project is given another key (namespaces.ts moveProject) or its file another
 * name (docs.ts DocManager.filesMoved). A new table that names documents belongs here.
 */
export const DOC_TABLES: readonly (readonly [table: string, column: string])[] = [
  ['ydocs', 'id'], ['ydocs_saved', 'id'], ['versions', 'doc_id'], ['builds', 'doc_id'], ['pdf_links', 'doc_id'],
  ['user_doc_state', 'doc_id'], ['pdf_publish', 'doc_id'], ['doc_notices', 'doc_id'],
];
db.exec(`CREATE TABLE IF NOT EXISTS e2e_user_keys (
  user_id INTEGER PRIMARY KEY,
  public_key TEXT NOT NULL,
  sealed_private TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
)`);
db.transaction(() => {
  db.exec(`INSERT OR IGNORE INTO share_links (token, project, role, created_by, created_at)
    SELECT link_token, name, link_role, owner_id, COALESCE(link_created_at, created_at) FROM projects WHERE link_token IS NOT NULL AND link_role IN ('view', 'edit')`);
  db.exec(`UPDATE project_members SET link_token = (SELECT p.link_token FROM projects p WHERE p.name = project_members.project)
    WHERE via = 'link' AND link_token IS NULL AND project IN (SELECT name FROM projects WHERE link_token IS NOT NULL)`);
  db.exec('UPDATE projects SET link_token = NULL, link_role = NULL, link_created_at = NULL WHERE link_token IS NOT NULL');
})();

// 2026-09-01: MCP tokens became user-scoped (one token, every project its account can access —
// mcpTokens.ts). Databases from before have project-scoped rows: rebuild the table, attributing
// each token to the project's owner (in practice the person who created it).
const mcpCols = (db.prepare('PRAGMA table_info(mcp_tokens)').all() as { name: string }[]).map(c => c.name);
if (mcpCols.includes('project')) {
  db.exec(`
    CREATE TABLE mcp_tokens_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      token_hash TEXT UNIQUE NOT NULL,
      token_plain TEXT,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER
    );
    INSERT INTO mcp_tokens_new (id, user_id, name, token_hash, token_plain, created_at, last_used_at)
      SELECT t.id, COALESCE(p.owner_id, (SELECT id FROM users WHERE is_admin = 1 ORDER BY id LIMIT 1), 0),
             t.name, t.token_hash, t.token_plain, t.created_at, t.last_used_at
      FROM mcp_tokens t LEFT JOIN projects p ON p.name = t.project;
    DROP TABLE mcp_tokens;
    ALTER TABLE mcp_tokens_new RENAME TO mcp_tokens;
  `);
}

/** A project = a directory under the projects root; rows hold ownership and sharing (see access.ts). */
export interface ProjectRow {
  name: string; title: string | null; owner_id: number | null;
  /** 'project' | 'example' (the personal welcome project) | 'example-gone' (deleted by its owner: not re-created) */
  kind: string;
  /** the single share link of before 26 Oct 2026 — moved to `share_links`, always null since */
  link_token: string | null; link_role: string | null; created_at: number;
  link_created_at: number | null;
  /** 1: anyone may view the project and clone it, without an account (access.ts setPublic) */
  public?: number;
  /** 1: end-to-end encrypted — the server keeps only ciphertext (e2e/store.ts) */
  e2e?: number;
}
export interface MemberRow {
  id: number; project: string; user_id: number | null; email: string | null; role: string;
  /** 'user' (added by name) | 'email' (invited by e-mail) | 'link' (joined through the share link) | 'public' (opened the public project) */
  via: string; added_by: number | null; created_at: number;
  /** via 'link': the share link they came in through (`share_links.token`; it may be off since) */
  link_token?: string | null;
}
/** A folder of a project shared with a person on its own (foldershares.ts): `path` project-relative, a directory. */
export interface FolderMemberRow {
  id: number; project: string; path: string; user_id: number | null; email: string | null; role: string;
  /** 'user' (added by name) | 'email' (invited by e-mail) | 'link' (joined through a share link naming the folder) */
  via: string; link_token: string | null; added_by: number | null; created_at: number;
}

export interface UserRow {
  id: number; username: string; display_name: string; password_hash: string | null; color: string;
  email: string | null; google_sub: string | null; is_admin: number; created_at: number; avatar_url?: string | null;
  /** 1 for a guest (came in through a share link without an account) */
  is_guest?: number;
}

/**
 * A person's colour (their cursor, selection, avatar): LyX's blue, red and amber — the wordmark's —
 * first, then seaborn tones that sit with them (deep, dark). Cursor labels and avatars put dark text
 * on the light ones (client app/contrast.ts).
 */
export const USER_COLORS = ['#2152a3', '#d6402b', '#e0a40c', '#55a868', '#8172b3', '#64b5cd', '#da8bc3', '#937860', '#12711c', '#a23582', '#ccb974', '#006374'];
/** the bright palette of before (11 Oct 2026), mapped onto the new one by index at start-up */
const OLD_USER_COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#42d4f4', '#f032e6', '#bfef45', '#fabed4', '#469990', '#dcbeff', '#9a6324', '#800000', '#aaffc3', '#808000', '#000075'];
{
  const recolour = db.prepare('UPDATE users SET color = ? WHERE lower(color) = ?');
  db.transaction(() => { OLD_USER_COLORS.forEach((c, i) => recolour.run(USER_COLORS[i % USER_COLORS.length], c)); })();
}

export function pickColor(): string {
  const n = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  return USER_COLORS[n % USER_COLORS.length];
}

// Threads of the embedded coding agent (agent.ts): which project a codex thread belongs to and
// who started it — the transcript itself lives in the owner's CODEX_HOME (data/agent-home/<user>).
db.exec(`
CREATE TABLE IF NOT EXISTS agent_threads (
  thread_id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  title TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_threads_project ON agent_threads(project, updated_at);
`);
// scope: which projects the thread's agent reaches through the overlyx MCP tools — 'project' (its
// own) or NULL (every project its user can open; agent.ts panelThreadScope); mcp_key: the thread's
// X-OverLyX-Thread header, which tells the MCP server whose thread a call comes from
try { db.exec('ALTER TABLE agent_threads ADD COLUMN scope TEXT'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE agent_threads ADD COLUMN mcp_key TEXT'); } catch { /* column exists */ }
// provider: where the thread runs — NULL (the ChatGPT sign-in, codex), 'openai' / 'openrouter' (the
// account's key, codex) or 'anthropic' (the account's key, Claude Code: agentkeys.ts); model: the
// model it was started with or last switched to
try { db.exec('ALTER TABLE agent_threads ADD COLUMN provider TEXT'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE agent_threads ADD COLUMN model TEXT'); } catch { /* column exists */ }
// wide: 1 once the thread's agent has been limited to its project after reading all its creator's
// projects (scope NULL) — its transcript stays its creator's alone (agent.ts privateThread)
try { db.exec('ALTER TABLE agent_threads ADD COLUMN wide INTEGER'); } catch { /* column exists */ }
// an account's API key (agentkeys.ts) lent to a project's other editors, for their agent there (agentshare.ts)
db.exec(`
CREATE TABLE IF NOT EXISTS agent_key_shares (
  project TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  provider TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project, user_id, provider)
);
`);
// `guests`: lent also to people without an account who came in through an edit link. Shares from before
// (31 Dec 2026) were made on the promise that guests are left out: they stay so, except the operator's
// own, who asked for this; everybody else's switch is in the settings.
try {
  db.exec('ALTER TABLE agent_key_shares ADD COLUMN guests INTEGER NOT NULL DEFAULT 0');
  if (config.ownerEmail) db.prepare('UPDATE agent_key_shares SET guests = 1 WHERE user_id IN (SELECT id FROM users WHERE lower(email) = ? AND is_guest = 0)').run(config.ownerEmail);
} catch { /* column exists */ }
// `shared`: 1 lent to this project, 0 kept from it although lent to all of the account's projects, NULL
// as `agent_key_share_all` says (the row only carries this project's `guests`)
try { db.exec('ALTER TABLE agent_key_shares ADD COLUMN shared INTEGER DEFAULT 1'); } catch { /* column exists */ }
// a key lent to the editors of every project its account owns — off unless switched on. The operator's
// own keys start switched on, as they asked when this was made (31 Dec 2026).
if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'agent_key_share_all'").get()) {
  db.exec(`CREATE TABLE agent_key_share_all (
    user_id INTEGER NOT NULL,
    provider TEXT NOT NULL,
    guests INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, provider)
  )`);
  if (config.ownerEmail && db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'agent_keys'").get()) {
    db.prepare('INSERT INTO agent_key_share_all (user_id, provider, guests, created_at) SELECT user_id, provider, 1, ? FROM agent_keys WHERE user_id IN (SELECT id FROM users WHERE lower(email) = ? AND is_guest = 0)').run(Date.now(), config.ownerEmail);
  }
}
// exceptions for one person (`user:<id>`) or one share link (`link:<token>`) of a project, by its owner
// for their own keys: allow 1 lends the key although the project does not have it, 0 keeps it from them
db.exec(`
CREATE TABLE IF NOT EXISTS agent_key_rules (
  project TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  provider TEXT NOT NULL,
  who TEXT NOT NULL,
  allow INTEGER NOT NULL,
  PRIMARY KEY (project, user_id, provider, who)
);
`);

// The starter projects each account got (access.ts ensureStarterProjects): one row per account and
// template, kept when the project is deleted, so a starter is created exactly once.
db.exec(`
CREATE TABLE IF NOT EXISTS starter_projects (
  user_id INTEGER NOT NULL,
  template TEXT NOT NULL,
  project TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, template)
);
`);

// OAuth for the MCP connector (mcpOauth.ts): dynamically registered clients (ChatGPT), short-lived
// authorization codes, and refresh grants. Access tokens are rows in mcp_tokens (with expires_at).
db.exec(`
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_codes (
  code TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  challenge TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  scope TEXT,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_grants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  refresh_hash TEXT UNIQUE NOT NULL,
  client_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  token_id INTEGER,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
`);
// older databases: mcp_tokens grows an expiry (NULL = does not expire, the hand-created tokens)
if (!(db.prepare("PRAGMA table_info(mcp_tokens)").all() as { name: string }[]).some(c => c.name === 'expires_at')) {
  db.exec('ALTER TABLE mcp_tokens ADD COLUMN expires_at INTEGER');
}
// a credential narrowed at its authorization (tokenAuth.ts AccessScope, JSON; NULL = the whole account),
// and the narrowing an OAuth code / grant carries to the tokens it mints
try { db.exec('ALTER TABLE mcp_tokens ADD COLUMN scope TEXT'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE oauth_codes ADD COLUMN access_scope TEXT'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE oauth_grants ADD COLUMN access_scope TEXT'); } catch { /* column exists */ }

// Agents connected over MCP from elsewhere (mcpAgents.ts): one row per token and MCP client
// ("Claude Code" with the account token, ChatGPT's OAuth grant, …) — what the Agent panel lists —
// their sessions (clients that keep one, so a server restart does not end them), and the
// conversation the account's owner has with each from inside OverLyX.
db.exec(`
CREATE TABLE IF NOT EXISTS mcp_agents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  token_kind TEXT NOT NULL,
  token_id INTEGER NOT NULL,
  client_name TEXT NOT NULL,
  client_title TEXT,
  client_version TEXT,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  last_project TEXT,
  last_path TEXT,
  last_tool TEXT,
  active_at INTEGER,
  stateless_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS mcp_agents_client ON mcp_agents(token_kind, token_id, client_name);
CREATE INDEX IF NOT EXISTS mcp_agents_user ON mcp_agents(user_id, last_seen_at);
CREATE TABLE IF NOT EXISTS mcp_sessions (
  id TEXT PRIMARY KEY,
  agent_id INTEGER NOT NULL,
  token_kind TEXT NOT NULL,
  token_id INTEGER NOT NULL,
  project TEXT,
  channel_ok INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_agent_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  context TEXT,
  reply_to INTEGER,
  state TEXT NOT NULL,
  via TEXT,
  created_at INTEGER NOT NULL,
  delivered_at INTEGER,
  pushed_at INTEGER
);
CREATE INDEX IF NOT EXISTS mcp_agent_messages_agent ON mcp_agent_messages(agent_id, id);
`);
// the model the agent last said it is (an optional `model` of its edits and comments: mcp.ts), so they are signed "Claude (Opus 5.5) [Jan]"
try { db.exec('ALTER TABLE mcp_agents ADD COLUMN model TEXT'); } catch { /* column exists */ }
