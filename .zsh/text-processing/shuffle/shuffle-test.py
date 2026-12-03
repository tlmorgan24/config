#!/usr/bin/env python3
"""Shuffle order grammar, record-relative selection, and standalone export parity."""
from pathlib import Path
import shlex
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
SOURCE = '\n'.join('source ' + shlex.quote(str(HERE.parent / name))
                   for name in ('p/p.zsh', 'shuffle/shuffle.zsh', 'shellify/shellify.zsh')) + '\n'


def shell(command, data=b''):
    return subprocess.run(['zsh', '-f', '-c', SOURCE + command],
                          input=data, capture_output=True)


class Shuffle(unittest.TestCase):
    def check_shuffle(self, args, data, expected):
        command = shlex.join(['shuffle', *args])
        result = shell(command, data)
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b''))
        generated = shell(shlex.join(['shellify', '-', command]))
        self.assertEqual(generated.returncode, 0, generated.stderr)
        result = subprocess.run(['zsh', '-f', '-c', generated.stdout],
                                input=data, capture_output=True)
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b''))

    def test_sort_and_uniq_use_original_fields_in_fixed_order(self):
        data = b'b|2|X\na|1|Y\nc|1|Z\n'
        for operations in (
            ['--sort', '--fields=1 -ns', '--uniq', '--fields=1'],
            ['--uniq=--fields=1', '--sort=--fields=1 -ns'],
        ):
            self.check_shuffle(['-F\\|', *operations, '2,0'], data, b'Y|a\nX|b\n')
        self.check_shuffle(['--sort', '--fields=1 -nr', '0'],
                           b'a 2\nb 10\nc 1\n', b'b\na\nc\n')
        self.check_shuffle(['--sort', '--fields=1 -u', '0'],
                           b'z 1\na 1\nb 2\n', b'z\nb\n')

    def test_uniq_selection_and_global_modes(self):
        data = b'a 1\nb 2\nc 1\nd 3\n'
        for options, expected in (
            ('--fields=1', b'a\nb\nc\nd\n'),
            ('--fields=1 -g', b'a\nb\nd\n'),
            ('--fields=1 -gd', b'a\n'),
            ('--fields=1 -gu', b'b\nd\n'),
            ('--fields=1 -gD', b'a\nc\n'),
        ):
            self.check_shuffle(['--uniq', options, '0'], data, expected)
        self.check_shuffle(['--uniq', '-D', '1'],
                           b'a 1\na 1\nb 2\n', b'1\n1\n')
        self.check_shuffle(['-tF,', '--uniq', '', '1'],
                           b' a , b \na,b\nx,b\n', b'b\nb\n')
        self.check_shuffle(['--uniq', "--fields='join(\" \",0,1)'", '1'],
                           b'a b\na b\nc d\n', b'b\nd\n')

    def test_combined_boundaries_separators_and_malformed_records(self):
        self.check_shuffle(['-R;+', '-F:', '-B\\|', '-t', '-f/', '-r!',
                            '--sort', '--fields=1 -ns', '1,0'],
                           b'| b : 2 |;;| a : 1 |;', b'|1/a|!|2/b|!')
        self.check_shuffle(['-r!', '--sort', '--fields=1 -n', '0'],
                           b'b 2\na 1', b'a!b!')
        self.check_shuffle(['-p', '--sort', '--fields=1', '0'],
                           b'b 2\nbad\na 1\n', b'a\nbad\nb\n')
        self.check_shuffle(['-x', '--uniq', '--fields=1 -g', '0'],
                           b'a 1\nbad\nb 1\n', b'a\n')
        result = shell("shuffle --uniq '--fields=2' 0", b'a b\n')
        self.assertEqual(result.returncode, 1)
        self.assertIn(b'needs at least 3', result.stderr)

    def test_combined_binary_fields_and_file_input(self):
        self.check_shuffle(['-R\\0', '-F:', '--sort', '--fields=1 -n', '0'],
                           b'b:2\0a:1\0', b'a\0b\0')
        self.check_shuffle(['-F:', '--uniq', '--fields=1 -g', '0'],
                           b'a:\xff\nb:\xff\nc:\xfe\n', b'a\nc\n')
        self.check_shuffle(['--sort', '', '"literal"'], b'\n', b'literal\n')
        with tempfile.TemporaryDirectory() as directory:
            first = Path(directory) / 'first file'
            second = Path(directory) / 'second file'
            first.write_bytes(b'b 2\n')
            second.write_bytes(b'a 1\n')
            self.check_shuffle(['--sort', '--fields=1 -n', '0', str(first), str(second)],
                               b'', b'a\nb\n')

    def test_dynamic_combined_export(self):
        command = "opts='--fields=1 -n'; order=0; shuffle --sort \"$opts\" \"$order\""
        generated = shell(shlex.join(['shellify', '-', command]))
        self.assertEqual(generated.returncode, 0, generated.stderr)
        # Standalone exports must work away from the configuration checkout.
        with tempfile.TemporaryDirectory() as directory:
            result = subprocess.run(['zsh', '-f', '-c', generated.stdout], cwd=directory,
                                    input=b'b 2\na 1\n', capture_output=True)
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'a\nb\n', b''))

    def test_nested_options_are_validated_without_execution(self):
        for name, options in (
            ('sort', '-F,'), ('uniq', '--record-sep=;'), ('sort', '-t'),
            ('sort', '-o /tmp/shuffle-must-not-write'), ('uniq', 'input.txt'),
            ('sort', '--files0-from=input.txt'), ('sort', '-c'),
            ('uniq', '-c'), ('uniq', '--all-repeated=separate'),
            ('uniq', '--all-repeated=prepend'), ('uniq', '--group'),
            ('sort', '--fields=0 --fields=1'), ('uniq', "'unclosed"),
        ):
            with self.subTest(name=name, options=options):
                result = shell(shlex.join(['shuffle', '--' + name, options, '0']), b'a\n')
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertIn(b'shuffle:', result.stderr)
                self.assertEqual(result.stdout, b'')
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / 'executed'
            options = '--fields=0 $(touch ' + str(target) + ')'
            result = shell(shlex.join(['shuffle', '--sort', options]), b'a\n')
            self.assertEqual(result.returncode, 2)
            self.assertFalse(target.exists())
        for args in (['--sort'], ['--uniq'], ['--sort', '', '--sort', ''],
                     ['--uniq', '', '--uniq', '']):
            result = shell(shlex.join(['shuffle', *args]), b'a\n')
            self.assertEqual(result.returncode, 2, result.stderr)

    def test_relative_indices_and_ranges(self):
        for order, expected in [
            ('0,2,-1', b'a c d\nw y z'),
            ('0--2', b'a b c\nw x y'),
            ('-1-0', b'd c b a\nz y x w'),
            ('-1--3', b'd c b\nz y x'),
            ('2-0', b'c b a\ny x w'),
            ('-4', b'a\nw'),
            ('-0', b'a\nw'),
            ('...,0,-1', b'b c a d\nx y w z'),
            ('0, -2 - -1', b'a c d\nw y z'),
        ]:
            with self.subTest(order=order):
                self.check_shuffle([order], b'a b c d\nw x y z', expected)
        self.check_shuffle(['-1-0'], b'a b c\nx y\nz\n', b'c b a\ny x\nz\n')

    def test_exclusions(self):
        for order, expected in [
            ('!0,...', b'b c d\n'),
            ('!-1,...', b'a b c\n'),
            ('!1-2,...', b'a d\n'),
            ('!-1--2,...', b'a b\n'),
            ('! -1 - 1,...', b'a\n'),
            ('!0,0,...', b'a b c d\n'),
            ('!0,join("",1,-1),...', b'bd c\n'),
            ('...,join("",!0,1)', b'c d b\n'),
            ('!99,!-99,...', b'a b c d\n'),
            ('!-99-99,...', b'\n'),
        ]:
            with self.subTest(order=order):
                self.check_shuffle([order], b'a b c d\n', expected)
        self.check_shuffle(['!-1,...'], b'a b c\nx y\nz\n', b'a b\nx\n\n')

    def test_optional_order(self):
        self.check_shuffle([], b'a b\nx y', b'a b\nx y')
        self.check_shuffle(['-F,', '-f:', '-t'], b'a , b,c\nx,y', b'a:b:c\nx:y')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'input.txt'
            path.write_bytes(b'a,b\nc,d')
            self.check_shuffle(['-F,', '-f:', '0--1', str(path)], b'', b'a:b\nc:d')
            for args in ([str(path)], [str(path), str(path)]):
                command = shlex.join(['shuffle', *args])
                result = shell(command, b'a b\n')
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, b'')
                self.assertIn(b'bad <new-order>', result.stderr)
        self.check_shuffle(['-f:', '--'], b'a b\n', b'a:b\n')
        self.check_shuffle(['-f:', '--', '0--1', '-'], b'a b\n', b'a:b\n')

    def test_joins(self):
        data = b'a b c d e f g h\n'
        for order, expected in [
            ('join("",1-5,7),...', b'bcdefh a g\n'),
            ('...,join("/",-1,0)', b'b c d e f g h/a\n'),
            ('0,join(":",1-2),-1', b'a b:c h\n'),
            ('join("/",0,join("",-2--1)),...', b'a/gh b c d e f\n'),
            ('join(",",...),0,-1', b'b,c,d,e,f,g a h\n'),
            ('join("",0,0),...', b'aa b c d e f g h\n'),
            ('join("x,y",0,1)', b'ax,yb\n'),
            (r'join("\"",0,1)', b'a"b\n'),
            (r'join("\n",0,1)', b'anb\n'),
            ('join("", "hi", 0),...', b'hia b c d e f g h\n'),
        ]:
            with self.subTest(order=order):
                self.check_shuffle([order], data, expected)
        self.check_shuffle(['-f|', '0,join("",1-2),3'], data, b'a|bc|d\n')
        self.check_shuffle(['-tF,', 'join("",0,-1),...'], b' a , b , c \n', b'ac,b\n')
        self.check_shuffle(['join("",...),0--1'], b'a b\n', b' a b\n')

    def test_malformed_records(self):
        for order in ('-3', '0--3', 'join("",0,-3)', '3--1'):
            with self.subTest(order=order):
                command = shlex.join(['shuffle', order])
                result = shell(command, b'a b\n')
                self.assertEqual(result.returncode, 1)
                self.assertIn(b'needs at least', result.stderr)
                self.check_shuffle(['-p', order], b'a b\n', b'a b\n')
                self.check_shuffle(['-x', order], b'a b\n', b'')

    def test_bad_orders(self):
        for order in ('0,', '0---2', '0,,1', 'join("",)', 'join(0,1)',
                      'join("",0', 'join("",0))', 'join("" 0)', '0 1',
                      'join("",0),oops', '"unterminated', '!', '!foo', '!0-', '!!0',
                      '!join("",0)', '!...', '!"text"'):
            with self.subTest(order=order):
                result = shell(shlex.join(['shuffle', order]), b'a b\n')
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(b'bad <new-order>', result.stderr)

    def test_boundary_and_malformed_options(self):
        for args in (['-A<', '-Z>', '-a[', '-z]'],
                     ['--start=<', '--end=>', '--out-start=[', '--out-end=]']):
            self.check_shuffle([*args, '1,0'], b'<a b>\n', b'[b a]\n')
        self.check_shuffle(['--skip', '1'], b'a\na b\n', b'b\n')
        self.check_shuffle(['-x', '1'], b'a\na b\n', b'b\n')
        for option in ('-e', '--error'):
            result = shell(shlex.join(['shuffle', option, '1']), b'a\n')
            self.assertEqual(result.returncode, 1)
            self.assertIn(b'needs at least', result.stderr)
        for option in ('-S<', '-E>', '-s[', '-d', '--drop'):
            result = shell(shlex.join(['shuffle', option, '0']), b'a\n')
            self.assertEqual(result.returncode, 2)
            self.assertIn(b'unknown option', result.stderr)


if __name__ == '__main__':
    unittest.main()
