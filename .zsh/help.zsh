# Add documentation help after all command definitions and third-party initialisations.
# The guard is inserted into each existing body, so local variables, directory changes,
# return values and shellify exports retain their normal scope. Help text is literal:
# requesting it cannot execute a command or depend on the original checkout.
typeset -gA _config_help_original _config_help_wrapped

_config_help_register() {
  local name=$1 target=$2 text=$3 body guard condition alias_body service
  local -a words
  condition='[[ $# == 1 && $1 == --help ]]'
  words=(${(z)aliases[$target]-})

  if (( $+aliases[$target] )) && { (( ! $+functions[$target] )) || [[ ${(Q)words[1]} != $target ]]; }; then
    # Compile the original alias exactly as Zsh would, including compound aliases.
    # Keep aliases such as cp=_cp_ask intact by registering their helper instead.
    alias_body=$aliases[$target]
    unalias -- "$target"
    eval "function $target { $alias_body \"\$@\"; }"
    if (( $+functions[compdef] )); then
      words=(${(z)functions[$target]})
      service=${_services[$words[1]]:-$words[1]}
      if [[ $words[1] == git && $words[2] != -* ]]; then
        compdef _git "$target=git-$words[2]"
      elif [[ $service == git-* ]]; then
        compdef _git "$target=$service"
      elif [[ -n $words[1] ]]; then
        compdef "$target=$words[1]"
      fi
    fi
  elif (( $+aliases[$target] )); then
    # rg is both a function and a self-referencing alias adding --engine=auto.
    # Recognise its exact default argument prefix without consuming other uses
    # of --help (for example a search pattern or an argument after --).
    words=(${(z)aliases[$target]})
    if [[ ${(Q)words[1]} == $target ]]; then
      local i position alias_condition="[[ \$# == ${#words}"
      for (( i = 2; i <= ${#words}; i++ )); do
        position=$(( i - 1 ))
        alias_condition+=' && ${'$position'} == '${(qqq)${(Q)words[$i]}}
      done
      alias_condition+=' && ${'${#words}'} == --help ]]'
      condition+=" || $alias_condition"
    fi
  fi

  if (( $+functions[$target] )); then
    body=$functions[$target]
    # Re-sourcing updates the text without stacking guards. A newly redefined
    # function becomes the new original implementation.
    if [[ $body == "${_config_help_wrapped[$target]-}" ]]; then
      body=$_config_help_original[$target]
    fi
  elif [[ $target != $name ]]; then
    return 0  # A platform-specific implementation (such as _rm_bin) is absent.
  elif (( $+commands[$target] )); then
    body="command $target \"\$@\""
  else
    return 0
  fi

  guard="if $condition; then
    builtin print -r -- ${(qqq)text}
    return 0
  fi"
  _config_help_original[$target]=$body
  # Reparse without expanding aliases a second time. Assigning non-ASCII source
  # directly through functions[] corrupts some bytes in the system Zsh on macOS.
  setopt localoptions noaliases
  eval "function $target { $guard"$'\n'"$body"$'\n'"}"
  _config_help_wrapped[$target]=$functions[$target]
}

() {
  local root=${${(%):-%x}:A:h:h} registrations
  if [[ -f $root/copy.sh && -d $root/docs ]]; then
    # Sourcing a checkout uses its current documentation, without installing it.
    registrations=$(command python3 "$root/.local/share/config-help/build.py" "$root/docs") || return
    eval "$registrations"
  elif [[ -r $root/.local/share/config-help/commands.zsh ]]; then
    source "$root/.local/share/config-help/commands.zsh"
  fi
}
