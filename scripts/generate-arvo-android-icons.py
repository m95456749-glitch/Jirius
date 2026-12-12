#!/usr/bin/env python3
"""Generate Android launcher resources from the supplied ARVO artwork.

Requires Pillow 11.3.0. Artwork is resized uniformly, never cropped; adaptive
foreground fits wholly inside the central safe circle, including its corners.
"""
import argparse
from pathlib import Path
from PIL import Image, ImageDraw, ImageOps

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "docs/assets/arvo-launcher-source.webp"
RES = ROOT / "jarvis-studio-gui/src-tauri/gen/android/app/src/main/res"
DENSITIES = {
    "mdpi": (48, 108), "hdpi": (72, 162), "xhdpi": (96, 216),
    "xxhdpi": (144, 324), "xxxhdpi": (192, 432),
}
BACKGROUND = (5, 8, 14, 255)


def fit(image, size):
    image = image.copy()
    image.thumbnail((size, size), Image.Resampling.LANCZOS)
    return image


def centered(canvas, image):
    canvas.alpha_composite(image, ((canvas.width - image.width) // 2, (canvas.height - image.height) // 2))
    return canvas


def generate(source, root):
    with Image.open(source) as opened:
        image = ImageOps.exif_transpose(opened).convert("RGBA")
    for density, (legacy, adaptive) in DENSITIES.items():
        directory = root / f"mipmap-{density}"
        directory.mkdir(parents=True, exist_ok=True)
        square = centered(Image.new("RGBA", (legacy, legacy), BACKGROUND), fit(image, legacy))
        square.save(directory / "arvo_launcher.png")

        # Draw the round legacy resource at 4x to antialias the edge. The image's
        # diagonal stays inside the round mask, so neither the artwork nor frame is cut.
        scale = 4
        n = legacy * scale
        rounded = Image.new("RGBA", (n, n), (0, 0, 0, 0))
        ImageDraw.Draw(rounded).ellipse((0, 0, n - 1, n - 1), fill=BACKGROUND)
        centered(rounded, fit(image, round(n * 0.66)))
        rounded.resize((legacy, legacy), Image.Resampling.LANCZOS).save(directory / "arvo_launcher_round.png")

        # The adaptive icon's nominal safe circle is 66dp across in a 108dp canvas.
        # A 42%-wide square has a diagonal smaller than that safe circle.
        foreground = centered(Image.new("RGBA", (adaptive, adaptive), (0, 0, 0, 0)), fit(image, round(adaptive * 0.42)))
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
