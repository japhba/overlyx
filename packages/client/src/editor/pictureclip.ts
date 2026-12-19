/**
 * Ctrl/⌘+C on a picture puts the picture itself on the clipboard: a PNG that pastes into any other
 * program (a chat, Keynote, an e-mail, Finder's "New from Clipboard"), beside OverLyX's own HTML and
 * text — a figure selected in a document (editor/assembly.ts), a picture or a drawing selected on a
 * slide (deliverable/DeliverableEditor.tsx, drawn by the slide's frame: runtime/clip.ts pictureBlob).
 *
 * The browser's copy event takes only text, so the picture goes through the asynchronous clipboard
 * (`navigator.clipboard.write`, allowed while the key press still counts): the copy event's own HTML
 * and text are put first, as before, and the whole set replaces them once the PNG is drawn. Where the
 * browser refuses (an old one, a VS Code webview), the copy is what it always was.
 *
 * Pasted back into OverLyX it is what was copied, not a new picture file: the paste sees its own text
 * (`ownPictureCopy`) and takes the HTML kept here, the PNG beside it left alone.
 */
import { Plugin, NodeSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { selectedObjects } from './layout/controller';
import { imagePng } from './picturepng';

/** the last picture copied here: its text and HTML as OverLyX's own paste reads them */
let last: { plain: string; html: string } | null = null;

/** the clipboard can take a picture here */
export function canCopyPicture(): boolean {
  return typeof ClipboardItem !== 'undefined' && typeof navigator !== 'undefined' && !!navigator.clipboard?.write;
}

/**
 * The picture `png` (still being drawn) on the clipboard with `html` and `plain`, replacing what the
 * copy event put there. Call it while handling the copy (the browser allows it only then).
 */
export function copyPicture(png: Promise<Blob>, html: string, plain: string): void {
  if (!canCopyPicture()) return;
  last = { plain, html };
  // (a rejected drawing must not be left unhandled: the copy event's data stays)
  const pic = png.then(b => (b.type === 'image/png' ? b : new Blob([b], { type: 'image/png' })));
  pic.catch(() => undefined);
  try {
    const item = new ClipboardItem({
      'image/png': pic,
      'text/html': new Blob([html], { type: 'text/html' }),
      'text/plain': new Blob([plain], { type: 'text/plain' }),
    });
    void navigator.clipboard.write([item]).catch(e => console.info('[copy] the picture was not put on the clipboard', e));
  } catch (e) { console.info('[copy] the picture was not put on the clipboard', e); }
}

/** a paste of what copyPicture put on the clipboard here: the HTML copied (else null) */
export function ownPictureCopy(plain: string | null | undefined): string | null {
  return last && plain != null && plain === last.plain ? last.html : null;
}

/* ------------------------------------------------------------------ the editors */

/** the picture selected in a document or on a layout page: its <img>, loaded (else null) */
export function selectedPicture(view: EditorView): HTMLImageElement | null {
  const loaded = (el: Node | null | undefined) => {
    const img = el instanceof HTMLElement ? (el.matches('img') ? el as HTMLImageElement : el.querySelector('img')) : null;
    return img && img.complete && img.naturalWidth > 0 ? img : null;
  };
  const objs = selectedObjects(view.state);
  if (objs.length) return objs.length === 1 && objs[0].node.type.name === 'ol_image' ? loaded(view.nodeDOM(objs[0].pos)) : null;
  const sel = view.state.selection;
  if (sel instanceof NodeSelection) return sel.node.type.name === 'graphics' ? loaded(view.nodeDOM(sel.from)) : null;
  if (sel.empty) return null;
  // (a range that holds one figure and nothing else: Shift+→ over it)
  let at = -1, n = 0;
  view.state.doc.nodesBetween(sel.from, sel.to, (node, pos) => { if (node.type.name === 'graphics') { at = pos; n++; } return n < 2; });
  return n === 1 && !view.state.doc.textBetween(sel.from, sel.to, '', '').trim() ? loaded(view.nodeDOM(at)) : null;
}

/** a picture's file name (the text beside its PNG where the copy has no words) */
function pictureName(img: HTMLImageElement): string {
  const src = (img.currentSrc || img.src).replace(/[?#].*$/, '');
  try { return decodeURIComponent(src.slice(src.lastIndexOf('/') + 1)) || 'picture'; } catch { return 'picture'; }
}

/**
 * Ctrl/⌘+C on a figure in a document or a picture on a layout page: the PNG with what the copy put on
 * the clipboard. Listening on the editor after ProseMirror's own copy handler (a plugin's view is made
 * after it), it finds the event's HTML and text already there.
 */
export function pictureCopyPlugin(): Plugin {
  return new Plugin({
    view(view) {
      const onCopy = (e: ClipboardEvent) => {
        if (!e.clipboardData || !canCopyPicture()) return;
        const img = selectedPicture(view);
        const html = img ? e.clipboardData.getData('text/html') : '';
        if (!img || !html) return;
        const text = e.clipboardData.getData('text/plain');
        copyPicture(imagePng(img), html, text.trim() ? text : pictureName(img));
      };
      view.dom.addEventListener('copy', onCopy);
      return { destroy: () => view.dom.removeEventListener('copy', onCopy) };
    },
  });
}
