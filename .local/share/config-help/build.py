#!/usr/bin/env python3
"""Compile Markdown command references into Zsh help registrations.

Command bullets include their nested options. A heading such as
### Cloning: `clonecd` and `clonecode` defines a complete command family section;
its command bullets also identify family members. Code fences remain literal.
Only notes shared across separate entries need <!-- help: names --> markers.
Run with a documentation directory and install stdout as commands.zsh.
"""

from pathlib import Path
import re
import shlex
import sys
import textwrap


OPEN = re.compile(r'<!-- help: (.+) -->\n?\Z')
NAME = re.compile(r'[a-zA-Z][a-zA-Z0-9_-]*\Z')
LABEL = r'`[^`\n]+`(?:\s*(?:/|,|and|or)\s*`[^`\n]+`)*'
COMMAND_HEADING = re.compile(r'(?:[^`]+: )?(' + LABEL + r')\Z')
COMMAND_BULLET = re.compile(r'^[-*+] (' + LABEL + r')')
HEADING = re.compile(r'^(#{1,6}) (.+?)\s*$')
BULLET = re.compile(r'^[-*+] ')

# These aliases deliberately leave the executable name free (e.g. \\cp).
# Implementation names belong in the shell integration, rather than the prose.
BINDINGS = {'cp': '_cp_ask', 'mv': '_mv_ask', 'rm': '_rm_bin'}

# The reference also mentions these unmodified third-party commands.
REFERENCE_ONLY = {'fzf', 'caffeinate', 'pdfunite', 'pdfseparate', 'pdfimages'}


def command_names(label):
    """Read command names from the code spans in an entry's declaration."""
    names = []
    for usage in re.findall(r'`([^`]+)`', label):
        words = usage.split()
        if not words:
            continue
        name = words[0]
        if NAME.fullmatch(name) and name not in REFERENCE_ONLY and name not in names:
            names.append(name)
    return names


def document_blocks(path):
    """Find command entries, family sections and explicitly shared notes."""
    lines = path.read_text().splitlines(keepends=True)
    headings, bullets, shared = [], [], []
    boundaries, hidden = set(), set()
    active = None
    fence = None
    for index, line in enumerate(lines):
        number = index + 1
        fence_match = re.match(r'^\s*(`{3,}|~{3,})(.*)$', line)
        if fence_match:
            delimiter, suffix = fence_match.groups()
            if fence is None:
                fence = delimiter
            elif (delimiter[0] == fence[0] and len(delimiter) >= len(fence)
                  and not suffix.strip()):
                fence = None
            continue
        if fence is not None:
            continue
        marker = OPEN.fullmatch(line)
        if marker:
            if active is not None:
                raise ValueError(f'{path}:{number}: nested help block')
            names = marker[1].split()
            if not names or any(not NAME.fullmatch(name) for name in names):
                raise ValueError(f'{path}:{number}: invalid shared command names')
            if len(set(names)) != len(names):
                raise ValueError(f'{path}:{number}: repeated shared command name')
            active = (index, names)
            boundaries.add(index)
            continue
        if line.strip() == '<!-- /help -->':
            if active is None:
                raise ValueError(f'{path}:{number}: unmatched help block end')
            start, names = active
            source = ''.join(lines[start + 1:index]).strip()
            if not source:
                raise ValueError(f'{path}:{number}: empty shared help block')
            shared.append((start, names, source))
            hidden.update(range(start, index + 1))
            active = None
            continue
        if '<!-- help:' in line:
            raise ValueError(f'{path}:{number}: malformed help marker')
        if active is not None:
            continue
        heading = HEADING.fullmatch(line)
        if heading:
            declaration = COMMAND_HEADING.fullmatch(heading[2])
            names = command_names(declaration[1]) if declaration else []
            headings.append((index, len(heading[1]), names))
            boundaries.add(index)
        elif BULLET.match(line):
            declaration = COMMAND_BULLET.match(line)
            names = command_names(declaration[1]) if declaration else []
            bullets.append((index, names))
            boundaries.add(index)
    if active is not None:
        raise ValueError(f'{path}: unclosed shared help block')

    events = list(shared)
    sections = []
    for position, (start, level, names) in enumerate(headings):
        if not names:
            continue
        end = next((index for index, depth, _ in headings[position + 1:]
                    if depth <= level), len(lines))
        if any(start < index < end and child_names
               for index, _, child_names in headings[position + 1:]):
            raise ValueError(f'{path}:{start + 1}: nested command family sections')
        members = list(names)
        if len(names) > 1:
            # A family heading names its principal commands; alias bullets name
            # the remaining members without repeating them all in the heading.
            for index, entry_names in bullets:
                if start < index < end:
                    members.extend(name for name in entry_names if name not in members)
        source = ''.join(line for index, line in enumerate(lines[start:end], start)
                         if index not in hidden).strip()
        if not any(line.strip() for index, line in enumerate(lines[start + 1:end], start + 1)
                   if index not in hidden):
            raise ValueError(f'{path}:{start + 1}: empty command section')
        events.append((start, members, source))
        sections.append((start, end))

    for start, names in bullets:
        if not names or any(first <= start < last for first, last in sections):
            continue
        end = min((index for index in boundaries if index > start), default=len(lines))
        source = ''.join(lines[start:end]).strip()
        events.append((start, names, source))
    return sorted(events)


def read_help(directory):
    """Return documented commands, implementation names and source blocks in order."""
    commands = {}
    for path in sorted(directory.glob('*.md')):
        for _, names, source in document_blocks(path):
            for name in names:
                _, blocks = commands.setdefault(name, (BINDINGS.get(name, name), []))
                blocks.append(source)
    if not commands:
        raise ValueError(f'{directory}: no command documentation found')
    return commands


def render(source):
    """Keep examples literal and format ordinary Markdown for a plain terminal."""
    output = []
    fence = None
    for line in source.splitlines():
        match = re.match(r'^\s*(`{3,}|~{3,})', line)
        if match:
            delimiter = match[1]
            if fence is None:
                fence = delimiter
                continue
            if delimiter[0] == fence[0] and len(delimiter) >= len(fence):
                fence = None
                continue
        if fence is not None:
            output.append(line)
            continue
        line = re.sub(r'^#{1,6}\s+', '', line)
        line = re.sub(r'(`+)(.+?)\1', lambda m: m[2], line)
        line = re.sub(r'\[([^\]]+)\]\(([^)]+)\)', r'\1 (\2)', line)
        indent = re.match(r'\s*(?:[*+-] )?', line)[0]
        output.append(textwrap.fill(
            line, width=88, subsequent_indent=' ' * len(indent),
            break_long_words=False, break_on_hyphens=False,
            replace_whitespace=False,
        ))
    return '\n'.join(output).strip()


def compile_help(directory):
    registrations = ['# Generated from the Markdown command reference.\n']
    for name, (target, blocks) in sorted(read_help(directory).items()):
        text = '\n\n'.join(render(block) for block in blocks)
        registrations.append('_config_help_register ' + ' '.join(
            shlex.quote(value) for value in (name, target, text)
        ) + '\n')
    return ''.join(registrations)


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('usage: build.py DOCS_DIRECTORY')
    try:
        sys.stdout.write(compile_help(Path(sys.argv[1])))
    except ValueError as error:
        sys.exit(str(error))
