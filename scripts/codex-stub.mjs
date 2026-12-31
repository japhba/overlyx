#!/usr/bin/env node
// A stand-in for the `codex` CLI's app-server mode (agent.ts) for unit and e2e tests: speaks
// just enough of the JSON-RPC/JSONL protocol — device-code login (completes by itself after a
// moment), threads, turns that echo the input as streamed deltas, a file written in the working
// copy for "write hello", an approval request to write outside it for "write outside" (OverLyX
// must decline it by itself), and a failed turn for "hit the usage limit". No network, state under
// $CODEX_HOME. Each thread/start and thread/resume is logged to $CODEX_HOME/thread-params.jsonl
// (what OverLyX asked for: cwd, approval policy, config overrides), and its answer reports the
// approval policy and permission profile the way codex does (a file "ignore-sandbox" in
// $CODEX_HOME makes it report settings that did not take).
import fs from 'node:fs';
import path from 'node:path';

if (process.argv[2] !== 'app-server') { console.error('codex-stub: only app-server is stubbed'); process.exit(2); }
const HOME = process.env.CODEX_HOME ?? '/tmp/codex-stub-home';
fs.mkdirSync(HOME, { recursive: true });
const authFile = path.join(HOME, 'auth.json');
const authed = () => fs.existsSync(authFile);

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const result = (id, r) => out({ id, result: r });
const notify = (method, params) => out({ method, params, emittedAtMs: Date.now() });

let nThread = 0, nTurn = 0, nItem = 0, nReq = 900;
const threads = new Map();          // id -> { id, cwd, turns: [] }
const pendingApprovals = new Map(); // rpc id -> resolve(decision)

const thread = (t) => ({ id: t.id, preview: '', ephemeral: false, status: { type: 'idle' }, cwd: t.cwd, turns: t.turns, createdAt: 1, updatedAt: 1, name: null });

function runTurn(id, p) {
  const t = threads.get(p.threadId);
  if (p.cwd) t.cwd = p.cwd;                    // like codex: the per-turn cwd override sticks
  fs.appendFileSync(path.join(HOME, 'thread-params.jsonl'), JSON.stringify({ method: 'turn/start', threadId: t.id, cwd: p.cwd ?? null, approvalPolicy: p.approvalPolicy ?? null, sandboxPolicy: p.sandboxPolicy ?? null }) + '\n');
  const turnId = 'turn-' + ++nTurn;
  // several input items arrive when the server prepends editor context; the user's message is last
  const all = (p.input ?? []).map(i => i.text ?? '');
  const text = all[all.length - 1] ?? '';
  const turn = (status) => ({ id: turnId, items: [], itemsView: 'full', status, error: null, startedAt: 1, completedAt: null, durationMs: null });
  notify('turn/started', { threadId: t.id, turn: turn('inProgress') });
  // real codex echoes the user's message as a userMessage item (clientId = clientUserMessageId)
  const uid = 'u-' + ++nItem;
  const userItem = { type: 'userMessage', id: uid, clientId: p.clientUserMessageId ?? null, content: p.input };
  notify('item/started', { threadId: t.id, turnId, item: userItem, startedAtMs: Date.now() });
  notify('item/completed', { threadId: t.id, turnId, item: userItem, completedAtMs: Date.now() });
  const finish = (replyOverride) => {
    const itemId = 'item-' + ++nItem;
    // "show me a table": block markdown (a GFM table, a quote) for the transcript renderer test
    const canned = text.includes('show me a table') ? 'Here you are:\n\n| Model | Acc |\n|---|--:|\n| BERT | 92.1 |\n\n> quoted **note**\n\nend' : null;
    // a one-shot question with an output schema (agent.ts ask: the offline-merge review's "Combine"): the offline version, marked
    const offline = /Offline \([^)]*\):\n<<<\n([\s\S]*?)\n>>>/.exec(text)?.[1];
    const shaped = p.outputSchema ? JSON.stringify({ merged: `STUBMERGED ${offline ?? ''}`.trim(), note: 'stub combination' }) : null;
    const reply = replyOverride ?? shaped ?? canned ?? `Stub reply to: ${text.split('\n').pop().slice(0, 120)}` + (p.model ? ` [model=${p.model}${p.effort ? ' effort=' + p.effort : ''}]` : '');
    notify('item/started', { threadId: t.id, turnId, item: { type: 'agentMessage', id: itemId, text: '', phase: null }, startedAtMs: Date.now() });
    for (const piece of [reply.slice(0, 12), reply.slice(12)]) notify('item/agentMessage/delta', { threadId: t.id, turnId, itemId, delta: piece });
    notify('item/completed', { threadId: t.id, turnId, item: { type: 'agentMessage', id: itemId, text: reply, phase: null }, completedAtMs: Date.now() });
    t.turns.push({ ...turn('completed'), items: [userItem, { type: 'agentMessage', id: itemId, text: reply, phase: null }] });
    notify('turn/completed', { threadId: t.id, turn: turn('completed') });
    result(id, { turn: turn('completed') });
  };
  if (/use the mcp tool/i.test(text)) {
    // codex gating an MCP tool call: an elicitation request the client answers with an ElicitResult
    const reqId = ++nReq;
    pendingApprovals.set(reqId, (result) => {
      const ok = result.action === 'accept';
      const persist = result._meta?.persist ? ` persist=${result._meta.persist}` : '';
      finish(ok ? `elicitation accepted${persist}` : `elicitation ${result.action ?? 'declined'}`);
    });
    out({ id: reqId, method: 'mcpServer/elicitation/request', params: {
      threadId: t.id, turnId, serverName: 'overlyx', mode: 'form',
      message: 'Allow overlyx.insert_paragraphs?',
      requestedSchema: { type: 'object', properties: {} },
      _meta: { persist: ['session', 'always'], tool_params_display: [{ name: 'latex', value: '\\section{Probe}', display_name: 'latex' }] },
    } });
    return;
  }
  if (/hit the usage limit/i.test(text)) {
    // an account out of quota: codex retries first (an error with willRetry), then fails the turn
    const error = { message: 'You’ve hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Sep 26th, 2026 12:19 PM.', codexErrorInfo: 'usageLimitExceeded', additionalDetails: null };
    notify('error', { error: { message: 'Reconnecting... 1/5', codexErrorInfo: 'other', additionalDetails: null }, willRetry: true, threadId: t.id, turnId });
    setTimeout(() => {
      const failed = { ...turn('failed'), error, completedAt: 2, durationMs: 1 };
      notify('error', { error, willRetry: false, threadId: t.id, turnId });
      t.turns.push({ ...failed, items: [userItem] });
      notify('turn/completed', { threadId: t.id, turn: failed });
      result(id, { turn: failed });
    }, Number(process.env.STUB_DELAY ?? 150));
    return;
  }
  if (/edit the paper/i.test(text)) {
    // a patch applied in the working copy without asking (workspace-write): paper.tex, one word
    const itemId = 'item-' + ++nItem, file = path.join(t.cwd, 'paper.tex');
    const before = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, before.replace('will help with', 'will assist with'));
    const change = { path: file, kind: 'update', diff: '-will help with\n+will assist with\n' };
    notify('item/started', { threadId: t.id, turnId, item: { type: 'fileChange', id: itemId, changes: [change], status: 'inProgress' }, startedAtMs: Date.now() });
    notify('item/completed', { threadId: t.id, turnId, item: { type: 'fileChange', id: itemId, changes: [change], status: 'completed' }, completedAtMs: Date.now() });
    setTimeout(finish, Number(process.env.STUB_DELAY ?? 150));
    return;
  }
  if (/break the paper/i.test(text)) {
    // a patch that breaks the LaTeX build (an undefined macro) — the checkpoint's build check catches it
    const itemId = 'item-' + ++nItem, file = path.join(t.cwd, 'paper.tex');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('this paper.', '\\brokenmacro{} this paper.'));
    const change = { path: file, kind: 'update', diff: '-this paper.\n+\\brokenmacro{} this paper.\n' };
    notify('item/started', { threadId: t.id, turnId, item: { type: 'fileChange', id: itemId, changes: [change], status: 'inProgress' }, startedAtMs: Date.now() });
    notify('item/completed', { threadId: t.id, turnId, item: { type: 'fileChange', id: itemId, changes: [change], status: 'completed' }, completedAtMs: Date.now() });
    setTimeout(finish, Number(process.env.STUB_DELAY ?? 150));
    return;
  }
  if (/write hello/i.test(text)) {
    // a new file in the working copy: the sandbox lets it through without asking
    const itemId = 'item-' + ++nItem;
    const change = { path: path.join(t.cwd, 'hello.txt'), kind: 'add', diff: '+hello from the stub agent\n' };
    fs.writeFileSync(change.path, 'hello from the stub agent\n');
    notify('item/started', { threadId: t.id, turnId, item: { type: 'fileChange', id: itemId, changes: [change], status: 'inProgress' }, startedAtMs: Date.now() });
    notify('item/completed', { threadId: t.id, turnId, item: { type: 'fileChange', id: itemId, changes: [change], status: 'completed' }, completedAtMs: Date.now() });
    setTimeout(finish, Number(process.env.STUB_DELAY ?? 150));
    return;
  }
  if (/write outside/i.test(text)) {
    // a write outside the working copy needs codex's approval: the answer decides
    const itemId = 'item-' + ++nItem, reqId = ++nReq;
    const change = { path: path.join(t.cwd, '..', 'outside.txt'), kind: 'add', diff: '+written outside the copy\n' };
    notify('item/started', { threadId: t.id, turnId, item: { type: 'fileChange', id: itemId, changes: [change], status: 'inProgress' }, startedAtMs: Date.now() });
    pendingApprovals.set(reqId, ({ decision }) => {
      const ok = decision === 'accept' || decision === 'acceptForSession';
      if (ok) fs.writeFileSync(change.path, 'written outside the copy\n');
      notify('item/completed', { threadId: t.id, turnId, item: { type: 'fileChange', id: itemId, changes: [change], status: ok ? 'completed' : 'declined' }, completedAtMs: Date.now() });
      finish(`outside write ${ok ? 'accepted' : 'declined'}`);
    });
    out({ id: reqId, method: 'item/fileChange/requestApproval', params: { threadId: t.id, turnId, itemId, startedAtMs: Date.now(), reason: null, changes: [change] } });
  } else setTimeout(finish, Number(process.env.STUB_DELAY ?? 150));
}

/** What codex reports back about a loaded thread's sandbox; with a file "ignore-sandbox" in $CODEX_HOME: as if the settings had not taken. */
const settings = (p) => fs.existsSync(path.join(HOME, 'ignore-sandbox'))
  ? { approvalPolicy: 'on-request', activePermissionProfile: null }
  : { approvalPolicy: p.approvalPolicy ?? 'on-request', activePermissionProfile: p.config?.default_permissions ? { id: p.config.default_permissions, extends: null } : null };
const logParams = (method, threadId, p) => fs.appendFileSync(path.join(HOME, 'thread-params.jsonl'), JSON.stringify({ method, threadId, cwd: p.cwd ?? null, approvalPolicy: p.approvalPolicy ?? null, config: p.config ?? null, modelProvider: p.modelProvider ?? null, model: p.model ?? null }) + '\n');

let buf = '';
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    const { id, method, params: p = {} } = m;
    if (id !== undefined && !method) {   // a response to one of our approval requests
      const cb = pendingApprovals.get(id);
      if (cb) { pendingApprovals.delete(id); cb(m.result ?? {}); }
      continue;
    }
    switch (method) {
      case 'initialize': result(id, { userAgent: 'codex-stub/0', codexHome: HOME, platformFamily: 'unix', platformOs: 'linux' }); break;
      case 'initialized': break;
      case 'getAuthStatus': result(id, authed() ? { authMethod: 'chatgpt', authToken: null, requiresOpenaiAuth: false } : { authMethod: null, authToken: null, requiresOpenaiAuth: true }); break;
      case 'account/read': result(id, { account: authed() ? { type: 'chatgpt', email: 'stub@example.com', planType: 'plus' } : null, requiresOpenaiAuth: !authed() }); break;
      case 'account/login/start':
        result(id, { type: 'chatgptDeviceCode', loginId: 'login-1', verificationUrl: 'https://auth.example/device', userCode: 'STUB-CODE' });
        setTimeout(() => { fs.writeFileSync(authFile, '{"stub":true}'); notify('account/login/completed', { loginId: 'login-1', success: true, error: null }); }, Number(process.env.STUB_LOGIN_DELAY ?? 300));
        break;
      case 'account/login/cancel': result(id, {}); break;
      case 'account/logout': try { fs.unlinkSync(authFile); } catch { /* gone */ } result(id, {}); break;
      case 'thread/start': {
        const t = { id: `thread-${path.basename(HOME)}-${++nThread}`, cwd: p.cwd ?? HOME, turns: [] };
        threads.set(t.id, t);
        logParams('thread/start', t.id, p);
        result(id, { thread: thread(t), model: 'stub-model', modelProvider: 'openai', serviceTier: null, cwd: t.cwd, ...settings(p) });
        notify('thread/started', { thread: thread(t) });
        break;
      }
      case 'thread/resume': {
        const t = threads.get(p.threadId) ?? { id: p.threadId, cwd: p.cwd ?? HOME, turns: [] };
        if (p.cwd) t.cwd = p.cwd;
        threads.set(t.id, t);
        logParams('thread/resume', t.id, p);
        result(id, { thread: thread(t), cwd: t.cwd, ...settings(p) });
        break;
      }
      case 'thread/read': { const t = threads.get(p.threadId); t ? result(id, { thread: thread(t) }) : out({ id, error: { code: -32600, message: 'no such thread' } }); break; }
      case 'thread/list': result(id, { data: [...threads.values()].map(thread), nextCursor: null }); break;
      case 'turn/start': runTurn(id, p); break;
      case 'model/list': result(id, { data: [
        { id: 'stub-model', model: 'stub-model', displayName: 'Stub Model', description: 'the test model', hidden: false, supportedReasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'medium', isDefault: true },
        { id: 'stub-mini', model: 'stub-mini', displayName: 'Stub Mini', description: '', hidden: false, supportedReasoningEfforts: ['medium'], defaultReasoningEffort: 'medium', isDefault: false },
        { id: 'stub-hidden', model: 'stub-hidden', displayName: 'Hidden', description: '', hidden: true, supportedReasoningEfforts: [], defaultReasoningEffort: 'medium', isDefault: false },
      ], nextCursor: null }); break;
      case 'turn/steer': result(id, {}); break;
      case 'turn/interrupt': result(id, {}); notify('turn/completed', { threadId: p.threadId, turn: { id: p.turnId, items: [], itemsView: 'full', status: 'interrupted', error: null, startedAt: 1, completedAt: 2, durationMs: 1 } }); break;
      default: out({ id, error: { code: -32601, message: 'stub: unknown method ' + method } });
    }
  }
});
process.stdin.on('end', () => process.exit(0));
