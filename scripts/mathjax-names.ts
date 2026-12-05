/**
 * The commands MathJax's TeX input — as OverLyX configures it (client editor/lyxmath/mathjax-tex.ts)
 * — knows as characters: the entries of the character and delimiter maps its macro handler looks
 * names up in (base, AMS, the other packages loaded), which take no argument. Read from the input
 * jax once a MathJax document has configured it. Used by scripts/gen-mathjax-macros.ts and the test
 * that keeps core/math/mathjax-macros.json in step with MathJax (tests/math-mathjax-names.test.ts).
 */
import type { TeX } from '@mathjax/src/js/input/tex.js';
import { CharacterMap } from '@mathjax/src/js/input/tex/TokenMap.js';
import { MapHandler } from '@mathjax/src/js/input/tex/MapHandler.js';
import { HandlerType } from '@mathjax/src/js/input/tex/HandlerTypes.js';

export function mathjaxCharacterNames(tex: TeX<unknown, unknown, unknown>): string[] {
  const macro = tex.parseOptions.handlers.get(HandlerType.MACRO);
  const names = new Set<string>();
  for (const mapName of macro.toString().split(', ')) {
    const map = MapHandler.getMap(mapName);
    if (!(map instanceof CharacterMap)) continue;
    // (the map's entries are private; contains() leaves out the ones that map to nothing)
    for (const name of (map as unknown as { map: Map<string, unknown> }).map.keys()) if (macro.contains(name)) names.add(name);
  }
  return [...names];
}
