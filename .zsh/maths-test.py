"""Run with python3 .zsh/maths-test.py (requires zsh)."""

from pathlib import Path
import math
import statistics
import subprocess
import unittest


ROOT = Path(__file__).resolve().parents[1]


class Maths(unittest.TestCase):
    def evaluate(self, expression):
        return subprocess.run(
            ["zsh", "-f", "-c", 'source .zsh/maths.zsh; printf "%.17g\\n" "$(( $1 ))"',
             "test", expression], cwd=ROOT, capture_output=True, text=True)

    def test_statistics(self):
        for values in ([1, 2, 3, 4], [-5, -2, -3], [0, 0, 0], [2.5, -1.5, 0, 4.5],
                       [1e12 + 1, 1e12 + 2, 1e12 + 3, 1e12 + 4], [7]):
            expected = {
                "sum": sum(values), "prod": math.prod(values),
                "min": min(values), "max": max(values), "mean": statistics.mean(values),
                "varp": statistics.pvariance(values), "stdevp": statistics.pstdev(values),
            }
            if len(values) > 1:
                expected.update(var=statistics.variance(values), stdev=statistics.stdev(values))
            for name, value in expected.items():
                with self.subTest(values=values, function=name):
                    result = self.evaluate(f"{name}({','.join(map(str, values))})")
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertTrue(math.isclose(float(result.stdout), value,
                                                rel_tol=1e-12, abs_tol=1e-12), result.stdout)

    def test_mode(self):
        for args, expected in [("3,1,3,2", 3), ("2,1,2,1", 1), ("3,2,1", 1),
                               ("-2,-1,-2", -2), ("1,1.0,2,2,1e0", 1), ("0", 0),
                               ("0.25,0.5,0.25", 0.25)]:
            with self.subTest(args=args):
                result = self.evaluate(f"mode({args})")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(float(result.stdout), expected)

    def test_arity(self):
        for expression in ("sum()", "prod()", "min()", "max()", "mode()", "var()",
                           "var(1)", "stdev(1)", "varp()", "stdevp()",
                           "percentile_rank()", "percentile_rank(95)"):
            with self.subTest(expression=expression):
                self.assertNotEqual(self.evaluate(expression).returncode, 0)

    def test_percentile_rank(self):
        for args, expected in [("95,10,20,30,100", 100), ("100,4,1,3,2", 4),
                               ("0.01,4,1,3,2", 1), ("25,4,1,3,2", 1),
                               ("25.01,4,1,3,2", 2), ("50,4,1,3,2", 2),
                               ("50,3,1,1,2", 1), ("95,7", 7),
                               ("50,-1.25,-3.5", -3.5), ("50,-1,0,0,1", 0)]:
            with self.subTest(args=args):
                result = self.evaluate(f"percentile_rank({args})")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(float(result.stdout), expected)
        # Exact rank boundaries must not round up to the following observation.
        values = ','.join(map(str, range(1, 101)))
        for p in (7, 14, 28, 56, 99, 100):
            with self.subTest(p=p):
                result = self.evaluate(f"percentile_rank({p},{values})")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(float(result.stdout), p)

    def test_percentile_rank_invalid_input(self):
        # Check the shell helper's validation directly, as functions -M uses the last
        # arithmetic value as its result rather than propagating shell exit status.
        for args in ("0 1 2", "-1 1 2", "100.01 1 2", "95"):
            with self.subTest(args=args):
                result = subprocess.run(
                    ["zsh", "-f", "-c", 'source .zsh/maths.zsh; percentile_rank "$@"',
                     "test", *args.split()], cwd=ROOT, capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("percentile_rank:", result.stderr)

    def test_composition_and_existing_helpers(self):
        for expression, expected in [("sum(mean(1,2),prod(2,3),max(4,5))", 12.5),
                                     ("median(4,1,3,2)", 2.5), ("p99(1,2,3,4)", 3.97),
                                     ("q1(1,2,3,4)", 1.75)]:
            with self.subTest(expression=expression):
                result = self.evaluate(expression)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertAlmostEqual(float(result.stdout), expected)


if __name__ == "__main__":
    unittest.main()
