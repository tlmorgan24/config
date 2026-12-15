#!/usr/bin/env python3
"""Exercise wrapped prose searches against real ripgrep, including native argument handling."""
import json
import os
from pathlib import Path
import shlex
import subprocess
import tempfile
import unittest


HERE = Path(__file__).resolve().parent
SOURCE = 'alias rg="rg -P"\nsource ' + shlex.quote(str(HERE / 'rg.zsh')) + '\n'


def run(args, data=b'', cwd=None):
    env = dict(os.environ)
    env.pop('RIPGREP_CONFIG_PATH', None)
    return subprocess.run(['zsh', '-f', '-c', SOURCE + 'eval ' + shlex.quote(shlex.join(['rg', *args]))],
                          input=data, capture_output=True, cwd=cwd, env=env)


class Prose(unittest.TestCase):
    def test_prose_honours_regex_engine(self):
        data = b'# keep\n# downloaded\n'
        for engine in ('default', 'pcre2', 'auto'):
            result = run(['--prose', '--engine=' + engine, 'keep downloaded'], data)
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, data, b''))
        result = run(['--prose', '--engine=default', r'(keep) \1'], b'keep keep\n')
        self.assertEqual(result.returncode, 2)
        result = run(['--prose', '--engine=auto', r'(keep) \1'], b'keep keep\n')
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'keep keep\n', b''))

    def test_wrapped_comments_and_plain_prose(self):
        for prefix in ('#', '##', '//', '///', '//!', '--', ';', '%', '*', '>', ''):
            for newline in ('\n', '\r\n'):
                with self.subTest(prefix=prefix, newline=newline):
                    data = f'  {prefix}   keep{newline}\t{prefix}   downloaded\n'.encode()
                    result = run(['--prose', 'keep downloaded'], data)
                    self.assertEqual((result.returncode, result.stdout, result.stderr),
                                     (0, data, b''))

    def test_multiple_wraps_and_horizontal_spacing(self):
        data = b'# keep\n# downloaded\n# files\n'
        result = run(['--prose', 'keep downloaded files'], data)
        self.assertEqual((result.returncode, result.stdout), (0, data))
        result = run(['--prose', 'keep downloaded'], b'keep\t  downloaded\n')
        self.assertEqual(result.returncode, 0)

    def test_paragraph_boundaries_and_intervening_code(self):
        for data in (b'# keep\n\n# downloaded\n', b'# keep\n#\n# downloaded\n',
                     b'//! keep\n//!\n//! downloaded\n',
                     b'# keep\nrun()\n# downloaded\n', b'keepdownloaded\n'):
            with self.subTest(data=data):
                result = run(['--prose', 'keep downloaded'], data)
                self.assertEqual((result.returncode, result.stdout, result.stderr), (1, b'', b''))

    def test_regexes_and_fixed_strings(self):
        cases = [
            (['--prose', r'\bkeep (downloaded|cached)\b'], b'# keep\n# cached\n'),
            (['--prose', r'keep[ ]downloaded'], b'keep downloaded\n'),
            (['--prose', r'keep[[:blank:] ]downloaded'], b'keep\tdownloaded\n'),
            (['--prose', r'keep\ downloaded'], b'keep downloaded\n'),
            (['--prose', r'\Qkeep [downloaded]\E'], b'# keep\n# [downloaded]\n'),
            (['--prose', '-F', 'keep [downloaded]'], b'# keep\n# [downloaded]\n'),
            (['--prose', '-F', '--no-fixed-strings', 'keep (downloaded)'],
             b'# keep\n# downloaded\n'),
        ]
        for args, data in cases:
            with self.subTest(args=args):
                result = run(args, data)
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, data, b''))
        result = run(['--prose', '-F', 'keep [downloaded]'], b'keep downloaded\n')
        self.assertEqual(result.returncode, 1)

    def test_options_multiple_patterns_and_stdin(self):
        data = b'# KEEP\n# downloaded\n'
        for args in (['--prose', '-in', 'keep downloaded'],
                     ['-inekeep downloaded', '--prose'],
                     ['--regexp=absent', '--prose', '--regexp', 'KEEP downloaded', '-n'],
                     ['--prose', '--color', 'never', '-n', 'KEEP downloaded', '-']):
            with self.subTest(args=args):
                result = run(args, data)
                self.assertEqual((result.returncode, result.stdout, result.stderr),
                                 (0, b'1:# KEEP\n2:# downloaded\n', b''))

    def test_original_paths_and_json_offsets(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'comment.py'
            data = '# café\n  # keep\n  # downloaded\n'
            path.write_text(data)
            result = run(['--prose', '--json', 'keep downloaded', str(path)])
            self.assertEqual(result.returncode, 0, result.stderr)
            match = next(json.loads(line)['data'] for line in result.stdout.splitlines()
                         if json.loads(line)['type'] == 'match')
            self.assertEqual(match['path']['text'], str(path))
            self.assertEqual(match['line_number'], 2)
            self.assertEqual(match['absolute_offset'], len('# café\n'.encode()))
            self.assertEqual(match['submatches'][0]['match']['text'], 'keep\n  # downloaded')

    def test_pattern_files(self):
        with tempfile.TemporaryDirectory() as directory:
            pattern = Path(directory) / 'patterns'
            pattern.write_text('absent phrase\nkeep downloaded\n')
            data = b'# keep\n# downloaded\n'
            result = run(['--prose', '-f', str(pattern)], data)
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, data, b''))
            path = Path(directory) / 'input'
            path.write_bytes(data)
            result = run(['--prose', '-f-', str(path)], b'keep downloaded\n')
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, data, b''))
            pattern.write_bytes(b'')
            result = run(['--prose', '-f', str(pattern)], data)
            self.assertEqual(result.returncode, 1)

    def test_prose_as_option_value_or_path(self):
        with tempfile.TemporaryDirectory() as directory:
            (Path(directory) / '--prose').write_bytes(b'keep downloaded\n')
            for args in (['--', 'keep downloaded', '--prose'],
                         ['-e', 'keep downloaded', '--', '--prose']):
                result = run(args, cwd=directory)
                self.assertEqual((result.returncode, result.stdout, result.stderr),
                                 (0, b'keep downloaded\n', b''))
            result = run(['-e', '--prose'], b'--prose\n')
            self.assertEqual((result.returncode, result.stdout), (0, b'--prose\n'))
            result = run(['--prose', '-e', 'keep downloaded', '--', '--prose'], cwd=directory)
            self.assertEqual(result.returncode, 0, result.stderr)
        result = run(['--prose', '--replace', '--prose', 'keep downloaded'],
                     b'# keep\n# downloaded\n')
        self.assertEqual((result.returncode, result.stdout), (0, b'# --prose\n'))

    def test_native_searches_and_errors(self):
        result = run(['keep downloaded'], b'# keep\n# downloaded\n')
        self.assertEqual((result.returncode, result.stdout, result.stderr), (1, b'', b''))
        result = run([r'(keep) \1'], b'keep keep\n')  # Preserve the PCRE alias.
        self.assertEqual(result.returncode, 0, result.stderr)
        for args in (['--prose', '['], ['--prose', '-e'], ['--prose', '-f', '/absent/file']):
            result = run(args)
            self.assertEqual(result.returncode, 2)
            self.assertTrue(result.stderr)


if __name__ == '__main__':
    unittest.main()
