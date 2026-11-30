"""Run with python3 .vim/rainbow-test.py; uses the system Vim and no third-party plugins."""

import json
from pathlib import Path
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parent.parent


class RainbowTests(unittest.TestCase):
    def vim(self, filetype, lines, actions='', enabled=True):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            script = fr'''
set nocompatible
set runtimepath^={ROOT}/.vim
set runtimepath+={ROOT}/.vim/after
source {ROOT}/.vimrc
filetype plugin indent on
{f'source {ROOT}/.vim/plugin/rainbow-brackets.vim' if enabled else ''}
call setline(1, {json.dumps(lines)})
setfiletype {filetype}
syntax sync fromstart
{actions}
let result = {{'props': [], 'syntax': [], 'matches': getmatches(), 'errors': v:errors,
      \ 'pairs': get(b:, 'rainbow_pairs', {{}}), 'style': hlget('MatchParen')}}
for row in range(1, line('$'))
  call add(result.props, prop_list(row))
  let groups = []
  for col in range(1, strlen(getline(row)))
    call add(groups, synIDattr(synID(row, col, 1), 'name'))
  endfor
  call add(result.syntax, groups)
endfor
call writefile([json_encode(result)], '{path}/result.json')
qa!
'''
            (path / 'test.vim').write_text(script)
            run = subprocess.run(['vim', '-Nu', 'NONE', '-i', 'NONE', '-n', '-es',
                                  '-V1' + str(path / 'log'), '-S', str(path / 'test.vim')],
                                 capture_output=True, text=True, timeout=15)
            self.assertEqual(run.returncode, 0, run.stderr + (path / 'log').read_text())
            result = json.loads((path / 'result.json').read_text())
            self.assertEqual(result['errors'], [])
            return result

    def depths(self, result, row=0):
        return {prop['col']: int(prop['type'].removeprefix('RainbowBracket'))
                for prop in result['props'][row] if prop['type'].startswith('RainbowBracket')}

    def test_cycle_unicode_and_go_declarations(self):
        result = self.vim('go', ['func f() {', '  界 := outer(inner([]int{1}))', '}'])
        self.assertEqual(self.depths(result), {7: 0, 8: 0, 10: 0})
        self.assertEqual(list(self.depths(result, 1).values()), [1, 2, 3, 3, 3, 3, 2, 1])
        result = self.vim('python', ['([{([{([])}])}])'])
        self.assertEqual(list(self.depths(result).values())[:8], [0, 1, 2, 3, 4, 5, 0, 1])

    def test_literals_fstrings_and_comments(self):
        lines = ['value = """(ignored)', '[ignored]"""',
                 'f"{{escaped}} {outer([1])}" # (ignored)']
        result = self.vim('python', lines)
        self.assertEqual(self.depths(result), {})
        self.assertEqual(self.depths(result, 1), {})
        self.assertEqual(''.join(lines[2][col - 1] for col in self.depths(result, 2)), '{([])}')

    def test_shell_substitutions_arithmetic_and_syntax_preserved(self):
        lines = ['function f() {', '  echo "${name:-$(whoami)}" "(literal)"',
                 '  (( count = (count + 1) * 2 ))', '  diff <(sort file) <(sort other)',
                 '  # (comment)', '}']
        for ft in ['zsh', 'sh']:
            result = self.vim(ft, lines)
            baseline = self.vim(ft, lines, enabled=False)
            self.assertEqual(result['syntax'], baseline['syntax'])
            self.assertEqual(list(self.depths(result, 1).values()), [1, 2, 2, 1])
            self.assertEqual(list(self.depths(result, 2).values()), [1, 2, 3, 3, 2, 1])
            self.assertEqual(list(self.depths(result, 3).values()), [1, 1, 1, 1])
            self.assertEqual(self.depths(result, 4), {})

    def test_markdown_depth_resets_between_fences(self):
        lines = ['Text (ignored)', '```go', 'func f() {', '```', '```python',
                 'outer([1]) # (ignored)', '```', '```zsh', 'echo "$(whoami)"', '```']
        result = self.vim('markdown', lines)
        self.assertEqual(self.depths(result), {})
        self.assertEqual(list(self.depths(result, 5).values()), [0, 1, 1, 0])
        self.assertEqual(list(self.depths(result, 8).values()), [0, 0])
        self.assertEqual(result['syntax'], self.vim('markdown', lines, enabled=False)['syntax'])

    def test_edit_recomputes_ignored_brackets_and_clears_pair(self):
        actions = '''
call cursor(1, 7)
doautocmd CursorMoved
call setline(1, 'outer("[1]")')
doautocmd TextChanged
'''
        result = self.vim('python', ['outer([1])'], actions)
        self.assertEqual(self.depths(result), {6: 0, 12: 0})
        self.assertEqual(result['matches'], [])

    def test_edit_propagates_multiline_syntax_and_handles_inserted_lines(self):
        result = self.vim('python', ['value = 1', 'outer([1])', '"""', 'tail([2])'], '''
call setline(1, 'value = """')
doautocmd TextChanged
''')
        self.assertEqual(self.depths(result, 1), {})
        self.assertEqual(list(self.depths(result, 3).values()), [0, 1, 1, 0])
        result = self.vim('python', ['outer(', '[1])'], '''
call append(1, 'inner(')
call setline(3, '[1]))')
doautocmd TextChanged
''')
        self.assertEqual(list(self.depths(result, 2).values()), [2, 2, 1, 0])

    def test_leaving_code_clears_window_match_and_syntax_off_clears_colours(self):
        result = self.vim('python', ['outer([1])'], '''
call cursor(1, 7)
doautocmd CursorMoved
setlocal syntax=
''')
        self.assertEqual(result['props'], [[]])
        self.assertEqual(result['matches'], [])

    def test_matching_pair_and_style_after_colorscheme(self):
        for cursor, positions in [(7, [[1, 7, 1], [1, 9, 1]]),
                                  (10, [[1, 10, 1], [1, 6, 1]]),
                                  (11, [[1, 10, 1], [1, 6, 1]])]:
            result = self.vim('python', ['outer([1]) '], f'''
colorscheme catppuccin_mocha
call cursor(1, {cursor})
doautocmd CursorMoved
''')
            self.assertEqual(result['matches'][0]['pos1'], positions[0])
            self.assertEqual(result['matches'][0]['pos2'], positions[1])
            style = result['style'][0]
            self.assertEqual(style['guibg'], '#45475a')
            self.assertTrue(style['gui']['bold'])
            self.assertNotIn('guifg', style)

    def test_split_windows_only_highlight_the_active_cursor(self):
        result = self.vim('python', ['outer([1])'], '''
call cursor(1, 7)
doautocmd CursorMoved
let first = win_getid()
split
let second = win_getid()
call assert_equal([], getmatches(first))
call assert_equal(1, len(getmatches(second)))
wincmd p
call assert_equal([], getmatches(second))
''')
        self.assertEqual(len(result['matches']), 1)

    def test_other_text_properties_survive_a_rescan(self):
        result = self.vim('python', ['outer([1])'], '''
call prop_type_add('ExternalHighlight', {'highlight': 'String'})
call prop_add(1, 7, {'type': 'ExternalHighlight', 'length': 1})
doautocmd Syntax
''')
        self.assertEqual(len([p for p in result['props'][0]
                              if p['type'] == 'ExternalHighlight']), 1)


if __name__ == '__main__':
    unittest.main()
