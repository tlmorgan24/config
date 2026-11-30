"""Exercise editing through prompt_toolkit's real terminal parser and application."""

import asyncio
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from prompt_toolkit import PromptSession
from prompt_toolkit.document import Document
from prompt_toolkit.input import create_pipe_input
from prompt_toolkit.key_binding import KeyBindings, merge_key_bindings
from prompt_toolkit.output import DummyOutput
from prompt_toolkit.styles import Style
from prompt_toolkit.layout.processors import HighlightMatchingBracketProcessor, TransformationInput
from IPython.terminal.ptutils import IPythonPTLexer
from pygments.token import Token

from ipython_terminal import BRACKET_COLOURS, MOCHA_UI, RainbowBrackets, TerminalConfig, editing_bindings


class EditingTests(unittest.IsolatedAsyncioTestCase):
    async def test_rainbow_in_the_real_prompt_renderer(self):
        with create_pipe_input() as pipe:
            session = PromptSession(input=pipe, output=DummyOutput(), lexer=IPythonPTLexer(),
                                    key_bindings=KeyBindings(),
                                    input_processors=[HighlightMatchingBracketProcessor()])
            config = TerminalConfig(SimpleNamespace(pt_app=session,
                                                    highlighting_style_overrides={}, colors='neutral'))
            task = asyncio.create_task(session.prompt_async(default='outer([1])'))
            try:
                await asyncio.sleep(.05)
                screen = session.app.renderer._last_screen
                self.assertIsNotNone(screen)
                for col in [5, 9]:
                    style = screen.data_buffer[0][col].style
                    self.assertIn(BRACKET_COLOURS[0], style)
                    self.assertIn('class:matching-bracket', style)
                pipe.send_text('\r')
                self.assertEqual(await asyncio.wait_for(task, 3), 'outer([1])')
            finally:
                if not task.done():
                    task.cancel()
                    await asyncio.gather(task, return_exceptions=True)
                config.close()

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
    def test_prompt_options_are_patched_and_restored(self):
        for inherited in [False, True]:
            class Shell(SimpleNamespace):
                def _extra_prompt_options(self):
                    return {'lexer': IPythonPTLexer(),
                            'input_processors': [HighlightMatchingBracketProcessor()],
                            'multiline': True}

            ip = Shell(pt_app=SimpleNamespace(key_bindings=KeyBindings(), color_depth=None,
                                             style=Style([]), input_processors=[],
                                             lexer=IPythonPTLexer()),
                       highlighting_style_overrides={}, colors='neutral')
            if not inherited:
                ip._extra_prompt_options = ip._extra_prompt_options
            original = ip._extra_prompt_options
            config = TerminalConfig(ip)
            for _ in range(2):
                options = ip._extra_prompt_options()
                self.assertTrue(options['multiline'])
                self.assertEqual(len(options['input_processors']), 1)
                self.assertIsInstance(options['input_processors'][0], RainbowBrackets)
                self.assertIs(options['input_processors'][0].lexer, options['lexer'])
            config.close()
            self.assertEqual(ip._extra_prompt_options, original)
            self.assertEqual('_extra_prompt_options' in vars(ip), not inherited)

    def test_terminal_config_restores_session(self):
        processors = [HighlightMatchingBracketProcessor()]
        session = SimpleNamespace(key_bindings=KeyBindings(), color_depth=None, style=Style([]),
                                  input_processors=processors, lexer=IPythonPTLexer())
        ip = SimpleNamespace(pt_app=session, highlighting_style_overrides={}, colors='neutral',
                             autosuggestions_provider='NavigableAutoSuggestFromHistory',
                             confirm_exit=True)
        original_bindings, original_style = session.key_bindings, session.style
        config = TerminalConfig(ip)
        self.assertEqual(ip.highlighting_style_overrides[Token.Keyword], '#cba6f7')
        self.assertEqual(ip.highlighting_style_overrides[Token.Prompt], '#cba6f7')
        self.assertEqual(ip.highlighting_style_overrides[Token.OutPrompt], '#a6e3a1')
        self.assertEqual(ip.highlighting_style_overrides[Token.OutPromptNum], '#a6e3a1')
        self.assertIsNone(ip.autosuggestions_provider)
        self.assertFalse(ip.confirm_exit)
        self.assertEqual(ip.highlighting_style_overrides[Token.Literal.String], '#a6e3a1')
        self.assertEqual(session.style.get_attrs_for_style_str('class:selected').bgcolor, '45475a')
        self.assertEqual(len(session.input_processors), 1)
        self.assertIsInstance(session.input_processors[0], RainbowBrackets)
        config.close()
        self.assertEqual(ip.highlighting_style_overrides, {})
        self.assertIs(session.key_bindings, original_bindings)
        self.assertIs(session.style, original_style)
        self.assertIs(session.input_processors, processors)
        self.assertEqual(ip.autosuggestions_provider, 'NavigableAutoSuggestFromHistory')
        self.assertTrue(ip.confirm_exit)

    def test_no_color_leaves_processors_unchanged(self):
        processors = [HighlightMatchingBracketProcessor()]
        session = SimpleNamespace(key_bindings=KeyBindings(), color_depth=None, style=Style([]),
                                  input_processors=processors, lexer=IPythonPTLexer())
        config = TerminalConfig(SimpleNamespace(pt_app=session, highlighting_style_overrides={},
                                               colors='NoColor'))
        self.assertIs(session.input_processors, processors)
        config.close()


class BracketTests(unittest.TestCase):
    def scan(self, text):
        processor = RainbowBrackets(IPythonPTLexer())
        processor.scan(Document(text))
        return processor

    def test_depth_cycle_and_matching_types(self):
        text = '([{([{([])}])}])'
        processor = self.scan(text)
        self.assertEqual([processor.depths[i] for i in range(8)], [0, 1, 2, 3, 4, 5, 0, 1])
        for opening, closing in processor.pairs.items():
            self.assertEqual(processor.depths[opening], processor.depths[closing])
        processor = self.scan('([)]')
        self.assertNotIn(2, processor.depths)
        self.assertEqual(processor.pairs[1], 3)

    def test_literals_comments_fstrings_unicode_and_multiline(self):
        text = '界 = """(ignored)\n[ignored]"""\nf"{{escaped}} {outer([1])}" # (ignored)'
        processor = self.scan(text)
        brackets = ''.join(text[i] for i in sorted(processor.depths))
        self.assertEqual(brackets, '{([])}')
        self.assertEqual(len(processor.pairs), 6)

    def test_shell_substitutions_use_the_existing_ipython_lexer(self):
        text = '!echo "${name:-$(whoami)}" "(literal)" # (comment)'
        processor = self.scan(text)
        self.assertEqual(''.join(text[i] for i in sorted(processor.depths)), '{()}')

    def test_cursor_on_either_end_and_after_closing(self):
        text = 'outer([1]) "(literal)"'
        processor = self.scan(text)
        for cursor in [6, 8, 9]:
            expected = {5, 9} if cursor == 9 else {6, 8}
            self.assertEqual(processor.pair_at_cursor(Document(text, cursor)), expected)
        self.assertEqual(processor.pair_at_cursor(Document(text, 10)), {5, 9})
        self.assertEqual(processor.pair_at_cursor(Document(text, 12)), set())

    def test_render_keeps_other_tokens_and_adds_pair_style(self):
        document = Document('界 = outer([1])', 10)
        lexer = IPythonPTLexer()
        original = lexer.lex_document(document)(0)
        ti = TransformationInput(SimpleNamespace(), document, 0, lambda col: col,
                                 original, 80, 24)
        result = RainbowBrackets(lexer).apply_transformation(ti).fragments
        self.assertEqual(''.join(fragment[1] for fragment in result), document.text)
        for col in [10, 12]:
            self.assertIn(BRACKET_COLOURS[1], result[col][0])
            self.assertIn('class:matching-bracket', result[col][0])
        self.assertNotIn('matching-bracket', result[9][0])
        attrs = Style.from_dict(MOCHA_UI).get_attrs_for_style_str(result[10][0])
        self.assertEqual(attrs.color, BRACKET_COLOURS[1][1:])
        self.assertEqual(attrs.bgcolor, '45475a')
        self.assertTrue(attrs.bold)

    def test_edits_invalidate_cached_pairs(self):
        processor = self.scan('outer([1])')
        processor.scan(Document('outer("[1]")'))
        self.assertEqual(set(processor.depths), {5, 11})


if __name__ == '__main__':
    unittest.main()
