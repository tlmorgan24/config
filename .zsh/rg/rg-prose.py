#!/usr/bin/env python3
"""Expand phrase spaces without changing the searched text or ripgrep's output."""
import os
from pathlib import Path
import re
import sys
import tempfile


# One physical break only: a blank line or an empty comment separates paragraphs.
# Plain line breaks also work, for prose in Markdown, docstrings and block comments.
# Formatter compatibility is exercised by comment-format/tests/prose_search_test.go, using
# real wrapped output for the same styles as the formatter's pipeline tests (including //! docs).
SPACE = r'(?:[\t ]+|[\t ]*\r?\n[\t ]*(?:(?:\#+|/{2,}!?|--+|;+|%+|\*|>+)[\t ]*)?)'
LONG_VALUES = set('''regexp file encoding max-count threads glob max-depth type type-not
    after-context before-context context max-columns replace pre pre-glob dfa-size-limit
    engine regex-size-limit iglob ignore-file max-filesize type-add type-clear color colors
    context-separator field-context-separator field-match-separator hostname-bin
    hyperlink-format path-separator sort sortr generate'''.split())
SHORT_VALUES = set('efEmjgdtTABCMr')


def expand(pattern, fixed=False):
    """Expand ordinary spaces; preserve escapes, character classes and PCRE quoting."""
    if fixed:
        return SPACE.join(re.escape(part) for part in re.split(r'[\t ]+', pattern))
    result = []
    i = 0
    while i < len(pattern):
        char = pattern[i]
        if pattern.startswith(r'\Q', i):
            end = pattern.find(r'\E', i + 2)
            quoted_end = len(pattern) if end < 0 else end
            result.append(expand(pattern[i + 2:quoted_end], fixed=True))
            i = len(pattern) if end < 0 else end + 2
        elif char == '\\':
            result.append(pattern[i:i + 2])
            i += 2
        elif char == '[':
            start = i
            i += 1
            if pattern[i:i + 1] == '^':
                i += 1
            if pattern[i:i + 1] == ']':
                i += 1
            while i < len(pattern):
                if pattern[i] == '\\':
                    i += 2
                elif pattern[i:i + 2] in ('[:', '[.', '[='):
                    end = pattern.find(pattern[i + 1] + ']', i + 2)
                    i = len(pattern) if end < 0 else end + 2
                elif pattern[i] == ']':
                    i += 1
                    break
                else:
                    i += 1
            result.append(pattern[start:i])
        elif char in ' \t':
            result.append(SPACE)
            i += 1
            while i < len(pattern) and pattern[i] in ' \t':
                i += 1
        else:
            result.append(char)
            i += 1
    return ''.join(result)


def parse(args):
    """Locate patterns and wrapper flags using ripgrep's option/value boundaries."""
    options, patterns, operands = [], [], []
    prose = fixed = ended = False
    i = 0
    while i < len(args):
        arg = args[i]
        i += 1
        if ended or not arg.startswith('-') or arg == '-':
            operands.append(arg)
            continue
        if arg == '--':
            ended = True
            continue
        if arg == '--prose':
            prose = True
            continue
        if arg.startswith('--'):
            name, equals, value = arg[2:].partition('=')
            if name in LONG_VALUES:
                if not equals:
                    if i == len(args):
                        raise ValueError(f'--{name} needs an argument')
                    value = args[i]
                    i += 1
                if name in ('regexp', 'file'):
                    patterns.append((name, value))
                else:
                    options.append(f'--{name}={value}')
            elif name in ('fixed-strings', 'no-fixed-strings') and not equals:
                fixed = name == 'fixed-strings'
            else:
                options.append(arg)
            continue
        bundle = arg[1:]
        while bundle:
            flag, bundle = bundle[0], bundle[1:]
            if flag in SHORT_VALUES:
                value = bundle
                if not value:
                    if i == len(args):
                        raise ValueError(f'-{flag} needs an argument')
                    value = args[i]
                    i += 1
                if flag in 'ef':
                    patterns.append(('regexp' if flag == 'e' else 'file', value))
                else:
                    options.extend((f'-{flag}', value))
                break
            if flag == 'F':
                fixed = True
            else:
                options.append(f'-{flag}')
    if not patterns and operands:
        patterns.append(('regexp', operands.pop(0)))
    return prose, fixed, options, patterns, operands


def main(args):
    if any(arg in ('--git', '--git-all') for arg in args):
        from importlib.machinery import SourceFileLoader
        git_path = Path(__file__).with_name('rg-git.py')
        git_helper = SourceFileLoader('rg_git', str(git_path)).load_module()
        if git_helper.strip_git(args)[0]:
            os.execvp('python3', ['python3', str(git_path), *args])
    prose, fixed, options, patterns, operands = parse(args)
    if not prose:
        os.execvp('rg', ['rg', *args])
    # Transform -f files into temporary pattern files, avoiding command-line size limits.
    # The temporary files remain open until exec and are unlinked immediately on POSIX.
    files = []
    for kind, value in patterns:
        if kind == 'regexp':
            options.extend(('-e', expand(value, fixed)))
        else:
            data = sys.stdin.buffer.read() if value == '-' else Path(value).read_bytes()
            file = tempfile.TemporaryFile()
            file.write(b'\n'.join(os.fsencode(expand(os.fsdecode(line.removesuffix(b'\r')), fixed))
                                  for line in data.split(b'\n')))
            file.seek(0)
            os.set_inheritable(file.fileno(), True)
            files.append(file)
            options.extend(('-f', f'/dev/fd/{file.fileno()}'))
    # Prose searches require regexes and multiline input even when -F was requested.
    os.execvp('rg', ['rg', *options, '--no-fixed-strings', '--multiline',
                     '--', *operands])


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except (OSError, ValueError) as error:
        print(f'rg --prose: {error}', file=sys.stderr)
        sys.exit(2)
