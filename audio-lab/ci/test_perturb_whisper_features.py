import unittest
import numpy as np
from perturb_whisper_features import variant


class PerturbationTests(unittest.TestCase):
    def test_one_float32_step_and_input_unchanged(self):
        x = np.full((1, 80, 3000), 0.75, dtype=np.float32)
        before = x.copy()
        up = variant(x, 'up')
        down = variant(x, 'down')
        self.assertTrue((up > x).all())
        self.assertTrue((down < x).all())
        np.testing.assert_array_equal(np.nextafter(x, np.float32(np.inf)), up)
        np.testing.assert_array_equal(np.nextafter(x, np.float32(-np.inf)), down)
        np.testing.assert_array_equal(x, before)

    def test_reject_invalid(self):
        with self.assertRaises(ValueError):
            variant(np.zeros((2,), dtype=np.float32), 'up')
        bad = np.zeros((1, 80, 3000), dtype=np.float32)
        bad[0, 0, 0] = np.nan
        with self.assertRaises(ValueError):
            variant(bad, 'up')
        with self.assertRaises(ValueError):
            variant(np.zeros_like(bad), 'other')


if __name__ == '__main__':
    unittest.main()
