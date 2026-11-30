# Sourced once by the sibling config_ipython.py in an interactive zsh with pipes, without a terminal.
# Interactive evaluation lets zsh recover from Ctrl+C and syntax errors without losing its state.
typeset -g _ipy_control_fd=$2
typeset -g _CONFIG_IPYTHON_ZSH=1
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

# ALLEXPORT covers subsequent assignments. Also export ordinary scalars already created by the rc
# file; exclude zsh's special parameters and the bridge's own bookkeeping.
_ipy_export_scalars() {
  setopt localoptions noallexport
  local _ipy_name _ipy_kind
  for _ipy_name _ipy_kind in "${(@kv)parameters}"; do
    [[ $_ipy_name == (_ipy_*|_CONFIG_*|CONFIG_IPYTHON_RC) ]] && continue
    [[ $_ipy_kind == *special* || $_ipy_kind == *array* || $_ipy_kind == *association* ]] && continue
    typeset -gx -- "$_ipy_name"
  done
}

# NUL-delimited status, directory, environment name/value pairs, then an empty name. This travels
# down its own pipe, so arbitrary stdout/stderr cannot be mistaken for protocol messages.
_ipy_snapshot() {
  setopt localoptions localtraps noallexport
  # A signal halfway through a frame would leave Python waiting for the rest of that frame.
  trap '' INT
  local _ipy_result=$1 _ipy_name _ipy_kind
  _ipy_export_scalars
  {
    builtin printf '%s\0' "$_ipy_result" "$PWD"
    for _ipy_name _ipy_kind in "${(@kv)parameters}"; do
      [[ $_ipy_kind == *export* && $_ipy_kind != *array* && $_ipy_kind != *association* ]] || continue
      [[ $_ipy_name == (_ipy_*|_CONFIG_*|CONFIG_IPYTHON_RC|_) ]] && continue
      # An OS environment cannot represent NUL bytes, even though a zsh scalar can contain them.
      [[ ${(P)_ipy_name} == *$'\0'* ]] && continue
      builtin printf '%s\0' "$_ipy_name" "${(P)_ipy_name}"
    done
    builtin printf '\0'
  } >&$_ipy_control_fd
  return $_ipy_result
}

setopt ALLEXPORT
_ipy_snapshot 0
