#!/usr/bin/env python3
"""Fail-closed JVM test coverage proof for the APK release gate (NEX-M5-03).

The gate's exit code only says Gradle did not fail. This script proves which test
methods were actually executed by comparing three sources:

1. the expected method list, read from the test sources (every @Test method);
2. the JUnit XML reports produced by the gate's testDebugUnitTest run;
3. the Gradle test event lines in the gate's own log (testLogging PASSED/FAILED/SKIPPED).

Only the methods listed in build.gradle.kts as known calibration characterization tests
may be absent from the gate. Any other missing method, any failure, error or skip, any
excluded method that ran, or missing evidence fails the check. Nothing is ignored.

Usage (from the repository root):
  verify_kotlin_test_coverage.py --src-root jarvis-studio-gui/src-tauri \
      --gradle-log jarvis-studio-gui/src-tauri/gen/android/gradle-test.log \
      --build-gradle jarvis-studio-gui/src-tauri/tauri-plugin-phone/android/build.gradle.kts \
      --json-out "$RUNNER_TEMP/kotlin-coverage.json" --copy-xml-to "$RUNNER_TEMP/junit-gate"
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
from pathlib import Path
import xml.etree.ElementTree as ET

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

TEST_ANNOTATION = re.compile(r"^\s*@Test\b")
KOTLIN_FUN = re.compile(r"\bfun\s+`?([^`(]+?)`?\s*\(")
JAVA_VOID = re.compile(r"\bvoid\s+([A-Za-z_]\w*)\s*\(")
LOG_EVENT = re.compile(r"^\s*([\w.$]+) > (.+?) (PASSED|FAILED|SKIPPED)\s*$")
EXCLUDED_ENTRY = re.compile(r'"com\.jarvis\.phone\.(\w+)\.(\w+)"')


def norm(name: str) -> str:
    """Compare method names loosely: Gradle prints 'foo bar()' or 'foo_bar' variants."""
    return re.sub(r"[^0-9a-z]", "", name.lower().removesuffix("()"))


def strip_comment(line: str) -> str:
    return line.split("//", 1)[0]


def source_tests(src_root: Path) -> dict[str, dict]:
    """Map simple class name -> {'file', 'methods': [names]} for every @Test in the test tree."""
    classes: dict[str, dict] = {}
    test_root = src_root / "tauri-plugin-phone" / "android" / "src" / "test"
    for path in sorted(list(test_root.rglob("*.kt")) + list(test_root.rglob("*.java"))):
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        methods: list[str] = []
        for i, raw in enumerate(lines):
            if not TEST_ANNOTATION.match(strip_comment(raw)):
                continue
            # The method declaration is the next line that declares a fun/void.
            # Same line (`@Test fun x()`) or the next few lines (annotations, modifiers).
            for follow in [raw] + lines[i + 1 : i + 6]:
                match = KOTLIN_FUN.search(follow) or JAVA_VOID.search(follow)
                if match:
                    methods.append(match.group(1).strip())
                    break
            else:
                raise SystemExit(f"::error::cannot find the method name after @Test in {path}:{i + 1}")
        if methods:
            classes[path.stem] = {"file": str(path), "methods": methods}
    return classes


def excluded_methods(build_gradle: Path) -> set[tuple[str, str]]:
    text = build_gradle.read_text(encoding="utf-8")
    block = re.search(r"knownCalibrationCharacterizationTests\s*=\s*listOf\((.*?)\)\s*\n", text, re.S)
    if not block:
        raise SystemExit("::error::knownCalibrationCharacterizationTests list not found in build.gradle.kts")
    entries = {(cls, meth) for cls, meth in EXCLUDED_ENTRY.findall(block.group(1))}
    if len(entries) != 4:
        raise SystemExit(f"::error::expected exactly 4 known calibration exclusions, found {len(entries)}")
    return entries


def xml_results(src_root: Path, problems: list[str]) -> tuple[list[Path], dict[str, list[dict]]]:
    reports = sorted(src_root.glob("**/build/test-results/testDebugUnitTest/*.xml"))
    results: dict[str, list[dict]] = {}
    for report in reports:
        try:
            cases = list(ET.parse(report).getroot().iter("testcase"))
        except ET.ParseError as error:
            problems.append(f"unreadable JUnit XML {report.name}: {error}")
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


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--src-root", required=True, type=Path)
    parser.add_argument("--gradle-log", required=True, type=Path)
    parser.add_argument("--build-gradle", required=True, type=Path)
    parser.add_argument("--json-out", required=True, type=Path)
    parser.add_argument("--copy-xml-to", type=Path)
    parser.add_argument("--required", help="comma list overriding the default MUST_APPEAR classes (tests only)")
    args = parser.parse_args()
    required = [c for c in args.required.split(",") if c] if args.required else MUST_APPEAR

    errors: list[str] = []
    expected = source_tests(args.src_root)
    excluded = excluded_methods(args.build_gradle)
    reports, xml = xml_results(args.src_root, errors)
    events = log_events(args.gradle_log) if args.gradle_log.exists() else {}

    if not reports:
        errors.append("no JUnit XML produced by testDebugUnitTest (no evidence)")
    if not args.gradle_log.exists():
        errors.append(f"gate log missing: {args.gradle_log}")
    elif not events:
        errors.append("gate log has no Gradle test event lines (PASSED/FAILED/SKIPPED): cannot prove execution")
        print("::notice title=Gate log diagnostics::" + diagnose_log(args.gradle_log))

    rows = []
    log_only_missing: list[str] = []
    for cls in sorted(expected):
        info = expected[cls]
        ex = {m for c, m in excluded if c == cls}
        want = [m for m in info["methods"] if m not in ex]
        got = xml.get(cls, [])
        got_norm = sorted(norm(r["name"]) for r in got)
        want_norm = sorted(norm(m) for m in want)
        row = {"class": cls, "declared": len(info["methods"]), "excluded": len(ex),
               "expected": len(want), "xml": len(got), "log_passed": 0, "problems": []}
        if got_norm != want_norm:
            missing = sorted(set(want_norm) - set(got_norm))
            extra = sorted(set(got_norm) - set(want_norm))
            if missing:
                row["problems"].append(f"missing from XML: {missing}")
            if extra:
                row["problems"].append(f"unexpected in XML: {extra}")
        for r in got:
            if r["outcome"] != "PASSED":
                row["problems"].append(f"{r['outcome']}: {r['name']}")
        for m in want:
            statuses = events.get((cls, norm(m)), [])
            if statuses == ["PASSED"]:
                row["log_passed"] += 1
            else:
                log_only_missing.append(f"{cls}.{m}")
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

    # One aggregated line so GitHub's per-step error cap cannot hide XML-level findings above.
    if log_only_missing:
        errors.append(f"{len(log_only_missing)} methods have no exactly-one PASSED line in the gate log "
                      f"(first: {log_only_missing[0]})")
    xml_problems = sum(len(r["problems"]) for r in rows)
    print(f"::notice title=Kotlin coverage counts::classes={len(rows)} expected_methods={sum(r['expected'] for r in rows)} "
          f"xml_testcases={sum(r['xml'] for r in rows)} xml_problem_rows={xml_problems} "
          f"log_only_missing={len(log_only_missing)} xml_reports={len(reports)}")

    for cls in required:
        if cls not in expected:
            errors.append(f"required class {cls} not found in test sources")

    orphan_xml = sorted(set(xml) - set(expected))
    summary = {
        "xml_reports": [str(p.relative_to(args.src_root)) for p in reports],
        "xml_report_count": len(reports),
        "xml_testcases": sum(len(v) for v in xml.values()),
        "log_events": sum(len(v) for v in events.values()),
        "classes": rows,
        "excluded": sorted(f"{c}.{m}" for c, m in excluded),
        "orphan_xml_classes": orphan_xml,
        "errors": errors,
        "passed": not errors,
    }
    args.json_out.parent.mkdir(parents=True, exist_ok=True)
    args.json_out.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    if args.copy_xml_to:
        args.copy_xml_to.mkdir(parents=True, exist_ok=True)
        for report in reports:
            shutil.copy2(report, args.copy_xml_to / report.name)  # class names are unique
        # The JSON is already written to json_out; copying it onto itself raises SameFileError
        # when json_out lives in copy_xml_to (the workflow does exactly that).

    lines = ["### Kotlin JVM test coverage (gate, before visibility)", "",
             f"XML reports: {len(reports)} | testcases: {summary['xml_testcases']} | gate events: {summary['log_events']}",
             "", "| Class | Declared | Excluded | Expected | XML | Log PASSED | Status |",
             "|---|---:|---:|---:|---:|---:|---|"]
    for row in rows:
        status = "OK" if not row["problems"] else "FAIL"
        lines.append(f"| `{row['class']}` | {row['declared']} | {row['excluded']} | {row['expected']} | "
                     f"{row['xml']} | {row['log_passed']} | {status} |")
    if orphan_xml:
        lines += ["", f"XML classes with no source @Test (info): {', '.join(orphan_xml)}"]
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
    except Exception as error:  # a crash must never look like a silent exit code
        print(f"::error title=Kotlin test coverage checker crashed::{type(error).__name__}: {error}")
        raise
