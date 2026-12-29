#!/bin/sh
# fonts/anodyne from a checkout of Anodyne's own repository (github.com/japhba/anodyne, where the font is
# built: `make release` there writes fonts/variable, fonts/static and fonts/webfonts). The web files are
# copied as they are; the TeX files are made by that repository's sources/build.py install step (the
# static faces and "Anodyne Variable" without the Indic, Thai and CJK shaping), then the MathJax font and
# the decks' embedded faces are regenerated from them. --math-only updates the four static TeX faces
# and MathJax while keeping the web, variable text and embedded deck fonts together at their current version.
#
#   scripts/anodyne/install.sh <anodyne checkout> [--math-only]
# fontTools, brotli and uharfbuzz (the GPOS repacker) on PYTHONPATH (default /mnt/HC_Volume_107166861/jan/pylib).
set -eu
case "$#:${2:-}" in
    1:) mode=full ;;
    2:--math-only) mode=math ;;
    *) echo "usage: $0 <anodyne checkout> [--math-only]" >&2; exit 2 ;;
esac
src=$(cd "$1" && pwd)
repo=$(cd "$(dirname "$0")/../.." && pwd)
export PYTHONPATH="${PYTHONPATH:-/mnt/HC_Volume_107166861/jan/pylib}"
# the fonts' timestamps from the Anodyne commit: the same checkout gives the same files
export SOURCE_DATE_EPOCH="$(git -C "$src" log -1 --format=%ct)"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
if [ "$mode" = math ]; then
    mkdir -p "$work/served/tex"
    # Use the release's own subsetter, ranges and font timestamps.
    python3 - "$src" "$work/served/tex" <<'PY'
from pathlib import Path
import sys
from fontTools.ttLib import TTFont
src, out = map(Path, sys.argv[1:])
sys.path.insert(0, str(src / 'sources'))
from build import TEX_RANGES, tex_subset

for style in ('Regular', 'Italic', 'Bold', 'BoldItalic'):
    name = f'Anodyne-{style}.ttf'
    with TTFont(src / 'fonts/static' / name, recalcTimestamp=False) as font:
        tex_subset(font, TEX_RANGES)
        font.save(out / name)
PY
else
    mkdir "$work/flat"
    cp "$src"/fonts/variable/*.ttf "$src"/fonts/static/*.ttf "$src/OFL.txt" "$work/flat/"
    python3 "$src/sources/build.py" --lisnoti - --noto - --install-only --out "$work/flat" --repo "$work/served"
    cp "$src"/fonts/webfonts/* "$repo/fonts/anodyne/web/"
fi
cp "$work"/served/tex/* "$repo/fonts/anodyne/tex/"
cp "$src/OFL.txt" "$repo/fonts/anodyne/OFL.txt"
cd "$repo"
t=fonts/anodyne/tex
python3 scripts/build-mathjax-font.py --id anodyne --prefix ANOD --name Anodyne --math $t/Anodyne-Regular.ttf \
  --bold $t/Anodyne-Bold.ttf --italic $t/Anodyne-Italic.ttf --bold-italic $t/Anodyne-BoldItalic.ttf
if [ "$mode" = full ]; then
    python3 scripts/gen-template-fonts.py
fi
echo "Installed Anodyne $(git -C "$src" describe --always) ($mode)"
