# Adds `-v`/`--invert-match` to fd (including bundles like `-Hvtf`). The helper uses fd itself to
# match, so case sensitivity, basename/full-path matching, globs and `--and` keep their native
# meaning. It subtracts NUL-delimited paths, never lines. Inverse output is plain paths; use ff/bf
# for shell code. See .zsh/fd/fd-invert.py for supported options and tradeoffs.
fd() {
  local arg
  for arg in "$@"; do
    if [[ $arg == --invert-match || ( $arg == -?* && $arg != --* && $arg == *v* ) ]]; then
      python3 "$HOME/.zsh/fd/fd-invert.py" "$@"
      return $?
    fi
  done
  command fd "$@"
}
