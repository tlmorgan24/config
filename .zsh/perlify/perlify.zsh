# perlify: turn a perl/p one-liner into a standalone perl script.
#
#   perlify [-f] [DEST] <<'EOF'
#   p -l 'print $F[0]'
#   EOF
#   perlify [-f] DEST 'PIPELINE'   # Also accept the command as an argument.
#
# Read PIPELINE from stdin unless supplied as the second argument. Omit DEST (or use `-`) to print the script.
# PIPELINE is tokenized with zsh's own (z) rules, so quoting inside it behaves like the shell's. It is
# never executed or expanded: `$.` and globs in it stay literal, which is what you want. File operands are dropped, since
# the script reads its input (files or stdin) at runtime. DEST `-` prints the script instead of writing a file.
#
# p -R supports fixed separators (including escaped punctuation and character escapes); regex operations are rejected.
#
# Needs `_p_parse` and `_P_PRELUDE` from p's definition (source that first), and `perlify-gen` next to this file.
#
# Adding a command: define `_perlify_<cmd>`, called with the stage's arguments, which sets the global array PL_GEN to the
# arguments for perlify-gen (or prints an error and returns non-zero if it can't translate the stage exactly).

typeset -g _PERLIFY_DIR=${${(%):-%x}:A:h}

_pl_err() { print -ru2 -- "perlify: $*" }

# perl SWITCHES -e CODE [FILES]: the generator takes perl's own argv.
_perlify_perl() { PL_GEN=(-- "$@") }

# p [SWITCHES] CODE [FILES]: rebuild the argv using p's own parser.
_perlify_p() {
  local -a args=() flags=() files=()
  local rs= has_rs=0 has_0=0 regex=0 fs= nl=0 inplace= ip=0 code
  _p_parse "$@"
  PL_GEN=()
  # The prelude only goes into the script if the code uses it.
  [[ $code == *'once('* ]] &&
    PL_GEN+=(--prelude $'# once(EXPR) is true only for the first flip-flop range (from p).\n'$_P_PRELUDE)
  if (( has_rs )); then
    (( has_0 )) && { _pl_err "p -R can't be combined with -0"; return 1 }
    PL_GEN+=(--p-record-sep "$rs" --p-field-sep "$fs")
    (( nl )) && PL_GEN+=(--p-chomp)
    (( ip )) && flags+=("-i$inplace")
    PL_GEN+=(-- -n "${flags[@]}" -e "$code")
  else
    PL_GEN+=(-- -an "${args[@]}" -e "$code")
  fi
}

perlify() {
  local force=0
  while [[ $1 == -* && $1 != - ]]; do
    case $1 in
      -f) force=1 ;;
      --) shift; break ;;
      *) _pl_err "unknown option $1"; return 2 ;;
    esac
    shift
  done
  (( $# <= 2 )) || { print -u2 "usage: perlify [-f] [DEST ['PIPELINE']] (otherwise reads command from stdin)"; return 2 }
  local dest=${1:--} pipeline w s cmd
  if (( $# == 2 )); then
    pipeline=$2
  else
    pipeline=$(cat) || return
  fi
  local -a words cur=() stages=() sw
  local -a PL_GEN

  # Split into stages on unquoted `|`. Tokens still carry their quotes here, so a quoted '|' or '>' is not an operator.
  words=(${(z)pipeline})
  for w in $words '|'; do
    case $w in
      '|')
        (( $#cur )) || { _pl_err "empty pipeline stage"; return 1 }
        stages+=("${(j: :)cur}"); cur=() ;;
      ';'|'&'|'&&'|'||'|'|&'|'('|')'|'<'*|'>'*|[0-9]##['<>']*)
        _pl_err "shell syntax '$w' is not supported (drop redirections: the script reads its input at runtime)"
        return 1 ;;
      *) cur+=($w) ;;
    esac
  done
  (( $#stages == 1 )) || { _pl_err "only a single stage is supported so far (got $#stages)"; return 1 }

  sw=(${(z)stages[1]})
  sw=("${(@Q)sw}")
  cmd=$sw[1]
  if (( ! $+functions[_perlify_$cmd] )); then
    local -a have=(${(k)functions[(I)_perlify_*]})
    have=(${have#_perlify_})
    _pl_err "no translator for '$cmd' (have: ${(j:, :)have})"
    return 1
  fi
  _perlify_$cmd "${(@)sw[2,-1]}" || return

  local text
  text=$(perl $_PERLIFY_DIR/perlify-gen --from $pipeline "${PL_GEN[@]}") || return
  if [[ $dest == - ]]; then
    print -r -- $text
    return
  fi
  if [[ -e $dest && $force == 0 ]]; then
    _pl_err "$dest exists (use -f to overwrite)"
    return 1
  fi
  print -r -- $text >| $dest && chmod +x $dest
}
