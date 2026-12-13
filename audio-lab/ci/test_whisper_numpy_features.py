import unittest
import numpy as np
from whisper_numpy_features import log_mel


class FeatureTest(unittest.TestCase):
    def test_silence_shape_and_value(self):
        x = log_mel(np.zeros(1600, dtype=np.float32))
        self.assertEqual(x.shape, (80, 3000))
        self.assertTrue(np.isfinite(x).all())
        np.testing.assert_allclose(x, -1.5, rtol=0, atol=1e-6)

    def test_invalid(self):
        for bad in (np.array([]), np.zeros((2, 2)), np.array([np.nan])):
            with self.assertRaises(ValueError):
                log_mel(bad)

    def test_deterministic_and_truncation(self):
        x = np.zeros(480001, dtype=np.float32)
        x[100] = 0.5
        x[-1] = 1
        np.testing.assert_array_equal(log_mel(x), log_mel(x[:-1]))


if __name__ == '__main__':
    unittest.main()
