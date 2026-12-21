/**
 * HTML deliverables: a folder with an index.html — a slide deck, a poster or a web page — that
 * agents design freely (any HTML, CSS, JavaScript, SVG) and people edit on a canvas, present and
 * export (source.ts turns canvas edits into edits of the text). What OverLyX relies on is little:
 * the kind (`<meta name="overlyx" content="deck|poster|page">`), pages as elements of class
 * `slide` of a fixed size, TeX math between \( \) / \[ \]. DELIVERABLE_GUIDE says it to agents.
 */
import { scientificDeck, scientificPoster } from './scientific.ts';
import { TEMPLATE_FONTS, TEMPLATE_FONT_LICENSE } from './scientific-fonts.ts';
import { parseSource, walk, attr, hasClass, pathOf, elementChildren, type HElement, type HDocument, type Path } from './source.ts';

export type DeliverableKind = 'deck' | 'poster' | 'page';
export const DELIVERABLE_KINDS: DeliverableKind[] = ['deck', 'poster', 'page'];

export function isHtmlPath(p: string): boolean {
  return /\.html?$/i.test(p);
}

/** the pages of a deck or poster: elements of class "slide" not inside another one, in document order */
export function slideElements(doc: HDocument): HElement[] {
  const out: HElement[] = [];
  const visit = (n: HElement | HDocument) => {
    for (const c of elementChildren(n)) {
      if (hasClass(c, 'slide')) { out.push(c); continue; }
      if (c.tagName !== 'template' && c.tagName !== 'script' && c.tagName !== 'style') visit(c);
    }
  };
  visit(doc);
  return out;
}

export interface DeliverableInfo {
  kind: DeliverableKind;
  title: string;
  /** paths of the pages (decks, posters) */
  slides: Path[];
}

export function deliverableKindOf(doc: HDocument, slides = slideElements(doc)): DeliverableKind {
  for (const el of walk(doc)) {
    if (el.tagName === 'meta' && (attr(el, 'name') ?? '').toLowerCase() === 'overlyx') {
      const k = (attr(el, 'content') ?? '').trim().toLowerCase().split(/[\s;,]/)[0];
      if (k === 'deck' || k === 'slides') return 'deck';
      if (k === 'poster') return 'poster';
      if (k === 'page' || k === 'webpage') return 'page';
    }
  }
  return slides.length > 1 ? 'deck' : slides.length === 1 ? 'poster' : 'page';
}

export function deliverableInfo(text: string): DeliverableInfo {
  const { doc } = parseSource(text);
  const slides = slideElements(doc);
  const titleEl = [...walk(doc)].find(e => e.tagName === 'title');
  const title = titleEl ? textOf(titleEl).trim() : '';
  return { kind: deliverableKindOf(doc, slides), title, slides: slides.map(pathOf) };
}

function textOf(el: HElement): string {
  let s = '';
  for (const n of el.childNodes) s += 'value' in n ? (n as { value: string }).value : 'tagName' in n ? textOf(n as HElement) : '';
  return s;
}

/* ------------------------------------------------------------------ what agents are told */

export const DELIVERABLE_GUIDE = `Slide decks, posters and web pages are HTML deliverables: a folder with an index.html, plus any CSS, JavaScript, images or fonts you put next to it. Design them freely — layout, typography, colour, SVG, CSS, JavaScript — as a web designer would, for the kind of deliverable the user asked for. OverLyX shows the page live to the people in the project, lets them present it and export it as PDF, and lets them edit it on a canvas.

The conventions OverLyX relies on (everything else is up to you):
- <meta name="overlyx" content="deck"> in <head> — or content="poster" / "page" — says what it is.
- Deck: every slide is an element of class "slide", all of one fixed size set in CSS, e.g. .slide { width: 1280px; height: 720px; position: relative; overflow: hidden }. Poster: a single .slide the size of the poster (e.g. width: 841mm; height: 1189mm for A0 portrait). Page: an ordinary responsive web page, no .slide.
- Optional <body data-ol-layout-margins="72px 96px"> marks a template safe area (CSS margin shorthand: top/right/bottom/left; px, pt, mm, cm, in or %). The editor shows these as fixed purple dotted lines and objects snap to them while editing; unlike guides they cannot be dragged or reset. A slide may override the body's margins with its own data-ol-layout-margins.
- Placeholders, as in Google Slides' layouts: data-ol-ph="title" (or subtitle, body, text, picture) on an object of a slide. While empty the editor shows a prompt in it ("Click to add title") and nothing of it shows when presenting or in the PDF; put the slide's title in its title placeholder, its points as <li> in its body placeholder (a <ul>). Layouts of the deck: <template data-ol-layout="Name"><section class="slide">…</section></template> in <body> (never shown) keeps a slide that new slides can be made of — its placeholders empty.
- The slide master, kept in the markup: an object on every slide (a header bar, a logo, a footer) is a copy on each slide with the same data-ol-master="<key>" (e.g. data-ol-master="frame"); the editor keeps the copies identical — changed on one slide, changed on all — so give every repeated piece of a deck's design such a key, and leave it off a slide's own objects. Slide numbers: <span data-ol-field="slide-number">3</span> (and data-ol-field="slide-count" for the total) — write each slide's own number; the editor renumbers as slides are added, moved or removed. data-ol-skip on a slide: kept, but not presented or printed.
- Write no navigation or presentation code and never hide slides with CSS or scripts (data-ol-skip skips one): OverLyX stacks the slides while editing, shows one at a time when presenting, and prints one per PDF page. Speaker notes go in <aside class="notes"> inside the slide (not shown on it).
- Math: TeX between \\( \\) inline, \\[ \\] or $$ $$ displayed. OverLyX typesets it with MathJax — no script needed. Numbered equations as in LaTeX: \\begin{equation}\\label{eq:name} … \\end{equation} (align etc. too), referred to by \\eqref{eq:name} or \\ref{eq:name} anywhere in the text; numbers count through the whole deck.
- Decks keep inline formulas on one line by default. <meta name="overlyx-math-inline-breaks" content="on"> allows breaks between terms ("off" disables them in other deliverables too).
- One-line labels can use width:max-content;max-width:none. data-ol-text-anchor="left|center|right" records their anchor: left is its x position; add translate:-50% 0 for centre or -100% 0 for right so the anchor stays still as the text grows. The canvas defaults click-created text to auto width; dragging makes a wrapping box. More text options offers these sizing modes. data-ol-wrap-lines="N" records the line count accepted on the last resize or retyping on the canvas; extra soft-wrapped lines are marked on the canvas and reported by render_page. Explicit breaks alone are not warnings.
- Anchored annotations: put an empty SVG directly in a .slide, with data-ol-connector='{"from":{"id":"diagram","side":"right"},"to":{"id":"equation","class":"term","side":"left"},"curve":40}' for an arrow, or data-ol-frame='{"target":{"id":"equation","class":"term"},"padding":8,"radius":8}' for a rounded frame. A target is an object id string, or {"id":"object-id","class":"term"} for \\class{term}{…} inside that formula; {"id":"term-id"} also reaches \\cssId{term-id}{…}. Names resolve within this slide. Connector sides: auto (default), center, top, right, bottom, left; optional offset:[x,y] in slide pixels on each target. curve is a signed perpendicular control-point offset (0/default: straight); head is arrowhead length (default 10, 0 for a plain connector). Frame padding/radius default to 8. Set stroke, stroke-width and fill on the SVG (defaults currentColor, 2, none); use data-step for reveals. Geometry follows objects, fonts and formula edits automatically in the canvas, presentation and exports; missing targets hide the annotation until they return. Keep left/top/size/viewBox runtime-controlled; annotations let pointer input through so formulas remain editable. Targets and styling are edited in the HTML.
- Macros: <link rel="overlyx-macros" href="../paper/macros.tex"> in <head> gives every formula the \\newcommand / \\def / \\DeclareMathOperator definitions of that .tex file of the project (and of the files it \\inputs) — use the paper's own notation.
- Citations: \\cite{key}, \\citep{key}, \\citet{key} (natbib's forms, several keys, [pre][post] notes) in the text cite entries of the project's .bib files (all of them, or only those of <link rel="overlyx-bibliography" href="refs.bib">); they show as [1] — or Knuth (1984) with <meta name="overlyx-citations" content="authoryear">. An empty element of class "ol-bibliography" (positioned like any object, e.g. on a last "References" slide) gets the list of the works cited. Keys no .bib file has show as ? and are reported.
- Steps (beamer's overlays, PowerPoint's animations): data-step on any object, an SVG's paths/groups, or inline text (span, strong, em, u) says which steps it shows on when presenting. Step 1 is the slide as it comes up; each click goes one step on. data-step="3" means from step 3 on (as after two \pause); otherwise it is a beamer overlay specification: "-3" until step 3, then gone (it disappears on the third click), "2-4" steps 2 to 4, "1,3-" step 1 and from step 3 on. Use one text object with an inline data-step for a partial reveal; hidden words retain their space. The canvas text toolbar's "Appear on step" applies this to selected words (step 1 removes their inline steps). data-steps on a <ul>/<ol> makes its items appear one by one (data-steps="2": the first item at step 2). Nothing is hidden while editing or in the ordinary PDF. Download > PDF with click steps exports one page per step, including inline reveals (at most 1000 pages); the deliverable-pdf endpoint accepts steps=all. <meta name="overlyx-steps" content="dim"> shows what comes later faintly instead of hiding it, in presenting and step PDFs. Transitions: data-ol-transition="fade" (or push, wipe, none; optionally a length, "push 0.8s") on a slide says how it comes in when presenting, on <body> how every slide does; data-ol-advance="5s" on a slide (or <body>) makes its steps and then the next slide come by themselves after that long. Use them sparingly; they never show in PDFs.
- Files by relative paths (figures/plot.svg, ../figures/fig.pdf). PDF figures are shown as SVG, so a paper's figures can be used directly.
- Overlap checks use individual text/formula glyph boxes and inline SVG fills and strokes. For deliberate layering, put data-ol-lint="no-overlap" on either object (or an SVG shape); this suppresses only overlap warnings, not overflow, off-page or readability warnings. Pictures behind text are backgrounds, not covers.
- Review (people comment and suggest on the canvas; keep these attributes and elements when you edit around them): data-ol-comments='[{"id":"c1","by":"Name","at":"2026-10-11 14:03","text":"…","re":[{"by":"…","at":"…","text":"…"}]}]' on an object or slide holds its comment threads ("done": true = resolved; "quote": the words commented on) — to answer one, append to its "re" with your name ("AI agent" if you have none); data-ol-ins / data-ol-del ("Name|YYYY-MM-DD HH:MM") mark an object suggested as added / deleted, data-ol-chg with data-ol-was (the old attribute values) one suggested as changed, <ins data-ol-by="…"> / <del data-ol-by="…"> words typed / deleted. Don't accept or reject suggestions (remove these marks) unless asked to; a deleted object stays in the file until then. <meta name="overlyx-suggesting" content="on"> means the people want changes as suggestions. Spoken feedback with the comment pen: a thread with "voice" (what was said, "said": [{"t": ms into the recording, "text"}]) and "ink" ("ids" of its strokes, their "box" on the slide in px, "on": what lies under them); its strokes are <svg class="ol-ink" data-ol-comment-ink="…"> in glowing orange — review marks, not content (never presented or published): list_comments gives these threads, render_page shows the strokes; act on the feedback, then resolve_comment it (its strokes go with it) — don't edit or delete the strokes yourself otherwise.
- So people can edit on the canvas: make each object of a slide (text block, image, shape, chart) a direct child of the .slide with position: absolute and its left/top/width (and height where it matters) — inline or in CSS — so it can be moved and resized; keep text in plain elements (h1–h4, p, ul/ol/li, span, strong, em, a) so it can be retyped in place. Containers can be div.ol-group with positioned children relative to them. For persistent rows/columns, use a positioned div.ol-group with display:flex, flex-direction:row or column, gap and align-items; its children use position:relative, left:0, top:0 and flex:0 0 auto (or flex:1 1 0px for equal sizes). Give equal-size columns a fixed height. The canvas exposes these through Arrange > Group in a row / column and Group layout; Ctrl+click reaches a member. Anything else (an SVG drawing, a canvas, a script-made chart) still shows and can be moved and resized, but is changed in the code.

Tools: create_deliverable starts a folder for a kind; read_file / edit_file / write_file edit its files (applied live in people's editors); render_page shows you a page as an image and lists problems (text overflowing its box, objects overlapping or off the page, text too small to read, citations of keys no .bib file has, references to labels that do not exist). Look at your pages with render_page after every substantial change and fix what it reports.`;

/* ------------------------------------------------------------------ starting points */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Scientific starting points; omit the template id to use the first design of its kind. */
export const starterDeck = scientificDeck;
export const starterPoster = scientificPoster;

/** A one-page website to start from (a project page). */
export function starterPage(title: string): string {
  const t = esc(title || 'Untitled page');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="overlyx" content="page">
<title>${t}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;800&display=swap" rel="stylesheet">
<style>
  :root { --ink: #1d2433; --muted: #5b6475; --accent: #2f6fde; }
  body { margin: 0; font-family: Inter, sans-serif; color: var(--ink); line-height: 1.6; }
  header { padding: 96px 24px 64px; text-align: center; background: #f4f6fa; }
  header h1 { font-size: clamp(36px, 6vw, 64px); line-height: 1.1; margin: 0 0 16px; }
  main { max-width: 760px; margin: 0 auto; padding: 48px 24px 96px; font-size: 19px; }
  h2 { margin-top: 48px; }
  .muted { color: var(--muted); }
</style>
</head>
<body>
<header>
  <h1>${t}</h1>
  <p class="muted">Authors · Affiliations</p>
</header>
<main>
  <h2>Abstract</h2>
  <p>A short summary of the work. Math is TeX: \\(E = mc^2\\).</p>
  <h2>Results</h2>
  <p>What was found, with figures.</p>
</main>
</body>
</html>
`;
}

/** the title of a web page still exactly as starterPage made it (nothing written on it yet), else null */
export function untouchedPageTitle(text: string): string | null {
  if (text.length > 4000 || !/<meta name="overlyx" content="page">/.test(text)) return null;
  const { title } = deliverableInfo(text);
  return text === starterPage(title) ? title : null;
}

/* ------------------------------------------------------------------ blank decks and their page sizes */

export type PageUnit = 'px' | 'mm' | 'in';
/** a page's size, landscape or portrait as written */
export interface PageSize { width: number; height: number; unit: PageUnit }

/** A page size a new deck can have (landscape; turned for portrait): the common choices of slides and paper. */
export interface PagePreset extends PageSize { id: string; label: string; hint: string }
export const DECK_SIZES: readonly PagePreset[] = [
  { id: '16:9', label: '16:9', hint: 'Widescreen: PowerPoint, Keynote and Google Slides, today’s projectors and screens', width: 1280, height: 720, unit: 'px' },
  { id: '4:3', label: '4:3', hint: 'Standard: older projectors, beamer, and the 10.5″, 12.9″ and 13″ iPads', width: 1024, height: 768, unit: 'px' },
  { id: '16:10', label: '16:10', hint: 'Laptop screens (a MacBook’s), beamer’s 16:10', width: 1280, height: 800, unit: 'px' },
  { id: 'ipad11', label: 'iPad 11″', hint: 'The iPad and the iPad Air 11″ (the iPad Pro 11″ is a hair wider)', width: 1180, height: 820, unit: 'px' },
  { id: 'a4', label: 'A4', hint: 'Paper: pages that print on A4 as they are (any deck prints as handouts or notes pages too: Download)', width: 297, height: 210, unit: 'mm' },
  { id: 'letter', label: 'Letter', hint: 'Paper: pages that print on US Letter as they are (any deck prints as handouts or notes pages too: Download)', width: 11, height: 8.5, unit: 'in' },
];
export const DEFAULT_DECK_SIZE: PageSize = DECK_SIZES[0];
/** a new blank deck's and blank poster's text font, embedded in it (TEMPLATE_FONTS): OverLyX's own sans-serif (the owner, 21 Dec 2026) */
export const DEFAULT_DECK_FONT = 'Anodyne';

const SIZE_RANGE: Record<PageUnit, [number, number]> = { px: [160, 8000], mm: [40, 2000], in: [1.5, 80] };

/** a page size from outside (an API request): checked, rounded to what CSS writes; throws when it is not one */
export function pageSize(v: unknown): PageSize {
  const o = (v ?? {}) as Partial<Record<keyof PageSize, unknown>>;
  const unit = o.unit === undefined ? 'px' : o.unit;
  if (unit !== 'px' && unit !== 'mm' && unit !== 'in') throw new Error('size.unit: px, mm or in');
  const [lo, hi] = SIZE_RANGE[unit];
  const num = (x: unknown, name: string) => {
    const n = Number(x);
    if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`size.${name}: ${lo}–${hi} ${unit}`);
    return Math.round(n * 100) / 100;
  };
  return { width: num(o.width, 'width'), height: num(o.height, 'height'), unit };
}

/**
 * A deck with nothing on it — GoodNotes' or Keynote's blank page: one white slide of `size` (its
 * new slides are blank too, newSlideHtml), no margins, no title, no decoration; written text gets a
 * size that reads at the page's scale. `font`: a bundled family (TEMPLATE_FONTS), embedded.
 */
export function blankDeck(title: string, size: PageSize = DEFAULT_DECK_SIZE, font: string = DEFAULT_DECK_FONT): string {
  const { width, height, unit } = pageSize(size);
  const w = `${width}${unit}`, h = `${height}${unit}`;
  const text = `${Math.round(Math.max(width, height) / 48 * 100) / 100}${unit}`;
  if (!TEMPLATE_FONTS[font]) throw new Error(`${font} is not a bundled font`);
  return `<!doctype html>
<!--
${TEMPLATE_FONT_LICENSE}
-->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="overlyx" content="deck">
<title>${esc(title || 'Untitled slides')}</title>
<style>
  ${TEMPLATE_FONTS[font]}
  * { box-sizing: border-box; }
  body { margin: 0; background: #dce0e4; color: #1d1d1f; font-family: "${font}", sans-serif; }
  .slide { width: ${w}; height: ${h}; position: relative; overflow: hidden; background: #fff; margin: 0 auto 40px; font-size: ${text}; line-height: 1.35; }
  h1, h2, h3, p, ul, ol { margin: 0; }
  :where(.slide li)::marker { color: #80868b; }
  :where(.slide ul ul) { list-style-type: "\\2013\\2002"; padding-inline-start: 1.2em; font-size: 0.9em; }
  :where(.slide ul ul ul) { list-style-type: "\\2022\\2002"; }
  .notes { display: none; }
  @media print { @page { size: ${w} ${h}; margin: 0; } body { background: none; } .slide { margin: 0; break-after: page; break-inside: avoid; print-color-adjust: exact; -webkit-print-color-adjust: exact; } .slide:last-of-type { break-after: auto; } }
</style>
</head>
<body>
<section class="slide"></section>
</body>
</html>
`;
}

/**
 * The sizes a new blank poster can have (landscape; turned for portrait): what conferences ask for —
 * the designs come in the size they were made in, and a board that takes A0 upright takes no 48 × 36 in.
 */
export const POSTER_SIZES: readonly PagePreset[] = [
  { id: 'a0', label: 'A0', hint: 'The usual conference poster in Europe and Asia', width: 1189, height: 841, unit: 'mm' },
  { id: 'a1', label: 'A1', hint: 'Half an A0: smaller boards and departmental poster sessions', width: 841, height: 594, unit: 'mm' },
  { id: 'a2', label: 'A2', hint: 'A quarter of an A0: notice boards and small prints', width: 594, height: 420, unit: 'mm' },
  { id: '48x36', label: '48 × 36 in', hint: 'The usual conference poster in North America', width: 48, height: 36, unit: 'in' },
  { id: '42x30', label: '42 × 30 in', hint: 'A common size of US poster printers and boards', width: 42, height: 30, unit: 'in' },
  { id: '36x24', label: '36 × 24 in', hint: 'Arch D: the small US poster', width: 36, height: 24, unit: 'in' },
];
export const DEFAULT_POSTER_SIZE: PageSize = { width: 841, height: 1189, unit: 'mm' };

/**
 * A poster with nothing on it: one white page of `size`, printed at that size. Text written on it gets
 * a size that reads from a metre or two (a hundredth of the long side: about 34 pt on an A0), headings
 * theirs from it. `font`: a bundled family (TEMPLATE_FONTS), embedded — Anodyne, as a blank deck's, whose
 * optical sizes follow the size: the display design for headings across the room.
 */
export function blankPoster(title: string, size: PageSize = DEFAULT_POSTER_SIZE, font: string = DEFAULT_DECK_FONT): string {
  const { width, height, unit } = pageSize(size);
  const w = `${width}${unit}`, h = `${height}${unit}`;
  const text = `${Math.round(Math.max(width, height) / 100 * 1000) / 1000}${unit}`;
  if (!TEMPLATE_FONTS[font]) throw new Error(`${font} is not a bundled font`);
  return `<!doctype html>
<!--
${TEMPLATE_FONT_LICENSE}
-->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="overlyx" content="poster">
<title>${esc(title || 'Untitled poster')}</title>
<style>
  ${TEMPLATE_FONTS[font]}
  * { box-sizing: border-box; }
  body { margin: 0; background: #dce0e4; color: #1d1d1f; font-family: "${font}", sans-serif; }
  .slide { width: ${w}; height: ${h}; position: relative; overflow: hidden; background: #fff; margin: 0 auto; font-size: ${text}; line-height: 1.35; }
  h1, h2, h3, p, ul, ol { margin: 0; }
  :where(.slide li)::marker { color: #80868b; }
  @media print { @page { size: ${w} ${h}; margin: 0; } body { background: none; } .slide { margin: 0; break-inside: avoid; print-color-adjust: exact; -webkit-print-color-adjust: exact; } }
</style>
</head>
<body>
<section class="slide"></section>
</body>
</html>
`;
}

/** `template` "blank": blankDeck / blankPoster of `size`; otherwise a scientific design (its own size) */
export function starterFor(kind: DeliverableKind, title: string, template?: string, size?: PageSize): string {
  if (kind === 'page' && template !== undefined) throw new Error('Web pages do not have scientific templates.');
  if (template === 'blank') return kind === 'poster' ? blankPoster(title, size) : blankDeck(title, size);
  return kind === 'deck' ? starterDeck(title, template) : kind === 'poster' ? starterPoster(title, template) : starterPage(title);
}
