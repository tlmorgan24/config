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
ipython() {
  setopt localoptions noallexport
  zmodload zsh/parameter
  local _ipy_name _ipy_kind _ipy_action _ipy_value _ipy_status _ipy_state
  _ipy_state=$(command mktemp -d "${TMPDIR:-/tmp}/config-ipython.XXXXXXXX") || return
  {
    (
      # Export a snapshot without changing the calling shell's export attributes.
      for _ipy_name _ipy_kind in "${(@kv)parameters}"; do
        [[ $_ipy_name == (_ipy_*|_CONFIG_*|CONFIG_IPYTHON_RC) ]] && continue
        [[ $_ipy_kind == *special* || $_ipy_kind == *array* || $_ipy_kind == *association* ]] && continue
        [[ ${(P)_ipy_name} == *$'\0'* ]] && continue
        typeset -gx -- "$_ipy_name"
      done
      PYTHONPATH="$_config_python_dir${PYTHONPATH:+:$PYTHONPATH}" \
        CONFIG_IPYTHON_RC="$_config_python_dir/../../.zshrc" \
        _CONFIG_IPYTHON_CHANGES="$_ipy_state/changes" \
        command ipython --no-banner --no-tip --ext=config_ipython "$@"
    )
    _ipy_status=$?
    if [[ -r $_ipy_state/changes ]]; then
      # Read data, never shell code. Preserve existing export attributes; new variables stay local
      # to this shell rather than becoming environment variables for unrelated commands.
      while IFS= read -r -d '' _ipy_action && IFS= read -r -d '' _ipy_name && IFS= read -r -d '' _ipy_value; do
        [[ $_ipy_name == [a-zA-Z_]* && $_ipy_name != *[^a-zA-Z0-9_]* ]] || continue
        [[ $_ipy_name == (_ipy_*|_CONFIG_*|CONFIG_IPYTHON_RC|CMDLOG_*) ]] && continue
        _ipy_kind=$parameters[$_ipy_name]
        [[ $_ipy_kind == *special* || $_ipy_kind == *array* || $_ipy_kind == *association* || $_ipy_kind == *readonly* ]] && continue
        case $_ipy_action in
          set) typeset -g -- "$_ipy_name=$_ipy_value" ;;
          unset) builtin unset -- "$_ipy_name" ;;
        esac
      done < "$_ipy_state/changes"
    fi
    return $_ipy_status
  } always {
    command rm -f -- "$_ipy_state/changes" "$_ipy_state/changes.tmp"
    command rmdir -- "$_ipy_state"
  }
}
