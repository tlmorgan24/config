# Compatibility entry point; p and IPython share the same worker setup.
source "${${(%):-%x}:A:h}/../shell-worker.zsh" "$@"
