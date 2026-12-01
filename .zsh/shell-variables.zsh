# Call in a subshell when launching an interpreter, so parent export attributes stay intact.
# Also used by shell workers to expose new ordinary scalars after each command.
_config_shell_export_scalars() {
  setopt localoptions noallexport
  zmodload zsh/parameter
  local _config_shell_name _config_shell_kind
  for _config_shell_name _config_shell_kind in "${(@kv)parameters}"; do
    [[ $_config_shell_name == (_ipy_*|_p_*|_P_*|_config_*|_CONFIG_*|CONFIG_IPYTHON_RC|CONFIG_P_RC|P_SHELL_LIB) ]] && continue
    [[ $_config_shell_kind == *special* || $_config_shell_kind == *array* || $_config_shell_kind == *association* ]] && continue
    [[ ${(P)_config_shell_name} == *$'\0'* ]] && continue
    typeset -gx -- "$_config_shell_name"
  done
}

# Apply interpreter writeback as NUL-delimited data, never as executable shell code.
_config_shell_apply_changes() {
  setopt localoptions noallexport
  zmodload zsh/parameter
  local _config_shell_action _config_shell_name _config_shell_value _config_shell_kind
  [[ -r $1 ]] || return 0
  while IFS= read -r -d '' _config_shell_action && IFS= read -r -d '' _config_shell_name && IFS= read -r -d '' _config_shell_value; do
    [[ $_config_shell_name == [a-zA-Z_]* && $_config_shell_name != *[^a-zA-Z0-9_]* ]] || continue
    [[ $_config_shell_name == (_ipy_*|_p_*|_P_*|_config_*|_CONFIG_*|CONFIG_IPYTHON_RC|CONFIG_P_RC|P_SHELL_LIB|CMDLOG_*) ]] && continue
    _config_shell_kind=$parameters[$_config_shell_name]
    [[ $_config_shell_kind == *special* || $_config_shell_kind == *array* || $_config_shell_kind == *association* || $_config_shell_kind == *readonly* ]] && continue
    # Existing export attributes survive; new variables remain unexported.
    case $_config_shell_action in
      set) typeset -g -- "$_config_shell_name=$_config_shell_value" ;;
      unset) builtin unset -- "$_config_shell_name" ;;
    esac
  done < "$1"
  return 0
}
