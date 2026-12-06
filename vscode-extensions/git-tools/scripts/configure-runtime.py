"""Enable native gutter menus and a local renderer connection, preserving runtime settings."""

import argparse
import json
import re
from pathlib import Path


def remove_comment(match):
    if match[0].startswith('"'):
        return match[0]
    return re.sub(r'[^\n]', ' ', match[0])


def configure(target, snapshots=False):
    text = target.read_text() if target.exists() else '{\n}\n'
    # Keep comment offsets, so a narrow edit preserves comments and unrelated settings.
    tokens = r'"(?:\\.|[^"\\])*"|//[^\n]*|/\*[\s\S]*?\*/'
    clean = re.sub(tokens, remove_comment, text)
    strict = re.sub(
        r'"(?:\\.|[^"\\])*"|,(?=\s*[}\]])',
        lambda match: '' if match[0] == ',' else match[0],
        clean,
    )
    data = json.loads(strict)
    extension = 'tlmorgan24.git-tools'
    enabled = data.get('enable-proposed-api', [])

    if not isinstance(enabled, list) or not all(isinstance(item, str) for item in enabled):
        raise ValueError('enable-proposed-api must be a list of extension IDs; no changes applied')

    updates = {}
    if extension not in enabled:
        updates['enable-proposed-api'] = enabled + [extension]

    if snapshots:
        port = data.get('remote-debugging-port', '0')
        invalid_port = (
            isinstance(port, bool)
            or not isinstance(port, (int, str))
            or not str(port).isdigit()
            or not 0 <= int(port) < 65536
        )
        if invalid_port:
            raise ValueError('remote-debugging-port must be a port from 0 to 65535; no changes applied')
        if data.get('remote-debugging-port') != str(port):
            updates['remote-debugging-port'] = str(port)

    edits = []
    additions = []

    for name, value in updates.items():
        if name in data:
            expression = r'"' + re.escape(name) + r'"\s*:\s*'
            if isinstance(value, list):
                expression += r'(\[(?:[^"\]]|"(?:\\.|[^"\\])*")*\])'
            else:
                expression += r'("(?:\\.|[^"\\])*"|\d+)'
            match = re.search(expression, clean)

            if not match:
                raise ValueError('Could not locate ' + name + '; no changes applied')
            edits.append((*match.span(1), json.dumps(value)))
        else:
            additions.append('  ' + json.dumps(name) + ': ' + json.dumps(value))

    if additions:
        position = clean.index('{') + 1
        edits.append((position, position, '\n' + ',\n'.join(additions) + (',' if data else '')))

    updated = text

    for start, end, value in sorted(edits, reverse=True):
        updated = updated[:start] + value + updated[end:]

    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(updated)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('target', nargs='?', type=Path, default=Path.home() / '.vscode' / 'argv.json')
    parser.add_argument(
        '--enable-snapshots',
        action='store_true',
        help='Enable a random loopback debugging port for captured-frame layout updates',
    )
    args = parser.parse_args()
    configure(args.target, args.enable_snapshots)
    print('Runtime settings configured. Fully quit and reopen VS Code to apply startup changes.')
