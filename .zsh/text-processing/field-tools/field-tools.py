#!/usr/bin/env python3
"""Native sort/uniq delegation with shuffle-compatible comparison keys."""
from __future__ import annotations

from dataclasses import dataclass, field
from contextlib import ExitStack, closing, nullcontext
import ast
import ctypes
import itertools
import json
import locale
import os
from pathlib import Path
import shutil
import shlex
import signal
import sqlite3
import struct
import subprocess
import sys
import tempfile


HERE = Path(__file__).resolve().parent
EXTRACT_COMMAND = ["zsh", "-f", str(HERE / "extract.zsh")]
SHARED_VALUES = {"R": "record-sep", "F": "field-sep", "A": "start",
                 "Z": "end", "B": "bounds"}
SHARED_FLAGS = {"t": "trim", "p": "print", "x": "skip", "e": "error"}
SORT_ORDER = {
    "b": "ignore-leading-blanks", "d": "dictionary-order", "f": "ignore-case",
    "g": "general-numeric-sort", "h": "human-numeric-sort", "i": "ignore-nonprinting",
    "M": "month-sort", "n": "numeric-sort", "r": "reverse", "V": "version-sort",
}
SORT_MODES = {"general-numeric": "g", "human-numeric": "h", "month": "M",
              "numeric": "n", "version": "V", "random": "R"}
# Options whose next argument is an operand, even if it looks like a wrapper option.
NATIVE_VALUES = {
    "sort": {"k": "key", "S": "buffer-size", "T": "temporary-directory",
             "o": "output", "t": "field-separator"},
    "uniq": {"f": "skip-fields", "s": "skip-chars", "w": "check-chars"},
}
SORT_TUNING = {"buffer-size", "temporary-directory", "batch-size", "parallel",
               "compress-program", "random-source"}


class UsageError(Exception):
    pass


@dataclass
class Options:
    name: str
    fields: str | None = None
    global_: bool = False
    shared: list = field(default_factory=list)
    native: list = field(default_factory=list)
    files: list = field(default_factory=list)
    order: str = ""
    tuning: list = field(default_factory=list)
    stable: bool = False
    unique: bool = False
    check: str | None = None
    output: str | None = None
    count: bool = False
    repeated: bool = False
    only_unique: bool = False
    all_repeated: str | None = None
    ignore_case: bool = False
    skip_fields: int = 0
    skip_chars: int = 0
    check_chars: int | None = None


def tokens(name, args, field_mode, discovery=False):
    """Keep original tokens for delegation; short shuffle values consume the bundle's rest."""
    values = dict(NATIVE_VALUES[name])
    if field_mode:
        values.pop("t", None)
        values.update(SHARED_VALUES)
    long_values = set(values.values()) | set(NATIVE_VALUES[name].values()) | {"fields"}
    if name == "sort":
        long_values |= SORT_TUNING | {"sort", "files0-from"}
    iterator = iter(args)
    for arg in iterator:
        if arg == "--":
            yield "files", None, [arg, *iterator]
            return
        if not arg.startswith("-") or arg == "-":
            yield "file", arg, [arg]
            continue
        if arg.startswith("--"):
            key, equals, value = arg[2:].partition("=")
            raw = [arg]
            if key in long_values and not equals:
                try:
                    value = next(iterator)
                except StopIteration:
                    if not discovery and (field_mode or key == "fields"):
                        raise UsageError(f"--{key} needs an argument") from None
                    value = None
                else:
                    raw.append(value)
            yield key, value if equals or key in long_values else None, raw
            continue
        bundle = arg[1:]
        for index, key in enumerate(bundle):
            if key in values:
                value = bundle[index + 1:]
                raw = ["-" + key + value]
                if not value and not (key in SHARED_VALUES and field_mode):
                    try:
                        value = next(iterator)
                    except StopIteration:
                        if not discovery and field_mode:
                            raise UsageError(f"-{key} needs an argument") from None
                        value = None
                    else:
                        raw.append(value)
                yield values[key], value, raw
                break
            # GNU/macOS uniq's optional argument is attached, never the next operand.
            if name == "uniq" and key == "D":
                yield "all-repeated", bundle[index + 1:] or None, ["-D" + bundle[index + 1:]]
                break
            yield "global" if name == "uniq" and key == "g" else key, None, ["-" + key]


def has_fields(name, args):
    # Parse using field-mode arities, so `-t --fields=1` means trim. Native -o/-k/etc.
    # still consume their operands, and -- protects literal filenames named --fields=….
    return any(key == "fields" for key, _, _ in tokens(name, args, True, discovery=True))


def nonnegative(value, option):
    try:
        result = int(value)
    except (TypeError, ValueError):
        raise UsageError(f"{option} needs a nonnegative integer") from None
    if result < 0:
        raise UsageError(f"{option} needs a nonnegative integer")
    return result


def parse(name, args):
    field_mode = has_fields(name, args)
    opts = Options(name)
    shared_values = {**{key: key for key in SHARED_VALUES.values()},
                     **SHARED_VALUES}
    shared_flags = {**{key: key for key in SHARED_FLAGS.values()}, **SHARED_FLAGS}
    order_flags = {**{key: key for key in SORT_ORDER},
                   **{value: key for key, value in SORT_ORDER.items()}}
    parsed = list(tokens(name, args, field_mode))
    opts.global_ = name == "uniq" and any(key == "global" for key, _, _ in parsed)
    custom = field_mode or opts.global_
    if not custom:
        opts.native = list(args)
        return opts
    for key, value, raw in parsed:
        if custom and value is not None and key in (
            *SORT_ORDER, *SORT_ORDER.values(), "s", "stable", "u", "unique", "c", "C",
            "d", "repeated", "count", "i", "ignore-case", "random-sort",
        ):
            raise UsageError(f"--{key} takes no argument")
        if key == "files":
            opts.files.extend(raw[1:])
            opts.native.extend(raw)
        elif key == "file":
            opts.files.append(value)
            opts.native.extend(raw)
        elif key == "fields":
            if opts.fields is not None:
                raise UsageError("--fields may only be specified once")
            opts.fields = value
        elif key == "global" and name == "uniq":
            if value is not None:
                raise UsageError("--global takes no argument")
        elif field_mode and key in shared_values:
            opts.shared.append("--" + shared_values[key] + "=" + value)
        elif field_mode and key in shared_flags:
            if value is not None:
                raise UsageError(f"--{key} takes no argument")
            opts.shared.append("--" + shared_flags[key])
        elif name == "sort":
            if key in order_flags:
                opts.order += order_flags[key]
            elif key == "sort" and value in SORT_MODES:
                opts.order += SORT_MODES[value]
            elif key == "random-sort":
                opts.order += "R"
            elif key in ("s", "stable"):
                opts.stable = True
            elif key in ("u", "unique"):
                opts.unique = True
            elif key in ("c", "C", "check"):
                if key == "check" and value not in (None, "diagnose-first", "silent", "quiet"):
                    raise UsageError("invalid --check mode")
                opts.check = "silent" if key == "C" or value in ("silent", "quiet") else "diagnose"
            elif key == "output":
                opts.output = value
            elif key in ("z", "zero-terminated"):
                if value is not None:
                    raise UsageError("--zero-terminated takes no argument")
                opts.shared.append(r"--record-sep=\0")
            elif key in SORT_TUNING:
                opts.tuning.append("--" + key + "=" + value)
            elif key in ("key", "field-separator"):
                raise UsageError(f"{raw[0]} cannot be combined with --fields; use --fields and -F")
            else:
                raise UsageError(f"{raw[0]} is not supported with --fields")
        elif name == "uniq":
            if key in ("c", "count"):
                opts.count = True
            elif key in ("d", "repeated"):
                opts.repeated = True
            elif key in ("u", "unique"):
                opts.only_unique = True
            elif key in ("i", "ignore-case"):
                opts.ignore_case = True
            elif key == "all-repeated":
                opts.all_repeated = value or "none"
                if opts.all_repeated not in ("none", "prepend", "separate"):
                    raise UsageError("invalid --all-repeated separator")
            elif key in ("skip-fields", "skip-chars", "check-chars"):
                if field_mode:
                    raise UsageError(f"{raw[0]} cannot be combined with --fields")
                setattr(opts, key.replace("-", "_"), nonnegative(value, raw[0]))
            else:
                raise UsageError(f"{raw[0]} is not supported in wrapper mode")
    if opts.count and opts.all_repeated is not None:
        raise UsageError("--count and --all-repeated cannot be combined")
    if opts.global_ and opts.all_repeated in ("prepend", "separate"):
        raise UsageError("--global cannot be combined with --all-repeated=prepend or separate")
    if name == "uniq" and custom and len(opts.files) > 2:
        raise UsageError("expected at most an input file and an output file")
    return opts


@dataclass
class Record:
    keys: tuple | None
    body: bytes
    sep: bytes
    # Combined shuffle carries the rendered body/separator followed by uniq keys.
    payload: tuple = ()


def extract(opts):
    files = opts.files if opts.name == "sort" else opts.files[:1]
    command = [*EXTRACT_COMMAND, opts.name, *opts.shared,
               "--", opts.fields, *files]
    return extracted_records(command)


def extracted_records(command):
    process = subprocess.Popen(command, stdout=subprocess.PIPE, start_new_session=True)
    try:
        for line in process.stdout:
            yield decode_record(line)
        status = process.wait()
        if status:
            raise SystemExit(status)
    finally:
        process.stdout.close()
        if process.poll() is None:
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            process.wait()


def whole_records(opts):
    path = opts.files[0] if opts.files else "-"
    source = open(path, "rb") if path != "-" else None
    with (source if source is not None else nullcontext(sys.stdin.buffer)) as stream:
        for line in stream:
            body = line[:-1] if line.endswith(b"\n") else line
            yield Record((body,), body, b"\n" if line.endswith(b"\n") else b"")


def encode_record(record):
    return json.dumps([None if record.keys is None else [key.hex() for key in record.keys],
                       record.body.hex(), record.sep.hex(),
                       [part.hex() for part in record.payload]]).encode("ascii") + b"\n"


def decode_record(line):
    keys, body, sep, *extra = json.loads(line)
    return Record(None if keys is None else tuple(bytes.fromhex(key) for key in keys),
                  bytes.fromhex(body), bytes.fromhex(sep),
                  tuple(bytes.fromhex(part) for part in extra[0]) if extra else ())


class RecordStore:
    """Disk-backed records and a fixed-width offset index; RAM is bounded by record size."""

    def __init__(self, directory):
        self.directory = directory
        self.count = 0

    def __enter__(self):
        with ExitStack() as stack:
            self.data = stack.enter_context(tempfile.TemporaryFile(dir=self.directory))
            self.offsets = stack.enter_context(tempfile.TemporaryFile(dir=self.directory))
            self.stack = stack.pop_all()
        return self

    def __exit__(self, *exc):
        return self.stack.__exit__(*exc)

    def append(self, record):
        self.data.seek(0, os.SEEK_END)
        self.offsets.seek(0, os.SEEK_END)
        self.offsets.write(struct.pack("<Q", self.data.tell()))
        self.data.write(encode_record(record))
        index = self.count
        self.count += 1
        return index

    def get(self, index):
        self.offsets.seek(index * 8)
        offset, = struct.unpack("<Q", self.offsets.read(8))
        self.data.seek(offset)
        return decode_record(self.data.readline())

    def __iter__(self):
        # get() may also be called while this iterator is active.
        for index in range(self.count):
            yield self.get(index)


def delimited_rows(stream, terminator):
    buffer = bytearray()
    searched = 0
    while chunk := stream.read(65536):
        buffer.extend(chunk)
        start = 0
        while (end := buffer.find(terminator, searched)) >= 0:
            yield bytes(buffer[start:end])
            start = end + 1
            searched = start
        searched = len(buffer) - start
        if start:
            del buffer[:start]
    if buffer:
        raise UsageError("native sort returned an unterminated internal record")


def sort_temp_dir(opts):
    return next((option.split("=", 1)[1] for option in reversed(opts.tuning)
                 if option.startswith("--temporary-directory=")), None)


def sorted_records(opts, records):
    """Spool records to disk; native sort owns comparison buffering and external merges."""
    temp_dir = sort_temp_dir(opts)
    with tempfile.TemporaryDirectory(prefix="config-field-sort-", dir=temp_dir) as directory:
        with RecordStore(directory) as store:
            width = 1
            valid_count = 0
            fallback = not (opts.stable or opts.unique)
            used = set(b"0123456789")
            # A disk pass determines tuple width and safe framing without retaining records.
            for record in records:
                store.append(record)
                if record.keys is not None:
                    valid_count += 1
                    width = max(width, len(record.keys))
                    for key in record.keys:
                        used.update(key)
                    if fallback:
                        used.update(record.body)
            if not valid_count:
                if opts.check:
                    raise SystemExit(0)
                yield from store
                return
            terminator = b"\0" if 0 not in used else b"\n"
            if terminator == b"\n" and 10 in used:
                raise UsageError("native field sorting requires keys and tie-break records without NUL, or without newline (try -s to omit tie-break records)")
            used.add(terminator[0])
            separator = next((bytes([byte]) for byte in [9, *range(1, 128)] if byte not in used), None)
            if separator is None:
                raise UsageError("no unused byte available for native sort's internal field separator")
            argv = [shutil.which("sort"), *(["-z"] if terminator == b"\0" else []),
                    "-s", "-t", separator, *opts.tuning]
            if opts.unique:
                argv.append("-u")
            reverse = "r" if "r" in opts.order else ""
            for index in range(width):
                presence, value = index * 2 + 1, index * 2 + 2
                leading = "b" if "b" in opts.order else ""
                argv += [f"-k{presence},{presence}n{reverse}", f"-k{value}{leading},{value}{opts.order}"]
            if fallback:
                argv.append(f"-k{width * 2 + 1},{width * 2 + 1}{reverse}")
            decorated = Path(directory) / "keys"
            with decorated.open("wb") as output:
                for index, record in enumerate(store):
                    if record.keys is None:
                        continue
                    columns = []
                    for column in range(width):
                        present = column < len(record.keys)
                        columns += [b"1" if present else b"0", record.keys[column] if present else b""]
                    if fallback:
                        columns.append(record.body)
                    output.write(separator.join([*columns, str(index).encode()]) + terminator)
            with tempfile.TemporaryFile(dir=directory) as ordered:
                status = subprocess.run([*argv, "--", str(decorated)],
                                        stdin=subprocess.DEVNULL, stdout=ordered).returncode
                if status:
                    raise SystemExit(status)
                ordered.seek(0)
                indices = (int(row.rsplit(separator, 1)[1]) for row in delimited_rows(ordered, terminator))
                if opts.check:
                    expected = (index for index, record in enumerate(store) if record.keys is not None)
                    correct = all(a == b for a, b in itertools.zip_longest(indices, expected))
                    if not correct and opts.check != "silent":
                        print("sort: input is not sorted or contains duplicate keys", file=sys.stderr)
                    raise SystemExit(0 if correct else 1)
                # -p records occupy their original slots among the surviving records.
                for record in store:
                    if record.keys is None:
                        yield record
                    else:
                        index = next(indices, None)
                        if index is not None:
                            yield store.get(index)


class NativeText:
    """Use the same locale character operations as the native uniq."""

    def __init__(self):
        locale.setlocale(locale.LC_CTYPE, "")
        self.encoding = locale.nl_langinfo(locale.CODESET)
        libc = ctypes.CDLL(None)
        self.lower = libc.towlower
        self.blank = libc.iswblank
        for function in (self.lower, self.blank):
            function.argtypes = [ctypes.c_uint32]
            function.restype = ctypes.c_uint32

    def decode(self, value):
        return value.decode(self.encoding, "surrogateescape")


def uniq_key(opts, record, text):
    keys = tuple(text.decode(key) for key in record.keys)
    if opts.fields is None:
        key = keys[0]
        # Native uniq fields include their preceding blanks; skipped characters follow fields.
        for _ in range(opts.skip_fields):
            index = 0
            while index < len(key) and text.blank(ord(key[index])):
                index += 1
            while index < len(key) and not text.blank(ord(key[index])):
                index += 1
            key = key[index:]
        key = key[opts.skip_chars:]
        if opts.check_chars is not None:
            key = key[:opts.check_chars]
        keys = (key,)
    return tuple("".join(chr(text.lower(ord(char))) for char in key) for key in keys) if opts.ignore_case else keys


def adjacent_unique_records(opts, records):
    """Keep one representative; -D emits the group as soon as its second record arrives."""
    text = NativeText()
    keyed = lambda record: object() if record.keys is None else uniq_key(opts, record, text)
    for _, group in itertools.groupby(records, keyed):
        first = next(group)
        if first.keys is None:
            yield first
        elif opts.all_repeated is not None:
            second = next(group, None)
            if second is None:
                continue
            if opts.all_repeated == "prepend":
                yield Record((), b"", first.sep or b"\n")
            yield first
            yield second
            yield from group
            if opts.all_repeated == "separate":
                yield Record((), b"", first.sep or b"\n")
        elif opts.count or opts.repeated or opts.only_unique:
            count = 1 + sum(1 for _ in group)
            selected = count > 1 if opts.repeated else not (opts.only_unique and count > 1)
            if selected:
                prefix = f"{count:4d} ".encode() if opts.count else b""
                yield Record(first.keys, prefix + first.body, first.sep, first.payload)
        else:
            yield first


def global_unique_records(opts, records):
    """Keep global keys/counts in a bounded-cache disk index, and spool payloads if needed."""
    text = NativeText()
    aggregate = opts.count or opts.repeated or opts.only_unique or opts.all_repeated is not None
    with tempfile.TemporaryDirectory(prefix="config-global-uniq-") as directory:
        with closing(sqlite3.connect(str(Path(directory) / "groups.sqlite"))) as database, RecordStore(directory) as store:
            database.execute("PRAGMA cache_size=-2048")
            database.execute("PRAGMA temp_store=FILE")
            database.execute("PRAGMA journal_mode=OFF")
            database.execute("CREATE TABLE groups (id INTEGER PRIMARY KEY, key BLOB UNIQUE, count INTEGER NOT NULL, first_record INTEGER)")
            if opts.all_repeated is not None:
                database.execute("CREATE TABLE members (record_id INTEGER PRIMARY KEY, group_id INTEGER)")
            for record in records:
                key = (None if record.keys is None else
                       json.dumps(uniq_key(opts, record, text), separators=(",", ":")).encode("ascii"))
                if not aggregate:
                    if key is None:
                        yield record
                    elif database.execute("INSERT OR IGNORE INTO groups (key, count) VALUES (?, 1)", (key,)).rowcount:
                        yield record
                    continue
                group = None if key is None else database.execute("SELECT id FROM groups WHERE key=?", (key,)).fetchone()
                record_id = None
                if group is None:
                    record_id = store.append(record)
                    group_id = database.execute("INSERT INTO groups (key, count, first_record) VALUES (?, 1, ?)",
                                                (key, record_id)).lastrowid
                else:
                    group_id, = group
                    database.execute("UPDATE groups SET count=count+1 WHERE id=?", (group_id,))
                if opts.all_repeated is not None:
                    if record_id is None:
                        record_id = store.append(record)
                    database.execute("INSERT INTO members VALUES (?, ?)", (record_id, group_id))
            if not aggregate:
                return
            if opts.all_repeated is not None:
                # Replay the disk spool in input order, retaining every member of repeated keys.
                for record_id, in database.execute(
                    "SELECT members.record_id FROM members JOIN groups ON groups.id=members.group_id "
                    "WHERE groups.count>1 OR groups.key IS NULL ORDER BY members.record_id"
                ):
                    yield store.get(record_id)
                return
            for count, first_id in database.execute("SELECT count, first_record FROM groups ORDER BY id"):
                first = store.get(first_id)
                if first.keys is None:
                    yield first
                    continue
                selected = count > 1 if opts.repeated else not (opts.only_unique and count > 1)
                if selected:
                    prefix = f"{count:4d} ".encode() if opts.count else b""
                    yield Record(first.keys, prefix + first.body, first.sep, first.payload)


def write_records(opts, records, default_sep):
    path = opts.output if opts.name == "sort" else opts.files[1] if len(opts.files) > 1 else None
    # Delay replacement if sorting fails, or if uniq reads the destination itself.
    same_file = (opts.name == "uniq" and path is not None and opts.files[0] != "-"
                 and os.path.exists(path) and os.path.samefile(opts.files[0], path))
    spool = path is not None and (opts.name == "sort" or same_file)
    sink = (tempfile.TemporaryFile(dir=sort_temp_dir(opts) if opts.name == "sort" else None)
            if spool else open(path, "wb") if path else None)
    with (sink if sink is not None else nullcontext(sys.stdout.buffer)) as output:
        terminal = output.isatty()
        unterminated = False
        for record in records:
            if unterminated:
                output.write(default_sep[0] or b"\n")
            output.write(record.body)
            output.write(record.sep)
            if terminal:
                output.flush()
            unterminated = not record.sep
        if spool:
            output.seek(0)
            with open(path, "wb") as destination:
                shutil.copyfileobj(output, destination)


def run(opts, source, operation):
    """Execute a parsed operation; standalone exports use this same runtime."""
    try:
        if opts.name == "uniq" and len(opts.files) > 2:
            raise UsageError("expected at most an input file and an output file")
        default_sep = [None]

        def observed(source):
            for record in source:
                sep = record.payload[1] if record.payload else record.sep
                if sep and default_sep[0] is None:
                    default_sep[0] = sep
                yield record

        with closing(source):
            records = observed(source)
            output = operation(opts, records)
            with closing(output):
                if opts.check:
                    for _ in output:
                        pass
                else:
                    write_records(opts, output, default_sep)
                sys.stdout.buffer.flush()
    except BrokenPipeError:
        os._exit(128 + signal.SIGPIPE)
    except (UsageError, OSError, locale.Error, sqlite3.Error) as error:
        print(f"{opts.name}: {error}", file=sys.stderr)
        raise SystemExit(2) from None


def operation_for(opts):
    if opts.name == "sort":
        return sorted_records
    return global_unique_records if opts.global_ else adjacent_unique_records


def export_program(opts, reader=None):
    """Emit only the runtime definitions needed by one statically parsed operation.

    Dependencies come from Python's syntax tree, so exports share the implementation without
    rewriting its source text or carrying the command-line parser and unrelated operations.
    The caller supplies a compiled field reader, followed by input filenames at runtime.
    """
    operation = operation_for(opts).__name__
    if opts.fields is None:
        source = "whole_records(opts)"
        roots = {"Options", "run", operation, "whole_records"}
    else:
        if reader is None:
            raise ValueError("field exports need a compiled reader")
        files = "opts.files" if opts.name == "sort" else "opts.files[:1]"
        source = f"extracted_records({reader!r} + {files})"
        roots = {"Options", "run", operation, "extracted_records"}
    return (export_definitions(roots) + f"\nopts = {opts!r}\nopts.files.extend(sys.argv[1:])\n"
            + f"run(opts, {source}, {operation})\n")


def export_runtime(extract_command):
    """Emit the complete CLI runtime for calls whose options are only known at runtime."""
    return export_definitions({"main"}, {"EXTRACT_COMMAND": extract_command}) + "\nmain()\n"


def export_definitions(roots, constants=None):
    """Select complete definitions and their dependencies, preserving their source order."""
    text = Path(__file__).read_text()
    nodes = ast.parse(text).body

    def bindings(node):
        if isinstance(node, (ast.FunctionDef, ast.ClassDef)):
            return {node.name}
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            return {alias.asname or alias.name.split('.')[0] for alias in node.names}
        if isinstance(node, ast.Assign):
            return {target.id for target in node.targets if isinstance(target, ast.Name)}
        return set()

    constants = constants or {}
    overrides = {name: ast.parse(f"{name} = {value!r}").body[0] for name, value in constants.items()}
    definitions = {name: overrides.get(name, node) for node in nodes for name in bindings(node)}
    needed, pending = set(), list(roots)
    while pending:
        name = pending.pop()
        if name in needed or name not in definitions:
            continue
        needed.add(name)
        pending.extend(item.id for item in ast.walk(definitions[name])
                       if isinstance(item, ast.Name) and isinstance(item.ctx, ast.Load))
    parts = ["from __future__ import annotations"]
    lines = text.splitlines()
    for node in nodes:
        names = bindings(node) & needed
        if names:
            name = next(iter(names))
            start = min([node.lineno, *(item.lineno for item in getattr(node, "decorator_list", []))])
            parts.append(f"{name} = {constants[name]!r}" if name in constants
                         else "\n".join(lines[start - 1:node.end_lineno]))
    return "\n\n".join(parts) + "\n"


def parse_inner(name, text):
    """Parse nested option strings as data; outer shuffle owns all record I/O."""
    try:
        args = shlex.split(text)
    except ValueError as error:
        raise UsageError(f"--{name}: {error}") from None
    parsed = list(tokens(name, args, True))
    owned = {*SHARED_VALUES.values(), *SHARED_FLAGS, *SHARED_FLAGS.values(),
             "out-record-sep", "out-field-sep", "out-start", "out-end", "out-bounds",
             "output", "files0-from", "z", "zero-terminated", "field-separator"}
    # Short flags retain the meanings of the existing field-mode wrappers.
    for key, value, raw in parsed:
        if key in owned or key in ("file", "files"):
            raise UsageError(f"--{name}: {raw[0]} is owned by outer shuffle")
        if name == "sort" and key in ("c", "C", "check"):
            raise UsageError(f"--sort: {raw[0]} cannot be used before rendering")
        if name == "uniq" and (key in ("c", "count", "group") or
                               key == "all-repeated" and value not in (None, "", "none")):
            raise UsageError(f"--uniq: {raw[0]} changes the output structure")
    if not any(key == "fields" for key, _, _ in parsed):
        args.insert(0, "--fields=...")
    return parse(name, args)


def shuffle_records(sort_opts, uniq_opts, records):
    """Compare original fields in fixed order, then emit the stored projection."""
    with ExitStack() as stack:
        if sort_opts is not None:
            records = stack.enter_context(closing(sorted_records(sort_opts, records)))
        if uniq_opts is not None:
            def rekey(source):
                for record in source:
                    yield Record(None if record.keys is None else record.payload[2:],
                                 record.body, record.sep, record.payload)
            records = stack.enter_context(closing(operation_for(uniq_opts)(uniq_opts, rekey(records))))
        for record in records:
            yield Record(record.keys, record.payload[0], record.payload[1])


def run_shuffle(args):
    sort_opts = parse_inner("sort", os.environ["SH_SORT"]) if os.environ.get("SH_HAS_SORT") == "1" else None
    uniq_opts = parse_inner("uniq", os.environ["SH_UNIQ"]) if os.environ.get("SH_HAS_UNIQ") == "1" else None
    os.environ.update(SH_COMBINED="1",
                      SH_SORT_FIELDS=sort_opts.fields if sort_opts else "...",
                      SH_UNIQ_FIELDS=uniq_opts.fields if uniq_opts else "...")
    source = extracted_records([*EXTRACT_COMMAND, "--shuffle", *args])
    run(Options("shuffle"), source,
        lambda opts, records: shuffle_records(sort_opts, uniq_opts, records))


def main():
    name, *args = sys.argv[1:]
    try:
        if name == "shuffle":
            run_shuffle(args)
            return
        opts = parse(name, args)
        if opts.fields is None and not opts.global_:
            signal.signal(signal.SIGPIPE, signal.SIG_DFL)
            os.execv(shutil.which(name), [name, *opts.native])
    except (UsageError, OSError) as error:
        print(f"{name}: {error}", file=sys.stderr)
        raise SystemExit(2) from None
    run(opts, extract(opts) if opts.fields is not None else whole_records(opts), operation_for(opts))


if __name__ == "__main__":
    main()
