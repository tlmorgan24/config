# Shared by p and IPython: sourced once in an interactive zsh with pipes, without a terminal.
# Interactive evaluation lets zsh recover from Ctrl+C and syntax errors without losing its state.
typeset -g _config_shell_control_fd=$2
typeset -g _CONFIG_SHELL_WORKER=1
source "${${(%):-%x}:A:h}/shell-variables.zsh"
source "$1"

unsetopt MONITOR ZLE PROMPT_CR PROMPT_SP BEEP
PROMPT= RPROMPT= PS2= RPS2=
precmd_functions=() preexec_functions=() chpwd_functions=()
# Skipping the rc's history configuration leaves zsh's default in-memory history enabled.
# HISTSIZE cannot be zero (zsh clamps it to one), so reject entries through its history hook.
HISTSIZE=1 SAVEHIST=0
unset HISTFILE
zshaddhistory() { return 1 }
zmodload zsh/parameter

# NUL-delimited status, directory, environment name/value pairs, then an empty name. This travels
# down its own pipe, so arbitrary stdout/stderr cannot be mistaken for protocol messages.
_config_shell_snapshot() {
  setopt localoptions localtraps noallexport
  # A signal halfway through a frame would leave the caller waiting for the rest of that frame.
  trap '' INT
  local _config_shell_result=$1 _config_shell_name _config_shell_kind
  _config_shell_export_scalars
  {
    builtin printf '%s\0' "$_config_shell_result" "$PWD"
    for _config_shell_name _config_shell_kind in "${(@kv)parameters}"; do
      [[ $_config_shell_kind == *export* && $_config_shell_kind != *array* && $_config_shell_kind != *association* ]] || continue
      [[ $_config_shell_name == (_ipy_*|_p_*|_P_*|_config_*|_CONFIG_*|CONFIG_IPYTHON_RC|CONFIG_P_RC|P_SHELL_LIB|_) ]] && continue
      # An OS environment cannot represent NUL bytes, even though a zsh scalar can contain them.
      [[ ${(P)_config_shell_name} == *$'\0'* ]] && continue
      builtin printf '%s\0' "$_config_shell_name" "${(P)_config_shell_name}"
    done
    builtin printf '\0'
  } >&$_config_shell_control_fd
  return $_config_shell_result
}

setopt ALLEXPORT
_config_shell_snapshot 0
