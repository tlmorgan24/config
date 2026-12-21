"""Collect timings for curl --wf/--waterfall and adapt them to the shared model."""

import json
import os
import re
import shutil
import subprocess
import sys

from waterfall import chart_width, render, seconds, use_colour


def option_schema(help_text):
    """Use the installed curl's option list to recognise argument boundaries."""
    schema = {}
    for line in help_text.splitlines():
        match = re.match(r'^\s+(?:-(.),\s+)?(--[\w.-]+)(.*)$', line)
        if not match:
            continue
        short, long, tail = match.groups()
        takes_value = tail.lstrip().startswith(('<', '['))
        schema[long] = (long, takes_value)
        if short:
            schema['-' + short] = (long, takes_value)
    for name, (canonical, takes_value) in list(schema.items()):
        if name.startswith('--') and not takes_value:
            opposite = '--' + name[5:] if name.startswith('--no-') else '--no-' + name[2:]
            schema.setdefault(opposite, (canonical, False))
    return schema


def parse(args, schema):
    """Recognise wrapper flags only where curl would expect an option."""
    output, options, urls = [], [], []
    waterfall = ended = False
    width = None
    runs = percentile = None
    index = 0
    while index < len(args):
        arg = args[index]
        index += 1
        if ended or not arg.startswith('-') or arg == '-':
            output.extend(('--url', arg))
            urls.append(arg)
            continue
        if arg == '--':
            ended = True
            continue
        if arg in ('--wf', '--waterfall'):
            waterfall = True
            continue
        if re.fullmatch(r'-p[+-]?(?:[0-9].*|\.[0-9].*)', arg):
            percentile = float(arg[2:])
            if not 0 <= percentile <= 100:
                raise ValueError('-p must be between 0 and 100')
            continue
        if arg in ('--width', '--runs') or arg.startswith(('--width=', '--runs=')):
            name = arg.split('=', 1)[0]
            if '=' in arg:
                value = arg.split('=', 1)[1]
            else:
                if index == len(args):
                    raise ValueError(f'{name} needs an argument')
                value = args[index]
                index += 1
            if name == '--width':
                width = chart_width(int(value))
            else:
                runs = int(value)
                if runs < 1:
                    raise ValueError('--runs must be a positive integer')
            continue
        if arg.startswith('--'):
            name, equals, value = arg.partition('=')
            if name not in schema:
                raise ValueError(f'unknown option {name}; use its full curl option name')
            canonical, takes_value = schema[name]
            if canonical == '--help' and not equals and index == len(args):
                takes_value = False
            if equals and not takes_value:
                raise ValueError(f'{name} does not take an argument')
            if takes_value and not equals:
                if index == len(args):
                    raise ValueError(f'{name} needs an argument')
                value = args[index]
                index += 1
            output.append(name)
            if takes_value:
                output.append(value)
            options.append((canonical, value if takes_value else None))
            if canonical == '--url':
                urls.append(value)
            continue
        bundle = arg[1:]
        while bundle:
            name, bundle = '-' + bundle[0], bundle[1:]
            if name not in schema:
                raise ValueError(f'unknown curl option {name}')
            canonical, takes_value = schema[name]
            value = None
            if takes_value:
                value, bundle = bundle, ''
                if not value:
                    if index == len(args):
                        raise ValueError(f'{name} needs an argument')
                    value = args[index]
                    index += 1
            output.append(name)
            if takes_value:
                output.append(value)
            options.append((canonical, value))
    if percentile is not None and runs is None:
        runs = 10
    if runs is not None and percentile is None:
        percentile = 50
    return waterfall, width, output, options, urls, runs or 1, percentile


def validate(options, urls):
    if len(urls) != 1:
        raise ValueError('--wf requires exactly one URL')
    if sum(name == '--output' for name, _ in options) > 1:
        raise ValueError('--wf supports only one output file')
    rejected = set('''write-out config next parallel parallel-immediate parallel-max
        parallel-max-host location location-trusted follow retry retry-all-errors
        retry-connrefused retry-delay retry-max-time help manual version remote-name
        remote-name-all remote-header-name metalink variable'''.split())
    for name, value in options:
        if name[2:] in rejected or name.startswith('--expand-'):
            raise ValueError(f'{name} is not supported with --wf (one transfer, chart output)')
        if name in ('--output', '--dump-header', '--stderr', '--trace', '--trace-ascii') and value in ('-', '%'):
            raise ValueError(f'{name} {value} conflicts with waterfall output; use a file')


def from_curl(data):
    dns, tcp, tls, pre, first, total = (
        seconds(data['time_' + key], 'time_' + key) for key in
        ('namelookup', 'connect', 'appconnect', 'pretransfer', 'starttransfer', 'total'))
    post = data.get('time_posttransfer')
    sent = seconds(post, 'time_posttransfer') if post is not None else pre
    rtt = tcp - dns if tcp > dns and data.get('num_connects', 1) else None
    # HTTP/3 does not use a TCP handshake.
    if str(data.get('http_version', '')).startswith('3'):
        rtt = None
    setup = [('DNS', 0, dns), ('TCP', dns, tcp)]
    if tls:
        setup.append(('TLS', tcp, tls))
    not_applicable = set()
    if not tls:
        not_applicable.add('TLS')
    if not data.get('num_connects', 1):
        not_applicable.update(('DNS', 'TCP', 'TLS'))
    if str(data.get('http_version', '')).startswith('3'):
        not_applicable.add('TCP')
    if 'TCP' in not_applicable:
        not_applicable.update(('RTT', 'Server'))
    notes = []
    if data.get('proxy_used') or any(os.environ.get(key) for key in (
            'https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY', 'all_proxy', 'ALL_PROXY')):
        notes.append('A proxy may be in use; connection timings can include the proxy.')
    return dict(dns=dns, tcp=tcp, tls=tls or None, pre=pre, sent=sent, first=first,
                total=total, rtt=rtt, send_known=post is not None, setup=setup, notes=notes,
                not_applicable=not_applicable)


def percentile_value(values, percentile):
    """Match numpy.percentile(values, percentile, method='linear')."""
    values = sorted(values)
    rank = (len(values) - 1) * (percentile / 100)
    lower = int(rank)
    fraction = rank - lower
    upper = min(lower + 1, len(values) - 1)
    difference = values[upper] - values[lower]
    return (values[lower] + difference * fraction if fraction < 0.5 else
            values[upper] - difference * (1 - fraction))


def percentile_model(samples, percentile):
    """Take percentile milestones; derive intervals from the resulting timeline."""
    model = dict(samples[-1])
    for key in ('dns', 'tcp', 'pre', 'sent', 'first', 'total'):
        model[key] = percentile_value((sample[key] for sample in samples), percentile)
    # A transfer without TLS finishes connection setup at the TCP milestone.
    model['tls'] = (percentile_value((sample['tls'] if sample['tls'] is not None else sample['tcp']
                                      for sample in samples), percentile)
                    if any(sample['tls'] is not None for sample in samples) else None)
    model['rtt'] = (percentile_value((sample['rtt'] for sample in samples), percentile)
                    if all(sample['rtt'] is not None for sample in samples) else None)
    model['send_known'] = all(sample['send_known'] for sample in samples)
    model['not_applicable'] = set.intersection(*(sample['not_applicable'] for sample in samples))
    model['setup'] = [('DNS', 0, model['dns']), ('TCP', model['dns'], model['tcp'])]
    if model['tls'] is not None:
        model['setup'].append(('TLS', model['tcp'], model['tls']))
    model['notes'] = list(dict.fromkeys(note for sample in samples for note in sample['notes']))
    model['notes'].append(f'P{percentile:g} timing milestones (linear interpolation); '
                          'phase lengths are differences of these percentiles.')
    return model


class LiveChart:
    """Replace the previous chart on a terminal; keep snapshots in redirected output."""

    def __init__(self):
        self.rows = 0
        self.interactive = sys.stdout.isatty() and os.environ.get('TERM') != 'dumb'

    def show(self, chart, diagnostics=''):
        if self.interactive and self.rows:
            sys.stdout.write(f'\033[{self.rows}A\r\033[J')
        if diagnostics:
            sys.stderr.write(diagnostics)
            sys.stderr.flush()
        print(chart, flush=True)
        columns = shutil.get_terminal_size((110, 24)).columns
        plain = re.sub(r'\033\[[0-9;]*m', '', chart)
        self.rows = sum(max(1, (len(line) + columns - 1) // columns)
                        for line in plain.split('\n'))


def main(args):
    help_result = subprocess.run(['curl', '-q', '--help', 'all'], stdout=subprocess.PIPE,
                                 text=True, check=True, env={**os.environ, 'LC_ALL': 'C'})
    active, width, forwarded, options, urls, runs, percentile = parse(args, option_schema(help_result.stdout))
    if not active:
        os.execvp('curl', ['curl', *args])
    if forwarded == ['--help']:
        print('Usage: curl --wf [-p0–100] [--runs N] [--width 16–240] [curl options] URL\n\n'
              '--waterfall is an alias for --wf.\n\n'
              'Draw one HTTP(S) response as a waterfall. Pass request options to curl.\n'
              '--runs N repeats the request in fresh curl processes (alone: -p50).\n'
              '-p90 selects P90 timing milestones (alone: --runs 10).\n'
              'Percentiles follow numpy.percentile (method="linear"); phase lengths are derived.\n'
              'Refresh after each run; without either option, run once.\n'
              'Bare -p remains curl --proxytunnel; use attached numbers for percentiles.\n'
              'Requests are replayed and output files are written on every run.\n'
              'The body is discarded unless -o FILE is supplied. Redirects, retries,\n'
              'multiple URLs, --config and --write-out are unsupported. Requires curl 7.70+.')
        return 0
    validate(options, urls)
    width = chart_width(width)
    # Curl associates successive -o options with successive URLs, so supply only one.
    body_output = [] if any(name == '--output' for name, _ in options) else ['--output', os.devnull]
    samples = []
    display = LiveChart()
    for iteration in range(1, runs + 1):
        result = subprocess.run(['curl', '-q', '--silent', '--show-error', '--globoff',
                                 *body_output, '--write-out', '%{json}',
                                 *forwarded, '--proto', '=http,https', '--globoff'],
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        if result.returncode:
            sys.stderr.write(result.stderr)
            return result.returncode
        try:
            samples.append(from_curl(json.loads(result.stdout)))
        except (KeyError, TypeError, ValueError) as error:
            raise ValueError(f'could not read curl timings (requires curl 7.70+): {error}') from error
        model = percentile_model(samples, percentile) if percentile is not None else samples[0]
        heading = f'P{percentile:g} of {iteration}/{runs} runs\n\n' if percentile is not None else ''
        display.show(heading + render(model, width, use_colour()), result.stderr)
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f'curl --wf: {error}', file=sys.stderr)
        sys.exit(2)
    except KeyboardInterrupt:
        sys.exit(130)
