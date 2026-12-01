"""IPython extension: a persistent, non-terminal zsh and $environment expressions."""

import atexit
import builtins
import codecs
import keyword
import os
from pathlib import Path
import selectors
import shlex
import signal
import subprocess
import sys
import time
import tokenize

from IPython.utils.text import FullEvalFormatter
from IPython.core.inputtransformer2 import TokenTransformBase


HERE = Path(__file__).resolve().parent


def display_string(value, printer, cycle):
    """Display string contents with literal line breaks instead of quotes and escapes."""
    printer.text(value)


class EnvironmentTransform(TokenTransformBase):
    """Recognize $NAME alongside IPython's escapes, including during multiline input checks.

    IPython transforms earlier !/% escapes first, turning their arguments into string literals
    before this transform sees them. Token matching also leaves strings and comments untouched.
    """

    @classmethod
    def find(cls, tokens_by_line):
        previous = None
        string_depth = 0
        for line in tokens_by_line:
            for token in line:
                token_name = tokenize.tok_name[token.type]
                if token_name in ("FSTRING_START", "TSTRING_START"):
                    string_depth += 1
                if (not string_depth and previous is not None and previous.string == "$"
                        and previous.type in (tokenize.ERRORTOKEN, tokenize.OP)
                        and token.type == tokenize.NAME and previous.end == token.start):
                    transform = cls(previous.start)
                    transform.name = token.string
                    transform.end_col = token.end[1]
                    return transform
                if token_name in ("FSTRING_END", "TSTRING_END"):
                    string_depth -= 1
                previous = token

    def transform(self, lines):
        lines = lines.copy()
        line = lines[self.start_line]
        lines[self.start_line] = (line[:self.start_col] + f"_zsh.getenv({self.name!r})"
                                  + line[self.end_col:])
        return lines


class ZshBridge:
    def __init__(self, rc_path=None):
        self.process = None
        self.selector = selectors.DefaultSelector()
        self.environment = {}
        self.changes_path = os.environ.get("_CONFIG_IPYTHON_CHANGES")
        self.changes = {}
        self._have_snapshot = False
        if self.changes_path and Path(self.changes_path).exists():
            fields = Path(self.changes_path).read_bytes().split(b"\0")
            for index in range(0, len(fields) - 2, 3):
                action, name, value = (part.decode("utf-8", "surrogateescape")
                                       for part in fields[index:index + 3])
                self.changes[name] = value if action == "set" else None
        self.directory = os.getcwd()
        self._control = bytearray()
        self._closed = False
        read_fd, write_fd = os.pipe()
        self.control_fd = read_fd
        env = dict(os.environ)
        # Do not pass recording secrets to another shell, or let it discover the parent's tty.
        for key in tuple(env):
            if key.startswith("CMDLOG_"):
                env.pop(key)
        env.update(PS1="", PS2="", RPS1="", RPS2="", _CONFIG_SHELL_WORKER="1")
        rc_path = rc_path or os.environ.get("CONFIG_IPYTHON_RC", str(HERE.parent.parent / ".zshrc"))
        try:
            self.process = subprocess.Popen(
                ["zsh", "-f", "+m", "-o", "nopromptcr", "-o", "nopromptsp",
                 "-o", "nozle", "-i"],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                pass_fds=(write_fd,), start_new_session=True, env=env, bufsize=0,
            )
        except BaseException:
            os.close(read_fd)
            self.selector.close()
            raise
        finally:
            os.close(write_fd)
        for stream, label in ((self.process.stdout, "output"), (self.process.stderr, "error"),
                              (read_fd, "control")):
            os.set_blocking(stream if isinstance(stream, int) else stream.fileno(), False)
            self.selector.register(stream, selectors.EVENT_READ, label)
        try:
            self._send(f"source {shlex.quote(str(HERE / 'ipython-worker.zsh'))} "
                       f"{shlex.quote(str(rc_path))} {write_fd}\n")
            self._receive(capture=False, timeout=20)
            # zsh creates some interactive defaults (such as WATCHFMT) after its first command.
            # Let that initialization finish before establishing the writeback baseline.
            self._have_snapshot = False
            self._send("\\_config_shell_snapshot 0\n")
            self._receive(capture=False, timeout=20)
        except BaseException:
            self.close()
            raise
        atexit.register(self.close)

    def _send(self, text):
        if self._closed or self.process.poll() is not None:
            raise RuntimeError("Persistent zsh exited. Use %reload_ext config_ipython to restart it.")
        self.process.stdin.write(text.encode("utf-8", "surrogateescape"))
        self.process.stdin.flush()

    def _snapshot(self):
        fields = self._control.split(b"\0")
        # The last split entry is incomplete; a frame ends with an empty environment name.
        if len(fields) < 4:
            return None
        for index in range(2, len(fields) - 1, 2):
            if fields[index] == b"":
                decode = lambda value: value.decode("utf-8", "surrogateescape")
                status = int(fields[0])
                directory = decode(fields[1])
                environment = {decode(fields[i]): decode(fields[i + 1])
                               for i in range(2, index, 2)}
                del self._control[:sum(len(field) + 1 for field in fields[:index + 1])]
                return status, directory, environment
        return None

    def _receive(self, capture, timeout=None):
        output = []
        decoders = {label: codecs.getincrementaldecoder("utf-8")("replace")
                    for label in ("output", "error")}
        deadline = time.monotonic() + timeout if timeout else None
        response = None
        interrupted = False

        def read_ready(key):
            try:
                chunk = os.read(key.fd, 65536)
            except BlockingIOError:
                return
            if not chunk:
                self.selector.unregister(key.fileobj)
                if key.data == "control":
                    raise RuntimeError("Persistent zsh exited. Use %reload_ext config_ipython to restart it.")
                return
            if key.data == "control":
                self._control.extend(chunk)
            else:
                text = decoders[key.data].decode(chunk)
                if capture and key.data == "output":
                    output.append(text)
                else:
                    stream = sys.stderr if key.data == "error" else sys.stdout
                    stream.write(text)
                    stream.flush()

        while response is None:
            try:
                if deadline and time.monotonic() >= deadline:
                    raise TimeoutError("Timed out waiting for the persistent zsh.")
                for key, _ in self.selector.select(0.1):
                    read_ready(key)
                response = self._snapshot()
                if response is None and self.process.poll() is not None:
                    raise RuntimeError("Persistent zsh exited. Use %reload_ext config_ipython to restart it.")
            except KeyboardInterrupt:
                # The worker and its children have a separate process group and no controlling
                # terminal. Signal the entire group; interactive zsh survives the interruption.
                os.killpg(self.process.pid, signal.SIGINT)
                interrupted = True
        # Writes to the output pipe precede the snapshot. Drain it before returning, even
        # when select reported the control pipe first. No output markers are inserted in streams.
        for key in list(self.selector.get_map().values()):
            if key.data != "control":
                while True:
                    try:
                        ready = self.selector.select(0)
                        if not any(candidate.fd == key.fd for candidate, _ in ready):
                            break
                        read_ready(key)
                        if key.fd not in self.selector.get_map():
                            break
                    except BlockingIOError:
                        break
        for label, decoder in decoders.items():
            tail = decoder.decode(b"", final=True)
            if capture and label == "output":
                output.append(tail)
            elif tail:
                stream = sys.stderr if label == "error" else sys.stdout
                stream.write(tail)
                stream.flush()
        status, self.directory, environment = response
        if self._have_snapshot and self.changes_path:
            # Compare worker snapshots, not os.environ: Python assignments and rc startup changes
            # must not be copied back to the launching shell. Keep earlier changes across reloads.
            for name in self.environment.keys() | environment.keys():
                if self.environment.get(name) != environment.get(name):
                    self.changes[name] = environment.get(name)
            data = bytearray()
            for name, value in self.changes.items():
                for field in ("unset" if value is None else "set", name, value or ""):
                    data.extend(field.encode("utf-8", "surrogateescape") + b"\0")
            temporary = Path(self.changes_path + ".tmp")
            temporary.write_bytes(data)
            temporary.replace(self.changes_path)
        self._have_snapshot = True
        # Remove variables unset in zsh, while preserving Python-only environment additions.
        for name in self.environment.keys() - environment.keys():
            os.environ.pop(name, None)
        os.environ.update(environment)
        self.environment = environment
        os.chdir(self.directory)
        return 130 if interrupted else status, "".join(output)

    def run(self, command, capture=False):
        if "\0" in command:
            raise ValueError("Shell commands cannot contain NUL bytes.")
        if command.rstrip().endswith("&"):
            raise ValueError("Background commands are not supported by the persistent zsh bridge.")
        # %cd and os.chdir change Python's directory. Apply that change before shell execution.
        self.sync_directory()
        # Separate input lines ensure the snapshot still runs after Ctrl+C aborts eval. Redirect
        # command stdin so `cat`, `read`, etc. cannot consume subsequent protocol instructions.
        self._send(f"builtin eval {shlex.quote(command)} </dev/null\n\\_config_shell_snapshot $?\n")
        return self._receive(capture)

    def sync_directory(self):
        directory = os.getcwd()
        if directory != self.directory:
            self._send(f"builtin cd -- {shlex.quote(directory)}\n\\_config_shell_snapshot $?\n")
            self._receive(capture=False)

    def getenv(self, name):
        return self.environment[name]

    def close(self):
        if self._closed:
            return
        self._closed = True
        if self.process is not None:
            if self.process.poll() is None:
                try:
                    os.killpg(self.process.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
            self.process.stdin.close()
            try:
                self.process.wait(timeout=1)
            except subprocess.TimeoutExpired:
                os.killpg(self.process.pid, signal.SIGKILL)
                self.process.wait()
            self.process.stdout.close()
            self.process.stderr.close()
        os.close(self.control_fd)
        self.selector.close()
        atexit.unregister(self.close)


class ZshExtension:
    def __init__(self, ip):
        self.ip = ip
        self.old_system = ip.system
        self.old_getoutput = ip.getoutput
        self.old_zsh = ip.user_ns.get("_zsh")
        self.had_zsh = "_zsh" in ip.user_ns
        inherited = dict(os.environ)
        self.bridge = ZshBridge()
        # Import once. Shell updates remain available through $name; subsequent
        # Python assignments are independent. Keep existing names and builtins.
        for name, value in inherited.items():
            if (name.isidentifier() and not keyword.iskeyword(name)
                    and name not in ("_", "_zsh", "_exit_code", "P_SHELL_LIB",
                                     "CONFIG_IPYTHON_RC", "CONFIG_P_RC")
                    and not name.startswith(("_ipy_", "_p_", "_P_", "_config_", "_CONFIG_"))
                    and name not in ip.user_ns
                    and not hasattr(builtins, name)):
                ip.user_ns[name] = value
        self.terminal = None
        if hasattr(ip, "highlighting_style_overrides"):
            from ipython_terminal import TerminalConfig
            self.terminal = TerminalConfig(ip)
        self.text_formatter = ip.display_formatter.formatters["text/plain"]
        self.old_string_formatter = self.text_formatter.for_type(str, display_string)
        ip.user_ns["_zsh"] = self.bridge
        ip.system = self.system
        ip.getoutput = self.getoutput
        ip.input_transformer_manager.token_transformers.append(EnvironmentTransform)
        ip.events.register("post_run_cell", self.after_cell)

    def execute(self, command, depth=1):
        # {python_expression} keeps IPython's interpolation convention. $name always belongs to
        # zsh, even when a Python variable with the same name exists.
        command = self.ip.var_expand(command, depth=depth, formatter=FullEvalFormatter())
        status, output = self.bridge.run(command, capture=True)
        self.ip.user_ns["_exit_code"] = status
        if self.ip.system_raise_on_error and status:
            raise subprocess.CalledProcessError(status, command, output=output)
        return output

    def system(self, command):
        # Bare !commands return the same string as assignment; IPython displays that value.
        return self.execute(command, depth=2)

    def getoutput(self, command, split=True, depth=0):
        # Keep IPython's call signature, but return stdout as one unchanged string.
        return self.execute(command, depth=depth + 2)

    def after_cell(self, result):
        if self.bridge.process.poll() is None:
            self.bridge.sync_directory()

    def close(self):
        if self.terminal is not None:
            self.terminal.close()
        self.ip.events.unregister("post_run_cell", self.after_cell)
        self.ip.input_transformer_manager.token_transformers.remove(EnvironmentTransform)
        self.ip.system = self.old_system
        self.ip.getoutput = self.old_getoutput
        if self.old_string_formatter is None:
            self.text_formatter.type_printers.pop(str, None)
        else:
            self.text_formatter.for_type(str, self.old_string_formatter)
        if self.had_zsh:
            self.ip.user_ns["_zsh"] = self.old_zsh
        else:
            self.ip.user_ns.pop("_zsh", None)
        self.bridge.close()


def load_ipython_extension(ip):
    if not hasattr(ip, "_config_zsh_extension"):
        ip._config_zsh_extension = ZshExtension(ip)


def unload_ipython_extension(ip):
    if hasattr(ip, "_config_zsh_extension"):
        ip._config_zsh_extension.close()
        del ip._config_zsh_extension
