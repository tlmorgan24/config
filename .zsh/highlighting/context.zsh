# Saves the context ~/.zsh/highlighting/highlight-commands.zsh needs to colour commands as they're
# coloured on the command line (for my ctrl+r and cmd+e) to a new temp file, and puts its path in
# `$REPLY`. This is the shell's aliases, function names and options, as they decide how commands are
# coloured (e.g. without an alias, it's an unknown command, so red). Functions starting with _ are
# left out, as they're mostly completions. The caller deletes the file.
_save_highlight_context() {
  REPLY=$(mktemp) || return
  {
    alias -L
    local f
    # Not the ones named like completion functions (`_*`), bar those that aliases run (e.g. rm's
    # _rm_bin).
    for f in ${(u)${(k)functions:#_*}} ${(u)${(M)${(v)aliases%% *}:#_*}}; do
      (( $+functions[$f] )) && print -r -- "functions[${(q)f}]=:"
    done
    print -r -- "typeset -A zsyh_user_options=(${(@qkv)options})"
    # Which of grep, sed etc are GNU's, as found so far, so it needn't check again
    print -r -- "_zsh_highlight_regex_gnu=(${(@qkv)_zsh_highlight_regex_gnu})"
  } > $REPLY
}
