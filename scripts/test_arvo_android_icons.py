#!/usr/bin/env python3
"""Verify launcher icon dimensions, safe area, resources, and reproducibility."""
import importlib.util
import math
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("arvo_icons", ROOT / "scripts/generate-arvo-android-icons.py")
icons = importlib.util.module_from_spec(spec)
spec.loader.exec_module(icons)


class LauncherIconsTest(unittest.TestCase):
    def test_resources_reproduce_and_fit_safe_circle(self):
        with tempfile.TemporaryDirectory() as temporary:
            out = Path(temporary)
            icons.generate(icons.SOURCE, out)
            for density, (legacy, adaptive) in icons.DENSITIES.items():
                for name, size in (("arvo_launcher.png", legacy), ("arvo_launcher_round.png", legacy),
                                   ("arvo_launcher_foreground.png", adaptive), ("arvo_launcher_background.png", adaptive)):
                    with self.subTest(density=density, name=name):
                        path = f"mipmap-{density}/{name}"
                        with Image.open(out / path) as generated, Image.open(icons.RES / path) as tracked:
                            self.assertEqual(generated.size, (size, size))
                            self.assertEqual(generated.tobytes(), tracked.tobytes())
                with Image.open(out / f"mipmap-{density}/arvo_launcher_foreground.png") as fg:
                    alpha = fg.getchannel("A")
                    x0, y0, x1, y1 = alpha.getbbox()
                    diameter = math.floor(adaptive * 66 / 108)
                    self.assertEqual((x1 - x0, y1 - y0), (diameter, diameter))
                    # Validate actual visible pixels, not the diagonal of a circular
                    # foreground's bounding square. Also require near-maximal scale.
                    self.assertGreaterEqual(diameter, adaptive * 66 / 108 - 1)
                    for y in range(adaptive):
                        for x in range(adaptive):
                            if alpha.getpixel((x, y)):
                                self.assertLessEqual(math.hypot(x + .5 - adaptive / 2, y + .5 - adaptive / 2), adaptive * 33 / 108 + 1)
                with Image.open(out / f"mipmap-{density}/arvo_launcher_round.png") as rounded:
                    self.assertEqual(rounded.getpixel((0, 0))[3], 0)

    def test_launcher_manifest_and_labels(self):
        ns = "{http://schemas.android.com/apk/res/android}"
        manifest = ET.parse(icons.RES.parent / "AndroidManifest.xml").getroot()
        app = manifest.find("application")
        self.assertEqual(app.get(ns + "icon"), "@mipmap/arvo_launcher")
        self.assertEqual(app.get(ns + "roundIcon"), "@mipmap/arvo_launcher_round")
        main_activity = next(
            activity for activity in app.findall("activity")
            if activity.get(ns + "name") == ".MainActivity"
        )
        self.assertEqual(main_activity.get(ns + "icon"), "@mipmap/arvo_launcher")
        self.assertFalse(list(icons.RES.rglob("ic_launcher*")))
        for name in ("arvo_launcher.xml", "arvo_launcher_round.xml"):
            root = ET.parse(icons.RES / "mipmap-anydpi-v26" / name).getroot()
            self.assertEqual(root.tag, "adaptive-icon")
            self.assertEqual(root.find("foreground").get(ns + "drawable"), "@mipmap/arvo_launcher_foreground")
            self.assertEqual(root.find("background").get(ns + "drawable"), "@mipmap/arvo_launcher_background")
        strings = ET.parse(icons.RES / "values/strings.xml").getroot()
        self.assertEqual(strings.find("string[@name='app_name']").text, "NEX")
        self.assertEqual(strings.find("string[@name='main_activity_title']").text, "NEX")


if __name__ == "__main__":
    unittest.main()
