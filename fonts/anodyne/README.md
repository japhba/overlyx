# Anodyne

[Anodyne](https://github.com/japhba/anodyne) is the OverLyX sans serif.
The [specimen](https://japhba.github.io/anodyne/) shows the family and
the [root examples](https://japhba.github.io/anodyne/?math=roots#math-lab)
let you try its OpenType math layout. Anodyne builds on Tim Gordon’s
Lisnoti, Noto Sans, Noto Sans Math and TeX Gyre Heros. See the
[source and licence notes](https://github.com/japhba/anodyne#sources-and-licence)
and the [SIL Open Font License 1.1 and notices](OFL.txt).

## Which files the app uses

| Version | Files | Used by |
| --- | --- | --- |
| 0.802 | `tex/Anodyne-{Regular,Italic,Bold,BoldItalic}.ttf` | LuaLaTeX, including `\setmainfont{Anodyne}` and `\setmathfont{Anodyne}` |
| 0.802 | `packages/client/src/fonts/@mathjax/mathjax-anodyne-font` | MathJax in the editor when Anodyne is the selected math font |
| 0.700 | `web/` and the Latin faces embedded in `packages/core/src/html/scientific-fonts.ts` | Interface, editor text, decks and frames |
| 0.700 | `tex/AnodyneVariable{,-Italic}.ttf` | `\olfont` with a custom weight, width or grade |

The static files are the release’s TeX subsets. They carry the OpenType
`MATH` table, the seven Latin and Greek stylistic sets (`ss08` to `ss14`)
and the mathematical Unicode characters. For example, `ss10` sets
ordinary Latin and Greek letters in Fraktur. The mathematical options
include upright integrals (`ss02`), slanted inequalities (`ss03`), compact
set symbols (`ss04`), vertical negations (`ss05`), an oval empty set
(`cv01`) and a lowered bar on ℏ (`cv02`).

The editor uses `scripts/build-mathjax-font.py` to convert the static
faces into MathJax metrics and WOFF2 glyphs. The WOFF2 files retain the
source font’s embedding permissions (`OS/2.fsType`) and licence notices.
The radical’s cap extends
past its advance to meet the rule. In the Anodyne conversion that
overhang contributes no italic correction. For a tall root, the rule
begins inside the vertical stem. The overlap absorbs pixel rounding
without extending past the left edge. These adjustments apply only
to Anodyne. TeX reads the original `MATH` values directly.

## Update the fonts

Use the Python dependencies pinned by the Anodyne checkout. To update
MathJax and the four static TeX faces together, run

~~~sh
scripts/anodyne/install.sh /path/to/anodyne --math-only
~~~

This also refreshes `OFL.txt`. Omit `--math-only` to refresh the web
fonts, variable TeX files and embedded deck faces as well. Keep the
Unicode ranges in Anodyne’s `sources/build.py` (`WEB_RANGES`) and
`packages/server/src/googlefonts.ts` (`ANODYNE_RANGES`) in sync.

The server warms the LuaTeX cache one face at a time
(`houseFontWarmups` in `googlefonts.ts`). The larger variable text
files in the newer family exceeded the 2.5 GB per-build memory budget
during a cold load. Keep the current variable text files together until
a new subset fits that budget. Grade adjustments for text remain
available under Settings ▸ Appearance ▸ Text grade.
