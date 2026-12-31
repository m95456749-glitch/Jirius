"""Unit tests for verify_kotlin_test_coverage.py (NEX-M5-03, revised by NEX-M5-04).

They build a small fake module tree, JUnit XML and a Gradle log, then check the decision rules:
XML is the proof; missing Gradle event lines are informational only; any XML problem, excluded
method execution, stale task outcome, unreadable XML or unexpected class fails with one clear message.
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

APPROVED = "CalibTest.excludedOne,CalibTest.excludedTwo,CalibTest.excludedThree,OtherTest.excludedFour"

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

OUTCOME_XML = {
    "PASSED": "",
    "FAILED": "<failure message='x'/>",
    "ERROR": "<error message='x'/>",
    "SKIPPED": "<skipped/>",
}


def xml_for(cls, cases):
    body = [f"<testcase classname='com.jarvis.phone.{cls}' name='{name}'>{OUTCOME_XML[outcome]}</testcase>"
            for name, outcome in cases]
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

    def good_run(self):
        self.write_run({"CalibTest": [("keptA", "PASSED")], "OtherTest": [("does a thing", "PASSED")]}, [])

    def run_checker(self, json_out=None, extra=()):
        out = json_out or (self.tmp / "coverage.json")
        env = {k: v for k, v in os.environ.items() if k != "GITHUB_STEP_SUMMARY"}
        proc = subprocess.run(
            [sys.executable, str(SCRIPT), "--src-root", str(self.tmp / "src-tauri"), "--gradle-log", str(self.log),
             "--build-gradle", str(self.build_gradle), "--json-out", str(out),
             "--required", "CalibTest,OtherTest", "--approved-exclusions", APPROVED, *extra],
            capture_output=True, text=True, env=env)
        summary = json.loads(out.read_text()) if out.exists() else {"errors": [], "totals": {}}
        return proc, summary

    # 1. complete XML + empty log -> PASS
    def test_complete_xml_with_empty_log_passes(self):
        self.good_run()
        proc, summary = self.run_checker()
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertTrue(summary["passed"])
        self.assertEqual(summary["errors"], [])
        self.assertTrue(any("informational" in m for m in summary["informational"]))
        self.assertEqual(summary["excluded"], ["CalibTest.excludedOne", "CalibTest.excludedThree",
                                               "CalibTest.excludedTwo", "OtherTest.excludedFour"])

    def test_totals_are_recorded_and_not_hardcoded(self):
        self.good_run()
        proc, summary = self.run_checker()
        t = summary["totals"]
        self.assertEqual((t["declared"], t["excluded"], t["expected"], t["xml"]), (6, 4, 2, 2))
        self.assertEqual((t["passed"], t["failed"], t["skipped"]), (2, 0, 0))

    # 2. incomplete XML + complete log -> FAIL
    def test_incomplete_xml_fails_even_with_complete_log(self):
        self.write_run({"CalibTest": [("keptA", "PASSED")], "OtherTest": [("does a thing", "PASSED")]},
                       ["com.jarvis.phone.CalibTest > keptA PASSED",
                        "com.jarvis.phone.OtherTest > does a thing PASSED"])
        (self.results / "TEST-com.jarvis.phone.OtherTest.xml").write_text(xml_for("OtherTest", []))
        proc, summary = self.run_checker()
        self.assertEqual(proc.returncode, 1)
        self.assertTrue(any("OtherTest" in e and "missing from XML" in e for e in summary["errors"]))

    def test_missing_class_file_fails(self):
        self.good_run()
        (self.results / "TEST-com.jarvis.phone.OtherTest.xml").unlink()
        proc, summary = self.run_checker()
        self.assertEqual(proc.returncode, 1)
        self.assertTrue(any("OtherTest" in e and "missing from XML" in e for e in summary["errors"]))

    # 3. failure / error / unexpected skip in XML -> FAIL
    def test_failure_in_xml_fails(self):
        self.write_run({"CalibTest": [("keptA", "FAILED")], "OtherTest": [("does a thing", "PASSED")]}, [])
        proc, summary = self.run_checker()
        self.assertEqual(proc.returncode, 1)
        self.assertTrue(any("FAILED: keptA" in e for e in summary["errors"]))

    def test_error_element_in_xml_fails(self):
        self.write_run({"CalibTest": [("keptA", "ERROR")], "OtherTest": [("does a thing", "PASSED")]}, [])
        proc, summary = self.run_checker()
        self.assertEqual(proc.returncode, 1)
        self.assertTrue(any("FAILED: keptA" in e for e in summary["errors"]))

    def test_unexpected_skip_in_xml_fails(self):
        self.write_run({"CalibTest": [("keptA", "PASSED")], "OtherTest": [("does a thing", "SKIPPED")]}, [])
        proc, summary = self.run_checker()
        self.assertEqual(proc.returncode, 1)
        self.assertTrue(any("SKIPPED" in e for e in summary["errors"]))

    # 4. excluded method that runs -> FAIL
    def test_excluded_method_in_xml_fails(self):
        self.write_run({"CalibTest": [("keptA", "PASSED"), ("excludedOne", "PASSED")],
                        "OtherTest": [("does a thing", "PASSED")]}, [])
        proc, summary = self.run_checker()
        self.assertEqual(proc.returncode, 1)
        self.assertTrue(any("excluded calibration test" in e for e in summary["errors"]))

    def test_excluded_method_in_log_fails(self):
        self.write_run({"CalibTest": [("keptA", "PASSED")], "OtherTest": [("does a thing", "PASSED")]},
                       ["com.jarvis.phone.CalibTest > excludedOne PASSED"])
        proc, summary = self.run_checker()
        self.assertEqual(proc.returncode, 1)
        self.assertTrue(any("excluded calibration test" in e for e in summary["errors"]))

    def test_exclusion_list_must_match_approved_four(self):
        self.good_run()
        proc, summary = self.run_checker(extra=("--approved-exclusions", "CalibTest.keptA,OtherTest.excludedFour"))
        self.assertEqual(proc.returncode, 1)
        self.assertTrue(any("gate exclusions differ" in e for e in summary["errors"]))

    # stale task outcomes are not a fresh run
    def test_from_cache_task_fails(self):
        self.write_run({"CalibTest": [("keptA", "PASSED")], "OtherTest": [("does a thing", "PASSED")]},
                       ["> Task :tauri-plugin-phone:testDebugUnitTest FROM-CACHE"])
        proc, summary = self.run_checker()
        self.assertEqual(proc.returncode, 1)
        self.assertTrue(any("FROM-CACHE" in e for e in summary["errors"]))

    def test_up_to_date_task_fails(self):
        self.write_run({"CalibTest": [("keptA", "PASSED")], "OtherTest": [("does a thing", "PASSED")]},
                       ["> Task :tauri-plugin-phone:testDebugUnitTest UP-TO-DATE"])
        proc, summary = self.run_checker()
        self.assertEqual(proc.returncode, 1)
        self.assertTrue(any("UP-TO-DATE" in e for e in summary["errors"]))

    def test_stored_cache_entry_alone_is_not_a_stale_outcome(self):
        self.write_run({"CalibTest": [("keptA", "PASSED")], "OtherTest": [("does a thing", "PASSED")]},
                       ["Stored cache entry for task ':tauri-plugin-phone:testDebugUnitTest' with cache key abc"])
        proc, _ = self.run_checker()
        self.assertEqual(proc.returncode, 0)

    # 5. unreadable XML -> FAIL with one clear message, no traceback
    def test_corrupt_xml_fails_clearly_without_traceback(self):
        self.good_run()
        (self.results / "TEST-com.jarvis.phone.OtherTest.xml").write_text("<testsuite><testcase")
        proc, summary = self.run_checker()
        self.assertEqual(proc.returncode, 1)
        self.assertTrue(any("malformed JUnit XML" in e for e in summary["errors"]))
        self.assertNotIn("Traceback", proc.stderr)

    # unexpected XML class -> FAIL
    def test_xml_class_outside_source_fails(self):
        self.good_run()
        (self.results / "TEST-com.jarvis.phone.GhostTest.xml").write_text(xml_for("GhostTest", [("ghost", "PASSED")]))
        proc, summary = self.run_checker()
        self.assertEqual(proc.returncode, 1)
        self.assertTrue(any("GhostTest" in e for e in summary["errors"]))

    # log evidence is informational only
    def test_xml_without_gradle_event_lines_passes(self):
        self.good_run()
        proc, summary = self.run_checker()
        self.assertEqual(proc.returncode, 0)
        self.assertFalse(any("cannot prove execution" in e for e in summary["errors"]))

    def test_no_xml_at_all_fails(self):
        self.good_run()
        for f in self.results.glob("*.xml"):
            f.unlink()
        proc, summary = self.run_checker()
        self.assertEqual(proc.returncode, 1)
        self.assertTrue(any("no JUnit XML" in e for e in summary["errors"]))

    def test_json_inside_copy_directory_does_not_crash(self):
        # The workflow writes the JSON into the directory it also copies the XML into.
        self.good_run()
        out_dir = self.tmp / "junit-gate"
        proc, _ = self.run_checker(json_out=out_dir / "kotlin-coverage.json",
                                   extra=("--copy-xml-to", str(out_dir)))
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertTrue((out_dir / "kotlin-coverage.json").exists())
        self.assertEqual(len(list(out_dir.glob("TEST-*.xml"))), 2)

    def test_name_normalization_matches_backtick_method(self):
        self.good_run()
        proc, _ = self.run_checker()
        self.assertEqual(proc.returncode, 0)


if __name__ == "__main__":
    unittest.main()


class CiNoticeTest(unittest.TestCase):
    """NEX-M7-04 step 0: counts must be visible in the annotation title itself."""

    def test_title_carries_counts_and_rearm_line_is_present(self):
        import verify_kotlin_test_coverage as v
        totals = {k: 0 for k in ("declared", "excluded", "expected", "xml", "passed", "failed", "skipped", "log_passed")}
        totals.update(declared=378, excluded=4, expected=374, xml=374, passed=374, failed=0, skipped=0)
        rows = [{"class": v.WAKE_REARM_AUDIT, "xml": 5, "passed": 5, "failed": 0}]
        lines = v.ci_notice_lines(totals, rows)
        self.assertIn("::notice title=Kotlin tests declared=378 excluded=4 expected=374 xml=374 passed=374 failed=0 skipped=0::", lines[0])
        self.assertIn("rearm_passed=5 rearm_failed=0", lines[1])
        self.assertIn("tests=5 failures=0 expected=5", lines[1])

    def test_missing_rearm_class_is_reported_not_green_by_default(self):
        import verify_kotlin_test_coverage as v
        lines = v.ci_notice_lines({"declared": 0, "excluded": 0, "expected": 0, "xml": 0, "passed": 0, "failed": 0, "skipped": 0}, [])
        self.assertIn("rearm class not present in XML", lines[1])
