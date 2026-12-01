# Put the personal Python environment on PATH without activating it. A project activation then saves
# this PATH, so deactivate naturally restores the personal Python environment.
() {
  local personal_bin="$HOME/.local/share/python-env/bin"
  local active_env="${VIRTUAL_ENV:-${CONDA_PREFIX:-}}"
  [[ -x "$personal_bin/python3" ]] || return 0
  path=("$personal_bin" "${(@)path:#$personal_bin}")
  # Preserve an environment inherited from the parent shell, or when re-sourcing .zshrc.
  if [[ -n "$active_env" && -d "$active_env/bin" ]]; then
    local active_bin="$active_env/bin"
    path=("$active_bin" "${(@)path:#$active_bin}")
  fi
}

alias py='ipython --InteractiveShellApp.exec_lines="from math import *; from statistics import *; from numpy import argmin, argmax, argsort, percentile"'
alias python='python3'

# Select the interpreter on PATH explicitly: uv's automatic .venv discovery would otherwise install
# into a nearby project even while python3 still refers to the personal environment. An explicit
# --python argument passed by the caller overrides this environment default.
pip() {
  UV_PYTHON="${commands[python3]}" uv pip "$@"
}

pip3() {
  pip "$@"
}

# Load the persistent zsh bridge in whichever IPython is on PATH. Keep this local to the launch;
# other Python programs do not need the extension directory on their import path.
_config_python_dir=${${(%):-%x}:A:h}
source "$_config_python_dir/../shell-variables.zsh"
ipython() {
  setopt localoptions noallexport
  local _ipy_status _ipy_state
  _ipy_state=$(command mktemp -d "${TMPDIR:-/tmp}/config-ipython.XXXXXXXX") || return
  {
    (
      _config_shell_export_scalars
      PYTHONPATH="$_config_python_dir${PYTHONPATH:+:$PYTHONPATH}" \
        CONFIG_IPYTHON_RC="$_config_python_dir/../../.zshrc" \
        _CONFIG_IPYTHON_CHANGES="$_ipy_state/changes" \
        command ipython --no-banner --no-tip --ext=config_ipython "$@"
    )
    _ipy_status=$?
    _config_shell_apply_changes "$_ipy_state/changes"
    return $_ipy_status
  } always {
    command rm -f -- "$_ipy_state/changes" "$_ipy_state/changes.tmp"
    command rmdir -- "$_ipy_state"
  }
}
