"""Run with python3 .zsh/fd/fd-invert-test.py (requires fd and zsh)."""

import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]


class InverseMatching(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        (self.home / ".zsh").symlink_to(ROOT / ".zsh")
        self.work = self.home / "work"
        self.work.mkdir()
        self.env = dict(os.environ, HOME=str(self.home), LC_ALL="en_US.UTF-8")
        source = "\n".join((ROOT / path).read_text()
            for path in (".zsh/filesystem.zsh", ".zsh/text-processing/loops.zsh"))
        self.functions = "\n".join(
            re.search(r"^" + name + r"\(\) \{\n.*?^\}", source, re.M | re.S).group()
            for name in ["fd", "ff", "bf"]
        )
        for name in [b"keep", b"KEEP", b"skip", b"a\nb", b"space name", b"tab\tname",
                     b"-v", b"end\n", b"[literal]", b"quote'\\name"]:
            self.touch(name)
        try:
            self.touch(b"bad\xff")
            self.invalid_utf8 = True
        except OSError:
            # APFS requires valid UTF-8 filenames.
            if sys.platform != "darwin":
                raise
            self.invalid_utf8 = False
        (self.work / "skip-dir").mkdir()
        self.touch(b"skip-dir/keep-child")
        (self.work / "keep-dir").mkdir()
        self.touch(b"keep-dir/skip-child")
        self.touch(b"keep-dir/keep.md")
        self.touch(b"keep-dir/skip.md")
        self.touch(b".hidden")

    def touch(self, name):
        fd = os.open(os.fsencode(self.work) + b"/" + name, os.O_CREAT | os.O_WRONLY, 0o600)
        os.close(fd)

    def shell(self, command, *args):
        return subprocess.run(["zsh", "-f", "-c", self.functions + "\n" + command, "test", *args],
                              cwd=self.work, env=self.env, capture_output=True)

    def paths(self, *args):
        result = self.shell('fd -0 "$@"', *args)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(not result.stdout or result.stdout.endswith(b"\0"))
        return set(result.stdout.split(b"\0")) - {b""}

    def test_native_complement(self):
        # Every matching mode must give precisely the complement of native fd.
        for options, pattern in [([], "skip"), ([], "KEEP"), (["-i"], "KEEP"),
                                 (["-s"], "keep"), ([], "^keep$"), ([], "a.b"),
                                 (["-g"], "keep*"), (["-F"], "[literal]"),
                                 (["--exact"], "keep"), (["-p"], "skip"),
                                 (["--and", "child"], "keep"), (["-e", "md"], "skip"),
                                 (["-g", "--regex"], "^keep"), ([], ""), ([], "nomatch"),
                                 (["-a"], "skip"), (["-H"], "skip"), (["-d1"], "skip")]:
            with self.subTest(options=options, pattern=pattern):
                candidate_options = (["-e", "md"]
                    if "-e" in options else [o for o in options if o in {"-a", "-H", "-d1"}])
                self.assertEqual(self.paths("-v", *options, pattern),
                                 self.paths(*candidate_options, "") - self.paths(*options, pattern))

    def test_weird_names_reach_ff_and_bf_intact(self):
        expected = self.paths("-v", "skip")
        for command in ['ff -v skip \'printf "%s\\0" "$f"\'',
                        'bf -v skip \'printf "%s\\0" "${f[@]}"\'']:
            result = self.shell(command)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(set(result.stdout.split(b"\0")) - {b""}, expected)
        if self.invalid_utf8:
            self.assertIn(b"./bad\xff", expected)
        self.assertIn(b"./a\nb", expected)
        self.assertIn(b"./skip-dir/keep-child", expected)

    def test_bundles_roots_and_option_values(self):
        self.assertEqual(self.paths("-vtf", "skip"),
            self.paths("-tf", "") - self.paths("-tf", "skip"))
        for root in ["keep-dir", "./keep-dir", str(self.work / "keep-dir")]:
            self.assertEqual(self.paths("-v", "skip", root),
                self.paths("", root) - self.paths("skip", root))
        self.assertEqual(self.paths("-v", "--search-path", "keep-dir", "skip"),
                         self.paths("", "keep-dir") - self.paths("skip", "keep-dir"))
        self.assertEqual(self.paths("-v", "-C", "keep-dir", "skip"),
                         self.paths("-C", "keep-dir", "") - self.paths("-C", "keep-dir", "skip"))
        self.assertEqual(self.paths("--", "-v"), {b"./-v"})
        self.assertEqual(self.paths("-F", "-v", "--", "-v"),
                         self.paths("") - self.paths("-F", "--", "-v"))
        # The `-v` here is an exclude value, so the call must pass through unchanged.
        self.assertEqual(self.paths("-E-v"), self.paths("") - {b"./-v"})
        result = self.shell('fd -tf keep -x printf "%s\\n" -v')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(b"-v\n", result.stdout)

    def test_limits_status_and_errors(self):
        self.assertEqual(len(self.paths("-v", "--max-results=1", "skip")), 1)
        self.assertEqual(len(self.paths("-v", "-1", "skip")), 1)
        for pattern, status in [("skip", 0), ("", 1)]:
            result = self.shell('fd -v -q "$@"', pattern)
            self.assertEqual(result.returncode, status, result.stderr)
            self.assertEqual(result.stdout, b"")
        for args in [["["], ["--prune", "skip"], ["skip", "-x", "echo"],
                     ["--format", "{}", "skip"], ["--max-results=-1", "skip"], ["skip", "missing"]]:
            result = self.shell('fd -v "$@"', *args)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, b"")
        self.assertEqual(self.shell("bf -v '' 'echo should-not-run'").stdout, b"")

    def test_newline_output_and_prefix(self):
        result = self.shell("fd -v -tf '^skip' keep-dir")
        self.assertEqual(set(result.stdout.splitlines()), {b"keep-dir/keep.md"})
        result = self.shell("fd -v -tf '^keep|^skip|a|end|literal|v|quote' ")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn(b"./", result.stdout)
        self.assertEqual(self.paths("-v", "--strip-cwd-prefix=always", "skip"),
                         {path.removeprefix(b"./") for path in self.paths("-v", "skip")})


if __name__ == "__main__":
    unittest.main()
