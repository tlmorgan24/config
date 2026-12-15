#!/usr/bin/env python3
"""Expand known shell commands without evaluating shell words or changing unrelated source."""
from dataclasses import dataclass, replace
from pathlib import Path
import importlib.util
import re
import json
import os
import shlex
import subprocess
import sys

HERE = Path(__file__).resolve().parent
OPS = re.compile(r'(?:[0-9]+)?(?:&>>|&>|<<<|<<-|<<|>>|<>|<&|>&|>\||[<>])|;;&|;;|;&|&&|\|\||\|&|[|;&()]')
IDENT = re.compile(r'[A-Za-z_][A-Za-z_0-9]*=')


@dataclass
class Token:
    text: str
    kind: str = 'word'
    blocked: frozenset = frozenset()
    force_alias: bool = False


def closing(text, start, opener='(', closer=')'):
    """Find the end of a shell substitution, respecting strings and nested substitutions."""
    depth, quote, i = 1, '', start + 1
    while i < len(text):
        c = text[i]
        if c == '\\' and quote != "'":
            i += 2
            continue
        if quote:
            if c == quote:
                quote = ''
            elif quote == '"' and text.startswith('$(', i):
                i = closing(text, i + 1)
                continue
        elif c in "'\"`":
            quote = c
        elif c == opener:
            depth += 1
        elif c == closer:
            depth -= 1
            if not depth:
                return i + 1
        i += 1
    return len(text)


def literal(word):
    quote, output, i = '', [], 0
    while i < len(word):
        c = word[i]
        if quote == "'":
            if c == quote: quote = ''
            else: output.append(c)
        elif c == '\\':
            if i + 1 >= len(word): return None
            following = word[i + 1]
            if quote == '"' and following not in '$`"\\\n': output.extend((c, following))
            elif following != '\n': output.append(following)
            i += 1
        elif quote:
            if c == quote: quote = ''
            elif c in '$`': return None
            else: output.append(c)
        elif c in "'\"": quote = c
        elif c in '$`*?[]{}' or (c == '~' and i == 0): return None
        else: output.append(c)
        i += 1
    return ''.join(output) if not quote else None


def lex(text):
    tokens, docs, want_doc, i = [], [], None, 0
    while i < len(text):
        start = i
        c = text[i]
        if text.startswith('\\\n', i):
            tokens.append(Token(text[i:i + 2], 'space'))
            i += 2
            continue
        if text.startswith('((', i):
            i = closing(text, i)
            tokens.append(Token(text[start:i], 'compound'))
            continue
        if text.startswith('[[', i) and (i + 2 == len(text) or text[i + 2].isspace()):
            i += 2
            quote = ''
            while i < len(text):
                if text[i] == '\\': i += 2; continue
                if text.startswith('$(', i): i = closing(text, i + 1); continue
                if quote:
                    if text[i] == quote: quote = ''
                elif text[i] in "'\"": quote = text[i]
                elif text.startswith(']]', i): i += 2; break
                i += 1
            tokens.append(Token(text[start:i], 'compound'))
            continue
        if c in '{}' and (i + 1 == len(text) or text[i + 1].isspace() or text[i + 1] in ';()'):
            tokens.append(Token(c, 'op')); i += 1; continue
        if c in ' \t\r':
            while i < len(text) and text[i] in ' \t\r':
                i += 1
            tokens.append(Token(text[start:i], 'space'))
            continue
        if c == '\n':
            tokens.append(Token('\n', 'op'))
            i += 1
            for delimiter, tabs, expand in docs:
                start = i
                if delimiter is None:
                    i = len(text)
                while i < len(text):
                    end = text.find('\n', i)
                    if end < 0:
                        end = len(text)
                    line = text[i:end].lstrip('\t') if tabs else text[i:end]
                    i = min(end + 1, len(text))
                    if line == delimiter:
                        break
                tokens.append(Token(text[start:i], 'heredoc_expanded' if expand else 'heredoc'))
            docs = []
            continue
        if c == '#':
            i = text.find('\n', i)
            if i < 0:
                i = len(text)
            tokens.append(Token(text[start:i], 'comment'))
            continue
        op = OPS.match(text, i)
        if op and not text.startswith(('<(', '>('), i):
            value = op.group()
            tokens.append(Token(value, 'op'))
            i = op.end()
            if value in ('<<', '<<-'):
                want_doc = value
            continue
        quote = ''
        while i < len(text):
            c = text[i]
            if c == '\\' and quote != "'":
                i += 2
                continue
            if quote == "'":
                if c == quote:
                    quote = ''
                i += 1
                continue
            if text.startswith('${', i):
                i = closing(text, i + 1, '{', '}')
                continue
            if text.startswith('$(', i) or (not quote and text.startswith(('<(', '>('), i)):
                i = closing(text, i + 1)
                continue
            if c == '`':
                i += 1
                while i < len(text):
                    if text[i] == '\\':
                        i += 2
                    elif text[i] == '`':
                        i += 1
                        break
                    else:
                        i += 1
                continue
            if quote:
                if c == quote:
                    quote = ''
            elif c in "'\"":
                quote = c
            elif c.isspace() or OPS.match(text, i):
                break
            i += 1
        # Malformed input is left for zsh -n, rather than hanging the tokenizer.
        if i == start:
            i += 1
        token = Token(text[start:i])
        tokens.append(token)
        if want_doc:
            try:
                delimiter = shlex.split(token.text)[0]
                if token.text.startswith("$'"):
                    delimiter = token.text[2:-1] if '\\' not in token.text else None
            except (ValueError, IndexError):
                delimiter = None
            docs.append((delimiter, want_doc == '<<-', token.text == delimiter))
            want_doc = None
    return tokens


def redirection(token):
    return token.kind == 'op' and bool(re.match(r'^(?:[0-9]+)?[<>]|^&>', token.text))


def positions(tokens):
    """Find simple-command starts; leave shell structure and redirections in place."""
    command, redirect, header, pattern = True, False, None, False
    for i, token in enumerate(tokens):
        if token.kind in ('space', 'comment', 'heredoc', 'heredoc_expanded'):
            continue
        text = token.text
        if redirection(token):
            redirect = True
            continue
        if redirect:
            redirect = False
            continue
        if token.kind == 'op':
            if text in (';;', ';&', ';;&'):
                pattern, command = True, False
            elif text == ')':
                command, pattern = pattern, False
            elif text in ('|', '|&', '&&', '||', ';', '\n', '&', '(', '{'):
                command = not pattern and header is None
            continue
        if header:
            if text == 'do' and header == 'for':
                command, header = True, None
            elif text == 'in' and header == 'case':
                pattern, command, header = True, False, None
            continue
        if pattern:
            if text == 'esac':
                pattern, command = False, False
            continue
        if command and text in ('if', 'then', 'elif', 'else', 'while', 'until', 'do', '!', 'time'):
            continue
        if command and text in ('for', 'select', 'case'):
            header, command = ('case' if text == 'case' else 'for'), False
            continue
        if text in ('fi', 'done', 'esac'):
            command = False
            continue
        if command and IDENT.match(text):
            continue
        # A function declaration's name isn't a command invocation.
        following = next((t for t in tokens[i + 1:] if t.kind != 'space'), None)
        if command and following and following.text == '(':
            command = False
            continue
        if command:
            yield i
        command = False


def perl_string(text):
    """A noninterpolating Perl literal: generated shell syntax must not become Perl interpolation."""
    return "'" + text.replace('\\', '\\\\').replace("'", "\\'") + "'"


def perl_template(raw, delimiter):
    """Separate shell text from Perl interpolation before recursively converting shell commands.

    Interpolation stays as Perl qq expressions. Shell-shaped placeholders prevent the shell
    converter from mistaking a runtime word for a known helper argument or command name.
    """
    output, variables, i = [], {}, 0
    paired = {'(': ')', '{': '}', '[': ']', '<': '>'}
    special = {'n': '\n', 'r': '\r', 't': '\t', 'f': '\f', 'b': '\b', 'a': '\a', 'e': '\x1b'}
    interpolating = delimiter != "'"
    while i < len(raw):
        c = raw[i]
        if c == '\\':
            if i + 1 >= len(raw): raise ValueError('unfinished Perl escape')
            following = raw[i + 1]
            if not interpolating:
                output.append(following if following in "\\'" else '\\' + following)
                i += 2; continue
            if following in 'QELlUuFN':
                raise ValueError('Perl case/quoting or named-character escape needs runtime handling')
            if following in special:
                output.append(special[following]); i += 2; continue
            if following == 'c' and i + 2 < len(raw):
                output.append(chr(ord(raw[i + 2].upper()) ^ 64)); i += 3; continue
            if following in 'xo' and i + 2 < len(raw) and raw[i + 2] == '{':
                end = raw.index('}', i + 3)
                output.append(chr(int(raw[i + 3:end], 16 if following == 'x' else 8)))
                i = end + 1; continue
            if following == 'x':
                match = re.match(r'[0-9a-fA-F]{1,2}', raw[i + 2:])
                if not match: raise ValueError('unsupported hexadecimal escape')
                output.append(chr(int(match[0], 16))); i += 2 + len(match[0]); continue
            if following in '01234567':
                match = re.match(r'[0-7]{1,3}', raw[i + 1:])
                output.append(chr(int(match[0], 8))); i += 1 + len(match[0]); continue
            output.append(following); i += 2; continue
        if interpolating and c in '$@':
            start = i
            i += 1
            if i >= len(raw): raise ValueError('incomplete Perl interpolation')
            if raw[i] == '{':
                i = closing(raw, i, '{', '}')
            else:
                match = re.match(r'(?:\#?[A-Za-z_]\w*(?:::\w+)*|\^[A-Za-z]|[^\w\s])', raw[i:])
                if not match: raise ValueError('unsupported Perl interpolation')
                i += len(match[0])
                while i < len(raw):
                    if raw.startswith(('->[', '->{'), i): i += 2
                    if raw[i:i + 1] not in ('[', '{'): break
                    i = closing(raw, i, raw[i], paired[raw[i]])
            fragment = raw[start:i]
            placeholder = '${__SHELLIFY_PERL_' + str(len(variables)) + '__}'
            while placeholder in raw: placeholder = placeholder.replace('__}', 'X__}')
            variables[placeholder] = 'qq{' + fragment + '}'
            output.append(placeholder)
            continue
        output.append(c); i += 1
    return ''.join(output), variables


def perl_expression(template, variables):
    if not variables: return perl_string(template)
    pattern = '(' + '|'.join(re.escape(key) for key in variables) + ')'
    return ' . '.join(variables.get(piece, perl_string(piece))
                      for piece in re.split(pattern, template) if piece) or "''"


def perl_readpipe(expression):
    # Ordinary commands keep Perl's native execution. A shell/context-dependent expression
    # uses a small Perl runner, selecting the interpreter that is executing the outer source.
    runner = (HERE / 'p-export-backticks.pl').read_text()
    return 'do { (' + runner + ')->(' + expression + ') }'


def requires_caller_shell(source):
    # Do not impose an interpreter on ordinary commands. Preserve richer shell constructs in
    # the caller's interpreter instead of assuming that /bin/sh understands them.
    visible, quote, i = [], '', 0
    while i < len(source):
        c = source[i]
        if quote == "'":
            if c == quote: quote = ''
        elif c == '\\':
            i += 1
        elif c == "'" and quote != '"':
            quote = c
        else:
            if c == '"': quote = '' if quote else '"'
            visible.append(c)
        i += 1
    shell_text = ''.join(visible)
    if re.search(r'\$\{[=(^~!+]|\$\{[^}]*\[|\$\{[^}]*:[^=+?\-]|\$\{[^}]*[/^,]|\$[A-Za-z_]\w*(?:\[|:[A-Za-z])|[<>]\(|<<<|\|&|&>|\{[^{}]*,[^{}]*\}|\b\w+=\(', shell_text):
        return True
    special = {'print', 'setopt', 'unsetopt', 'emulate', 'typeset', 'declare', 'shopt',
               'autoload', 'zmodload', 'whence', 'source', 'readarray', 'mapfile', 'let'}
    tokens = lex(source)
    return (any(token.kind == 'compound' for token in tokens)
            or any(literal(tokens[i].text) in special for i in positions(tokens))
            or any(tokens[i].text.startswith('=') for i in positions(tokens))
            or bool(re.search(r'[\w*?+\]@^!~.}]\(', shell_text)))



class Translator:
    def __init__(self, records):
        self.aliases, self.globals, self.suffixes, self.functions = {}, {}, {}, {}
        self.runtime_p = self.runtime_shuffle = self.original = ''
        self.field_wrappers = set()
        self.search_wrappers = set()
        self.search_engines = {}
        self.field_extract = ''
        self.field_engine = None
        self.native_calls = {}
        self.declared_names = set()
        for kind, name, value in records:
            if kind == 'A': self.aliases[name] = value
            elif kind == 'G': self.globals[name] = value
            elif kind == 'L': self.suffixes[name] = value
            elif kind == 'F': self.functions[name] = value
            elif kind == 'P': self.runtime_p = value
            elif kind == 'H': self.runtime_shuffle = value
            elif kind == 'S': self.original = value
            elif kind == 'K': self.field_extract = value
            elif kind == 'W':
                self.field_wrappers.add(name)
            elif kind == 'R':
                self.search_wrappers.add(name)
        self.needed, self.context_sources = set(), []
        self.compiled = {}
        self.emits_context = False
        self.context_required = bool(re.search(r'\balias\b|\b\w+\s*\(\s*\)\s*\{', self.original))

    def expand_aliases(self, tokens):
        while True:
            starts = set(positions(tokens))
            for i, token in enumerate(tokens):
                if token.kind != 'word':
                    continue
                name = token.text
                body = self.globals.get(name)
                if body is None and (i in starts or token.force_alias):
                    body = self.aliases.get(name)
                if body is None and i in starts and '.' in name:
                    suffix = name.rsplit('.', 1)[-1]
                    if suffix in self.suffixes:
                        body = self.suffixes[suffix] + ' ' + name
                        name = '.' + suffix
                if body is None or name in token.blocked:
                    continue
                expanded = [replace(t, blocked=t.blocked | token.blocked | {name}) for t in lex(body)]
                if body and body[-1].isspace():
                    for following in tokens[i + 1:]:
                        if following.kind != 'space':
                            following.force_alias = True
                            break
                tokens[i:i + 1] = expanded
                break
            else:
                return tokens

    def substitutions(self, text, heredoc=False):
        output, quote, i = [], ('heredoc' if heredoc else ''), 0
        while i < len(text):
            c = text[i]
            if c == '\\' and quote != "'":
                output.append(text[i:i + 2]); i += 2; continue
            if quote == "'":
                output.append(c)
                if c == quote: quote = ''
                i += 1; continue
            if text.startswith('$(', i) or (not quote and text.startswith(('<(', '>('), i)):
                end = closing(text, i + 1)
                if text.startswith('$((', i):
                    output.append('$((' + self.substitutions(text[i + 3:end - 2]) + '))')
                else:
                    output.append(text[i:i + 2] + self.transform(text[i + 2:end - 1]) + ')')
                i = end; continue
            if c == '`':
                end = i + 1
                while end < len(text):
                    if text[end] == '\\': end += 2
                    elif text[end] == '`': break
                    else: end += 1
                inner = text[i + 1:end]
                # Legacy backticks have their own escape rules. Keep escaped bodies as fallback.
                if '\\' not in inner:
                    output.append('`' + self.transform(inner) + '`')
                else:
                    output.append(text[i:end + 1])
                    self.context_sources.append(inner)
                i = end + 1; continue
            if not heredoc and c in "'\"":
                if not quote: quote = c
                elif quote == c: quote = ''
            output.append(c); i += 1
        return ''.join(output)

    @staticmethod
    def arguments(tokens, start):
        args, redirect = [], False
        for i in range(start + 1, len(tokens)):
            token = tokens[i]
            if token.kind in ('space', 'comment'): continue
            if redirection(token): redirect = True; continue
            if redirect: redirect = False; continue
            if token.kind != 'word': break
            args.append(i)
        return args

    def perl_commands(self, code):
        if not re.search(r'`|\b(?:qx|readpipe)\b', code):
            return code, False, False
        result = subprocess.run(['perl', str(HERE / 'shellify-perl-quotes.pl')],
                                input=json.dumps(code), capture_output=True, text=True)
        if result.returncode:
            # No evaluation or rejection: unusual Perl (or a missing parser) uses the runtime
            # readpipe hook, while the surrounding p invocation can still become plain Perl.
            self.context_sources.append(code)
            self.context_required = True
            return code, True, True
        parsed = json.loads(result.stdout)
        lines = code.splitlines(keepends=True)
        offsets, offset = [], 0
        for line in lines:
            offsets.append(offset)
            offset += len(line)
        replacements = []
        runtime = parsed['runtime']
        context = bool(runtime) or self.context_required
        for quote in parsed['commands']:
            try:
                template, variables = perl_template(quote['inner'], quote['delimiter'])
                translated = self.transform(template)
                # Data interpolation doesn't require any definitions. Only a command name
                # constructed at runtime needs conservative dependency discovery.
                template_tokens = lex(template)
                translated_tokens = lex(translated)
                runtime_helper = any(literal(translated_tokens[index].text) in {'p', 'shuffle', *self.field_wrappers}
                                     for index in positions(translated_tokens))
                dynamic_command = any(any(marker in template_tokens[index].text for marker in variables)
                                      for index in positions(template_tokens))
                if dynamic_command or (variables and runtime_helper):
                    self.context_sources.append(code)
                quote_context = (bool(self.needed) or dynamic_command or self.context_required
                                 or requires_caller_shell(translated))
                expression = perl_expression(translated, variables)
                if quote_context:
                    replacement = perl_readpipe(expression)
                elif translated == template:
                    replacement = quote['content']
                else:
                    replacement = 'CORE::readpipe(' + expression + ')'
                context |= quote_context
            except (ValueError, IndexError):
                self.context_sources.append(code)
                context = True
                token = quote['content']
                if token.startswith('`'):
                    expression = 'qq' + token
                else:
                    expression = re.sub(r'^qx', 'q' if quote['delimiter'] == "'" else 'qq', token, count=1)
                replacement = perl_readpipe(expression)
            start = offsets[quote['line'] - 1] + quote['column'] - 1
            replacements.append((start, start + len(quote['content']), replacement))
        for start, end, replacement in reversed(replacements):
            code = code[:start] + replacement + code[end:]
        if runtime: self.context_sources.append(code)
        self.context_required |= context
        return code, context, bool(runtime)

    def shell_context(self, command):
        self.emits_context = True
        return ('(\n' + (HERE / 'export-shell-context.sh').read_text()
                + '  export _P_PRELUDE _P_BACKTICKS_PRELUDE _P_SEPARATOR_LIB _P_INPUT_LIB _P_OUTPUT_LIB\n'
                + '  ' + command + '\n)')

    def compile_helper(self, name, words):
        values = [None if '${__SHELLIFY_PERL_' in word else literal(word) for word in words]
        i = 0
        if name == 'p':
            while i < len(values):
                arg = values[i]
                if arg is None: return None
                if arg == '--': i += 1; break
                if not arg.startswith('-'): break
                i += 1
        else:
            valued = {'record-sep', 'out-record-sep', 'field-sep', 'out-field-sep',
                      'start', 'out-start', 'end', 'out-end', 'bounds', 'out-bounds'}
            while i < len(values):
                arg = values[i]
                if arg is None: return None
                if arg == '--': i += 1; break
                if not arg.startswith('-') or arg == '-' or re.match(r'-\d', arg): break
                i += 1
                if arg.split('=', 1)[0] in ('--sort', '--uniq'): return None
                if arg.startswith('--') and '=' not in arg and arg[2:] in valued:
                    if i >= len(values) or values[i] is None: return None
                    i += 1
        context = hook = False
        if name == 'p':
            if i >= len(values) or values[i] is None: return None
            count = i + 1
            values[i], context, hook = self.perl_commands(values[i])
        else:
            if i < len(values) and values[i] is None: return None
            # The first positional argument is always the order; no arguments means stdin.
            count = i + (i < len(values))
        key = (name, *values[:count])
        cache_key = (hook, *key)
        if cache_key not in self.compiled:
            env = dict(os.environ)
            env['_P_BACKTICKS_PRELUDE'] = ('BEGIN { *CORE::GLOBAL::readpipe = '
                                           + (HERE / 'p-export-backticks.pl').read_text() + ' }') if hook else ''
            result = subprocess.run(['zsh', '-f', str(HERE / 'shellify-compile.zsh'), *key],
                                    capture_output=True, text=True, env=env)
            if result.returncode:
                raise ValueError(result.stderr.strip() or f'cannot compile {name}')
            self.compiled[cache_key] = result.stdout.rstrip('\n')
        command = self.compiled[cache_key]
        return (self.shell_context(command) if context else command), count

    def field_tools(self):
        if self.field_engine is None:
            spec = importlib.util.spec_from_file_location('shellify_field_tools', HERE.parent / 'field-tools/field-tools.py')
            self.field_engine = importlib.util.module_from_spec(spec)
            sys.modules[spec.name] = self.field_engine
            spec.loader.exec_module(self.field_engine)
        return self.field_engine

    def compile_field_tool(self, name, words):
        values = [literal(word) for word in words]
        engine = self.field_tools()
        # An explicit `--` makes subsequent words filenames, even when they expand at runtime.
        # Elsewhere an unknown word could introduce options and needs the runtime parser.
        marker = '__shellify_operand__'
        while any(value is not None and marker in value for value in values):
            marker += '_'
        unknown = {index for index, value in enumerate(values) if value is None}
        values = [value if value is not None else marker + str(index) for index, value in enumerate(values)]
        file_start = len(words)
        try:
            for key, _, raw in engine.tokens(name, values, engine.has_fields(name, values)):
                if key == 'files':
                    file_start = len(words) - len(raw) + 1
            if any(index < file_start for index in unknown):
                return None
            opts = engine.parse(name, values)
        except engine.UsageError as error:
            if unknown:
                return None
            raise ValueError(f'{name}: {error}') from None
        if opts.fields is None and not opts.global_:
            # Keep the original operands and quoting, while bypassing any bundled wrapper.
            return self.native_call(name), 0
        reader = None
        if opts.fields is not None:
            result = subprocess.run(['zsh', '-f', str(HERE / 'shellify-compile.zsh'),
                                     'fields', name, *opts.shared, '--', opts.fields],
                                    capture_output=True, text=True)
            if result.returncode:
                raise ValueError(result.stderr.strip() or f'cannot compile {name}')
            reader = ['sh', '-c', result.stdout.rstrip('\n') + ' -- "$@"', 'field-reader']
        opts.native = []
        opts.shared = []
        files = words[file_start:]
        if files:
            del opts.files[-len(files):]
        command = self.native_call('python3') + ' -c ' + shlex.quote(engine.export_program(opts, reader))
        if files:
            command += ' ' + ' '.join(self.substitutions(word) for word in files)
        return command, len(words)

    def native_call(self, word):
        # Resolve after discovery so an ordinary native call stays unprefixed.
        index = len(self.native_calls)
        sources = [self.original, *self.functions.values(), *self.aliases.values()]
        marker = f'__SHELLIFY_NATIVE_{index}__'
        while marker in self.native_calls or any(marker in source for source in sources):
            index += 1
            marker = f'__SHELLIFY_NATIVE_{index}__'
        self.native_calls[marker] = word
        return marker

    def search_engine(self, name):
        if name not in self.search_engines:
            path = (HERE.parents[1] / 'rg/rg-prose.py' if name == 'rg'
                    else HERE.parents[1] / 'fd/fd-invert.py')
            spec = importlib.util.spec_from_file_location('shellify_' + name, path)
            engine = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(engine)
            self.search_engines[name] = engine, path.read_text()
        return self.search_engines[name]

    def compile_search_tool(self, name, words):
        values = [literal(word) for word in words]
        if any(value is None for value in values):
            return None
        if name == 'rg' and '--prose' not in values:
            return self.native_call(name), 0
        if name == 'fd' and not any(value == '--invert-match' or (
                value.startswith('-') and not value.startswith('--') and 'v' in value)
                for value in values):
            return self.native_call(name), 0
        engine, program = self.search_engine(name)
        try:
            if name == 'rg':
                prose, fixed, options, patterns, operands = engine.parse(values)
                if not prose:
                    return self.native_call(name), 0
                if all(kind == 'regexp' for kind, _ in patterns):
                    for _, pattern in patterns:
                        options.extend(('-e', engine.expand(pattern, fixed)))
                    options.extend(('--no-fixed-strings', '--multiline', '--', *operands))
                    return self.native_call(name) + ' ' + shlex.join(options), len(words)
            else:
                options, _ = engine.parse(values)
                if not any(option == 'invert-match' for option, _ in options):
                    return self.native_call(name), 0
        except ValueError as error:
            raise ValueError(f'{name}: {error}') from None
        # Pattern files and inverse path sets require runtime data. Embed the existing
        # implementation so exports use native rg/fd without configuration files.
        return self.native_call('python3') + ' -c ' + shlex.quote(program), 0

    def remove_command_prefixes(self, tokens):
        for index in list(positions(tokens)):
            if literal(tokens[index].text) != 'command':
                continue
            args = self.arguments(tokens, index)
            discarded = []
            if args and literal(tokens[args[0]].text) == '--':
                discarded.append(args[0])
                args = args[1:]
            if args and literal(tokens[args[0]].text) in ('-v', '-V', '-p'):
                # These are lookup/default-path operations, rather than redundant prefixes.
                continue
            if not args:
                tokens[index] = Token(':', 'compiled')
            else:
                target = args[0]
                tokens[index] = Token(self.native_call(self.substitutions(tokens[target].text)), 'compiled')
                discarded.append(target)
            for item in discarded:
                tokens[item].text = ''
                if tokens[item - 1].kind == 'space':
                    tokens[item - 1].text = ''
        return tokens

    def transform(self, source):
        self.declared_names.update(re.findall(r'\b([A-Za-z_][\w-]*)\s*\(\s*\)', source))
        self.declared_names.update(re.findall(r'\bfunction\s+([A-Za-z_][\w-]*)', source))
        tokens = self.remove_command_prefixes(self.expand_aliases(self.remove_command_prefixes(lex(source))))
        starts = list(positions(tokens))
        # A script may replace a wrapper itself; leave those calls to shell name resolution.
        shadowed = {name for name in self.field_wrappers | self.search_wrappers if re.search(
            r'(?<![\w./-])(?:function\s+' + re.escape(name) + r'\b|'
            + re.escape(name) + r'\s*\(\s*\))', source)}
        for index in starts:
            name = literal(tokens[index].text)
            if name == 'alias':
                for j in self.arguments(tokens, index):
                    definition = literal(tokens[j].text)
                    if definition is not None and '=' in definition:
                        alias, body = definition.split('=', 1)
                        self.declared_names.add(alias)
                        tokens[j] = Token(shlex.quote(alias + '=' + self.transform(body)), 'compiled')
            if name in ('p', 'shuffle') or (name in self.field_wrappers | self.search_wrappers and name not in shadowed):
                args = self.arguments(tokens, index)
                words = [tokens[j].text for j in args]
                if name in self.search_wrappers:
                    result = self.compile_search_tool(name, words)
                elif name in self.field_wrappers:
                    result = self.compile_field_tool(name, words)
                else:
                    result = self.compile_helper(name, words)
                if result:
                    command, count = result
                    tokens[index] = Token(command, 'compiled')
                    for j in args[:count]:
                        tokens[j].text = ''
                        if j and tokens[j - 1].kind == 'space': tokens[j - 1].text = ''
                    continue
            if name in self.functions or name in ('p', 'shuffle'):
                self.needed.add(name)
        argument_positions = {j for start in starts for j in self.arguments(tokens, start)}
        for i, token in enumerate(tokens):
            if token.kind in ('word', 'compound', 'heredoc_expanded'):
                token.text = self.substitutions(token.text, token.kind == 'heredoc_expanded')
            # Unusual shell grammar can keep a call from being statically recognized. Supply
            # the known helper as a fallback, rather than rejecting the surrounding syntax.
            if token.kind == 'word' and i not in argument_positions and token.text in ('p', 'shuffle'):
                self.needed.add(token.text)
        return ''.join(t.text for t in tokens)

    def script(self):
        main = self.transform(self.original)
        definitions, aliases, included = [], {}, set()
        while True:
            # Only runtime shell contexts need conservative discovery inside Perl strings.
            for source in self.context_sources:
                for name, body in self.aliases.items():
                    if re.search(r'(?<![\w./-])' + re.escape(name) + r'(?![\w-])', source):
                        if name not in aliases:
                            aliases[name] = body
                            self.context_sources.append(body)
                for name in self.functions:
                    if re.search(r'(?<![\w./-])' + re.escape(name) + r'(?![\w-])', source):
                        self.needed.add(name)
            pending = self.needed - included
            if not pending: break
            for name in sorted(pending):
                included.add(name)
                if name in ('p', 'shuffle'): continue
                if name in self.field_wrappers:
                    body = self.functions[name].replace(
                        'command python3 "$_FIELD_TOOLS_DIR/field-tools.py"', '_shellify_field_tool')
                    definitions.append(f'{name}() {{\n{self.transform(body)}\n}}\n')
                    continue
                if name in self.search_wrappers:
                    _, program = self.search_engine(name)
                    path = ('"$_RG_PROSE_DIR/rg-prose.py"' if name == 'rg'
                            else '"$HOME/.zsh/fd/fd-invert.py"')
                    body = self.functions[name].replace(path, '-c ' + shlex.quote(program))
                    definitions.append(f'{name}() {{\n{self.transform(body)}\n}}\n')
                    continue
                body = self.transform(self.functions[name])
                definitions.append(f'{name}() {{\n{body}\n}}\n')
        if included & self.field_wrappers or 'shuffle' in included:
            extractor = (self.runtime_p + self.runtime_shuffle + '\n' + self.field_extract).replace(
                'command python3 "$_SHUFFLE_ENGINE"', 'python3 "$_SHUFFLE_ENGINE"')
            engine = self.field_tools().export_runtime(['zsh', '-f', '-c', extractor, 'field-tools'])
            definitions.insert(0, '_shellify_field_tool() { ' + self.native_call('python3')
                               + ' -c ' + shlex.quote(engine) + ' "$@"; }\n')
        parts = []
        if main.startswith('#!'):
            header, _, main = main.partition('\n')
            parts.append(header)
        if included & {'p', 'shuffle'}: parts.append(self.runtime_p)
        if 'shuffle' in included:
            parts.append(self.runtime_shuffle.replace(
                'command python3 "$_SHUFFLE_ENGINE"', '_shellify_field_tool'))
        parts.extend(definitions)
        if self.emits_context or included & {'p', 'shuffle'}:
            static_context = '\n'.join(definitions) + '\n'.join(
                'alias ' + shlex.quote(name + '=' + body) for name, body in sorted(aliases.items()))
            if static_context:
                parts.append('_SHELLIFY_STATIC_CONTEXT=' + shlex.quote(static_context))
        if aliases:
            parts.extend('alias ' + shlex.quote(name + '=' + body) + '\n' for name, body in sorted(aliases.items()))
        parts.append(main)
        script = '\n\n'.join(part.rstrip('\n') for part in parts if part) + '\n'
        for marker, word in self.native_calls.items():
            prefix = 'env ' if literal(word) in included | aliases.keys() | self.declared_names else ''
            script = script.replace(marker, prefix + word)
        return script


def main():
    fields = sys.stdin.buffer.read().decode().split('\0')
    if fields[-1] == '': fields.pop()
    records = list(zip(fields[::3], fields[1::3], fields[2::3]))
    try:
        sys.stdout.write(Translator(records).script())
    except ValueError as error:
        print(f'shellify: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
