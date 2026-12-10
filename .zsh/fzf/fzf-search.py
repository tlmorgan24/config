#!/usr/bin/env python3
"""Shared, cached search for the fzf tools. Run via _fzf_search in .zsh/fzf/config.zsh.

The collector owns the source process independently of fzf's reload processes, so
typing never restarts fd (or interrupts a source that's still streaming). Normal
insensitive searches stay in the UI's native matcher. fzf's filter mode supplies
case-sensitive matches when requested; rg supplies linear-time regexes.
Only snapshots cross the socket. Neither queries nor results become shell code.
"""

import json
import os
from pathlib import Path
import re
import signal
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time


ANSI = re.compile(rb"\x1b\[[0-?]*[ -/]*[@-~]")
HERE = Path(__file__).resolve().parent


class MatchJob:
    """Stop the previous external matcher as soon as a newer query arrives."""

    def __init__(self):
        self.lock = threading.Lock()
        self.cancelled = False
        self.process = None

    def cancel(self):
        with self.lock:
            self.cancelled = True
            if self.process is not None and self.process.poll() is None:
                self.process.kill()

    def run(self, args, data=None, env=None):
        with self.lock:
            if self.cancelled:
                return b""
            self.process = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                            stderr=subprocess.DEVNULL, env=env)
            process = self.process
        output, _ = process.communicate(data)
        return output if process.returncode == 0 else b""


def match(rows, query, prompt, sensitive, nth, scheme, job=None, plain=False):
    job = job or MatchJob()
    def emit(selected):
        if plain:
            # Never copy the entire matched output back into the UI or its result buffer.
            return b"".join(b"\t".join(row.split(b"\t", 4)[:4]) + b"\n" for row in selected)
        return b"".join(selected)

    if not rows:
        return b""
    if not query:
        return emit(rows)
    env = dict(os.environ, FZF_QUERY=query, FZF_PROMPT=prompt,
               FZF_DEFAULT_OPTS="", FZF_DEFAULT_OPTS_FILE="")
    if prompt.startswith("regex"):
        # Search the same original TSV fields as fzf, without colour escapes.
        start = int(nth.rstrip(".")) - 1
        end = None if nth.endswith("..") else start + 1
        texts = [b"\t".join((row if plain else ANSI.sub(b"", row)).rstrip(b"\n").split(b"\t")[start:end])
                 for row in rows]
        result = job.run(
            ["rg", "--no-config", "--color=never", "--line-number", "--no-heading",
             "--case-sensitive" if sensitive else "--ignore-case", "-e", query],
            data=b"\n".join(texts) + b"\n")
        # Invalid/incomplete regexes simply have no matches while being edited.
        if not result:
            return b""
        return emit(rows[int(line.split(b":", 1)[0]) - 1]
                    for line in result.splitlines())
    rewritten = job.run(
        ["zsh", "-f", str(HERE / "fzf-search-mode.zsh"), "--pattern"],
        env=env).decode().rstrip("\n")
    # fzf `--filter` `--ansi` removes colour escapes from output. Return row indexes instead, then
    # emit the untouched rows so previews and coloured labels survive.
    if plain:
        indexed = b"".join(str(index).encode() + b"\t" + row.split(b"\t", 4)[4]
                           for index, row in enumerate(rows))
        field = "2.."
    else:
        indexed = b"".join(str(index).encode() + b"\t" + row for index, row in enumerate(rows))
        field = str(int(nth.rstrip(".")) + 1) + (".." if nth.endswith("..") else "")
    if job.cancelled:
        return b""
    indexes = job.run(
        ["fzf", "--no-ansi" if plain else "--ansi", f"--nth={field}", "--delimiter=\t", f"--scheme={scheme}",
         "--accept-nth=1",
         "--tiebreak=index",
         "+i" if sensitive else "-i", f"--filter={rewritten}"],
        data=indexed, env=env)
    return emit(rows[int(index)] for index in indexes.splitlines())


class Cache:
    def __init__(self, nth, scheme):
        self.nth, self.scheme = nth, scheme
        self.lock = threading.Lock()
        self.rows = []
        self.process = None
        self.loading = False
        self.revision = 0
        self.sent = -1
        self.source_lock = threading.Lock()
        self.closed = False
        self.external_nth = None
        self.job = None

    def _stop(self):
        if self.process is not None:
            try:
                os.killpg(self.process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            self.process.wait()

    def stop(self):
        with self.lock:
            if self.job:
                self.job.cancel()
        with self.source_lock:
            self.closed = True
            self._stop()

    def source(self, command, external_nth=None):
        with self.source_lock:
            if self.closed:
                return
            self._stop()
            process = subprocess.Popen(
                ["zsh", "-fc", command], stdout=subprocess.PIPE, start_new_session=True)
            with self.lock:
                if self.job:
                    self.job.cancel()
                self.process = process
                self.external_nth = external_nth
                self.rows = []
                self.loading = True
                self.revision += 1

        def collect():
            try:
                for row in process.stdout:
                    with self.lock:
                        if self.process is not process:
                            return
                        self.rows.append(row)
                        self.revision += 1
            finally:
                process.stdout.close()
                process.wait()
                with self.lock:
                    if self.process is process:
                        self.loading = False
                        self.revision += 1

        threading.Thread(target=collect, daemon=True).start()

    def request(self, request):
        action = request["action"]
        if action == "set-source":
            self.source(request["command"], request.get("external_nth"))
            return b""
        if action == "poll":
            with self.lock:
                refresh = self.loading or self.sent != self.revision
            if refresh:
                time.sleep(0.08)
                return b'reload(python3 "$FZF_SEARCH_HELPER" query)\n'
            return b""
        with self.lock:
            rows, revision = self.rows[:], self.revision
            external_nth = self.external_nth
            if self.job:
                self.job.cancel()
            self.job = job = MatchJob()
        if not external_nth and not request["sensitive"] and not request["prompt"].startswith("regex"):
            result = b"".join(rows)  # Let the UI match, rank and highlight natively.
        else:
            result = match(rows, request["query"], request["prompt"], request["sensitive"],
                           external_nth or self.nth, self.scheme, job, plain=bool(external_nth))
        with self.lock:
            if self.job is job and not job.cancelled:
                self.sent = revision
            else:
                return b""
        return result


def client(action, command=None, external_nth=None):
    state = Path(os.environ["FZF_SEARCH_STATE"])
    if action == "toggle-case":
        flag = state / "case-sensitive"
        if flag.exists():
            flag.unlink()
        else:
            flag.touch()
        return
    request = dict(action=action, command=command, external_nth=external_nth,
                   query=os.environ.get("FZF_QUERY", ""),
                   prompt=os.environ.get("FZF_PROMPT", "fuzzy> "),
                   sensitive=(state / "case-sensitive").exists())
    with socket.socket(socket.AF_UNIX) as connection:
        connection.connect(str(state / "socket"))
        connection.sendall(json.dumps(request).encode() + b"\n")
        while data := connection.recv(65536):
            sys.stdout.buffer.write(data)


def run(command, nth, scheme, options):
    cache = Cache(nth, scheme)

    class Handler(socketserver.StreamRequestHandler):
        def handle(self):
            try:
                result = cache.request(json.loads(self.rfile.readline()))
                self.wfile.write(result)
            except (BrokenPipeError, ConnectionResetError):
                pass  # fzf cancelled an obsolete reload.

    # macOS limits Unix socket paths to 104 bytes; TMPDIR can already be long.
    with tempfile.TemporaryDirectory(prefix="fzf-search-", dir="/tmp") as state:
        env = dict(os.environ, FZF_SEARCH_STATE=state,
            FZF_SEARCH_HELPER=str(HERE / "fzf-search.py"))
        # Sources use the same environment as fzf's reload commands.
        os.environ.update(FZF_SEARCH_STATE=state, FZF_SEARCH_HELPER=env["FZF_SEARCH_HELPER"])
        with socketserver.ThreadingUnixStreamServer(str(Path(state) / "socket"), Handler) as server:
            server.daemon_threads = True
            threading.Thread(target=server.serve_forever, daemon=True).start()
            cache.source(command)
            try:
                return subprocess.call(
                    ["fzf", *options,
                     '--bind=start:+reload(python3 "$FZF_SEARCH_HELPER" query)'], env=env)
            finally:
                cache.stop()
                server.shutdown()


if __name__ == "__main__":
    try:
        if sys.argv[1] == "run":
            sys.exit(run(*sys.argv[2:5], sys.argv[5:]))
        client(sys.argv[1], *sys.argv[2:4])
    except BrokenPipeError:
        # A newer query has replaced this reload.
        sys.stdout = open(os.devnull, "w")
