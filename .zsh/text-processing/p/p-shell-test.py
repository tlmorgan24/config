"""Behavioral checks for p's persistent shell and one-time variable imports."""
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[3]


class ShellTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.rc = Path(self.temp.name, 'rc.zsh')
        self.started = Path(self.temp.name, 'started')
        self.rc.write_text('''
print started >> "$STARTUP_LOG"
alias hello='print -r -- hello'
greet() { print -r -- "hi $1"; }
''')
        self.env = {**os.environ, 'CONFIG_P_RC': str(self.rc),
                    'STARTUP_LOG': str(self.started)}

    def run_p(self, code, data=b'x\n', flags=(), setup='', files=()):
        script = 'source .zsh/text-processing/p/p.zsh\n' + setup + '\np "$@"'
        return subprocess.run(['zsh', '-f', '-c', script, 'test', *flags, code, *files],
                              input=data, capture_output=True, cwd=ROOT, env=self.env, timeout=10)

    def check(self, result, stdout, stderr=b''):
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, stdout, stderr))

    def test_lazy_start_and_once_per_process_across_records(self):
        self.check(self.run_p('print'), b'x\n')
        self.assertFalse(self.started.exists())
        self.check(self.run_p('print qx(hello); print `greet world`', b'a\nb\n'),
                   b'hello\nhi world\n' * 2)
        self.assertEqual(self.started.read_text(), 'started\n')

    def test_shell_state_aliases_functions_and_perl_interpolation(self):
        code = r'''my $word='world'; scalar qx(shell_word=kept; alias later='print later'; custom() { print custom; });
print qx(later; custom; greet $word; print -r -- \$shell_word)'''
        self.check(self.run_p(code), b'later\ncustom\nhi world\nkept\n')

    def test_capture_status_and_stderr(self):
        code = r'''my $s=qx(printf 'out\n\n'; print -u2 err; (exit 7));
my $status=$?; print "$status:<$s>"; print scalar qx(print \$?)'''
        self.check(self.run_p(code), b'1792:<out\n\n>7\n', b'err\n')

    def test_scalar_list_void_and_record_separator_contexts(self):
        self.check(self.run_p(r'''my @lines=`printf 'a\nb\ntail'`; print scalar(@lines), ':', join('|', @lines);
qx(state=yes); print scalar qx(print -rn -- \$state)'''), b'3:a\n|b\n|tailyes')
        self.check(self.run_p(r'''$/=","; my @parts=qx(printf 'a,b,tail'); print join('|', @parts)'''),
                   b'a,|b,|tail')
        self.check(self.run_p(r'''local $/; my @parts=qx(printf 'a\nb\n'); print scalar(@parts), ':', @parts'''),
                   b'1:a\nb\n')
        self.check(self.run_p(r'''my @parts=qx(:); print scalar(@parts)'''), b'0')

    def test_binary_large_and_unterminated_output(self):
        self.check(self.run_p(r'''print scalar qx(printf 'a\\0b'); print scalar qx(printf '%100000s' x)'''),
                   b'a\0b' + b' ' * 99999 + b'x')

    def test_list_capture_preserves_input_line_counter(self):
        self.check(self.run_p('my @lines=qx(print x); print "$.\\n"', b'a\nb\n'), b'1\n2\n')

    def test_unicode_commands(self):
        self.check(self.run_p('use utf8; print scalar qx(print -rn -- é日本語)'),
                   'é日本語'.encode())

    def test_all_record_modes_and_output_separators(self):
        for flags, data, expected in (((), b'a\nb\n', b'a\n!b\n!'),
                                      (('-R,',), b'a,b,', b'a,!b,!'),
                                      (('-R,+',), b'a,,b,', b'a,,!b,!'),
                                      (('-R',), b'a\nb\n', b'a\nb\n!')):
            with self.subTest(flags=flags):
                self.check(self.run_p(r'''my $s=qx(printf '!'); print "$_$s"''', data, flags), expected)
        self.check(self.run_p(r'''print scalar qx(printf '!')''', b'a,,b,', ('-R,+', '-l')),
                   b'!,,!,')
        self.check(self.run_p(r'''$\='END'; print scalar qx(printf '!')'''), b'!END')

    def test_inherit_scalars_once_and_keep_parent_attributes(self):
        setup = r'''
launcher_text=$'quotes " $HOME `echo bad` $(echo bad)\nnext'
integer launcher_number=42
launcher_empty=''
launcher_array=(one two)
typeset -A launcher_mapping=(key value)
launcher_nul=$'a\0b'
_config_private=hidden
'''
        code = r'''die unless $launcher_text eq qq(quotes " \$HOME `echo bad` \$(echo bad)\nnext);
die unless $launcher_number eq '42' && $launcher_empty eq '';
die if exists $ENV{launcher_array} || exists $ENV{launcher_mapping} || exists $ENV{launcher_nul} || exists $ENV{_config_private};
$launcher_number='Perl'; scalar qx(launcher_number=shell);
print "$launcher_number:", scalar qx(print -rn -- \$launcher_number)'''
        self.check(self.run_p(code, setup=setup, flags=('-Mstrict',)), b'Perl:shell')
        script = 'source .zsh/text-processing/p/p.zsh; launcher_text=value; p \'print $launcher_text\'; [[ $parameters[launcher_text] != *export* ]]'
        result = subprocess.run(['zsh', '-f', '-c', script], input=b'x\n',
                                capture_output=True, cwd=ROOT, env=self.env, timeout=10)
        self.check(result, b'value')

    def test_directory_sync_both_directions(self):
        target = Path(self.temp.name, 'space dir')
        target.mkdir()
        self.env['TARGET_DIR'] = str(target)
        code = r'''scalar qx(cd "$TARGET_DIR"); use Cwd; print getcwd(), "\n";
chdir $ENV{ORIGINAL_DIR}; print scalar qx(pwd)'''
        self.env['ORIGINAL_DIR'] = str(ROOT)
        self.check(self.run_p(code), f'{target.resolve()}\n{ROOT}\n'.encode())

    def test_shell_writeback_preserves_attributes_and_language_independence(self):
        value = 'quotes \' " $HOME `echo bad` $(echo bad)\\backslash\nnext line'
        self.env['EXPECTED_TEXT'] = value
        code = r'''
scalar qx(writeback_text="\$EXPECTED_TEXT"; writeback_number=43; writeback_exported=updated);
scalar qx(writeback_new='new value'; writeback_empty=''; unset writeback_deleted);
scalar qx(writeback_readonly=changed; writeback_array=scalar; writeback_mapping=scalar);
$writeback_text='Perl only'; $ENV{writeback_environment_only}='Perl environment';
$ENV{writeback_exported}='Perl environment';
scalar qx(:);
'''
        script = '''
source .zsh/text-processing/p/p.zsh
writeback_text=original
integer writeback_number=42
export writeback_exported=original
writeback_deleted=original
readonly writeback_readonly=original
writeback_array=(one two)
typeset -A writeback_mapping=(key value)
p "$1"
[[ $? == 0 ]] || exit 1
[[ $writeback_text == $EXPECTED_TEXT && $writeback_number == 43 ]] || exit 2
[[ $writeback_exported == updated && $parameters[writeback_exported] == *export* ]] || exit 3
[[ $writeback_new == 'new value' && $parameters[writeback_new] != *export* ]] || exit 4
[[ $parameters[writeback_text] != *export* && $parameters[writeback_number] == *integer* ]] || exit 5
[[ ! -v writeback_deleted && -v writeback_empty && -z $writeback_empty ]] || exit 6
[[ $writeback_readonly == original && $writeback_array == 'one two' && $writeback_mapping[key] == value ]] || exit 7
[[ ! -v writeback_environment_only ]] || exit 8
print -r -- 'writeback OK'
'''
        result = subprocess.run(['zsh', '-f', '-c', script, 'test', code], input=b'x\n',
                                capture_output=True, cwd=ROOT, env=self.env, timeout=10)
        self.check(result, b'writeback OK\n')

    def test_writeback_on_failure_and_all_record_modes(self):
        for flags in ((), ('-R,',), ('-R,+',), ('-R',)):
            for exit_code in (0, 7):
                with self.subTest(flags=flags, exit_code=exit_code):
                    code = 'scalar qx(writeback_var=14); exit ' + str(exit_code)
                    script = '''source .zsh/text-processing/p/p.zsh
p "$@"
_p_test_status=$?
[[ $_p_test_status == $EXPECTED_STATUS && $writeback_var == 14 ]] || exit 1
[[ $parameters[writeback_var] != *export* ]] || exit 2
'''
                    result = subprocess.run(['zsh', '-f', '-c', script, 'test', *flags, code],
                        input=b'a,,b\n', capture_output=True, cwd=ROOT,
                        env={**self.env, 'EXPECTED_STATUS': str(exit_code)}, timeout=10)
                    self.check(result, b'')

    def test_startup_values_are_not_written_back(self):
        with self.rc.open('a') as rc:
            rc.write('\nwriteback_startup=changed\nwriteback_created_by_rc=yes\n')
        script = '''source .zsh/text-processing/p/p.zsh
writeback_startup=original
p 'scalar qx(:)'
[[ $? == 0 && $writeback_startup == original && ! -v writeback_created_by_rc ]] || exit 1
'''
        result = subprocess.run(['zsh', '-f', '-c', script], input=b'x\n',
                                capture_output=True, cwd=ROOT, env=self.env, timeout=10)
        self.check(result, b'')

    def test_pipeline_and_end_block_writeback(self):
        script = '''source .zsh/text-processing/p/p.zsh
printf 'x\\n' | p 'END { scalar qx(writeback_var=14) }'
[[ $? == 0 && $writeback_var == 14 ]] || exit 1
'''
        result = subprocess.run(['zsh', '-f', '-c', script], capture_output=True,
                                cwd=ROOT, env=self.env, timeout=10)
        self.check(result, b'')

    def test_syntax_error_recovers_without_reloading(self):
        result = self.run_p('my $s=qx(if then); print "$?:", scalar qx(hello)')
        self.assertEqual(result.returncode, 0)
        self.assertRegex(result.stdout, rb'[1-9][0-9]*:hello\n')
        self.assertIn(b'parse error', result.stderr)
        self.assertEqual(self.started.read_text(), 'started\n')

    def test_stdin_is_not_the_protocol_or_record_input(self):
        self.check(self.run_p('print scalar qx(cat); print', b'a\nb\n'), b'a\nb\n')

    def test_shell_exit_is_reported_without_hanging(self):
        result = self.run_p('print scalar qx(exit 7)')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b'p: persistent zsh has exited', result.stderr)

    def test_foreground_interrupt_does_not_leave_a_running_command(self):
        process = subprocess.Popen(
            ['zsh', '-f', '-c', 'source .zsh/text-processing/p/p.zsh; p "$1"',
             'test', 'BEGIN { scalar qx(print -u2 ready; sleep 30) }'],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            cwd=ROOT, env=self.env, start_new_session=True)
        try:
            self.assertEqual(process.stderr.readline(), b'ready\n')
            os.killpg(process.pid, signal.SIGINT)
            process.communicate(timeout=3)
            self.assertNotEqual(process.returncode, 0)
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGKILL)
                process.communicate()

    def test_begin_end_and_inplace(self):
        self.check(self.run_p('BEGIN { print scalar qx(hello) } END { print scalar qx(greet end) }', b''),
                   b'hello\nhi end\n')
        path = Path(self.temp.name, 'input')
        path.write_text('a\nb\n')
        self.check(self.run_p('$_=scalar qx(hello)', b'', ('-i.bak', '-p'), files=(str(path),)), b'')
        self.assertEqual(path.read_text(), 'hello\nhello\n')
        self.assertEqual(Path(str(path) + '.bak').read_text(), 'a\nb\n')


if __name__ == '__main__':
    unittest.main()
