"""fd's -v/--invert-match extension, invoked by the shell function in .zshrc.

Use native fd for both the matching set and the candidate set, subtracting byte
paths separated by NULs. This preserves fd's regex/glob/case/path semantics,
including non-UTF-8 names, without maintaining another regex implementation.
It costs two traversals and memory proportional to the matching paths. As with
any filesystem search, concurrent renames/creates can affect the results.

Inverse output is plain paths (newline or -0); execution/formatting/pruning are
rejected rather than applied before filtering. Use ff/bf to run shell code.
Limits and --quiet apply to the filtered results. Calls without an inverse flag
are passed through unchanged, including -v in an option value or exec command.
"""

import os
import subprocess
import sys


VALUE_OPTIONS = set("""
max-depth min-depth exact-depth exclude type extension size changed-within
changed-before newer older changed-after change-newer-than change-older-than
owner format batch-size ignore-file color ignore-contain threads max-results
base-directory path-separator search-path and
""".split())
SHORT_VALUES = dict(zip("dEtecSojC",
    "max-depth exclude type extension color size owner threads base-directory".split()))
SHORT_FLAGS = dict(zip("H I u s i g F a l L p 0 1 q h V v x X".split(), """
hidden no-ignore unrestricted case-sensitive ignore-case glob fixed-strings
absolute-path list-details follow full-path print0 one-result quiet help version
invert-match exec exec-batch
""".split()))
MATCH_OPTIONS = {"and", "glob", "regex", "fixed-strings", "exact"}
UNSUPPORTED = {"exec", "exec-batch", "list-details", "format", "prune", "batch-size"}


def parse(args):
    """Normalizes options while respecting values, --, and fd's exec terminator."""
    options, positional = [], []
    i = 0
    while i < len(args):
        arg = args[i]
        i += 1
        if arg == "--":
            positional.extend(args[i:])
            break
        if not arg.startswith("-") or arg == "-":
            positional.append(arg)
            continue
        if arg.startswith("--"):
            name, sep, value = arg[2:].partition("=")
            if name in VALUE_OPTIONS and not sep:
                if i == len(args):
                    raise ValueError(f"--{name} requires a value")
                value = args[i]
                i += 1
            options.append((name, value if sep or name in VALUE_OPTIONS else None))
        else:
            for k, letter in enumerate(arg[1:], 2):
                name = SHORT_VALUES.get(letter, SHORT_FLAGS.get(letter, letter))
                value = None
                if letter in SHORT_VALUES:
                    value = arg[k:]
                    if not value:
                        if i == len(args):
                            raise ValueError(f"-{letter} requires a value")
                        value = args[i]
                        i += 1
                options.append((name, value))
                if value is not None or letter in "xX":
                    break
        if options[-1][0] in {"exec", "exec-batch"}:
            # Command arguments aren't fd flags. fd allows more flags after \;.
            while i < len(args) and args[i] != ";":
                i += 1
            i += i < len(args)
    return options, positional


def main(args):
    options, positional = parse(args)
    if not any(name == "invert-match" for name, _ in options):
        os.execvp("fd", ["fd", *args])
    if any(name in {"help", "version"} for name, _ in options):
        return subprocess.call(["fd", "--help" if ("help", None) in options else "--version"])

    matching, candidates = [], []
    print0 = quiet = False
    limit = 0
    separator = os.fsencode(os.sep)
    strip_prefix = None
    for name, value in options:
        if name in UNSUPPORTED:
            raise ValueError(f"--{name} is not supported with -v; use ff/bf for shell code")
        if name == "invert-match":
            if value is not None:
                raise ValueError("--invert-match takes no value")
            continue
        if name == "print0":
            print0 = True
            continue
        if name in {"quiet", "has-results"}:
            quiet = True
            continue
        if name in {"max-results", "one-result"}:
            limit = 1 if name == "one-result" else int(value)
            if limit < 0:
                raise ValueError("--max-results must be nonnegative")
            continue
        if name in {"color", "hyperlink"}:
            if value not in {None, "auto", "never"}:
                raise ValueError(f"--{name}={value} is not supported with -v (plain paths only)")
            continue
        if name == "path-separator":
            separator = os.fsencode(value)
            continue
        if name == "strip-cwd-prefix":
            strip_prefix = value or "always"
            continue
        option = [f"--{name}" + (f"={value}" if value is not None else "")]
        matching.extend(option)
        if name not in MATCH_OPTIONS:
            candidates.extend(option)

    # Keep both searches in an identical, unambiguous output representation.
    common = ["--print0", "--color=never", "--hyperlink=never"]
    pattern, *paths = positional or [""]
    explicit_roots = bool(paths) or any(name == "search-path" for name, _ in options)
    if strip_prefix is not None:
        # Let fd validate this option (it conflicts with explicit search roots).
        common.append(f"--strip-cwd-prefix={strip_prefix}")
    matched = subprocess.run(["fd", *matching, *common, "--", pattern, *paths],
        stdout=subprocess.PIPE)
    if matched.returncode:
        return matched.returncode
    excluded = set(matched.stdout.split(b"\0"))
    del matched
    # Stream the second traversal; no need to keep all candidates in memory.
    with subprocess.Popen(["fd", *candidates, *common, "--", "", *paths],
        stdout=subprocess.PIPE) as process:
        found = count = 0
        pending = b""
        while chunk := process.stdout.read(65536):
            records = (pending + chunk).split(b"\0")
            pending = records.pop()
            for path in records:
                if path in excluded:
                    continue
                found = True
                if quiet:
                    process.terminate()
                    process.wait()
                    return 0
                count += 1
                if (not explicit_roots
                    and (strip_prefix == "always"
                        or (strip_prefix in {None, "auto"} and not print0))):
                    path = path.removeprefix(b"./")
                sys.stdout.buffer.write(path.replace(os.fsencode(os.sep), separator)
                    + (b"\0" if print0 else b"\n"))
                if limit and count >= limit:
                    process.terminate()
                    process.wait()
                    return 0
        status = process.wait()
    return status or (int(not found) if quiet else 0)


if __name__ == "__main__":
    try:
        status = main(sys.argv[1:])
        sys.stdout.buffer.flush()
        sys.exit(status)
    except BrokenPipeError:
        # Avoid a second exception when Python flushes stdout during shutdown.
        with open(os.devnull, "wb") as sink:
            os.dup2(sink.fileno(), sys.stdout.fileno())
        sys.exit(141)
    except (ValueError, OSError) as error:
        print(f"fd: {error}", file=sys.stderr)
        sys.exit(2)
