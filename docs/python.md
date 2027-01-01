### `python`, `pip` and `pip3`

`python` is an alias for `python3`. `uv` is used to manage virtual environments, and `pip`/`pip3` are set up to run `uv pip`. Python defaults to its own personal venv, with ipython and useful packages for interactive work. Activating another venv takes precedence.

### `py` and `ipython`

`py` launches `ipython` with `from math import *; from statistics import *; from numpy import argmin, argmax, argsort, percentile` run automatically at startup.

IPython is like a regular python REPL, with some useful additions like `!<shell code>` to execute shell code and `{}` to substitute result of python expression within that shell code. E.g.:

```python
# Bash: price=25; ipython
price = float(price) * 1.09  # 27.25
!echo {price + 3}            # 30.25 (evaluate Python, then pass the result to shell)
output = !ls                 # Store stdout of command as string
```

`ipython` is set up to start with a persistent zsh which loads my `.zshrc`, so shell code can use my custom aliases etc. It also inherits scalar variables from the calling shell, including unexported ones, as Python strings. Shell assignments made during the session (e.g. `!price=25`) do not change the Python variables. Any updated shell values are applied to the calling shell on exit. Standard Python assignments stay within Python.

* Directory changes through shell commands, `%cd`, or `os.chdir` stay synchronised.
* ctrl+c cancels a shell command while retaining the session.
* `_exit_code` holds the status of the last-executed shell command.
* `!command` returns stdout as a single string (waits until the command finishes). Stderr is displayed separately, or use `!command 2>&1` to include stderr in the string. An empty result is `""`. Use `.splitlines()` when you want a list of lines.
* Commands have empty stdin unless they use a pipe or file redirect. Interactive programs (editors, fzf, password prompts) and background jobs are unsupported; use the normal terminal for those.

`ipython` also provides `_` for last result (like `ans` on a calculator). However, this behaviour is lost if you ever assign to `_` (which happens a lot when ignoring return values). I have not done anything to improve this.
