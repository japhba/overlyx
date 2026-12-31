/**
 * Share dialog (Google-Docs style): people with access and their roles, invite by username or
 * e-mail, and share links (which also let people in without an account, as guests — app/Guest.tsx):
 * any number of them, each made with its own role for good (New link… asks which, saying what each
 * gives away), each turned off on its own. A link shares the whole project and names the file it
 * opens — the one open when the dialog was, or another document picked under the links. *Public*
 * lets everybody view the project at its own address and clone it, no link or account needed. Only
 * the owner (or an administrator) sees it — the server refuses everything else.
 *
 * One folder or file can be shared on its own (FolderShareDialog: the file browser's *Share…*, or
 * *Only this file…* here): with people, or by links of its own — they reach that and nothing else of
 * the project. The project's dialog lists those shares too, under *Shared folders and files*.
 */
import { useEffect, useState } from 'preact/hooks';
import { inkOn } from './contrast';
import { AvatarContent, initials } from './Avatar';
import { api, pdfLinkUrl, type ActivityEntry, type AgentKeyShares, type FolderMember, type PdfLinkInfo, type PdfLinksInfo, type PdfPublishInfo, type ShareInfo, type ShareLinkInfo, type ShareMember, type User } from '../api';
import { ago } from './Git';
import { Dialog, uiConfirm, uiConfirmCheck } from './Dialogs';
import { docPathOf, projectOfDoc, projectShortName } from '@overlyx/core';
import { describeView } from './panes';
import { E2eShareKeys } from './E2eShare';
import { isE2eProject } from '../e2e/known';

/**
 * A share link: the address of the file it opens (`#/<owner>/<project>/<path>`; the main document
 * without `path`) with the token that joins the project, and the view it opens in (`view=`: app/panes.ts).
 */
export function shareUrl(token: string, project: string, path?: string | null, view?: string | null): string {
  return `${publicUrl(project, path)}?share=${token}${view ? '&view=' + view : ''}`;
}

/** A public project's address: the file it opens (`#/<owner>/<project>/<path>`), no token; the view it opens in. */
export function publicUrl(project: string, path?: string | null, view?: string | null): string {
  const seg = (s: string) => s.split('/').map(encodeURIComponent).join('/');
  return `${location.origin}/#/${seg(project)}${path ? '/' + seg(path) : ''}${view ? '?view=' + view : ''}`;
}

/** One activity entry as a sentence fragment after the person's name. */
export function describe(e: ActivityEntry): string {
  switch (e.action) {
    case 'open': return e.detail ? `opened ${e.detail}` : 'opened the project';
    case 'build': return e.detail ? `built the PDF of ${e.detail}` : 'built a PDF';
    case 'git-fetch': return 'pulled with git';
    case 'git-push': return 'pushed with git';
    case 'share': return e.detail ?? 'changed the sharing';
    case 'admin-access': return `opened the project as administrator${e.detail ? ` (${e.detail})` : ''}`;
    case 'write': return e.detail ? `edited ${e.detail}` : 'edited a file';
    case 'bib-add': return e.detail ? `added a reference: ${e.detail}` : 'added a reference';
    default: return e.detail ?? e.action;
  }
}

/** when a link was made, as the dialog says it */
const madeAt = (t: number) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** The file a link opens: a choice among the project's documents, or the one there is. */
function OpensFile({ files, path, busy, onPick, attr }: { files: string[]; path: string | null; busy: boolean; onPick: (p: string) => void; attr: string }) {
  if (files.length === 1) return <b {...{ [attr]: '' }}>{files[0]}</b>;
  return (
    <select value={path ?? ''} disabled={busy} {...{ [attr]: '' }} onChange={e => onPick((e.target as HTMLSelectElement).value)}>
      {files.map(p => <option key={p} value={p}>{p}</option>)}
    </select>
  );
}

/** Whether the owner's API keys are for this person or link: the project's setting (Settings ▸ Project ▸ AI assistance) unless ticked otherwise here */
function KeyTick({ on, busy, title, onChange }: { on: boolean; busy: boolean; title: string; onChange: (on: boolean) => void }) {
  return <label class="share-key" title={title}><input type="checkbox" checked={on} disabled={busy} data-share-key-tick onChange={e => { const el = e.target as HTMLInputElement, v = el.checked; el.checked = on; onChange(v); }} />My AI key</label>;
}

export function ShareDialog({ project, user, doc, view, onClose, onChanged }: { project: string; user: User; doc?: string | null; /** how the open document is shown (a link's `view=`) */ view?: string | null; onClose: () => void; onChanged?: () => void }) {
  const [info, setInfo] = useState<ShareInfo | null>(null);
  // end-to-end encrypted: no public address, no public PDF; who holds the key instead (E2eShare.tsx)
  const e2e = isE2eProject(project);
  // the file the link opens: the one open in the workspace, else (from the start screen) the main document
  const openPath = doc && projectOfDoc(doc) === project ? docPathOf(doc) : null;
  const [linkPath, setLinkPath] = useState<string | null>(openPath);
  // the open document's link opens it as it is shown here: the same panes, on pages or not
  const linkView = linkPath && linkPath === openPath ? view ?? null : null;
  const [err, setErr] = useState('');
  const [who, setWho] = useState('');
  const [role, setRole] = useState<'view' | 'edit'>('edit');
  const [busy, setBusy] = useState(false);
  // the link whose address was just copied (its token); the New link… popup
  const [copied, setCopied] = useState<string | null>(null);
  const [newLink, setNewLink] = useState(false);
  const [copiedPublic, setCopiedPublic] = useState(false);
  const [activity, setActivity] = useState<ActivityEntry[] | null>(null);
  // the dialog of a folder or file shared on its own (*Shared folders and files*, *Only this file…*)
  const [folderOpen, setFolderOpen] = useState<{ path: string; file: boolean } | null>(null);
  // public PDF links: the project's documents and which of them have one
  const [pdf, setPdf] = useState<PdfLinksInfo | null>(null);
  const [copiedPdf, setCopiedPdf] = useState<string | null>(null);
  // publishing into a GitHub repository: the document whose target is being edited, and the fields
  const [pubEdit, setPubEdit] = useState<string | null>(null);
  const [pubRepo, setPubRepo] = useState('');
  const [pubPath, setPubPath] = useState('');
  const [pubBranch, setPubBranch] = useState('');
  // whose agent runs on the owner's own API keys (server agentshare.ts): only for an owner who has keys
  const [keys, setKeys] = useState<AgentKeyShares | null>(null);
  const exceptions = keys?.mine.length ? keys.exceptions : null;
  const lendTo = async (to: { user: number } | { link: string }, on: boolean) => {
    setBusy(true); setErr('');
    try { setKeys(await api.agentKeyException(project, to, on)); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };
  // people join through the link while the dialog is open: keep the list fresh (poll + on focus)
  useEffect(() => {
    let alive = true;
    const load = () => Promise.all([
      api.share(project).then(i => { if (alive) setInfo(i); }),
      api.activity(project, 40).then(r => { if (alive) setActivity(r.entries); }).catch(() => {}),
      ...(isE2eProject(project) ? [] : [api.pdfLinks(project).then(r => { if (alive) setPdf(r); }).catch(() => {}),
        api.agentKeyShares(project).then(r => { if (alive) setKeys(r); }).catch(() => {})]),
    ]).catch(e => { if (alive) setErr((e as Error).message); });
    void load();
    const t = setInterval(() => { if (!document.hidden) void load(); }, 4000);
    window.addEventListener('focus', load);
    return () => { alive = false; clearInterval(t); window.removeEventListener('focus', load); };
  }, [project]);

  const update = async (fn: () => Promise<{ share: ShareInfo }>): Promise<boolean> => {
    setBusy(true); setErr('');
    try { const r = await fn(); setInfo(r.share); onChanged?.(); return true; }
    catch (e) { setErr((e as Error).message); return false; }
    finally { setBusy(false); }
  };
  // hand the project over (before leaving OverLyX, or to the person who carries it on): it moves to
  // their account; the server keeps us on it as an editor
  const makeOwner = async (to: { name: string; username: string }) => {
    if (!await uiConfirm(`Make ${to.name} the owner?`, `“${info?.title ?? projectShortName(project)}” moves to ${to.name}’s account. You stay on it as an editor, but only ${to.name} can share it, change who may edit it, or delete it.`, { okLabel: 'Make owner' })) return;
    setBusy(true); setErr('');
    try { await api.setOwner(project, to.username); onChanged?.(); onClose(); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };
  // a link handed out too far: its address stops working, and who came in through it goes too unless kept
  const revoke = async (l: ShareLinkInfo) => {
    const what = `The ${l.role === 'edit' ? 'editing' : 'viewing'} link made ${madeAt(l.createdAt)} stops working: nobody new comes in through it.`;
    let remove = false;
    if (l.joined) {
      const r = await uiConfirmCheck('Turn this link off?', what, { label: l.joined === 1 ? 'Also remove the one person who came in through it' : `Also remove the ${l.joined} people who came in through it`, checked: true }, { okLabel: 'Turn off' });
      if (r === null) return;
      remove = r;
    } else if (!await uiConfirm('Turn this link off?', what, { okLabel: 'Turn off' })) return;
    await update(() => api.revokeLink(project, l.token, remove));
  };
  // who was just added: OverLyX sends no e-mail, so the dialog hands over the address to send them (plain — they have access now)
  const [added, setAdded] = useState<{ name: string; pending: boolean } | null>(null);
  const [copiedAddress, setCopiedAddress] = useState(false);
  const add = async () => {
    const w = who.trim();
    if (!w || busy) return;
    let member: ShareMember | null = null;
    // (the answer's `member` is the stored row; the list says whether an account is behind it)
    if (await update(async () => { const r = await api.addMember(project, w, role); member = r.share.members.find(x => x.id === r.member.id) ?? null; return r; })) {
      setWho('');
      const m = member as ShareMember | null;
      setAdded({ name: m?.user?.name ?? m?.email ?? w, pending: !m?.user });
      setCopiedAddress(false);
    }
  };
  const copyAddress = async () => {
    const url = publicUrl(project, linkPath, linkView);
    try { await navigator.clipboard.writeText(url); } catch { const el = document.querySelector<HTMLInputElement>('[data-share-added] input'); el?.select(); document.execCommand('copy'); }
    setCopiedAddress(true);
  };
  const copy = async (l: ShareLinkInfo) => {
    const url = shareUrl(l.token, project, linkPath, linkView);
    try { await navigator.clipboard.writeText(url); } catch { const el = document.querySelector<HTMLInputElement>(`[data-link-token="${l.token}"] input`); el?.select(); document.execCommand('copy'); }
    setCopied(l.token); setTimeout(() => setCopied(c => (c === l.token ? null : c)), 2000);
  };
  // everything in the project, its history too, becomes readable by anyone: ask first
  const setPublic = async (on: boolean) => {
    if (on && !await uiConfirm('Make the project public?', `Anyone can then open “${info?.title ?? projectShortName(project)}” and read every file in it — without an account — and clone it with git, its history included. Only the people listed above can change it. You can make it private again at any time.`, { okLabel: 'Make public' })) return;
    await update(() => api.setPublic(project, on));
  };
  const copyPublic = async () => {
    const url = publicUrl(project, linkPath, linkView);
    try { await navigator.clipboard.writeText(url); } catch { const el = document.querySelector<HTMLInputElement>('[data-public-link] input'); el?.select(); document.execCommand('copy'); }
    setCopiedPublic(true); setTimeout(() => setCopiedPublic(false), 2000);
  };
  const title = info?.title ?? projectShortName(project);
  // the links to the whole project (a folder's or file's own are under *Shared folders and files*)
  const projectLinks = info?.links.filter(l => !l.path) ?? [];
  // "Anyone with the link" (Google Docs' row): the newest link to the whole project of the role chosen,
  // made by a person (an agent's links are its own) — made only when Copy link is first pressed; the
  // role picks which link the row is about (a link keeps its role for good), ✕ turns that one off
  const quickOf = (r: 'view' | 'edit') => projectLinks.filter(l => l.role === r && !l.agent).sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
  const [quickPick, setQuickPick] = useState<'view' | 'edit' | null>(null);
  const quickRole = quickPick ?? (!quickOf('view') && quickOf('edit') ? 'edit' : 'view');
  const quick = info ? quickOf(quickRole) : null;
  const copyQuick = async () => {
    if (busy) return;
    if (quick) { await copy(quick); return; }
    setBusy(true); setErr('');
    const made = api.createLink(project, quickRole);
    // Safari (the iPad) lets a page write to the clipboard only within the click itself, and the
    // address exists only once the server has answered: hand the clipboard a promise of it right now
    let early: Promise<void> | null = null;
    try {
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        early = navigator.clipboard.write([new ClipboardItem({ 'text/plain': made.then(r => new Blob([shareUrl(r.link.token, project, linkPath, linkView)], { type: 'text/plain' })) })]);
      }
    } catch { early = null; }
    let l: ShareLinkInfo;
    try { const r = await made; setInfo(r.share); onChanged?.(); l = r.link; }
    catch (e) { setErr((e as Error).message); early?.catch(() => undefined); return; }
    finally { setBusy(false); }
    if (early && await early.then(() => true, () => false)) { setCopied(l.token); setTimeout(() => setCopied(c => (c === l.token ? null : c)), 2000); return; }
    await copy(l);
  };
  // what the link can open: the file open now and the project's documents (main document first)
  const linkFiles = [...new Set([...(openPath ? [openPath] : []), ...(pdf?.docs ?? [])])];
  useEffect(() => { if (linkPath === null && pdf?.docs.length) setLinkPath(pdf.docs[0]); }, [pdf]);
  const updatePdf = async (fn: () => Promise<{ links: PdfLinkInfo[] }>) => {
    setBusy(true); setErr('');
    try { const r = await fn(); setPdf(p => p ? { ...p, links: r.links } : p); onChanged?.(); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };
  const updatePublish = async (fn: () => Promise<{ publish: PdfPublishInfo[] }>): Promise<boolean> => {
    setBusy(true); setErr('');
    try { const r = await fn(); setPdf(p => p ? { ...p, publish: r.publish } : p); onChanged?.(); return true; }
    catch (e) { setErr((e as Error).message); return false; }
    finally { setBusy(false); }
  };
  const editPublish = (doc: string, cur?: PdfPublishInfo) => { setPubEdit(doc); setPubRepo(cur?.repo ?? ''); setPubPath(cur?.path ?? ''); setPubBranch(cur?.branch ?? ''); };
  const savePublish = async (doc: string) => {
    if (await updatePublish(() => api.setPdfPublish(project, { doc, repo: pubRepo, path: pubPath, branch: pubBranch || null }))) setPubEdit(null);
  };
  const copyPdf = async (l: PdfLinkInfo) => {
    const url = pdfLinkUrl(l);
    try { await navigator.clipboard.writeText(url); } catch { const el = document.querySelector<HTMLInputElement>(`[data-pdf-link-doc="${l.doc}"] input`); el?.select(); document.execCommand('copy'); }
    setCopiedPdf(l.token); setTimeout(() => setCopiedPdf(null), 2000);
  };

  return (
    <>
    <Dialog title={`Share “${title}”`} onClose={onClose}>
      {info && <div class="share-quick" data-share-quick={quick ? 'on' : 'off'}>
        <svg class="share-quick-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" /><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" /></svg>
        <span class="share-quick-say">
          <b>Anyone with the link</b>
          <small data-share-quick-state>{quick
            ? <>On{quick.joined ? ` · ${quick.joined} ${quick.joined === 1 ? 'person' : 'people'} came in through it` : ''} · made {madeAt(quick.createdAt)}</>
            // (a link keeps its role: the other role's link stays on — "Off" alone read as if switching the role had turned it off)
            : quickOf(quickRole === 'edit' ? 'view' : 'edit')
              ? `No ${quickRole === 'edit' ? 'editing' : 'viewing'} link yet — Copy link makes one; the ${quickRole === 'edit' ? 'viewing' : 'editing'} link stays on`
              : 'Off — Copy link turns it on'}</small>
        </span>
        <select value={quickRole} disabled={busy} aria-label="What the link lets people do" data-share-quick-role onChange={e => setQuickPick((e.target as HTMLSelectElement).value as 'view' | 'edit')}>
          <option value="view">Can view</option><option value="edit">Can edit</option>
        </select>
        <button type="button" class="btn" disabled={busy} data-share-quick-copy onClick={() => void copyQuick()}>{quick && copied === quick.token ? 'Copied ✓' : 'Copy link'}</button>
        {quick && <button type="button" class="mini" title="Turn this link off — its address stops working" disabled={busy} data-share-quick-off onClick={() => void revoke(quick)}>Turn off</button>}
        <div class="hint share-quick-hint">{quickRole === 'edit'
          ? 'Whoever has it can change everything in the project — write, comment, upload, delete files — without an account if they like, as a guest.'
          : 'Whoever has it can read every file with its comments, build the PDF, download and clone the project — without an account if they like, as a guest.'}
          {e2e && ' The project is end-to-end encrypted: they read it once someone who holds its key gives it to them (below) — a guest without an account cannot.'}</div>
      </div>}
      <div class="share-add">
        <input type="text" autofocus placeholder="Username or e-mail address" value={who} disabled={!info} onInput={e => { setWho((e.target as HTMLInputElement).value); setAdded(null); }}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void add(); } }} />
        <select value={role} onChange={e => setRole((e.target as HTMLSelectElement).value as 'view' | 'edit')}>
          <option value="edit">Editor</option><option value="view">Viewer</option>
        </select>
        <button class="btn" disabled={!who.trim() || busy || !info} onClick={() => void add()}>Add</button>
      </div>
      {added ? (
        <div class="share-added" data-share-added={added.pending ? 'invited' : 'added'}>
          <div class="hint">{added.pending
            ? <><b>{added.name}</b> gets access when they sign in with Google using that address. OverLyX sends them no e-mail — send them the address yourself:</>
            : <><b>{added.name}</b> can open it now; it is on their start page under <i>Shared with you</i>. OverLyX sends no e-mail — to take them straight to it, send them the address:</>}</div>
          <div class="share-link">
            <input type="text" readonly value={publicUrl(project, linkPath, linkView)} onFocus={e => (e.target as HTMLInputElement).select()} />
            <button type="button" class="btn" onClick={() => void copyAddress()}>{copiedAddress ? 'Copied ✓' : 'Copy address'}</button>
          </div>
        </div>
      ) : <div class="hint">Viewers can read and compile; editors can also change the documents and upload files. People invited by e-mail get access the moment they sign in with Google using that address (OverLyX sends them no e-mail).</div>}
      {err && <div class="err">{err}</div>}
      {info && (
        <>
          <h4>People with access</h4>
          <div class="share-list" data-share-members>
            <div class="share-row">
              <span class="avatar" style={{ background: 'var(--accent)' }} data-initials={initials(info.owner?.name ?? '?').length}>{initials(info.owner?.name ?? '?')}</span>
              <span class="who">{info.owner?.name ?? '—'}{info.owner && <small>{info.owner.id === user.id ? 'you' : info.owner.username}</small>}</span>
              <span class="role-static">Owner</span>
            </div>
            {info.members.map(m => (
              <div class="share-row" key={m.id} data-member={m.user?.username ?? m.email ?? ''}>
                {m.user
                  ? <span class="avatar" style={{ background: m.user.color, color: inkOn(m.user.color) }} data-initials={m.user.avatar ? undefined : initials(m.user.name).length}><AvatarContent name={m.user.name} src={m.user.avatar} /></span>
                  : <span class="avatar pending" title="Invited — has not signed in yet">✉</span>}
                <span class="who" title={m.user ? `${m.user.name} (${m.user.username})` : m.email ?? ''}>
                  {m.user ? m.user.name : m.email}
                  <small>{m.user ? m.user.username : 'invited, not signed in yet'}{m.via === 'link' ? (info.links.some(l => l.token === m.link) ? ' · via link' : ' · via a link, off now') : ''}</small>
                </span>
                {m.user && m.role === 'edit' && exceptions && <KeyTick on={!!exceptions.people[m.user.id]} busy={busy} title={`${m.user.name}’s agent may run on your API key in this project, billed to you`} onChange={on => void lendTo({ user: m.user!.id }, on)} />}
                <select value={m.role} disabled={busy} data-member-role onChange={e => {
                  const el = e.target as HTMLSelectElement;
                  if (el.value === 'owner') { el.value = m.role; if (m.user) void makeOwner(m.user); return; }
                  void update(() => api.setMemberRole(project, m.id, el.value as 'view' | 'edit'));
                }}>
                  <option value="edit">Editor</option><option value="view">Viewer</option>
                  {m.user && info.owner?.id === user.id && <option value="owner">Make owner…</option>}
                </select>
                <button class="mini" title="Remove access" disabled={busy} onClick={() => void update(() => api.removeMember(project, m.id))}>✕</button>
              </div>
            ))}
            {!info.members.length && <div class="hint">Nobody else yet — add people above or make a link.</div>}
          </div>
          <h4>Links</h4>
          <div class="share-links" data-share-links>
            {projectLinks.map(l => (
              <div class="share-link-item" key={l.token} data-share-link={l.role} data-link-token={l.token}>
                <div class="share-link">
                  <span class={'link-role ' + l.role}>{l.role === 'edit' ? 'Can edit' : 'Can view'}</span>
                  <input type="text" readonly value={shareUrl(l.token, project, linkPath, linkView)} onFocus={e => (e.target as HTMLInputElement).select()} />
                  <button class="btn" onClick={() => void copy(l)}>{copied === l.token ? 'Copied ✓' : 'Copy'}</button>
                  <button class="mini" title="Turn this link off" disabled={busy} data-link-off onClick={() => void revoke(l)}>✕</button>
                </div>
                <div class="hint small" data-link-created={l.createdAt}>
                  Made {madeAt(l.createdAt)}{l.agent ? <> by <b data-link-agent>{l.agent}</b></> : ''} · {l.joined ? `${l.joined} ${l.joined === 1 ? 'person' : 'people'} came in through it` : 'nobody has come in through it yet'}
                  {l.role === 'edit' && exceptions && <KeyTick on={!!exceptions.links[l.token]} busy={busy} title="Who comes in through this link may run the agent on your API key in this project, billed to you" onChange={on => void lendTo({ link: l.token }, on)} />}
                </div>
              </div>
            ))}
            {!projectLinks.length && <div class="hint">No links: only the people listed above can open the project.</div>}
            {projectLinks.length > 0 && <div class="hint">Whoever opens a link comes in with its role — without an account as a guest (under a name they give, or “Anonymous Otter”), who keeps the project by signing in.</div>}
          </div>
          {projectLinks.length > 0 && linkFiles.length > 0 && (
            <div class="share-link-file hint">
              They open <OpensFile files={linkFiles} path={linkPath} busy={busy} onPick={setLinkPath} attr="data-link-file" />
              {linkView && <span data-link-view>{' '}as you see it ({describeView(linkView)})</span>}
              {' '}— and give access to the whole project.
            </div>
          )}
          <div class="share-link-meta">
            {/* the file open now, or its folder, alone instead of the project */}
            {openPath && !e2e && <span class="hint" data-share-part>
              Or share only{' '}
              <button type="button" class="fallback-link" disabled={busy} data-share-file onClick={() => setFolderOpen({ path: openPath, file: true })}>this file…</button>
              {openPath.includes('/') && <>{' · '}<button type="button" class="fallback-link" disabled={busy} data-share-folder onClick={() => setFolderOpen({ path: openPath.slice(0, openPath.lastIndexOf('/')), file: false })}>its folder…</button></>}
            </span>}
            <button type="button" class="btn small" disabled={busy} data-link-new onClick={() => setNewLink(true)}>New link…</button>
          </div>
          <SharedFolders info={info} busy={busy} onOpen={setFolderOpen} />
          {e2e && <E2eShareKeys project={project} busy={busy} />}
          {!e2e && <>
          <h4>Public</h4>
          <label class="pref" data-public-toggle>
            <input type="checkbox" checked={!!info.public} disabled={busy} onChange={e => { const el = e.target as HTMLInputElement; const on = el.checked; el.checked = !on; void setPublic(on); }} />
            <span>Anyone can view this project, without an account
              <span class="sub">At its own address, like a public repository: people read it and present it, and clone it with git — no link or password needed. Only the people listed above can change it.</span>
            </span>
          </label>
          {info.public && (
            <>
              <div class="share-link" data-public-link>
                <input type="text" readonly value={publicUrl(project, linkPath, linkView)} onFocus={e => (e.target as HTMLInputElement).select()} />
                <button class="btn" onClick={() => void copyPublic()}>{copiedPublic ? 'Copied ✓' : 'Copy link'}</button>
              </div>
              <div class="share-link-file hint">
                {linkFiles.length > 0 && <>Opens <OpensFile files={linkFiles} path={linkPath} busy={busy} onPick={setLinkPath} attr="data-public-file" />{linkView && <> as you see it ({describeView(linkView)})</>}. </>}
                Clone: <code>git clone {location.origin}/git/{project}.git</code>
                {info.visitors ? ` · Opened by ${info.visitors} ${info.visitors === 1 ? 'person' : 'people'} so far.` : ''}
              </div>
            </>
          )}
          <h4>Public PDF link</h4>
          <div class="hint">A stable address that serves the latest PDF of a document to anyone — link it from your web page, or embed it. It is rebuilt when the project changed; readers need no account.</div>
          <div class="pdf-links" data-pdf-links>
            {(pdf?.docs ?? []).map(d => {
              const l = pdf?.links.find(x => x.doc === d);
              return (
                <div key={d} data-pdf-link-doc={d}>
                  <div class="pdf-link-row">
                    <span class="doc" title={d}>📄 {d}</span>
                    {l ? (
                      <>
                        <input type="text" readonly value={pdfLinkUrl(l)} onFocus={e => (e.target as HTMLInputElement).select()} />
                        <button class="btn" disabled={busy} onClick={() => void copyPdf(l)}>{copiedPdf === l.token ? 'Copied ✓' : 'Copy'}</button>
                        <button class="mini" title="Turn the link off — the address stops working" disabled={busy} data-pdf-link-off onClick={() => void updatePdf(() => api.deletePdfLink(project, l.token))}>✕</button>
                      </>
                    ) : <button class="btn small" disabled={busy} data-pdf-link-on onClick={() => void updatePdf(() => api.createPdfLink(project, d))}>Turn on</button>}
                  </div>
                  {l && <div class="hint small">{l.built ? '' : 'Not built yet — the first reader waits for the build. '}{l.hits ? `Fetched ${l.hits} time${l.hits === 1 ? '' : 's'}${l.lastHitAt ? `, last ${ago(l.lastHitAt)}` : ''}.` : 'Nobody has fetched it yet.'}</div>}
                  {pdf?.publishAvailable && (() => {
                    const pub = pdf.publish.find(x => x.doc === d);
                    return (
                      <div class="pdf-publish" data-pdf-publish-doc={d}>
                        {pub && pubEdit !== d && (
                          <div class="hint small">
                            After every build the PDF is committed to <a href={pub.htmlUrl} target="_blank" rel="noopener">{pub.repo}:{pub.path}</a>{pub.branch ? ` (${pub.branch})` : ''} —{' '}
                            {pub.lastError ? <span class="err">{pub.lastError}</span> : pub.lastPushedAt ? `last pushed ${ago(pub.lastPushedAt)}` : 'nothing pushed yet'}.{' '}
                            <button class="mini" disabled={busy} data-pdf-publish-push onClick={() => void updatePublish(() => api.pushPdfPublish(project, d))}>Push now</button>{' '}
                            <button class="mini" disabled={busy} onClick={() => editPublish(d, pub)}>Change…</button>{' '}
                            <button class="mini" disabled={busy} title="Stop publishing (the file in the repository stays)" data-pdf-publish-off onClick={() => void updatePublish(() => api.deletePdfPublish(project, d))}>✕</button>
                          </div>
                        )}
                        {!pub && pubEdit !== d && <button type="button" class="fallback-link left" data-pdf-publish-on onClick={() => editPublish(d)}>Also commit the PDF to a GitHub repository (GitHub Pages)…</button>}
                        {pubEdit === d && (
                          <form class="share-add pdf-publish-form" onSubmit={e => { e.preventDefault(); void savePublish(d); }}>
                            <input type="text" placeholder="owner/repository" value={pubRepo} disabled={busy} data-pdf-publish-repo onInput={e => setPubRepo((e.target as HTMLInputElement).value)} />
                            <input type="text" placeholder="path/in/repo/name.pdf" value={pubPath} disabled={busy} data-pdf-publish-path onInput={e => setPubPath((e.target as HTMLInputElement).value)} />
                            <input type="text" class="branch" placeholder="branch" title="Branch (the default branch when empty)" value={pubBranch} disabled={busy} onInput={e => setPubBranch((e.target as HTMLInputElement).value)} />
                            <button class="btn" disabled={busy || !pubRepo.trim() || !pubPath.trim()} data-pdf-publish-save>Save & push</button>
                            <button type="button" class="mini" disabled={busy} onClick={() => setPubEdit(null)}>Cancel</button>
                          </form>
                        )}
                      </div>
                    );
                  })()}
                </div>
              );
            })}
            {pdf && !pdf.docs.length && <div class="hint">No documents in this project yet.</div>}
          </div>
          </>}
          {/* (the whole activity log is in History ▸ Whole project; an administrator's access stays in sight here) */}
          {(activity ?? []).some(e => e.action === 'admin-access') && <>
            <h4>Administrator access</h4>
            <div class="share-activity git-tokens" data-share-activity>
              {(activity ?? []).filter(e => e.action === 'admin-access').slice(0, 5).map(e => (
                <div class="git-token admin" key={e.id}>
                  <span class="name">{e.user ? (e.user.id === user.id ? 'You' : e.user.name) : 'Someone'}</span>
                  <span class="what">{describe(e)}</span>
                  <span class="meta">{ago(e.at)}</span>
                </div>
              ))}
            </div>
          </>}
          <div class="hint" data-share-activity-where>Who opened, built, pulled or pushed the project and changed its sharing: History ▸ Whole project, in any of its documents (the clock in the left bar).</div>

        </>
      )}
    </Dialog>
    {newLink && <NewLinkDialog title={title} path={linkPath} onClose={() => setNewLink(false)} onCreate={r => update(() => api.createLink(project, r))} />}
    {folderOpen && <FolderShareDialog project={project} folder={folderOpen.path} file={folderOpen.file} user={user} onClose={() => setFolderOpen(null)} onChanged={() => { void api.share(project).then(setInfo).catch(() => {}); onChanged?.(); }} />}
    </>
  );
}

/** The folders and files of the project shared on their own: each with its people and links, opened in its own dialog. */
function SharedFolders({ info, busy, onOpen }: { info: ShareInfo; busy: boolean; onOpen: (part: { path: string; file: boolean }) => void }) {
  const folders = [...new Set([...(info.folderMembers ?? []).map(m => m.path), ...info.links.flatMap(l => (l.path ? [l.path] : []))])].sort();
  if (!folders.length) return null;
  return (
    <>
      <h4>Shared folders and files</h4>
      <div class="hint">Shared on their own: these people and links reach that folder or file and nothing else of the project.</div>
      <div class="share-list" data-shared-folders>
        {folders.map(f => {
          const people = (info.folderMembers ?? []).filter(m => m.path === f);
          const links = info.links.filter(l => l.path === f);
          const what = [
            people.length && people.map(m => m.user?.name ?? m.email).slice(0, 3).join(', ') + (people.length > 3 ? ` and ${people.length - 3} more` : ''),
            links.length && `${links.length} link${links.length === 1 ? '' : 's'}`,
          ].filter(Boolean).join(' · ');
          const kind = info.sharedKinds?.[f];
          return (
            <div class="share-row" key={f} data-shared-folder={f}>
              <span class="avatar pending" aria-hidden="true">{kind === 'file' ? '📄' : '🗀'}</span>
              <span class="who" title={f}>{f}<small>{kind ? what : `not there any more · ${what}`}</small></span>
              <button class="btn small" disabled={busy} onClick={() => onOpen({ path: f, file: kind === 'file' })}>Manage…</button>
            </div>
          );
        })}
      </div>
    </>
  );
}

/**
 * Share one folder — or one file (`file`) — of a project on its own: who is added here, and whoever
 * opens one of its links, reaches that and nothing else of the project (server foldershares.ts). The
 * project's people keep all of it — a link they open lands them in the folder, or on the file.
 */
export function FolderShareDialog({ project, folder, file = false, name, user, onClose, onChanged }: {
  project: string; folder: string; /** `folder` names a file */ file?: boolean; /** what it is called (a folder's document group's title) */ name?: string | null; user: User; onClose: () => void; onChanged?: () => void;
}) {
  const it = file ? 'file' : 'folder';
  const [info, setInfo] = useState<ShareInfo | null>(null);
  const [err, setErr] = useState('');
  const [who, setWho] = useState('');
  const [role, setRole] = useState<'view' | 'edit'>('view');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [newLink, setNewLink] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () => api.share(project).then(i => { if (alive) setInfo(i); }).catch(e => { if (alive) setErr((e as Error).message); });
    void load();
    const t = setInterval(() => { if (!document.hidden) void load(); }, 4000);
    window.addEventListener('focus', load);
    return () => { alive = false; clearInterval(t); window.removeEventListener('focus', load); };
  }, [project]);
  const update = async (fn: () => Promise<{ share: ShareInfo }>): Promise<boolean> => {
    setBusy(true); setErr('');
    try { const r = await fn(); setInfo(r.share); onChanged?.(); return true; }
    catch (e) { setErr((e as Error).message); return false; }
    finally { setBusy(false); }
  };
  const add = async () => { if (!who.trim() || busy) return; if (await update(() => api.addMember(project, who.trim(), role, folder))) setWho(''); };
  const copy = async (l: ShareLinkInfo) => {
    const url = shareUrl(l.token, project, folder);
    try { await navigator.clipboard.writeText(url); } catch { const el = document.querySelector<HTMLInputElement>(`[data-link-token="${l.token}"] input`); el?.select(); document.execCommand('copy'); }
    setCopied(l.token); setTimeout(() => setCopied(c => (c === l.token ? null : c)), 2000);
  };
  const revoke = async (l: ShareLinkInfo) => {
    const what = `The ${l.role === 'edit' ? 'editing' : 'viewing'} link to this ${it}, made ${madeAt(l.createdAt)}, stops working: nobody new comes in through it.`;
    let remove = false;
    if (l.joined) {
      const r = await uiConfirmCheck('Turn this link off?', what, { label: l.joined === 1 ? 'Also remove the one person who came in through it' : `Also remove the ${l.joined} people who came in through it`, checked: true }, { okLabel: 'Turn off' });
      if (r === null) return;
      remove = r;
    } else if (!await uiConfirm('Turn this link off?', what, { okLabel: 'Turn off' })) return;
    await update(() => api.revokeLink(project, l.token, remove));
  };
  const folderName = name ?? folder.split('/').pop()!;
  const projectTitle = info?.title ?? projectShortName(project);
  const people = (info?.folderMembers ?? []).filter(m => m.path === folder);
  // shares of a folder holding this one (this file) reach it too
  const above = (info?.folderMembers ?? []).filter(m => folder.startsWith(m.path + '/'));
  const links = info?.links.filter(l => l.path === folder) ?? [];
  const row = (m: FolderMember, editable: boolean) => (
    <div class="share-row" key={m.id} data-member={m.user?.username ?? m.email ?? ''}>
      {m.user
        ? <span class="avatar" style={{ background: m.user.color, color: inkOn(m.user.color) }} data-initials={m.user.avatar ? undefined : initials(m.user.name).length}><AvatarContent name={m.user.name} src={m.user.avatar} /></span>
        : <span class="avatar pending" title="Invited — has not signed in yet">✉</span>}
      <span class="who" title={m.user ? `${m.user.name} (${m.user.username})` : m.email ?? ''}>
        {m.user ? m.user.name : m.email}
        <small>{m.user ? m.user.username : 'invited, not signed in yet'}{m.via === 'link' ? (info!.links.some(l => l.token === m.link) ? ' · via link' : ' · via a link, off now') : ''}{editable ? '' : ` · all of ${m.path}`}</small>
      </span>
      {editable
        ? <select value={m.role} disabled={busy} data-member-role onChange={e => void update(() => api.setFolderMemberRole(project, m.id, (e.target as HTMLSelectElement).value as 'view' | 'edit'))}>
            <option value="edit">Editor</option><option value="view">Viewer</option>
          </select>
        : <span class="role-static">{m.role === 'edit' ? 'Editor' : 'Viewer'}</span>}
      {editable && <button class="mini" title={`Stop sharing the ${it} with them`} disabled={busy} onClick={() => void update(() => api.removeFolderMember(project, m.id))}>✕</button>}
    </div>
  );
  return (
    <>
    <Dialog title={file ? `Share “${folderName}”` : `Share the folder “${folderName}”`} onClose={onClose}>
      <div class="hint" data-folder-share={folder}>
        {file
          ? <>Only this file ({folder}) of “{projectTitle}”: who you add here, and whoever opens one of its links, sees it and nothing else of the project — not the pictures or other files it uses either (share its folder for those). The project’s own people keep all of it.</>
          : <>Only this folder ({folder}) of “{projectTitle}”: who you add here, and whoever opens one of its links, sees it and nothing else of the project. The project’s own people keep all of it.</>}
      </div>
      <div class="share-add">
        <input type="text" autofocus placeholder="Username or e-mail address" value={who} disabled={!info} onInput={e => setWho((e.target as HTMLInputElement).value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void add(); } }} />
        <select value={role} onChange={e => setRole((e.target as HTMLSelectElement).value as 'view' | 'edit')}>
          <option value="view">Viewer</option><option value="edit">Editor</option>
        </select>
        <button class="btn" disabled={!who.trim() || busy || !info} onClick={() => void add()}>Add</button>
      </div>
      {err && <div class="err">{err}</div>}
      {info && (
        <>
          <h4>People with access to the {it}</h4>
          <div class="share-list" data-share-members>
            <div class="share-row">
              <span class="avatar" style={{ background: 'var(--accent)' }} data-initials={initials(info.owner?.name ?? '?').length}>{initials(info.owner?.name ?? '?')}</span>
              <span class="who">{info.owner?.name ?? '—'}<small>{info.owner?.id === user.id ? 'you' : info.owner?.username}{info.members.length ? ` · and the ${info.members.length === 1 ? 'one person' : `${info.members.length} people`} the project is shared with` : ''}</small></span>
              <span class="role-static">Owner</span>
            </div>
            {above.map(m => row(m, false))}
            {people.map(m => row(m, true))}
            {!people.length && !above.length && <div class="hint">Shared with nobody on its own yet — add people above or make a link.</div>}
          </div>
          <h4>Links to the {it}</h4>
          <div class="share-links" data-share-links>
            {links.map(l => (
              <div class="share-link-item" key={l.token} data-share-link={l.role} data-link-token={l.token}>
                <div class="share-link">
                  <span class={'link-role ' + l.role}>{l.role === 'edit' ? 'Can edit' : 'Can view'}</span>
                  <input type="text" readonly value={shareUrl(l.token, project, folder)} onFocus={e => (e.target as HTMLInputElement).select()} />
                  <button class="btn" onClick={() => void copy(l)}>{copied === l.token ? 'Copied ✓' : 'Copy'}</button>
                  <button class="mini" title="Turn this link off" disabled={busy} data-link-off onClick={() => void revoke(l)}>✕</button>
                </div>
                <div class="hint small" data-link-created={l.createdAt}>
                  Made {madeAt(l.createdAt)}{l.agent ? <> by <b data-link-agent>{l.agent}</b></> : ''} · {l.joined ? `${l.joined} ${l.joined === 1 ? 'person' : 'people'} came in through it` : 'nobody has come in through it yet'}
                </div>
              </div>
            ))}
            {!links.length && <div class="hint">No links to the {it}.</div>}
          </div>
          <div class="share-link-meta">
            <button type="button" class="btn small" disabled={busy} data-link-new onClick={() => setNewLink(true)}>New link…</button>
          </div>
          {file
            ? <div class="hint">Viewers read it and build its PDF; editors also change it. Shared for editing, it is built from itself alone — for everyone — so pictures and files it uses stay out of its PDF: share its folder instead if it needs them. Search, git, the project’s other files and its people stay hidden from them.</div>
            : <div class="hint">Viewers read the folder’s documents and files and build their PDFs; editors also change them and add, rename and delete files inside it. Shared for editing, its documents are built from the folder alone. Search, git, the project’s other files and its people stay hidden from them.</div>}
        </>
      )}
    </Dialog>
    {newLink && <NewLinkDialog title={folderName} path={null} folder={folder} file={file} onClose={() => setNewLink(false)} onCreate={r => update(() => api.createLink(project, r, folder))} />}
    </>
  );
}

/**
 * New link…: what a link would give away, with each role to pick from — the role the link then keeps
 * for good. A link reaches whoever it is passed on to, account or not, and opens the whole project.
 */
function NewLinkDialog({ title, path, folder, file = false, onCreate, onClose }: { title: string; path: string | null; /** a link to this folder alone — this file (`file`) */ folder?: string; file?: boolean; onCreate: (role: 'view' | 'edit') => Promise<boolean>; onClose: () => void }) {
  const [role, setRole] = useState<'view' | 'edit'>('view');
  const [busy, setBusy] = useState(false);
  const create = async () => { setBusy(true); if (await onCreate(role)) onClose(); else setBusy(false); };
  const choice = (r: 'view' | 'edit', label: string, sub: string) => (
    <label class="pref"><input type="radio" name="ol-new-link-role" data-new-link-role={r} checked={role === r} onChange={() => setRole(r)} /><span>{label}<span class="sub">{sub}</span></span></label>
  );
  return (
    <Dialog title={`New link to “${title}”`} onClose={onClose}
      buttons={<button class="btn primary" disabled={busy} data-link-create onClick={() => void create()}>Create link</button>}>
      {folder && file
        ? <p>Anyone who has the link sees the file {folder} and nothing else of the project — without an account if they like, as a guest under a name they choose or anonymously. A forwarded link works just the same; the project’s own people land on the file.</p>
        : folder
        ? <p>Anyone who has the link sees the folder {folder} — its files, and nothing else of the project — without an account if they like, as a guest under a name they choose or anonymously. A forwarded link works just the same; the project’s own people land in the folder.</p>
        : <p>Anyone who has the link comes into the whole project — every file in it{path ? `, not only ${path}` : ''} — without an account if they like, as a guest under a name they choose or anonymously. A forwarded link works just the same.</p>}
      {folder && file ? choice('view', 'Can view', 'Read it with its comments, and build its PDF.')
        : folder ? choice('view', 'Can view', 'Read the folder’s documents and files with their comments, and build their PDFs.')
        : choice('view', 'Can view', 'Read every file with its comments and history, build the PDF, download the project and clone it with git.')}
      {folder && file ? choice('edit', 'Can edit', 'Also change it: write and comment, accept or reject tracked changes. Its PDF is then built from this file alone, for everyone.')
        : folder ? choice('edit', 'Can edit', 'Also change them: write and comment, upload, rename and delete files inside the folder, accept or reject tracked changes.')
        : choice('edit', 'Can edit', 'Also change everything: write and comment, upload, rename and delete files, accept or reject tracked changes, restore earlier versions.')}
      <p class="hint">The link keeps this role for good: for another, make another link. Whoever comes in through it stays until you remove them, or turn the link off with ✕.</p>
    </Dialog>
  );
}
