#!/usr/bin/env python3
"""Separator decoding and observable parity between p, its consumers, and generated Zsh."""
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
    for name in ("p/p.zsh", "loops.zsh", "shuffle/shuffle.zsh", "shellify/shellify.zsh")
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
                    generated = shell('shellify - "$1"', args=[command])
                    self.assertEqual(generated.returncode, 0, generated.stderr)
                    self.check_result(subprocess.run(["zsh", "-f", "-c", generated.stdout],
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
                generated = shell('shellify - "$1"', args=[command])
                self.assertEqual(generated.returncode, 0, generated.stderr)
                self.check_result(subprocess.run(["zsh", "-f", "-c", generated.stdout],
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

    def test_regex_input_separator_overrides(self):
        probes = (
            # Switch before reading, including a literal containing regex metacharacters.
            (b"a.*b.*tail", 'BEGIN { $/ = ".*" } print "[$_]"',
             b"[a.*][b.*][tail]"),
            (b"a;b;tail", 'INIT { $/ = ";" } print "[$_]"', b"[a;][b;][tail]"),
            # All of these bytes fit in one regex read-ahead buffer.
            (b"a,b;;c;tail", '$/ = ";"; print "$.:[$_]"',
             b"1:[a,]2:[b;]3:[;]4:[c;]5:[tail]"),
            (b"a,b,,tail", '$/ = "," if $. == 1; print "[$_]"',
             b"[a,][b,][,][tail]"),
            (b"a,b,,tail", '$/ = undef; print "[$_]"', b"[a,][b,,tail]"),
            (b"a,b;;c|tail", '$/ = $. == 1 ? ";" : "|"; print "[$_]"',
             b"[a,][b;][;c|][tail]"),
            (b"a,b,,tail", 'if ($. == 1) { local $/ = ";" } print "[$_]"',
             b"[a,][b,][,][tail]"),
            (b"a,b;c", '$/ = ";"; next LINE if $. == 1; print "[$_]"', b"[b;][c]"),
            (b"a,b;tail", '$/ = ";"; print "[$_]"; END { print "<$/>" }',
             b"[a,][b;][tail]<;>"),
            (b"", 'BEGIN { $/ = ";" } END { print "<$/>" }', b"<;>"),
        )
        for data, code, expected in probes:
            with self.subTest(code=code):
                self.check_result(shell('p -R",+" "$1"', data, [code]), expected)

    def test_regex_native_modes(self):
        # Compare native Perl with a regex reader switched before its first read. This covers
        # paragraph mode, fixed-length records, slurping, binary data, and native chomp semantics.
        data = b"\n\nfirst\n\n\nsecond\n\nlast\0tail"
        for assignment in ('undef', '""', '"\\0"', '\\3'):
            for flags in ('', '-l', '-p', '-lp'):
                code = 'BEGIN { $/ = ' + assignment + ' } print "$.:[$_]";'
                with self.subTest(assignment=assignment, flags=flags):
                    expected = shell('p ' + flags + ' -R"," "$1"', data, [code])
                    self.check_result(shell('p ' + flags + ' -R",+" "$1"', data, [code]),
                                      expected.stdout)
                    self.assertEqual((expected.returncode, expected.stderr), (0, b""))
                    command = shlex.join(["p", *([flags] if flags else []), "-R,", code])
                    generated = shell('shellify - "$1"', args=[command])
                    self.assertEqual(generated.returncode, 0, generated.stderr)
                    self.check_result(subprocess.run(["zsh", "-f", "-c", generated.stdout],
                                                     input=data, capture_output=True), expected.stdout)
        # Switch after a regex record, then change the referenced length between reads.
        self.check_result(shell('p -R",+" "$1"', b"a,bcdefghi", [
            'our $size; if ($. == 1) { $size=2; $/ = \\$size } '
            'else { $size=3 } print "[$_]"']), b"[a,][bc][def][ghi]")
        # Paragraph mode must consume the already-buffered remainder using native rules.
        self.check_result(shell('p -R",+" \'$/=""; print "[$_]"\'',
                                b"a,\n\nb\n\n\nc\n\nlast"), b"[a,][b\n\n][c\n\n][last]")

    def test_regex_switch_large_input_and_files(self):
        data = b"a," + b"x" * 70000 + b";" + b"y" * 70000 + b";tail"
        self.check_result(shell('p -R",+" \'$/=";"; print "[$_]"\'', data),
                          b"[a,][" + b"x" * 70000 + b";][" + b"y" * 70000 + b";][tail]")
        with tempfile.TemporaryDirectory() as directory:
            paths = [Path(directory) / name for name in ("first", "second")]
            for path, data in zip(paths, (b"a,b;tail", b"c;d;end")):
                path.write_bytes(data)
            self.check_result(shell('p -R",+" \'$/=";"; print "$.:[$_]"\' "$@"',
                                    args=list(map(str, paths))),
                              b"1:[a,]2:[b;]3:[tail]4:[c;]5:[d;]6:[end]")
            self.check_result(shell('p -i.bak -lp -R",+" \'$/=";"; $_=uc\' "$@"',
                                    args=list(map(str, paths))), b"")
            for path, original in zip(paths, (b"a,b;tail", b"c;d;end")):
                self.assertEqual(path.read_bytes(), original.upper())
                self.assertEqual(path.with_suffix(".bak").read_bytes(), original)

    def test_shuffle_output_separator_preserves_unterminated_tail(self):
        for pattern, data in ((",", b"a,b,tail"), (",+", b"a,b,,tail")):
            self.check_result(shell('shuffle "-R$1" -r: ...', data, [pattern]),
                              b"a:b:tail")

    def test_shuffle_fixed_output_escapes(self):
        probes = [
            (r'-f\n', b'b\na\nd\nc'),
            (r'-f\t', b'b\ta\nd\tc'),
            (r'-f\0', b'b\0a\nd\0c'),
            (r'-f\x7c', b'b|a\nd|c'),
            (r'-f\u263a', 'b☺a\nd☺c'.encode()),
            (r'-f\0123', b'bSa\ndSc'),
            (r'-f\123', b'b\\123a\nd\\123c'),
            (r'-f|\cignored', b'b|a\nd|c'),
            (r'-f\\n', b'b\\na\nd\\nc'),
            ('-f.*(a)+', b'b.*(a)+a\nd.*(a)+c'),
            (r'-f\d', b'b\\da\nd\\dc'),
            (r'-s\n', b'\nb a\n\nd c'),
            (r'-e\n', b'b a\n\nd c\n'),
            (r'-b\n', b'\nb a\n\n\nd c\n'),
            (r'-b\\n', b'\\nb a\\n\n\\nd c\\n'),
            (r'-r\t', b'b a\td c'),
        ]
        names = {'f': 'out-field-sep', 'r': 'out-record-sep', 's': 'out-start',
                 'e': 'out-end', 'b': 'out-bounds'}
        for option, expected in probes:
            for args in ([option], ['-t' + option[1:]],
                         ['--' + names[option[1]] + '=' + option[2:]],
                         ['--' + names[option[1]], option[2:]]):
                command = shlex.join(['shuffle', *args, '1,0'])
                with self.subTest(command=command):
                    self.check_result(shell(command, b'a b\nc d'), expected)
                    generated = shell('shellify - "$1"', args=[command])
                    self.assertEqual(generated.returncode, 0, generated.stderr)
                    self.check_result(subprocess.run(['zsh', '-f', '-c', generated.stdout],
                        input=b'a b\nc d', capture_output=True), expected)

    def test_explicit_output_separator(self):
        probes = (
            (b"a,b,,tail", '', b"a,b,,tail"),
            (b"a,b,,tail", 'BEGIN { $\\ = "\\n" }', b"a\nb\ntail\n"),
            (b"a,b,,tail", '$\\ = "|" if $. == 2', b"a,b|tail|"),
            # A same-value write must still opt out before the separator changes.
            (b"a,b,,tail", '$\\ = "," if $. == 1', b"a,b,tail,"),
            (b"a,b,,tail", 'BEGIN { $\\ = undef }', b"abtail"),
            (b"a,b,,tail", '$\\ = "" if $. == 1', b"abtail"),
            (b"a,b,,tail", 'if ($. == 1) { local $\\ = "|"; print "x" }',
             b"x|a,b,tail,"),
            (b"a,b,,tail", 'BEGIN { $\\ = "|" } END { print "end" }',
             b"a|b|tail|end|"),
            (b"", 'BEGIN { $\\ = "|" } END { print "end" }', b"end|"),
            (b"", 'END { print "end" }', b"end\n"),
        )
        for pattern in (",", ",+"):
            for data, code, expected in probes:
                # With a fixed separator, consecutive commas yield an empty record.
                if pattern == "," and data:
                    data = b"a,b,tail"
                    if not code:
                        expected = data
                with self.subTest(pattern=pattern, code=code):
                    command = shlex.join(["p", "-lp", "-R" + pattern, code])
                    self.check_result(shell(command, data), expected)
                    if pattern == ",":
                        generated = shell('shellify - "$1"', args=[command])
                        self.assertEqual(generated.returncode, 0, generated.stderr)
                        self.check_result(subprocess.run(["zsh", "-f", "-c", generated.stdout],
                                                         input=data, capture_output=True), expected)

    def test_binary_and_newline_separators(self):
        for pattern, data in ((r"\0", b"a\0b\0tail"), (r"[\x00]", b"a\0b\0tail"),
                              (r"\n", b"a\nb\ntail"), ("\n", b"a\nb\ntail")):
            with self.subTest(pattern=pattern):
                self.check_result(shell('p "-R$1" \'chomp; print "[$_]"\'', data, [pattern]),
                                  b"[a][b][tail]")


if __name__ == "__main__":
    unittest.main()
