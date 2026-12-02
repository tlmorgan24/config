# Compile a statically known helper invocation; stdout is a standalone shell command.
source "${${(%):-%x}:A:h}/../p/p.zsh"
source "${${(%):-%x}:A:h}/../shuffle/shuffle.zsh"

_shellify_quote() {
  if [[ -n $1 && $1 != *[^a-zA-Z0-9_./:@%+,-]* ]]; then REPLY=$1
  else REPLY=${(qq)1}; fi
}

_shellify_capture() {
  local arg previous= name source needle replacement text= prefix= REPLY
  local -a env_names=() output=("$@")
  # p always autosplits interactively; a known program can omit that work when it doesn't use @F.
  local fields='(@F([^[:alnum:]_]|$)|\$F[[:space:]]*\[|\$F\{|\$#F([^[:alnum:]_]|$)|\$\{F([^[:alnum:]_]|$))'
  if (( !has_rs )) && [[ ! $code =~ $fields && $code != *'eval'* && -z $fs ]]; then
    output[1]=-n
  fi
  # Combine the common loop/line switches and -e into a familiar Perl one-liner.
  local switches= i=1
  while [[ $output[$i] == -[anlp]* && $output[$i] != *[^anlp-]* ]]; do
    switches+=${output[$i]#-}
    (( i++ ))
  done
  if (( !has_rs )) && [[ -n $switches && $output[$i] == -e ]]; then
    output=("-${switches}e" "${(@)output[i+1,-1]}")
  fi
  for arg in "${output[@]}"; do
    if [[ $previous == -e && $arg != "$code" ]]; then
      for name in PRS_LIB PRS_INPUT_LIB PRS_OUTPUT_LIB; do
        needle='require $ENV{'$name'};'
        if [[ $arg == *"$needle"* ]]; then
          source=$(<${(P)name})
          replacement=$'sub {\n'$source$'\n}->();'
          arg=${arg//"$needle"/"$replacement"}
        fi
      done
    fi
    previous=$arg
    _shellify_quote "$arg"
    text+=" $REPLY"
  done
  (( has_rs )) && env_names=(PRS_RS PRS_FS PRS_L)
  [[ $kind == regex ]] && env_names+=(PRS_IP PRS_BAK PRS_PRINT)
  env_names+=("${settings_names[@]}")
  for name in "${env_names[@]}"; do
    _shellify_quote "${(P)name}"
    prefix+="$name=$REPLY "
  done
  print -r -- "${prefix}perl$text"
}

local _p_portable=1 _p_executor=_shellify_capture
local -a settings_names=()
case $1 in
  p) shift; _p_run "$@" ;;
  shuffle|fields)
    local helper=$1
    shift
    local mode=error trim=0 code rs
    local -a files=()
    local -x SH_ORDER SH_MODE SH_TRIM SH_F SH_S SH_E SH_FO SH_SO SH_EO SH_RO
    local -x SH_HAS_FO SH_HAS_SO SH_HAS_EO SH_HAS_RO
    if [[ $helper == fields ]]; then _shuffle_prepare_keys "$@" || exit
    else _shuffle_prepare "$@" || exit; fi
    settings_names=(SH_ORDER SH_MODE SH_TRIM SH_F SH_S SH_E SH_FO SH_SO SH_EO SH_RO
                    SH_HAS_FO SH_HAS_SO SH_HAS_EO SH_HAS_RO)
    _p_run -l -R"$rs" -- "$code"
    ;;
esac
