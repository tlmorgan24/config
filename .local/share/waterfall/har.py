"""Read HAR request timings and render them on the shared waterfall axis."""

import argparse
import json
import math
from pathlib import Path
import sys

# Also support the thin launcher, whose directory is otherwise Python's import root.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from waterfall import add_width, chart_width, render, seconds, use_colour


def infer_positions(durations, not_applicable, total):
    """Propagate phase boundaries in both directions, retaining supplied durations."""
    # Boundaries: start, blocked end, DNS end, TCP end, TLS/Send boundary,
    # Send/Wait boundary, Wait/Receive boundary, end.
    positions = [0, None, None, None, None, None, None, total]
    edges = [('Receive', 6, 7), ('Wait', 5, 6), ('Send', 4, 5),
             ('Blocked', 0, 1), ('DNS', 1, 2), ('TCP', 2, 3),
             ('TLS', 3, 4), ('Connect', 2, 4)]
    changed = True
    while changed:
        changed = False
        connect, ssl = durations['Connect'], durations['TLS']
        if (durations['TCP'] is None and 'TCP' not in not_applicable
                and connect is not None and (ssl is not None or 'TLS' in not_applicable)):
            durations['TCP'] = connect - max(ssl or 0, 0)
            changed = True
        for name, left, right in edges:
            # Some exporters report TLS alongside connect=-1. Keep the TLS interval
            # without inventing a TCP duration or forcing the whole connection to zero.
            if (name == 'Connect' and name in not_applicable
                    and ssl is not None and ssl != 0):
                continue
            value = 0 if name in not_applicable else durations[name]
            if name == 'TLS' and value is not None:
                # Negative TLS is drawn backwards from its end; HAR connect includes
                # only the non-negative TLS contribution when separating TCP.
                value = max(value, 0)
            if value is None:
                if positions[left] is not None and positions[right] is not None:
                    difference = positions[right] - positions[left]
                    rounding = 4 * max(math.ulp(total), math.ulp(positions[left]), math.ulp(positions[right]))
                    durations[name] = 0.0 if abs(difference) <= rounding else difference
                    changed = True
            elif positions[right] is None and positions[left] is not None:
                positions[right] = positions[left] + value
                changed = True
            elif positions[left] is None and positions[right] is not None:
                positions[left] = positions[right] - value
                changed = True
    return positions


def from_har(entry):
    if not isinstance(entry, dict) or not isinstance(entry.get('timings'), dict):
        raise ValueError('each HAR entry must contain a timings object')
    timings = entry['timings']

    def duration(name, optional=False):
        value = timings.get(name)
        if value is None or (optional and value == -1):
            return None
        if isinstance(value, bool):
            raise ValueError(f'{name} must be a finite number')
        value = float(value)
        if not math.isfinite(value):
            raise ValueError(f'{name} must be a finite number')
        return value / 1000

    names = [('Blocked', 'blocked'), ('DNS', 'dns'), ('Connect', 'connect'),
             ('TLS', 'ssl'), ('Send', 'send'), ('Wait', 'wait'), ('Receive', 'receive')]
    durations = {label: duration(key, optional=index < 4)
                 for index, (label, key) in enumerate(names)}
    durations['TCP'] = None
    total = seconds(entry['time'], 'entry.time') / 1000
    not_applicable = {label for label, key in names[:4] if timings.get(key) == -1}
    if 'Connect' in not_applicable:
        not_applicable.add('TCP')
    if entry.get('request', {}).get('url', '').startswith('http:'):
        not_applicable.add('TLS')
    positions = infer_positions(durations, not_applicable, total)

    def interval(label, left, right, prefer_end=False):
        start, end = positions[left], positions[right]
        value = durations[label]
        if value is not None:
            if end is not None and (prefer_end or start is None):
                start = end - value
            elif start is not None:
                end = start + value
        return label, start, end

    setup = []
    for label, left, right in [('Blocked', 0, 1), ('DNS', 1, 2),
                               ('TCP', 2, 3), ('TLS', 3, 4)]:
        if label in ('Blocked', 'TLS') and label in not_applicable:
            continue
        setup.append(interval(label, left, right, prefer_end=label == 'TLS'))
    ends = {label: end for label, _, end in setup}
    pre, sent, first = positions[4:7]
    transfer = [interval('Send', 4, 5, prefer_end=True),
                interval('Wait', 5, 6, prefer_end=True),
                interval('Receive', 6, 7, prefer_end=True)]
    http3 = str(entry.get('response', {}).get('httpVersion', '')).lower() in ('h3', 'http/3', 'http/3.0')
    if http3:
        not_applicable.add('TCP')
    if 'TCP' in not_applicable:
        not_applicable.update(('RTT', 'Server'))
    send, wait, receive = (durations[name] for name in ('Send', 'Wait', 'Receive'))
    tcp = durations['TCP']
    return dict(dns=ends['DNS'] if 'DNS' not in not_applicable else None,
                tcp=ends['TCP'] if 'TCP' not in not_applicable else None,
                tls=ends.get('TLS'), pre=pre, sent=sent, first=first, total=total,
                setup=setup, transfer=transfer, durations=durations,
                response=send + wait + receive if all(value is not None for value in (send, wait, receive)) else None,
                not_applicable=not_applicable,
                rtt=tcp if tcp is not None and tcp > 0 and 'TCP' not in not_applicable else None)


def positive_entry(value):
    result = int(value)
    if result < 1:
        raise argparse.ArgumentTypeError('--entry must be at least 1')
    return result


def main():
    parser = argparse.ArgumentParser(prog='har', description=__doc__)
    parser.add_argument('file', help='HAR file, or - to read standard input')
    parser.add_argument('--entry', type=positive_entry,
                        help='show one request by its 1-based position in log.entries')
    add_width(parser)
    args = parser.parse_args()
    try:
        width = chart_width(args.width)
        if args.file == '-':
            archive = json.load(sys.stdin)
        else:
            with open(args.file, encoding='utf-8-sig') as source:
                archive = json.load(source)
        entries = archive['log']['entries']
        if not isinstance(entries, list) or not entries:
            raise ValueError('HAR log.entries must be a non-empty list')
        if args.entry is not None and args.entry > len(entries):
            raise ValueError(f'--entry exceeds the {len(entries)} recorded requests')
        chosen = [(args.entry, entries[args.entry - 1])] if args.entry else enumerate(entries, 1)
        # Validate the selection before printing any charts.
        charts = []
        for index, entry in chosen:
            try:
                model = from_har(entry)
                title = f"[{index}] {entry['request']['method']} {entry['request']['url']}"
                title += f" — {entry['response']['status']}"
                # A captured URL must not inject terminal control sequences.
                title = ''.join(char if char.isprintable() else '?' for char in title)
                charts.append(title + '\n\n' + render(model, width, use_colour()))
            except (KeyError, TypeError, ValueError) as error:
                raise ValueError(f'entry {index}: {error}') from error
        print('\n\n'.join(charts))
    except (OSError, KeyError, TypeError, ValueError) as error:
        print(f'har: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
