"""Run with python3 .zsh/fzf/fzf-search-test.py (requires fzf, rg, and zsh)."""

import fcntl
import importlib.util
import http.client
import json
import os
from pathlib import Path
import pty
import re
import runpy
import socket
import signal
import sqlite3
import struct
import subprocess
import sys
import tempfile
import termios
import threading
import time
import unittest
import unicodedata


ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("search", ROOT / ".zsh/fzf/fzf-search.py")
search = importlib.util.module_from_spec(spec)
spec.loader.exec_module(search)


class Matching(unittest.TestCase):
    rows = [b"hidden\tdate\t0\t\x1b[31mGit Push\x1b[0m\n",
            b"hidden\tdate\t0\tgit pull\n", b"hidden\tdate\t0\tgit push\n"]

    def test_modes_and_case(self):
        for mode, query in [("fuzzy", "GP"), ("words", "Git Push"),
                            ("phrase", "Git P"), ("regex", "^Git (Push|pull)$")]:
            with self.subTest(mode=mode):
                loose = search.match(self.rows, query, mode, False, "4..", "history")
                strict = search.match(self.rows, query, mode, True, "4..", "history")
                self.assertIn(self.rows[0], loose)
                self.assertEqual(strict, self.rows[0])
                self.assertNotEqual(loose, strict)

    def test_regex_fields_ansi_errors_and_order(self):
        self.assertEqual(search.match([], "^$", "regex", False, "4..", "history"), b"")
        self.assertEqual(search.match(self.rows, "hidden", "regex", False, "4..", "history"), b"")
        self.assertEqual(search.match(self.rows, "[", "regex", False, "4..", "history"), b"")
        self.assertEqual(search.match(self.rows, "^git", "regex", False, "4..", "history"),
                         b"".join(self.rows))

    def test_sort_details_are_excluded_from_every_search_mode(self):
        row = b"/file\tmark\tAlpha.txt\tdisplay text\t53MB\n"
        for mode in ("fuzzy", "words", "phrase", "regex"):
            with self.subTest(mode=mode):
                self.assertEqual(search.match([row], "53MB", mode, False, "3", "default"), b"")
                self.assertEqual(search.match([row], "Alpha", mode, False, "3", "default"), row)
        self.assertEqual(search.match([row], "txt$", "regex", False, "3", "default"), row)

    def test_source_keeps_streaming_between_snapshots(self):
        cache = search.Cache("2..", "history")
        with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
            calls = Path(tmp) / "calls"
            cache.source(
                f"echo run >> {calls}; printf 'id\\tfirst\\n'; sleep 0.2; printf 'id\\tsecond\\n'")
            try:
                request = dict(action="query", query="", prompt="regex", sensitive=False)
                deadline = time.monotonic() + 3
                while cache.loading and time.monotonic() < deadline:
                    cache.request(request)
                    time.sleep(0.02)
                self.assertEqual(cache.request(request), b"id\tfirst\nid\tsecond\n")
                self.assertEqual(calls.read_text(), "run\n")
            finally:
                cache.stop()

    def test_obsolete_matcher_is_cancelled(self):
        job = search.MatchJob()
        finished = threading.Event()
        def run():
            job.run(["sleep", "30"])
            finished.set()
        worker = threading.Thread(target=run, daemon=True)
        worker.start()
        deadline = time.monotonic() + 3
        while job.process is None and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertIsNotNone(job.process)
        job.cancel()
        self.assertTrue(finished.wait(2), "obsolete matcher kept running")
        self.assertEqual(job.run(["printf", "obsolete"]), b"")

    def test_output_matches_do_not_expose_hidden_text(self):
        rows = [b"1\tdate\t0\tbuild\tFatal Error\n", b"2\tdate\t0\tbuild\tSuccess\n"]
        for mode in ("fuzzy", "words", "phrase", "regex"):
            with self.subTest(mode=mode):
                self.assertEqual(search.match(rows, "Error", mode, False, "5..", "history", plain=True), b"1\tdate\t0\tbuild\n")
        self.assertEqual(search.match(rows, "", "fuzzy", False, "5..", "history", plain=True),
                         b"1\tdate\t0\tbuild\n2\tdate\t0\tbuild\n")


class Interactive(unittest.TestCase):
    extra_functions = []
    resize_match_count = 2

    def program(self):
        return r'''
_fzf_help ⌥s mode ⌥i insensitive
opts=($reply)
_fzf_search_mode_opts
opts+=($reply)
_fzf_search "printf 'id\\tAlpha\\nid\\talpha\\n'" 2.. history "${opts[@]}" \
  --delimiter=$'\t' --with-nth=2.. --accept-nth=1
'''

    def setUp(self):
        self.expected_query = ""
        self.tmp = tempfile.TemporaryDirectory(dir="/tmp")
        self.home = Path(self.tmp.name)
        (self.home / ".zsh").symlink_to(ROOT / ".zsh", target_is_directory=True)
        (self.home / ".local").mkdir()
        (self.home / ".local/share").symlink_to(ROOT / ".local/share", target_is_directory=True)
        rc = "\n".join((ROOT / path).read_text() for path in (
            ".zsh/fzf/config.zsh", ".zsh/browse.zsh", ".zsh/claude.zsh", ".zsh/cmdlog.zsh"))
        functions = []
        for name in ["_fzf_help", "_fzf_search", "_fzf_search_mode_opts", *self.extra_functions]:
            definition = re.search(r"(?m)^([ \t]*)" + re.escape(name) + r"\(\) \{", rc)
            start = definition.start()
            closing = "\n" + definition[1] + "}"
            functions.append(rc[start:rc.index(closing, start) + len(closing)])
        self.ui = str(self.home / "ui.sock")
        script = "\n".join(functions) + "\n" + self.program()
        (self.home / "run.zsh").write_text(script)
        self.master, self.slave = pty.openpty()
        fcntl.ioctl(self.slave, termios.TIOCSWINSZ, struct.pack("HHHH", 36, 160, 0, 0))
        def terminal_session():
            os.setsid()
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)
        env = dict(os.environ, HOME=str(self.home), TERM="xterm-256color",
                   COLORTERM="truecolor",
                   FZF_DEFAULT_OPTS=f"--border --listen={self.ui} --preview-window=hidden",
                   PATH=str(ROOT / ".local/bin") + os.pathsep + os.environ["PATH"])
        env.pop("NO_COLOR", None)
        self.process = subprocess.Popen(
            ["zsh", "-f", str(self.home / "run.zsh")], stdin=self.slave, stderr=self.slave,
            stdout=subprocess.PIPE, preexec_fn=terminal_session, env=env)
        self.output = bytearray()
        def drain():
            try:
                while chunk := os.read(self.master, 65536):
                    self.output.extend(chunk)
            except OSError:
                pass
        threading.Thread(target=drain, daemon=True).start()
        deadline = time.monotonic() + 5
        while not Path(self.ui).exists():
            if self.process.poll() is not None or time.monotonic() > deadline:
                self.fail("fzf failed to start: " + self.terminal())
            time.sleep(0.02)

    def terminal(self):
        return self.output.decode(errors="replace")

    def request(self, action=None):
        if action and action.startswith("change-query("):
            self.expected_query = action[len("change-query("):-1]
        connection = http.client.HTTPConnection("localhost", timeout=5)
        connection.sock = socket.socket(socket.AF_UNIX)
        connection.sock.settimeout(5)
        connection.sock.connect(self.ui)
        connection.request("POST" if action else "GET", "/", body=action)
        response = connection.getresponse()
        body = response.read()
        connection.close()
        self.assertEqual(response.status, 200, body)
        if not action:
            return json.loads(body)

    def wait_for(self, count, prompt=None):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            state = self.request()
            if (state["matchCount"] == count and state["query"] == self.expected_query
                    and (prompt is None or prompt.rstrip() in self.terminal())):
                return state
            time.sleep(0.04)
        self.fail(f"Unexpected UI state: {state}; terminal: {self.terminal()}")

    def tearDown(self):
        if hasattr(self, "process"):
            if self.process.poll() is None:
                try:
                    self.request("abort")
                except (OSError, AssertionError):
                    os.killpg(self.process.pid, signal.SIGTERM)
            try:
                self.process.communicate(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(self.process.pid, signal.SIGKILL)
                self.process.communicate()
            os.close(self.master)
            os.close(self.slave)
        self.tmp.cleanup()

    def test_resize_with_visible_preview_keeps_tool_responsive(self):
        initial = self.wait_for(self.resize_match_count)
        self.request("change-preview-window(down,50%,border-sharp)")
        start = len(self.output)
        for _ in range(10):
            for columns in (90, 81, 78, 75, 72, 70, 68, 65, 70, 80, 100, 160):
                fcntl.ioctl(self.slave, termios.TIOCSWINSZ,
                            struct.pack("HHHH", 29, columns, 0, 0))
                time.sleep(0.015)
                self.assertEqual(self.request()["query"], "")
        final = self.wait_for(self.resize_match_count)
        self.assertEqual(final["current"]["text"], initial["current"]["text"])
        self.assertGreater(len(self.output), start)
        self.request("change-query(__resize_no_match__)")
        self.wait_for(0)
        self.request("change-query()")
        self.wait_for(self.resize_match_count)

    def test_cycle_case_help_and_reload(self):
        self.wait_for(2, "fuzzy> ")
        deadline = time.monotonic() + 3
        while "insensitive" not in self.terminal() and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertIn("166;227;161", self.terminal())
        self.request("change-query(ALPHA)")
        self.wait_for(2)
        os.write(self.master, b"\x1bi")
        self.wait_for(0)
        self.request("change-query(Alpha)")
        self.wait_for(1)
        for mode in ["words", "phrase", "regex", "fuzzy"]:
            os.write(self.master, b"\x1bs")
            self.wait_for(1, mode + "> ")
            if mode == "regex":
                self.request("change-query(^(Alpha|beta)$)")
                self.wait_for(1)
                self.request("change-query([)")
                self.wait_for(0)
                self.request("change-query(Alpha)")
                self.wait_for(1)
        os.write(self.master, b"\x1bi")
        self.wait_for(2)
        self.request(
            "execute-silent(python3 \"$FZF_SEARCH_HELPER\" set-source \"printf 'new\\tALPHA\\n'\")"
            "+reload(python3 \"$FZF_SEARCH_HELPER\" query)")
        self.wait_for(1)


class BrowseContents(unittest.TestCase):
    def contents(self, directory, *options):
        result = subprocess.run(
            [str(ROOT / ".local/share/browse/provide-contents"), *options, str(directory)],
            capture_output=True, text=True, check=True)
        self.assertEqual(result.stderr, "")
        return [line.split("\t", 1) for line in result.stdout.splitlines()]

    def test_symlinks_keep_paths_and_display_rows_aligned(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
            directory = Path(tmp)
            (directory / "target").mkdir()
            (directory / "target/child").touch()
            (directory / "link").symlink_to("target")
            (directory / "broken").symlink_to("missing")
            (directory / "name -> with arrow").touch()
            (directory / "link -> with arrow").symlink_to("target")
            (directory / ".hidden").touch()
            for options in [(), ("--reverse",), ("--sort=modified",),
                            ("--group-directories-first",), ("--all",),
                            ("--only-files",), ("--only-dirs",)]:
                with self.subTest(options=options):
                    rows = self.contents(directory, *options)
                    for path, pretty in rows:
                        name = Path(path).name
                        shown = re.sub(r"\x1b\[[0-9;]*m", "", pretty)
                        self.assertTrue(shown.endswith(" " + name), (path, shown))
                        self.assertEqual(Path(path).parent, directory)
                    if not any(opt.startswith("--only-") for opt in options):
                        self.assertEqual({Path(path).name for path, _ in rows},
                                         {p.name for p in directory.iterdir()
                                          if "--all" in options or not p.name.startswith(".")})
            rows = self.contents(directory / "link")
            self.assertEqual(rows[0][0], str(directory / "link/child"))
            self.assertEqual(self.contents(directory / "link", "--only-dirs"),
                             [[str(directory / "link") + "/", ""]])

    def test_size_sort_matches_eza_without_directory_totals(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
            directory = Path(tmp).resolve()
            for name, size in [("zero", 0), ("small file", 3), ("large", 8192)]:
                (directory / name).write_bytes(b"x" * size)
            (directory / "a directory").mkdir()
            (directory / "z directory").mkdir()
            (directory / "a directory/nested").write_bytes(b"x" * 16384)
            (directory / "linked file").symlink_to("small file")
            (directory / "linked directory").symlink_to("z directory")
            for reverse in [False, True]:
                options = ["--sort=size", *(["--reverse"] if reverse else [])]
                with self.subTest(reverse=reverse):
                    browse_rows = self.contents(directory, *options)
                    result = subprocess.run(
                        [str(ROOT / ".local/share/browse/provide-all-contents"),
                         *options, str(directory)], capture_output=True, text=True, check=True)
                    self.assertEqual(result.stderr, "")
                    rows = [line.split("\t", 1) for line in result.stdout.splitlines()]
                    def sizes(paths):
                        return [None if Path(path).is_dir() else Path(path).stat().st_size
                                for path in paths]
                    # Compare size groups: eza does not guarantee name order for equal sizes.
                    self.assertEqual(sizes(path for path, _ in browse_rows),
                                     sizes(path for path, _ in rows
                                           if Path(path).parent == directory))
                    expected = ([None] * 3 + [16384, 8192, 3, 3, 0] if reverse else
                                [0, 3, 3, 8192, 16384] + [None] * 3)
                    self.assertEqual(sizes(path for path, _ in rows), expected)
                    for path, pretty in rows:
                        shown = re.sub(r"\x1b\[[0-9;]*m", "", pretty).rstrip("/")
                        self.assertEqual(str(directory / shown), path)

    def test_root_paths_and_empty_relative_directory(self):
        rows = self.contents("/")
        self.assertTrue(rows)
        self.assertTrue(all(path.startswith("/") and not path.startswith("//")
                            and " -> " not in path for path, _ in rows))
        with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
            relative = os.path.relpath(tmp)
            self.assertEqual(self.contents(relative), [[str(Path(tmp)) + "/", ""]])


class BrowseRows(unittest.TestCase):
    helpers = runpy.run_path(str(ROOT / ".local/share/browse/render-rows"))

    def test_relative_times_match_blame_boundaries(self):
        relative_time = self.helpers["relative_time"]
        for seconds, expected in [(-1, "now"), (0, "now"), (3599, "now"),
                                  (3600, "1h"), (23 * 3600, "23h"), (86400, "1d"),
                                  (7 * 86400, "1w"), (29 * 86400, "4w"),
                                  (30 * 86400, "1m"), (364 * 86400, "11m"),
                                  (365 * 86400, "1y"), (1095 * 86400, "3y")]:
            with self.subTest(seconds=seconds):
                self.assertEqual(relative_time(seconds), expected)

    def test_sizes_use_whole_decimal_units(self):
        for size, expected in [(0, "0B"), (999, "999B"), (1000, "1KB"),
                               (1499, "1KB"), (1500, "2KB"), (999_500, "1MB"),
                               (3_000_000, "3MB"), (53_000_000, "53MB"),
                               (1_600_000_000, "2GB")]:
            with self.subTest(size=size):
                self.assertEqual(self.helpers["file_size"](size), expected)

    def test_details_cache_metadata_and_keep_directory_sizes_blank(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
            directory = Path(tmp)
            file = directory / "file"
            file.write_bytes(b"abc")
            now = time.time()
            os.utime(file, (now - 3 * 86400, now - 3 * 86400))
            rows = [f"{file}\tfile\n", f"{directory}\tdirectory\n"]
            size_rows = list(self.helpers["annotate"](rows, "size-desc", now))
            self.assertEqual([row.rstrip("\n").split("\t")[2] for row in size_rows], ["3B", ""])
            time_rows = list(self.helpers["annotate"](rows[:1], "mtime-asc", now))
            self.assertEqual(time_rows[0].rstrip("\n").split("\t")[2], "3d")
            file.unlink()
            # Rendering cached details (for marking/resizing) does not stat the paths again.
            output = list(self.helpers["render"](size_rows, {str(file)}, "size-desc", 80))
            self.assertIn("┃", output[0])
            self.assertTrue(output[0].endswith("3B\n"))
            self.assertEqual(output[0].split("\t")[2], "file")
            plain = list(self.helpers["render"](size_rows, set(), "name-asc", 80))
            self.assertEqual(plain[0].split("\t")[3], "⠀file")
            self.assertEqual(plain[0].split("\t")[4], " \n")


class Browse(Interactive):
    extra_functions = ["browse"]
    resize_match_count = 3

    def program(self):
        directory = self.home / "files"
        directory.mkdir()
        (directory / "Alpha.txt").touch()
        (directory / "alpha.go").touch()
        (directory / "child").mkdir()
        (directory / "child/needle.txt").touch()
        return 'browse "$HOME/files"\n'

    def state_directory(self):
        self.request('execute-silent(printf "%s" "$BROWSE_STATE" > "$HOME/browse-state")')
        target = self.home / "browse-state"
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if target.exists() and target.read_text():
                return Path(target.read_text())
            time.sleep(0.02)
        self.fail("Browse did not expose its state directory")

    def wait_for_file(self, path, expected):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            actual = path.read_text() if path.exists() else None
            if actual == expected:
                return
            time.sleep(0.02)
        self.fail(f"Unexpected contents of {path.name}: {actual!r}; expected {expected!r}")

    def test_tab_marks_across_directories_without_changing_case(self):
        self.wait_for(3, "fuzzy> ")
        state = self.state_directory()
        second = str((self.home / "files/child/needle.txt").resolve())
        self.request("change-query(ALPHA)")
        matches = self.wait_for(2)
        first = matches["current"]["text"].split("\t")[0]
        os.write(self.master, b"\t")
        self.wait_for_file(state / "marks", first + "\n")
        self.wait_for(2)  # Tab must leave the case-insensitive matches intact.
        self.request("change-query(child)")
        self.wait_for(1)
        self.expected_query = ""
        os.write(self.master, b"\x1b[C")
        self.wait_for(1)
        self.wait_for_file(state / "dir", str((self.home / "files/child").resolve()) + "\n")
        os.write(self.master, b"\t")
        self.wait_for_file(state / "marks", first + "\n" + second + "\n")
        os.write(self.master, b"\t")
        self.wait_for_file(state / "marks", first + "\n")
        os.write(self.master, b"\t")
        self.wait_for_file(state / "marks", first + "\n" + second + "\n")
        os.write(self.master, b"\r")
        output, _ = self.process.communicate(timeout=5)
        self.assertEqual(output.decode().splitlines(), [first, second])

    def test_alt_sort_type_and_hidden(self):
        self.wait_for(3, "fuzzy> ")
        state = self.state_directory()
        (self.home / "files/.hidden").touch()
        os.write(self.master, b"\x1bo")
        self.wait_for_file(state / "sort", "mtime-desc\n")
        self.wait_for(3)
        for order, label in [("mtime-asc", "\uf017 ↑"), ("size-desc", "\uf1c0 ↓"),
                             ("size-asc", "\uf1c0 ↑"), ("name-desc", "Z-A"),
                             ("unsorted", None), ("name-asc", "A-Z")]:
            os.write(self.master, b"\x1bo")
            self.wait_for_file(state / "sort", order + "\n")
            self.wait_for(3)
            header = subprocess.check_output(
                [str(ROOT / ".local/share/browse/browse-action"), "header"],
                env={**os.environ, "BROWSE_STATE": str(state)}, text=True)
            if label:
                self.assertIn(label, header)
        os.write(self.master, b"\x1bt")
        self.wait_for_file(state / "type", "files\n")
        self.wait_for(2)
        os.write(self.master, b"\x1bt")
        self.wait_for_file(state / "type", "directories\n")
        self.wait_for(1)
        os.write(self.master, b"\x1bt")
        self.wait_for_file(state / "type", None)
        self.wait_for(3)
        os.write(self.master, b"\x1bh")
        self.wait_for_file(state / "hidden", "")
        self.wait_for(4)
        os.write(self.master, b"\x1bh")
        self.wait_for_file(state / "hidden", None)
        self.wait_for(3)

    def test_time_details_use_blame_labels_in_both_modes(self):
        self.wait_for(3)
        old = time.time() - 90 * 86400
        os.utime(self.home / "files/alpha.go", (old, old))
        state = self.state_directory()
        self.request("trigger(alt-o)")
        self.wait_for_file(state / "sort", "mtime-desc\n")
        self.wait_for(3)
        for recursive, count in [(False, 3), (True, 4)]:
            with self.subTest(recursive=recursive):
                if recursive:
                    self.request("trigger(alt-r)")
                    self.wait_for(count)
                deadline = time.monotonic() + 5
                while time.monotonic() < deadline:
                    rows = {Path(item["text"].split("\t")[0]).name:
                            item["text"].split("\t") for item in self.request()["matches"]}
                    if rows.get("alpha.go", [""] * 5)[4].strip() == "3m":
                        break
                    time.sleep(0.04)
                self.assertEqual(rows["alpha.go"][4].strip(), "3m")
                self.assertEqual(rows["child"][4].strip(), "now")
                self.request("change-query(3m)")
                self.wait_for(0)
                self.request("change-query(alpha)")
                self.wait_for(2)
                self.request("change-query()")
                self.wait_for(count)

    def test_sort_details_stay_right_aligned_with_long_names_and_resize(self):
        self.wait_for(3)
        state = self.state_directory()
        long_name = "long-" + "界" * 80 + ".txt"
        with (self.home / "files" / long_name).open("wb") as file:
            file.truncate(53_000_000)
        (state / "sort").write_text("mtime-asc\n")
        start = len(self.output)
        self.request("trigger(alt-o)")
        self.wait_for_file(state / "sort", "size-desc\n")
        self.wait_for(4)

        def drawn_widths(start):
            text = self.output[start:].decode(errors="replace")
            text = re.sub(r"\x1b\[[0-9;]*m", "", text)
            rows = re.findall(r"\x1b\[\d+G([^\x1b]*(?:53MB|0B))", text)
            return [(row, sum(2 if unicodedata.east_asian_width(char) in "WF" else 1
                              for char in row)) for row in rows]

        def wait_for_columns(start, width):
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                widths = drawn_widths(start)
                if (any("53MB" in row and cells == width for row, cells in widths)
                        and any("0B" in row and cells == width for row, cells in widths)):
                    self.assertTrue(all(not row.startswith("  ") for row, _ in widths))
                    return
                time.sleep(0.04)
            self.fail(f"Rows did not align at {width} cells: {widths}")

        wait_for_columns(start, 156)
        start = len(self.output)
        fcntl.ioctl(self.slave, termios.TIOCSWINSZ, struct.pack("HHHH", 36, 90, 0, 0))
        wait_for_columns(start, 86)
        self.request("change-query(53MB)")
        self.wait_for(0)
        self.request("change-query(long-)")
        self.wait_for(1)
        self.assertEqual(self.request()["current"]["text"].split("\t")[0],
                         str((self.home / "files" / long_name).resolve()))
        self.request("change-prompt(regex> )")
        self.request("change-query(53MB)")
        self.wait_for(0)
        self.request("change-query(long-.*txt$)")
        self.wait_for(1)

    def test_repeated_resizes_with_preview_keep_browse_responsive(self):
        self.wait_for(3)
        state = self.state_directory()
        self.request("change-preview-window(right,50%,border-sharp)")
        self.request("trigger(alt-o)")
        self.wait_for_file(state / "sort", "mtime-desc\n")
        self.wait_for(3)
        # Keep the directory preview visible, as in the reported failure.
        selected = str((self.home / "files/child").resolve())
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            current = self.request()["current"]["text"].split("\t")
            if current[0] == selected and current[4].strip() == "now":
                break
            self.request("pos(1)")
            time.sleep(0.02)
        self.assertEqual(current[0], selected)
        self.assertEqual(current[4].strip(), "now")
        self.request("pos(1)")
        start = len(self.output)
        for _ in range(10):
            for columns in (90, 81, 78, 75, 72, 70, 68, 65, 70, 80, 100, 160):
                fcntl.ioctl(self.slave, termios.TIOCSWINSZ,
                            struct.pack("HHHH", 29, columns, 0, 0))
                time.sleep(0.015)
                self.assertEqual(self.request()["query"], "")
            self.wait_for(3)
        self.assertGreater(len(self.output), start)
        self.assertEqual(self.wait_for(3)["current"]["text"].split("\t")[0], selected)
        self.request("change-query(child)")
        self.assertEqual(self.wait_for(1)["current"]["text"].split("\t")[0], selected)
        os.write(self.master, b"\x1b")
        self.process.communicate(timeout=5)
        self.assertEqual(self.process.returncode, 130)

    def test_option_arrows_move_by_character_without_changing_directory(self):
        self.wait_for(3, "fuzzy> ")
        state = self.state_directory()
        directory = (state / "dir").read_text()
        self.request("change-query(one two)")
        self.expected_query = "one two"
        self.wait_for(0)
        self.expected_query = "one tXwo"
        os.write(self.master, b"\x1bb\x1bbX")
        self.wait_for(0)
        self.expected_query = "one tXwYo"
        os.write(self.master, b"\x1bfY")
        self.wait_for(0)
        self.assertEqual((state / "dir").read_text(), directory)

    def test_left_presses_reach_root(self):
        self.wait_for(3, "fuzzy> ")
        # browse resolves the initial path; macOS's /tmp is itself a symlink to /private/tmp.
        child = (self.home / "files").resolve()
        for directory in (self.home / "files").resolve().parents:
            self.request("trigger(left)")
            rows = subprocess.check_output(
                [str(ROOT / ".local/share/browse/provide-contents"), str(directory)])
            self.wait_for(len(rows.splitlines()))
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                state = self.request()
                if (state.get("current") or {}).get("text", "").split("\t")[0] == str(child):
                    break
                time.sleep(0.04)
            else:
                self.fail(f"Cursor did not return to {child}: {state}")
            child = directory
        self.assertNotIn("realpath:", self.terminal())
        self.request("change-query(Users)")
        self.wait_for(1)
        self.request("accept")
        output, _ = self.process.communicate(timeout=5)
        self.assertEqual(output.decode().strip(), "/Users")

    def test_cycle_case_help_and_reload(self):
        self.wait_for(3, "fuzzy> ")
        state = self.state_directory()
        self.request("change-query(alpha)")
        self.wait_for(2)
        os.write(self.master, b"\x1bi")
        self.wait_for(1)
        for mode in ["words", "phrase", "regex"]:
            os.write(self.master, b"\x1bs")
            self.wait_for(1, mode + "> ")
        self.request("change-query(^alpha\\.go$)")
        self.wait_for(1)
        os.write(self.master, b"\t")
        self.wait_for_file(state / "marks", str((self.home / "files/alpha.go").resolve()) + "\n")
        self.wait_for(1)
        self.request("change-query(needle)")
        self.wait_for(0)
        os.write(self.master, b"\x1br")
        self.wait_for(1)
        self.request("trigger(left)")
        self.wait_for(1)
        self.request("accept")
        output, _ = self.process.communicate(timeout=5)
        self.assertEqual(output.decode().strip(), str((self.home / "files/alpha.go").resolve()))


class History(Interactive):
    extra_functions = ["cmdlog-history-widget"]

    def program(self):
        binary = self.home / "bin/cmdlog"
        binary.parent.mkdir()
        binary.write_text('''#!/bin/sh
case "$1" in
  search)
    case " $* " in
      *' --output '*)
        printf 'old\\tdate\\t0\\tbuild\\tFatal Error old output\\nnew\\tdate\\t0\\tbuild\\tSuccess\\n'
        exit ;;
    esac
    if [ "$2" = --here ]; then
      printf 'here\\tdate\\t0\\tGit Here\\n'
    else
      printf 'all\\tdate\\t0\\tGit Push\\nother\\tdate\\t0\\talpha\\n'
    fi ;;
  get) printf 'command-%s' "$2" ;;
  copy-output) printf '%s' "$2" > "$HOME/copied-id" ;;
esac
''')
        binary.chmod(0o755)
        return '''
export PATH="$HOME/bin:$PATH"
_save_highlight_context() { REPLY=$(mktemp) }
zle() { : }
cmdlog-history-widget
print -r -- "$LBUFFER"
'''

    def test_cycle_case_help_and_reload(self):
        self.wait_for(2, "fuzzy> ")
        self.request("change-query(git)")
        self.wait_for(1)
        os.write(self.master, b"\x1bi")
        self.wait_for(0)
        os.write(self.master, b"\x1bi")
        self.wait_for(1)
        # The binding uses FZF_KEY to distinguish alt+r from alt+t.
        os.write(self.master, b"\x1br")
        self.wait_for(1)
        for mode in ["words", "phrase", "regex"]:
            os.write(self.master, b"\x1bs")
            self.wait_for(1, mode + "> ")
        self.request("change-query(^git here$)")
        self.wait_for(1)
        os.write(self.master, b"\x1bt")
        self.wait_for(1)
        self.request("accept")
        output, _ = self.process.communicate(timeout=5)
        self.assertEqual(output.decode().strip(), "command-here")

    def test_tab_does_not_toggle_case(self):
        self.wait_for(2, "fuzzy> ")
        self.request("change-query(git)")
        self.wait_for(1)
        self.expected_query = "gitx"
        os.write(self.master, b"\tx")
        self.wait_for(0)
        self.expected_query = "git"
        os.write(self.master, b"\x7f")
        self.wait_for(1)

    def test_output_target_preserves_query_modes_copy_and_selected_run(self):
        self.wait_for(2)
        self.request("change-query(error)")
        self.wait_for(0)
        os.write(self.master, b"\x1bf")
        state = self.wait_for(1)
        self.assertIn("build", state["current"]["text"])
        self.assertNotIn("Fatal", state["current"]["text"])
        os.write(self.master, b"\x1bi")
        self.wait_for(0)
        os.write(self.master, b"\x1bi")
        self.wait_for(1)
        for mode in ["words", "phrase", "regex"]:
            os.write(self.master, b"\x1bs")
            self.wait_for(1, mode + "> ")
        self.request("change-query(^Fatal Error old output$)")
        self.wait_for(1)
        os.write(self.master, b"\x1bc")
        deadline = time.monotonic() + 5
        copied = self.home / "copied-id"
        while not copied.exists() and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertEqual(copied.read_text(), "old")
        self.wait_for(1)
        os.write(self.master, b"\x1bf")
        self.wait_for(0)
        os.write(self.master, b"\x1bf")
        self.wait_for(1)
        os.write(self.master, b"\x1br")
        self.wait_for(1)
        os.write(self.master, b"\x1bt")
        self.wait_for(1)
        self.request("accept")
        output, _ = self.process.communicate(timeout=5)
        self.assertEqual(output.decode().strip(), "command-old")


class Claude(Interactive):
    extra_functions = ["claude-search"]
    resize_match_count = 6

    def program(self):
        for name, directory in [("here", str(ROOT)), ("elsewhere", "/elsewhere")]:
            transcript = self.home / "transcripts" / name / "session.md"
            transcript.parent.mkdir(parents=True)
            transcript.write_text(
                f"# Session\n\n2026-11-18 12:00 · {directory} · session-{name}\n\n"
                f"## Me · 12:00\n\nGit {name}\n"
                f"\n## Claude\n\nShared {name}\n"
                "\n## Me · 12:01\n\nShared common\n")
        return '''
claude-transcripts() { print -r -- "$HOME/transcripts" }
claude() { print -r -- "$*" }
claude-search
'''

    def test_cycle_case_help_and_reload(self):
        self.wait_for(6, "words> ")
        self.request("change-query(git)")
        self.wait_for(2)
        os.write(self.master, b"\x1bi")
        self.wait_for(0)
        os.write(self.master, b"\x1bi")
        self.wait_for(2)
        os.write(self.master, b"\x1br")
        self.wait_for(1)
        for mode in ["phrase", "regex"]:
            os.write(self.master, b"\x1bs")
            self.wait_for(1, mode + "> ")
        self.request("change-query(Git (here|elsewhere)$)")
        self.wait_for(1)
        self.request("accept")
        output, _ = self.process.communicate(timeout=5)
        self.assertEqual(output.decode().strip(), "--resume session-here")

    def wait_for_session_highlight(self, count, selected_count, position=None):
        self.wait_for(count)
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            state = self.request()
            selected = state["selected"]
            current = state["current"]
            at_position = position is None or state["position"] == position - 1
            same_session = not current or all(
                row["text"].split("\t")[0] == current["text"].split("\t")[0] for row in selected)
            if at_position and len(selected) == selected_count and same_session:
                return state
            time.sleep(0.02)
        self.fail(f"Unexpected session highlight: {state}")

    def test_session_highlight_follows_cursor_and_accepts_one_transcript(self):
        state = self.wait_for_session_highlight(6, 3)
        position, original = next((index, row["text"]) for index, row in enumerate(state["matches"], 1)
                                  if Path(row["text"].split("\t")[0]).parent.name == "here")
        resume_position = position
        for position in range(1, 7):
            self.request(f"pos({position})")
            state = self.wait_for_session_highlight(6, 3, position)
        # Native selection keys must not alter the highlight or move the cursor.
        for key in ("tab", "btab", "right-click", "shift-left-click", "shift-right-click"):
            self.request(f"trigger({key})")
            state = self.wait_for_session_highlight(6, 3, 6)
        # Resume a session in an existing directory once, despite three highlighted results.
        self.request(f"pos({resume_position})")
        state = self.wait_for_session_highlight(6, 3, resume_position)
        self.assertEqual(state["current"]["text"], original)
        expected = "session-" + Path(original.split("\t")[0]).parent.name
        os.write(self.master, b"\r")
        output, _ = self.process.communicate(timeout=5)
        self.assertEqual(output.decode().strip(), "--resume " + expected)

    def test_session_highlight_updates_after_filtering_and_scope_changes(self):
        self.wait_for_session_highlight(6, 3)
        self.request("change-query(Shared)")
        self.wait_for_session_highlight(4, 2)
        self.request("change-query(Shared !elsewhere !common)")
        self.wait_for_session_highlight(1, 1)
        self.request("change-query(missing)")
        self.wait_for_session_highlight(0, 0)
        self.request("change-query()")
        self.wait_for_session_highlight(6, 3)
        os.write(self.master, b"\x1br")
        self.wait_for_session_highlight(3, 3)
        os.write(self.master, b"\x1br")
        self.wait_for_session_highlight(6, 3)
        os.write(self.master, b"\x1bs\x1bs")  # Words -> phrase -> regex.
        self.wait_for(6, "regex> ")
        self.request("change-query(Shared)")
        self.wait_for_session_highlight(4, 2)
        self.request("change-query(shared)")
        self.wait_for_session_highlight(4, 2)
        os.write(self.master, b"\x1bi")
        self.wait_for_session_highlight(0, 0)
        os.write(self.master, b"\x1bi")
        self.wait_for_session_highlight(4, 2)

    def test_session_highlight_keeps_preview_on_focused_message(self):
        self.wait_for_session_highlight(6, 3)
        self.request(r'change-preview(printf "%s\n" {n} >> "$HOME/previews")+show-preview')
        previews = self.home / "previews"
        for position in (1, 6, 2, 5):
            self.request(f"pos({position})")
            self.wait_for_session_highlight(6, 3, position)
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                lines = previews.read_text().splitlines() if previews.exists() else []
                if lines and lines[-1] == str(position - 1):
                    break
                time.sleep(0.02)
            else:
                self.fail(f"Preview did not follow the cursor: {lines}")
            # Visiting rows to colour the group must not launch their previews.
            self.assertTrue(set(lines) <= {"0", "5", "1", "4"}, lines)


def benchmark_history():
    """Exercise the real source and matcher at both retention limits, without personal history."""
    with tempfile.TemporaryDirectory(prefix="cmdlog-capacity-", dir="/tmp") as tmp:
        binary = Path(tmp) / "cmdlog"
        subprocess.run(["go", "build", "-o", str(binary), "."], cwd=ROOT / "cmdlog", check=True)
        previous = os.environ.copy()
        os.environ.update(CMDLOG_DIR=tmp, CMDLOG_HIGHLIGHT="")
        try:
            subprocess.run([str(binary), "search"], check=True, stdout=subprocess.DEVNULL)
            with sqlite3.connect(Path(tmp) / "history.db") as db:
                # 10,000 executions and 100 MiB across both versions; each output is ~5 KiB.
                size = (100 << 20) // 20000
                text = ("build src/module.go:42 testing package example 界\n" * 200).encode()
                text = text[:size - 32].decode(errors="ignore")
                rows = []
                for i in range(10000):
                    output = text + f"\nresult-{i:05d} complete"
                    rows.append((i, f"build {i}", output, output, len(output.encode()) * 2))
                db.executemany("INSERT INTO commands(session,started,dir,command,output,output_plain,output_bytes) VALUES ('bench',?,'/tmp',?,?,?,?)", rows)
                used = db.execute("SELECT sum(output_bytes) FROM commands").fetchone()[0]
            del rows
            cache = search.Cache("4..", "history")
            start = time.monotonic()
            cache.source(str(binary) + " search --output", "5..")
            try:
                while cache.loading:
                    time.sleep(0.01)
                assert len(cache.rows) == 10000
                print(f"10,000 executions; {used / (1 << 20):.2f} MiB stored; load {time.monotonic() - start:.3f}s", flush=True)
                for mode, query in [("fuzzy", "r09999"), ("words", "result-09999 complete"),
                                    ("phrase", "result-09999 complete"),
                                    ("regex", "result-09999 complete$")]:
                    times = []
                    for sensitive in (False, True):
                        start = time.monotonic()
                        result = cache.request(dict(action="query", query=query, prompt=mode,
                                                    sensitive=sensitive))
                        times.append(time.monotonic() - start)
                        assert b"build 9999" in result
                        assert b"result-09999" not in result
                    print(f"{mode}: insensitive {times[0]:.3f}s; sensitive {times[1]:.3f}s", flush=True)
                for mode in ("fuzzy", "words", "phrase", "regex"):
                    start = time.monotonic()
                    result = cache.request(dict(action="query", query="zzzzMissingNeedle", prompt=mode, sensitive=False))
                    assert result == b""
                    print(f"{mode} no match: {time.monotonic() - start:.3f}s", flush=True)
                # Also cover the opposite distribution: the full budget in 200 maximum-sized
                # outputs, with the other 9,800 execution records retaining no output.
                with sqlite3.connect(Path(tmp) / "history.db") as db:
                    db.execute("UPDATE commands SET output=NULL, output_plain=NULL, output_bytes=0")
                    for i in range(200):
                        suffix = f" result-{i:05d} complete"
                        output = ("build log record 0123456789\n" * 11000)[:(256 << 10) - len(suffix)] + suffix
                        db.execute("UPDATE commands SET output=?, output_plain=?, output_bytes=? WHERE id=?", (output, output, len(output)*2, i+1))
                start = time.monotonic()
                cache.source(str(binary) + " search --output", "5..")
                while cache.loading:
                    time.sleep(0.01)
                assert len(cache.rows) == 200
                print(f"200 maximum-sized outputs; 100 MiB stored; load {time.monotonic() - start:.3f}s", flush=True)
                for mode, query in [("fuzzy", "r00199"), ("words", "result-00199 complete"),
                                    ("phrase", "result-00199 complete"), ("regex", "result-00199 complete$")]:
                    start = time.monotonic()
                    result = cache.request(dict(action="query", query=query, prompt=mode, sensitive=False))
                    assert b"build 199\n" in result
                    print(f"{mode}: {time.monotonic() - start:.3f}s", flush=True)
            finally:
                cache.stop()
        finally:
            os.environ.clear()
            os.environ.update(previous)


if __name__ == "__main__":
    if sys.argv[1:] == ["--benchmark-history"]:
        benchmark_history()
    else:
        unittest.main()
