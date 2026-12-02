# Expand aliases and known helpers in shell source, bundling runtime definitions as a fallback.
typeset -g _SHELLIFY_DIR=${${(%):-%x}:A:h}
_shellify_error() { print -ru2 -- "shellify: $*" }

shellify() (
  emulate -L zsh
  setopt noallexport
  local force=0
  while [[ $1 == -* && $1 != - ]]; do
    case $1 in
      -f) force=1 ;;
      --) shift; break ;;
      *) _shellify_error "unknown option $1"; return 2 ;;
    esac
    shift
  done
  (( $# <= 2 )) || {
    _shellify_error "usage: shellify [-f] [DEST ['COMMAND']] (otherwise reads command from stdin)"
    return 2
  }
  local dest=${1:--} original name body text
  if (( $# == 2 )); then original=$2; else original=$(command cat) || return; fi
  [[ -n ${original//[[:space:]]/} ]] || { _shellify_error "empty command"; return 1; }
  local runtime_p runtime_shuffle runtime_fields
  # Prepare fallback implementations. The translator emits them only when direct expansion
  # needs runtime arguments or an embedded shell context.
  text=
  local core=$(<$_SHELLIFY_DIR/../p/p-command.sh) lib content needle replacement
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
  # Context-dependent commands inherit the interpreter chosen by the caller.
  text+=$'\n_P_SEPARATOR_LIB= _P_INPUT_LIB= _P_OUTPUT_LIB=\n_P_PRELUDE='"${(qq)_P_PRELUDE}"$'\n'$core$'\n'
  content=$(<$_P_SEPARATOR_LIB)
  text+=$'_p_separator_kind() { perl -e '"${(qq)content}"$' -- "$@"; }\n'
  text+=$'p() (\n  set +u\n  local _p_portable=1\n'
  text+="$(<$_SHELLIFY_DIR/export-shell-context.sh)"$'\n'
  text+=$'  export _P_PRELUDE _P_BACKTICKS_PRELUDE _P_SEPARATOR_LIB _P_INPUT_LIB _P_OUTPUT_LIB\n'
  text+=$'  _p_run "$@"\n)\n'
  content='BEGIN { *CORE::GLOBAL::readpipe = '"$(<$_SHELLIFY_DIR/p-export-backticks.pl)"' }'
  text+=$'_P_BACKTICKS_PRELUDE='"${(qq)content}"$'\n'
  runtime_p=$text
  text=
  body=$(<$_SHELLIFY_DIR/../shuffle/shuffle.zsh)
  body=${body/'shuffle() {'/'_shellify_shuffle() {'}
  text+=$'\n'$body$'\nshuffle() ( set +u; _shellify_shuffle "$@"; )\n'
  runtime_shuffle=$text
  # Field wrappers need their Python engine and the same portable field extractor in exports.
  runtime_fields=$(<$_SHELLIFY_DIR/../field-tools/extract.zsh)
  needle='source "${${(%):-%x}:A:h}/../p/p.zsh"'
  runtime_fields=${runtime_fields//"$needle"/}
  needle='source "${${(%):-%x}:A:h}/../shuffle/shuffle.zsh"'
  runtime_fields=${runtime_fields//"$needle"/}
  text=$(
    {
      printf '%s\0%s\0%s\0' S '' "$original" P '' "$runtime_p" H '' "$runtime_shuffle"
      printf '%s\0%s\0%s\0' K '' "$runtime_fields"
      for name in sort uniq; do
        if [[ $functions[$name] == *'$_FIELD_TOOLS_DIR/field-tools.py'* ]]; then
          printf '%s\0%s\0%s\0' W "$name" ''
        fi
      done
      [[ $functions[rg] == *'$_RG_PROSE_DIR/rg-prose.py'* ]] && printf '%s\0%s\0%s\0' R rg ''
      [[ $functions[fd] == *'$HOME/.zsh/fd/fd-invert.py'* ]] && printf '%s\0%s\0%s\0' R fd ''
      for name in ${(ok)aliases}; do printf '%s\0%s\0%s\0' A "$name" "$aliases[$name]"; done
      for name in ${(ok)galiases}; do printf '%s\0%s\0%s\0' G "$name" "$galiases[$name]"; done
      for name in ${(ok)saliases}; do printf '%s\0%s\0%s\0' L "$name" "$saliases[$name]"; done
      for name in ${(ok)functions}; do
        [[ $name == shellify || $name == _shellify_* ]] && continue
        printf '%s\0%s\0%s\0' F "$name" "$functions[$name]"
      done
    } | command python3 "$_SHELLIFY_DIR/shellify.py"
  ) || return
  # Let Zsh judge its own syntax. -n parses but never runs the source or its substitutions.
  command zsh -f -o no_bgnice -n <<< "$text" || {
    _shellify_error "the exported source is not valid Zsh"
    return 1
  }
  if [[ $dest == - ]]; then print -r -- "$text"; return; fi
  if [[ -e $dest && $force == 0 ]]; then
    _shellify_error "$dest exists (use -f to overwrite)"
    return 1
  fi
  print -r -- "$text" >| "$dest" && command chmod +x "${dest:a}"
)
