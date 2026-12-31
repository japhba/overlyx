import './app/theme';   // sets data-theme on <html> before anything renders
import './app/uimode';  // and data-ui (Classic / Modern)
import { render } from 'preact';
import { App } from './app/App';
import { editorContext } from './editor/context';
import { api } from './api';
import { isBenignBrowserError, STORAGE_CLOSED } from './error-reporting';
import { initUsage, recordUsage, noticeTemplate } from './usage';
import { initGlitchWatch } from './glitches';
import { initZoomLock } from './zoomlock';
import { warmFonts } from './editor/fontwarm';
import { watchPenStrokes } from './app/promotion';
import { currentMathFont, onMathRendererChange } from './editor/lyxmath/mathjax';
import { warmOfflineResponses } from './offline-warm';
import './styles.css';
import './app/uipolish.css';
import 'prosemirror-view/style/prosemirror.css';
import 'prosemirror-gapcursor/style/gapcursor.css';
import 'prosemirror-tables/style/tables.css';

render(<App />, document.getElementById('app')!);
// the pen lab straight away (an address with ?penlab: a link to send, or to keep on an iPad's home screen)
if (new URLSearchParams(location.search).has('penlab')) void import('./deliverable/PenLab').then(m => m.openPenLab());
if (location.hash.length > 2) void warmFonts();   // a document is opening: the fonts of the last one, before its text asks for them
initUsage();   // anonymous usage statistics (usage.ts): the session, screen changes, flushing on leave
initZoomLock();   // the page never zooms, its views do (zoomlock.ts)
initGlitchWatch();   // on a touch screen: the interface scrolled out of place, strokes that jump (glitches.ts)
watchPenStrokes();   // an iPad held to 60 Hz while its screen does 120: said once how to change it (promotion.ts)

// Errors that escape (a node view, a promise nobody awaited) must not vanish in the console: show
// them. The same message is shown at most once per 5 s.
{
  let last = '', lastAt = 0;
  const sent = new Set<string>();
  const report = (msg: string, stack?: string) => {
    // Browsers deliver this ResizeObserver scheduling notice as a global ErrorEvent even though
    // no application exception occurred. It is safe to leave in the console, but not to alarm
    // the user or record an automatic error report for it.
    if (isBenignBrowserError(msg)) return;
    // a request the network (or leaving the page) cut off — every browser words it differently, Safari
    // as "… due to access control checks": no application error, and offline the app goes on by itself
    if (/Failed to fetch|NetworkError|Load failed|access control checks|network connection was lost/i.test(msg)) return;
    // the browser closed the local copy's database (Safari): the editor opens it again (editor/localreopen.ts)
    // and its save indicator says when the local copy fails — no alarm, no report
    if (STORAGE_CLOSED.test(msg.trim())) return;
    // an error in a script of another origin (a browser extension, Google's picker): the browser hides
    // everything but these words — nothing to show anyone or to act on (error report #7)
    if (msg.trim() === 'Script error.' && !stack) { recordUsage('error', 'Script error.'); return; }
    const now = Date.now();
    if (msg === last && now - lastAt < 5000) return;
    last = msg; lastAt = now;
    editorContext.notify?.('Something went wrong: ' + msg.slice(0, 200) + ' (details in the browser console)', 'error');
    editorContext.lastError = msg + (stack ? '\n' + stack : '');
    recordUsage('error', noticeTemplate(msg));
    // ...and reach the developers: one report per distinct message, kept on the server (deduplicated
    // there; no document content, see server/src/feedback.ts). At most a few per page load.
    if (sent.size < 5 && !sent.has(msg)) {
      sent.add(msg);
      api.clientError({ message: msg, stack: stack?.slice(0, 4000) ?? null }).catch(() => {});
    }
  };
  window.addEventListener('error', e => { if (e.message) report(e.message, e.error instanceof Error ? e.error.stack : undefined); });
  window.addEventListener('unhandledrejection', e => { const r = e.reason; report(r instanceof Error ? r.message : String(r), r instanceof Error ? r.stack : undefined); });
}

// offline app shell (production builds only; see src/sw.js)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  // Requests made before the worker controls the page are not in its cache: once it does, fetch the
  // responses needed to start offline (who am I, project list, metadata of the open document).
  // The landing page can become controlled before sign-in. Do not warm protected
  // project/document endpoints with an anonymous session (a real pre-login 401).
  const warm = () => { void warmOfflineResponses(location.hash); };
  // the math font in use is cached whole (sw.js 'math-font'), by the worker that controls the page — a new one after a deployment starts with an empty cache
  const cacheMathFont = () => navigator.serviceWorker.controller?.postMessage({ type: 'math-font', font: currentMathFont() });
  onMathRendererChange(cacheMathFont);
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(e => console.warn('service worker registration failed', e));
    if (navigator.serviceWorker.controller) { warm(); cacheMathFont(); }
    else navigator.serviceWorker.addEventListener('controllerchange', warm, { once: true });
    navigator.serviceWorker.addEventListener('controllerchange', cacheMathFont);
  });
}
