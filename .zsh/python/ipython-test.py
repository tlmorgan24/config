"""Run with the Python containing IPython: python3 .zsh/python/ipython-test.py."""

import contextlib
import atexit
import io
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import _thread

import pexpect

from IPython.core.interactiveshell import InteractiveShell
from traitlets.config import Config

from config_ipython import (
    ZshBridge, load_ipython_extension, unload_ipython_extension,
)


class LauncherTests(unittest.TestCase):
    def test_shell_changes_return_to_parent_for_both_launchers(self):
        value = 'quotes \' " $HOME `echo bad` $(echo bad)\\backslash\nnext line'
        commands = (
            f'launcher_text={shlex.quote(value)}',
            'launcher_new="new value"; launcher_number=43; launcher_exported=updated',
            'unset launcher_deleted',
            'launcher_empty=""; launcher_readonly=changed',
        )
        code = f'_zsh.run({commands[0]!r})\n'
        code += '\n'.join(f'get_ipython().run_cell({("!" + command)!r})'
                          for command in commands[1:])
        code += """
launcher_python_only = 'python value'
import os
os.environ['launcher_environment_only'] = 'python environment'
get_ipython().run_line_magic('reload_ext', 'config_ipython')
get_ipython().run_cell('!launcher_after_reload=present')
"""
        for launcher, status in (('ipython', 0), ('py', 1)):
            with self.subTest(launcher=launcher), tempfile.TemporaryDirectory() as directory:
                launch_code = code + ('\nraise RuntimeError("expected exit failure")' if status else '')
                script = """
source .zsh/python/python.zsh
launcher_text=original
integer launcher_number=42
export launcher_exported=original
launcher_deleted=original
readonly launcher_readonly=original
eval "$1"
[[ $? == $2 ]] || exit 1
[[ $launcher_text == $3 ]] || exit 2
[[ $launcher_new == 'new value' && $launcher_number == 43 ]] || exit 3
[[ $launcher_exported == updated && $parameters[launcher_exported] == *export* ]] || exit 4
[[ $parameters[launcher_text] != *export* && $parameters[launcher_new] != *export* ]] || exit 5
[[ ! -v launcher_deleted && -v launcher_empty && -z $launcher_empty ]] || exit 6
[[ ! -v launcher_python_only && ! -v launcher_environment_only ]] || exit 7
[[ $launcher_readonly == original && $launcher_after_reload == present ]] || exit 8
print -r -- 'shell changes OK'
"""
                result = subprocess.run(
                    ['zsh', '-f', '-c', script, 'launcher-test',
                     f'{launcher} -c {shlex.quote(launch_code)}',
                     str(status), value],
                    cwd=Path(__file__).resolve().parents[2],
                    env={**os.environ, 'IPYTHONDIR': directory, 'MPLCONFIGDIR': directory},
                    capture_output=True, text=True, timeout=30,
                )
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertIn('shell changes OK', result.stdout)

    def test_both_launchers_inherit_scalars_without_exporting_in_parent(self):
        code = """
import os
assert launcher_text == 'hello \\"world\\"\\nnext line'
assert launcher_number == '42'
assert os.environ['launcher_number'] == '42'
assert launcher_exported == 'already exported'
assert 'launcher_array' not in os.environ
assert 'launcher_mapping' not in os.environ
assert 'launcher_nul' not in os.environ
assert '_ipy_private' not in os.environ
print('launcher inheritance OK')
"""
        for launcher in ('ipython', 'py'):
            with self.subTest(launcher=launcher), tempfile.TemporaryDirectory() as directory:
                script = """
source .zsh/python/python.zsh
launcher_text=$'hello "world"\\nnext line'
integer launcher_number=42
export launcher_exported='already exported'
launcher_array=(one two)
typeset -A launcher_mapping=(key value)
launcher_nul=$'before\\0after'
_ipy_private=hidden
eval "$1" || exit $?
[[ $parameters[launcher_text] != *export* ]] || exit 1
[[ $parameters[launcher_number] != *export* ]] || exit 1
[[ $parameters[launcher_exported] == *export* ]] || exit 1
"""
                result = subprocess.run(
                    ['zsh', '-f', '-c', script, 'launcher-test',
                     f'{launcher} -c {shlex.quote(code)}'],
                    cwd=Path(__file__).resolve().parents[2],
                    env={**os.environ, 'IPYTHONDIR': directory, 'MPLCONFIGDIR': directory},
                    capture_output=True, text=True, timeout=30,
                )
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertIn('launcher inheritance OK', result.stdout)


class BridgeFixture(unittest.TestCase):
    def setUp(self):
        self.cwd = os.getcwd()
        self.env = dict(os.environ)
        self.temp = tempfile.TemporaryDirectory()
        os.environ["IPYTHONDIR"] = str(Path(self.temp.name) / "ipython")
        self.rc = Path(self.temp.name) / "rc.zsh"
        self.rc.write_text("""
startup_count=$(( ${startup_count:-0} + 1 ))
name=Alice
kind=solid
alias hello='print -r -- hello'
greet() { print -r -- "hello $1"; }
""")
        self.bridge = None

    def tearDown(self):
        if self.bridge is not None:
            self.bridge.close()
        os.chdir(self.cwd)
        os.environ.clear()
        os.environ.update(self.env)
        self.temp.cleanup()


class PersistenceTests(BridgeFixture):
    def test_only_changes_after_startup_are_saved(self):
        changes = Path(self.temp.name) / 'changes'
        os.environ['_CONFIG_IPYTHON_CHANGES'] = str(changes)
        self.bridge = ZshBridge(self.rc)
        self.assertFalse(changes.exists())
        self.bridge.run("name=Bob; new_empty=''; unset kind", True)
        fields = changes.read_bytes().split(b'\0')[:-1]
        records = {fields[index + 1]: (fields[index], fields[index + 2])
                   for index in range(0, len(fields), 3)}
        self.assertEqual(records, {
            b'name': (b'set', b'Bob'),
            b'new_empty': (b'set', b''),
            b'kind': (b'unset', b''),
        })
        self.bridge.run('name=Alice', True)
        self.assertIn(b'set\0name\0Alice\0', changes.read_bytes())


class BridgeTests(BridgeFixture):
    def setUp(self):
        super().setUp()
        self.bridge = ZshBridge(self.rc)

    def test_persistent_aliases_functions_and_startup(self):
        self.assertEqual(self.bridge.run("hello; greet world", True), (0, "hello\nhello world\n"))
        self.bridge.run("alias later='print later'; custom() { print custom; }", True)
        self.assertEqual(self.bridge.run("later; custom; print $startup_count", True),
                         (0, "later\ncustom\n1\n"))

    def test_auto_export_startup_assignments_declarations_and_unset(self):
        self.assertEqual(self.bridge.environment["name"], "Alice")
        self.assertEqual(self.bridge.environment["kind"], "solid")
        self.bridge.run("bridge_price=25; typeset bridge_declared='a b'; bridge_empty=", True)
        self.assertEqual(self.bridge.environment["bridge_price"], "25")
        self.assertEqual(os.environ["bridge_declared"], "a b")
        self.assertEqual(self.bridge.environment["bridge_empty"], "")
        self.assertEqual(subprocess.check_output(
            [sys.executable, "-c", "import os; print(os.environ['bridge_price'])"], text=True), "25\n")
        self.bridge.run("unset bridge_price", True)
        with self.assertRaises(KeyError):
            self.bridge.environment["bridge_price"]
        self.assertNotIn("bridge_price", os.environ)

    def test_control_channel_is_separate_from_arbitrary_output(self):
        self.bridge.run("bridge_text=$'line1\\nline2=with spaces'; bridge_array=(a b)", True)
        self.assertEqual(self.bridge.environment["bridge_text"], "line1\nline2=with spaces")
        self.assertNotIn("bridge_array", self.bridge.environment)
        self.assertEqual(self.bridge.run("printf '0\\0fake status\\nno newline'", True),
                         (0, "0\0fake status\nno newline"))
        self.assertEqual(self.bridge.run("print -rn -- é日本語", True), (0, "é日本語"))
        self.assertEqual(self.bridge.run("printf '%100000s' x", True), (0, " " * 99999 + "x"))

    def test_display_capture_exit_status_and_stdin(self):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            self.assertEqual(self.bridge.run("print out; print err >&2"), (0, ""))
        self.assertEqual(out.getvalue(), "out\n")
        self.assertEqual(err.getvalue(), "err\n")
        self.assertEqual(self.bridge.run("false", True), (1, ""))
        self.assertEqual(self.bridge.run("print $?", True), (0, "1\n"))
        self.assertEqual(self.bridge.run("cat; print alive", True), (0, "alive\n"))
        with contextlib.redirect_stderr(err):
            status, output = self.bridge.run("print -u2 error; false", True)
        self.assertEqual((status, output), (1, ""))
        self.assertEqual(err.getvalue(), "err\nerror\n")

    def test_separate_pipes_capture_only_stdout_without_blocking(self):
        code = "import os; [(os.write(1, b'out\\n'), os.write(2, b'err\\n')) for _ in range(5000)]"
        command = f"{shlex.quote(sys.executable)} -c {shlex.quote(code)}"
        with contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(self.bridge.run(command, True), (0, "out\n" * 5000))
        self.assertEqual(err.getvalue(), "err\n" * 5000)

    def test_output_streams_before_command_finishes(self):
        writes = []

        class Output(io.StringIO):
            def write(self, text):
                if text:
                    writes.append(time.monotonic())
                return super().write(text)

        with contextlib.redirect_stdout(Output()):
            self.bridge.run("print first; sleep 0.2; print second")
        self.assertGreater(writes[-1] - writes[0], .1)

    def test_directory_sync_in_both_directions(self):
        target = Path(self.temp.name) / "space dir"
        target.mkdir()
        self.bridge.run(f"cd '{target}'", True)
        self.assertEqual(os.getcwd(), str(target.resolve()))
        os.chdir(self.cwd)
        _, output = self.bridge.run("pwd", True)
        self.assertEqual(output.strip(), self.cwd)

    def test_interrupt_external_command_and_builtin_loop_preserves_state(self):
        self.bridge.run("bridge_kept=yes", True)
        for command in ("sleep 30", "while true; do :; done"):
            timer = threading.Timer(.2, _thread.interrupt_main)
            timer.start()
            try:
                status, _ = self.bridge.run(command, True)
                self.assertEqual(status, 130)
            finally:
                timer.join()
            self.assertEqual(self.bridge.run("print $bridge_kept", True), (0, "yes\n"))

    def test_syntax_error_does_not_kill_shell(self):
        self.assertNotEqual(self.bridge.run("if then", True)[0], 0)
        self.assertEqual(self.bridge.run("print alive", True), (0, "alive\n"))

    def test_worker_does_not_retain_protocol_in_history(self):
        self.bridge.run("print history_marker", True)
        status, output = self.bridge.run(
            "print -r -- ${#history} $SAVEHIST ${HISTFILE-unset}", True)
        self.assertEqual((status, output), (0, "0 0 unset\n"))

    def test_exit_reports_lost_session(self):
        with self.assertRaisesRegex(RuntimeError, "Persistent zsh exited"):
            self.bridge.run("exit", True)


class RepositoryConfigTests(BridgeFixture):
    def test_worker_loads_commands_without_terminal_features(self):
        self.bridge = ZshBridge(Path(__file__).resolve().parents[2] / ".zshrc")
        for name in ("ls", "mkcd", "ff", "pip", "push"):
            status, _ = self.bridge.run(f"(( $+functions[{name}] ))", True)
            self.assertEqual(status, 0, name)
        for name in ("_save_highlight_context", "_fzf_help", "browse", "claude-search",
                     "queue-command", "_starship_suspended_precmd"):
            status, _ = self.bridge.run(f"(( $+functions[{name}] ))", True)
            self.assertNotEqual(status, 0, name)


class IPythonTests(BridgeFixture):
    def setUp(self):
        super().setUp()
        os.environ["CONFIG_IPYTHON_RC"] = str(self.rc)
        os.environ["bridge_inherited"] = "original"
        os.environ["bridge_inherited_price"] = "25"
        os.environ["str"] = "shell string"
        os.environ["bridge_existing"] = "shell value"
        self.ip = InteractiveShell.instance(config=Config({"HistoryManager": {"hist_file": ":memory:"}}))
        self.ip.user_ns["bridge_existing"] = "existing Python value"
        load_ipython_extension(self.ip)
        self.bridge = self.ip._config_zsh_extension.bridge

    def tearDown(self):
        unload_ipython_extension(self.ip)
        self.ip.atexit_operations()
        atexit.unregister(self.ip.atexit_operations)
        InteractiveShell.clear_instance()
        super().tearDown()

    def cell(self, code):
        result = self.ip.run_cell(code)
        self.assertIsNone(result.error_before_exec)
        self.assertIsNone(result.error_in_exec)
        return result

    def test_python_variables_and_shell_capture(self):
        self.cell("calculated = float(bridge_inherited_price) * 1.09")
        self.cell("!bridge_price=25")
        self.assertAlmostEqual(self.ip.user_ns["calculated"], 27.25)
        self.cell("bridge_price = 'python value'")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.cell("output = !print -r -- $bridge_price")
        self.assertEqual(out.getvalue(), "")
        self.assertEqual(self.ip.user_ns["output"], "25\n")
        self.cell("other = !print -r -- {2 + 3}")
        self.assertEqual(self.ip.user_ns["other"], "5\n")

    def test_shell_scalars_import_once_without_replacing_python_names(self):
        self.assertEqual(self.ip.user_ns["bridge_inherited"], "original")
        self.assertEqual(self.ip.user_ns["bridge_existing"], "existing Python value")
        self.assertNotIn("str", self.ip.user_ns)
        self.cell("bridge_inherited = 'Python value'")
        self.cell("!bridge_inherited='shell value'")
        self.assertEqual(self.ip.user_ns["bridge_inherited"], "Python value")
        self.cell("live_value = !print -r -- $bridge_inherited")
        self.assertEqual(self.ip.user_ns["live_value"], "shell value\n")
        self.cell("%reload_ext config_ipython")
        self.assertEqual(self.ip.user_ns["bridge_inherited"], "Python value")

    def test_capture_displays_stderr_and_explicit_merge_is_available(self):
        with contextlib.redirect_stderr(io.StringIO()) as err:
            self.cell("output = !print out; print err >&2")
        self.assertEqual(self.ip.user_ns["output"], "out\n")
        self.assertEqual(err.getvalue(), "err\n")
        self.cell("merged = !{ print out; print err >&2; } 2>&1")
        self.assertEqual(self.ip.user_ns["merged"], "out\nerr\n")

    def test_capture_preserves_text_and_trailing_newlines(self):
        for command, expected in (("printf 'first\\nsecond\\n\\n'", "first\nsecond\n\n"),
                                  ("printf unterminated", "unterminated"), (":", ""),
                                  ("printf 'error\\n' >&2", ""),
                                  ("printf 'out\\n\\n'; printf 'err\\n\\n' >&2",
                                   "out\n\n")):
            with self.subTest(command=command):
                with contextlib.redirect_stderr(io.StringIO()):
                    self.cell(f"captured = !{command}")
                self.assertIs(type(self.ip.user_ns["captured"]), str)
                self.assertEqual(self.ip.user_ns["captured"], expected)
        self.assertEqual(self.ip.getoutput("printf 'value\\n\\n'", split=False), "value\n\n")

    def test_bare_and_assigned_commands_return_the_same_string(self):
        with contextlib.redirect_stdout(io.StringIO()):
            bare = self.cell("!print out; print err >&2; false").result
        self.cell("output = !print out; print err >&2; false")
        self.assertEqual(bare, "out\n")
        self.assertEqual(bare, self.ip.user_ns["output"])
        printed = io.StringIO()
        with contextlib.redirect_stdout(printed):
            self.cell("print(output, end='')")
        self.assertEqual(printed.getvalue(), bare)
        self.assertEqual(self.ip.user_ns["_exit_code"], 1)
        self.ip.system_raise_on_error = True
        with self.assertRaises(subprocess.CalledProcessError) as caught:
            self.ip.getoutput("print out; print err >&2; false")
        self.assertEqual(caught.exception.stdout, "out\n")
        self.assertIsNone(caught.exception.stderr)

    def test_python_dollar_expressions_are_invalid_but_literals_are_unchanged(self):
        for code in ("value = $bridge_inherited", "def f():\n    return float($bridge_inherited)\n"):
            with self.subTest(code=code), contextlib.redirect_stdout(io.StringIO()):
                result = self.ip.run_cell(code)
                self.assertIsInstance(result.error_before_exec, SyntaxError)
                self.assertEqual(self.ip.input_transformer_manager.check_complete(code)[0],
                                 "invalid")
        self.cell("literal = '$bridge_inherited' # $bridge_inherited\n")
        self.assertEqual(self.ip.user_ns["literal"], "$bridge_inherited")
        self.cell('formatted = f"literal $bridge_inherited {1+1}"')
        self.assertEqual(self.ip.user_ns["formatted"], "literal $bridge_inherited 2")

    def test_strings_display_as_text_without_changing_their_values(self):
        value = "first\nsecond\tcolumn\n"
        formatted, _ = self.ip.display_formatter.format(value)
        self.assertEqual(formatted["text/plain"], value)
        self.ip.user_ns["text"] = value
        with contextlib.redirect_stdout(io.StringIO()) as out:
            result = self.cell("text")
        self.assertEqual(result.result, value)
        self.assertIn(value, out.getvalue())
        self.assertNotIn(repr(value), out.getvalue())
        formatted, _ = self.ip.display_formatter.format(["first\nsecond"])
        self.assertEqual(formatted["text/plain"], "[first\nsecond]")

    def test_magic_cd_sync_and_failure_status(self):
        with contextlib.redirect_stdout(io.StringIO()):
            self.cell(f"%cd {self.temp.name}")
        self.assertEqual(self.bridge.directory, str(Path(self.temp.name).resolve()))
        self.cell("!false")
        self.assertEqual(self.ip.user_ns["_exit_code"], 1)

    def test_reload_recovers_after_shell_exit(self):
        # Use IPython's actual extension lifecycle, including recovery from an exited worker.
        unload_ipython_extension(self.ip)
        self.ip.extension_manager.load_extension("config_ipython")
        self.bridge = self.ip._config_zsh_extension.bridge
        with self.assertRaisesRegex(RuntimeError, "Persistent zsh exited"):
            self.bridge.run("exit", True)
        self.cell("%reload_ext config_ipython")
        self.bridge = self.ip._config_zsh_extension.bridge
        self.cell("!bridge_reloaded=yes")
        self.cell("reloaded = !print -r -- $bridge_reloaded")
        self.assertEqual(self.ip.user_ns["reloaded"], "yes\n")

    def test_unload_restores_hooks(self):
        old = self.ip._config_zsh_extension.old_system
        old_formatter = self.ip._config_zsh_extension.old_string_formatter
        transformers = self.ip.input_transformer_manager.token_transformers.copy()
        unload_ipython_extension(self.ip)
        self.assertEqual(self.ip.system, old)
        self.assertEqual(self.ip.input_transformer_manager.token_transformers, transformers)
        self.assertNotIn("_zsh", self.ip.user_ns)
        self.assertIs(self.ip.display_formatter.formatters["text/plain"].for_type(str), old_formatter)


class LaunchTests(unittest.TestCase):
    def test_rainbow_brackets_survive_real_ipython_prompt_options(self):
        def bracket_styles(output):
            foreground, background, bold = None, None, False
            result = []
            for part in re.split(r'(\x1b\[[0-?]*[ -/]*[@-~])', output):
                if part.startswith('\x1b['):
                    if part.endswith('m'):
                        codes = [int(code or 0) for code in part[2:-1].split(';')]
                        index = 0
                        while index < len(codes):
                            code = codes[index]
                            if code == 0:
                                foreground, background, bold = None, None, False
                            elif code == 1:
                                bold = True
                            elif code == 22:
                                bold = False
                            elif code in (38, 48) and codes[index + 1:index + 2] == [2]:
                                colour = tuple(codes[index + 2:index + 5])
                                if code == 38:
                                    foreground = colour
                                else:
                                    background = colour
                                index += 4
                            index += 1
                else:
                    result.extend((char, foreground, background, bold)
                                  for char in part if char in '()')
            return result

        with tempfile.TemporaryDirectory() as directory:
            rc = Path(directory) / 'rc.zsh'
            rc.write_text('')
            child = pexpect.spawn(
                sys.executable,
                ['-m', 'IPython', '--no-banner', '--colors=neutral',
                 '--ext=config_ipython'],
                env={**os.environ, 'IPYTHONDIR': directory, 'TERM': 'xterm-256color',
                     'PROMPT_TOOLKIT_NO_CPR': '1', 'CONFIG_IPYTHON_RC': str(rc),
                     'PYTHONPATH': str(Path(__file__).resolve().parent)},
                encoding='utf-8', timeout=10, dimensions=(24, 100),
            )
            try:
                no_suggestions = ('assert get_ipython().auto_suggest is None and '
                                  'get_ipython().pt_app.auto_suggest is None')
                for next_command in [no_suggestions, '%reload_ext config_ipython', no_suggestions]:
                    child.expect(r'\]: ')
                    self.assertNotIn('AssertionError', child.before)
                    child.send('\x1b[200~tuple(sum(1,2,3), 4)\x1b[201~')
                    output = ''
                    while True:
                        try:
                            output += child.read_nonblocking(65536, timeout=.3)
                        except pexpect.TIMEOUT:
                            break
                    brackets = bracket_styles(output)
                    self.assertNotIn('AssertionError', output)
                    self.assertEqual([style[1] for style in brackets[-4:]],
                                     [(250, 179, 135), (249, 226, 175),
                                      (249, 226, 175), (250, 179, 135)], repr(output))
                    for style in (brackets[-4], brackets[-1]):
                        self.assertEqual(style[2:], ((69, 71, 90), True))
                    child.send('\x15' + next_command + '\r')
                child.expect(r'\]: ')
                self.assertNotIn('AssertionError', child.before)
                child.sendcontrol('d')
                child.expect(pexpect.EOF)
                self.assertNotIn('Do you really want to exit', child.before)
            finally:
                child.close(force=True)

    def test_python_zsh_launcher_in_a_real_ipython_terminal(self):
        with tempfile.TemporaryDirectory() as directory:
            child = pexpect.spawn(
                "zsh", ["-f", "-c", """
source .zsh/python/python.zsh
ipython --simple-prompt --no-banner --no-confirm-exit --no-autoindent --colors=NoColor
"""], cwd=str(Path(__file__).resolve().parents[2]),
                env={**os.environ, "IPYTHONDIR": directory, "TERM": "dumb"},
                encoding="utf-8", timeout=10,
            )
            prompt = r"In \[\d+\]: "
            try:
                child.expect(prompt)
                child.sendline("!bridge_launch_price=25")
                child.expect(prompt)
                child.sendline("bridge_launch_price = !print -r -- $bridge_launch_price")
                child.expect(prompt)
                child.sendline("float(bridge_launch_price) * 1.09")
                child.expect("27.25")
                child.expect(prompt)
                child.sendline("output = !printf captured_value; printf error_value >&2")
                child.expect(prompt)
                self.assertNotIn("Out[", child.before)
                child.sendline("assert output == 'captured_value'")
                child.expect(prompt)
                self.assertNotIn("Error", child.before)
                child.sendline("!printf captured_value; printf error_value >&2")
                child.expect(r"Out\[\d+\]: captured_value")
                child.expect(prompt)
                child.sendline("!printf 'first\\nsecond\\n'")
                child.expect(r"Out\[\d+\]: (?:\r?\n)?first\r?\nsecond")
                child.expect(prompt)
                child.sendline("def calculate():")
                child.expect(r"\.\.\.: ")
                child.sendline("    return float(bridge_launch_price) * 2")
                child.expect(r"\.\.\.: ")
                child.sendline("")
                child.expect(prompt)
                child.sendline("calculate()")
                child.expect("50.0")
                child.expect(prompt)
                for command in ("!sleep 30", "!while true; do :; done"):
                    child.sendline(command)
                    time.sleep(.2)
                    child.sendintr()
                    child.expect(prompt)
                child.sendline("output = !print -r -- $bridge_launch_price")
                child.expect(prompt)
                child.sendline("assert output == '25\\n'")
                child.expect(prompt)
                self.assertNotIn("Error", child.before)
                child.sendline("exit")
                child.expect(pexpect.EOF)
            finally:
                child.close(force=True)


if __name__ == "__main__":
    unittest.main()
