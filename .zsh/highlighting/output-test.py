"""Run with python3 .zsh/highlighting/output-test.py (requires zsh and zsh-syntax-highlighting)."""

from pathlib import Path
import shlex
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
PINK = "fg=#f5c2e7"
GREEN = "fg=#a6e3a1"
FORMAT = "fg=#f5e0dc"
ERROR = "fg=#f38ba8"


class OutputHighlighting(unittest.TestCase):
    def test_function_declarations(self):
        name = "install_formula_if_missing"
        blue = "fg=#89b4fa"
        definition = '''install_formula_if_missing() {
  local formula="$1"
  shift
  local executable
  for executable in "$@"; do
    if ! command -v "$executable" >/dev/null 2>&1; then
      brew install "$formula"
      return
    fi
  done
}'''
        self.check_cases([
            (definition, name, [blue] * len(name)),
            (f"{name} () {{ :; }}", name, [blue] * len(name)),
            (f"outer() {{ {name}() {{ :; }}; }}", name, [blue] * len(name)),
            ("echo() { :; }", "echo", [blue] * 4),
            (name, name, [ERROR] * len(name)),
            (f'echo "{name}()"', name, [GREEN] * len(name)),
            (f"echo '{name}()'", name, [GREEN] * len(name)),
            (f"# {name}() {{ :; }}", name, ["fg=#9399b2,italic"] * len(name)),
        ], "setopt interactivecomments\n")

    def test_escaped_path_brackets(self):
        filename = 'CS4218-QuestionBank(Unit+Integration+CFG+TestGen+PerfTest).pdf'
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / filename
            path.touch()
            for existing in (True, False):
                if not existing:
                    path.unlink()
                command = 'pdftotext ' + str(path).replace('(', r'\(').replace(')', r'\)')
                plain = 'fg=#cdd6f4' + (',underline' if existing else '')
                escape = PINK + (',underline' if existing else '')
                self.check_cases([
                    (command, r'\(', [escape, plain]),
                    (command, r'\)', [escape, plain]),
                ])

    def test_heredocs(self):
        delimiter = "fg=#cba6f7"
        command = "fg=#89b4fa"
        cases = [
            ("cat <<EOF\nhi\nEOF", "hi", [GREEN] * 2),
            ("cat <<EOF\nhi\nEOF", "EOF", [delimiter] * 3),
            ("cat <<EOF\nhi", "hi", [GREEN] * 2),
            ("cat <<EOF\n' \" # <<NOPE\nEOF\necho ok", "echo", [command] * 4),
            ("cat <<EOF\n' \" # <<NOPE\nEOF\necho ok", "# <<NOPE", [GREEN] * 8),
            ("cat <<EOF\n\"$USER\"\nEOF", "$USER", [FORMAT] * 5),
            ("cat <<EOF\n$(echo hi)\nEOF", "echo", [command] * 4),
            ("cat <<EOF\n`echo hi`\nEOF", "echo", [command] * 4),
            ("cat <<'EOF'\n$USER $(echo hi)\nEOF", "$USER", [GREEN] * 5),
            ('cat <<"EOF"\n$USER\nEOF', "$USER", [GREEN] * 5),
            (r"cat <<E\OF" + "\n$USER\nEOF", "$USER", [GREEN] * 5),
            ("cat <<-EOF\n\thi\n\tEOF\necho ok", "hi", [GREEN] * 2),
            ("cat <<-EOF\n\thi\n\tEOF\necho ok", "echo", [command] * 4),
            ("cat <<A <<'B'\n$USER\nA\n$USER two\nB\necho ok", "two", [GREEN] * 3),
            ("cat <<A\n'\nA\ncat <<B\nsecond\nB", "second", [GREEN] * 6),
            ("cat <<EOF\n EOF\nstill body\nEOF", "still body", [GREEN] * 10),
            ("cat <<EOF\nEOF trailing\nbody\nEOF", "body", [GREEN] * 4),
            ("echo '<<EOF'\necho ok", "ok", ['fg=#cdd6f4'] * 2),
            ("cat <<<EOF\necho ok", "echo", [command] * 4),
            ("(( 1 << 2 ))\necho ok", "echo", [command] * 4),
        ]
        self.check_cases(cases)
        self.check_cases([("# <<EOF\necho ok", "echo", [command] * 4)],
                         "setopt interactivecomments\n")

    def test_heredoc_continuation(self):
        script = r'''source "$1" /dev/null
PREBUFFER=$2 BUFFER=$3 CURSOR=${#3}
_highlight_styles
print -rl -- $styles
'''
        for previous, current, colour in [
            ("cat <<EOF\n", "hi", GREEN),
            ("cat <<EOF\nhi\n", "EOF", "fg=#cba6f7"),
            ("cat <<EOF\nhi\nEOF\n", "echo", "fg=#89b4fa"),
            ("cat <<'EOF'\n", "$USER", GREEN),
            ("cat <<EOF\n", "$USER", FORMAT),
        ]:
            with self.subTest(previous=previous, current=current):
                result = subprocess.run(
                    ["zsh", "-f", "-c", script, "zsh",
                     str(ROOT / ".zsh/highlighting/highlight-commands.zsh"), previous, current],
                    stdin=subprocess.DEVNULL, text=True, capture_output=True, check=True, cwd=ROOT,
                )
                self.assertEqual(result.stderr, "")
                self.assertEqual(result.stdout.splitlines(), [colour] * len(current))

    def test_shuffle_output_strings(self):
        cases = []
        for short, long in [('r', 'out-record-sep'), ('f', 'out-field-sep'),
                            ('a', 'out-start'), ('z', 'out-end'), ('b', 'out-bounds')]:
            for value, expected in [
                ('.*(a)+', [GREEN] * 6),
                (r'\n', [PINK] * 2),
                (r'\t', [PINK] * 2),
                (r'\x41', [PINK] * 4),
                (r'\0123', [PINK] * 5),
                (r'\123', [GREEN] * 4),
                (r'\d', [GREEN] * 2),
                (r'\\', [PINK, GREEN]),
            ]:
                for option in ('-' + short, '-t' + short, '--' + long + '=', '--' + long + ' '):
                    cases.append(('shuffle ' + option + shlex.quote(value) + ' 1,0', value, expected))
        # Uppercase input options still use regex syntax, and option parsing still finds the order.
        for option in ('-F', '--field-sep=', '--field-sep '):
            cases.append(('shuffle ' + option + "'.*' -f'|' 1,0", '.*', [PINK, 'fg=#89dceb']))
        cases.append((r"shuffle -f'\n' 1,0", '1,0', ['fg=#f9e2af', 'fg=#9399b2', 'fg=#f9e2af']))
        self.check_cases(cases, 'shuffle() { :; }\n')

    def test_shuffle_order(self):
        number, operator, punctuation = 'fg=#f9e2af', 'fg=#89dceb', 'fg=#9399b2'
        keyword = 'fg=#cba6f7'
        self.check_cases([
            ("shuffle --sort '--fields=0 -nr' --uniq '--fields=1 -g' '2,0'",
             '2,0', [number, punctuation, number]),
            ("shuffle --uniq=--fields=1 --sort='--fields=0 -n' '2,0'",
             '2,0', [number, punctuation, number]),
            ("shuffle '!0,...'", '!0,...',
             [operator, punctuation, punctuation] + [keyword] * 3),
            ("shuffle '!-1--2,...'", '!-1--2',
             [operator, operator, punctuation, operator, operator, punctuation]),
            ("shuffle '!oops'", '!oops', [ERROR] * 5),
            ("shuffle '0--2'", '0--2', [number, operator, operator, number]),
            ("shuffle '-1-0'", '-1-0', [operator, number, operator, number]),
            ("shuffle '-1--2'", '-1--2', [operator, number, operator, operator, number]),
            ('shuffle \'join("",1-5,7),...\'', 'join("",1-5,7),...',
             [keyword] * 4 + [punctuation] + [GREEN] * 2 +
             [punctuation, number, operator, number, punctuation, number, punctuation,
              punctuation] + [keyword] * 3),
            ('shuffle \'join("/",0,join("",-1)),...\'', '-1)),...',
             [operator, number, punctuation, punctuation, punctuation] + [keyword] * 3),
            ('shuffle \'join(0,1)\'', '0,1)', [ERROR] * 4),
            ('shuffle \'join("",0,)\'', ')', [ERROR]),
            ('shuffle -f: input.txt', 'input.txt', [ERROR] * 9),
        ], 'shuffle() { :; }\n')

    def test_nested_field_selections(self):
        number, operator, punctuation = 'fg=#f9e2af', 'fg=#89dceb', 'fg=#9399b2'
        keyword = 'fg=#cba6f7'
        cases = []
        for tool in ('sort', 'uniq'):
            for options, token, expected in (
                ('--fields=1,-2', '1,-2', [number, punctuation, operator, number]),
                ('--fields 1,-2', '1,-2', [number, punctuation, operator, number]),
                ("--fields='1,-2'", '1,-2', [number, punctuation, operator, number]),
                ('--fields="1,-2"', '1,-2', [number, punctuation, operator, number]),
                ("--fields='join(\" \",0,-1)'", 'join(', [keyword] * 4 + [punctuation]),
                ("--fields='join(\" \",0,-1)'", '0,-1', [number, punctuation, operator, number]),
                ('--fields=!0,...', '!0,...', [operator, punctuation, punctuation] + [keyword] * 3),
                ('--fields=oops', 'oops', [ERROR] * 4),
                ('--fields="1,-2', '1,-2', [number, punctuation, operator, number]),
                ('-- --fields=7', '7', [GREEN]),
            ):
                for attached in (False, True):
                    args = ['shuffle', '--' + tool, options, '2,0']
                    if attached:
                        args[1:3] = ['--' + tool + '=' + options]
                    cases.append((shlex.join(args), token, expected))
        cases.extend([
            ("shuffle --sort '--temporary-directory --fields=7 --fields=1,-2' 2,0",
             '7', [GREEN]),
            ("shuffle --uniq '-s --fields=7 --fields=1,-2' 2,0", '7', [GREEN]),
            (r"shuffle --sort '--fields=1,\-2' 2,0", r'\-2', [GREEN, operator, number]),
            (r'shuffle --uniq "--fields=\"1,-2\"" 2,0',
             '1,-2', [number, punctuation, operator, number]),
        ])
        self.check_cases(cases, 'shuffle() { :; }\n')

    def test_field_tools(self):
        number, operator, punctuation = 'fg=#f9e2af', 'fg=#89dceb', 'fg=#9399b2'
        self.check_cases([
            ("sort --fields='1,-1' -F: -n", '1,-1', [number, punctuation, operator, number]),
            ("uniq --global -F: --fields '0--2'", '0--2', [number, operator, operator, number]),
            ("sort --fields=0 -tA'.*'", '.*', [PINK, operator]),
            ("uniq --fields=0 --end='.*'", '.*', [PINK, operator]),
        ], 'sort() { :; }\nuniq() { :; }\n')

    def test_runtime_escape_rules(self):
        # Check the semantic differences that the colouring relies on, against the actual builtin
        # implementations.
        cases = [
            (r"print '\h'", b"h\n"),
            (r"echo '\h'", b"\\h\n"),
            (r"printf '\h'", b"\\h"),
            (r"print -r '\n'", b"\\n\n"),
            (r"echo -E '\n'", b"\\n\n"),
            (r"echo -e '\n'", b"\n\n"),
            (r"print -rf '%b' '\n'", b"\n"),
            (r"printf '%s' '\n'", b"\\n"),
            (r"printf '%b' '\n'", b"\n"),
            (r"print -b '^G'", b"\x07\n"),
        ]
        for command, expected in cases:
            with self.subTest(command=command):
                result = subprocess.run(["zsh", "-f", "-c", command],
                    capture_output=True, check=True)
                self.assertEqual(result.stdout, expected)
                self.assertEqual(result.stderr, b"")

    def check_cases(self, cases, context=""):
        with tempfile.TemporaryDirectory() as directory:
            context_file = Path(directory) / "context.zsh"
            context_file.write_text(context)
            result = subprocess.run(
                ["zsh", "-f", str(ROOT / ".zsh/highlighting/highlight-commands.zsh"),
                 "--ranges", str(context_file)],
                input="".join(str(command.count("\n") + 1) + "\n" + command + "\n"
                              for command, _, _ in cases),
                text=True, capture_output=True, check=True, cwd=ROOT,
            )
        self.assertEqual(result.stderr, "")
        lines = result.stdout.splitlines()
        self.assertEqual(len(lines), len(cases), result.stdout)
        for line, (command, token, expected) in zip(lines, cases):
            with self.subTest(command=command, token=token):
                start = command.index(token)
                ranges = [entry.split(":", 3) for entry in line.split()[1:]]
                positions = {}
                base = 0
                for row, text in enumerate(command.split("\n"), 1):
                    for range_row, lo, hi, style in ranges:
                        if int(range_row) == row:
                            positions.update((base + col, style) for col in range(int(lo), int(hi)))
                    base += len(text) + 1
                actual = [positions.get(position) for position in range(start, start + len(expected))]
                self.assertEqual(actual, expected)

    def test_escape_semantics(self):
        cases = []
        for command in ("print", "echo", "printf"):
            for token in (r"\n", r"\t", r"\x41", r"\u0041"):
                cases.append((command + " " + shlex.quote(token), token, [PINK] * len(token)))
            cases.append((command + " " + shlex.quote(r"\\hello"), r"\\", [PINK, GREEN]))
        cases += [
            (r"print '\hello'", r"\h", [PINK, GREEN]),
            (r"echo '\hello'", r"\h", [GREEN, GREEN]),
            (r"printf '\hello'", r"\h", [GREEN, GREEN]),
            (r"print '\C-x'", r"\C-x", [PINK] * 4),
            (r"print '\M-\C-x'", r"\M-\C-x", [PINK] * 7),
            (r"print -b '^G'", "^G", [PINK, PINK]),
            (r"print -b '\cX'", r"\c", [PINK, GREEN]),
            (r"echo '\123'", r"\123", [GREEN] * 4),
            (r"echo '\0123'", r"\0123", [PINK] * 5),
            (r"printf '\123'", r"\123", [PINK] * 4),
            (r"print -r '\n'", r"\n", [GREEN, GREEN]),
            (r"print -r -b '^G'", "^G", [GREEN, GREEN]),
            (r"echo -E '\n'", r"\n", [GREEN, GREEN]),
            (r"echo -Ee '\n'", r"\n", [PINK, PINK]),
            (r"echo -eE '\n'", r"\n", [GREEN, GREEN]),
            (r"print -R '\n'", r"\n", [GREEN, GREEN]),
            (r"print -R -e '\n'", r"\n", [PINK, PINK]),
            (r"print -R -e '\E'", r"\E", [GREEN, GREEN]),
            (r"print -u2 '\n'", r"\n", [PINK, PINK]),
            (r"print -v result '\n'", r"\n", [PINK, PINK]),
            (r'''echo "hello $USER\n"''', r"\n", [PINK, PINK]),
            (r'''print "hello $USER\n"''', "$USER", [FORMAT] * 5),
            (r'''print -r "hello $USER\n"''', r"\n", [GREEN, GREEN]),
        ]
        self.check_cases(cases)

    def test_formats_and_argument_selection(self):
        cases = [
            (r"printf '%-10.3s\n' text", "%-10.3s", [FORMAT] * 7),
            (r"printf '%% %s' text", "%%", [PINK, GREEN]),
            (r"printf '%s' '\n'", r"\n", [GREEN, GREEN]),
            (r"printf '%b' '\n'", r"\n", [PINK, PINK]),
            (r"printf '%b' '\\hello'", r"\\", [PINK, GREEN]),
            (r"printf '%*.*b' 5 2 '\n'", r"\n", [PINK, PINK]),
            (r"printf '%2$b %1$s' text '\n'", r"\n", [PINK, PINK]),
            (r"printf '%2$*1$b' 5 '\n'", r"\n", [PINK, PINK]),
            (r"printf '%1$b %1$s' '\n'", r"\n", [PINK, PINK]),
            (r"printf '%s %b' a b c '\n'", r"\n", [PINK, PINK]),
            (r"printf -v result '%b' '\n'", r"\n", [PINK, PINK]),
            (r"print -f '%b' '\n'", r"\n", [PINK, PINK]),
            (r"print -rf '%b' '\n'", r"\n", [PINK, PINK]),
            (r"print -rf '%s' '\n'", r"\n", [GREEN, GREEN]),
            (r"print -rf '\n'", r"\n", [PINK, PINK]),
            (r"print -f'%s\n' text", "%s", [FORMAT, FORMAT]),
            (r"print -f '%s %b' a b c '\n'", r"\n", [PINK, PINK]),
            (r"print -rf '%s %b' a b c '\n'", r"\n", [GREEN, GREEN]),
            (r"printf '%Y' text", "%Y", [ERROR, ERROR]),
            (r"printf '%' text", "%", [ERROR]),
            (r'''printf '%b' "$USER\n"''', r"\n", [PINK, PINK]),
            (r'''printf '%s' "$USER\n"''', r"\n", [GREEN, GREEN]),
            (r"print -P '%F{red}hello%f'", "%F{red}", [FORMAT] * 7),
            (r"print -Pf '%s' '%F{red}hello%f'", "%F{red}", [FORMAT] * 7),
            (r"print -P '%z'", "%z", [GREEN, GREEN]),
        ]
        self.check_cases(cases)

    def test_context_and_boundaries(self):
        self.check_cases([
            (r"e '\n'", r"\n", [PINK, PINK]),
            (r"raw '\n'", r"\n", [GREEN, GREEN]),
            (r"fmt '\n'", r"\n", [PINK, PINK]),
            (r"builtin print '\n'", r"\n", [PINK, PINK]),
            (r"true | echo '\n'", r"\n", [PINK, PINK]),
            (r'''echo "$(printf '%s' text)"''', "%s", [FORMAT, FORMAT]),
            (r"cat '\n'", r"\n", [GREEN, GREEN]),
            (r"printf '%s' '%b\n'", r"\n", [GREEN, GREEN]),
            (r"print -m '\n' text", r"\n", [GREEN, GREEN]),
        ], "alias e='echo -e'\nalias raw='print -r'\nalias fmt=\"printf '%b'\"\n")
        self.check_cases([(r"echo '\n'", r"\n", [GREEN, GREEN])],

                             "typeset -A zsyh_user_options=(\"${(kv)options[@]}\")\nzsyh_user_options[bsdecho]=on\n")


if __name__ == "__main__":
    unittest.main()
