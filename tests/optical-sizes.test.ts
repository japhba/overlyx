import { it, expect } from 'vitest';
import postcss from 'postcss';
import { opticalSizes, GRADE } from '../packages/client/optical-sizes';

const run = (css: string) => postcss([opticalSizes()]).process(css, { from: '/x/packages/client/src/a.css' }).css;

it('gives interface text sized in px the optical size of that size in points, with the grade', () => {
  expect(run('.a { font-size: 12px; color: red; }')).toBe(`.a { font-size: 12px; font-variation-settings: ${GRADE}, "opsz" calc(12 * var(--ol-opsz-scale, 0.75)); color: red; }`);
  expect(run('.b { font: 600 9.5px/15px var(--ui-font); }')).toContain('"opsz" calc(9.5 * var(--ol-opsz-scale, 0.75))');
  expect(run('.c { font: italic 11px/14px var(--ui-font, sans-serif); }')).toContain('"opsz" calc(11 * ');
  // a shorthand in em: of the parent's size, as font-variation-settings' em is
  expect(run('.d { font: 700 0.6em/1 var(--ui-font); }')).toContain('"opsz" calc(0.6 * 1em / 1px * var(--ol-opsz-scale, 0.75))');
  // the last size counts
  expect(run('.e { font: 12px X; font-size: 0.9em; }')).not.toContain('opsz');
  expect(run('.f { font: inherit; font-size: 13px; }')).toBe(`.f { font: inherit; font-size: 13px; font-variation-settings: ${GRADE}, "opsz" calc(13 * var(--ol-opsz-scale, 0.75)); }`);
});

it('leaves the documents, sizes in em, own settings and other stylesheets alone', () => {
  for (const css of [
    '.lyx-editor.ol-layout { font-size: 14px; }',
    '.x, html .lyx-editor.font-sample { font-size: 14.5px; }',
    '.lyx-editor sup { font-size: 0.8em; }',
    '.g { font-size: 12px; font-variation-settings: "wght" 300; }',
    '.h { font: inherit; }',
  ]) expect(run(css)).toBe(css);
  expect(run('.lyx-editor .inset-label { font-size: 10px; }')).toContain('"opsz" calc(10 * ');
  const vendor = '.v { font-size: 12px; }';
  expect(postcss([opticalSizes()]).process(vendor, { from: '/x/node_modules/pkg/a.css' }).css).toBe(vendor);
});
