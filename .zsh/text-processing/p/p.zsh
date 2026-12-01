# Alias for `perl -ane`, while still allowing extra flags to be passed without `-e` swallowing them.
# Note, can still provide `-p` as a flag (effectively overwrites `-n`).
#
# Also accept `-R<sep>` for a custom record separator, acting as the record counterpart of `-F` and
# better alternative to perl's native `-0` flag: `<sep>` is always a perl regex, optionally written
# `/like this/`, so e.g. a literal | is `-R'\|'`. If separator is empty (`-R `), slurps each file as
# one record, like `-0777`. Other than this special case, `<sep>` must not be able to match an empty
# string.
#
# $/ for fixed separators retains native Perl semantics, including assignments affecting the next
# read. For variable regex separators, $/ is the current matched separator (undef for an
# unterminated tail) until user code assigns it. An explicit assignment (including local) switches
# subsequent reads to native Perl separator semantics, preserving buffered input. In END it is
# undef unless explicitly assigned. Both explicit chomp and -l use the current $/.
#
# With `-R`, `$_` keeps its separator unless `-l` is given. With `-l`, the separator is stripped
# from `$_` and put back by every print (including `-p`'s). This is the exact matched separator the
# record had, or nothing for a final unterminated record. In END blocks, `-l` prints end in `"\n"`
# instead. Explicit assignments to $\ (including local) disable these automatic updates for
# the rest of the invocation; local still restores the previous value when its scope ends.
#
# The inputted perl code can wrap a flip-flop operator with `once()` to only activate the first
# range rather than all ranges. E.g. `once(/START/ ... /END/)` is truthy from first record
# containing START to next record containing END (inclusive), and stays falsy thereafter even if
# START is seen again. Do not use two `once()`s in the same line of perl, as they would share state.
#
# My regex highlighter (in syntax-highlighting.zsh) parses these options too, to colour the regexes
# in them and the code, so update it to match if they change. The prototype forces scalar context;
# E0 marks the final true value. Define before compiling the user's code. Shared with shellify, which
# pastes it into generated scripts that use `once()`.
typeset -g _P_SEPARATOR_LIB="${${(%):-%x}:A:h}/../record-separator.pl"
typeset -g _P_INPUT_LIB="${${(%):-%x}:A:h}/p-input-separator.pl"
typeset -g _P_OUTPUT_LIB="${${(%):-%x}:A:h}/p-output-separator.pl"
typeset -g _P_SHELL_LIB="${${(%):-%x}:A:h}/p-shell.pl"
typeset -g _P_PRELUDE='sub once($){my $r=shift;my $k=join ":",(caller)[1,2];our %ONCE;return "" if $ONCE{$k};$ONCE{$k}=1 if $r=~/E0$/;$r}'

# The invocation builder is shared with standalone Zsh exports.
source "${${(%):-%x}:A:h}/p-command.sh"

_p_separator_kind() { perl "$_P_SEPARATOR_LIB" "$@" }

source "${${(%):-%x}:A:h}/../../shell-variables.zsh"

p() {
  setopt localoptions noallexport
  local _p_status _p_state
  _p_state=$(command mktemp -d "${TMPDIR:-/tmp}/config-p.XXXXXXXX") || return
  {
    (
      _config_shell_export_scalars
      export _CONFIG_P_CHANGES="$_p_state/changes"
      _p_run "$@"
    )
    _p_status=$?
    _config_shell_apply_changes "$_p_state/changes"
    return $_p_status
  } always {
    command rm -f -- "$_p_state/changes" "$_p_state/changes.tmp"
    command rmdir -- "$_p_state"
  }
}

