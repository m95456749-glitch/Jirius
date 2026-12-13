import unittest

try:
    from audit_host_scores import audit
except ModuleNotFoundError as exc:
    if exc.name != 'rapidfuzz':
        raise
    audit = None


@unittest.skipIf(audit is None, 'rapidfuzz is required for independent audit')
class AuditTests(unittest.TestCase):
    def test_insertions_and_unicode_normalization(self):
        result = audit({'results': [{'reference': 'كتاب خوب', 'hypothesis': 'کتاب خوب خوب'}]})
        self.assertEqual(result['mismatches'], 0)
        self.assertEqual(result['word_errors'], 1)
        self.assertEqual(result['reference_words'], 2)
        self.assertEqual(result['char_errors'], 3)
        self.assertEqual(result['reference_chars'], 7)

    def test_empty_report_or_reference_is_rejected(self):
        with self.assertRaises(ValueError):
            audit({'results': []})
        with self.assertRaises(ValueError):
            audit({'results': [{'reference': '  ', 'hypothesis': 'word'}]})


if __name__ == '__main__':
    unittest.main()
