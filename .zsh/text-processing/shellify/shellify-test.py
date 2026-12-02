#!/usr/bin/env python3
"""Check exported pipelines against the original helpers in a clean Zsh process."""
from pathlib import Path
import os
import re
import shlex
import shutil
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
SOURCE = '\n'.join('source ' + shlex.quote(str(HERE.parent / name))
                   for name in ('p/p.zsh', 'shuffle/shuffle.zsh', 'field-tools/field-tools.zsh',
                                'shellify/shellify.zsh')) + '\n'
SEARCH_SETUP = ('source ' + shlex.quote(str(HERE.parent / 'rg/rg.zsh')) + '\n'
                + re.search(r'^fd\(\) \{\n.*?^\}',
                            (HERE.parents[2] / '.zsh/filesystem.zsh').read_text(),
                            re.M | re.S).group() + '\n')


def shell(code, data=b'', args=()):
    return subprocess.run(['zsh', '-f', '-c', SOURCE + code, 'test', *args],
                          input=data, capture_output=True)


class Shellify(unittest.TestCase):
    def test_search_wrappers_keep_native_calls(self):
        for command in ('rg -n needle', 'fd -Ht f', 'rg -- --prose',
                        'rg -e --prose', 'fd -E -v needle', 'fd -- -v'):
            with self.subTest(command=command):
                self.assertEqual(self.generate(command, SEARCH_SETUP), (command + '\n').encode())
        self.assertEqual(self.generate('r needle', SEARCH_SETUP + "alias r='rg -i'"),
                         b'rg -i needle\n')
        self.assertEqual(self.generate('command rg --prose needle', SEARCH_SETUP),
                         b'rg --prose needle\n')

    def test_prose_search_exports(self):
        data = b'# keep\n# downloaded\nother\n'
        for command in ("rg --prose 'keep downloaded'", "rg --prose -F 'keep downloaded'",
                        "rg --prose -e 'keep downloaded' -e other",
                        "pattern='keep downloaded'; rg --prose \"$pattern\"",
                        "opts=(--prose); rg \"${opts[@]}\" 'keep downloaded'",
                        "printf 'keep downloaded\\n' > patterns; rg --prose -f patterns"):
            with self.subTest(command=command):
                script = self.generate(command, SEARCH_SETUP)
                self.assertNotIn(b'_RG_PROSE_DIR', script)
                self.assertNotIn(b'rg-prose.py', script)
                actual = self.run_script(script, data)
                expected = data if '-e other' in command else b'# keep\n# downloaded\n'
                self.assertEqual((actual.returncode, actual.stdout, actual.stderr), (0, expected, b''))
        script = self.generate("rg --prose 'keep downloaded'", SEARCH_SETUP)
        self.assertTrue(script.startswith(b'rg '))
        self.assertNotIn(b'python3', script)
        self.assertNotIn(b'--prose', script)
        self.assertNotIn(b'--pcre2', script)

    def test_search_exports_honour_regex_engine(self):
        for setup in (SEARCH_SETUP, SEARCH_SETUP + "alias rg='rg -P'\n"):
            for command in ("rg --prose --engine=default 'keep downloaded'",
                            "pattern='keep downloaded'; rg --prose --engine=default \"$pattern\"",
                            "printf 'keep downloaded\\n' > patterns; rg --prose --engine=default -f patterns"):
                with self.subTest(command=command, alias='alias rg' in setup):
                    script = self.generate(command, setup)
                    result = self.run_script(script, b'# keep\n# downloaded\n')
                    self.assertEqual((result.returncode, result.stdout, result.stderr),
                                     (0, b'# keep\n# downloaded\n', b''))
        script = self.generate("rg --prose 'keep downloaded'", SEARCH_SETUP + "alias rg='rg -P'\n")
        self.assertTrue(script.startswith(b'rg -P '))
        self.assertNotIn(b'--pcre2', script)

    def test_inverse_fd_exports(self):
        fixture = 'mkdir files; touch files/keep files/skip files/other; '
        for command in ('fd -v keep files', 'fd -vtf keep files',
                        'fd --invert-match keep files',
                        'pattern=keep; fd -v "$pattern" files',
                        'opts=(-v); fd "${opts[@]}" keep files'):
            with self.subTest(command=command):
                script = self.generate(fixture + command + ' | sort', SEARCH_SETUP)
                self.assertNotIn(b'$HOME', script)
                self.assertNotIn(b'fd-invert.py', script)
                actual = self.run_script(script)
                self.assertEqual((actual.returncode, actual.stdout, actual.stderr),
                                 (0, b'files/other\nfiles/skip\n', b''))

    def test_search_wrapper_fallbacks_and_overrides(self):
        for name in ('rg', 'fd'):
            script = self.generate(f'{name}() {{ printf custom; }}; {name} --prose', SEARCH_SETUP)
            result = self.run_script(script)
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'custom', b''))
        with tempfile.TemporaryDirectory() as directory:
            python = Path(directory) / 'python3'
            python.write_text('#!/bin/sh\nexit 99\n')
            python.chmod(0o755)
            for command, args, data, expected in (
                ('rg', ['keep'], b'keep\nskip\n', b'keep\n'),
                ('fd', ['keep', 'files'], b'', b'files/keep\n'),
            ):
                script = self.generate('mkdir files; touch files/keep; PATH="$1:$PATH"; shift; '
                                       + command + ' "$@"', SEARCH_SETUP)
                result = self.run_script(script, data, [directory, *args])
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b''))

    def test_field_wrappers(self):
        for command in ('sort --fields=1 -F: -n', 'field=1; sort --fields="$field" -F:',
                        'uniq --fields=0 -F:', 'uniq --global --fields=0 -F:', 'uniq --global -c',
                        'uniq -g', 'uniq -igc --fields=0 -F:'):
            with self.subTest(command=command):
                self.parity(command, b'b:2\na:10\na:10\nb:2\n')

    def test_direct_field_tool_expansion(self):
        self.assertEqual(self.generate('sort -n | uniq'), b'sort -n | uniq\n')
        self.assertEqual(self.generate('sort -n -- "$@"'), b'sort -n -- "$@"\n')
        for command in ('sort --fields=1 -F: -n', 'uniq --fields=0 -F:', 'uniq -gc'):
            with self.subTest(command=command):
                script = self.generate(command)
                self.assertIn(b'python3 -c ', script)
                for fallback in (b'_shellify_field_tool', b'def parse(', b'def tokens(',
                                 b'_shuffle_prepare', b'EXTRACT_COMMAND', b'\nsort()', b'\nuniq()'):
                    self.assertNotIn(fallback, script)
        script = self.generate('uniq -g')
        self.assertNotIn(b'def sorted_records(', script)
        self.assertNotIn(b'def adjacent_unique_records(', script)

    def test_dynamic_field_tools_keep_runtime_fallback(self):
        for command in ('field=1; sort --fields="$field" -F:',
                        'opts=(-g -c); uniq "${opts[@]}"',
                        'sort -n; field=0; sort --fields="$field"'):
            with self.subTest(command=command):
                script = self.generate(command)
                self.assertIn(b'_shellify_field_tool()', script)
                self.parity(command, b'b:2\na:10\na:10\nb:2\n')

    def test_exports_omit_command_prefixes(self):
        for command in ('sort -n | uniq', 'sort --fields=0', 'uniq -g',
                        'field=0; sort --fields="$field"', 'opts=(-g); uniq "${opts[@]}"',
                        'code="print uc"; p "$code"', 'order=...; shuffle "$order"'):
            with self.subTest(command=command):
                script = self.generate(command)
                for tool in ('sort', 'uniq', 'python3', 'perl', 'printf', 'cat'):
                    self.assertNotIn(('command ' + tool).encode(), script)
        self.assertEqual(self.generate('command sort -n | command -- uniq'), b'sort -n | uniq\n')
        script = self.generate('plain', "alias plain='command printf plain'")
        self.assertEqual(script, b'printf plain\n')
        script = self.generate('wrapped hi', 'wrapped() { command printf "%s" "$1"; }')
        self.assertNotIn(b'command printf', script)
        result = self.run_script(script)
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'hi', b''))

    def test_native_calls_do_not_recurse_into_bundled_functions(self):
        script = self.generate('sort', 'sort() { command sort -r "$@"; }')
        self.assertIn(b'env sort', script)
        self.assertNotIn(b'command sort', script)
        result = self.run_script(script, b'a\nb\n')
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'b\na\n', b''))
        script = self.generate('field=0; sort --fields="$field"; sort -n')
        self.assertIn(b'env sort -n', script)
        self.assertNotIn(b'command sort', script)
        result = self.run_script(script, b'b\na\n')
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'a\nb\n', b''))
        for command in ('printf() { printf shadow; }\ncommand printf native',
                        "alias printf='printf shadow'\ncommand printf native"):
            result = self.run_script(self.generate(command))
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'native', b''))

    def test_command_words_in_data_and_redirections(self):
        command = 'printf "%s" "command sort __SHELLIFY_NATIVE_0__"'
        self.assertEqual(self.generate(command), (command + '\n').encode())
        result = self.run_script(self.generate('command > out printf hi; cat out'))
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'hi', b''))
        self.assertEqual(self.generate('command --'), b':\n')

    def test_script_defined_field_tools_override_wrappers(self):
        for command in ('sort() { printf custom; }; sort --fields=0',
                        'function uniq { printf custom; }; uniq -g'):
            with self.subTest(command=command):
                result = self.run_script(self.generate(command))
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'custom', b''))

    def test_static_field_tool_behaviour(self):
        cases = [
            ('sort --fields=1 -F:', b'z:2\na:10\ny:2\n'),
            ('sort --fields=1 -F: -nrs', b'z:2\na:10\ny:2\n'),
            ('sort --fields=1 -F: -nu', b'z:2\na:10\ny:2\n'),
            ('sort --fields=0 -g -s', b'1e2\n3e1\n-2e3\n'),
            ('sort --fields=0 -h -s', b'2M\n10K\n1G\n'),
            ('sort --fields=0 -V -s', b'v10\nv2\nv1\n'),
            ('sort --fields=0 -M -s', b'Dec\nJan\nJun\n'),
            ('sort --fields=0 -df', b'B!\na?\nA.\n'),
            ('sort --fields=0 -b', b' z\nb\n a\n'),
            ('sort --fields="1,0" -F:', b'b:a\na:b\na:a\n'),
            ('sort --fields="..." -F:', b'a:\na\na:b\n'),
            ('sort --fields=1 -F: -p', b'b:2\ninvalid\na:1\n'),
            ('sort --fields=1 -F: -x', b'b:2\ninvalid\na:1\n'),
            ('sort --fields=1 -F: -e', b'b:2\ninvalid\na:1\n'),
            (r'sort --fields=0 -tB"\|" -F"\|"', b'| b | 2 |\n|a|1|\n'),
            ('sort --fields=1 -F: -R",+"', b'b:2,,a:1,'),
            ('sort --fields=1 -F: -z', b'b:2\0a:1\0'),
            ('sort --fields=0', b'b\0x\na\0y\n'),
            ('sort --fields=1 -F:', b'b:2\na:1'),
            ('sort --fields=0 -C', b'b\na\n'),
            ('sort --fields=0 -c', b'a\nb\n'),
            ('sort --fields=0 -cu', b'a\na\n'),
            ('uniq --fields=\'join("",0,1)\' -F:', b'a:bc\nab:c\n'),
            ('uniq --fields=0 -F: -R",+"', b'a:1,,a:2,b:3'),
            ('uniq --fields=1 -F: -p', b'a:x\ninvalid\nb:x\n'),
            ('uniq -g -f1', b'a x\nb y\nc x\n'),
            ('uniq -g -s1', b'ax\nby\ncx\n'),
            ('uniq -g', b'\xff\n\xfe\n\xff\n'),
        ]
        for flags in ('', '-c', '-d', '-u', '-i', '-D', '-Dprepend', '-Dseparate'):
            cases.append(('uniq --fields=0 -F: ' + flags, b'a:1\na:2\nb:3\nb:4\nc:5\n'))
        for flags in ('', '-c', '-d', '-u', '-D'):
            cases.append(('uniq --fields=0 -F: -g ' + flags, b'a:1\nb:2\na:3\nb:4\nc:5\n'))
        for command, data in cases:
            with self.subTest(command=command):
                script = self.generate(command)
                self.assertNotIn(b'_shellify_field_tool', script)
                expected = shell(command, data)
                actual = self.run_script(script, data)
                self.assertEqual((actual.returncode, actual.stdout, actual.stderr),
                                 (expected.returncode, expected.stdout, expected.stderr))

    def test_field_tool_runtime_filenames(self):
        with tempfile.TemporaryDirectory() as directory:
            a, b, out = [Path(directory) / name for name in ('a', 'b', 'out')]
            a.write_bytes(b'b:2\na:1\na:1\n')
            b.write_bytes(b'c:0\n')
            cases = [('sort --fields=1 -F: -- "$@"', [str(a), str(b)], b'c:0\na:1\na:1\nb:2\n'),
                     ('uniq -g -- "$1"', [str(a)], b'b:2\na:1\n'),
                     ('uniq --fields=0 -F: -- "$1" "$2"', [str(a), str(out)], b'')]
            for command, args, expected in cases:
                with self.subTest(command=command):
                    script = self.generate(command)
                    self.assertNotIn(b'_shellify_field_tool', script)
                    result = self.run_script(script, args=args)
                    self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b''))
            self.assertEqual(out.read_bytes(), b'b:2\na:1\n')
            command = shlex.join(['sort', '--fields=1', '-F:', '-n', '-s', '-S64K',
                                  '-T', directory, '-o', str(out), '--', str(a), str(b)])
            script = self.generate(command)
            self.assertNotIn(b'_shellify_field_tool', script)
            result = self.run_script(script)
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'', b''))
            self.assertEqual(out.read_bytes(), b'c:0\na:1\na:1\nb:2\n')
            script = self.generate('uniq -g -- "$@"')
            result = self.run_script(script, args=[str(a), str(b), str(out)])
            self.assertEqual(result.returncode, 2)
            self.assertIn(b'expected at most', result.stderr)
            dash = Path(directory) / '-g'
            dash.write_bytes(b'b:2\na:1\n')
            for options in ('', '-R",+"'):
                command = 'cd "$1"; sort --fields=1 -F: ' + options + ' -- -g'
                script = self.generate(command)
                result = self.run_script(script, args=[directory])
                expected = b'a:1\nb:2\n' if not options else b'b:2\na:1\n'
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b''))
                direct = shell(command, args=[directory])
                self.assertEqual((direct.returncode, direct.stdout, direct.stderr), (0, expected, b''))
            script = self.generate('uniq --fields=0 -F: -- "$1" "$1"')
            result = self.run_script(script, args=[str(a)])
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'', b''))
            self.assertEqual(a.read_bytes(), b'b:2\na:1\n')
            # `--` used as an option operand does not protect a subsequent unknown option.
            script = self.generate('sort -o -- "$@"')
            self.assertIn(b'_shellify_field_tool()', script)

    def test_field_exports_in_substitutions_and_perl(self):
        cases = [
            (r'''print qx(printf 'b:2\na:1\n' | sort --fields=1 -F:)''', b'a:1\nb:2\n'),
            (r'''my $field=1; print qx(printf 'b:2\na:1\n' | sort --fields=$field -F:)''', b'a:1\nb:2\n'),
            (r'''print qx(printf 'a\nb\na\n' | uniq -g)''', b'a\nb\n'),
        ]
        for code, expected in cases:
            with self.subTest(code=code):
                result = self.run_script(self.generate(shlex.join(['p', code])), b'x\n')
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b''))
        self.parity('printf "%s" "$(printf \'b:2\\na:1\\n\' | sort --fields=1 -F:)"', b'')

    def test_dynamic_field_arguments_are_not_evaluated_during_export(self):
        with tempfile.TemporaryDirectory() as directory:
            marker = Path(directory) / 'marker'
            command = 'sort --fields="$(touch ' + shlex.quote(str(marker)) + '; printf 0)"'
            script = self.generate(command)
            self.assertFalse(marker.exists())
            result = self.run_script(script, b'b\na\n')
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'a\nb\n', b''))
            self.assertTrue(marker.exists())

    def test_static_field_exports_without_zsh_or_repository(self):
        with tempfile.TemporaryDirectory() as directory:
            for tool in ('python3', 'perl', 'sort', 'sh'):
                (Path(directory) / tool).symlink_to(shutil.which(tool))
            env = {**os.environ, 'PATH': directory, 'LC_ALL': 'C'}
            for command, data, expected in (
                ('sort --fields=1 -F: -n', b'a:10\nb:2\n', b'b:2\na:10\n'),
                ('uniq --fields=0 -F:', b'a:1\na:2\nb:3\n', b'a:1\nb:3\n'),
                ('uniq -gc', b'a\nb\na\n', b'   2 a\n   1 b\n'),
            ):
                script = self.generate(command)
                for interpreter in ('sh', 'bash', 'zsh'):
                    with self.subTest(command=command, interpreter=interpreter):
                        result = subprocess.run([shutil.which(interpreter), '-c', script],
                                                input=data, capture_output=True, cwd=directory, env=env)
                        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b''))

    def test_exported_native_calls_do_not_start_python(self):
        with tempfile.TemporaryDirectory() as directory:
            python = Path(directory) / 'python3'
            python.write_text('#!/bin/sh\nexit 99\n')
            python.chmod(0o755)
            script = self.generate('PATH="$1:$PATH"; sort -n | uniq')
            result = self.run_script(script, b'2\n1\n2\n', [directory])
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'1\n2\n', b''))
            for command, args, data, expected in (
                ('sort', ['-n'], b'2\n1\n', b'1\n2\n'),
                ('uniq', ['-d'], b'a\na\nb\n', b'a\n'),
            ):
                script = self.generate('PATH="$1:$PATH"; shift; ' + command + ' "$@"')
                self.assertNotIn(('command ' + command).encode(), script)
                result = self.run_script(script, data, [directory, *args])
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b''))

    def generate(self, pipeline, setup=''):
        result = shell(setup + '\nshellify - "$1"', args=[pipeline])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, b'')
        if not pipeline.startswith('#!'):
            self.assertFalse(result.stdout.startswith(b'#!'))
        self.assertNotIn(str(HERE).encode(), result.stdout)
        checked = subprocess.run(['zsh', '-f', '-o', 'no_bgnice', '-n'], input=result.stdout, capture_output=True)
        self.assertEqual(checked.returncode, 0, checked.stderr)
        return result.stdout

    def run_script(self, script, data=b'', args=()):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'export.sh'
            path.write_bytes(script)
            env = dict(os.environ)
            env.pop('BASH_ENV', None)
            return subprocess.run(['zsh', '-f', '-o', 'no_bgnice', str(path), *args], input=data,
                                  capture_output=True, cwd=directory, env=env)

    def parity(self, pipeline, data):
        expected = shell(pipeline, data)
        actual = self.run_script(self.generate(pipeline), data)
        self.assertEqual((actual.returncode, actual.stdout, actual.stderr),
                         (expected.returncode, expected.stdout, expected.stderr), pipeline)

    def test_helpers_and_pipelines(self):
        cases = [
            "p ''",
            "p 'print q{require $ENV{PRS_LIB};}'",
            "p -lp ''",
            "p -lp -R',+' ''",
            "p -l 'print uc'",
            "p -lp 'next LINE if /b/; $_=uc' | cat",
            "p -l 'print $F[1]' | p -l 'print length'",
            "p -l 'print if once(/a/ ... /c/)'",
            "p -R, 'chomp; print qq{[$_]} ' | p -l 'print uc'",
            "p -lp -R',+' 'next LINE if /b/; $_=uc'",
            "p -lp -R',+' '$/=q{;} if $. == 1; $_=uc'",
            "p -R'' 'print length'",
            r'p "print q{\q}"',
            r"""p -R"\s+" 'print uc'""",
            "shuffle 1,0",
            "shuffle -p 0,5,...",
            "shuffle -x 0,5,...",
            "shuffle -R',+' -F: -f/ -r';' 1,0",
            "shuffle -tF, -f: -b'[]' '1,0,\"quoted\\\"text\",...'",
            "shuffle -p 1,0 | p -l 'print qq{$.: $_}'",
            "p -l 'print uc' | shuffle -p 1,0",
            "grep -v foo | p -l 'print uc' | head -n 2",
            "awk '{print NR, $1}' | sed 's/foo/bar/g'",
            "perl -ne 'print if /foo/' | cat",
        ]
        for pipeline in cases:
            for data in (b'a b\nb c\nc d\nfoo bar\nlast', b'', b'a:b,c:d,,e:f'):
                with self.subTest(pipeline=pipeline, data=data):
                    self.parity(pipeline, data)

    def test_direct_helper_expansion(self):
        cases = [
            ("p 'print uc'", "perl -ne 'print uc'"),
            ("p -l 'print uc'", "perl -nle 'print uc'"),
            ("p 'print $F[0]'", "perl -ane 'print $F[0]'"),
            ("p 'print $F [0]'", "perl -ane 'print $F [0]'"),
            ("p 'print scalar @F'", "perl -ane 'print scalar @F'"),
            ("p -l 'print uc' \"$file\" > out", "perl -nle 'print uc' \"$file\" > out"),
            ("VALUE=x p -l 'print uc' 2>/dev/null", "VALUE=x perl -nle 'print uc' 2>/dev/null"),
        ]
        for command, expected in cases:
            with self.subTest(command=command):
                script = self.generate(command).decode()
                self.assertEqual(script, expected + '\n')
        for command in ("p -R, 'print uc'", "p -l -R',+' 'print uc'", 'shuffle 1,0'):
            script = self.generate(command)
            self.assertNotIn(b'p() (', script)
            self.assertNotIn(b'shuffle() (', script)
            self.assertIn(b'perl ', script)
        script = self.generate("code='print uc'; p -l \"$code\"")
        self.assertIn(b'p() (', script)
        script = self.generate("order=1,0; shuffle \"$order\"")
        self.assertIn(b'shuffle() (', script)

    def test_alias_expansion_in_shell_structures(self):
        setup = """
alias upper="p -l 'print uc'"
alias -g UPPER="| upper"
alias -s datum='printf'
"""
        for command, expected in (
            ('printf hello UPPER', b'HELLO\n'),
            ('if true; then upper; fi', b'INPUT\n'),
            ('printf "%s" "$(printf nested | upper)"', b'NESTED'),
            ('name.datum', b'name.datum'),
            ("printf '%s' 'upper'", b'upper'),
        ):
            script = self.generate(command, setup)
            self.assertNotIn(b'p() (', script)
            self.assertNotIn(b'alias ', script)
            result = self.run_script(script, b'INPUT\n')
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b''))

    def test_arithmetic_heredocs_and_continuations(self):
        cases = [
            ("p=2; (( p - 1 )); printf '%s' \"$p\"", b'2'),
            ("p=yes; [[ x == x && p == p ]]; printf ok", b'ok'),
            ("p \\\n -l \\\n 'print uc'", b'INPUT\n'),
            ("cat <<END\n$(printf nested | p 'print uc')\nEND", b'NESTED\n'),
            ("alias upper=\"p -l 'print uc'\"\nupper", b'INPUT\n'),
            ("printf '%s' p", b'p'),
        ]
        for command, expected in cases:
            with self.subTest(command=command):
                result = self.run_script(self.generate(command), b'INPUT\n')
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b''))

    def test_literal_quoting(self):
        words = ['', 'a b', "a'b", '"', '$HOME', '`touch bad`', '|', '>', ';',
                 '*', '[a]', '{x,y}', '~', 'a\\b', 'line\nbreak', '--foo=bar']
        pipeline = 'printf \'<%s>\\n\' ' + shlex.join(words)
        self.parity(pipeline, b'')

    def test_aliases_and_functions(self):
        setup = """
alias rg='rg -P'
alias find_errors='rg error'
alias cleanup="p -l 'print uc' | cat"
alias chain='cleanup'
alias echo_args='printf '
alias argument='hello'
greeting() { prefix; printf 'hi %s' "$1"; }
prefix() { printf '!'; }
"""
        script = self.generate('find_errors file.txt | chain', setup)
        self.assertIn(b"rg -P error file.txt | perl -nle 'print uc' | cat", script)
        self.assertNotIn(b'p() (', script)
        self.assertNotIn(b'alias ', script)
        for command, expected, data in (
            ('echo_args argument', b'hello', b''),
            ('printf "%s" "$(greeting world)"', b'!hi world', b''),
            ('chain', b'HELLO\n', b'hello\n'),
        ):
            result = self.run_script(self.generate(command, setup), data)
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b''))

    def test_shell_syntax_is_preserved(self):
        cases = [
            ('value=hello; printf "%s" "$value"', b'hello'),
            ('false || printf fallback; true && printf success', b'fallbacksuccess'),
            ('for x in a b; do printf "%s" "$x"; done', b'ab'),
            ('i=0; while (( i < 2 )); do printf x; (( i++ )); done; true', b'xx'),
            ('if true; then printf yes; else printf no; fi', b'yes'),
            ('case abc in a*) printf matched;; esac', b'matched'),
            ('(printf sub); { printf group; }', b'subgroup'),
            ("printf '%s' \"$(printf nested | p -l 'print uc')\"", b'NESTED'),
            ('printf "%s" "`printf nested`"', b'nested'),
            ('cat <(printf process)', b'process'),
            ('printf x > out; cat < out; cat out 2>/dev/null', b'xx'),
            ("printf '%s\n' {a,b} > names; cat n*", b'a\nb\n'),
            ('code="print uc"; p -l "$code"', b'INPUT\n'),
            ('sep=,; order=...; shuffle -R"$sep" "$order"', b'INPUT\n'),
            ('printf first & wait; printf second', b'firstsecond'),
            ("cat <<'END'\np -l \"$untouched\"\nEND", b'p -l "$untouched"\n'),
            ('# keep comments\nprintf hello # trailing comment', b'hello'),
            ('set -euo pipefail; p -l \'print uc\'', b'INPUT\n'),
            ('set -euo pipefail; shuffle ...', b'INPUT\n'),
            ('files=(one two); printf "%s" "${files[@]}"', b'onetwo'),
        ]
        for command, expected in cases:
            with self.subTest(command=command):
                script = self.generate(command)
                if 'p ' not in command and 'shuffle ' not in command:
                    self.assertTrue(script.rstrip().endswith(command.encode()))
                result = self.run_script(script, b'INPUT\n')
                self.assertEqual((result.returncode, result.stdout, result.stderr),
                                 (0, expected, b''))

    def test_shuffle_bounds(self):
        command = "shuffle -tF, -f: -b'[]' 1,0"
        for result in (shell(command, b'a, b\n'),
                       self.run_script(self.generate(command), b'a, b\n')):
            self.assertEqual((result.returncode, result.stdout, result.stderr),
                             (0, b'[]b:a[]\n', b''))

    def test_export_never_executes_source(self):
        with tempfile.TemporaryDirectory() as directory:
            marker = Path(directory) / 'marker'
            command = 'printf "%s" "$(touch ' + shlex.quote(str(marker)) + ')"'
            self.generate(command)
            self.assertFalse(marker.exists())
        for command in ('', '| cat', 'cat |', 'if true', 'for x in a; do'):
            result = shell('shellify - "$1"', args=[command])
            self.assertNotEqual(result.returncode, 0, command)
            self.assertEqual(result.stdout, b'', command)

    def test_files_and_runtime_arguments(self):
        with tempfile.TemporaryDirectory() as directory:
            a, b = (Path(directory) / name for name in ('a file', 'b file'))
            a.write_bytes(b'first\n')
            b.write_bytes(b'second\n')
            for command in ("p -l 'print uc' \"$@\"", "cat \"$@\" | p -l 'print uc'", 'shuffle ... "$@"'):
                result = self.run_script(self.generate(command), args=[str(a), str(b)])
                expected = b'first\nsecond\n' if command.startswith('shuffle') else b'FIRST\nSECOND\n'
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b''))
            script = self.generate("p -l 'print uc' " + shlex.quote(str(a)))
            self.assertEqual(self.run_script(script).stdout, b'FIRST\n')
            for separator in (',', ',+'):
                a.write_bytes(b'a,b,,tail')
                script = self.generate(shlex.join(['p', '-lp', '-i.bak', '-R' + separator, '$_=uc']) + ' "$@"')
                result = self.run_script(script, args=[str(a)])
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'', b''))
                self.assertEqual(a.read_bytes(), b'A,B,,TAIL')
                self.assertEqual(Path(str(a) + '.bak').read_bytes(), b'a,b,,tail')

    def test_static_backticks_do_not_bundle_helper_definitions(self):
        cases = [
            ("print qx(printf 'a b' | shuffle 1,0)", b'b a'),
            ("print `printf nested | p 'print uc'`", b'NESTED'),
            (r"print qx(printf 'a b' | p 'print \$F[1]')", b'b'),
            ('my $word="two words"; print qx(printf "%s" "$word" | p \'print uc\')', b'TWO WORDS'),
            ('my @words=("one", "two"); print qx(printf "%s" "@words")', b'one two'),
            ('my $_shellify_command="kept"; print qx(printf \"%s\" \"$_shellify_command\")', b'kept'),
            ('my $obj={value=>"a b"}; print qx(printf "%s" "$obj->{value}")', b'a b'),
            ('my $word=q{O\'Reilly}; print qx(printf "%s" "$word")', b"O'Reilly"),
            ('my $label="café";\n\tprint qx(printf x | p \'print uc\')', b'X'),
        ]
        for code, expected in cases:
            with self.subTest(code=code):
                script = self.generate(shlex.join(['p', code]))
                self.assertNotIn(b'p() (', script)
                self.assertNotIn(b'shuffle() (', script)
                self.assertNotIn(b'_p_parse() {', script)
                self.assertNotIn(b'_SHELLIFY_CONTEXT', script)
                result = self.run_script(script, b'x\n')
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b''))

    def test_aliases_inside_perl_quotes_expand_in_place(self):
        code = 'print qx(printf hello UPPER)'
        script = self.generate(shlex.join(['p', code]), "alias -g UPPER=\"| p -l 'print uc'\"")
        self.assertNotIn(b'p() (', script)
        self.assertNotIn(b'\nalias ', script)
        self.assertNotIn(b'UPPER', script)
        result = self.run_script(script, b'x\n')
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'HELLO\n', b''))

    def test_perl_quote_lookalikes_are_left_alone(self):
        cases = [
            ('print q{qx(p \"print uc\") `shuffle 1,0`}', b'qx(p "print uc") `shuffle 1,0`'),
            ('print "qx(p)"; # `p`\n', b'qx(p)'),
            ('print <<\'END\';\nqx(p) `shuffle 1,0`\nEND\n', b'qx(p) `shuffle 1,0`\n'),
            ('print "yes" if "qx(p)" =~ /qx\\(p\\)/', b'yes'),
        ]
        for code, expected in cases:
            with self.subTest(code=code):
                script = self.generate(shlex.join(['p', code]))
                self.assertNotIn(b'p() (', script)
                self.assertNotIn(b'CORE::readpipe', script)
                result = self.run_script(script, b'x\n')
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b''))

    def test_dynamic_nested_commands_keep_only_required_fallbacks(self):
        cases = [
            ('my $command=q{printf x | p "print uc"}; print qx{$command}', b'X'),
            ('my $code="print uc"; print qx(printf hello | p \'$code\')', b'HELLO'),
        ]
        for code, expected in cases:
            with self.subTest(code=code):
                script = self.generate(shlex.join(['p', code]))
                self.assertIn(b'p() (', script)
                self.assertNotIn(b'shuffle() (', script)
                result = self.run_script(script, b'x\n')
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b''))

    def test_runtime_code_keeps_its_nested_dependencies(self):
        code = "my $code=q{print qx(leaf)}; print qx(printf x | p '$code')"
        script = self.generate(shlex.join(['p', code]), 'leaf() { printf nested; }')
        self.assertIn(b'p() (', script)
        result = self.run_script(script, b'x\n')
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'nested', b''))

    def test_recursive_conversion_keeps_interpolated_files(self):
        code = 'my $path="input file"; print qx(p "print uc" "$path")'
        command = 'printf data > "input file"; ' + shlex.join(['p', code])
        script = self.generate(command)
        self.assertNotIn(b'p() (', script)
        result = self.run_script(script, b'x\n')
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'DATA', b''))

    def test_perl_begin_blocks_are_not_executed_during_export(self):
        with tempfile.TemporaryDirectory() as directory:
            marker = Path(directory) / 'marker'
            code = 'BEGIN { open my $f, ">", ' + repr(str(marker)) + ' or die $!; } print qx(printf runtime)'
            script = self.generate(shlex.join(['p', code]))
            self.assertFalse(marker.exists())
            result = self.run_script(script, b'x\n')
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'runtime', b''))
            self.assertTrue(marker.exists())

    def test_perl_backticks_aliases_functions_and_helpers(self):
        setup = """
alias capture='decorate'
decorate() { printf '<%s>' "$1"; }
"""
        cases = [
            ('my $word="two words"; print `capture "$word"`', b'<two words>'),
            ('print qx{capture "braces"}', b'<braces>'),
            ("print qx'capture literal'", b'<literal>'),
            ("print qx(printf 'a b' | shuffle 1,0)", b'b a'),
            ("print qx(printf nested | p 'print uc')", b'NESTED'),
            (r"print qx(printf data | p -lp -R',' '\$_=uc')", b'DATA'),
            (r"print qx(printf data | p -lp -R',+' '\$_=uc')", b'DATA'),
        ]
        for code, expected in cases:
            with self.subTest(code=code):
                command = shlex.join(['p', code])
                result = self.run_script(self.generate(command, setup), b'x\n')
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b''))

    def test_backticks_see_functions_and_aliases_defined_in_the_script(self):
        command = """local_helper() { printf '<%s>' "$1"; }
alias local_alias='local_helper'
p 'print qx(local_alias source)'
"""
        result = self.run_script(self.generate(command), b'x\n')
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'<source>', b''))

    def test_recursive_perl_backticks(self):
        code = 'print `leaf`'
        for _ in range(3):
            inner = 'printf x | ' + shlex.join(['p', code])
            code = 'print qx{' + inner + '}'
        script = self.generate(shlex.join(['p', code]), "leaf() { printf recursive; }")
        self.assertNotIn(b'p() (', script)
        self.assertNotIn(b'shuffle() (', script)
        result = self.run_script(script, b'x\n')
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'recursive', b''))

    def test_perl_backtick_context_and_status(self):
        cases = [
            (r"my $out=qx(printf 'a\nb\n'); print qq{<$out>}", b'<a\nb\n>'),
            (r"my @out=qx(printf 'a\nb\n'); print scalar(@out), q{|}, join(q{/}, @out)",
             b'2|a\n/b\n'),
            (r"local $/=':'; my @out=qx(printf 'a:b:tail'); print scalar(@out), q{|}, join(q{/}, @out)",
             b'3|a:/b:/tail'),
            (r'my $out=qx(printf partial; exit 7); print "$out:", $? >> 8', b'partial:7'),
            (r"print qx(printf 'stderr' >&2; printf stdout)", b'stdout'),
        ]
        for code, expected in cases:
            with self.subTest(code=code):
                result = self.run_script(self.generate(shlex.join(['p', code])), b'x\n')
                stderr = b'stderr' if '>&2' in code else b''
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, stderr))

    def test_backtick_state_is_local_to_each_call(self):
        # Deliberately stateful input is accepted: only separate calls lose the state.
        code = "print qx(export CALL_STATE=kept; printf %s \\$CALL_STATE); print qx(printf %s \\${CALL_STATE-unset})"
        result = self.run_script(self.generate(shlex.join(['p', code])), b'x\n')
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'keptunset', b''))

    def test_backtick_export_does_not_execute_commands(self):
        with tempfile.TemporaryDirectory() as directory:
            marker = Path(directory) / 'marker'
            code = 'print qx(touch ' + shlex.quote(str(marker)) + ')'
            self.generate(shlex.join(['p', code]))
            self.assertFalse(marker.exists())

    def test_backticks_do_not_capture_unrelated_environment(self):
        script = self.generate("p -l 'print qx(printf portable)'", "typeset -A settings=(PERSONAL secret)")
        self.assertNotIn(b'PERSONAL', script)
        result = self.run_script(script, b'x\n')
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'portable\n', b''))

    def test_native_zsh_syntax(self):
        cases = [
            ('value=HELLO; print -r -- "${(L)value}"', b'hello\n'),
            ('items=(one two); print -r -- "$items[1]"', b'one\n'),
            ('items=(one two); printf "<%s>" $items', b'<one><two>'),
            ('typeset -A items=(a one b two); print -r -- "$items[b]"', b'two\n'),
            ('items=(a a b); print -rl -- ${(u)items}', b'a\nb\n'),
            ('printf x > a.txt; mkdir b.txt; print -rl -- *.txt(.)', b'a.txt\n'),
            ('printf x > a.txt; mkdir b.txt; p \'print uc\' *.txt(.)', b'X'),
            ('setopt extendedglob; touch a.txt b.txt; print -rl -- *.txt~a.txt', b'b.txt\n'),
        ]
        for command, expected in cases:
            with self.subTest(command=command):
                script = self.generate(command)
                result = self.run_script(script)
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b''))

    def test_native_zsh_function_fallback_and_backticks(self):
        setup = 'lower() { print -r -- "${(L)1}"; }'
        for command in ('lower HELLO', 'p \'print qx(lower HELLO)\''):
            script = self.generate(command, setup)
            self.assertIn(b'lower()', script)
            result = self.run_script(script, b'x\n')
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'hello\n', b''))
        code = r'print qx(value=HELLO; print -r -- "\${(L)value}")'
        script = self.generate(shlex.join(['p', code]))
        self.assertNotIn(b'p() (', script)
        result = self.run_script(script, b'x\n')
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'hello\n', b''))
        code = r'print qx(file=/tmp/name; printf %s "\${file:h}")'
        result = self.run_script(self.generate(shlex.join(['p', code])), b'x\n')
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'/tmp', b''))

    def test_no_added_interpreter_and_native_backticks(self):
        script = self.generate("p 'print qx(printf ordinary)'")
        self.assertFalse(script.startswith(b'#!'))
        self.assertNotIn(b'exec zsh', script)
        self.assertNotIn(b'_SHELLIFY_CONTEXT', script)
        self.assertIn(b'qx(printf ordinary)', script)
        for interpreter in ('sh', 'bash', 'zsh'):
            with self.subTest(interpreter=interpreter):
                with tempfile.TemporaryDirectory() as directory:
                    path = Path(directory) / 'script'
                    path.write_bytes(script)
                    result = subprocess.run([shutil.which(interpreter), str(path)],
                                            input=b'x\n', capture_output=True)
                    self.assertEqual((result.returncode, result.stdout, result.stderr),
                                     (0, b'ordinary', b''))

    def test_bash_exports_work_without_zsh_on_path(self):
        cases = [
            ("p 'print qx(printf hello | p \"print uc\")'", b'HELLO', ''),
            ("code='print uc'; p \"$code\"", b'X\n', ''),
            ("code='print qx(printf nested | p \"print uc\")'; p \"$code\"", b'NESTED', ''),
            ("p 'print qx(decorate data)'", b'<data>', 'decorate() { printf "<%s>" "$1"; }'),
            ("p 'print qx(printf data | shuffle ...)'", b'data', ''),
            ("p 'print qx(cat <(printf bash))'", b'bash', ''),
            ("p 'print qx([[ x == x ]] && printf match)'", b'match', ''),
            (r'''p 'print qx(value=hello; printf %s "\${value:1}")' ''', b'ello', ''),
        ]
        for command, expected, setup in cases:
            with self.subTest(command=command), tempfile.TemporaryDirectory() as directory:
                directory = Path(directory)
                script = self.generate(command, setup)
                self.assertNotIn(b'exec zsh', script)
                path = directory / 'script'
                path.write_bytes(script)
                tools = directory / 'bin'
                tools.mkdir()
                for name in ('perl', 'printf', 'cat'):
                    (tools / name).symlink_to(shutil.which(name))
                env = {**os.environ, 'PATH': str(tools), 'SHELL': '/not/the/interpreter',
                       'ZSH_VERSION': 'inherited-not-the-current-shell'}
                env.pop('BASH_ENV', None)
                result = subprocess.run([shutil.which('bash'), '--noprofile', '--norc', str(path)],
                                        input=b'x\n', capture_output=True, env=env)
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, expected, b''))

    def test_existing_shebang_stays_first_even_with_fallback_definitions(self):
        command = '#!/bin/bash\ncode="print uc"; p "$code"'
        script = self.generate(command)
        self.assertTrue(script.startswith(b'#!/bin/bash\n'))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'script'
            path.write_bytes(script)
            path.chmod(0o755)
            result = subprocess.run([str(path)], input=b'x\n', capture_output=True)
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'X\n', b''))

    def test_posix_function_context_uses_static_definitions(self):
        script = self.generate("p 'print qx(greet hello)'", 'greet() { printf "%s" "$1"; }')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'script'
            path.write_bytes(script)
            result = subprocess.run(['/bin/sh', str(path)], input=b'x\n', capture_output=True)
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'hello', b''))

    def test_output_interface(self):
        command = "p -l 'print uc' | cat"
        script = self.generate(command)
        self.assertEqual(shell('shellify', command.encode()).stdout, script)
        with tempfile.TemporaryDirectory() as directory:
            dest = Path(directory) / 'export.sh'
            result = shell('shellify "$1"', command.encode(), [str(dest)])
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(dest.read_bytes(), script)
            self.assertTrue(os.access(dest, os.X_OK))
            result = shell('shellify "$1"', b'cat', [str(dest)])
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(dest.read_bytes(), script)
            result = shell('shellify -f "$1"', b'cat', [str(dest)])
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(dest.read_bytes().endswith(b'cat\n'))


if __name__ == '__main__':
    unittest.main()
