"""Shared timing model, derived metrics and terminal waterfall rendering.

All offsets and durations use seconds. Setup stages are (label, start, end)
triples; an unknown endpoint is None.
None means unknown; the not_applicable set identifies inapplicable measurements.
"""

from itertools import groupby
import math
import os
import shutil
import sys


def seconds(value, name):
    """Validate a finite, non-negative duration."""
    if isinstance(value, bool):
        raise ValueError(f'{name} must be a finite, non-negative number')
    result = float(value)
    if not math.isfinite(result) or result < 0:
        raise ValueError(f'{name} must be a finite, non-negative number')
    return result


def add_width(parser):
    parser.add_argument('--width', type=int, default=None,
                        help='waterfall width in characters (16–240)')


def chart_width(value):
    if value is None:
        return max(16, min(60, shutil.get_terminal_size((110, 24)).columns - 63))
    if not 16 <= value <= 240:
        raise ValueError('--width must be between 16 and 240')
    return value


def use_colour():
    return sys.stdout.isatty() and 'NO_COLOR' not in os.environ


def milliseconds(seconds):
    if seconds is None:
        return '?'
    return f'{seconds * 1000:.0f} ms'


def render(data, width, colour=True):
    """Render cumulative measurements and intervals on one shared time axis."""
    dns, tcp, tls, pre, sent, first, total = (
        data[key] for key in ('dns', 'tcp', 'tls', 'pre', 'sent', 'first', 'total'))
    rtt = data['rtt']
    send_known = data.get('send_known', True)
    wait = data.get('durations', {}).get('Wait',
                    first - sent if first is not None and sent is not None else None)
    server = wait - rtt if wait is not None and rtt is not None else None
    response = data.get('response', total - pre if pre is not None else None)
    not_applicable = data.get('not_applicable', set())

    def value_text(value, name=None):
        return 'n/a' if name in not_applicable else milliseconds(value)

    lines = []
    for label, value, name in (
        ('DNS resolution finished:', dns, 'DNS'),
        ('TCP handshake finished:', tcp, 'TCP'),
        ('TLS handshake finished:', tls, 'TLS'),
        ('Start sending request:', pre, None),
        ('Finish sending request:', sent if send_known else None, None),
        ('First byte received:', first, None),
        ('Last byte received:', total, None),
    ):
        lines.append(f'{label:<27} {value_text(value, name):>10}')

    # Round the axis up to readable multiples of 1, 2 or 5.
    transfer = data.get('transfer', [])
    offsets = [0, total] + [value for _, start, end in data['setup'] + transfer
                            for value in (start, end) if value is not None]
    earliest, latest = min(offsets), max(offsets)
    step = max((latest - earliest) * 1000 / 4, 0.001)
    power = 10 ** math.floor(math.log10(step))
    step = next(n * power for n in (1, 2, 5, 10) if n * power >= step)
    origin = math.floor(earliest * 1000 / step) * step
    intervals = max(1, math.ceil((latest * 1000 - origin) / step))
    span = step * intervals / 1000
    def position(value):
        # Ticks sit at character centres: offset bar edges by half a cell.
        return 1 + max(0, min(width * 2, round((value - origin / 1000) / span * width * 2)))

    def bar(start, end):
        start, end = min(start, end), max(start, end)
        left, right = position(start), position(end)
        # Keep positive intervals visible at half-character precision.
        if end > start and right == left:
            left = min(left, width * 2)
            right = left + 1
        cells = [0] * (width + 1)
        for half in range(left, right):
            cells[half // 2] |= 1 << (half % 2)
        return ''.join(' ▌▐█'[cell] for cell in cells)

    labels = [' '] * (width + 12)
    ticks = ['─'] * (width + 1)
    for index in range(intervals + 1):
        column = round(index * width / intervals)
        label = f'{origin + index * step:g}'
        labels[column:column + len(label)] = label
        ticks[column] = '│'
    lines += ['', '         ' + ''.join(labels).rstrip() + ' ms',
              '         ' + ''.join(ticks)]

    stages = list(data['setup'])
    send_row = len(stages)
    send_end = sent if send_known else pre + max(0, first - pre - (rtt or 0))
    stages += data.get('transfer', [('Send', pre, send_end), ('Wait', sent, first),
                                    ('Receive', first, total)])

    # TTFB and Response share horizontal space on separate rows.
    ttfb_text = f'TTFB {milliseconds(first)}'
    ttfb_width = (len(ttfb_text) if send_row == 2
                  else max(len('TTFB'), len(milliseconds(first))))
    response_width = max(len('Response'), len(milliseconds(response)))
    response_column = 2
    total_column = max(ttfb_width + 3, response_column + response_width + 3)
    last_row = len(stages) - 1
    brackets = [[' '] * (total_column + 2 + max(5, len(milliseconds(total))))
                for _ in stages]
    bracket_colours = [[None] * len(row) for row in brackets]
    ttfb_colour, response_colour, total_colour = 33, 36, 35

    def write(row, column, text, shade=ttfb_colour):
        brackets[row][column:column + len(text)] = text
        bracket_colours[row][column:column + len(text)] = [shade] * len(text)

    for row in range(len(stages)):
        if row < last_row:
            write(row, 0, '│')
        if row >= send_row:
            write(row, response_column, '│', response_colour)
        write(row, total_column, '│', total_colour)
    write(0, 0, '┐')
    write(0, 1, '─' * (total_column - 1) + '┐', total_colour)
    write(last_row - 1, 0, '┘')
    if send_row > 2:
        write(send_row, 0, '├')
        write(send_row, 1, '─' * (response_column - 1) + '┐', response_colour)
    else:
        write(send_row, response_column - 1, '─┐', response_colour)
    write(last_row, 0, '─' * response_column + '┘', response_colour)
    write(last_row, response_column + 1,
          '─' * (total_column - response_column - 1) + '┘', total_colour)
    if send_row == 2:
        write(1, 2, ttfb_text)
    else:
        write(1, 2, 'TTFB')
        write(2, 2, milliseconds(first))
    write(send_row, response_column + 2, 'Response', response_colour)
    write(send_row + 1, response_column + 2, milliseconds(response), response_colour)
    write(1, total_column + 2, 'Total', total_colour)
    write(2, total_column + 2, milliseconds(total), total_colour)

    overlap = sent is not None and first is not None and sent > first
    measured = data.get('durations', {})
    duration_width = max([10] + [len(milliseconds(value)) for value in
                                [*measured.values(), rtt, server]])
    for row, (label, start, end) in enumerate(stages):
        duration = ('n/a' if label in not_applicable else
                    milliseconds(measured[label]) if label in measured else
                    '?' if start is None or end is None else
                    milliseconds(end - start) if end >= start else 'overlap')
        stage_bar = bar(start, end) if start is not None and end is not None else ' ' * (width + 1)
        if start is None or end is None:
            if measured.get(label) is not None and label not in not_applicable:
                stage_bar = 'position ?'.center(width + 1)
        if label in not_applicable:
            stage_bar = ' ' * (width + 1)
        if label == 'Send' and not send_known:
            duration = '?'
            stage_bar = stage_bar.translate(str.maketrans('█▐▌', '▒🮍🮌'))
        lanes = ''.join(brackets[row]).rstrip()
        if colour:
            runs = groupby(zip(lanes, bracket_colours[row]), key=lambda cell: cell[1])
            parts = []
            for shade, cells in runs:
                text = ''.join(char for char, _ in cells)
                parts.append(f'\033[{shade}m{text}\033[0m' if shade else text)
            lanes = ''.join(parts)
        line = f'{label:<9}{stage_bar} {duration:>{duration_width}}'
        value = measured.get(label, end - start if start is not None and end is not None else None)
        negative = value is not None and value < 0 and label not in not_applicable
        if colour and label == 'Send' and not send_known:
            line = '\033[97m' + line + '\033[0m'
        elif colour and negative:
            line = '\033[31m' + line + '\033[0m'
        lines.append(f'{line}  {lanes}'.rstrip())

    can_estimate_rtt = rtt is not None and rtt > 0 and 'RTT' not in not_applicable
    if can_estimate_rtt:
        # Request/response overlap and negative estimates cannot be split into serial stages.
        lines.append('')
        for label, start, end, value in (
            ('RTT', sent, sent + (rtt or 0) if sent is not None else None, rtt),
            ('Server', sent + (rtt or 0) / 2 if sent is not None else None,
             first - (rtt or 0) / 2 if first is not None else None, server),
        ):
            valid = value is not None and value >= 0 and (label == 'RTT' or not overlap)
            positioned = start is not None and end is not None
            estimate_bar = bar(start, end) if valid and positioned else ' ' * (width + 1)
            if (label == 'RTT' and valid and sent is not None and first is not None
                    and server is not None and server >= 0 and not overlap):
                # Model equal outward and return journeys around server processing.
                outward = bar(sent, sent + rtt / 2)
                inward = bar(first - rtt / 2, first)
                halves = {' ': 0, '▌': 1, '▐': 2, '█': 3}
                estimate_bar = ''.join(' ▌▐█'[halves[left] | halves[right]]
                                       for left, right in zip(outward, inward))
            duration = value_text(value if valid else None, label)
            if label in not_applicable:
                estimate_bar = ' ' * (width + 1)
            elif valid and not positioned:
                estimate_bar = 'position ?'.center(width + 1)
            lines.append(f'{label:<9}{estimate_bar} {duration:>{duration_width}}')
        lines += ['', 'RTT and Server are estimates based on TCP connection setup.']
    if not send_known:
        lines.append(
            'curl < 8.10: Send is included in Wait and cannot be separated; '
            'its grey bar shows a theoretical maximum and it is assumed zero in calculating Server.')
    if can_estimate_rtt and ((server is not None and server < 0) or overlap):
        lines.append('Timings do not support a non-negative serial server estimate; shown as ?.')
    if overlap:
        lines.append('Request and response overlap; Send and Receive can overlap on the time axis.')
    lines.extend(data.get('notes', []))
    return '\n'.join(lines)

