#!/usr/bin/env python3
"""Separator decoding and observable parity between p, its consumers, and generated Perl."""
import json
from pathlib import Path
import shlex
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
LIB = HERE / "record-separator.pl"
SOURCE = "\n".join(
    "source " + shlex.quote(str(HERE / name))
    for name in ("p.zsh", "loops.zsh", "shuffle.zsh", "perlify/perlify.zsh")
) + "\n"
COMMAS = (",", "/,/", r"\,", r"\x2c", r"\x{2c}", r"\o{54}", r"\054",
          "[,]", "[,,]", "(?:,)", r"(?:[\x2c])")


def shell(command, data=b"", args=()):
    return subprocess.run(["zsh", "-f", "-c", SOURCE + command, "test", *args],
                          input=data, capture_output=True)


class Separators(unittest.TestCase):
    def check_result(self, result, expected):
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b""))

    def test_decoder(self):
        fixed = {**dict.fromkeys(COMMAS, ","), r"\n": "\n", r"\t": "\t",
                 r"\0": "\0", r"\x00": "\0", r"\|": "|", "[.]": ".",
                 "(?:ab)[c]": "abc", "<>": "<>", "\n": "\n"}
        for pattern, literal in fixed.items():
            with self.subTest(pattern=pattern):
                result = subprocess.run(["perl", "-MJSON::PP", "-e",
                    'require $ARGV[0]; print encode_json(RecordSeparator::parse($ARGV[1]));',
                    str(LIB), pattern], capture_output=True, check=True)
                self.assertEqual(json.loads(result.stdout),
                    {"kind": "fixed", "literal": literal,
                     "pattern": pattern[1:-1] if pattern.startswith("/") else pattern})
        for pattern in (",+", "[,;]", "a|b", "^a", "a$", "(a)", r"\s", r"\1",
                        "a?", "a{2}", "(?:)", "[]", "[^a]", "[a-z]", "[", "(?:,",
                        r"\Q,\E", r"\x{100}", "(?{die})"):
            with self.subTest(pattern=pattern):
                self.check_result(subprocess.run(["perl", str(LIB), pattern],
                                                capture_output=True), b"regex")
        for pattern in ("", "//"):
            self.check_result(subprocess.run(["perl", str(LIB), pattern],
                                            capture_output=True), b"slurp")

    def test_fixed_semantics_and_generated_scripts(self):
        probes = (
            (b"a,b,tail", 'print defined $/ ? "<$/>" : "<undef>"', b"<,><,><,>"),
            (b"a,b,tail", 'END { print defined $/ ? "<$/>" : "<undef>" }', b"<,>"),
            (b"a,b;c,d;tail", '$/=";"; print "[$_]"', b"[a,][b;][c,d;][tail]"),
            (b"a,b,tail", '$_ .= ","; my $n=chomp; print "$n:[$_]"',
             b"1:[a,]1:[b,]1:[tail]"),
            (b"a,b,tail", 'print defined $1 ? "<$1>" : "<undef>"',
             b"<undef><undef><undef>"),
        )
        for pattern in COMMAS:
            for data, code, expected in probes:
                with self.subTest(pattern=pattern, code=code):
                    self.check_result(shell('p "-R$1" "$2"', data, [pattern, code]), expected)
                    command = shlex.join(["p", "-R" + pattern, code])
                    generated = shell('perlify - "$1"', args=[command])
                    self.assertEqual(generated.returncode, 0, generated.stderr)
                    self.check_result(subprocess.run(["perl", "-e", generated.stdout],
                                                     input=data, capture_output=True), expected)

    def test_consumers_and_inplace(self):
        for pattern in COMMAS:
            with self.subTest(pattern=pattern):
                self.check_result(shell('fr "$1" \'printf "[%s]<%s>" "$r" "$s"\'',
                    b"a,b,,tail", [pattern]), b"[a]<,>[b]<,>[]<,>[tail]<>")
                self.check_result(shell('br "$1" \'printf "[%s]" "${r[@]}"\'',
                    b"a,b,,tail", [pattern]), b"[a][b][][tail]")
                self.check_result(shell('shuffle "-R$1" 1,0', b"a b,c d,e f", [pattern]),
                                  b"b a,d c,f e")
                for content in (b"", b"a,b,tail"):
                    with tempfile.TemporaryDirectory() as directory:
                        path = Path(directory) / "in.txt"
                        path.write_bytes(content)
                        self.check_result(shell('p -i.bak -lp "-R$1" \'$_=uc\' "$2"',
                                                args=[pattern, str(path)]), b"")
                        self.assertEqual(path.read_bytes(), content.upper())
                        self.assertEqual(path.with_suffix(".txt.bak").read_bytes(), content)

    def test_pipeline(self):
        for pattern in COMMAS:
            with self.subTest(pattern=pattern):
                command = shlex.join(["p", "-R" + pattern,
                    '$_ .= ","; my $n=chomp; print "$n:[$_]"']) + " | p 'print'"
                generated = shell('perlify - "$1"', args=[command])
                self.assertEqual(generated.returncode, 0, generated.stderr)
                self.check_result(subprocess.run(["perl", "-e", generated.stdout],
                    input=b"a,b,tail", capture_output=True), b"1:[a,]1:[b,]1:[tail]")

    def test_variable_regex(self):
        for pattern in (",+", "[,]+", "(?:,)+"):
            with self.subTest(pattern=pattern):
                self.check_result(shell('p "-R$1" \'my $n=chomp; print "$n:[$_]"\'',
                    b"a,b,,tail", [pattern]), b"1:[a]2:[b]0:[tail]")
                self.check_result(shell('p "-R$1" \'print defined $1 ? $1 : "-"; '
                    'BEGIN { print defined $/ ? "leaked" : "begin" } '
                    'INIT { print defined $/ ? "leaked" : "init" } '
                    'END { print defined $/ ? "leaked" : "end" }\'',
                    b"a,b,,tail", [pattern]), b"begininit---end")
                self.check_result(shell('p -lp "-R$1" \'next LINE if /b/; $_=uc\'',
                    b"a,b,,tail", [pattern]), b"A,b,,TAIL")
        self.check_result(shell('p -R"" \'chomp; print "[$_]"\'', b"a,b\n"), b"[a,b\n]")

    def test_binary_and_newline_separators(self):
        for pattern, data in ((r"\0", b"a\0b\0tail"), (r"[\x00]", b"a\0b\0tail"),
                              (r"\n", b"a\nb\ntail"), ("\n", b"a\nb\ntail")):
            with self.subTest(pattern=pattern):
                self.check_result(shell('p "-R$1" \'chomp; print "[$_]"\'', data, [pattern]),
                                  b"[a][b][tail]")


if __name__ == "__main__":
    unittest.main()
