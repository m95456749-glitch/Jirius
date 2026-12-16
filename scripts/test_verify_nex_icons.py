#!/usr/bin/env python3
"""Synthetic APK/aapt regression coverage; not a replacement for real APK checks."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("icons", ROOT / "scripts/generate-arvo-android-icons.py")
icons = importlib.util.module_from_spec(spec)
spec.loader.exec_module(icons)


class CompiledIconVerifierTest(unittest.TestCase):
    def verify(self, label="NEX", corrupt=False):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            icons.generate(icons.SOURCE, tmp / "res")
            apk = tmp / "test.apk"
            with zipfile.ZipFile(apk, "w") as archive:
                for image in (tmp / "res").rglob("*.png"):
                    path = image.relative_to(tmp / "res")
                    data = image.read_bytes()
                    if corrupt and path.as_posix() == "mipmap-mdpi/arvo_launcher.png":
                        from PIL import Image
                        output = io.BytesIO()
                        Image.new("RGBA", (48, 48), "red").save(output, format="PNG")
                        data = output.getvalue()
                    archive.writestr(f"res/{path.parent.name}-v4/{path.name}", data)
            ids = {name: f"0x7f03000{i}" for i, name in enumerate((
                "arvo_launcher", "arvo_launcher_round", "arvo_launcher_foreground", "arvo_launcher_background"))}

            def attr(name, resource):
                return f"A: android:{name}(0x01010000)=@{ids[resource]}\n"

            def aapt(args, **kwargs):
                if "badging" in args:
                    code = json.loads((ROOT / 'jarvis-studio-gui/src-tauri/tauri.conf.json').read_text())['bundle']['android']['versionCode']
                    return f"package: name='com.arvo.app' versionCode='{code}'\napplication: label='{label}'\n"
                if "resources" in args:
                    return "\n".join(f"spec resource {rid} com.arvo.app:mipmap/{name}:" for name, rid in ids.items())
                if "AndroidManifest.xml" in args:
                    return ("E: application \n" + attr("icon", "arvo_launcher") + attr("roundIcon", "arvo_launcher_round")
                            + "E: activity \n" + attr("icon", "arvo_launcher") + "E: intent-filter \n")
                return ("E: foreground \n" + attr("drawable", "arvo_launcher_foreground")
                        + "E: background \n" + attr("drawable", "arvo_launcher_background"))

            with patch("sys.argv", ["verify", str(apk), "synthetic-aapt", str(tmp / "report")]), patch("subprocess.check_output", side_effect=aapt):
                runpy.run_path(str(ROOT / "scripts/verify-arvo-apk-icons.py"), run_name="__main__")
            self.assertIn("label: NEX", (tmp / "report/apk-icon-verification.txt").read_text())

    def test_accepts_nex_and_all_twenty_generated_pngs(self):
        self.verify()

    def test_rejects_stale_arvo_label(self):
        with self.assertRaisesRegex(RuntimeError, "application label"):
            self.verify(label="ARVO")

    def test_rejects_changed_packaged_pixels(self):
        with self.assertRaisesRegex(RuntimeError, "pixel mismatch"):
            self.verify(corrupt=True)


if __name__ == "__main__":
    with contextlib.redirect_stdout(io.StringIO()):
        unittest.main()
