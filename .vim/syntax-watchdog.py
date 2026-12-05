"""Interrupt an over-budget Vim syntax scan independently of Vim's event loop."""

import os
import select
import signal
import sys
import time


def main():
    parent = int(sys.argv[1])
    budget = float(sys.argv[2])
    deadline = None
    # Unbuffered reads prevent a queued cancellation being hidden in Python's input buffer.
    pending = b''
    while True:
        timeout = None if deadline is None else max(0, deadline - time.monotonic())
        readable, _, _ = select.select([sys.stdin.fileno()], [], [], timeout)
        if not readable:
            # Signal once per scan. Vim catches the interruption and disables that buffer's
            # highlighting; an idle editor must never receive repeated interrupts.
            try:
                os.kill(parent, signal.SIGINT)
            except ProcessLookupError:
                return
            deadline = None
            continue
        chunk = os.read(sys.stdin.fileno(), 4096)
        if not chunk:
            return
        pending += chunk
        while b'\n' in pending:
            command, pending = pending.split(b'\n', 1)
            if command == b'arm':
                deadline = time.monotonic() + budget
                print('armed', flush=True)
            elif command == b'cancel':
                deadline = None
                print('cancelled', flush=True)


if __name__ == '__main__':
    main()
