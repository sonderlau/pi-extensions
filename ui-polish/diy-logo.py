#!/usr/bin/env -S uv run --script
# /// script
# dependencies = ["click", "pillow"]
# ///
"""Regenerate diy-logo-art.ts from a pixel-art image.

The source is an integer-scaled pixel grid (e.g. a 65x65 grid saved at 18x).
The grid is recovered, the near-black background connected to the border is made
transparent, and two things are emitted so the extension never reads an image
file at runtime: a nearest-neighbour PNG (base64, KITTY_SCALE x the pixel grid) for Kitty graphics
terminals, and a small half-block sprite for every other terminal.
"""
from base64 import b64encode
from collections import deque
from functools import partial
from io import BytesIO
from pathlib import Path
from string import ascii_letters
from sys import stderr

from click import argument, command, option
from PIL import Image, ImageChops, ImageDraw

err = partial(print, file=stderr)

KITTY_SCALE = 6
ALPHA_CUTOFF = 128


def recover_grid(src: Image.Image) -> Image.Image:
    """Undo an integer nearest-neighbour upscale: the largest block size where every block is one colour."""
    w, h = src.size
    for block in range(32, 1, -1):
        if w % block or h % block:
            continue
        small = src.resize((w // block, h // block), Image.NEAREST)
        if ImageChops.difference(src, small.resize((w, h), Image.NEAREST)).getbbox() is None:
            err(f"grid {small.width}x{small.height} (block {block})")
            return small
    err("no block structure found, taking the image as the grid already")
    return src


def clear_background(grid: Image.Image, bg_max: int) -> Image.Image:
    """Make the dark backdrop connected to the border transparent.

    "Dark" means every channel <= bg_max. Pure black (0, 0, 0) touching a
    non-dark pixel is outline ink and stays (it also stops the flood, so dark
    areas inside the outline are never reached). Everything else dark, thick
    black areas included, is backdrop.
    """
    art = grid.convert("RGBA")
    px = art.load()
    w, h = art.size

    def removable(x: int, y: int) -> bool:
        r, g, b, a = px[x, y]
        if a == 0 or max(r, g, b) > bg_max:
            return False
        if (r, g, b) != (0, 0, 0):
            return True
        around = ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1))
        return not any(0 <= nx < w and 0 <= ny < h and max(px[nx, ny][:3]) > bg_max for nx, ny in around)

    todo = deque([(x, y) for x in range(w) for y in (0, h - 1)] + [(x, y) for y in range(h) for x in (0, w - 1)])
    while todo:
        x, y = todo.popleft()
        if not (0 <= x < w and 0 <= y < h) or not removable(x, y):
            continue
        px[x, y] = (0, 0, 0, 0)
        todo.extend(((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)))
    box = art.getchannel("A").getbbox()
    if box is None:
        raise ValueError("background removal erased the whole image; lower --bg-max")
    return art.crop(box)


def kitty_png(art: Image.Image) -> str:
    buf = BytesIO()
    art.resize((art.width * KITTY_SCALE, art.height * KITTY_SCALE), Image.NEAREST).save(buf, "PNG", optimize=True)
    return b64encode(buf.getvalue()).decode()


def make_sprite(art: Image.Image, width: int, colors: int) -> tuple[dict[str, str], list[str]]:
    """Area-average down to `width` px (even height), then quantise to a letter palette. `.` is transparent."""
    height = round(art.height * width / art.width)
    height += height % 2
    small = art.resize((width, height), Image.BOX)
    px = small.load()
    opaque = [(x, y) for y in range(height) for x in range(width) if px[x, y][3] >= ALPHA_CUTOFF]
    strip = Image.new("RGB", (len(opaque), 1))
    strip.putdata([px[p][:3] for p in opaque])
    quant = strip.quantize(colors=colors, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    palette = quant.getpalette() or []
    index_of = dict(zip(opaque, quant.tobytes()))
    used = sorted(set(index_of.values()))
    letter = {idx: ascii_letters[n] for n, idx in enumerate(used)}
    rgb = {letter[i]: ";".join(str(v) for v in palette[3 * i : 3 * i + 3]) for i in used}
    rows = ["".join(letter[index_of[x, y]] if (x, y) in index_of else "." for x in range(width)) for y in range(height)]
    return rgb, rows


def write_preview(art: Image.Image, rgb: dict[str, str], rows: list[str], path: str) -> None:
    """Left: the Kitty image on a dark terminal. Middle: on magenta, so stray opaque black shows. Right: the sprite."""
    big = art.resize((art.width * 3, art.height * 3), Image.NEAREST)
    cell = 10
    sprite_w, sprite_h = len(rows[0]) * cell, len(rows) * cell
    sheet = Image.new("RGB", (big.width * 2 + sprite_w + 80, max(big.height, sprite_h) + 40), "#1c1c1c")
    mid = big.width + 40
    sheet.paste(Image.new("RGB", big.size, "#ff00ff"), (mid, 20))
    sheet.paste(big, (20, 20), big)
    sheet.paste(big, (mid, 20), big)
    draw = ImageDraw.Draw(sheet)
    for y, row in enumerate(rows):
        for x, ch in enumerate(row):
            if ch != ".":
                r, g, b = (int(v) for v in rgb[ch].split(";"))
                left = big.width * 2 + 60 + x * cell
                draw.rectangle((left, 20 + y * cell, left + cell - 1, 20 + y * cell + cell - 1), fill=(r, g, b))
    sheet.save(path)


def render_module(png_b64: str, rgb: dict[str, str], rows: list[str]) -> str:
    out = [
        "// Generated by diy-logo.py from a pixel-art source. Do not edit by hand.",
        "",
        f"/** {KITTY_SCALE}x nearest-neighbour PNG with a transparent background, for Kitty graphics. */",
        f'export const LOGO_PNG_B64 = "{png_b64}";',
        "",
        "/** Sprite palette: letter -> \"r;g;b\". `.` in SPRITE is transparent. */",
        "export const SPRITE_RGB: Record<string, string> = {",
        *(f'\t{ch}: "{value}",' for ch, value in rgb.items()),
        "};",
        "",
        "/** Half-block fallback, two pixel rows per terminal row. */",
        "export const SPRITE = [",
        *(f'\t"{row}",' for row in rows),
        "];",
        "",
    ]
    return "\n".join(out)


@command
@option("-c", "--colors", default=24, help="max colours in the half-block sprite palette")
@option("-m", "--bg-max", default=8, help="highest gray level that counts as background")
@option("-o", "--out", default=str(Path(__file__).with_name("diy-logo-art.ts")), help="generated TypeScript module")
@option("-p", "--preview", default=None, help="also write a preview PNG here")
@option("-w", "--width", default=32, help="sprite width in pixels (= terminal columns)")
@argument("src")
def main(
    colors: int,
    bg_max: int,
    out: str,
    preview: str | None,
    width: int,
    src: str,
) -> None:
    art = clear_background(recover_grid(Image.open(src).convert("RGB")), bg_max)
    err(f"cropped art {art.width}x{art.height}")
    rgb, rows = make_sprite(art, width, colors)
    err(f"sprite {len(rows[0])}x{len(rows)} px, {len(rgb)} colours")
    Path(out).write_text(render_module(kitty_png(art), rgb, rows))
    if preview:
        write_preview(art, rgb, rows, preview)
    print(out)


if __name__ == "__main__":
    main()
