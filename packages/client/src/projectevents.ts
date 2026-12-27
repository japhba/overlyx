/**
 * Server-sent events of a project (GET /api/projects/:project/events): the file list changed on
 * disk ({ kind: 'files' }) or a graphics file was written ({ kind: 'graphics', path, v } — `path`
 * relative to the project, `v` the file's mtime), or its settings changed ({ kind: 'settings' }:
 * app/projectsettings.ts). One EventSource per project, shared by the file
 * browser and every graphics inset of the open documents; it is closed a moment after the last
 * subscriber left (node views come and go while a document re-renders). It outlives a deploy's
 * restart (eventstream.ts); after a gap the subscribers hear "files" and "settings", so that what
 * changed meanwhile is read again.
 */
import { API_BASE } from './api';
import { liveStream, type LiveStream } from './eventstream';

export type ProjectEvent = { kind: 'files' } | { kind: 'graphics'; path: string; v: number } | { kind: 'settings' };
type Listener = (ev: ProjectEvent) => void;

const streams = new Map<string, { stream: LiveStream | null; subs: Set<Listener>; closeTimer?: ReturnType<typeof setTimeout> }>();

/**
 * The last version of each figure file this window heard of, by project and path. A figure's address
 * carries it (editor/context.ts figureUrl), so what is drawn anew — a paragraph rendered again, a
 * second view of the figure, a dialog — shows the file as it is now, not the picture the browser
 * keeps under the address without it.
 */
const versions = new Map<string, Map<string, number>>();
export function noteGraphicsVersion(project: string, path: string, v: number): void {
  let m = versions.get(project);
  if (!m) versions.set(project, m = new Map());
  m.set(path, v);
}
/** The version of the figure that may be any of `candidates` (figureCandidates), 0 when it has not changed since this window opened. */
export function graphicsVersion(project: string, candidates: string[]): number {
  let v = 0;
  for (const [path, at] of versions.get(project) ?? []) if (at > v && candidates.some(c => sameGraphicsFile(path, c))) v = at;
  return v;
}

/** projects whose events are made in this browser, not by the server (end-to-end encrypted ones: e2e/install.ts) */
let local: (project: string) => boolean = () => false;
export function setLocalProjectEvents(fn: (project: string) => boolean): void { local = fn; }

/** An event of a project whose files live in this browser (its file list changed, a figure was decrypted). */
export function emitProjectEvent(project: string, ev: ProjectEvent): void {
  if (ev.kind === 'graphics') noteGraphicsVersion(project, ev.path, ev.v);
  for (const l of [...(streams.get(project)?.subs ?? [])]) { try { l(ev); } catch (e) { console.error('project event listener failed', e); } }
}

export function subscribeProjectEvents(project: string, cb: Listener): () => void {
  if (local(project)) {
    let s = streams.get(project);
    if (!s) streams.set(project, s = { stream: null, subs: new Set() });
    s.subs.add(cb);
    const mine = s;
    return () => { mine.subs.delete(cb); };
  }
  if (typeof EventSource === 'undefined') return () => {};
  let s = streams.get(project);
  if (!s) {
    const subs = new Set<Listener>();
    const tell = (ev: ProjectEvent) => { for (const l of [...subs]) { try { l(ev); } catch (e) { console.error('project event listener failed', e); } } };
    const stream = liveStream(`${API_BASE}/api/projects/${encodeURIComponent(project)}/events`, {
      message: (m: MessageEvent) => {
        let ev: ProjectEvent;
        try { ev = JSON.parse(String(m.data)); } catch { return; }
        if (!ev || typeof ev !== 'object' || !('kind' in ev)) return;
        if (ev.kind === 'graphics' && ev.path) noteGraphicsVersion(project, ev.path, ev.v);
        tell(ev);
      },
      // events were missed (a deploy, a laptop asleep): the file list and the settings are read again
      open: again => { if (again) { tell({ kind: 'files' }); tell({ kind: 'settings' }); } },
    });
    s = { stream, subs };
    streams.set(project, s);
  }
  clearTimeout(s.closeTimer);
  s.subs.add(cb);
  const mine = s;
  return () => {
    mine.subs.delete(cb);
    if (mine.subs.size || streams.get(project) !== mine) return;
    clearTimeout(mine.closeTimer);
    mine.closeTimer = setTimeout(() => { if (!mine.subs.size && streams.get(project) === mine) { mine.stream?.close(); streams.delete(project); } }, 3000);
  };
}

const norm = (p: string) => p.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/\/{2,}/g, '/').replace(/\/\.\//g, '/');
const stripExt = (p: string) => p.replace(/\.[A-Za-z0-9]{1,5}$/, '');

/**
 * Does the graphics event for `changed` (project-relative, with its extension) concern the inset
 * that shows `wanted` (project-relative as written in the document — LaTeX allows the extension
 * to be left out; the callers ask for each `\graphicspath` candidate, editor/context.ts figureCandidates)?
 */
export function sameGraphicsFile(changed: string, wanted: string): boolean {
  const a = norm(changed), b = norm(wanted);
  if (!a || !b) return false;
  if (a === b) return true;
  return /\.[A-Za-z0-9]{1,5}$/.test(b) ? false : stripExt(a) === b;
}
