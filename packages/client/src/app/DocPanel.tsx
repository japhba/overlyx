/**
 * The left panel: one project at a time — a switcher at the top, then the project's files (the
 * file browser without its own project picker). A document in the tree expands into its outline:
 * the open one by itself, live (the editor's headings, with the section tools); any other with
 * its twisty, from the file on disk (`GET /api/docs/<id>/outline`) — a heading of another
 * document opens that document at the heading. The 🔍 beside the project switches the panel to
 * Search in the project (app/ProjectSearch.tsx; Ctrl+Shift+F, the `ol:project-search` event).
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { EditorView } from 'prosemirror-view';
import { api, type Project, type TexHeading } from '../api';
import { FileBrowser, projectLabel, useProjectEvents } from './FileBrowser';
import { projectDocs } from './Home';
import { lastFileOf } from './lastfile';
import { Outline, type OutlineItem } from './Outline';
import { ProjectSearch } from './ProjectSearch';
import { MODERN_ICONS, iconSvg } from './modernicons';
import { editorContext } from '../editor/context';
import { projectOfDoc } from '@overlyx/core';

export interface DocPanelProps {
  /** the file shown (project/path, no prefix) */
  current: string | null;
  /** the document open in the editor (its outline is live) */
  currentDoc: string | null;
  refreshKey: number;
  outline: OutlineItem[];
  activePos: number;
  view: EditorView | null;
  onOpen: (id: string, opts?: { heading?: number }) => void;
  onHide: () => void;
  /** the project the panel shows (for the Share button and the menus) */
  onProject?: (p: Project | null) => void;
  notify: (text: string, kind?: 'info' | 'error') => void;
}

const stored = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };

/** a Search asked for before the panel was there (App.tsx shows the panel, then it mounts) */
let pendingSearch: { query?: string } | null = null;
/** Show the files panel's Search (App.tsx opens the panel too): `query` fills it in. */
export function openProjectSearch(query?: string): void {
  pendingSearch = { query };
  window.dispatchEvent(new CustomEvent('ol:project-search', { detail: { query } }));
  setTimeout(() => { pendingSearch = null; }, 2000);
}

export function DocPanel({ current, currentDoc, refreshKey, outline, activePos, view, onOpen, onHide, onProject, notify }: DocPanelProps) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [picked, setPicked] = useState<string | null>(() => stored('ol.project'));
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [statics, setStatics] = useState<Record<string, TexHeading[]>>({});
  // fsTick: the server told us the project's files changed on disk (SSE), or the window came back
  // into focus — reload the panel and the file browser without any refresh button
  const [fsTick, setFsTick] = useState(0);
  // the files, or Search in the project (the box focused anew on each Ctrl+Shift+F)
  const [searching, setSearching] = useState(() => !!pendingSearch);
  const [searchFocus, setSearchFocus] = useState<{ n: number; query?: string }>(() => (pendingSearch ? { n: 1, query: pendingSearch.query } : { n: 0 }));
  useEffect(() => {
    pendingSearch = null;
    const f = (e: Event) => { pendingSearch = null; setSearching(true); setSearchFocus(s => ({ n: s.n + 1, query: (e as CustomEvent<{ query?: string }>).detail?.query })); };
    window.addEventListener('ol:project-search', f);
    return () => window.removeEventListener('ol:project-search', f);
  }, []);
  const listKey = refreshKey + fsTick;
  const load = () => api.projects().then(r => setProjects(r.projects)).catch(() => {});
  useEffect(() => { void load(); }, [listKey]);
  useEffect(() => {
    const f = () => setFsTick(t => t + 1);
    window.addEventListener('focus', f);
    return () => window.removeEventListener('focus', f);
  }, []);

  // the project shown: the current file's, else the last picked one, else the first
  const currentProject = current ? projectOfDoc(current) || null : null;
  useEffect(() => { if (currentProject) setPicked(currentProject); }, [currentProject]);
  // the open file's project is not in the list loaded before (created, or shared with us, since): load it again — once per project
  const refetchedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!currentProject || !projects.length || projects.some(p => p.name === currentProject) || refetchedFor.current === currentProject) return;
    refetchedFor.current = currentProject;
    void load();
  }, [currentProject, projects]);
  useEffect(() => { if (picked) try { localStorage.setItem('ol.project', picked); } catch { /* ignore */ } }, [picked]);
  const groups = useMemo(() => {
    const byTitle = (a: Project, b: Project) => Number((b.kind ?? '') === 'example') - Number((a.kind ?? '') === 'example') || projectLabel(a).localeCompare(projectLabel(b));
    return [
      { label: 'Your projects', items: projects.filter(p => (p.via ?? 'owner') === 'owner').sort(byTitle) },
      { label: 'Shared with you', items: projects.filter(p => p.via === 'member' || p.via === 'link' || p.via === 'public').sort(byTitle) },
      { label: 'Opened as administrator', items: projects.filter(p => p.via === 'admin').sort(byTitle) },
    ].filter(g => g.items.length);
  }, [projects]);
  const selected = useMemo(() => {
    if (currentProject && projects.some(p => p.name === currentProject)) return currentProject;
    if (picked && projects.some(p => p.name === picked)) return picked;
    return groups[0]?.items[0]?.name ?? null;
  }, [currentProject, picked, projects, groups]);
  const project = projects.find(p => p.name === selected) ?? null;
  useProjectEvents(selected, () => setFsTick(t => t + 1));
  const reported = useRef<string | null>(null);
  useEffect(() => { const key = project ? `${project.name}:${project.role}:${project.via}` : ''; if (reported.current !== key) { reported.current = key; onProject?.(project); } }, [project]);
  const docs = useMemo(() => (project ? projectDocs(project) : []), [project]);

  // the open document is expanded (its outline is the live one)
  useEffect(() => { if (currentDoc) setExpanded(e => (e[currentDoc] ? e : { ...e, [currentDoc]: true })); }, [currentDoc]);

  // the agent's context: which documents are open here (the active one first)
  useEffect(() => {
    const fn = () => {
      const open = project ? docs.map(d => `${project.name}/${d}`).filter(id => expanded[id]) : [];
      const active = currentDoc ?? current;
      return active ? [active, ...open.filter(id => id !== active)] : open;
    };
    editorContext.openDocs = fn;
    return () => { if (editorContext.openDocs === fn) editorContext.openDocs = undefined; };
  });

  /** switching projects opens the file of the other project that was open last, else its main document (one project at a time) */
  const switchProject = (name: string) => {
    const p = projects.find(x => x.name === name);
    if (!p) return;
    setPicked(name);
    const last = lastFileOf(p), d = projectDocs(p, true)[0];
    if (last) onOpen(last);
    else if (d) onOpen(`${name}/${d}`);
    else onOpen(name);   // no documents yet: open the project itself (App.tsx's ProjectRootPanel offers to create one)
  };

  const fetchStatic = (id: string) => {
    // (offline — no answer at all — the entry just stays without headings; a server's refusal is said, with the file)
    api.docOutline(id).then(r => setStatics(s => ({ ...s, [id]: r.headings }))).catch(e => { setStatics(s => ({ ...s, [id]: s[id] ?? [] })); if ((e as { status?: number }).status && (e as { status?: number }).status !== 404) notify(`Could not read the outline of ${id.split('/').pop()}: ${(e as Error).message}`, 'error'); });
  };
  const toggle = (id: string) => {
    const open = !expanded[id];
    setExpanded(e => ({ ...e, [id]: open }));
    if (open && id !== currentDoc) fetchStatic(id);
  };
  // expanded tabs of documents that are not open show the file's headings; refreshed when the panel reloads
  useEffect(() => { for (const d of docs) { const id = `${project!.name}/${d}`; if (expanded[id] && id !== currentDoc) fetchStatic(id); } }, [listKey, currentDoc, project?.name]);

  const staticOutline = (id: string) => {
    const hs = statics[id];
    if (!hs) return <div class="outline-loading">Loading…</div>;
    if (!hs.length) return <div class="outline-empty">No sections.</div>;
    return hs.map(h => (
      <div key={h.n} class={'outline-item static l' + Math.min(5, h.level)} title={h.text} data-heading={h.n} onMouseDown={e => e.preventDefault()} onClick={() => onOpen(id, { heading: h.n })}>
        <span class="outline-text">{h.num && <span class="num">{h.num}</span>}{h.text}</span>
      </div>
    ));
  };

  return (
    <div class="docpanel" data-project={project?.name ?? ''}>
      <div class="panel-tabs project-bar">
        <select class="project-switch" value={selected ?? ''} onChange={e => switchProject((e.target as HTMLSelectElement).value)} title="Switch to another project (one project is open at a time)" aria-label="Project">
          {!projects.length && <option value="">(no projects)</option>}
          {groups.map(g => (
            <optgroup key={g.label} label={g.label}>
              {g.items.map(p => <option key={p.name} value={p.name}>{projectLabel(p)}{p.via === 'admin' && p.owner ? ` — ${p.owner.username}` : p.via === 'member' || p.via === 'link' || p.via === 'public' ? ` — ${p.owner?.name ?? 'shared'}${p.role === 'view' ? ' (view)' : ''}` : ''}</option>)}
            </optgroup>
          ))}
        </select>
        {project && (project.via ?? 'owner') !== 'owner' && <span class={'badge' + (project.role === 'view' ? ' view' : '')} title={project.role === 'view' ? 'Shared with you for viewing' : 'Shared with you for editing'}>{project.via === 'admin' ? 'admin' : project.role === 'view' ? 'view' : 'edit'}</span>}
        {/* (searching is the project's people's: someone with only a folder of it has none) */}
        {!project?.partial && <button class={'search-toggle' + (searching ? ' on' : '')} aria-pressed={searching} data-search-toggle
          title={searching ? 'Back to the files' : 'Search in the project (Ctrl+Shift+F)'}
          onClick={() => { if (!searching) setSearchFocus(s => ({ n: s.n + 1 })); setSearching(!searching); }}
          dangerouslySetInnerHTML={{ __html: iconSvg(MODERN_ICONS.find, 15) }} />}
        <button class="hide" title="Hide the files panel (Ctrl+Alt+O)" onClick={onHide}>«</button>
      </div>
      <ProjectSearch project={project} hidden={!searching} focusKey={searchFocus.n} initial={searchFocus.query} />
      <div class="panel-body" hidden={searching}>
        <FileBrowser current={current} project={selected} refreshKey={listKey} onOpen={id => onOpen(id)} outlines={{
          open: id => !!expanded[id],
          toggle,
          render: id => id === currentDoc ? <Outline view={view} items={outline} activePos={activePos} /> : staticOutline(id),
        }} />
      </div>
    </div>
  );
}
