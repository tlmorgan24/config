"""Enable the extension's native gutter menu without replacing other runtime settings."""

import json
from pathlib import Path
import re
import sys


def configure(target):
    text = target.read_text() if target.exists() else '{\n}\n'
    # Keep comment offsets, so a narrow edit preserves comments and unrelated settings.
    tokens = r'"(?:\\.|[^"\\])*"|//[^\n]*|/\*[\s\S]*?\*/'
    clean = re.sub(tokens, lambda match: match[0] if match[0].startswith('"') else
                   re.sub(r'[^\n]', ' ', match[0]), text)
    strict = re.sub(r'"(?:\\.|[^"\\])*"|,(?=\s*[}\]])',
                    lambda match: '' if match[0] == ',' else match[0], clean)
    data = json.loads(strict)
    extension = 'tlmorgan24.diff-at-cursor'
    enabled = data.get('enable-proposed-api', [])
    if not isinstance(enabled, list) or not all(isinstance(item, str) for item in enabled):
        raise ValueError('enable-proposed-api must be a list of extension IDs; no changes applied')
    if extension in enabled:
        return
    enabled.append(extension)
    if 'enable-proposed-api' in data:
        match = re.search(r'"enable-proposed-api"\s*:\s*(\[(?:[^"\]]|"(?:\\.|[^"\\])*")*\])', clean)
        if not match:
            raise ValueError('Could not locate enable-proposed-api; no changes applied')
        start, end = match.span(1)
        updated = text[:start] + json.dumps(enabled) + text[end:]
    else:
        start = clean.index('{') + 1
        entry = '\n  "enable-proposed-api": ' + json.dumps(enabled) + (',' if data else '')
        updated = text[:start] + entry + text[start:]
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(updated)


if __name__ == '__main__':
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else Path.home() / '.vscode' / 'argv.json'
    configure(target)
    print('Native diff gutter menu enabled for diff-at-cursor. Restart VS Code to apply runtime changes.')
