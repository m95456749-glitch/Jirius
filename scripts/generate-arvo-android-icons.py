#!/usr/bin/env python3
"""Generate NEX Android launcher resources from the vector artwork.

Requires Pillow 11.3.0. Render the minimal vector mark, then fill the adaptive 66dp safe circle without stretching the artwork.
"""
import argparse
import math
from pathlib import Path
from PIL import Image, ImageDraw, ImageOps
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "docs/assets/nex-launcher.svg"
RES = ROOT / "jarvis-studio-gui/src-tauri/gen/android/app/src/main/res"
DENSITIES = {
    "mdpi": (48, 108), "hdpi": (72, 162), "xhdpi": (96, 216),
    "xxhdpi": (144, 324), "xxxhdpi": (192, 432),
}
BACKGROUND = (5, 8, 14, 255)
# Measured on the original 1472x1408 source. Exclude the decorative outer frame
# and retain the complete intertwined central mark (including its glow).
MARK_BOX = (224, 192, 1248, 1216)
SAFE_DIAMETER_DP = 66
ADAPTIVE_CANVAS_DP = 108


def central_mark(image):
    if image.size != (1472, 1408):
        raise ValueError("The measured NEX mark crop requires the 1472x1408 source artwork")
    return image.crop(MARK_BOX)


def circular_mark(image, diameter):
    # Mask after downsampling: no Lanczos alpha fringe can escape the safe zone.
    mark = image.resize((diameter, diameter), Image.Resampling.LANCZOS)
    mask = Image.new("L", (diameter * 4, diameter * 4), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, diameter * 4 - 1, diameter * 4 - 1), fill=255)
    mask = mask.resize((diameter, diameter), Image.Resampling.LANCZOS)
    # Clip filter ringing at the circle's geometric boundary as well.
    pixels = mask.load()
    for y in range(diameter):
        for x in range(diameter):
            if math.hypot(x + 0.5 - diameter / 2, y + 0.5 - diameter / 2) > diameter / 2:
                pixels[x, y] = 0
    mark.putalpha(mask)
    return mark


def centered(canvas, image):
    canvas.alpha_composite(image, ((canvas.width - image.width) // 2, (canvas.height - image.height) // 2))
    return canvas


def generate(source, root):
    # Raster fallbacks are rendered from the same vector geometry at 4x, never
    # enlarged from a blurred PNG. Modern Android uses the vector resource below.
    svg = ET.parse(source).getroot()
    ns = {"svg": "http://www.w3.org/2000/svg"}
    circle = svg.find("svg:circle", ns)
    line = svg.find("svg:polyline", ns)
    side = 1056
    image = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.ellipse((0, 0, side - 1, side - 1), fill=circle.get("fill"))
    scale = side / 66
    points = [tuple((float(v) - 21) * scale for v in pair.split(",")) for pair in line.get("points").split()]
    width = round(float(line.get("stroke-width")) * scale)
    draw.line(points, fill=line.get("stroke"), width=width, joint="curve")
    for x, y in points:
        draw.ellipse((x-width/2, y-width/2, x+width/2, y+width/2), fill=line.get("stroke"))
    for density, (legacy, adaptive) in DENSITIES.items():
        directory = root / f"mipmap-{density}"
        directory.mkdir(parents=True, exist_ok=True)
        square = centered(Image.new("RGBA", (legacy, legacy), BACKGROUND), circular_mark(image, round(legacy * 0.94)))
        square.save(directory / "arvo_launcher.png")

        # The same prominent mark on legacy round launchers; antialias at 4x.
        scale = 4
        n = legacy * scale
        rounded = Image.new("RGBA", (n, n), (0, 0, 0, 0))
        ImageDraw.Draw(rounded).ellipse((0, 0, n - 1, n - 1), fill=BACKGROUND)
        centered(rounded, circular_mark(image, round(n * 0.94)))
        rounded.resize((legacy, legacy), Image.Resampling.LANCZOS).save(directory / "arvo_launcher_round.png")

        # Fill the maximum guaranteed circular safe zone, not an inscribed tiny
        # square. Outer canvas stays transparent for the launcher's mask/motion.
        diameter = math.floor(adaptive * SAFE_DIAMETER_DP / ADAPTIVE_CANVAS_DP)
        foreground = centered(Image.new("RGBA", (adaptive, adaptive), (0, 0, 0, 0)), circular_mark(image, diameter))
        foreground.save(directory / "arvo_launcher_foreground.png")
        Image.new("RGBA", (adaptive, adaptive), BACKGROUND).save(directory / "arvo_launcher_background.png")
        print(f"{density}: legacy {legacy}px, adaptive {adaptive}px")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=SOURCE)
    parser.add_argument("--output-dir", type=Path, default=RES)
    args = parser.parse_args()
    generate(args.source, args.output_dir)


if __name__ == "__main__":
    main()
