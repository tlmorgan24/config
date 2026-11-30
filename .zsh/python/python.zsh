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

alias py="python3"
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
# other Python programs do not need our extension directory on their import path.
_config_python_dir=${${(%):-%x}:A:h}
ipython() {
  PYTHONPATH="$_config_python_dir${PYTHONPATH:+:$PYTHONPATH}" \
    CONFIG_IPYTHON_RC="$_config_python_dir/../../.zshrc" \
    command ipython --ext=config_ipython "$@"
}
