"""Run with python3 .zsh/bak-test.py (requires zsh)."""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest


FILESYSTEM = Path(__file__).resolve().with_name('filesystem.zsh')


class Backups(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name).resolve() / 'home'
        self.work = self.home / 'work'
        self.work.mkdir(parents=True)
        (self.work / 'notes.txt').write_text('original\n')
        self.env = dict(os.environ, HOME=str(self.home))

    def shell(self, script, *args):
        return subprocess.run(
            ['zsh', '-f', '-c', 'source "$1"\nshift\n' + script,
             'bak-test', str(FILESYSTEM), *map(str, args)],
            cwd=self.work, env=self.env, capture_output=True, text=True,
        )

    def successful(self, script, *args):
        result = self.shell(script, *args)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout

    def test_current_directory(self):
        (self.work / '.hidden').write_text('hidden')
        destination = Path(self.successful('bak').strip())
        self.assertEqual(destination.parent, self.home / 'backups')
        self.assertRegex(destination.name, r'^\d{2}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_work$')
        self.assertEqual((destination / 'notes.txt').read_text(), 'original\n')
        self.assertEqual((destination / '.hidden').read_text(), 'hidden')

    def test_multiple_files_and_directories(self):
        folder = self.work / 'a folder'
        folder.mkdir()
        (folder / 'child').write_text('child')
        (self.work / '-file').write_text('dash')
        paths = self.successful('bak -- "$@"', '-file', folder, 'notes.txt').splitlines()
        self.assertEqual(len(paths), 3)
        for path in map(Path, paths):
            self.assertEqual(path.parent, self.home / 'backups/work')
        self.assertEqual(Path(paths[0]).read_text(), 'dash')
        self.assertEqual((Path(paths[1]) / 'child').read_text(), 'child')
        self.assertEqual(Path(paths[2]).read_text(), 'original\n')

    def test_failure_continues_and_returns_failure(self):
        result = self.shell('bak missing notes.txt')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('missing', result.stderr)
        self.assertEqual(Path(result.stdout.strip()).read_text(), 'original\n')

    def test_collisions_preserve_existing_file_and_directory(self):
        for source in ('notes.txt', '.'):
            with self.subTest(source=source):
                result = self.shell('bak "$1" "$1"', source)
                self.assertNotEqual(result.returncode, 0)
                paths = result.stdout.splitlines()
                self.assertEqual(len(paths), 1)
                destination = Path(paths[0])
                copied = destination / 'notes.txt' if destination.is_dir() else destination
                self.assertEqual(copied.read_text(), 'original\n')

    def test_unsafe_sources(self):
        backups = self.home / 'backups'
        backups.mkdir()
        (backups / 'file').write_text('backup')
        nested = self.work / 'nested'
        nested.mkdir()
        (backups / 'work').symlink_to(nested, target_is_directory=True)
        for source in (self.home, self.home.parent, backups, backups / 'file', nested):
            with self.subTest(source=source):
                result = self.shell('bak "$1"', source)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, '')
        self.assertEqual((self.work / 'notes.txt').read_text(), 'original\n')

    def test_execute_inherits_functions_aliases_and_preserves_arguments(self):
        (self.home / 'backups').mkdir()
        arguments = ['a b', '', "quote'", '$(touch INJECTED)', '; touch INJECTED', '*', 'GLOBAL']
        script = '''
show() { print -r -- "$PWD"; printf '<%s>\\n' "$@"; }
alias view='show prefix'
alias -g GLOBAL='expanded'
bak -x view "$@"
print -r -- "$PWD"
'''
        output = self.successful(script, *arguments).splitlines()
        self.assertEqual(output, [str(self.home / 'backups'), '<prefix>',
                                  *[f'<{arg}>' for arg in arguments], str(self.work)])
        self.assertFalse((self.home / 'backups/INJECTED').exists())
        self.assertEqual(self.successful('bak -x pwd').strip(), str(self.home / 'backups'))
        self.assertEqual(self.shell('bak -x false').returncode, 1)

    def test_execute_errors(self):
        self.assertNotEqual(self.shell('bak -x').returncode, 0)
        self.assertNotEqual(self.shell('bak -x pwd').returncode, 0)
        self.assertNotEqual(self.shell('bak -unknown').returncode, 0)


if __name__ == '__main__':
    unittest.main()
