"""Collect timings for curl --wf/--waterfall and adapt them to the shared model."""

import json
import os
import re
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
        if arg == '--width' or arg.startswith('--width='):
            if '=' in arg:
                value = arg.split('=', 1)[1]
            else:
                if index == len(args):
                    raise ValueError('--width needs an argument')
                value = args[index]
                index += 1
            width = chart_width(int(value))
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
    return waterfall, width, output, options, urls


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


def main(args):
    help_result = subprocess.run(['curl', '-q', '--help', 'all'], stdout=subprocess.PIPE,
                                 text=True, check=True, env={**os.environ, 'LC_ALL': 'C'})
    active, width, forwarded, options, urls = parse(args, option_schema(help_result.stdout))
    if not active:
        os.execvp('curl', ['curl', *args])
    if forwarded == ['--help']:
        print('Usage: curl --wf [--width 16–240] [curl options] URL\n\n'
              '--waterfall is an alias for --wf.\n\n'
              'Draw one HTTP(S) response as a waterfall. Pass request options to curl.\n'
              'The body is discarded unless -o FILE is supplied. Redirects, retries,\n'
              'multiple URLs, --config and --write-out are unsupported. Requires curl 7.70+.')
        return 0
    validate(options, urls)
    width = chart_width(width)
    # Curl associates successive -o options with successive URLs, so supply only one.
    body_output = [] if any(name == '--output' for name, _ in options) else ['--output', os.devnull]
    result = subprocess.run(['curl', '-q', '--silent', '--show-error', '--globoff',
                             *body_output, '--write-out', '%{json}',
                             *forwarded, '--proto', '=http,https', '--globoff'],
                            stdout=subprocess.PIPE, text=True)
    if result.returncode:
        return result.returncode
    try:
        model = from_curl(json.loads(result.stdout))
    except (KeyError, TypeError, ValueError) as error:
        raise ValueError(f'could not read curl timings (requires curl 7.70+): {error}') from error
    print(render(model, width, use_colour()))
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f'curl --wf: {error}', file=sys.stderr)
        sys.exit(2)
    except KeyboardInterrupt:
        sys.exit(130)
