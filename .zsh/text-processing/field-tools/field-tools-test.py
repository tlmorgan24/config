#!/usr/bin/env python3
"""Behavioural checks for native delegation, shared parsing, and original-record retention."""
from pathlib import Path
import importlib.util
import os
import pty
import select
import shlex
import subprocess
import sys
import tempfile
import tracemalloc
import unittest

HERE = Path(__file__).resolve().parent
SOURCE = "source " + shlex.quote(str(HERE / "field-tools.zsh")) + "\n"
SPEC = importlib.util.spec_from_file_location('field_tools', HERE / 'field-tools.py')
ENGINE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = ENGINE
SPEC.loader.exec_module(ENGINE)


def shell(command, data=b"", args=()):
    return subprocess.run(["zsh", "-f", "-c", SOURCE + command, "test", *map(str, args)],
                          input=data, capture_output=True, env={**os.environ, "LC_ALL": "C"})


class FieldTools(unittest.TestCase):
    def check(self, command, data, expected, args=()):
        result = shell(command, data, args)
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b""), command)

    def test_native_delegation(self):
        data = b"b:2\na:10\nb:2\na:1\n"
        for command in ("sort", "sort -rn", "sort -g", "sort -t: -k2,2n", "sort -R", "sort -S1M",
                        "uniq", "uniq -c", "uniq -d", "uniq -u", "uniq -s2", "uniq -f1"):
            # Random sort has no fixed order: use native --random-source for determinism.
            if command == "sort -R":
                command += " --random-source=/dev/zero"
            with self.subTest(command=command):
                expected = shell("command " + command, data)
                actual = shell(command, data)
                self.assertEqual((actual.returncode, actual.stdout, actual.stderr),
                                 (expected.returncode, expected.stdout, expected.stderr))
        for command in ("sort -k", "sort --output", "uniq -f", "uniq --unknown", "uniq -s -g", "uniq -Dg"):
            expected = shell("command " + command, data)
            actual = shell(command, data)
            self.assertEqual((actual.returncode, actual.stdout, actual.stderr),
                             (expected.returncode, expected.stdout, expected.stderr))
        for name in ('sort', 'uniq'):
            for flag in ('-F:', '-nF:', '--field-sep=:', '--field-sep :', '--field-sep', '-A:'):
                command = name + ' ' + flag
                with self.subTest(command=command):
                    expected = shell('command ' + command, data)
                    actual = shell(command, data)
                    self.assertEqual((actual.returncode, actual.stdout, actual.stderr),
                                     (expected.returncode, expected.stdout, expected.stderr))
        self.check("sort -tF -k2,2", b"aF2\nbF1\n", b"bF1\naF2\n")

    def test_native_option_operands_and_double_dash(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            # --fields-looking operands must never turn native -o into field mode.
            result = shell('cd "$1"; sort -o --fields=0', b"b\na\n", [root])
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b"", b""))
            self.assertEqual((root / "--fields=0").read_bytes(), b"a\nb\n")
            self.check('cd "$1"; sort -- --fields=0', b"", b"a\nb\n", [root])
            (root / "--global").write_bytes(b"a\na\n")
            self.check('cd "$1"; uniq -- --global', b"", b"a\n", [root])
            (root / "-g").write_bytes(b"a\na\nb\na\n")
            self.check('cd "$1"; uniq -- -g', b"", b"a\nb\na\n", [root])
            (root / "--fields=1").write_bytes(b"b:a\na:b\n")
            self.check('cd "$1"; sort --field-separator : -- --fields=1', b"", b"a:b\nb:a\n", [root])

    def test_native_calls_do_not_start_python(self):
        with tempfile.TemporaryDirectory() as directory:
            python = Path(directory) / 'python3'
            python.write_text('#!/bin/sh\nexit 99\n')
            python.chmod(0o755)
            self.check('PATH="$1:$PATH" sort -rn', b'2\n10\n', b'10\n2\n', [directory])
            self.check('PATH="$1:$PATH" uniq -d', b'a\na\nb\n', b'a\n', [directory])
            for command in ('sort --fields=0', 'uniq --fields=0', 'uniq --global', 'uniq -g', 'uniq -ig'):
                result = shell('PATH="$1:$PATH" ' + command, args=[directory])
                self.assertEqual(result.returncode, 99, command)

    def test_lexical_numeric_reverse_and_stability(self):
        data = b"z:2\na:10\ny:2\n"
        self.check("sort --fields=1 -F:", data, b"a:10\ny:2\nz:2\n")
        self.check("sort --fields 1 -F: -n", data, b"y:2\nz:2\na:10\n")
        self.check("sort --fields=1 -F: -ns", data, b"z:2\ny:2\na:10\n")
        self.check("sort --fields=1 -F: -n --reverse", data, b"a:10\nz:2\ny:2\n")
        self.check("sort --fields=1 -F: -nu", data, b"z:2\na:10\n")
        self.check("sort --fields=0 -F: -b", b" z:1\nb:2\n a:3\n", b" a:3\nb:2\n z:1\n")

    def test_native_sort_comparison_modes(self):
        for flags, data in [
            ("-g", b"1e2\n3e1\n-2e3\n"), ("-h", b"2M\n10K\n1G\n"),
            ("-V", b"v10\nv2\nv1\n"), ("-M", b"Dec\nJan\nJun\n"),
            ("-df", b"B!\na?\nA.\n"), ("--sort=numeric", b"10\n2\n1\n"),
        ]:
            with self.subTest(flags=flags):
                expected = shell("command sort -s " + flags, data)
                self.check("sort --fields=0 -s " + flags, data, expected.stdout)

    def test_shared_selection_and_boundaries(self):
        self.check("sort --fields=-1", b"c 3\na 1\nb 2\n", b"a 1\nb 2\nc 3\n")
        self.check("sort --fields='1,0' -F:", b"b:a\na:b\na:a\n", b"a:a\nb:a\na:b\n")
        self.check("uniq --fields='join(\"\",0,1)' -F:", b"a:bc\nab:c\n", b"a:bc\n")
        self.check("uniq --fields='0,1' -F:", b"a:bc\nab:c\n", b"a:bc\nab:c\n")
        self.check("sort --fields=0 -tB'\\|' -F'\\|'", b"| b | 2 |\n|a|1|\n",
                   b"|a|1|\n| b | 2 |\n")
        self.check("uniq --fields=0 -A'<' -Z'>' -F: -t", b"< a :1>\n<a:2>\n", b"< a :1>\n")
        self.check("sort --fields='...' -F:", b"a:\na\na:b\n", b"a\na:\na:b\n")
        self.check("sort --fields='!0,...' -u", b"b\na\n", b"b\n")
        data = b"".join(str(i).encode() + b"\n" for i in range(15))
        self.check("sort --fields='!0,...' -s", data, data)

    def test_separators_and_unterminated_records(self):
        self.check("sort --fields=1 -F: -R',+'", b"b:2,,a:1,", b"a:1,b:2,,")
        self.check("sort --fields=1 -F:", b"b:2\na:1", b"a:1\nb:2\n")
        self.check("uniq --fields=0 -F: -R',+'", b"a:1,,a:2,b:3", b"a:1,,b:3")
        self.check(r"sort --fields=0 -R'\0'", b"b\0a\0", b"a\0b\0")
        self.check("sort --fields=1 -F: -z", b"b:2\0a:1\0", b"a:1\0b:2\0")
        self.check("sort --fields=0", b"b\0x\na\0y\n", b"a\0y\nb\0x\n")
        self.check("uniq --fields=0 -F:", b"a\0x:1\na\0x:2\n", b"a\0x:1\n")

    def test_adjacent_and_global(self):
        data = b"a:1\na:2\nb:3\na:4\n"
        self.check("uniq --fields=0 -F:", data, b"a:1\nb:3\na:4\n")
        self.check("uniq --fields=0 -F: --global", data, b"a:1\nb:3\n")
        self.check("uniq --fields=0 -F: --global -c", data, b"   3 a:1\n   1 b:3\n")
        self.check("uniq --fields=0 -F: --global -d", data, b"a:1\n")
        self.check("uniq --fields=0 -F: --global -u", data, b"b:3\n")
        self.check("uniq --fields=0 -F: --global -D", data, b"a:1\na:2\na:4\n")
        self.check("uniq --global", b"a\nb\na\n", b"a\nb\n")
        self.check("uniq --global -i", b"A\nb\na\n", b"A\nb\n")
        self.check("uniq --global -f1", b"a x\nb y\nc x\n", b"a x\nb y\n")

    def test_uniq_native_flags_in_field_mode(self):
        data = b"a\na\nb\nb\nc\n"
        for flags in ("", "-c", "-d", "-u", "-i", "-D", "-Dprepend", "-Dseparate", "-du", "-D -u"):
            with self.subTest(flags=flags):
                expected = shell("command uniq " + flags, data)
                self.check("uniq --fields=0 " + flags, data, expected.stdout)

    def test_global_short_option(self):
        data = b'A:1\nb:2\na:3\nb:2\n'
        for short, long in (
            ('-g', '--global'), ('-gc', '--global -c'), ('-cg', '-c --global'),
            ('-ig', '-i --global'), ('-gi', '--global -i'), ('-gD', '--global -D'),
            ('-g -f1', '--global -f1'), ('-s1 -g', '-s1 --global'),
            ('--fields=0 -F: -ig', '--fields=0 -F: -i --global'),
            ('-g --fields=0 -F: -d', '--global --fields=0 -F: -d'),
            ('-g --global', '--global'),
        ):
            with self.subTest(options=short):
                expected = shell('uniq ' + long, data)
                actual = shell('uniq ' + short, data)
                self.assertEqual((expected.returncode, expected.stdout, expected.stderr),
                                 (actual.returncode, actual.stdout, actual.stderr))
                self.assertEqual(expected.returncode, 0, expected.stderr)

    def test_global_all_repeated_preserves_input_order(self):
        self.check('uniq --global -D', b'a\nb\na\nb\nc\n', b'a\nb\na\nb\n')
        data = b'A:1,,b:2,only:3,,a:4,b:5'
        expected = b'A:1,,b:2,a:4,b:5'
        for option in ('-D', '-Dnone', '--all-repeated=none'):
            self.check('uniq --global --fields=0 -F: -R",+" -i ' + option, data, expected)
        self.check('uniq --global --fields=1 -F: -D -p',
                   b'a:x\ninvalid\nb:y\nc:x\nd:y\nonly:z\n',
                   b'a:x\ninvalid\nb:y\nc:x\nd:y\n')

    def test_locale_case_comparisons(self):
        data = 'Ä\nä\nİ\ni\nẞ\nß\n'.encode()
        for locale in ('C', 'en_US.UTF-8'):
            env = {**os.environ, 'LC_ALL': locale}
            expected = subprocess.run(['uniq', '-i'], input=data, capture_output=True, env=env)
            actual = subprocess.run(['zsh', '-f', '-c', SOURCE + 'uniq --fields=0 -i'],
                                    input=data, capture_output=True, env=env)
            self.assertEqual((actual.returncode, actual.stdout, actual.stderr),
                             (expected.returncode, expected.stdout, expected.stderr))

    def test_standalone_export(self):
        setup = '\n'.join('source ' + shlex.quote(str(HERE.parent / name)) for name in (
            'p/p.zsh', 'shuffle/shuffle.zsh', 'shellify/shellify.zsh')) + '\n'
        for command in (
            'sort --fields=1 -F: -n | uniq --fields=1 -F:',
            'fields=1; sort --fields="$fields" -F: -n',
            'sort -t: -k2,2n', 'uniq --global',
            "p 'print qx(sort --fields=1 -F: -n < /dev/null)'",
        ):
            with self.subTest(command=command):
                exported = shell(setup + 'shellify - "$1"', args=[command])
                self.assertEqual((exported.returncode, exported.stderr), (0, b''))
                self.assertNotIn(str(HERE).encode(), exported.stdout)
                data = b'c:10\nb:2\na:2\n'
                expected = shell(setup + command, data)
                result = subprocess.run(['zsh', '-f', '-c', exported.stdout], input=data,
                                        capture_output=True, env={**os.environ, 'LC_ALL': 'C'})
                self.assertEqual((result.returncode, result.stdout, result.stderr),
                                 (expected.returncode, expected.stdout, expected.stderr))

    def test_malformed_records(self):
        data = b"b:2\ninvalid\na:1\n"
        self.check("sort --fields=1 -F: -x", data, b"a:1\nb:2\n")
        self.check("sort --fields=1 -F: -p", data, b"a:1\ninvalid\nb:2\n")
        self.check("uniq --fields=1 -F: -p", data, data)
        for command in ("sort", "uniq"):
            result = shell(command + " --fields=1 -F: -e", data)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, b"b:2\n" if command == "uniq" else b"")
            self.assertIn(b"needs at least", result.stderr)

    def test_adjacent_streams_before_eof(self):
        for flags, expected in (("", b"a:1\nb:3\n"), ("-c", b"   2 a:1\n"),
                                ("-d", b"a:1\n"), ("-u", b"b:3\n"),
                                ("-D", b"a:1\na:2\n")):
            with self.subTest(flags=flags):
                process = subprocess.Popen(
                    ['zsh', '-f', '-c', SOURCE + 'uniq --fields=0 -F: ' + flags],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                    env={**os.environ, 'LC_ALL': 'C', 'PYTHONUNBUFFERED': '1'})
                try:
                    # Keep stdin open: c confirms that b's singleton group has ended.
                    process.stdin.write(b'a:1\na:2\n' if flags == '-D' else b'a:1\na:2\nb:3\nc:4\n')
                    process.stdin.flush()
                    output = b''
                    while len(output) < len(expected):
                        ready, _, _ = select.select([process.stdout], [], [], 5)
                        self.assertTrue(ready, 'uniq waited for EOF before producing output')
                        chunk = os.read(process.stdout.fileno(), len(expected) - len(output))
                        self.assertTrue(chunk, 'uniq exited unexpectedly')
                        output += chunk
                    self.assertEqual(output, expected)
                finally:
                    process.stdin.close()
                    process.wait(timeout=5)
                    process.stdout.close()
                    errors = process.stderr.read()
                    process.stderr.close()
                self.assertEqual((process.returncode, errors), (0, b''))

    def test_terminal_streams_without_unbuffered_environment(self):
        for options in ('--global', '--fields=0', '--global --fields=0'):
            with self.subTest(options=options):
                master, slave = pty.openpty()
                env = {key: value for key, value in os.environ.items() if key != 'PYTHONUNBUFFERED'}
                process = subprocess.Popen(
                    ['zsh', '-f', '-c', SOURCE + 'uniq ' + options],
                    stdin=subprocess.PIPE, stdout=slave, stderr=subprocess.PIPE,
                    env={**env, 'LC_ALL': 'C'})
                os.close(slave)
                try:
                    process.stdin.write(b'a\nb\nc\n')
                    process.stdin.flush()
                    ready, _, _ = select.select([master], [], [], 5)
                    self.assertTrue(ready, 'terminal output waited for EOF')
                    self.assertTrue(os.read(master, 4096).startswith(b'a\r\n'))
                finally:
                    process.stdin.close()
                    process.wait(timeout=5)
                    os.close(master)
                    errors = process.stderr.read()
                    process.stderr.close()
                self.assertEqual((process.returncode, errors), (0, b''))

    def test_global_streams_before_eof(self):
        for fields, data, expected in (("", b'a\nb\na\n', b'a\nb\n'),
                                       ('--fields=0 -F:', b'a:1\nb:2\na:3\n', b'a:1\nb:2\n')):
            with self.subTest(fields=fields):
                process = subprocess.Popen(
                    ['zsh', '-f', '-c', SOURCE + 'uniq --global ' + fields],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                    env={**os.environ, 'LC_ALL': 'C', 'PYTHONUNBUFFERED': '1'})
                try:
                    process.stdin.write(data)
                    process.stdin.flush()
                    output = b''
                    while len(output) < len(expected):
                        ready, _, _ = select.select([process.stdout], [], [], 5)
                        self.assertTrue(ready, 'global uniq waited for EOF')
                        chunk = os.read(process.stdout.fileno(), len(expected) - len(output))
                        self.assertTrue(chunk)
                        output += chunk
                    self.assertEqual(output, expected)
                finally:
                    process.stdin.close()
                    process.wait(timeout=5)
                    process.stdout.close()
                    errors = process.stderr.read()
                    process.stderr.close()
                self.assertEqual((process.returncode, errors), (0, b''))

    def test_python_memory_does_not_scale_with_payload(self):
        payload = b'x' * 4096
        count = 2048

        def records(one_group=False):
            for i in range(count, 0, -1):
                key = b'same' if one_group else str(i).encode()
                yield ENGINE.Record((key,), str(i).encode() + b':' + payload, b'\n')

        cases = [
            (ENGINE.Options('sort', fields='0', stable=True, order='n', tuning=['--buffer-size=64K']), False),
            (ENGINE.Options('uniq', fields='0', global_=True), False),
            (ENGINE.Options('uniq', fields='0', global_=True, count=True), False),
            (ENGINE.Options('uniq', fields='0', global_=True, all_repeated='none'), True),
        ]
        for opts, one_group in cases:
            with self.subTest(name=opts.name, count=opts.count, all_repeated=opts.all_repeated):
                tracemalloc.start()
                try:
                    result = (ENGINE.sorted_records(opts, records()) if opts.name == 'sort'
                              else ENGINE.global_unique_records(opts, records(one_group)))
                    actual = sum(1 for _ in result)
                    _, peak = tracemalloc.get_traced_memory()
                finally:
                    tracemalloc.stop()
                self.assertEqual(actual, count)
                # Input payload exceeds 8 MiB; no Python list or joined input/output copy fits.
                self.assertLess(peak, 4 * 1024 * 1024, f'peak Python allocations: {peak}')

    def test_native_sort_spills_and_cleans_temporary_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source, output, program, log = [root / name for name in ('input', 'output', 'compress', 'log')]
            scratch = root / 'spill'
            scratch.mkdir()
            program.write_text('#!/bin/sh\nprintf x >> "$SPILL_LOG"\nexec cat\n')
            program.chmod(0o755)
            with source.open('wb') as stream:
                for i in range(30000, 0, -1):
                    stream.write(f'{i:08d}:payload\n'.encode())
            self.check('SPILL_LOG="$5" sort --fields=0 -F: -n -s -S64K -T "$2" '
                       '--compress-program "$3" "$1" -o "$4"', b'', b'',
                       [source, scratch, program, output, log])
            self.assertTrue(log.read_bytes(), 'native sort never used its spill compressor')
            with output.open('rb') as stream:
                for i, line in enumerate(stream, 1):
                    self.assertEqual(line, f'{i:08d}:payload\n'.encode())
            self.assertEqual(i, 30000)
            self.assertEqual(list(scratch.iterdir()), [])
            output.write_bytes(b'keep me\n')
            result = shell('sort --fields=1 -F: -T "$1" -o "$2"', b'invalid\n', [scratch, output])
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(output.read_bytes(), b'keep me\n')
            self.assertEqual(list(scratch.iterdir()), [])

    def test_adjacent_same_input_and_output(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'records'
            path.write_bytes(b'a:1\na:2\nb:3')
            self.check('uniq --fields=0 -F: "$1" "$1"', b'', b'', [path])
            self.assertEqual(path.read_bytes(), b'a:1\nb:3')

    def test_invalid_combinations(self):
        for command in ("sort --fields=0 -k1,1", "sort --fields=0 --field-separator=: ",
                        "uniq --fields=0 -f1", "uniq --fields=0 -s1",
                        "sort --fields=0 --out-start=x", "uniq --fields=0 --out-record-sep=x",
                        "sort --fields=0 --fields=1", "sort --fields", "uniq --global=yes",
                        "uniq --global -F:", "uniq --global --field-sep=:", "uniq --global -A:",
                        "uniq --global -Dprepend", "uniq --global -Dseparate",
                        "uniq --global --fields=0 --all-repeated=prepend",
                        "uniq --global --fields=0 --all-repeated=separate"):
            with self.subTest(command=command):
                result = shell(command, b"a b\n")
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertEqual(result.stdout, b"")

    def test_files_output_and_check(self):
        with tempfile.TemporaryDirectory() as directory:
            a, b, out = [Path(directory) / name for name in ("a", "b", "out")]
            a.write_bytes(b"b:2\n")
            b.write_bytes(b"a:1\n")
            self.check('sort --fields=1 -F: "$1" "$2" -o "$3"', b"", b"", [a, b, out])
            self.assertEqual(out.read_bytes(), b"a:1\nb:2\n")
            self.check('sort --fields=1 -F: -c "$1"', b"", b"", [out])
            result = shell("sort --fields=1 -F: -C", b"b:2\na:1\n")
            self.assertEqual((result.returncode, result.stdout, result.stderr), (1, b"", b""))
            self.check('uniq --fields=0 -F: --global "$1" "$2"', b"", b"", [out, a])
            self.assertEqual(a.read_bytes(), out.read_bytes())


if __name__ == "__main__":
    unittest.main()
