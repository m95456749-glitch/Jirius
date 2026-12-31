"""Unit tests for verify_kotlin_test_coverage.py (NEX-M5-03).

They build a small fake module tree, an XML report and a Gradle event log, then check that
the checker passes only when every expected method ran exactly once and nothing else happened.
"""
import json
import os
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("verify_kotlin_test_coverage.py")

BUILD_GRADLE = textwrap.dedent('''\
    val knownCalibrationCharacterizationTests = listOf(
        "com.jarvis.phone.CalibTest.excludedOne",
        "com.jarvis.phone.CalibTest.excludedTwo",
        "com.jarvis.phone.CalibTest.excludedThree",
        "com.jarvis.phone.OtherTest.excludedFour",
    )
''')

KOTLIN_SOURCE = textwrap.dedent('''\
    package com.jarvis.phone
    class CalibTest {
        @Test
        fun excludedOne() {}
        @Test fun excludedTwo() {}
        @Test fun excludedThree() {}
        @Test fun keptA() {}
    }
''')

OTHER_SOURCE = textwrap.dedent('''\
    package com.jarvis.phone
    class OtherTest {
        @Test
        fun `does a thing`() {}
        @Test fun excludedFour() {}
    }
''')


def xml_for(cls, cases):
    body = []
    for name, outcome in cases:
        inner = {"PASSED": "", "FAILED": "<failure message='x'/>", "SKIPPED": "<skipped/>"}[outcome]
        body.append(f"<testcase classname='com.jarvis.phone.{cls}' name='{name}'>{inner}</testcase>")
    return (f"<?xml version='1.0'?><testsuite name='com.jarvis.phone.{cls}' tests='{len(cases)}'>"
            + "".join(body) + "</testsuite>")


class CoverageTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        src = self.tmp / "src-tauri" / "tauri-plugin-phone" / "android" / "src" / "test" / "java" / "com" / "jarvis" / "phone"
        src.mkdir(parents=True)
        (src / "CalibTest.kt").write_text(KOTLIN_SOURCE)
        (src / "OtherTest.kt").write_text(OTHER_SOURCE)
        self.build_gradle = self.tmp / "build.gradle.kts"
        self.build_gradle.write_text(BUILD_GRADLE)
        self.results = self.tmp / "src-tauri" / "tauri-plugin-phone" / "android" / "build" / "test-results" / "testDebugUnitTest"
        self.results.mkdir(parents=True)
        self.log = self.tmp / "gradle-test.log"

    def write_run(self, xml_cases, log_lines):
        (self.results / "TEST-com.jarvis.phone.CalibTest.xml").write_text(xml_for("CalibTest", xml_cases.get("CalibTest", [])))
        (self.results / "TEST-com.jarvis.phone.OtherTest.xml").write_text(xml_for("OtherTest", xml_cases.get("OtherTest", [])))
        self.log.write_text("\n".join(log_lines) + "\n")

    def run_checker(self):
        out = self.tmp / "coverage.json"
        env = dict(os.environ)
        env.pop("GITHUB_STEP_SUMMARY", None)
        proc = subprocess.run(
            [sys.executable, str(SCRIPT), "--src-root", str(self.tmp / "src-tauri"), "--gradle-log", str(self.log),
             "--build-gradle", str(self.build_gradle), "--json-out", str(out),
             "--required", "CalibTest,OtherTest"],
            capture_output=True, text=True, env=env)
        if not out.exists():
            raise AssertionError(f"checker wrote no JSON; stderr:\n{proc.stderr}\n{proc.stdout}")
        return proc.returncode, json.loads(out.read_text())

    def good_run(self):
        self.write_run(
            {"CalibTest": [("keptA", "PASSED")], "OtherTest": [("does a thing", "PASSED")]},
            ["com.jarvis.phone.CalibTest > keptA PASSED",
             "com.jarvis.phone.OtherTest > does a thing PASSED"],
        )

    def test_complete_run_passes_and_excluded_method_is_not_required(self):
        self.good_run()
        rc, summary = self.run_checker()
        self.assertEqual(rc, 0, summary["errors"])
        self.assertTrue(summary["passed"])
        self.assertEqual(summary["excluded"], ["CalibTest.excludedOne", "CalibTest.excludedThree",
                                               "CalibTest.excludedTwo", "OtherTest.excludedFour"])

    def test_missing_class_in_xml_fails(self):
        self.good_run()
        (self.results / "TEST-com.jarvis.phone.OtherTest.xml").unlink()
        rc, summary = self.run_checker()
        self.assertEqual(rc, 1)
        self.assertTrue(any("OtherTest" in e and "missing from XML" in e for e in summary["errors"]))

    def test_skipped_test_fails_even_if_gradle_passed(self):
        self.write_run({"CalibTest": [("keptA", "PASSED")], "OtherTest": [("does a thing", "SKIPPED")]},
                       ["com.jarvis.phone.CalibTest > keptA PASSED"])
        rc, summary = self.run_checker()
        self.assertEqual(rc, 1)
        self.assertTrue(any("SKIPPED" in e for e in summary["errors"]))

    def test_excluded_method_that_runs_fails(self):
        self.write_run({"CalibTest": [("keptA", "PASSED"), ("excludedOne", "PASSED")],
                        "OtherTest": [("does a thing", "PASSED")]},
                       ["com.jarvis.phone.CalibTest > keptA PASSED",
                        "com.jarvis.phone.CalibTest > excludedOne PASSED",
                        "com.jarvis.phone.OtherTest > does a thing PASSED"])
        rc, summary = self.run_checker()
        self.assertEqual(rc, 1)
        self.assertTrue(any("excluded calibration test" in e for e in summary["errors"]))

    def test_xml_without_gradle_event_lines_is_not_proof(self):
        self.write_run({"CalibTest": [("keptA", "PASSED")], "OtherTest": [("does a thing", "PASSED")]}, [])
        rc, summary = self.run_checker()
        self.assertEqual(rc, 1)
        self.assertTrue(any("cannot prove execution" in e for e in summary["errors"]))

    def test_json_inside_copy_directory_does_not_crash(self):
        # The workflow writes the JSON into the directory it also copies the XML into.
        self.good_run()
        out_dir = self.tmp / "junit-gate"
        proc = subprocess.run(
            [sys.executable, str(SCRIPT), "--src-root", str(self.tmp / "src-tauri"), "--gradle-log", str(self.log),
             "--build-gradle", str(self.build_gradle), "--json-out", str(out_dir / "kotlin-coverage.json"),
             "--copy-xml-to", str(out_dir), "--required", "CalibTest,OtherTest"],
            capture_output=True, text=True, env={k: v for k, v in os.environ.items() if k != "GITHUB_STEP_SUMMARY"})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertTrue((out_dir / "kotlin-coverage.json").exists())
        self.assertEqual(len(list(out_dir.glob("TEST-*.xml"))), 2)

    def test_name_normalization_matches_backtick_method(self):
        self.good_run()
        rc, _ = self.run_checker()
        self.assertEqual(rc, 0)


if __name__ == "__main__":
    unittest.main()
