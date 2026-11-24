# Configure fzf.
#
# Without a `--height`, fzf uses the whole window, on the terminal's alternate screen (like vim and
# less), so resizing it works in any terminal, and closing it leaves the screen as it was. With one,
# it draws below the prompt instead, where a resize leaves the terminal to rewrap or crop its old
# frame, which fzf can't then find to clean up.
#
# Alt+z toggles wrapping the preview's long lines (as alt+z toggles wrapping in VS Code), in every
# tool with a preview. fzf can't scroll the preview sideways instead.
export FZF_DEFAULT_OPTS="\
--bind=alt-z:toggle-preview-wrap
--border=sharp
--layout=reverse
--tabstop=2
--info=hidden
--color=fg:#cdd6f4
--color=bg:#1e1e2e
--color=fg+:#cdd6f4
--color=bg+:#313244
--color=hl:#cba6f7
--color=hl+:#cba6f7
--color=prompt:#cba6f7
--color=pointer:#f38ba8
--color=marker:#a6e3a1
--color=spinner:#89dceb
--color=header:#89b4fa
--color=info:#a6adc8
--color=border:#585b70"

# Make fzf's own shortcuts and completion (set up by `source <(fzf --zsh)` below) use the whole
# window too, as they otherwise give fzf a 40% height (despite the name, this isn't only for tmux).
export FZF_TMUX_HEIGHT=100%

# Usage: `_fzf_help <key> <description> [<key> <description> ...]`
#
# Puts in `$reply` the fzf options to show the help for an fzf tool's keys at the top of its border,
# so each tool lists its keys in the same place. fzf runs ~/.zsh/fzf/fzf-help.zsh for the label when
# it starts and whenever the window is resized, to fit it to the width. The binding is added to
# (`+`) any other `start` actions the tool has (e.g. `zi`'s). The command to print the label is also
# put in `$REPLY`, for a tool whose help changes (e.g. `browse`'s).
#
# A description that depends on the tool's state (e.g. a toggle's, saying what pressing it switches
# to) can instead be a variable, written `$name`, which `<code>` sets from the state (e.g. from
# files the tool keeps it in), as fzf runs the code in a new shell before printing each label. The
# tool then also binds the toggle's key to print the label again, with
# `--bind=<key>:+transform-border-label:$REPLY`. Set FZF_HELP_ACTIVE_KEYS in the code passed with
# `-c` to colour matching keys as active.
_fzf_help() {
  local code=
  if [[ $1 == -c ]]; then
    code="$2; "
    shift 2
  fi
  local args=() arg
  for arg; do
    if [[ $arg =~ '^\$[a-z_]+$' ]]; then
      args+=(\"$arg\")  # Expanded by the shell fzf runs the code in
    else
      args+=(${(q)arg})
    fi
  done
  REPLY="${code}"'[[ -n $FZF_SEARCH_STATE && ! -e $FZF_SEARCH_STATE/case-sensitive ]] && export FZF_HELP_ACTIVE_KEYS="${FZF_HELP_ACTIVE_KEYS:-}|⌃i|"; '"zsh -f ${(q)HOME}/.zsh/fzf/fzf-help.zsh ${(j: :)args}"
  reply=(
    --border-label-pos=3
    --bind="start,resize:+transform-border-label:$REPLY"
  )
}

# Puts in `$reply` the fzf options for ctrl+s to cycle the search mode between fuzzy, words (each
# word exact, in any order), phrase (the whole query exact, spaces included), and regex. Ctrl+i
# toggles case insensitivity (on by default). The shared collector keeps the source streaming
# independently of query reloads; matching snapshots uses fzf's native matcher normally, its filter
# mode for case-sensitive matches, and ripgrep for regex. Search fields are the original TSV fields.
# Passing regexes to fd would mean another implementation and repeat traversals while typing;
# filtering cached rows shares the syntax across tools, at the cost of keeping a second copy of the
# source in memory. Ctrl+i and Tab are the same terminal key, so browse uses Ctrl+Space to mark
# entries instead.
_fzf_search() {
  python3 "$HOME/.zsh/fzf/fzf-search.py" run "$@"
}

_fzf_search_mode_opts() {
  local cycle=(
    'mode=fuzzy'
    '[[ $FZF_PROMPT == fuzzy* ]] && mode=words'
    '[[ $FZF_PROMPT == words* ]] && mode=phrase'
    '[[ $FZF_PROMPT == phrase* ]] && mode=regex'
    'echo "change-prompt($mode> )+trigger(change)"'
  )
  reply=(
    --ignore-case  # The shared matcher applies case-sensitive filtering before rows reach fzf.
    --prompt='fuzzy> '
    --bind="ctrl-s:transform:${(j:; :)cycle}"
    --bind="change:transform:zsh -f ${(q)HOME}/.zsh/fzf/fzf-search-mode.zsh --actions"
    --bind='load:+transform:python3 "$FZF_SEARCH_HELPER" poll'
    --bind="ctrl-i:execute-silent(python3 \"\$FZF_SEARCH_HELPER\" toggle-case)+trigger(change)+transform-border-label:$REPLY"
  )
}

# Additional fzf configuration for zoxide's `zi` command
#
# zoxide passes entries as `<score> <directory>`. We hide the score from the list, and keep only the
# directory as the searchable/displayed field. The score is still used for zoxide's ranking, which
# it uses to pass entries to fzf in rank order. `--with-nth=2..` hides zoxide's score (the first
# field). `--bind=start:change-nth(1)` overrides zoxide's default fzf config to ensure fzf searches
# the new 1st field.
#
# `--no-sort` prevents fzf from reordering the inputs based on fuzzy match score, because zoxide
# already passes the directories in its ranked order, and fzf's fuzzy score reordering would not
# consider the original ranking. `--exact` prevents fuzzy search, i.e., must be a substring rather
# than subsequence. This is needed because, with `--no-sort`, fzf will not change the ranking based
# on search likelihood. E.g. if have folders called "Downloads" and "was", with "Downloads" ranking
# higher, typing "was" (without `--exact`) would still match "Downloads" (because it still has the
# "was" subsequence), and "Downloads" would still take priority as a match, even though "was" is
# unlikely to refer to "Downloads".
#
# ~/.local/share/zoxide/preview displays the previewed directory's contents in a compact layout.
# zoxide normally uses `ls`, but its column formatting produces inconsistent spacing. `{2..}` is fzf
# syntax for passing the second field onward (i.e. pass the directory, not the score, to the
# preview).
#
# The help's options come last, so its `start` binding adds to the one above rather than being
# replaced by it. They're single-quoted, as zoxide splits these options like a shell would.
_fzf_help ⇧↑/↓ 'scroll preview' ⌥z 'wrap preview' enter choose esc quit
export _ZO_FZF_OPTS="$FZF_DEFAULT_OPTS
--exact
--no-sort
--cycle
--keep-right
--with-nth=2..
--bind='start:change-nth(1),ctrl-z:ignore,btab:up,tab:down'
--preview='\"\$HOME/.local/share/zoxide/preview\" \"\$FZF_PREVIEW_COLUMNS\" {2..}'
--preview-window=down,30%,sharp
--exit-0
${(pj:\n:)${(@qq)reply}}"

# Set options for fzf's own ctrl+R shortcut to fuzzy search through shell history (only used if
# cmdlog isn't installed, as otherwise my cmdlog-history-widget replaces it, see ~/.zsh/cmdlog.zsh).
export FZF_CTRL_R_OPTS="\
--with-nth=2..
--layout=default"

# Enable fzf's shortcuts (fzf is still runnable without this), after `brew install fzf` and option
# configuration.
source <(fzf --zsh)
