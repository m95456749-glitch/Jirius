#!/usr/bin/env python3
"""Offline integrity tests of the actual two historical metric implementations."""
import ast
import itertools
import pathlib
import unittest
import score_normalization_audit as alternate

ROOT = pathlib.Path(__file__).resolve().parent


def load_functions(name, names):
    source = ROOT / name
    tree = ast.parse(source.read_text(encoding="utf-8"))
    functions = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in names]
    if {f.name for f in functions} != set(names):
        raise AssertionError("Expected functions were not found in " + name)
    # Load only the pure metric functions, without running the benchmark or its imports.
    module = ast.fix_missing_locations(ast.Module(
        body=[ast.Import(names=[ast.alias(name="unicodedata")]), *functions], type_ignores=[]))
    scope = {}
    exec(compile(module, str(source), "exec"), scope)
    return scope


def recursive_distance(a, b):
    if not a:
        return len(b)
    if not b:
        return len(a)
    return min(1 + recursive_distance(a[1:], b), 1 + recursive_distance(a, b[1:]),
               (a[0] != b[0]) + recursive_distance(a[1:], b[1:]))


class MetricIntegrity(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pilot = load_functions("neyshekar.py", ("words", "distance"))
        cls.analysis = load_functions("analyze_previous.py", ("normalize", "distance"))

    def test_same_normalization_for_reference_and_hypothesis(self):
        inputs = ["  كی\u200cها، يک!  ", "كِتاب ۱۲۵", "می\u200cشود API", "hello, دنیا!", "۱۲ 12"]
        self.assertEqual(self.analysis["normalize"](inputs[0]), "کی ها یک")
        for text in inputs:
            self.assertEqual(self.pilot["words"](text), self.analysis["normalize"](text).split())
        self.assertNotEqual(self.analysis["normalize"]("۱۲"), self.analysis["normalize"]("12"))

    def test_distance_matches_independent_recursive_algorithm(self):
        seqs = [tuple(s) for length in range(4) for s in itertools.product("اب", repeat=length)]
        for a in seqs:
            for b in seqs:
                expected = recursive_distance(a, b)
                self.assertEqual(self.pilot["distance"](a, b), expected)
                self.assertEqual(self.analysis["distance"](a, b), expected)

    def test_diacritic_can_inflate_historical_wer(self):
        # Historical scoring inserts a word boundary for this combining mark.
        old = alternate.counts("کتاب", "کِتاب")
        new = alternate.counts("کتاب", "کِتاب", remove_arabic_marks=True)
        self.assertEqual((old["word_errors"], old["reference_words"]), (2, 1))
        self.assertEqual((new["word_errors"], new["reference_words"]), (0, 1))
        self.assertEqual(old["char_errors"], 0)  # CER deliberately removes spaces.

    def test_audit_validates_original_and_reports_changes(self):
        payload = {"results": [{"id": 1, "mode": "fa", "strategy": "greedy",
                                "reference": "کتاب", "hypothesis": "کِتاب",
                                "errors": 2, "reference_words": 1}]}
        group = alternate.audit(payload)["greedy/fa"]
        self.assertEqual(group["historical"]["wer"], 2.0)
        self.assertEqual(group["without_arabic_marks"]["wer"], 0.0)
        self.assertEqual(group["changed_ids"], [1])
        payload["results"][0]["errors"] = 0
        with self.assertRaises(ValueError):
            alternate.audit(payload)

    def test_four_actual_greedy_fa_examples(self):
        # Original run 49059467897 job 150907361342 annotations. A reference is
        # a dataset label, not a transcript independently verified by listening.
        samples = [
            ("دیشب یکی بهم گفت سال نوت مبارک!", "دیشا بیک بیهم گو فصال نوط مواراک.", 7, 7, 9, 24),
            ("امشب معین ۶۸ ساله می‌شه.", "ام شاپ و این شاستها هستلیمیشه.", 6, 6, 12, 18),
            ("محمدرضا داوودنژاد از بازیگران جدید این سریال خواهد بود.", "مرمد رزد عوط نجارد از بازگر نجارد ده انسریر فانهد بود.", 9, 9, 20, 46),
            ("نیچه در ۱۸ سالگی به ایمان خود شک کرد.", "میچه در هیج در ساله بین مانخو چاکر.", 8, 9, 15, 28),
        ]
        norm, distance = self.analysis["normalize"], self.analysis["distance"]
        for reference, hypothesis, we, wn, ce, cn in samples:
            r, h = norm(reference), norm(hypothesis)
            self.assertEqual((distance(r.split(), h.split()), len(r.split())), (we, wn))
            self.assertEqual((distance(r.replace(" ", ""), h.replace(" ", "")), len(r.replace(" ", ""))), (ce, cn))


if __name__ == "__main__":
    unittest.main()
