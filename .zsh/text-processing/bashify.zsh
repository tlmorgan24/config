# Expand aliases and known helpers in shell source, bundling runtime definitions as a fallback.
typeset -g _BASHIFY_DIR=${${(%):-%x}:A:h}
_bashify_error() { print -ru2 -- "bashify: $*" }

bashify() (
  emulate -L zsh
  setopt noallexport
  local force=0
  while [[ $1 == -* && $1 != - ]]; do
    case $1 in
      -f) force=1 ;;
      --) shift; break ;;
      *) _bashify_error "unknown option $1"; return 2 ;;
    esac
    shift
  done
  (( $# <= 2 )) || {
    _bashify_error "usage: bashify [-f] [DEST ['COMMAND']] (otherwise reads command from stdin)"
    return 2
  }
  local dest=${1:--} original name body text
  if (( $# == 2 )); then original=$2; else original=$(command cat) || return; fi
  [[ -n ${original//[[:space:]]/} ]] || { _bashify_error "empty command"; return 1; }
  local runtime_p runtime_shuffle
  # Prepare fallback implementations. The translator emits them only when direct expansion
  # needs runtime arguments or an embedded shell context.
  text=
  local core=$(<$_BASHIFY_DIR/p-command.sh) lib content needle replacement
  for lib in PRS_LIB PRS_INPUT_LIB PRS_OUTPUT_LIB; do
    case $lib in
      PRS_LIB) content=$(<$_P_SEPARATOR_LIB) ;;
      PRS_INPUT_LIB) content=$(<$_P_INPUT_LIB) ;;
      PRS_OUTPUT_LIB) content=$(<$_P_OUTPUT_LIB) ;;
    esac
    needle='require $ENV{'$lib'};'
    replacement=$'sub {\n'$content$'\n}->();'
    # The replacement sits inside the builder's single-quoted Perl source.
    replacement=${(qq)replacement}
    replacement=${replacement[2,-2]}
    core=${core//"$needle"/"$replacement"}
  done
  # Bash imports exported functions for every fresh backtick call, including nested p calls.
  text+=$'\n_P_SEPARATOR_LIB= _P_INPUT_LIB= _P_OUTPUT_LIB=\n_P_PRELUDE='"${(qq)_P_PRELUDE}"$'\n'$core$'\n'
  content=$(<$_P_SEPARATOR_LIB)
  text+=$'_p_separator_kind() { perl -e '"${(qq)content}"$' -- "$@"; }\n'
  text+=$'p() (\n  set +u\n  local _p_portable=1 _bashify_name\n'
  text+=$'  export _BASHIFY_ALIASES=$\'shopt -s expand_aliases\\n\'"$(alias -p)"\n'
  text+=$'  export _P_PRELUDE _P_BACKTICKS_PRELUDE _P_SEPARATOR_LIB _P_INPUT_LIB _P_OUTPUT_LIB\n'
  text+=$'  while IFS= read -r _bashify_name; do export -f "$_bashify_name"; done < <(compgen -A function)\n'
  text+=$'  _p_run "$@"\n)\n'
  content=$(<$_BASHIFY_DIR/p-bash-backticks.pl)
  text+=$'_P_BACKTICKS_PRELUDE='"${(qq)content}"$'\n'
  runtime_p=$text
  text=
  body=$(<$_BASHIFY_DIR/shuffle.zsh)
  body=${body/'shuffle() {'/'_bashify_shuffle() {'}
  text+=$'\n'$body$'\nshuffle() ( set +u; _bashify_shuffle "$@"; )\n'
  runtime_shuffle=$text
  text=$(
    {
      printf '%s\0%s\0%s\0' S '' "$original" P '' "$runtime_p" H '' "$runtime_shuffle"
      for name in ${(ok)aliases}; do printf '%s\0%s\0%s\0' A "$name" "$aliases[$name]"; done
      for name in ${(ok)galiases}; do printf '%s\0%s\0%s\0' G "$name" "$galiases[$name]"; done
      for name in ${(ok)saliases}; do printf '%s\0%s\0%s\0' L "$name" "$saliases[$name]"; done
      for name in ${(ok)functions}; do
        [[ $name == bashify || $name == _bashify_* ]] && continue
        printf '%s\0%s\0%s\0' F "$name" "$functions[$name]"
      done
    } | command python3 "$_BASHIFY_DIR/bashify.py"
  ) || return
  # Let Bash judge its own syntax. -n parses but never runs the source or its substitutions.
  command bash -n <<< "$text" || {
    _bashify_error "the exported source is not valid Bash (Zsh-specific syntax needs translating)"
    return 1
  }
  if [[ $dest == - ]]; then print -r -- "$text"; return; fi
  if [[ -e $dest && $force == 0 ]]; then
    _bashify_error "$dest exists (use -f to overwrite)"
    return 1
  fi
  print -r -- "$text" >| "$dest" && command chmod +x "${dest:a}"
)
