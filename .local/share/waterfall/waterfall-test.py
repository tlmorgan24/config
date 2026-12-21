"""Check timing semantics and both command entry points without external requests."""

import copy
import json
import io
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(HERE))
import curl_waterfall
import har
from waterfall import render


CURL = dict(time_namelookup=0.01, time_connect=0.03, time_appconnect=0.06,
            time_pretransfer=0.06, time_posttransfer=0.065,
            time_starttransfer=0.115, time_total=0.13, num_connects=1)
ENTRY = dict(time=130, timings=dict(blocked=0, dns=10, connect=50, ssl=30,
                                  send=5, wait=50, receive=15),
             request=dict(method='GET', url='https://example.test/'),
             response=dict(status=200))
HELP = '''
 -d, --data <data>                   HTTP POST data
 -H, --header <header/@file>         Pass header
 -o, --output <file>                 Write file
 -w, --write-out <format>            Output format
 -L, --location                      Follow redirects
 -K, --config <file>                 Configuration file
 -Z, --parallel                      Parallel transfers
 -p, --proxytunnel                   Tunnel through proxy
 -s, --silent                        Silent
 -S, --show-error                    Show errors
 -h, --help <category>               Help
     --url <url>                     URL
     --max-time <seconds>            Timeout
     --retry <num>                   Retry
'''


class Timings(unittest.TestCase):
    def test_equivalent_sources(self):
        curl = curl_waterfall.from_curl(CURL)
        archive = har.from_har(ENTRY)
        for metric in ('dns', 'tcp', 'tls', 'pre', 'sent', 'first', 'total', 'rtt'):
            self.assertAlmostEqual(curl[metric], archive[metric], msg=metric)
        self.assertAlmostEqual(archive['first'] - archive['sent'] - archive['rtt'], 0.03)
        self.assertAlmostEqual(archive['total'] - archive['pre'], 0.07)
        chart = render(archive, 40, False)
        self.assertIn('Server', chart)
        self.assertNotIn('\033', chart)

    def test_blocked_and_tls_are_not_double_counted(self):
        entry = copy.deepcopy(ENTRY)
        entry['timings']['blocked'] = 7
        entry['time'] += 7
        model = har.from_har(entry)
        self.assertAlmostEqual(model['pre'], 0.067)
        self.assertAlmostEqual(model['first'], 0.122)
        self.assertAlmostEqual(model['rtt'], 0.02)

    def test_reused_connection(self):
        entry = copy.deepcopy(ENTRY)
        entry['timings'].update(dns=-1, connect=-1, ssl=-1)
        entry['time'] = 70
        model = har.from_har(entry)
        self.assertIsNone(model['rtt'])
        self.assertIsNone(model['dns'])
        self.assertNotIn('RTT', render(model, 16, False))
        self.assertNotIn('Server', render(model, 16, False))
        for key in ('dns', 'connect', 'ssl', 'blocked'):
            entry['timings'].pop(key)
        self.assertIsNone(har.from_har(entry)['rtt'])

    def test_old_curl_and_overlap(self):
        data = dict(CURL)
        del data['time_posttransfer']
        chart = render(curl_waterfall.from_curl(data), 60, False)
        self.assertRegex(chart, r'(?m)^Send .+\? +[├│]')
        self.assertRegex(chart, r'(?m)^Server +[▌▐█]+ +35 ms$')
        self.assertIn('its grey bar shows a theoretical maximum and it is assumed zero in calculating Server', chart)
        coloured = render(curl_waterfall.from_curl(data), 60, True)
        self.assertIn('\033[97mSend ', coloured)
        self.assertNotIn('\033[31mSend ', coloured)
        data['time_posttransfer'] = 0.12
        self.assertIn('Request and response overlap', render(curl_waterfall.from_curl(data), 60, False))

    def test_invalid_timings(self):
        for changes in (dict(send=True), dict(wait=float('nan')), dict(receive=float('inf'))):
            entry = copy.deepcopy(ENTRY)
            entry['timings'].update(changes)
            with self.assertRaises(ValueError):
                har.from_har(entry)

    def test_webkit_negative_receive(self):
        entry = copy.deepcopy(ENTRY)
        entry['time'] = 64.3455796816852
        entry['timings'] = dict(blocked=3.3727144182194024, dns=-1, connect=-1,
                                ssl=-1, send=0, wait=61.07763643376529,
                                receive=-0.10477117029950023)
        model = har.from_har(entry)
        self.assertEqual(model['total'], entry['time'] / 1000)
        self.assertAlmostEqual(model['durations']['Receive'], entry['timings']['receive'] / 1000)
        self.assertAlmostEqual(model['first'], 0.0644503508519847)
        self.assertAlmostEqual(model['response'], sum(entry['timings'][key] for key in ('send', 'wait', 'receive')) / 1000)
        chart = render(model, 40, False)
        self.assertRegex(chart, r'Receive +[▌▐█]+ +-0 ms')
        self.assertRegex(chart, r'Wait +[▌▐█]+ +61 ms')
        self.assertNotIn('exceeds entry.time', chart)
        self.assertNotIn('HAR receive is negative', chart)

    def test_negative_send_preserves_response_phases(self):
        entry = copy.deepcopy(ENTRY)
        entry['timings']['send'] = -5
        entry['time'] = 120
        model = har.from_har(entry)
        self.assertAlmostEqual(model['pre'], 0.06)
        self.assertEqual(model['durations']['Send'], -0.005)
        self.assertAlmostEqual(model['first'], 0.105)
        self.assertAlmostEqual(model['sent'], 0.055)
        self.assertAlmostEqual(model['first'] - model['sent'], 0.05)
        self.assertRegex(render(model, 40, False), r'Send +[▌▐█]+ +-5 ms')

    def test_signed_stages_and_negative_axis(self):
        entry = copy.deepcopy(ENTRY)
        entry['timings'].update(send=-100, wait=50, receive=15)
        entry['time'] = 25
        model = har.from_har(entry)
        self.assertAlmostEqual(model['sent'], -0.04)
        chart = render(model, 40, False)
        self.assertIn('-100 ms', chart)
        self.assertRegex(chart, r'(?m)^ +-50 ')
        self.assertRegex(chart, r'Wait +[▌▐█]+ +50 ms')

    def test_minus_one_is_only_a_sentinel_for_optional_phases(self):
        entry = copy.deepcopy(ENTRY)
        entry['timings'].update(dns=-1, send=-1)
        entry['time'] = 114
        model = har.from_har(entry)
        self.assertIsNone(model['durations']['DNS'])
        self.assertEqual(model['durations']['Send'], -0.001)
        self.assertRegex(render(model, 40, False), r'Send +[▌▐█]+ +-1 ms')

    def test_unknown_and_inapplicable_timings(self):
        entry = copy.deepcopy(ENTRY)
        entry['timings'].update(dns=-1, connect=-1, ssl=-1)
        entry['time'] = 70
        chart = render(har.from_har(entry), 40, False)
        for label in ('DNS resolution finished:', 'TCP handshake finished:', 'TLS handshake finished:'):
            self.assertRegex(chart, label + r' +n/a')
        self.assertNotIn('RTT', chart)
        self.assertNotIn('Server', chart)
        del entry['timings']['connect']
        model = har.from_har(entry)
        self.assertEqual(model['durations']['TCP'], 0)
        self.assertIsNone(model['rtt'])
        del entry['timings']['wait']
        chart = render(har.from_har(entry), 40, False)
        self.assertRegex(chart, r'TCP handshake finished: +\?')
        self.assertNotIn('RTT', chart)
        self.assertNotIn('Server', chart)

    def test_curl_unknown_and_inapplicable_timings(self):
        data = dict(CURL, time_appconnect=0)
        del data['time_posttransfer']
        chart = render(curl_waterfall.from_curl(data), 40, False)
        self.assertRegex(chart, r'TLS handshake finished: +n/a')
        self.assertRegex(chart, r'Finish sending request: +\?')
        self.assertRegex(chart, r'(?m)^Server +[▌▐█]+ +35 ms$')
        data.update(num_connects=0, time_namelookup=0, time_connect=0)
        chart = render(curl_waterfall.from_curl(data), 40, False)
        self.assertRegex(chart, r'TCP handshake finished: +n/a')
        self.assertNotIn('RTT', chart)
        self.assertNotRegex(chart, r'(?m)^Server\s')

    def test_tls_without_connect(self):
        entry = copy.deepcopy(ENTRY)
        entry['timings'].update(connect=-1, send=-5)
        model = har.from_har(entry)
        self.assertIsNone(model['rtt'])
        self.assertEqual(model['durations']['TLS'], 0.03)
        _, start, end = next(stage for stage in model['setup'] if stage[0] == 'TLS')
        self.assertAlmostEqual(start, model['pre'] - 0.03)
        self.assertEqual(end, model['pre'])
        self.assertEqual(model['tls'], model['pre'])
        self.assertRegex(render(model, 40, False), r'TLS +[▌▐█]+ +30 ms')

    def test_tls_position_unknown_with_two_missing_durations(self):
        entry = copy.deepcopy(ENTRY)
        entry['timings'].update(dns=None, connect=-1, send=None)
        model = har.from_har(entry)
        self.assertIsNone(model['pre'])
        self.assertIn(('TLS', None, None), model['setup'])
        self.assertRegex(render(model, 40, False), r'TLS +position \? +30 ms')

    def test_single_missing_duration_is_inferred_from_neighbours(self):
        for key, label in [('blocked', 'Blocked'), ('dns', 'DNS'), ('connect', 'Connect'),
                           ('send', 'Send'), ('wait', 'Wait'), ('receive', 'Receive')]:
            with self.subTest(key=key):
                entry = copy.deepcopy(ENTRY)
                del entry['timings'][key]
                model = har.from_har(entry)
                self.assertAlmostEqual(model['durations'][label], ENTRY['timings'][key] / 1000)
                self.assertAlmostEqual(model['pre'], 0.06)
                self.assertAlmostEqual(model['sent'], 0.065)
                self.assertAlmostEqual(model['first'], 0.115)
                self.assertNotIn('position ?', render(model, 40, False))

    def test_dns_position_ambiguous_between_two_omitted_optional_phases(self):
        entry = copy.deepcopy(ENTRY)
        del entry['timings']['blocked']
        del entry['timings']['connect']
        model = har.from_har(entry)
        self.assertEqual(model['durations']['DNS'], 0.01)
        self.assertIn(('DNS', None, None), model['setup'])
        _, tls_start, tls_end = next(stage for stage in model['setup'] if stage[0] == 'TLS')
        self.assertAlmostEqual(tls_start, 0.03)
        self.assertAlmostEqual(tls_end, 0.06)
        self.assertRegex(render(model, 40, False), r'DNS +position \? +10 ms')

    def test_unknown_tcp_tls_split_is_not_guessed(self):
        entry = copy.deepcopy(ENTRY)
        del entry['timings']['ssl']
        model = har.from_har(entry)
        self.assertEqual(model['durations']['Connect'], 0.05)
        self.assertIsNone(model['durations']['TCP'])
        self.assertIsNone(model['durations']['TLS'])
        self.assertIsNone(model['rtt'])

    def test_mismatched_total_keeps_recorded_durations(self):
        entry = copy.deepcopy(ENTRY)
        entry['time'] = 150
        model = har.from_har(entry)
        self.assertEqual(model['total'], 0.15)
        self.assertAlmostEqual(model['first'], 0.135)
        self.assertAlmostEqual(model['sent'], 0.085)
        self.assertAlmostEqual(model['pre'], 0.08)
        self.assertNotIn('do not match entry.time', render(model, 40, False))


class Options(unittest.TestCase):
    def setUp(self):
        self.schema = curl_waterfall.option_schema(HELP)

    def test_values_are_never_wrapper_flags(self):
        for flag in ('--wf', '--waterfall'):
            for args in (['-d', flag, 'url'], ['-H', flag, 'url'], ['--', flag]):
                self.assertFalse(curl_waterfall.parse(args, self.schema)[0])

    def test_bundles_values_width_and_url(self):
        active, width, forwarded, options, urls, runs, percentile = curl_waterfall.parse(
            ['-sSHX: --wf', '--wf', '--width=24', '-d', '--wf', '--url=url'], self.schema)
        self.assertTrue(active)
        self.assertEqual(width, 24)
        self.assertEqual(urls, ['url'])
        self.assertIn(('--header', 'X: --wf'), options)
        self.assertIn(('--data', '--wf'), options)
        curl_waterfall.validate(options, urls)

    def test_conflicts(self):
        for args in (['-sSL', 'url'], ['-w%{json}', 'url'], ['-Kfile', 'url'],
                     ['-o-', 'url'], ['url', 'other'], ['--retry=2', 'url']):
            with self.subTest(args=args), self.assertRaises(ValueError):
                _, _, _, options, urls, _, _ = curl_waterfall.parse(['--wf', *args], self.schema)
                curl_waterfall.validate(options, urls)


class RepeatedRuns(unittest.TestCase):
    def test_run_option_and_boundaries(self):
        schema = curl_waterfall.option_schema(HELP)
        for args in (['--runs', '5'], ['--runs=5']):
            parsed = curl_waterfall.parse(['--wf', *args, 'url'], schema)
            self.assertEqual(parsed[-2], 5)
            self.assertEqual(parsed[2], ['--url', 'url'])
        parsed = curl_waterfall.parse(['--wf', '-d', '--runs', 'url'], schema)
        self.assertEqual(parsed[-2], 1)
        self.assertIn(('--data', '--runs'), parsed[3])
        for args in (['--runs'], ['--runs=0'], ['--runs=-1'], ['--runs=x']):
            with self.subTest(args=args), self.assertRaises(ValueError):
                curl_waterfall.parse(['--wf', *args], schema)

    def test_percentile_defaults_and_curl_boundaries(self):
        schema = curl_waterfall.option_schema(HELP)
        for args, expected in (([], (1, None)), (['-p90'], (10, 90)),
                               (['--runs', '20'], (20, 50)),
                               (['-p90', '--runs=20'], (20, 90)),
                               (['--runs=20', '-p90'], (20, 90)),
                               (['-p0'], (10, 0)), (['-p100'], (10, 100)),
                               (['-p99.5', '--runs=1'], (1, 99.5))):
            with self.subTest(args=args):
                parsed = curl_waterfall.parse(['--wf', *args, 'url'], schema)
                self.assertEqual(parsed[-2:], expected)
                self.assertEqual(parsed[2], ['--url', 'url'])
        for value in ('-p101', '-p-1', '-p1e999', '-p90x'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                curl_waterfall.parse(['--wf', value, 'url'], schema)
        parsed = curl_waterfall.parse(['--wf', '-p', '-d', '-p90', 'url'], schema)
        self.assertEqual(parsed[-2:], (1, None))
        self.assertIn(('--proxytunnel', None), parsed[3])
        self.assertIn(('--data', '-p90'), parsed[3])
        parsed = curl_waterfall.parse(['--wf', '--', '-p90'], schema)
        self.assertEqual(parsed[4], ['-p90'])
        self.assertEqual(parsed[-2:], (1, None))

    def test_percentile_interpolation_and_endpoints(self):
        for percentile, expected in ((0, 1), (50, 2.5), (90, 3.7), (100, 4)):
            self.assertAlmostEqual(curl_waterfall.percentile_value([4, 1, 3, 2], percentile), expected)
        self.assertEqual(curl_waterfall.percentile_value([7], 90), 7)
        samples = [curl_waterfall.from_curl(dict(CURL, time_total=value))
                   for value in range(1, 21)]
        self.assertAlmostEqual(curl_waterfall.percentile_model(samples, 90)['total'], 18.1)

    def test_median_milestones_and_even_sample_count(self):
        samples = [curl_waterfall.from_curl({
            **CURL, **{key: value * factor for key, value in CURL.items()
                       if key.startswith('time_')}}) for factor in (1, 100, 3)]
        model = curl_waterfall.percentile_model(samples, 50)
        self.assertAlmostEqual(model['total'], 0.39)
        self.assertAlmostEqual(model['first'], 0.345)
        self.assertAlmostEqual(model['setup'][2][2], 0.18)
        self.assertAlmostEqual(curl_waterfall.percentile_model(samples[:2], 50)['total'], 6.565)

    def test_updates_after_each_run_and_stops_on_failure(self):
        help_result = subprocess.CompletedProcess([], 0, HELP)
        good = subprocess.CompletedProcess([], 0, json.dumps(CURL), '')
        bad = subprocess.CompletedProcess([], 28, '', 'request timed out\n')
        for results, status, count in (([good, good, good], 0, 3), ([good, bad], 28, 1)):
            with self.subTest(status=status), patch.object(curl_waterfall.subprocess, 'run',
                    side_effect=[help_result, *results]) as run, \
                    patch('sys.stdout', new_callable=io.StringIO) as output, \
                    patch('sys.stderr', new_callable=io.StringIO) as errors:
                self.assertEqual(curl_waterfall.main(['--wf', '--runs=3', 'url']), status)
                self.assertEqual(run.call_count, len(results) + 1)
                self.assertEqual(output.getvalue().count('P50 of '), count)
                self.assertIn(f'P50 of {count}/3 runs', output.getvalue())
                self.assertNotIn('\033', output.getvalue())
                if status:
                    self.assertIn('request timed out', errors.getvalue())

    def test_terminal_replaces_chart_and_handles_wrapping(self):
        output = io.StringIO()
        with patch('sys.stdout', output), patch.object(output, 'isatty', return_value=True), \
                patch.dict(os.environ, {'TERM': 'xterm'}), \
                patch.object(curl_waterfall.shutil, 'get_terminal_size',
                             return_value=os.terminal_size((20, 24))):
            display = curl_waterfall.LiveChart()
            display.show('x' * 21 + '\nlast line')
            display.show('updated')
        self.assertIn('\033[3A\r\033[Jupdated', output.getvalue())


class Commands(unittest.TestCase):
    def test_har_launcher_selection_stdin_and_errors(self):
        archive = json.dumps(dict(log=dict(entries=[ENTRY, ENTRY])))
        result = subprocess.run([str(ROOT / '.local/bin/har'), '-', '--entry', '2'],
                                input=archive, text=True, capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('[2] GET', result.stdout)
        self.assertNotIn('[1] GET', result.stdout)
        result = subprocess.run([str(ROOT / '.local/bin/har'), '-'], input='{}',
                                text=True, capture_output=True)
        self.assertEqual(result.returncode, 1)
        self.assertNotIn('Traceback', result.stderr)

    def test_shell_wrapper_and_curl_invocation(self):
        with tempfile.TemporaryDirectory() as directory:
            fake = Path(directory) / 'curl'
            fake.write_text('#!' + sys.executable + '\n'
                            'import json, os, sys\n'
                            f'HELP = {HELP!r}\nDATA = {CURL!r}\n'
                            'if sys.argv[1:] == ["-q", "--help", "all"]:\n'
                            '    print(HELP)\n'
                            'elif "--write-out" in sys.argv:\n'
                            '    open(os.environ["ARGUMENTS"], "w").write(json.dumps(sys.argv[1:]))\n'
                            '    print(json.dumps(DATA))\n'
                            '    sys.exit(int(os.environ.get("CURL_STATUS", "0")))\n'
                            'else:\n'
                            '    print(json.dumps(sys.argv[1:]))\n')
            fake.chmod(0o755)
            env = {**os.environ, 'PATH': directory + os.pathsep + os.environ['PATH'],
                   'ARGUMENTS': str(Path(directory) / 'args')}
            command = ['zsh', '-fc', 'source "$1"; shift; curl "$@"', 'test', str(ROOT / '.zsh/curl.zsh')]
            for args in (['-d', '--wf', 'url'], ['--', '--wf'], ['--version'],
                         ['-d', '--waterfall', 'url'], ['--', '--waterfall']):
                result = subprocess.run([*command, *args], env=env, text=True, capture_output=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout), args)
            for flag in ('--wf', '--waterfall'):
                result = subprocess.run([*command, flag, '-H', 'X: test', '-d', flag,
                                         '-o', 'body.txt', 'https://example.test/'],
                                        env=env, text=True, capture_output=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn('TTFB', result.stdout)
                arguments = json.loads(Path(env['ARGUMENTS']).read_text())
                self.assertIn('X: test', arguments)
                self.assertEqual(arguments[arguments.index('-d') + 1], flag)
                self.assertEqual(arguments.count(flag), 1)
                self.assertNotIn('--output', arguments)
            env['CURL_STATUS'] = '28'
            result = subprocess.run([*command, '--wf', 'url'], env=env, capture_output=True)
            self.assertEqual(result.returncode, 28)
            self.assertEqual(result.stdout, b'')


if __name__ == '__main__':
    unittest.main()
