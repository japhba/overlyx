/**
 * "Your iPad is at intro.tex, slide 7 — Go there": OverLyX open on two devices, the one picked up
 * offers to go where the other one was used since (the user, Dec 2026: "when having overlyx open on two
 * devices, offer to have one device jump to the other's place"). Any project: the server lists the
 * account's screens on other devices (server tandem.ts `/api/tandem/screens`), each with how long ago
 * the person last moved there — to another file, slide or place in the text (app/tandem.ts).
 *
 * Asked when this screen is picked up: the tab shown again, its window focused, a first touch or key
 * after a minute without, and once a second after it opened. Offered when the device used last is not
 * this one — used since this screen was last touched, within half an hour — and shows another file,
 * slide or place. Once per place; ✕, Esc or 20 s and it goes. Going there is once (Tandem, the status
 * bar's chip, follows for good).
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { splitDocId } from '@overlyx/core';
import { idleHere, jumpTo, placeHere, screensElsewhere, thisDevice, type ScreenElsewhere } from './tandem';
import './tandem.css';

/** another device used longer ago than this is not offered */
const FRESH_MS = 30 * 60_000;
/** the offer stays this long */
const SHOW_MS = 20_000;
/** a first touch or key after this long without asks again */
const IDLE_MS = 60_000;
/** asked at most this often */
const ASK_MS = 3000;
/** places in the same text this far apart (document positions, about a screen) are different places */
const TOP_FAR = 600;

/** the other screen shows another file, slide or place than `here` */
export function elsewhere(o: { doc: string; slide?: number; top?: number }, here: { doc: string | null; slide?: number; top?: number }): boolean {
  const bare = (d: string | null) => d?.replace(/^(?:raw|text|pdf):/, '') ?? null;
  if (bare(o.doc) !== bare(here.doc)) return true;
  if (o.slide !== undefined) return o.slide !== here.slide;
  return o.top !== undefined && Math.abs(o.top - (here.top ?? 0)) > TOP_FAR;
}

/** the offer's words: the device, the file (its project when another one is open here), the slide */
export function offerText(o: ScreenElsewhere, here: { doc: string | null }, me: string): { who: string; file: string; where: string } {
  const doc = o.doc.replace(/^(?:text|pdf):/, '');
  const { project, path } = splitDocId(doc);
  const hereProject = here.doc ? splitDocId(here.doc.replace(/^(?:raw|text|pdf):/, '')).project : null;
  const file = path.split('/').pop() || path || doc;
  const where = [o.slide !== undefined ? `slide ${o.slide + 1}` : '', project && project !== hereProject ? `in ${project.split('/').pop()}` : ''].filter(Boolean).join(', ');
  return { who: o.name === me ? `Your other ${o.name}` : `Your ${o.name}`, file, where };
}

const keyOf = (o: ScreenElsewhere) => `${o.c}|${o.doc}|${o.slide ?? ''}|${o.top === undefined ? '' : Math.round(o.top / TOP_FAR)}`;

export function JumpOffer() {
  const [offer, setOffer] = useState<ScreenElsewhere | null>(null);
  const offered = useRef(new Set<string>());
  const askedAt = useRef(0);
  const hideTimer = useRef<ReturnType<typeof setTimeout>>();
  const offerRef = useRef(offer);
  offerRef.current = offer;

  const hide = () => { clearTimeout(hideTimer.current); setOffer(null); };

  useEffect(() => {
    let alive = true;
    /** `idle`: how long this screen went untouched before what asked (else as tandem.ts knows it) */
    const ask = async (idle?: number) => {
      if (document.hidden || Date.now() - askedAt.current < ASK_MS) return;
      askedAt.current = Date.now();
      const untouched = idle ?? idleHere();
      let list: ScreenElsewhere[];
      try { list = await screensElsewhere(); } catch { return; }
      if (!alive) return;
      // (the device used last: an older one somewhere else is not where the person is)
      const o = list[0];
      if (!o || o.ago >= FRESH_MS || o.ago >= untouched || !elsewhere(o, placeHere())) return;
      const k = keyOf(o);
      if (offered.current.has(k)) return;
      offered.current.add(k);
      clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(() => setOffer(null), SHOW_MS);
      setOffer(o);
    };
    let lastHand = Date.now();
    const onHand = () => {
      const idle = Date.now() - lastHand;
      lastHand = Date.now();
      if (idle >= IDLE_MS) void ask(idle);
    };
    const onShow = () => { if (!document.hidden) void ask(); };
    const onFocus = () => void ask();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && offerRef.current) hide(); };
    const first = setTimeout(() => void ask(), 1200);
    document.addEventListener('visibilitychange', onShow);
    addEventListener('focus', onFocus);
    addEventListener('pointerdown', onHand, { capture: true, passive: true });
    addEventListener('keydown', onHand, { capture: true, passive: true });
    addEventListener('keydown', onKey);
    return () => {
      alive = false;
      clearTimeout(first);
      clearTimeout(hideTimer.current);
      document.removeEventListener('visibilitychange', onShow);
      removeEventListener('focus', onFocus);
      removeEventListener('pointerdown', onHand, { capture: true });
      removeEventListener('keydown', onHand, { capture: true });
      removeEventListener('keydown', onKey);
    };
  }, []);

  if (!offer) return null;
  const t = offerText(offer, placeHere(), thisDevice());
  return (
    <div class="jump-offer" role="status" data-jump-offer>
      <svg class="tandem-glyph" viewBox="0 0 20 14" width="18" height="13" aria-hidden="true">
        <rect x="1" y="2" width="8" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4" />
        <rect x="11" y="1" width="8" height="9" rx="1" fill="none" stroke="currentColor" stroke-width="1.4" />
        <path d="M10 12.5h9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
      </svg>
      <span class="jump-offer-text">{t.who} is at <b>{t.file}</b>{t.where ? `, ${t.where}` : ''}</span>
      <button type="button" class="jump-offer-go" data-jump-go onClick={() => { hide(); jumpTo(offer); }}>Go there</button>
      <button type="button" class="jump-offer-x" aria-label="Stay here" title="Stay here (Esc)" onClick={hide}>×</button>
    </div>
  );
}
