/**
 * One finger on the document (the web client, touch screens): the text holds still sideways, and what
 * lies beside it is pulled in on purpose. (The user, 27 Dec 2026: "our document view pivots too easily
 * to the left and right … sticky and intuitive drag-release pull gestures to reveal margins etc, and
 * to make them disappear again".)
 *
 * While the text column fits the pane, the pane scrolls up and down only (`data-side-hold`, styles.css
 * `touch-action: pan-y`) and a finger going clearly sideways is a pull:
 *  - to a margin the page has there (Draw's gutters, the notes beside a phone's text): the page gives
 *    a little, comes off past PULL_OUT and settles on a stop when let go; let go before, it springs back;
 *  - else, on a narrow screen, to the panel at that side (files | comments): its edge peeks out, and
 *    opens when let go past the same distance.
 * The opposite pull puts either away. A column magnified wider than the pane pans freely, as before.
 *
 * On a phone the bars lie over the text (`html.ol-phone-bars`): a tap on the text brings them, a
 * finger scrolling on sends them away; at the document's top, where they cover nothing, they stay.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import { getInk } from '../editor/plugins/ink';

/** how far a finger pulls to bring a side in, and — less, it is on its way out — to put it back (px) */
export const PULL_OUT = 56, PULL_BACK = 32;
/** movement before a touch is told apart, and how much more sideways than up or down a pull is */
const SLOP = 12, SIDEWAYS = 2;
/** a finger resting this long before it moves is selecting text (ms) */
const REST_MS = 450;
/** a side narrower than this is no margin: the page just stays where it is */
const MIN_SIDE = 24;
/** scrolled no further than this, the page is at its top (px) */
const TOP = 4;

export type Axis = 'wait' | 'x' | 'y';
export function axisOf(dx: number, dy: number): Axis {
  const x = Math.abs(dx), y = Math.abs(dy);
  if (Math.max(x, y) < SLOP) return 'wait';
  return x > SIDEWAYS * y ? 'x' : 'y';
}

/** the page's sideways stops: at rest, and on each side that has a margin that margin wholly in view (Draw's wide gutters, `halves`: half of it first) */
export function sideStops(rest: number, max: number, halves = false): number[] {
  const stops = [rest];
  const right = max - rest;
  if (rest >= MIN_SIDE) stops.unshift(...(halves ? [0, rest / 2] : [0]));
  if (right >= MIN_SIDE) stops.push(...(halves ? [rest + right / 2, max] : [max]));
  return stops;
}

/** the stops a pull from `from` can reach (`dir` 1: what lies at the right): on outwards, or back to rest and no further */
export function reachable(stops: number[], rest: number, from: number, dir: 1 | -1): number[] {
  if ((from - rest) * dir < -1) return [rest];
  return stops.filter(s => (s - from) * dir > 1);
}

/** how far the page follows a finger `d` px along: a third of the way until it comes off at `hold`, then catching up with it */
export function follow(d: number, hold: number): number {
  if (d <= 0) return 0;
  return d <= hold ? d * 0.3 : Math.min(d, hold * 0.3 + (d - hold) * 1.7);
}

/** where a pull of `d` px lets go: `from` again, or the reachable stop nearest to where the page then is */
export function settleAt(from: number, targets: number[], dir: 1 | -1, d: number, hold: number): number {
  if (d < hold || !targets.length) return from;
  const at = from + dir * follow(d, hold);
  return targets.reduce((a, b) => (Math.abs(b - at) < Math.abs(a - at) ? b : a));
}

export interface DocPullOptions {
  /** a phone: the bars lie over the text */
  phone: boolean;
  /** the side panels are drawers over the page */
  drawers: boolean;
  leftOpen: boolean;
  rightOpen: boolean;
  openLeft(): void;
  openRight(): void;
  closeLeft(): void;
  closeRight(): void;
  leftName: string;
  rightName: string;
  /** the text cannot be typed in: a second tap sends the bars away */
  readOnly: boolean;
}

/** things in the page with drags of their own */
const OWN_DRAG = 'input, textarea, select, .notes-sash, .ruler .handle, .wide-handle, .ink-sel, .lyx-list-grip, .ol-layout, iframe';

const touchScreen = () => typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0;

function scrollsSideways(target: Element | null, until: Element): boolean {
  for (let e = target; e && e !== until; e = e.parentElement) {
    if (e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(e).overflowX)) return true;
  }
  return false;
}

/** the document pane's touch gestures; answers whether a phone's bars are shown */
export function useDocPull(ref: RefObject<HTMLElement>, docId: string | null, options: DocPullOptions): boolean {
  const opts = useRef(options);
  opts.current = options;
  const [shown, setShown] = useState(true);
  const shownRef = useRef(true);
  const show = (on: boolean) => { shownRef.current = on; setShown(on); };

  // a document opens at its top with the bars there
  useEffect(() => { show(true); }, [docId, options.phone]);

  useEffect(() => {
    const html = document.documentElement;
    html.classList.toggle('ol-phone-bars', options.phone);
    html.classList.toggle('ol-phone-bars-shown', options.phone && shown && !options.leftOpen && !options.rightOpen);
  }, [options.phone, shown, options.leftOpen, options.rightOpen]);
  useEffect(() => () => document.documentElement.classList.remove('ol-phone-bars', 'ol-phone-bars-shown'), []);

  // where the bars lie: how tall they are, and inside what the keyboard leaves of the window (iOS
  // moves the page under it; the bars at the window's top went out of view with the first word typed)
  useEffect(() => {
    if (!options.phone) return;
    const html = document.documentElement, vv = window.visualViewport;
    const place = () => {
      const h = (s: string) => document.querySelector<HTMLElement>(s)?.offsetHeight ?? 0;
      const below = vv ? Math.max(0, html.clientHeight - vv.height - vv.offsetTop) : 0;
      html.style.setProperty('--phone-menu-h', `${h('.app > .menubar')}px`);
      html.style.setProperty('--phone-top-h', `${h('.app > .menubar') + h('.app > .tb-dock-top')}px`);
      html.style.setProperty('--phone-vv-top', `${vv ? Math.max(0, vv.offsetTop) : 0}px`);
      html.style.setProperty('--phone-vv-bottom', `${below}px`);
      html.classList.toggle('ol-phone-keyboard', below > 120);
    };
    place();
    const ro = new ResizeObserver(place);
    for (const s of ['.app > .menubar', '.app > .tb-dock-top']) { const e = document.querySelector(s); if (e) ro.observe(e); }
    vv?.addEventListener('resize', place); vv?.addEventListener('scroll', place);
    return () => {
      ro.disconnect(); vv?.removeEventListener('resize', place); vv?.removeEventListener('scroll', place);
      html.classList.remove('ol-phone-keyboard');
      for (const p of ['--phone-menu-h', '--phone-top-h', '--phone-vv-top', '--phone-vv-bottom']) html.style.removeProperty(p);
    };
  }, [options.phone, docId]);

  useLayoutEffect(() => {
    const sc = ref.current, main = sc?.closest<HTMLElement>('.main');
    if (!sc || !main || !docId || !touchScreen()) return;
    const column = () => sc.querySelector<HTMLElement>(':scope > .editor-page > .editor-host > .lyx-editor:not(.ol-layout)');
    /** the page's place at rest: the column (in margin mode the split) in the middle; null: it pans freely */
    const restAt = (): number | null => {
      const col = column();
      if (!col) return null;
      const r = col.getBoundingClientRect(), s = sc.getBoundingClientRect(), max = sc.scrollWidth - sc.clientWidth;
      if (r.width > sc.clientWidth + 8) return null;
      const split = sc.classList.contains('margin-mode') && !sc.dataset.notesAside;
      const mid = split && sc.classList.contains('ink-pan') ? max / 2 : r.left - s.left + sc.scrollLeft + r.width / 2 - sc.clientWidth / 2;
      return Math.round(Math.max(0, Math.min(max, mid)));
    };
    type PagePull = { kind: 'page'; from: number; dir: 1 | -1; hold: number; targets: number[] };
    type Pull = PagePull
      | { kind: 'open'; side: 'left' | 'right'; dir: 1 | -1; hold: number; peek: HTMLElement }
      | { kind: 'close'; side: 'left' | 'right'; dir: 1 | -1; hold: number; panel: HTMLElement };
    let pull: Pull | null = null, along = 0;
    /** the page was left at rest: it stays there as the pane turns or Draw's gutters come */
    let resting = true;
    const hold = () => {
      const rest = restAt();
      if (rest === null) { delete sc.dataset.sideHold; return; }
      sc.dataset.sideHold = '1';
      if (resting && !pull && Math.abs(sc.scrollLeft - rest) > 1) sc.scrollLeft = rest;
    };
    const ro = new ResizeObserver(hold);
    const watch = () => {
      ro.disconnect(); ro.observe(sc);
      const c = column(), host = sc.querySelector('.editor-host');
      if (c) ro.observe(c);
      if (host) mo.observe(host, { childList: true });
      hold();
    };
    const mo = new MutationObserver(watch);
    mo.observe(sc, { childList: true, attributes: true, attributeFilter: ['class', 'data-notes-aside'] });
    sc.addEventListener('ol:viewport-zoom', hold);

    let anim = 0;
    const glide = (to: number) => {
      cancelAnimationFrame(anim);
      const from = sc.scrollLeft;
      if (Math.abs(to - from) < 1) return;
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) { sc.scrollLeft = to; return; }
      const t0 = performance.now(), ms = 220;
      const step = (now: number) => {
        const t = Math.min(1, (now - t0) / ms);
        sc.scrollLeft = from + (to - from) * (1 - (1 - t) ** 3);
        if (t < 1) anim = requestAnimationFrame(step);
      };
      anim = requestAnimationFrame(step);
    };

    let touch: { id: number; x: number; y: number; at: number; inPage: boolean; target: Element; axis: Axis } | null = null;

    const peekEl = (side: 'left' | 'right', name: string) => {
      const el = document.createElement('div');
      el.className = `side-peek ${side}`;
      el.setAttribute('aria-hidden', 'true');
      el.append(Object.assign(document.createElement('span'), { textContent: name }));
      main.append(el);
      return el;
    };
    const begin = (dx: number): Pull | null => {
      const o = opts.current, dir: 1 | -1 = dx < 0 ? 1 : -1;   // the finger to the left: what lies at the right
      const open = o.drawers ? (o.leftOpen ? 'left' : o.rightOpen ? 'right' : null) : null;
      if (open) {
        const panel = main.querySelector<HTMLElement>(`:scope > .sidebar.${open}`);
        return panel && dir === (open === 'left' ? 1 : -1) ? { kind: 'close', side: open, dir, hold: PULL_BACK, panel } : null;
      }
      const rest = restAt();
      if (!touch!.inPage || rest === null) return null;
      const from = sc.scrollLeft, targets = reachable(sideStops(rest, sc.scrollWidth - sc.clientWidth, sc.classList.contains('ink-pan')), rest, from, dir);
      if (targets.length) {
        cancelAnimationFrame(anim);
        return { kind: 'page', from, dir, targets, hold: targets[0] === rest ? PULL_BACK : PULL_OUT };
      }
      if (!o.drawers || Math.abs(from - rest) > 1) return null;
      const side = dir === 1 ? 'right' : 'left';
      return { kind: 'open', side, dir, hold: PULL_OUT, peek: peekEl(side, side === 'left' ? o.leftName : o.rightName) };
    };
    const move = () => {
      if (!pull) return;
      const off = along >= pull.hold;
      if (pull.kind === 'page') {
        const { from } = pull, far = Math.max(...pull.targets.map(t => Math.abs(t - from)));
        const d = Math.min(follow(along, pull.hold), far);
        sc.scrollLeft = pull.from + pull.dir * d;
      } else if (pull.kind === 'open') {
        pull.peek.style.width = `${Math.min(72, follow(along, pull.hold) + (off ? 14 : 0))}px`;
        pull.peek.classList.toggle('off', off);
      } else pull.panel.style.transform = `translateX(${-pull.dir * Math.max(0, along)}px)`;
    };
    const finish = (go: boolean) => {
      const p = pull;
      pull = null;
      if (!p) return;
      const o = opts.current, off = go && along >= p.hold;
      if (p.kind === 'page') {
        const to = go ? settleAt(p.from, p.targets, p.dir, along, p.hold) : p.from;
        resting = to === restAt();
        glide(to);
      }
      else if (p.kind === 'open') { p.peek.remove(); if (off) (p.side === 'left' ? o.openLeft : o.openRight)(); }
      else {
        p.panel.style.transform = '';
        if (off) (p.side === 'left' ? o.closeLeft : o.closeRight)();
      }
    };
    const start = (e: TouchEvent) => {
      if (e.touches.length !== 1) { finish(false); touch = null; return; }   // a pinch (documentviewport.ts)
      const t = e.touches[0], el = e.target instanceof Element ? e.target : null;
      touch = null;
      if (!el || (t as Touch & { touchType?: string }).touchType === 'stylus' || el.closest(OWN_DRAG)) return;
      const ink = getInk();
      if (el.closest('.ink-canvas') && ink.active && ink.drawing.fingersDraw) return;
      const inPage = sc.contains(el) && !!column(), side = !!el.closest('.sidebar');
      if (!inPage && !side) return;
      if (scrollsSideways(el, inPage ? sc : main)) return;
      touch = { id: t.identifier, x: t.clientX, y: t.clientY, at: performance.now(), inPage, target: el, axis: 'wait' };
    };
    const moved = (e: TouchEvent) => {
      const t = touch && Array.from(e.touches).find(x => x.identifier === touch!.id);
      if (!touch || !t || e.touches.length !== 1) return;
      const dx = t.clientX - touch.x, dy = t.clientY - touch.y;
      if (touch.axis === 'wait') {
        if (e.defaultPrevented) { touch = null; return; }   // another gesture has it
        const axis = axisOf(dx, dy);
        if (axis === 'wait') return;
        if (performance.now() - touch.at > REST_MS) { touch = null; return; }
        touch.axis = axis;
        if (axis === 'y') { if (touch.inPage && opts.current.phone && shownRef.current && (dy < 0 || sc.scrollTop > TOP) && sc.scrollHeight > sc.clientHeight + TOP) show(false); return; }
        pull = begin(dx);
        if (pull) touch.x += Math.sign(dx) * SLOP;   // from here: no jump by what it took to tell
      }
      if (!pull) return;
      if (e.cancelable) e.preventDefault();
      along = (touch.x - t.clientX) * pull.dir;
      move();
    };
    const end = (e: TouchEvent) => {
      const t = touch;
      if (pull) finish(e.type === 'touchend');
      else if (t && t.axis === 'wait' && e.type === 'touchend' && t.inPage && performance.now() - t.at < REST_MS && opts.current.phone) {
        const o = opts.current;
        if (o.leftOpen || o.rightOpen) {
          // beside an open panel: puts it away, no caret and no keyboard
          if (e.cancelable) e.preventDefault();
          (o.leftOpen ? o.closeLeft : o.closeRight)();
        } else if (!shownRef.current) { show(true); clear(t.y); }
        else if (o.readOnly && sc.scrollTop > TOP) show(false);
      }
      touch = null;
    };
    /** the line just tapped does not end up under the bars its tap brought */
    const clear = (y: number) => {
      const under = document.documentElement;
      const h = parseFloat(under.style.getPropertyValue('--phone-top-h')) + parseFloat(under.style.getPropertyValue('--phone-vv-top') || '0') + 28;
      const d = h - y;
      if (d > 0) setTimeout(() => sc.scrollBy({ top: -d, behavior: 'smooth' }), 60);
    };
    // at the top the page has room for the bars (styles.css); a page moved sideways by something else
    // (the caret brought into view, a trackpad) goes back when it has come only a little way
    let idle = 0;
    let last = sc.scrollTop;
    const scrolled = () => {
      const top = sc.scrollTop, up = top < last;
      last = top;
      if (opts.current.phone && !shownRef.current && up && top <= TOP) show(true);
      clearTimeout(idle);
      idle = window.setTimeout(() => {
        const rest = touch || pull ? null : restAt();
        if (rest === null) return;
        const off = Math.abs(sc.scrollLeft - rest);
        resting = off < Math.min(120, sc.clientWidth * 0.2);
        if (resting && off > 1) glide(rest);
      }, 260);
    };
    watch();
    sc.addEventListener('scroll', scrolled, { passive: true });
    main.addEventListener('touchstart', start, { passive: true });
    main.addEventListener('touchmove', moved, { passive: false });
    main.addEventListener('touchend', end, { passive: false });
    main.addEventListener('touchcancel', end);
    return () => {
      finish(false); cancelAnimationFrame(anim); clearTimeout(idle); ro.disconnect(); mo.disconnect();
      delete sc.dataset.sideHold;
      sc.removeEventListener('ol:viewport-zoom', hold);
      sc.removeEventListener('scroll', scrolled);
      main.removeEventListener('touchstart', start); main.removeEventListener('touchmove', moved);
      main.removeEventListener('touchend', end); main.removeEventListener('touchcancel', end);
    };
  }, [ref, docId]);
  return shown;
}
