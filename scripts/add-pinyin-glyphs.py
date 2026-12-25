#!/usr/bin/env python3
"""Add the remaining precomposed pinyin letters to the pinyin overlay font.

pinyin-pro reads the interjections with letters the shipped derivative did
not map (嗯 is 'ǹg'; 欸 also reads 'ế' / 'ề'), so the browser drew part of a
syllable in a fallback face. Each letter is added as a composite of glyphs
already in the font; no existing outline changes.

Usage (rewrites the files in place; a second run is a no-op):
    python3 scripts/add-pinyin-glyphs.py public/fonts/VersicleSansNarrow-*.ttf

Requires: fontTools (developed against 4.69).
"""
from __future__ import annotations

import hashlib
import sys
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.ttLib.tables._g_l_y_f import Glyph, GlyphComponent

# Vertical gap between the circumflex and the tone mark stacked on it.
STACK_RAISE = 180


def component(name: str, x: int, y: int) -> GlyphComponent:
    part = GlyphComponent()
    part.glyphName = name
    part.x, part.y = x, y
    part.flags = 0x0004  # ROUND_XY_TO_GRID
    return part


def center(glyf, name: str) -> float:
    glyph = glyf[name]
    glyph.recalcBounds(glyf)
    return (glyph.xMin + glyph.xMax) / 2


def add_glyphs(path: Path) -> None:
    font = TTFont(str(path), recalcTimestamp=False)
    glyf, hmtx, cmap = font["glyf"], font["hmtx"], font.getBestCmap()
    n, e, ecircumflex = cmap[ord("n")], cmap[ord("e")], cmap[ord("ê")]
    grave, acute, circumflex = cmap[0x60], cmap[0xB4], cmap[0x2C6]

    # The designer's own accent placement over 'e' (è), re-centred per base.
    e_grave_x = glyf[cmap[ord("è")]].components[1].x
    e_acute_x = glyf[cmap[ord("é")]].components[1].x
    n_grave_x = round(e_grave_x + center(glyf, n) - center(glyf, e))
    over_circumflex = round(center(glyf, ecircumflex) - center(glyf, circumflex))

    wanted = {
        0x01F9: ("ngrave", n, grave, n_grave_x, 0),
        0x1EBF: ("ecircumflexacute", ecircumflex, acute,
                 e_acute_x + over_circumflex - glyf[cmap[ord("ê")]].components[1].x, STACK_RAISE),
        0x1EC1: ("ecircumflexgrave", ecircumflex, grave,
                 e_grave_x + over_circumflex - glyf[cmap[ord("ê")]].components[1].x, STACK_RAISE),
    }

    added = []
    for codepoint, (name, base, mark, x, y) in wanted.items():
        if codepoint in cmap:
            continue
        glyph = Glyph()
        glyph.numberOfContours = -1
        glyph.components = [component(base, 0, 0), component(mark, x, y)]
        glyf[name] = glyph
        glyph.recalcBounds(glyf)
        hmtx[name] = (hmtx[base][0], glyph.xMin)
        for table in font["cmap"].tables:
            if table.isUnicode():
                table.cmap[codepoint] = name
        added.append(name)

    if added:
        font.save(str(path))
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    print(f"{path}  added {added or 'nothing'}  sha256 {digest}")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    for arg in sys.argv[1:]:
        add_glyphs(Path(arg))
