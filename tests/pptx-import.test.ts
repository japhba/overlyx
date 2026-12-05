/**
 * PowerPoint import (core pptx/): small .pptx files written here part by part — placeholders that
 * inherit their place and look from the layout and the master, theme colours through the colour
 * map, autofit, bullets with levels, a group's child space, a crop, a table, notes, a hidden slide —
 * and the deck HTML they become; OverLyX's own PPTX export read back (import(export(deck)) keeps
 * the text boxes' places, words and looks); and the untrusted-input rules (names, sizes, DOCTYPE,
 * external relationships).
 */
import { describe, it, expect, vi } from 'vitest';
import zlib from 'node:zlib';

vi.hoisted(() => {
  const r = require('node:path').join(process.env.OVERLYX_SCRATCH ?? require('node:os').tmpdir(), 'overlyx-pptx-import-test');
  process.env.OVERLYX_DATA_DIR = require('node:path').join(r, 'data');
  process.env.OVERLYX_PROJECTS_DIR = require('node:path').join(r, 'projects');
});
const { importPptx, summaryText } = await import('../packages/core/src/pptx/import.ts');
const { parseXml } = await import('../packages/core/src/pptx/xml.ts');
const { Zip, partName } = await import('../packages/core/src/pptx/zip.ts');
const { writePptx } = await import('../packages/server/src/pptx.ts');
const { parseSource, walk, attr, hasClass } = await import('../packages/core/src/html/source.ts');
const { slideElements } = await import('../packages/core/src/html/deliverable.ts');

/* ------------------------------------------------------------------ a .pptx written by hand */

function zip(files: Record<string, string | Uint8Array>, opts: { declare?: Record<string, number> } = {}): Uint8Array {
  const parts: Buffer[] = [], central: Buffer[] = [];
  let off = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
    const def = zlib.deflateRawSync(data);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data);
    const usize = opts.declare?.[name] ?? data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(def.length, 18); local.writeUInt32LE(usize, 22); local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, def);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x800, 8); cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(def.length, 20); cd.writeUInt32LE(usize, 24); cd.writeUInt16LE(nameBuf.length, 28); cd.writeUInt32LE(off, 42);
    central.push(cd, nameBuf);
    off += 30 + nameBuf.length + def.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat([...parts, cdBuf, end]));
}

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const rels = (list: [string, string, string, string?][]) => `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target, mode]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"${mode ? ` TargetMode="${mode}"` : ''}/>`).join('')}</Relationships>`;
const xfrm = (x: number, y: number, w: number, h: number) => `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>`;
const ph = (id: number, type: string | null, idx: number | null, spPr: string, body = '', lst = '') =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="ph${id}"/><p:cNvSpPr/><p:nvPr><p:ph${type ? ` type="${type}"` : ''}${idx !== null ? ` idx="${idx}"` : ''}/></p:nvPr></p:nvSpPr><p:spPr>${spPr}</p:spPr><p:txBody>${body || '<a:bodyPr/>'}<a:lstStyle>${lst}</a:lstStyle><a:p><a:endParaRPr/></a:p></p:txBody></p:sp>`;
const GRP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>';
const PNG = Uint8Array.from(Buffer.from('89504e470d0a1a0a0000000d49484452000000020000000108060000', 'hex'));

const THEME = `<?xml version="1.0"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="T"><a:themeElements>
<a:clrScheme name="T"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2>
<a:accent1><a:srgbClr val="4F81BD"/></a:accent1><a:accent2><a:srgbClr val="C0504D"/></a:accent2><a:accent3><a:srgbClr val="9BBB59"/></a:accent3><a:accent4><a:srgbClr val="8064A2"/></a:accent4><a:accent5><a:srgbClr val="4BACC6"/></a:accent5><a:accent6><a:srgbClr val="F79646"/></a:accent6><a:hlink><a:srgbClr val="0000FF"/></a:hlink><a:folHlink><a:srgbClr val="800080"/></a:folHlink></a:clrScheme>
<a:fontScheme name="T"><a:majorFont><a:latin typeface="Calibri Light"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme>
<a:fmtScheme name="T"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"><a:tint val="50000"/></a:schemeClr></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
<a:lnStyleLst><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="25400"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="38100"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>
</a:themeElements></a:theme>`;

const MASTER = `<?xml version="1.0"?><p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GRP}
${ph(2, 'title', null, xfrm(838200, 365125, 10515600, 1325563), '<a:bodyPr anchor="ctr"><a:normAutofit/></a:bodyPr>')}
${ph(3, 'body', 1, xfrm(838200, 1825625, 10515600, 4351338), '<a:bodyPr><a:normAutofit/></a:bodyPr>')}
${ph(4, 'sldNum', 12, xfrm(8610600, 6356350, 2743200, 365125), '<a:bodyPr anchor="ctr"/>', '<a:lvl1pPr algn="r"><a:defRPr sz="1200"><a:solidFill><a:schemeClr val="tx1"><a:tint val="75000"/></a:schemeClr></a:solidFill></a:defRPr></a:lvl1pPr>')}
<p:sp><p:nvSpPr><p:cNvPr id="7" name="Bar"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(0, 6705600, 12192000, 152400)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:schemeClr val="accent1"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>
</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483650" r:id="rId2"/></p:sldLayoutIdLst>
<p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:defRPr sz="4400"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle>
<p:bodyStyle><a:lvl1pPr marL="228600" indent="-228600"><a:spcBef><a:spcPts val="1000"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="•"/><a:defRPr sz="2800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr>
<a:lvl2pPr marL="685800" indent="-228600"><a:spcBef><a:spcPts val="500"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="–"/><a:defRPr sz="2400"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl2pPr></p:bodyStyle>
<p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`;

const LAYOUT_CONTENT = `<?xml version="1.0"?><p:sldLayout ${NS} type="obj"><p:cSld name="Title and Content"><p:spTree>${GRP}${ph(2, 'title', null, '')}${ph(3, null, 1, '')}${ph(4, 'sldNum', 12, '')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
const LAYOUT_TITLE = `<?xml version="1.0"?><p:sldLayout ${NS} type="title"><p:cSld name="Title Slide"><p:spTree>${GRP}
${ph(2, 'ctrTitle', null, xfrm(1524000, 1122363, 9144000, 2387600), '<a:bodyPr anchor="b"/>', '<a:lvl1pPr algn="ctr"><a:defRPr sz="6000"/></a:lvl1pPr>')}
${ph(3, 'subTitle', 1, xfrm(1524000, 3602038, 9144000, 1655762), '<a:bodyPr/>', '<a:lvl1pPr marL="0" indent="0" algn="ctr"><a:buNone/><a:defRPr sz="2400"/></a:lvl1pPr>')}
</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;

const slide = (tree: string, attrs = '', extra = '') => `<?xml version="1.0"?><p:sld ${NS}${attrs}><p:cSld><p:spTree>${GRP}${tree}</p:spTree></p:cSld>${extra}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
const sp = (id: number, phAttrs: string | null, body: string, spPr = '') => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="s${id}"/><p:cNvSpPr/><p:nvPr>${phAttrs ? `<p:ph ${phAttrs}/>` : ''}</p:nvPr></p:nvSpPr><p:spPr>${spPr}</p:spPr><p:txBody>${body}</p:txBody></p:sp>`;

const SLIDE1 = slide(sp(2, 'type="ctrTitle"', '<a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Hello</a:t></a:r></a:p>')
  + sp(3, 'type="subTitle" idx="1"', '<a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>A world of </a:t></a:r><a:r><a:rPr lang="en-US" i="1"/><a:t>slides</a:t></a:r></a:p>'));
const SLIDE2 = slide(sp(2, 'type="title"', '<a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Points</a:t></a:r></a:p>')
  + sp(3, 'idx="1"', '<a:bodyPr><a:normAutofit fontScale="90000" lnSpcReduction="10000"/></a:bodyPr><a:lstStyle/>'
    + '<a:p><a:r><a:rPr lang="en-US"/><a:t>First point</a:t></a:r></a:p>'
    + '<a:p><a:pPr lvl="1"/><a:r><a:rPr lang="en-US"/><a:t>a detail</a:t></a:r></a:p>'
    + '<a:p><a:r><a:rPr lang="en-US" b="1"><a:solidFill><a:schemeClr val="accent2"><a:lumMod val="75000"/></a:schemeClr></a:solidFill></a:rPr><a:t>Second</a:t></a:r><a:r><a:rPr lang="en-US"/><a:t> point, </a:t></a:r><a:r><a:rPr lang="en-US"><a:hlinkClick r:id="rId9"/></a:rPr><a:t>a link</a:t></a:r></a:p>'
    + '<a:p><a:r><a:rPr lang="en-US"><a:solidFill><a:srgbClr val="C03030"/></a:solidFill></a:rPr><a:t>All red</a:t></a:r></a:p><a:p><a:pPr lvl="1"/><a:r><a:rPr lang="en-US"/><a:t>black under red</a:t></a:r></a:p>')
  + sp(4, 'type="sldNum" sz="quarter" idx="12"', '<a:bodyPr/><a:lstStyle/><a:p><a:fld id="{1}" type="slidenum"><a:rPr lang="en-US"/><a:t>2</a:t></a:fld></a:p>'), ' show="0"');
const SLIDE3 = slide(
  `<p:pic><p:nvPicPr><p:cNvPr id="5" name="Picture" descr="A plot &amp; its axes"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:srcRect l="25000"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(952500, 952500, 1905000, 952500)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`
  + `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="6" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="4762500" y="952500"/><a:ext cx="1905000" cy="952500"/><a:chOff x="0" y="0"/><a:chExt cx="3810000" cy="1905000"/></a:xfrm></p:grpSpPr>`
  + sp(7, null, '<a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="2000"/><a:t>In a group</a:t></a:r></a:p>', `${xfrm(952500, 952500, 1905000, 476250)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/>`)
  + `</p:grpSp>`
  + `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="8" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="952500" y="3810000"/><a:ext cx="3810000" cy="740000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"><a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId></a:tblPr><a:tblGrid><a:gridCol w="1270000"/><a:gridCol w="2540000"/></a:tblGrid>`
  + `<a:tr h="370000"><a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Method</a:t></a:r></a:p></a:txBody><a:tcPr><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:tcPr></a:tc><a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Accuracy</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc></a:tr>`
  + `<a:tr h="370000"><a:tc gridSpan="2"><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Ours &lt;0.93&gt;</a:t></a:r></a:p></a:txBody><a:tcPr anchor="ctr"/></a:tc><a:tc hMerge="1"><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr/></a:p></a:txBody><a:tcPr/></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`,
  ' showMasterSp="1"', '');
const NOTES2 = `<?xml version="1.0"?><p:notes ${NS}><p:cSld><p:spTree>${GRP}${sp(2, 'type="sldImg"', '<a:bodyPr/><a:p/>')}${sp(3, 'type="body" idx="1"', '<a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Say this &amp; that</a:t></a:r></a:p><a:p><a:r><a:t>then &lt;go&gt; on</a:t></a:r></a:p>')}</p:spTree></p:cSld></p:notes>`;

function handMade(over: Record<string, string | Uint8Array> = {}): Uint8Array {
  return zip({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    '_rels/.rels': rels([['rId1', 'officeDocument', 'ppt/presentation.xml']]),
    'ppt/presentation.xml': `<?xml version="1.0"?><p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/><p:sldId id="258" r:id="rId4"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:defaultTextStyle><a:lvl1pPr><a:defRPr sz="1800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr></p:defaultTextStyle></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': rels([['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId2', 'slide', 'slides/slide1.xml'], ['rId3', 'slide', 'slides/slide2.xml'], ['rId4', 'slide', 'slides/slide3.xml'], ['rId5', 'theme', 'theme/theme1.xml']]),
    'ppt/theme/theme1.xml': THEME,
    'ppt/slideMasters/slideMaster1.xml': MASTER,
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'slideLayout', '../slideLayouts/slideLayout2.xml'], ['rId3', 'theme', '../theme/theme1.xml']]),
    'ppt/slideLayouts/slideLayout1.xml': LAYOUT_CONTENT,
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]),
    'ppt/slideLayouts/slideLayout2.xml': LAYOUT_TITLE,
    'ppt/slideLayouts/_rels/slideLayout2.xml.rels': rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]),
    'ppt/slides/slide1.xml': SLIDE1,
    'ppt/slides/_rels/slide1.xml.rels': rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout2.xml']]),
    'ppt/slides/slide2.xml': SLIDE2,
    'ppt/slides/_rels/slide2.xml.rels': rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'notesSlide', '../notesSlides/notesSlide2.xml'], ['rId9', 'hyperlink', 'https://example.org/a?b=1&c=2', 'External']]),
    'ppt/slides/slide3.xml': SLIDE3,
    'ppt/slides/_rels/slide3.xml.rels': rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'image', '../media/image1.png']]),
    'ppt/notesSlides/notesSlide2.xml': NOTES2,
    'ppt/media/image1.png': PNG,
    ...over,
  });
}

/** the deck's slides as parse5 elements, with a helper to find an object by its text */
function deck(html: string) {
  const { doc } = parseSource(html);
  const slides = slideElements(doc);
  const text = (el: ReturnType<typeof slideElements>[number]): string => {
    let s = '';
    const go = (n: any) => { for (const c of n.childNodes ?? []) { if ('value' in c) s += c.value; else go(c); } };
    go(el); return s;
  };
  const style = (el: any) => Object.fromEntries((attr(el, 'style') ?? '').split(';').map((d: string) => d.split(':').map(x => x.trim())).filter((d: string[]) => d[0]).map((d: string[]) => [d[0], d.slice(1).join(':')]));
  const objects = (i: number) => slides[i].childNodes.filter((c: any) => c.tagName);
  const find = (i: number, words: string) => [...walk(slides[i])].find(e => e !== slides[i] && text(e).includes(words) && objects(i).includes(e as never));
  return { doc, slides, text, style, objects, find };
}

describe('PowerPoint import: a file written by hand', async () => {
  const r = await importPptx(handMade(), { title: 'Talk' });
  const d = deck(r.html);

  it('the slide size, the slides in order, the hidden one skipped, notes', () => {
    expect([r.width, r.height]).toEqual([1280, 720]);
    expect(d.slides.length).toBe(3);
    expect(attr(d.slides[1], 'data-ol-skip')).toBe('');
    expect(attr(d.slides[0], 'data-ol-skip')).toBeNull();
    const aside = d.objects(1).find((e: any) => e.tagName === 'aside')!;
    expect(hasClass(aside, 'notes')).toBe(true);
    expect(d.text(aside)).toBe('Say this & that\nthen <go> on');
    expect(r.html).toContain('<meta name="overlyx" content="deck">');
    expect(r.html).toContain('<title>Talk</title>');
  });

  it('a body placeholder without a place of its own takes the master’s, through the layout', () => {
    const body = d.find(1, 'First point')!;
    const st = d.style(body);
    expect([st.left, st.top, st.width]).toEqual(['88px', '191.7px', '1104px']);
    expect(attr(body, 'data-ol-ph')).toBe('body');
    // the master's body style: 28 pt, scaled by the autofit to 90 %; Calibri → Carlito
    expect(st['font-size']).toBe('25.2pt');
    expect(st['font-family']).toBe('Carlito, sans-serif');
    // insets: PowerPoint's defaults (0.1 in, 0.05 in)
    expect(st.padding).toBe('4.8px 9.6px 4.8px 9.6px');
  });

  it('bullets with levels as nested lists, the level’s size and marker, spacing reduced by autofit', () => {
    const body = d.find(1, 'First point')!;
    const html = r.html.slice(body.sourceCodeLocation!.startOffset, body.sourceCodeLocation!.endOffset);
    expect(html).toMatch(/<ul style="margin: 0; padding-left: 24px"><li class="olp-m\d+">First point<ul style="margin: 0; padding-left: 48px"><li class="olp-m\d+" style="font-size: 21.6pt; margin-top: 6.67px">a detail<\/li><\/ul><\/li><li class="olp-m\d+"[^>]*><strong><span style="color: #953735">Second<\/span><\/strong> point, <a href="https:\/\/example.org\/a\?b=1&amp;c=2">a link<\/a><\/li>/);
    // a paragraph's own colour stays its own: the level under it is not coloured with it
    expect(html).toMatch(/<li class="olp-m\d+" style="color: #c03030[^"]*">All red<ul [^>]*><li class="olp-m\d+" style="font-size: 21.6pt; color: #000000[^"]*">black under red/);
    // line spacing: none given → single (1.2), less the 10 % reduction
    expect(d.style(body)['line-height']).toBe('1.08');
    // the markers' classes in the deck's style: the level-2 marker is an en dash
    expect(r.html).toMatch(/\.olp-m\d+ \{ list-style-type: '–[^']*'; \}/);
  });

  it('titles: the master’s place and size, the major font, centred vertically; the title slide’s own layout', () => {
    const t = d.find(1, 'Points')!;
    expect(attr(t, 'data-ol-ph')).toBe('title');
    const st = d.style(t);
    expect([st.left, st.top, st['font-size'], st['font-family'], st.display, st['justify-content']]).toEqual(['88px', '38.3px', '44pt', 'Carlito, sans-serif', 'flex', 'center']);
    expect(st['line-height']).toBe('1.08');
    const h = t.childNodes.find((c: any) => c.tagName === 'h2');
    expect(h && d.text(h)).toBe('Points');
    const t1 = d.find(0, 'Hello')!;
    expect([d.style(t1).left, d.style(t1)['font-size'], d.style(t1)['justify-content']]).toEqual(['160px', '60pt', 'flex-end']);
    expect(r.html.slice(t1.sourceCodeLocation!.startOffset, t1.sourceCodeLocation!.endOffset)).toContain('text-align: center');
    const sub = d.find(0, 'A world')!;
    expect(attr(sub, 'data-ol-ph')).toBe('subtitle');
    expect(r.html.slice(sub.sourceCodeLocation!.startOffset, sub.sourceCodeLocation!.endOffset)).toContain('<p style="text-align: center">A world of <em>slides</em></p>');
  });

  it('a slide number field, the master’s bar on every slide as one master object', () => {
    expect(r.html).toContain('<span data-ol-field="slide-number">2</span>');
    const bars = d.slides.map(s => [...walk(s)].find(e => (attr(e, 'data-ol-master') ?? '').startsWith('m1-7')));
    expect(bars.every(Boolean)).toBe(true);
    const src = bars.map(b => r.html.slice(b!.sourceCodeLocation!.startOffset, b!.sourceCodeLocation!.endOffset));
    expect(new Set(src).size).toBe(1);
    expect(src[0]).toContain('background: #4f81bd');
    expect(d.style(bars[0])).toMatchObject({ left: '0px', top: '704px', width: '1280px', height: '16px' });
  });

  it('a cropped picture as the editor’s crop frame, its alt text; a group’s child space; a table', () => {
    const crop = d.objects(2).find((e: any) => hasClass(e, 'ol-crop'))!;
    expect(d.style(crop)).toMatchObject({ left: '100px', top: '100px', width: '200px', height: '100px', overflow: 'hidden' });
    const img = crop.childNodes.find((c: any) => c.tagName === 'img')!;
    expect(d.style(img)).toMatchObject({ left: '-66.7px', width: '266.7px', height: '100px' });
    expect(attr(img, 'alt')).toBe('A plot & its axes');
    expect(attr(img, 'src')).toBe('media/1.png');
    expect(r.files.map(f => [f.path, f.mime])).toEqual([['media/1.png', 'image/png']]);
    const g = d.objects(2).find((e: any) => hasClass(e, 'ol-group'))!;
    expect(d.style(g)).toMatchObject({ left: '500px', top: '100px', width: '200px', height: '100px' });
    const inner = g.childNodes.find((c: any) => c.tagName)!;
    // the child at (952500, 952500) of a 2:1 child space: half of it, relative to the group
    expect(d.style(inner)).toMatchObject({ left: '50px', top: '50px', width: '100px' });
    const table = d.objects(2).find((e: any) => e.tagName === 'table')!;
    expect(hasClass(table, 'ol-table')).toBe(true);
    const ths = [...walk(table)].filter(e => e.tagName === 'th');
    expect(ths.map(e => d.text(e))).toEqual(['Method', 'Accuracy']);
    const tds = [...walk(table)].filter(e => e.tagName === 'td');
    expect(tds.length).toBe(1);
    expect(attr(tds[0], 'colspan')).toBe('2');
    expect(d.text(tds[0])).toBe('Ours <0.93>');
    expect(d.style(ths[0]).background).toBe('#4f81bd');
    // PowerPoint's default table style, known by its id: the header row's white bold text, white rules, the first band's tint
    expect(d.style(ths[1])).toMatchObject({ background: '#4f81bd', color: '#ffffff', 'font-weight': '700', 'border-bottom': '4px solid #ffffff' });
    expect(d.style(tds[0]).background).toMatch(/^#[c-d][0-9a-f]{5}$/);
    expect(attr(table, 'data-ol-borders')).toBe('none');
    expect(r.html).toContain('<col style="width: 33.3%"><col style="width: 66.7%">');
  });

  it('the fonts: Carlito embedded, the summary names the faces replaced', () => {
    expect(r.html).toMatch(/@font-face\s*\{[^}]*font-family:\s*["']?Carlito/);
    expect(r.summary.slides).toBe(3);
    expect(r.summary.fonts).toContainEqual({ from: 'Calibri', to: 'Carlito', metric: true });
    expect(summaryText(r.summary)).toMatch(/^3 slides imported\./);
  });
});

describe('PowerPoint import: OverLyX’s own export read back', async () => {
  const PNG1 = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  const exported = writePptx({
    title: 'Round trip', width: 1280, height: 720,
    slides: [{ image: PNG1, imageType: 'png', title: 'One', notes: 'Remember\nthis', texts: [
      { x: 96, y: 168, w: 500, h: 80, insets: [0, 0, 0, 0], anchor: 't', wrap: true, paras: [
        { runs: [{ text: 'Fourier ', font: 'Fira Sans', size: 24, color: '1D2433' }, { text: 'mode', bold: true, italic: true, size: 24, font: 'Fira Sans', color: '1D2433' }], align: 'ctr', lineHeight: 1.2 },
      ] },
      { x: 96, y: 300, w: 600, h: 200, insets: [8, 4, 8, 4], anchor: 't', wrap: true, paras: [
        { runs: [{ text: 'a point', size: 20, font: 'Fira Sans' }], bullet: 'char', char: '•', level: 0, marL: 30, indent: -30 },
        { runs: [{ text: 'deeper', size: 18, font: 'Fira Sans' }], bullet: 'char', char: '–', level: 1, marL: 60, indent: -30 },
      ] },
    ] }],
  });
  const r = await importPptx(new Uint8Array(exported), { title: 'Round trip' });
  const d = deck(r.html);

  it('the slide’s picture under its text boxes, at the deck’s size', () => {
    expect([r.width, r.height]).toEqual([1280, 720]);
    const img = d.objects(0)[0];
    expect(img.tagName).toBe('img');
    expect(d.style(img)).toMatchObject({ left: '0px', top: '0px', width: '1280px', height: '720px' });
    expect(attr(img, 'alt')).toBe('One');
  });

  it('text boxes where they were, with their words, font, size, colour, weight and alignment', () => {
    const t = d.find(0, 'Fourier')!;
    expect(d.style(t)).toMatchObject({ left: '96px', top: '168px', width: '500px', 'min-height': '80px', padding: '0px 0px 0px 0px', 'font-family': '"Fira Sans", sans-serif', 'font-size': '24pt', color: '#1d2433', 'line-height': '1.2' });
    const html = r.html.slice(t.sourceCodeLocation!.startOffset, t.sourceCodeLocation!.endOffset);
    expect(html).toContain('<p style="text-align: center">Fourier <strong><em>mode</em></strong></p>');
    const list = d.find(0, 'a point')!;
    expect(d.style(list)).toMatchObject({ left: '96px', top: '300px', padding: '4px 8px 4px 8px' });
    const lh = r.html.slice(list.sourceCodeLocation!.startOffset, list.sourceCodeLocation!.endOffset);
    expect(lh).toMatch(/<ul style="margin: 0; padding-left: 30px"><li class="olp-m\d+">a point<ul style="margin: 0; padding-left: 30px"><li class="olp-m\d+" style="font-size: 18pt">deeper<\/li><\/ul><\/li><\/ul>/);
    expect(d.text(d.objects(0).find((e: any) => e.tagName === 'aside')!)).toBe('Remember\nthis');
  });
});

describe('PowerPoint import: untrusted input', () => {
  it('zip entry names that climb out or name a drive are never readable', () => {
    expect(partName('../../etc/passwd')).toBeNull();
    expect(partName('ppt/../../x')).toBeNull();
    expect(partName('C:/x.xml')).toBeNull();
    expect(partName('ppt\\slides\\slide1.xml')).toBeNull();
    expect(partName('/ppt//slides/./slide1.xml')).toBe('ppt/slides/slide1.xml');
    const z = Zip.open(zip({ '../evil.xml': '<a/>', 'ok.xml': '<b/>' }));
    expect(z.names()).toEqual(['ok.xml']);
  });

  it('a document type declaration is refused (no entities, no expansion)', () => {
    expect(() => parseXml('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa">]><x>&a;</x>')).toThrow(/document type/);
    expect(() => parseXml('<x>&a;</x>')).toThrow(/unknown entity/);
    expect(parseXml('<x a="&lt;&#65;&#x42;">&amp;</x>')).toMatchObject({ attrs: { a: '<AB' }, text: '&' });
  });

  it('an entry larger than it declares stops inflating at the declared size (a zip bomb)', async () => {
    const big = 'x'.repeat(1_000_000);
    const z = Zip.open(zip({ 'a.xml': big }, { declare: { 'a.xml': 1000 } }));
    await expect(z.read('a.xml', 10_000)).rejects.toThrow(/larger than it declares/);
  });

  it('a picture linked from outside is never fetched: a labelled box; a picture that is no picture is left out', async () => {
    const s3 = SLIDE3.replace('<a:blip r:embed="rId2"/>', '<a:blip r:link="rId7"/>');
    const r = await importPptx(handMade({
      'ppt/slides/slide3.xml': s3,
      'ppt/slides/_rels/slide3.xml.rels': rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId7', 'image', 'http://169.254.169.254/latest/x.png', 'External']]),
    }));
    expect(r.html).not.toContain('169.254');
    expect(r.html).toContain('Linked picture (not imported)');
    expect(r.files).toEqual([]);
    expect(summaryText(r.summary)).toContain('Pictures linked from outside the file');
  });

  it('nesting is capped; a damaged file says so', async () => {
    expect(() => parseXml('<a>'.repeat(400) + '</a>'.repeat(400))).toThrow(/nested too deeply/);
    await expect(importPptx(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow(/not a PowerPoint file/);
    await expect(importPptx(zip({ 'x.txt': 'hi' }))).rejects.toThrow(/not a PowerPoint file/);
    // an old .ppt, or a .pptx with a password (both OLE compound files): what to do about it
    await expect(importPptx(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]))).rejects.toThrow(/older PowerPoint file \(\.ppt\) or one protected by a password/);
  });
});

describe('PowerPoint import: equations, shapes, SmartArt', async () => {
  const { ommlToLatex } = await import('../packages/core/src/pptx/omml.ts');
  const M = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
  const tex = (x: string) => ommlToLatex(parseXml(`<m:oMath ${M}>${x}</m:oMath>`));
  const r = (t: string) => `<m:r><m:t>${t}</m:t></m:r>`;

  it('OMML as TeX: fractions, scripts, radicals, sums, delimiters, matrices, accents; unknown constructs give up', () => {
    expect(tex(`<m:f><m:num>${r('a')}</m:num><m:den>${r('b+1')}</m:den></m:f>`)).toBe('\\frac{a}{b+1}');
    expect(tex(`<m:sSup><m:e>${r('x')}</m:e><m:sup>${r('2')}</m:sup></m:sSup>${r('+')}<m:sSub><m:e>${r('y')}</m:e><m:sub>${r('i')}</m:sub></m:sSub>`)).toBe('x^{2}+y_{i}');
    expect(tex(`<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${r('π')}</m:e></m:rad>`)).toBe('\\sqrt{\\pi}');
    expect(tex(`<m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub>${r('k=1')}</m:sub><m:sup>${r('n')}</m:sup><m:e>${r('k')}</m:e></m:nary>`)).toBe('\\sum_{k=1}^{n} k');
    expect(tex(`<m:d><m:e>${r('x')}</m:e></m:d>`)).toBe('\\left(x\\right)');
    expect(tex(`<m:m><m:mr><m:e>${r('1')}</m:e><m:e>${r('0')}</m:e></m:mr><m:mr><m:e>${r('0')}</m:e><m:e>${r('1')}</m:e></m:mr></m:m>`)).toBe('\\begin{matrix}1 & 0 \\\\ 0 & 1\\end{matrix}');
    expect(tex(`<m:acc><m:accPr><m:chr m:val="̂"/></m:accPr><m:e>${r('x')}</m:e></m:acc>`)).toBe('\\hat{x}');
    expect(tex(`<m:func><m:fName>${r('sin')}</m:fName><m:e>${r('x')}</m:e></m:func>`)).toBe('\\sin x');
    expect(tex(`<m:sPrePr/><m:unknownThing/>`)).toBeNull();
  });

  const eq = `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main"><mc:Choice Requires="a14">`
    + sp(20, null, `<a:bodyPr wrap="none"/><a:lstStyle/><a:p><a14:m><m:oMathPara ${M}><m:oMath><m:f><m:num>${r('a')}</m:num><m:den>${r('b')}</m:den></m:f>${r('&lt;1')}</m:oMath></m:oMathPara></a14:m></a:p>`, xfrm(952500, 952500, 1905000, 952500))
    + `</mc:Choice><mc:Fallback>`
    + `<p:sp><p:nvSpPr><p:cNvPr id="20" name="eq"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(952500, 952500, 1905000, 952500)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></a:blipFill></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t> </a:t></a:r></a:p></p:txBody></p:sp>`
    + `</mc:Fallback></mc:AlternateContent>`;
  const shape = (id: number, prst: string, text: string) => sp(id, null, `<a:bodyPr anchor="ctr"/><a:lstStyle/><a:p>${text ? `<a:r><a:t>${text}</a:t></a:r>` : ''}</a:p>`, `${xfrm(4762500, 952500 * id / 10, 1905000, 952500)}<a:prstGeom prst="${prst}"><a:avLst/></a:prstGeom><a:solidFill><a:schemeClr val="accent1"/></a:solidFill><a:ln><a:noFill/></a:ln>`);
  const res = await importPptx(handMade({
    'ppt/slides/slide3.xml': slide(eq + shape(21, 'triangle', '') + shape(22, 'rightArrow', 'Next')),
  }));
  const d = deck(res.html);

  it('an equation PowerPoint wrote becomes the deck’s TeX, not its fallback picture', () => {
    const box = d.find(2, 'frac')!;
    expect(r2(res.html, box)).toContain('\\[\\frac{a}{b}&lt;1\\]');
    expect(res.html).not.toContain('media/1.png');
    expect(summaryText(res.summary)).not.toContain('Equations');
  });

  it('a triangle without text is an SVG outline; an arrow with text a box clipped to its outline', () => {
    const svg = d.objects(2).find((e: any) => e.tagName === 'svg')!;
    expect(r2(res.html, svg)).toMatch(/<path d="M100 0L200 100L0 100Z" fill="#4f81bd" stroke="none"\/>/);
    const arrow = d.find(2, 'Next')!;
    expect(d.style(arrow)['clip-path']).toBe('polygon(0% 25%, 75% 25%, 75% 0%, 100% 50%, 75% 100%, 75% 75%, 0% 75%)');
  });
});

function r2(html: string, el: any): string { return html.slice(el.sourceCodeLocation.startOffset, el.sourceCodeLocation.endOffset); }
