/**
 * File ▸ Import PowerPoint…: a .pptx becomes a deck whose slides are made of the deck's own objects
 * — text boxes, pictures, shapes, tables, notes — at their places (core pptx/import.ts). The file is
 * read here, in the browser, and never sent to the server: the server receives the deck's
 * index.html and its pictures, through the same calls the PDF import uses. The deck gets a folder
 * named after the file (`talk/`, `talk-2/` …), its pictures `media/1.png` … beside its index.html;
 * what was approximated or left out is said once, in a dialog (`onDone`'s summary).
 */
import { api } from '../api';
import { importPptx, summaryText } from '@overlyx/core/pptx/import.ts';
import { commonGoogle } from '@overlyx/core/pptx/fonts.ts';
import { fontCatalog, type Catalog } from '../fonts/googlefont';
import { googleFontSpec } from './deckfonts';

/** the largest file read (the import's own limits — slides, pictures, unpacked size — apply inside it) */
export const PPTX_IMPORT_MAX_BYTES = 300 * 1024 * 1024;

/** whether this browser draws a picture's bytes (decoded once, then let go of) */
async function decodes(bytes: Uint8Array, mime: string): Promise<boolean> {
  if (mime === 'image/svg+xml' || typeof createImageBitmap !== 'function') return true;
  try {
    const bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime }));
    bmp.close();
    return true;
  } catch {
    return false;
  }
}

export async function importPptxAsDeck(project: string, file: File, progress?: (done: number, total: number) => void, parent = '', onUpload?: (done: number, total: number) => void): Promise<{ id: string; path: string; summary: string }> {
  if (file.size > PPTX_IMPORT_MAX_BYTES) throw new Error(`the file is larger than ${PPTX_IMPORT_MAX_BYTES / 1048576} MB.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  // a face the file names that is a Google font is linked by its name (the server's copy of Google's catalogue)
  const catalog: Catalog = await fontCatalog();
  const byName = new Map(catalog.families.map(f => [f.f.toLowerCase(), f]));
  const google = (name: string) => { const e = byName.get(name.toLowerCase()); return e ? googleFontSpec(e) : commonGoogle(name); };
  const title = file.name.replace(/\.pptx$/i, '').trim() || 'Imported slides';
  const r = await importPptx(bytes, { title, google, decodes, progress });
  const folder = (parent ? parent.replace(/\/+$/, '') + '/' : '') + (title.replace(/[^\p{L}\p{N} ._-]+/gu, '-').replace(/^[-. ]+|[-. ]+$/g, '').slice(0, 60) || 'slides');
  // the folder: the file's name, or with -2, -3 … when it is taken (the server refuses an existing one)
  let created: { id: string; path: string } | null = null;
  for (let i = 1; !created; i++) {
    try { created = await api.newDeliverable(project, i === 1 ? folder : `${folder}-${i}`, 'deck', r.title, 'blank', { width: r.width, height: r.height, unit: 'px' }); }
    catch (e) { if (i > 40 || !/exists already/.test((e as Error).message)) throw e; }
  }
  const dir = created.path.replace(/\/?index\.html$/, '');
  let n = 0;
  for (const f of r.files) { await api.upload(project, `${dir}/${f.path}`, new Blob([f.bytes as BlobPart], { type: f.mime })); onUpload?.(++n, r.files.length); }
  await api.upload(project, created.path, new Blob([r.html], { type: 'text/html' }));
  return { ...created, summary: summaryText(r.summary) };
}

/** the file being imported (one at a time: a second import while one runs would only race it for the same folder name) */
let running: string | null = null;

/** choose a .pptx, import it (into the folder `parent`, else the project's top), then `onDone` with the new deck and what to tell about it */
export function choosePptxImport(project: string, notify: (msg: string, kind?: 'error' | 'info') => void, onDone: (id: string, summary: string) => void, parent = ''): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/vnd.openxmlformats-officedocument.presentationml.presentation,.pptx';
  if (running) { notify(`${running} is being imported — one file at a time.`, 'info'); return; }
  input.onchange = () => {
    const file = input.files?.[0];
    if (!file || running) return;
    running = file.name;
    notify(`Importing ${file.name}…`, 'info');
    let last = 0, lastUp = 0;
    importPptxAsDeck(project, file, (done, total) => { if (done - last >= 20) { last = done; notify(`Importing ${file.name}: slide ${done} of ${total}…`, 'info'); } }, parent,
      (done, total) => { if (done - lastUp >= 20 && done < total) { lastUp = done; notify(`Importing ${file.name}: picture ${done} of ${total} saved…`, 'info'); } })
      .then(r => { notify(`Imported ${file.name}.`, 'info'); onDone(r.id, r.summary); }, e => notify('Could not import the PowerPoint file: ' + (e as Error).message, 'error'))
      .finally(() => { running = null; });
  };
  input.click();
}
