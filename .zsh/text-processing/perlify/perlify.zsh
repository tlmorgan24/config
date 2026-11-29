# perlify: turns a perl/p one-liner into a standalone perl script.
#
#   ```sh
#   perlify [-f] [DEST] <<'EOF'
#   p -l 'print $F[0]'
#   EOF
#   perlify [-f] DEST 'PIPELINE'  # Also accept the command as an argument.
#   ```
#
# Read PIPELINE from stdin unless supplied as the second argument. Omit DEST (or use `-`) to print
# the script. PIPELINE is tokenized with zsh's own (z) rules, so quoting inside it behaves like the
# shell's. Alias names are expanded using the calling shell's aliases (normally loaded by .zshrc),
# before translator dispatch. Other shell expansions are never performed: `$.`, substitutions and
# globs stay literal. File operands are dropped, since the script reads its input (files or stdin)
# at runtime. DEST `-` prints the script instead of writing a file.
#
# p/shuffle `-R` supports fixed separators decoded by the same helper as p (including escaped
# characters, singleton character classes and noncapturing groups). Other regexes are rejected.
# All recognised fixed spellings retain native $/ and chomp semantics.
#
# Pipelines: cat (no switches), restricted awk/gawk (see README), rg `-P`/`-F` (`-v`, `-i`, `-w`,
# `-x`, multiple `-e`), GNU grep `-P`/`-F` (multiple `-e` with `-F`), GNU sed `-E` (see
# parse_sed_stage for its subset), GNU head and GNU/BSD tail (`-n` N, including `head -n -N` and
# `tail -n +N`), shuffle, and restricted p/perl stages. Aliases choose the executable before
# dispatch; head/ghead, grep/ggrep and sed/gsed must identify themselves as GNU via `--version`.
# Generated scripts need only Perl. Input is stdin or one runtime file. Only the first stage may
# have an original file operand (which is dropped). Boundaries buffer bytes in memory, so input must
# be finite. Compatible rg filters followed by a Perl `-n` loop fuse. rg/grep stages accept UTF-8
# text without NULs or BOMs and regexes shared by PCRE2 and Perl; recursive searching, binary
# handling, configuration files, colour, filenames, line numbers, multiline matching and replacement
# are not modeled. sed also expects UTF-8 and regexes with shared POSIX/Perl match semantics; see
# README for supported syntax. These text/input restrictions are preconditions, not validation code
# pasted into every generated script. Pipeline p/perl code may read `$.` and use ordinary variables,
# fields, prints, next/last, and simple top-level BEGIN/END initialisation/printing. Each stage has
# its own variable namespace and lifecycle. Do not modify `$.` or I/O globals, use explicit
# handles/input reads, process/file operations, dynamic code/symbols, modules, compilation changes,
# or `-i`. Names beginning _perlify_ are reserved. Shell pipefail/SIGPIPE behaviour and cross-process
# side effects are not modeled. Single-stage p/perl retains its existing capabilities.
#
# Needs p.zsh and shuffle.zsh sourced first, and `perlify-gen` next to this file.
#
# Adding a command: define `_perlify_<cmd>`, called with the stage's arguments, which sets the
# global array PL_GEN to the arguments for perlify-gen (or prints an error and returns non-zero if
# it can't translate the stage exactly). For a new command kind, set `PL_GEN=(--command KIND --
# "$@")` and register its parser/emitter in perlify-commands.pl. That file documents the
# stage/fragment contract. perlify-pipeline.pl owns composition and needs no new command cases.
# Function translators can also normalise into existing command kinds or Perl argv, as _perlify_p
# does.

typeset -g _PERLIFY_DIR=${${(%):-%x}:A:h}

_pl_err() { print -ru2 -- "perlify: $*" }

# Expands aliases on quoted shell tokens, before looking for pipeline operators. Do not source
# .zshrc here: it has interactive side effects, and the caller already holds its aliases. Functions
# deliberately remain command names. The caller owns PL_WORDS, PL_ALIAS_ACTIVE, PL_COMMAND_POSITION
# and PL_ALIAS_NEXT; recursion shares that state. An alias is disabled while expanding its
# replacement, just as in zsh (notably `rg='rg -P'`).
_pl_expand_aliases() {
  local word replacement eligible
  local -a replacement_words
  for word in "$@"; do
    eligible=$(( PL_COMMAND_POSITION || PL_ALIAS_NEXT ))
    PL_ALIAS_NEXT=0
    if (( ! ${PL_ALIAS_ACTIVE[$word]:-0} )) &&
       { (( ${+galiases[$word]} )) || (( eligible && ${+aliases[$word]} )); }; then
      if (( ${+galiases[$word]} )); then
        replacement=$galiases[$word]
      else
        replacement=$aliases[$word]
      fi
      replacement_words=("${(@z)replacement}")
      PL_ALIAS_ACTIVE[$word]=1
      _pl_expand_aliases "${replacement_words[@]}" || return
      PL_ALIAS_ACTIVE[$word]=0
      [[ $replacement == *[[:space:]] ]] && PL_ALIAS_NEXT=1
    else
      PL_WORDS+=("$word")
      case $word in
        '|'|';'|'&'|'&&'|'||'|'|&') PL_COMMAND_POSITION=1 ;;
        *) PL_COMMAND_POSITION=0 ;;
      esac
    fi
  done
  return 0
}

# `perl SWITCHES -e CODE [FILES]`: the generator takes perl's own argv.
_perlify_perl() { PL_GEN=(-- "$@") }

_perlify_rg() { PL_GEN=(--command rg -- "$@") }
_perlify_cat() { PL_GEN=(--command cat -- "$@") }
_perlify_awk() { PL_GEN=(--command awk -- "$@") }
_perlify_gawk() { PL_GEN=(--command awk -- "$@") }
_perlify_grep() { _pl_gnu_command grep "$@" }
_perlify_ggrep() { _pl_gnu_command grep "$@" }
_perlify_sed() { _pl_gnu_command sed "$@" }
_perlify_gsed() { _pl_gnu_command sed "$@" }

_pl_gnu_command() {
  local kind=$1 version
  shift
  version=$(command "$cmd" --version 2>/dev/null) || {
    _pl_err "$cmd must be GNU $kind (could not identify GNU $kind)"; return 1
  }
  [[ $version == *"(GNU $kind)"* ]] || {
    _pl_err "$cmd must be GNU $kind (BSD implementations are not supported)"; return 1
  }
  PL_GEN=(--command "$kind" -- "$@")
}

# Resolves through PATH after alias expansion. The executable's identity, rather than its spelling,
# decides support.
_pl_gnu_lines() {
  local kind=$1 version
  shift
  version=$(command "$cmd" --version 2>/dev/null) || {
    _pl_err "$cmd must be GNU $kind (could not identify GNU coreutils)"; return 1
  }
  [[ $version == "$kind (GNU coreutils)"* ]] || {
    _pl_err "$cmd must be GNU $kind (BSD implementations are not supported)"; return 1
  }
  PL_GEN=(--command "$kind" -- "$@")
}
_perlify_head() { _pl_gnu_lines head "$@" }
_perlify_ghead() { _pl_gnu_lines head "$@" }
_perlify_tail() { PL_GEN=(--command tail -- "$@") }
_perlify_gtail() { PL_GEN=(--command tail -- "$@") }

# Shares shuffle's option parser and Perl source; passes settings as data, never through the
# generator's environment.
_perlify_shuffle() {
  local -A o=() settings=()
  local mode=error trim=0 code rs k
  local -a files=()
  _shuffle_prepare "$@" || return
  PL_GEN=(--command shuffle -- "$rs" "$code" $#settings)
  for k in ${(k)settings}; do
    PL_GEN+=("$k" "$settings[$k]")
  done
  PL_GEN+=("${files[@]}")
}

# `p [SWITCHES] CODE [FILES]`: rebuilds the argv using p's own parser.
_perlify_p() {
  local -a args=() flags=() files=()
  local rs= has_rs=0 has_0=0 fs= nl=0 inplace= ip=0 code
  _p_parse "$@"
  PL_GEN=()
  # The prelude only goes into the script if the code uses it.
  [[ $code == *'once('* ]] &&
    PL_GEN+=(--prelude \
      $'# once(EXPR) is true only for the first flip-flop range (from p).\n'$_P_PRELUDE)
  if (( has_rs )); then
    (( has_0 )) && { _pl_err "p -R can't be combined with -0"; return 1 }
    PL_GEN+=(--p-record-sep "$rs" --p-field-sep "$fs")
    (( nl )) && PL_GEN+=(--p-chomp)
    (( ip )) && flags+=("-i$inplace")
    PL_GEN+=(-- -n "${flags[@]}" -e "$code")
  else
    PL_GEN+=(-- -an "${args[@]}" -e "$code")
  fi
  PL_GEN+=("${files[@]}")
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
  (( $# <= 2 )) || \
    { print -u2 "usage: perlify [-f] [DEST ['PIPELINE']] (otherwise reads command from stdin)"; return 2 }
  local dest=${1:--} pipeline w s cmd
  if (( $# == 2 )); then
    pipeline=$2
  else
    pipeline=$(cat) || return
  fi
  local -a words cur=() stages=() sw
  local -a PL_GEN generator_args=()
  local -a PL_WORDS=()
  local -A PL_ALIAS_ACTIVE=()
  local PL_COMMAND_POSITION=1 PL_ALIAS_NEXT=0

  # Split into stages on unquoted `|`. Tokens still carry their quotes here, so a quoted '|' or '>'
  # is not an operator.
  _pl_expand_aliases "${(@z)pipeline}" || return
  words=("${PL_WORDS[@]}")
  for w in $words '|'; do
    case $w in
      '|')
        (( $#cur )) || { _pl_err "empty pipeline stage"; return 1 }
        stages+=("${(j: :)cur}"); cur=() ;;
      ';'|'&'|'&&'|'||'|'|&'|'('|')'|'<'*|'>'*|[0-9]##['<>']*)
        _pl_err \
          "shell syntax '$w' is not supported (drop redirections: the script reads its input at runtime)"
        return 1 ;;
      *) cur+=($w) ;;
    esac
  done
  for s in "${stages[@]}"; do
    sw=(${(z)s})
    sw=("${(@Q)sw}")
    cmd=$sw[1]
    if (( ! $+functions[_perlify_$cmd] )); then
      local -a have=(${(k)functions[(I)_perlify_*]})
      have=(${have#_perlify_})
      _pl_err "no translator for '$cmd' (have: ${(j:, :)have})"
      return 1
    fi
    _perlify_$cmd "${(@)sw[2,-1]}" || return
    if (( $#stages > 1 )); then
      generator_args+=(--stage $#PL_GEN "${PL_GEN[@]}")
    else
      generator_args=("${PL_GEN[@]}")
    fi
  done
  (( $#stages > 1 )) && generator_args=(--pipeline "${generator_args[@]}")

  local text
  text=$(perl $_PERLIFY_DIR/perlify-gen --from $pipeline "${generator_args[@]}") || return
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
