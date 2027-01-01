#!/usr/bin/env python3
"""Check documentation extraction and help dispatch in isolated Zsh processes."""

import importlib.util
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parent.parent
HELP = ROOT / '.zsh/help.zsh'
BUILDER = ROOT / '.local/share/config-help/build.py'
spec = importlib.util.spec_from_file_location('help_builder', BUILDER)
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
SOURCE = f'source {shlex.quote(str(HELP))}\n'


class DocumentationHelp(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.work = Path(self.temp.name)

    def shell(self, code, env=None):
        return subprocess.run(
            ['/bin/zsh', '-f', '-c', code], cwd=self.work,
            env=dict(os.environ, HOME=str(self.work), **(env or {})),
            capture_output=True, text=True, timeout=30,
        )

    def success(self, code, env=None):
        result = self.shell(code, env)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, '')
        return result.stdout

    def test_all_registered_commands_show_help_without_running_their_bodies(self):
        commands = builder.read_help(ROOT / 'docs')
        definitions = '\n'.join(
            f'function {target} {{ print -ru2 -- "unexpected execution: {target}"; return 91; }}'
            for target in sorted({target for target, _ in commands.values()})
        )
        aliases = '\n'.join(f'alias {name}={target}' for name, (target, _) in commands.items()
                            if name != target)
        output = self.success(definitions + '\n' + aliases + '\n' + SOURCE + '''
IFS=$'\n'
for name in ''' + ' '.join(commands) + '''; do
  print -r -- "COMMAND:$name"
  eval "$name --help" || exit
done
''')
        for name in commands:
            self.assertIn(f'COMMAND:{name}\n', output)
        for name in ('repo', 'gaac', 'cp', 'rm', 'p', 'shuffle', 'ff', 'ipython'):
            self.assertIn(name, commands)
        self.assertEqual(list(self.work.iterdir()), [])

    def test_real_git_aliases_do_not_stage_or_commit_for_help_after_reload(self):
        git = shlex.quote(str(ROOT / '.zsh/git.zsh'))
        self.success(f'''
git() {{ print -ru2 -- 'unexpected git invocation'; return 91; }}
gh() {{ print -ru2 -- 'unexpected gh invocation'; return 91; }}
source {git}
{SOURCE}
source {git}
{SOURCE}
for name in ga gaa gad gap gaar gadr gc gaac gadc gapc ge gaae gade gape gf gaaf gadf gapf repo pr; do
  eval "$name --help" || exit
done
''')

    def test_normal_alias_arguments_and_exit_status_are_preserved(self):
        output = self.success(f'''
source {shlex.quote(str(ROOT / '.zsh/git.zsh'))}
git() {{ printf '<%s>' "$@"; print; }}
{SOURCE}
eval "gaac 'message with spaces'"
git() {{ return 17; }}
eval "gaac 'message'"
[[ $? == 17 ]]
''')
        self.assertEqual(output, '<add><-u>\n<commit><-m><message with spaces>\n')

    def test_git_alias_completion_keeps_its_subcommand(self):
        self.success(f'''
autoload -Uz compinit
compinit -D -i
source {shlex.quote(str(ROOT / '.zsh/git.zsh'))}
{SOURCE}
for name in ga gaa gad gap gaac gadc gapc gaae gade gape gaaf gadf gapf; do
  [[ $_comps[$name] == _git && $_services[$name] == git-add ]] || exit 1
done
''')

    def test_filesystem_alias_escape_routes_are_unchanged(self):
        self.success(f'''
source {shlex.quote(str(ROOT / '.zsh/filesystem.zsh'))}
{SOURCE}
[[ $aliases[cp] == _cp_ask && $aliases[mv] == _mv_ask ]] || exit 1
(( ! $+functions[cp] && ! $+functions[mv] )) || exit 1
eval 'cp --help'
eval 'mv --help'
''')

    def test_self_referencing_alias_only_intercepts_the_help_invocation(self):
        output = self.success('''
rg() { printf '<%s>' "$@"; print; }
alias rg='rg --engine=auto'
''' + SOURCE + '''
eval 'rg --help'
eval 'rg -- --help'
eval 'rg -e --help'
eval 'rg --engine=default needle'
''')
        self.assertIn('--prose', output)
        self.assertTrue(output.endswith(
            '<--engine=auto><--><--help>\n'
            '<--engine=auto><-e><--help>\n'
            '<--engine=auto><--engine=default><needle>\n'))

    def test_directory_changes_and_function_scope_are_preserved(self):
        self.success(SOURCE + '''
change() { local value=inside; builtin cd -- "$1"; return 7; }
_config_help_register change change 'example help'
value=outside
change /
[[ $? == 7 && $PWD == / && $value == outside ]] || exit 1
change --help
[[ $PWD == / && $value == outside ]]
''')

    def test_reloading_updates_help_without_stacking_guards(self):
        self.success(SOURCE + '''
example() { print -r -- original; }
_config_help_register example example first
_config_help_register example example second
[[ $(example --help) == second && $(example) == original ]] || exit 1
example() { print -r -- replacement; }
_config_help_register example example third
[[ $(example --help) == third && $(example) == replacement ]]
''')

    def test_help_text_is_literal_shell_data(self):
        text = '$(touch unwanted) `touch unwanted` "$HOME" \\ !\n1–2400 café £25'
        output = self.success(SOURCE + '''
example() { return 91; }
_config_help_register example example ''' + shlex.quote(text) + '''
example --help
''')
        self.assertEqual(output, text + '\n')
        self.assertFalse((self.work / 'unwanted').exists())

    def test_installed_help_needs_neither_checkout_nor_python(self):
        zsh_dir = self.work / '.zsh'
        zsh_dir.mkdir()
        shutil.copyfile(HELP, zsh_dir / 'help.zsh')
        data = self.work / '.local/share/config-help'
        data.mkdir(parents=True)
        (data / 'commands.zsh').write_text(builder.compile_help(ROOT / 'docs'))
        # An unrelated ~/docs must not be mistaken for the original checkout.
        (self.work / 'docs').mkdir()
        output = self.success('repo() { return 91; }\nsource ' +
                              shlex.quote(str(zsh_dir / 'help.zsh')) + '\nrepo --help',
                              {'PATH': '/nonexistent'})
        self.assertIn('repo [gh repo create options] <path>', output)
        self.assertIn('private GitHub repo', output)

    def test_shell_workers_load_help_from_the_real_rc(self):
        zoxide = self.work / 'zoxide'
        zoxide.write_text('#!/bin/sh\nexit 0\n')
        zoxide.chmod(0o755)
        output = self.success(f'''
source {shlex.quote(str(ROOT / '.zshrc'))}
repo --help
eval 'gaac --help'
''', {'_CONFIG_SHELL_WORKER': '1', 'PATH': f'{self.work}:' + os.environ['PATH']})
        self.assertIn('private GitHub repo', output)
        self.assertIn('positional argument', output)

    def test_shellify_exports_with_help_loaded_work_without_the_config(self):
        modules = ('text-processing/p/p.zsh', 'text-processing/shuffle/shuffle.zsh',
                   'text-processing/field-tools/field-tools.zsh', 'text-processing/loops.zsh',
                   'text-processing/shellify/shellify.zsh', 'git.zsh')
        setup = '\n'.join('source ' + shlex.quote(str(ROOT / '.zsh' / module))
                          for module in modules) + '\n'
        for pipeline, data, expected in (
            ("p -l 'print uc'", 'hello\n', 'HELLO\n'),
            ('order=1,0; shuffle "$order"', 'a b\n', 'b a\n'),
            ('sort --fields 1', 'a 2\nb 1\n', 'b 1\na 2\n'),
            ("fl 'print -r -- \"$l\"'", 'a\nb\n', 'a\nb\n'),
            ("gaac 'message with spaces'", '', '<add><-u>\n<commit><-m><message with spaces>\n'),
        ):
            with self.subTest(pipeline=pipeline):
                script = self.success(setup + '''
git() { printf '<%s>' "$@"; print; }
''' + SOURCE + '\nshellify - ' + shlex.quote(pipeline))
                exported = self.work / 'export.zsh'
                exported.write_text(script)
                result = subprocess.run(['/bin/zsh', '-f', str(exported)],
                                        cwd=self.work, input=data, text=True,
                                        capture_output=True, timeout=30)
                self.assertEqual((result.returncode, result.stdout, result.stderr),
                                 (0, expected, ''))

    def test_shared_explanations_are_included(self):
        commands = builder.read_help(ROOT / 'docs')
        for name in ('ff', 'fr', 'fl', 'fw', 'bf', 'br', 'bl', 'bw'):
            self.assertIn('Limitations of', '\n'.join(commands[name][1]))
        self.assertIn('--fields', '\n'.join(commands['uniq'][1]))
        self.assertIn('--global', '\n'.join(commands['uniq'][1]))
        self.assertIn('new-order', '\n'.join(commands['sort'][1]))
        self.assertIn('comparison key', '\n'.join(commands['shuffle'][1]))
        self.assertIn('positional argument', '\n'.join(commands['gaac'][1]))
        self.assertIn('commits', '\n'.join(commands['reset-main'][1]))
        for name in ('rebase', 'pick', 'drop'):
            self.assertIn('Note (to make the tools work intuitively)',
                          '\n'.join(commands[name][1]))

    def test_ordinary_command_bullets_need_no_markers(self):
        (self.work / 'commands.md').write_text('''### Commands

* `repo [flags] <path>` - create a repository.
  * `--public` - choose its visibility.

  An additional explanation.
* Keyboard shortcut - unrelated instructions.
* `mkcp [flags] <source> <dest>` / `mkmv [flags] <source> <dest>` - create parents.
''')
        commands = builder.read_help(self.work)
        self.assertEqual(set(commands), {'repo', 'mkcp', 'mkmv'})
        self.assertIn('--public', commands['repo'][1][0])
        self.assertIn('additional explanation', commands['repo'][1][0])
        self.assertNotIn('Keyboard shortcut', commands['repo'][1][0])

    def test_family_headings_include_aliases_and_shared_context(self):
        (self.work / 'commands.md').write_text('''### Commits: `gc` and `ge`

* `gc [message]` - commit with a positional message.
* `gaac` - alias for `gaa && gc`.
* `ge` - amend the last commit.

#### Options

Shared details about committing.

### Other

* `repo <path>` - create a repository.
''')
        commands = builder.read_help(self.work)
        self.assertEqual(set(commands), {'gc', 'gaac', 'ge', 'repo'})
        self.assertEqual(commands['gc'][1], commands['gaac'][1])
        self.assertIn('Shared details', commands['ge'][1][0])
        self.assertNotIn('repo <path>', commands['gc'][1][0])
        self.assertNotIn('Shared details', commands['repo'][1][0])

    def test_single_command_sections_do_not_register_incidental_commands(self):
        (self.work / 'commands.md').write_text('''# `cmdlog`

Records commands.

* `c`/`pbcopy` and `v`/`pbpaste` also capture clipboard transfers.
''')
        self.assertEqual(set(builder.read_help(self.work)), {'cmdlog'})

    def test_fenced_command_entries_are_not_extracted(self):
        (self.work / 'commands.md').write_text('''* `repo <path>` - example usage:

```markdown
### `fake`
* `another-fake` - example content.
```

* `mkcd <dir>` - create and enter a directory.
''')
        commands = builder.read_help(self.work)
        self.assertEqual(set(commands), {'repo', 'mkcd'})
        self.assertIn('another-fake', commands['repo'][1][0])

    def test_shared_notes_are_not_attached_to_unrelated_entries(self):
        (self.work / 'commands.md').write_text('''* `first` - ordinary entry.

<!-- help: second third -->
A shared note.
<!-- /help -->

* `fourth` - another entry.
''')
        commands = builder.read_help(self.work)
        self.assertEqual(commands['second'][1], ['A shared note.'])
        self.assertEqual(commands['third'][1], ['A shared note.'])
        self.assertNotIn('shared note', commands['first'][1][0])
        self.assertNotIn('shared note', commands['fourth'][1][0])

    def test_ambiguous_or_empty_command_sections_fail_generation(self):
        for source in ('# `repo`\n',
                       '# `repo`\ntext\n## `other`\nmore text\n'):
            with self.subTest(source=source):
                (self.work / 'commands.md').write_text(source)
                with self.assertRaises(ValueError):
                    builder.read_help(self.work)

    def test_invalid_shared_markers_fail_generation(self):
        for source in (
            '<!-- help: repo -->\ntext\n',
            '<!-- /help -->\n',
            '<!-- help: repo -->\n<!-- help: pr -->\n',
            '<!-- help: repo -->\n<!-- /help -->\n',
            '<!-- help: repo=$(bad) -->\ntext\n<!-- /help -->\n',
            '<!-- help: repo repo -->\ntext\n<!-- /help -->\n',
            '<!-- help:repo -->\ntext\n<!-- /help -->\n',
            '<!-- help: cp=first -->\na\n<!-- /help -->\n'
            '<!-- help: cp=second -->\nb\n<!-- /help -->\n',
        ):
            with self.subTest(source=source):
                (self.work / 'commands.md').write_text(source)
                with self.assertRaises(ValueError):
                    builder.read_help(self.work)

    def test_fenced_examples_remain_literal(self):
        source = '```sh\n<!-- help: fake -->\n# literal heading\n`literal backticks`\n```'
        (self.work / 'commands.md').write_text(
            '<!-- help: example -->\n' + source + '\n<!-- /help -->\n')
        commands = builder.read_help(self.work)
        self.assertEqual(list(commands), ['example'])
        self.assertEqual(builder.render(commands['example'][1][0]),
                         '<!-- help: fake -->\n# literal heading\n`literal backticks`')


if __name__ == '__main__':
    unittest.main()
