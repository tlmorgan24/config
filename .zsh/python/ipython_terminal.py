"""Colour scheme and editing shortcuts to match those used for zsh."""

import os
import shlex
import subprocess
import tempfile

from prompt_toolkit.application import run_in_terminal
from prompt_toolkit.document import Document
from prompt_toolkit.filters import emacs_mode, has_selection
from prompt_toolkit.input.vt100_parser import Vt100Parser
from prompt_toolkit.key_binding import KeyBindings, merge_key_bindings
from prompt_toolkit.output import ColorDepth
from prompt_toolkit.styles import Style as PromptStyle, merge_styles
from pygments.style import Style
from pygments.token import Token


class MochaStyle(Style):
    background_color = "#1e1e2e"
    styles = {
        Token: "#cdd6f4",
        Token.Comment: "italic #6c7086",
        Token.Keyword: "#cba6f7",
        Token.Keyword.Constant: "#fab387",
        Token.Keyword.Type: "#f9e2af",
        Token.Operator: "#89dceb",
        Token.Operator.Word: "#cba6f7",
        Token.Punctuation: "#9399b2",
        Token.Name: "#cdd6f4",
        Token.Name.Builtin: "#89b4fa",
        Token.Name.Builtin.Pseudo: "italic #eba0ac",
        Token.Name.Function: "#89b4fa",
        Token.Name.Class: "#f9e2af",
        Token.Name.Decorator: "#f5c2e7",
        Token.Name.Exception: "#f9e2af",
        Token.Name.Variable: "#f5e0dc",
        Token.Literal.String: "#a6e3a1",
        Token.Literal.String.Doc: "italic #a6e3a1",
        Token.Literal.String.Escape: "#f5c2e7",
        Token.Literal.String.Interpol: "#f5c2e7",
        Token.Literal.Number: "#fab387",
        Token.Error: "#f38ba8",
    }


MOCHA_PROMPTS = {
    Token.Prompt: "#89b4fa",
    Token.PromptNum: "#b4befe",
    Token.OutPrompt: "#fab387",
    Token.OutPromptNum: "#fab387",
}

MOCHA_UI = {
    "": "#cdd6f4",
    "selected": "bg:#45475a #cdd6f4",
    "search": "bg:#f9e2af #1e1e2e",
    "search.current": "bg:#fab387 #1e1e2e",
    "matching-bracket": "bg:#45475a #f5e0dc",
    "auto-suggestion": "#6c7086",
    "completion-menu": "bg:#313244 #cdd6f4",
    "completion-menu.completion.current": "bg:#45475a #cdd6f4",
    "completion-menu.meta.completion": "bg:#313244 #a6adc8",
    "completion-menu.meta.completion.current": "bg:#45475a #cdd6f4",
}


def word_offset(document, direction):
    """Zsh's default WORDCHARS, with '/' removed as in line-editing.zsh."""
    text, position = document.text, document.cursor_position
    origin = position

    def word(char):
        return char.isalnum() or char in "*?_-.[]~=&;!#$%^(){}<>"

    if direction < 0:
        while position and not word(text[position - 1]):
            position -= 1
        while position and word(text[position - 1]):
            position -= 1
    else:
        while position < len(text) and not word(text[position]):
            position += 1
        while position < len(text) and word(text[position]):
            position += 1
    return position - origin


def selection_text(buffer):
    start, end = buffer.document.selection_range()
    return buffer.text[start:end]


def delete_selection(buffer):
    start, end = buffer.document.selection_range()
    buffer.document = Document(buffer.text[:start] + buffer.text[end:], start)


def editing_bindings(ip):
    bindings = KeyBindings()

    def bind(sequence, handler, **kwargs):
        # Decode exactly as prompt_toolkit does, including the custom CSI sequences sent by Ghostty
        # and VS Code. Unknown sequences remain multi-key Escape bindings; no global parser table
        # changes are needed.
        keys = []
        parser = Vt100Parser(lambda key: keys.append(key.key))
        parser.feed(sequence)
        parser.flush()
        bindings.add(*keys, filter=emacs_mode, **kwargs)(handler)

    def move(kind, selecting=False):
        def handler(event):
            buffer = event.current_buffer
            if selecting:
                if buffer.selection_state is None:
                    buffer.start_selection()
                buffer.selection_state.enter_shift_mode()
            elif buffer.selection_state is not None:
                start, end = buffer.document.selection_range()
                buffer.exit_selection()
                if kind in ("left", "right"):
                    buffer.cursor_position = start if kind == "left" else end
                    return
            doc = buffer.document
            offsets = {
                "left": lambda: -1,
                "right": lambda: 1,
                "word-left": lambda: word_offset(doc, -1),
                "word-right": lambda: word_offset(doc, 1),
                "home": doc.get_start_of_line_position,
                "end": doc.get_end_of_line_position,
                "top": lambda: -doc.cursor_position,
                "bottom": lambda: len(doc.text_after_cursor),
            }
            if kind in offsets:
                buffer.cursor_position = max(0, min(len(buffer.text),
                                                   buffer.cursor_position + offsets[kind]()))
            elif selecting:
                if kind == "up":
                    if doc.cursor_position_row == 0:
                        buffer.cursor_position = 0
                    else:
                        buffer.cursor_up()
                elif doc.on_last_line:
                    buffer.cursor_position = len(buffer.text)
                else:
                    buffer.cursor_down()
            elif kind == "up":
                buffer.auto_up()
            else:
                buffer.auto_down()
        return handler

    for sequence, kind in {
        "\x1b[D": "left", "\x1b[C": "right",
        "\x1bb": "word-left", "\x1bf": "word-right",
        "\x01": "home", "\x05": "end",
        "\x1b[A": "up", "\x1b[B": "down",
        "\x1bOA": "up", "\x1bOB": "down",
        "\x1b[1;9A": "top", "\x1b[1;9B": "bottom",
    }.items():
        bind(sequence, move(kind))

    for sequence, kind in {
        "\x1b[1;2D": "left", "\x1b[1;2C": "right",
        "\x1b[1;4D": "word-left", "\x1b[1;4C": "word-right",
        "\x1b[1;10D": "home", "\x1b[1;10C": "end",
        "\x1b[1;2A": "up", "\x1b[1;2B": "down",
        "\x1b[1;10A": "top", "\x1b[1;10B": "bottom",
    }.items():
        bind(sequence, move(kind, selecting=True))

    def backspace(event):
        buffer = event.current_buffer
        if buffer.selection_state is not None:
            delete_selection(buffer)
        else:
            buffer.delete_before_cursor()

    bind("\x7f", backspace)

    def delete_word(event):
        buffer = event.current_buffer
        count = -word_offset(buffer.document, -1)
        buffer.exit_selection()
        buffer.delete_before_cursor(count)

    bind("\x1b\x7f", delete_word)

    @bindings.add("<any>", filter=emacs_mode & has_selection)
    def replace(event):
        delete_selection(event.current_buffer)
        event.current_buffer.insert_text(event.data)

    @bindings.add("<bracketed-paste>", filter=emacs_mode & has_selection)
    def paste(event):
        delete_selection(event.current_buffer)
        event.current_buffer.insert_text(event.data.replace("\r\n", "\n").replace("\r", "\n"))

    def delete_line(event):
        buffer = event.current_buffer
        count = -buffer.document.get_start_of_line_position()
        buffer.exit_selection()
        buffer.delete_before_cursor(count)

    bind("\x15", delete_line)
    bind("\x1f", lambda event: event.current_buffer.undo(), save_before=lambda event: False)
    bind("\x1b/", lambda event: event.current_buffer.redo(), save_before=lambda event: False)

    def clipboard(cut):
        def handler(event):
            buffer = event.current_buffer
            if buffer.selection_state is not None:
                # Use the macOS clipboard, as zsh does; preserve selection after copying.
                subprocess.run(["pbcopy"], input=selection_text(buffer), text=True, check=True)
                if cut:
                    delete_selection(buffer)
        return handler

    bind("\x1b[99;9u", clipboard(False))
    bind("\x1b[120;9u", clipboard(True))

    async def editor(event):
        buffer = event.current_buffer
        selected = buffer.selection_state is not None
        start, end = buffer.document.selection_range() if selected else (0, len(buffer.text))
        original = buffer.text

        def edit():
            # A .py suffix gives Vim Python highlighting. Like zsh, edit the selection when one is
            # active and return the edited text to the prompt without executing it.
            with tempfile.NamedTemporaryFile(suffix=".py", mode="w+", encoding="utf-8") as file:
                file.write(original[start:end])
                file.flush()
                command = shlex.split(os.environ.get("VISUAL") or os.environ.get("EDITOR") or "vi")
                if subprocess.call([*command, file.name]) != 0:
                    return None
                file.seek(0)
                return file.read().removesuffix("\n")

        result = await run_in_terminal(edit, in_executor=True)
        if result is not None:
            buffer.document = Document(original[:start] + result + original[end:], start + len(result))

    bind("\x1b[101;9u", editor)
    return bindings


class TerminalConfig:
    def __init__(self, ip):
        self.ip = ip
        self.session = getattr(ip, "pt_app", None)
        self.old_overrides = ip.highlighting_style_overrides
        # Include all Pygments token defaults, replacing inherited colours from IPython's base theme
        # too. Overrides work on IPython versions that ignore highlighting_style.
        ip.highlighting_style_overrides = {**MochaStyle.styles, **MOCHA_PROMPTS}
        if self.session is not None:
            self.old_bindings = self.session.key_bindings
            self.old_session_depth = self.session.color_depth
            self.old_style = self.session.style
            self.session.key_bindings = merge_key_bindings([
                self.old_bindings, editing_bindings(ip),
            ])
            self.session.color_depth = ColorDepth.DEPTH_24_BIT
            if ip.colors.lower() != "nocolor":
                self.session.style = merge_styles([self.old_style, PromptStyle.from_dict(MOCHA_UI)])

    def close(self):
        self.ip.highlighting_style_overrides = self.old_overrides
        if self.session is not None:
            self.session.key_bindings = self.old_bindings
            self.session.color_depth = self.old_session_depth
            self.session.style = self.old_style
