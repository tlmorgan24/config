#!/usr/bin/env python3
"""Exercise Git history searches through the shell wrapper."""
import os
from pathlib import Path
import shlex
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
SOURCE = 'alias rg="rg --engine=auto"\nsource ' + shlex.quote(str(HERE / 'rg.zsh')) + '\n'


class GitSearch(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.cwd = Path(self.temp.name)
        self.git('init', '-q')
        self.git('config', 'user.name', 'Test')
        self.git('config', 'user.email', 'test@example.com')
        (self.cwd / 'notes.txt').write_text('Old needle\n# keep\n# downloaded\n')
        self.git('add', '.')
        self.git('commit', '-qm', 'First change')
        (self.cwd / 'notes.txt').write_text('New needle\n')
        self.git('add', '.')
        self.git('commit', '-qm', 'Second change')

    def git(self, *args):
        return subprocess.run(['git', *args], cwd=self.cwd, check=True, capture_output=True)

    def run_rg(self, *args, data=b''):
        env = dict(os.environ)
        env.pop('RIPGREP_CONFIG_PATH', None)
        return subprocess.run(['zsh', '-f', '-c', SOURCE + shlex.join(['rg', *args])],
                              cwd=self.cwd, input=data, capture_output=True, env=env)

    def test_additions_removals_and_order(self):
        result = self.run_rg('--git', '-i', 'needle')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(b'commit ', result.stdout)
        self.assertLess(result.stdout.index(b'Second change'), result.stdout.index(b'First change'))
        self.assertIn(b'diff --git a/notes.txt b/notes.txt', result.stdout)
        self.assertIn(b'-Old needle\n', result.stdout)
        self.assertIn(b'+New needle\n', result.stdout)

    def test_all_includes_unreferenced_commits(self):
        blob = subprocess.run(['git', 'hash-object', '-w', '--stdin'], cwd=self.cwd,
                              input=b'unreferenced phrase\n', capture_output=True, check=True).stdout.strip()
        tree = subprocess.run(['git', 'mktree'], cwd=self.cwd,
                              input=b'100644 blob ' + blob + b'\torphan.txt\n',
                              capture_output=True, check=True).stdout.strip()
        commit = subprocess.run(['git', 'commit-tree', tree.decode(), '-m', 'Orphan commit'],
                                cwd=self.cwd, capture_output=True, check=True).stdout.strip()
        self.assertEqual(self.run_rg('--git', 'unreferenced').returncode, 1)
        for args in (('--git-all', 'unreferenced'),
                     ('--prose', '--git-all', 'unreferenced phrase')):
            result = self.run_rg(*args)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn(commit, result.stdout)
            self.assertIn(b'+unreferenced phrase\n', result.stdout)
        self.assertEqual(self.run_rg('--git-all', 'needle').returncode, 0)
        self.assertEqual(self.run_rg('--git', '--git-all', 'needle').returncode, 2)
        result = self.run_rg('-e', '--git-all', data=b'--git-all\n')
        self.assertEqual((result.returncode, result.stdout), (0, b'--git-all\n'))
        (self.cwd / '--git-all').write_text('literal\n')
        result = self.run_rg('--', 'literal', '--git-all')
        self.assertEqual((result.returncode, result.stdout), (0, b'literal\n'))

    def test_colour_and_match_highlighting(self):
        result = self.run_rg('--git', '--color=always', 'needle')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(b'\x1b[31m-Old ', result.stdout)
        self.assertIn(b'\x1b[32m+New ', result.stdout)
        self.assertIn(b'\x1b[33mneedle', result.stdout)
        self.assertIn(b'\x1b[0m\x1b[31m', result.stdout)
        plain = self.run_rg('--git', '--color=never', 'needle')
        self.assertNotIn(b'\x1b[', plain.stdout)
        self.assertNotIn(b'\x1b[', self.run_rg('--git', 'needle').stdout)
        prose = self.run_rg('--git', '--prose', '--color=always', 'keep downloaded')
        self.assertEqual(prose.returncode, 0, prose.stderr)
        self.assertIn(b'\x1b[33m', prose.stdout)

    def test_prose_and_literal_flag_values(self):
        for args in (('--git', '--prose', 'keep downloaded'),
                     ('--prose', '--git', 'keep downloaded')):
            result = self.run_rg(*args)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn(b'+# keep\n+# downloaded\n', result.stdout)
            self.assertIn(b'-# keep\n-# downloaded\n', result.stdout)
        result = self.run_rg('-e', '--git', data=b'--git\n')
        self.assertEqual((result.returncode, result.stdout), (0, b'--git\n'))
        (self.cwd / '--git').write_text('literal\n')
        result = self.run_rg('--', 'literal', '--git')
        self.assertEqual((result.returncode, result.stdout), (0, b'literal\n'))

    def test_errors_and_no_match(self):
        self.assertEqual(self.run_rg('--git', 'absent').returncode, 1)
        for args in (('--git', '['), ('--git', '--json', 'needle'),
                     ('--git', 'needle', 'notes.txt'), ('--git', '-f', '-')):
            result = self.run_rg(*args)
            self.assertEqual(result.returncode, 2, (args, result.stderr))
            self.assertTrue(result.stderr)


if __name__ == '__main__':
    unittest.main()
