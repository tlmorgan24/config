#!/usr/bin/env python3
"""Search added and removed lines in Git history."""
import os
from pathlib import Path
import subprocess
import sys

from importlib.machinery import SourceFileLoader

prose_helper = SourceFileLoader('rg_prose', str(Path(__file__).with_name('rg-prose.py'))).load_module()


def strip_git(args):
    """Remove wrapper flags only where they are options, never values or operands."""
    result = []
    mode = None
    i = 0
    while i < len(args):
        arg = args[i]
        i += 1
        if arg == '--':
            result.extend(args[i - 1:])
            break
        if arg in ('--git', '--git-all'):
            if mode and mode != arg:
                mode = 'conflict'
            else:
                mode = arg
            continue
        result.append(arg)
        if arg.startswith('--'):
            name, equals, _ = arg[2:].partition('=')
            takes_value = name in prose_helper.LONG_VALUES and not equals
        elif arg.startswith('-') and arg != '-':
            bundle = arg[1:]
            takes_value = False
            for pos, flag in enumerate(bundle):
                if flag in prose_helper.SHORT_VALUES:
                    takes_value = pos == len(bundle) - 1
                    break
        else:
            takes_value = False
        if takes_value and i < len(args):
            result.append(args[i])
            i += 1
    return mode, result


def fail(message):
    print(f'rg --git: {message}', file=sys.stderr)
    return 2


def main(args):
    mode, args = strip_git(args)
    if not mode:
        if '--prose' in args:
            os.execvp('python3', ['python3', str(Path(__file__).with_name('rg-prose.py')), *args])
        os.execvp('rg', ['rg', *args])
    if mode == 'conflict':
        return fail('--git and --git-all cannot be combined')
    prose, fixed, options, patterns, operands = prose_helper.parse(args)
    if operands:
        return fail('file operands are not supported; search all changed files instead')
    if not patterns:
        return fail('a search pattern is required')
    if any(kind == 'file' and value == '-' for kind, value in patterns):
        return fail('reading patterns from standard input is not supported')
    allowed = {'-i', '-s', '-S', '-w', '-x', '-P', '-U', '--ignore-case',
               '--case-sensitive', '--smart-case', '--word-regexp', '--line-regexp',
               '--multiline', '--pcre2', '--no-pcre2', '--no-ignore-case',
               '--multiline-dotall', '--no-multiline-dotall'}
    colour = 'auto'
    search_options = []
    for option in options:
        if option.startswith('--color='):
            colour = option.partition('=')[2]
            if colour not in ('auto', 'always', 'never', 'ansi'):
                return fail(f'invalid colour mode: {colour}')
        elif option in allowed or option.startswith('--engine='):
            search_options.append(option)
        else:
            return fail(f'unsupported option: {option}')
    use_colour = colour in ('always', 'ansi') or (colour == 'auto' and sys.stdout.isatty())
    command = ['rg', '--no-config', '--color=' + ('always' if use_colour else 'never'),
               *search_options]
    if use_colour:
        command.extend(('--colors=match:fg:yellow', '--colors=match:style:bold'))
    if fixed:
        command.append('-F')
    for kind, value in patterns:
        command.extend(('-e' if kind == 'regexp' else '-f', value))
    if prose:
        command = ['python3', str(Path(__file__).with_name('rg-prose.py')), '--prose', *command[1:]]
    # Validate the expression even when the repository has no changed lines.
    check = subprocess.run(command, input=b'', stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if check.returncode > 1:
        sys.stderr.buffer.write(check.stderr)
        return 2
    if mode == '--git-all':
        objects = subprocess.run(['git', '--no-replace-objects', 'cat-file', '--batch-all-objects',
                                  '--batch-check=%(objectname) %(objecttype)'],
                                 stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if objects.returncode:
            sys.stderr.buffer.write(objects.stderr)
            return 2
        revisions = [line.split(b' ', 1)[0] for line in objects.stdout.splitlines()
                     if line.endswith(b' commit')]
        if not revisions:
            return 1
        commits = subprocess.run(['git', '--no-replace-objects', 'log', '--no-walk=sorted',
                                  '--format=%H%x00%s', '--stdin'],
                                 input=b'\n'.join(revisions) + b'\n',
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    else:
        commits = subprocess.run(['git', 'log', '--format=%H%x00%s', 'HEAD'],
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if commits.returncode:
        sys.stderr.buffer.write(commits.stderr)
        return 2
    matched = False
    for commit in commits.stdout.splitlines():
        revision, _, subject = commit.partition(b'\0')
        git = ['git', '--no-replace-objects'] if mode == '--git-all' else ['git']
        patch = subprocess.run([*git, 'show', '--format=', '--no-ext-diff', '--no-color',
                                '--find-renames', '--unified=0', '--root', revision.decode('ascii'), '--'],
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if patch.returncode:
            sys.stderr.buffer.write(patch.stderr)
            return 2
        file_header = b''
        file_printed = False
        commit_printed = False
        group = []
        sign = b''
        in_hunk = False

        def flush():
            nonlocal matched, file_printed, commit_printed
            if not group:
                return 0
            result = subprocess.run(command, input=b''.join(group), stdout=subprocess.PIPE,
                                    stderr=subprocess.PIPE)
            if result.returncode > 1:
                sys.stderr.buffer.write(result.stderr)
                return 2
            if result.returncode == 0:
                if not commit_printed:
                    heading = b'commit ' + revision + b' ' + subject
                    sys.stdout.buffer.write((b'\x1b[33m' + heading + b'\x1b[0m' if use_colour
                                             else heading) + b'\n')
                    commit_printed = True
                if not file_printed:
                    sys.stdout.buffer.write((b'\x1b[1m' + file_header + b'\x1b[0m'
                                             if use_colour else file_header) + b'\n')
                    file_printed = True
                for line in result.stdout.splitlines(keepends=True):
                    if use_colour:
                        base = b'\x1b[32m' if sign == b'+' else b'\x1b[31m'
                        newline = b'\n' if line.endswith(b'\n') else b''
                        content = line[:-1] if newline else line
                        content = content.replace(b'\x1b[0m', b'\x1b[0m' + base)
                        sys.stdout.buffer.write(base + sign + content + b'\x1b[0m' + newline)
                    else:
                        sys.stdout.buffer.write(sign + line)
                matched = True
            group.clear()
            return 0

        for line in patch.stdout.splitlines(keepends=True):
            if line.startswith(b'diff --git '):
                if flush():
                    return 2
                file_header = line.rstrip(b'\n')
                file_printed = False
                sign = b''
                in_hunk = False
            elif line.startswith(b'@@ '):
                if flush():
                    return 2
                sign = b''
                in_hunk = True
            elif line.startswith(b'\\ No newline'):
                if flush():
                    return 2
                sign = b''
            elif in_hunk and line.startswith((b'+', b'-')):
                next_sign = line[:1]
                if sign and sign != next_sign and flush():
                    return 2
                sign = next_sign
                group.append(line[1:])
            else:
                if flush():
                    return 2
                sign = b''
        if flush():
            return 2
    return 0 if matched else 1


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except (OSError, ValueError) as error:
        sys.exit(f'rg --git: {error}')
