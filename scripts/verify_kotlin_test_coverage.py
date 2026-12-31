#!/usr/bin/env python3
"""Fail-closed JVM test coverage proof for the APK release gate (NEX-M5-03, revised by NEX-M5-04).

Primary evidence: the JUnit XML written by this run of testDebugUnitTest. It is compared with
the @Test methods read from the test sources:

- every expected method (source minus the approved calibration exclusions) must have exactly one
  XML testcase, and it must PASS;
- every approved calibration exclusion must be absent from the XML and from the gate log;
- no XML class may be outside the source test tree; every required class must be present;
- any failure, error or skip in the XML fails the check;
- the XML must be readable and well-formed, otherwise the check fails with one clear message.

Secondary, informational only: the Gradle PASSED/FAILED/SKIPPED lines in the gate log. Their absence
is reported but does not fail the check (decision NEX-M5-04). The one log condition that does fail
is evidence that the test task was not executed freshly: UP-TO-DATE, FROM-CACHE or NO-SOURCE.

Usage (from the repository root):
  verify_kotlin_test_coverage.py --src-root jarvis-studio-gui/src-tauri \\
      --gradle-log jarvis-studio-gui/src-tauri/gen/android/gradle-test.log \\
      --build-gradle jarvis-studio-gui/src-tauri/tauri-plugin-phone/android/build.gradle.kts \\
      --json-out "$RUNNER_TEMP/kotlin-coverage.json" --copy-xml-to "$RUNNER_TEMP/junit-gate"
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

# Classes the brief names explicitly. Every other class with @Test methods is also required.
MUST_APPEAR = [
    "NativeFollowUpContractTest",
    "NativeStartupOwnershipTest",
    "WakeTurnContractTest",
    "NativeFollowUpLifecycleTest",
    "NativeCalibrationMatrixTest",
    "WakeAudioRearmAuditTest",
    "OperatorCoreTest",
]
WAKE_REARM_AUDIT = "WakeAudioRearmAuditTest"
WAKE_REARM_AUDIT_EXPECTED = 5

# The four calibration characterization tests approved to stay out of the gate (handoff 5.8).
# build.gradle.kts must list exactly this set. Changing it needs a production calibration decision.
APPROVED_EXCLUSIONS = {
    ("NativeCalibrationMatrixTest", "continuousSpeechFromFirstSampleIsClipped"),
    ("NativeCalibrationMatrixTest", "continuousSpeechWithOneQuietGapIsClipped"),
    ("NativeCalibrationMatrixTest", "continuousSpeechWithTwoQuietGapsIsClipped"),
    ("NativeFollowUpLifecycleTest", "followUpSpeechAfterTtsEndIsClippedWithOnsetAt0_100_500ms"),
}

TEST_ANNOTATION = re.compile(r"^\s*@Test\b")
KOTLIN_FUN = re.compile(r"\bfun\s+`?([^`(]+?)`?\s*\(")
JAVA_VOID = re.compile(r"\bvoid\s+([A-Za-z_]\w*)\s*\(")
LOG_EVENT = re.compile(r"^\s*([\w.$]+) > (.+?) (PASSED|FAILED|SKIPPED)\s*$")
STALE_TASK = re.compile(r"testDebugUnitTest\s+(UP-TO-DATE|FROM-CACHE|NO-SOURCE)")
EXCLUDED_ENTRY = re.compile(r'"com\.jarvis\.phone\.(\w+)\.(\w+)"')


def norm(name: str) -> str:
    """Compare method names loosely: Gradle prints 'foo bar()' or 'foo_bar' variants."""
    return re.sub(r"[^0-9a-z]", "", name.lower().removesuffix("()"))


def strip_comment(line: str) -> str:
    return line.split("//", 1)[0]


def fail(message: str) -> None:
    """One clear error line and exit 1; never a traceback."""
    print("::error title=Kotlin test coverage::" + message.replace("%", "%25").replace("\n", "%0A"))
    raise SystemExit(1)


def source_tests(src_root: Path) -> dict[str, dict]:
    """Map simple class name -> {'file', 'methods': [names]} for every @Test in the test tree."""
    classes: dict[str, dict] = {}
    test_root = src_root / "tauri-plugin-phone" / "android" / "src" / "test"
    if not test_root.is_dir():
        fail(f"test source root not found: {test_root}")
    for path in sorted(list(test_root.rglob("*.kt")) + list(test_root.rglob("*.java"))):
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        methods: list[str] = []
        for i, raw in enumerate(lines):
            if not TEST_ANNOTATION.match(strip_comment(raw)):
                continue
            # The method declaration is the same line or the next few lines (annotations, modifiers).
            for follow in [raw] + lines[i + 1: i + 6]:
                match = KOTLIN_FUN.search(follow) or JAVA_VOID.search(follow)
                if match:
                    methods.append(match.group(1).strip())
                    break
            else:
                fail(f"cannot find the method name after @Test in {path}:{i + 1}")
        if methods:
            classes[path.stem] = {"file": str(path), "methods": methods}
    if not classes:
        fail(f"no @Test methods found under {test_root}")
    return classes


def excluded_methods(build_gradle: Path) -> set[tuple[str, str]]:
    if not build_gradle.is_file():
        fail(f"build.gradle.kts not found: {build_gradle}")
    text = build_gradle.read_text(encoding="utf-8")
    block = re.search(r"knownCalibrationCharacterizationTests\s*=\s*listOf\((.*?)\)\s*\n", text, re.S)
    if not block:
        fail("knownCalibrationCharacterizationTests list not found in build.gradle.kts")
    return {(cls, meth) for cls, meth in EXCLUDED_ENTRY.findall(block.group(1))}


def xml_results(src_root: Path, problems: list[str]) -> tuple[list[Path], dict[str, list[dict]]]:
    reports = sorted(src_root.glob("**/build/test-results/testDebugUnitTest/*.xml"))
    results: dict[str, list[dict]] = {}
    for report in reports:
        try:
            cases = list(ET.parse(report).getroot().iter("testcase"))
        except (ET.ParseError, OSError) as error:
            problems.append(f"unreadable or malformed JUnit XML {report.name}: {error}")
            continue
        for case in cases:
            cls = case.get("classname", "").rsplit(".", 1)[-1]
            outcome = "PASSED"
            if case.find("failure") is not None or case.find("error") is not None:
                outcome = "FAILED"
            elif case.find("skipped") is not None:
                outcome = "SKIPPED"
            results.setdefault(cls, []).append({"name": case.get("name", ""), "outcome": outcome,
                                                "report": report.name})
    return reports, results


def log_events(gradle_log: Path) -> dict[tuple[str, str], list[str]]:
    events: dict[tuple[str, str], list[str]] = {}
    for line in gradle_log.read_text(encoding="utf-8", errors="replace").splitlines():
        match = LOG_EVENT.match(line)
        if match:
            cls = match.group(1).rsplit(".", 1)[-1]
            events.setdefault((cls, norm(match.group(2))), []).append(match.group(3))
    return events


def diagnose_log(gradle_log: Path) -> str:
    """Counts and Gradle lifecycle lines only. Never prints test stdout or transcripts."""
    lines = gradle_log.read_text(encoding="utf-8", errors="replace").splitlines()
    lifecycle = [l.strip()[:120] for l in lines if re.search(r"BUILD |tests completed|testDebugUnitTest|Task :tauri-plugin-phone", l)]
    passed_like = [re.sub(r"\x1b\[[0-9;]*m", "", l) for l in lines if "PASSED" in l or "FAILED" in l]
    shapes = [re.sub(r"[A-Za-z_]\w*", "w", l.strip())[:100] for l in passed_like[:2]]
    return (f"lines={len(lines)} gt_sep={sum(' > ' in l for l in lines)} "
            f"passed_or_failed_substr={len(passed_like)} lifecycle={lifecycle[-4:]} shapes={shapes}")


def parse_exclusions(text: str) -> set[tuple[str, str]]:
    pairs = set()
    for item in text.split(","):
        if item.strip():
            cls, meth = item.strip().split(".", 1)
            pairs.add((cls, meth))
    return pairs


def ci_notice_lines(totals: dict, rows: list) -> list[str]:
    """Readable CI annotations (NEX-M7-04 step 0). The title carries the counts so the numbers are visible
    without downloading the artifact. Presentation only; the fail-closed checks are unchanged."""
    title = " ".join(f"{k}={totals[k]}" for k in ("declared", "excluded", "expected", "xml", "passed", "failed", "skipped"))
    lines = [f"::notice title=Kotlin tests {title}::" + " ".join(f"{k}={v}" for k, v in totals.items())]
    rearm = [r for r in rows if r["class"] == WAKE_REARM_AUDIT]
    if rearm:
        r = rearm[0]
        lines.append(f"::notice title=WakeAudioRearmAuditTest tests={r['xml']} failures={r['failed']} expected={WAKE_REARM_AUDIT_EXPECTED}::"
                     f"rearm_xml={r['xml']} rearm_passed={r['passed']} rearm_failed={r['failed']}")
    else:
        lines.append("::notice title=WakeAudioRearmAuditTest tests=0 failures=0::rearm class not present in XML")
    return lines


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--src-root", required=True, type=Path)
    parser.add_argument("--gradle-log", required=True, type=Path)
    parser.add_argument("--build-gradle", required=True, type=Path)
    parser.add_argument("--json-out", required=True, type=Path)
    parser.add_argument("--copy-xml-to", type=Path)
    parser.add_argument("--required", help="comma list overriding the default MUST_APPEAR classes (tests only)")
    parser.add_argument("--approved-exclusions", help="Class.method list overriding APPROVED_EXCLUSIONS (tests only)")
    args = parser.parse_args()
    required = [c for c in args.required.split(",") if c] if args.required else MUST_APPEAR
    approved = parse_exclusions(args.approved_exclusions) if args.approved_exclusions else APPROVED_EXCLUSIONS

    errors: list[str] = []
    info: list[str] = []
    expected = source_tests(args.src_root)
    excluded = excluded_methods(args.build_gradle)
    if excluded != approved:
        errors.append(f"gate exclusions differ from the approved four: extra={sorted(excluded - approved)} "
                      f"missing={sorted(approved - excluded)}")
    reports, xml = xml_results(args.src_root, errors)

    if not args.gradle_log.is_file():
        errors.append(f"gate log missing: {args.gradle_log}")
        events: dict[tuple[str, str], list[str]] = {}
    else:
        text = args.gradle_log.read_text(encoding="utf-8", errors="replace")
        if STALE_TASK.search(text):
            errors.append("testDebugUnitTest was UP-TO-DATE, FROM-CACHE or NO-SOURCE: the gate must execute the tests fresh")
        events = log_events(args.gradle_log)
        if not events:
            info.append("gate log has no Gradle PASSED/FAILED/SKIPPED lines (informational; XML is the proof): "
                        + diagnose_log(args.gradle_log))
    if not reports:
        errors.append("no JUnit XML produced by testDebugUnitTest (no evidence)")

    rows = []
    for cls in sorted(expected):
        info_src = expected[cls]
        ex = {m for c, m in excluded if c == cls}
        want = [m for m in info_src["methods"] if m not in ex]
        got = xml.get(cls, [])
        got_norm = sorted(norm(r["name"]) for r in got)
        want_norm = sorted(norm(m) for m in want)
        row = {"class": cls, "declared": len(info_src["methods"]), "excluded": len(ex),
               "expected": len(want), "xml": len(got), "passed": 0, "failed": 0, "skipped": 0,
               "log_passed": 0, "problems": []}
        if got_norm != want_norm:
            missing = sorted(set(want_norm) - set(got_norm))
            extra = sorted(set(got_norm) - set(want_norm))
            if missing:
                row["problems"].append(f"missing from XML: {missing}")
            if extra:
                row["problems"].append(f"unexpected in XML: {extra}")
        for r in got:
            key = r["outcome"].lower()
            row[key] = row.get(key, 0) + 1
            if r["outcome"] != "PASSED":
                row["problems"].append(f"{r['outcome']}: {r['name']}")
        for m in want:
            if events.get((cls, norm(m))) == ["PASSED"]:
                row["log_passed"] += 1
        for m in ex:
            if events.get((cls, norm(m))) or any(norm(r["name"]) == norm(m) for r in got):
                row["problems"].append(f"excluded calibration test '{m}' executed in the gate")
        if cls == WAKE_REARM_AUDIT and len(got) != WAKE_REARM_AUDIT_EXPECTED:
            row["problems"].append(f"rearm audit ran {len(got)}, expected {WAKE_REARM_AUDIT_EXPECTED}")
        if cls in required and not got:
            row["problems"].append("required class has no XML result")
        rows.append(row)
        for problem in row["problems"]:
            errors.append(f"{cls}: {problem}")

    for cls in required:
        if cls not in expected:
            errors.append(f"required class {cls} not found in test sources")
    orphan_xml = sorted(set(xml) - set(expected))
    for cls in orphan_xml:
        errors.append(f"XML class {cls} has no @Test methods in the test sources")

    totals = {key: sum(r[key] for r in rows) for key in
              ("declared", "excluded", "expected", "xml", "passed", "failed", "skipped", "log_passed")}
    totals["xml_reports"] = len(reports)
    totals["gate_log_events"] = sum(len(v) for v in events.values())
    totals["unexpected_xml_classes"] = len(orphan_xml)
    for line in ci_notice_lines(totals, rows):
        print(line)
    for message in info:
        print("::notice title=Kotlin coverage (informational)::" + message.replace("\n", " "))

    summary = {
        "xml_reports": [str(p.relative_to(args.src_root)) for p in reports],
        "totals": totals,
        "classes": rows,
        "excluded": sorted(f"{c}.{m}" for c, m in excluded),
        "orphan_xml_classes": orphan_xml,
        "informational": info,
        "errors": errors,
        "passed": not errors,
    }
    args.json_out.parent.mkdir(parents=True, exist_ok=True)
    args.json_out.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    if args.copy_xml_to:
        args.copy_xml_to.mkdir(parents=True, exist_ok=True)
        for report in reports:
            shutil.copy2(report, args.copy_xml_to / report.name)  # class names are unique
        # The JSON is already written to json_out; do not copy it onto itself (SameFileError).

    lines = ["### Kotlin JVM test coverage (gate, before visibility)", "",
             " | ".join(f"{k}: {v}" for k, v in totals.items()), "",
             "| Class | Declared | Excluded | Expected | XML | Passed | Failed | Skipped | Status |",
             "|---|---:|---:|---:|---:|---:|---:|---:|---|"]
    for row in rows:
        status = "OK" if not row["problems"] else "FAIL"
        lines.append(f"| `{row['class']}` | {row['declared']} | {row['excluded']} | {row['expected']} | "
                     f"{row['xml']} | {row['passed']} | {row['failed']} | {row['skipped']} | {status} |")
    if orphan_xml:
        lines += ["", f"XML classes with no source @Test (error): {', '.join(orphan_xml)}"]
    lines += ["", f"Result: {'PASSED' if not errors else 'FAILED'} ({len(errors)} problem(s))"]
    text = "\n".join(lines) + "\n"
    print(text)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as fh:
            fh.write(text)
    for error in errors:
        print("::error title=Kotlin test coverage::" + error.replace("%", "%25").replace("\n", "%0A"))
    return 0 if not errors else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception as error:  # never let an unexpected crash look like a silent exit code
        print(f"::error title=Kotlin test coverage checker error::{type(error).__name__}: {error}")
        sys.exit(1)
