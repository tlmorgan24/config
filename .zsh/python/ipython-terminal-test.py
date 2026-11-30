"""Exercise editing through prompt_toolkit's real terminal parser and application."""

import asyncio
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from prompt_toolkit import PromptSession
from prompt_toolkit.input import create_pipe_input
from prompt_toolkit.key_binding import KeyBindings, merge_key_bindings
from prompt_toolkit.output import DummyOutput
from prompt_toolkit.styles import Style
from pygments.token import Token

from ipython_terminal import TerminalConfig, editing_bindings


class EditingTests(unittest.IsolatedAsyncioTestCase):
    async def edit(self, text, keys):
        with create_pipe_input() as pipe:
            stop = KeyBindings()

            @stop.add('c-]')
            def finish(event):
                buffer = event.current_buffer
                event.app.exit(result=(buffer.text, buffer.cursor_position,
                                       buffer.document.selection_range()
                                       if buffer.selection_state else None))

            session = PromptSession(input=pipe, output=DummyOutput(),
                                    key_bindings=merge_key_bindings([editing_bindings(None), stop]))
            task = asyncio.create_task(session.prompt_async(default=text))
            await asyncio.sleep(.01)
            pipe.send_text(keys)
            await asyncio.sleep(.05)
            pipe.send_text('\x1d')
            return await asyncio.wait_for(task, timeout=3)

    async def test_selection_replacement_and_unicode(self):
        self.assertEqual(await self.edit('hello', '\x1b[1;2D\x1b[1;2D界'), ('hel界', 4, None))
        self.assertEqual(await self.edit('hello', '\x1b[1;2D\x7f'), ('hell', 4, None))
        self.assertEqual(await self.edit('hello', '\x1b[1;2D\x1b[1;2D\x1b[D'),
                         ('hello', 3, None))
        self.assertEqual(await self.edit('hello', '\x1b[1;2D\x1b[C'), ('hello', 5, None))

    async def test_custom_cmd_selection_and_navigation(self):
        self.assertEqual(await self.edit('first\nsecond', '\x1b[1;10D!'), ('first\n!', 7, None))
        self.assertEqual(await self.edit('first\nsecond', '\x1b[1;10A!'), ('!', 1, None))
        self.assertEqual(await self.edit('first\nsecond', '\x1b[1;9A\x1b[1;10C!'),
                         ('!\nsecond', 1, None))
        self.assertEqual(await self.edit('first\nsecond', '\x1b[1;9A\x1b[1;10B!'), ('!', 1, None))
        self.assertEqual(await self.edit('first\nsecond', '\x1b[1;9A\x1b[1;9B!'),
                         ('first\nsecond!', 13, None))

    async def test_word_boundaries_match_zsh_paths(self):
        self.assertEqual(await self.edit('folder/file-name.py', '\x1b[1;4DX'), ('folder/X', 8, None))
        self.assertEqual(await self.edit('folder/file.py', '\x1bb!'), ('folder/!file.py', 8, None))
        self.assertEqual(await self.edit('folder/file.py', '\x1b\x7f'), ('folder/', 7, None))

    async def test_vertical_selection_at_first_and_last_line(self):
        self.assertEqual(await self.edit('first\nsecond', '\x1b[1;2A\x1b[1;2AX'), ('X', 1, None))
        self.assertEqual(await self.edit('first\nsecond', '\x1b[1;9A\x1b[1;2B\x1b[1;2BX'),
                         ('X', 1, None))

    async def test_delete_line_and_undo_redo(self):
        self.assertEqual(await self.edit('first\nsecond', '\x15'), ('first\n', 6, None))
        self.assertEqual(await self.edit('hello', '\x1b[1;10DX\x1f'), ('hello', 0, None))
        self.assertEqual(await self.edit('hello', '\x1b[1;10DX\x1f\x1b/'), ('X', 1, None))

    async def test_paste_replaces_selection(self):
        self.assertEqual(await self.edit('hello', '\x1b[1;10D\x1b[200~a\nb\x1b[201~'),
                         ('a\nb', 3, None))

    async def test_system_clipboard_copy_preserves_selection_and_cut_deletes(self):
        with patch('ipython_terminal.subprocess.run') as run:
            self.assertEqual(await self.edit('hello', '\x1b[1;4D\x1b[99;9u'),
                             ('hello', 0, (0, 5)))
            run.assert_called_once_with(['pbcopy'], input='hello', text=True, check=True)
        with patch('ipython_terminal.subprocess.run') as run:
            self.assertEqual(await self.edit('hello', '\x1b[1;4D\x1b[120;9u'), ('', 0, None))
            run.assert_called_once_with(['pbcopy'], input='hello', text=True, check=True)

    async def test_external_editor_replaces_only_selection_without_submitting(self):
        def edit_file(command):
            path = Path(command[-1])
            self.assertEqual(path.suffix, '.py')
            self.assertEqual(path.read_text(), 'second')
            path.write_text('edited\n')
            return 0

        with patch('ipython_terminal.subprocess.call', side_effect=edit_file):
            self.assertEqual(await self.edit('first\nsecond', '\x1b[1;10D\x1b[101;9u'),
                             ('first\nedited', 12, None))


class ThemeTests(unittest.TestCase):
    def test_terminal_config_restores_session(self):
        session = SimpleNamespace(key_bindings=KeyBindings(), color_depth=None, style=Style([]))
        ip = SimpleNamespace(pt_app=session, highlighting_style_overrides={}, colors='neutral')
        original_bindings, original_style = session.key_bindings, session.style
        config = TerminalConfig(ip)
        self.assertEqual(ip.highlighting_style_overrides[Token.Keyword], '#cba6f7')
        self.assertEqual(ip.highlighting_style_overrides[Token.Literal.String], '#a6e3a1')
        self.assertEqual(session.style.get_attrs_for_style_str('class:selected').bgcolor, '45475a')
        config.close()
        self.assertEqual(ip.highlighting_style_overrides, {})
        self.assertIs(session.key_bindings, original_bindings)
        self.assertIs(session.style, original_style)


if __name__ == '__main__':
    unittest.main()
