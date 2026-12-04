"""Exercise real terminal key input in Vim and ZLE: python3 .local/share/text-editing/editors-test.py."""
import json
import os
from pathlib import Path
import pty
import select
import subprocess
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[3]


class Terminal:
    def __init__(self, argv, env):
        self.master, slave = pty.openpty()
        self.process = subprocess.Popen(argv, stdin=slave, stdout=slave, stderr=slave,
                                        env={**os.environ, 'TERM': 'xterm-256color', **env})
        os.close(slave)
        self.output = b''

    def send(self, text):
        os.write(self.master, text.encode())

    def until(self, condition):
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            if condition():
                return
            if select.select([self.master], [], [], .03)[0]:
                try:
                    self.output += os.read(self.master, 65536)
                except OSError:
                    break
        raise AssertionError(self.output.decode(errors='replace')[-4000:])

    def close(self):
        self.process.terminate()
        try:
            self.process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        os.close(self.master)


class VimTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.build = tempfile.TemporaryDirectory(prefix='text-editing-test-')
        cls.analyser = str(Path(cls.build.name) / 'comment-analysis')
        subprocess.run(['go', 'build', '-o', cls.analyser, './cmd/comment-analysis'],
                       cwd=ROOT / 'comment-format', check=True, capture_output=True)

    @classmethod
    def tearDownClass(cls):
        cls.build.cleanup()

    def run_keys(self, lines, keys, filetype='plaintext', column=1):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            result = path / 'result'
            script = fr'''
set nocompatible
set noswapfile
set ttimeoutlen=50
source {ROOT}/.vim/plugin/text-editing.vim
call setline(1, {json.dumps(lines, ensure_ascii=False)})
setfiletype {filetype}
call cursor(1, {column})
function! Capture()
  call writefile([json_encode({{'mode': mode(), 'cursor': getpos('.'),
        \ 'anchor': getpos('v'), 'lines': getline(1,'$'), 'messages': execute('messages')}})], '{result}', 'a')
endfunction
nnoremap <F12> <Cmd>call Capture()<CR>
xnoremap <F12> <Cmd>call Capture()<CR>
inoremap <F12> <Cmd>call Capture()<CR>
call writefile(['ready'], '{path}/ready')
'''
            (path / 'script').write_text(script)
            terminal = Terminal(['vim', '-Nu', 'NONE', '-i', 'NONE', '-n', '-S', str(path / 'script')], {
                'COMMENT_FORMAT_CONFIG': str(ROOT / 'comment-format/config.jsonc'),
                'TEXT_EDITING_ANALYSER': self.analyser,
            })
            try:
                terminal.until(lambda: (path / 'ready').exists())
                for count, key in enumerate(keys, 1):
                    terminal.send(key + '\x1b[24~')
                    terminal.until(lambda: result.exists() and len(result.read_text().splitlines()) >= count)
                return [json.loads(line) for line in result.read_text().splitlines()]
            finally:
                terminal.close()

    def test_expansion_shrink_and_wrapping(self):
        results = self.run_keys(['fn([hello])'], ['\x1b[1;7A', '\x1b[1;7A', '\x1b[1;7B', '['], column=6)
        self.assertEqual([(r['mode'], r['anchor'][2], r['cursor'][2]) for r in results[:3]],
                         [('v', 5, 9), ('v', 4, 10), ('v', 5, 9)])
        self.assertEqual(results[-1]['lines'], ['fn([[hello]])'])
        self.assertEqual(results[-1]['mode'], 'i')
        results = self.run_keys(['fn([hello])'], ['viw', '[', 'X'], column=6)
        self.assertEqual(results[-1]['lines'], ['fn([[hello]X])'])

    def test_all_opening_punctuation_wraps_without_replacing(self):
        for opening, closing in [('(', ')'), ('[', ']'), ('{', '}'), ("'", "'"), ('"', '"'), ('`', '`')]:
            with self.subTest(opening=opening):
                results = self.run_keys(['hello'], ['vllll', opening, 'X'])
                self.assertEqual(results[1]['lines'], [opening + 'hello' + closing])
                self.assertEqual(results[-1]['lines'], [opening + 'hello' + closing + 'X'])
                self.assertEqual(results[-1]['mode'], 'i')

    def test_unicode_and_restore_initial_cursor(self):
        results = self.run_keys(['界([😀hello])'], ['\x1b[1;7A', '\x1b[1;7B'], column=11)
        self.assertEqual(results[0]['anchor'][2], 6)
        self.assertEqual(results[1]['cursor'][2], 11)
        self.assertEqual(results[1]['mode'], 'n')

    def test_comment_paragraphs(self):
        results = self.run_keys(['# first', '# second', '#', '# next', 'code()'],
                                ['\x1b[1;3B', '\x1b[1;4B', '\x1b[1;3A'], 'python', 3)
        self.assertEqual(results[0]['cursor'][1:3], [2, 8])
        self.assertEqual(results[1]['cursor'][1:3], [4, 6])
        self.assertEqual(results[1]['mode'], 'v')
        self.assertEqual(results[2]['cursor'][1:3], [4, 3])

    def test_swap_duplicate_selection_and_undo(self):
        results = self.run_keys(['one', 'two', 'three', 'four'],
                                ['Vj\x1b[1;13B', '\x1b[1;15B', '\x1bu'])
        self.assertEqual(results[0]['lines'], ['three', 'one', 'two', 'four'])
        self.assertEqual(results[0]['mode'], 'V')
        self.assertEqual(results[1]['lines'], ['three', 'one', 'two', 'one', 'two', 'four'])
        self.assertEqual(results[1]['cursor'][1], 5)
        self.assertEqual(results[2]['lines'], results[0]['lines'])

    def test_repeated_paragraph_movement_and_multiline_wrapping(self):
        results = self.run_keys(['# first', '# second', '#', '# next'],
                                ['\x1b[1;3B', '\x1b[1;3B'], 'python', 3)
        self.assertEqual([r['cursor'][1:3] for r in results], [[2, 8], [4, 6]])
        results = self.run_keys(['(', '  hello', ')'], ['jll\x1b[1;7A', '['])
        self.assertEqual(results[-1]['lines'], ['([', '  hello', '])'])

    def test_reversed_selection_and_movement_invalidate_history(self):
        results = self.run_keys(['fn([hello])'],
                                ['vhhh', '\x1b[1;7A', '\x1b[1;7B'], column=9)
        self.assertEqual(results[1]['cursor'][2], 5)
        self.assertEqual(results[1]['anchor'][2], 9)
        self.assertEqual(results[2]['cursor'][2], 6)
        results = self.run_keys(['fn([hello])'],
                                ['\x1b[1;7A', 'l', 'h', '\x1b[1;7B'], column=6)
        self.assertEqual(results[-1]['mode'], 'v')
        self.assertEqual(results[-1]['cursor'][2], 9)

    def test_insert_mode_movement_and_line_operations(self):
        results = self.run_keys(['one', '', 'two'], ['i\x1b[1;3B', '\x1b[1;15B', '\x1b[1;13B'])
        self.assertEqual(results[0]['mode'], 'i')
        self.assertEqual(results[0]['cursor'][1:3], [1, 4])
        self.assertEqual(results[1]['lines'], ['one', 'one', '', 'two'])
        self.assertEqual(results[2]['mode'], 'i')
        self.assertEqual(results[2]['lines'], ['one', '', 'one', 'two'])


class ZshTests(unittest.TestCase):
    def test_selection_expansion_wrapping_and_shrink(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            result = path / 'result'
            (path / '.zshrc').write_text(f'''
PS1='ready> '
bindkey -e
source {ROOT}/.zsh/line-editing.zsh
seed() {{ BUFFER='echo (界[hello])'; CURSOR=10; MARK=0; REGION_ACTIVE=0; }}
reverse_selection() {{ BUFFER='echo (界[hello])'; CURSOR=8; MARK=13; REGION_ACTIVE=1; }}
capture() {{ print -rn -- "$BUFFER"$'\\0'"$CURSOR $MARK $REGION_ACTIVE"$'\\0' >> {result}; }}
zle -N seed
zle -N reverse_selection
zle -N capture
bindkey $'\\e[23~' seed
bindkey $'\\e[21~' reverse_selection
bindkey $'\\e[24~' capture
''')
            terminal = Terminal(['zsh', '-d', '-i'], {'ZDOTDIR': str(path)})
            try:
                terminal.until(lambda: b'ready>' in terminal.output)
                terminal.send('\x1b[23~\x1b[1;7A\x1b[24~\x1b[1;7B\x1b[24~')
                terminal.until(lambda: result.exists() and result.read_bytes().count(b'\0') >= 4)
                values = result.read_bytes().decode().split('\0')
                self.assertEqual(values[:4], ['echo (界[hello])', '13 8 1', 'echo (界[hello])', '10 0 0'])
                # Capturing/copying keeps history; restore the selection before wrapping it.
                terminal.send('\x1b[1;7A[\x1b[24~')
                terminal.until(lambda: result.read_bytes().count(b'\0') >= 6)
                values = result.read_bytes().decode().split('\0')
                self.assertEqual(values[4:6], ['echo (界[[hello]])', '15 15 0'])
                terminal.send('X\x1b[24~')
                terminal.until(lambda: result.read_bytes().count(b'\0') >= 8)
                values = result.read_bytes().decode().split('\0')
                self.assertEqual(values[6:8], ['echo (界[[hello]X])', '16 15 0'])
                terminal.send('\x1b[23~\x1b[1;7A\x1b[1;7A\x1b[1;7B\x1b[1;7B\x1b[24~')
                terminal.until(lambda: result.read_bytes().count(b'\0') >= 10)
                values = result.read_bytes().decode().split('\0')
                self.assertEqual(values[8:10], ['echo (界[hello])', '10 0 0'])
                terminal.send('\x1b[21~(X\x1b[24~')
                terminal.until(lambda: result.read_bytes().count(b'\0') >= 12)
                values = result.read_bytes().decode().split('\0')
                self.assertEqual(values[10:12], ['echo (界[(hello)X])', '16 15 0'])
            finally:
                terminal.close()


if __name__ == '__main__':
    unittest.main()
