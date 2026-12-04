# Set up command recording with cmdlog. See the top of ~/.zshrc for how cmdlog gets started. The
# hooks below print invisible "markers" telling cmdlog where each command's output starts and ends.
# Each marker contains a secret only this shell and its cmdlog know, so program output can't fake
# one. cmdlog removes the markers before passing output on to the terminal.

# Keep the secret as an unexported variable, so programs run from this shell never see it.
if [[ -n "$CMDLOG_SECRET" ]]; then
  typeset -g _cmdlog_secret="$CMDLOG_SECRET"
  unset CMDLOG_SECRET
fi

if [[ -n "$_cmdlog_secret" ]]; then
  # zsh prints PROMPT_EOL_MARK and padding before precmd to preserve output without a final newline.
  # End output capture before that housekeeping, whose carriage returns would otherwise erase the
  # last line in the preview. `%{...%}` keeps the invisible marker out of zsh's prompt width
  # calculation. Preserve a custom or empty eol mark.
  typeset _cmdlog_prompt_marker=$'%{\e]7777;'"$_cmdlog_secret;prompt"$'\a%}'
  if [[ ${PROMPT_EOL_MARK-} != "$_cmdlog_prompt_marker"* ]]; then
    PROMPT_EOL_MARK="$_cmdlog_prompt_marker${PROMPT_EOL_MARK-%B%S%#%s%b}"
  fi
  unset _cmdlog_prompt_marker

  # Percent-encodes the characters that can't appear inside a marker: ';' separates its fields, BEL
  # ends it, ESC could start another escape sequence, and the terminal would turn a newline into
  # `\r\n`. Result goes in `$REPLY`.
  _cmdlog_encode() {
    REPLY=${1//\%/%25}
    REPLY=${REPLY//;/%3B}
    REPLY=${REPLY//$'\a'/%07}
    REPLY=${REPLY//$'\e'/%1B}
    REPLY=${REPLY//$'\n'/%0A}
    REPLY=${REPLY//$'\r'/%0D}
  }

  # Runs just before each command, with `$1` as the command exactly as typed.
  _cmdlog_preexec() {
    local REPLY dir
    _cmdlog_encode "$PWD"
    dir=$REPLY
    _cmdlog_encode "$1"
    print -rn -- $'\e]7777;'"$_cmdlog_secret;start;$dir;$REPLY"$'\a'
    _cmdlog_running=1
  }

  # Runs just before each prompt, so `$?` is still the exit status of the command that just
  # finished. Also runs before the first prompt, and after pressing enter on an empty line, when no
  # command ran.
  _cmdlog_precmd() {
    local cmd_status=$?
    if (( _cmdlog_running )); then
      print -rn -- $'\e]7777;'"$_cmdlog_secret;end;$cmd_status"$'\a'
      _cmdlog_running=0
    fi
    # Leave `$?` as it was for the other precmd hooks (e.g. starship's, which shows the status).
    return $cmd_status
  }

  # Put these hooks first, so the output cmdlog captures doesn't include what other hooks print.
  preexec_functions=(_cmdlog_preexec ${preexec_functions:#_cmdlog_preexec})
  precmd_functions=(_cmdlog_precmd ${precmd_functions:#_cmdlog_precmd})
fi

# ctrl+r: search the recorded history (replacing fzf's own ctrl+r, set up in ~/.zsh/fzf/config.zsh).
# Shows each distinct command once (its most recent run), and previews its directory, time, exit
# status and output. Press enter to insert the command at the cursor (not run it), so e.g. `cmd1 &&
# <ctrl+r>` can find cmd2 to follow cmd1. The search starts empty, rather than with what's already
# typed (unlike fzf's ctrl+r).
if (( $+commands[cmdlog] )); then
  cmdlog-history-widget() {
    # Whether the list starts with its commands coloured like the command line (the preview always
    # is). Off, as colouring takes ~2ms per command, and the history only grows (~13 distinct
    # commands a day, so ~10s for a year's worth), and this would be paid every time the list is
    # (re)loaded. ctrl+t toggles it.
    local colour_rows=0
    # Pressing ctrl+r again toggles between all commands and only those run in the current directory
    # (like atuin), and ctrl+t toggles colouring the list's commands. Both reload the list. The
    # header shows which directory is shown, and the help colours enabled toggles green (see
    # _fzf_help). In `$CMDLOG_HISTORY_STATE`, `here` exists while it's this directory, and `colour`
    # while colouring. (fzf runs this in a new shell, in this directory. The header is set with the
    # `:` form, as the last action, so a directory name containing brackets can't break it. Setting
    # CMDLOG_HIGHLIGHT to nothing stops cmdlog colouring.)
    local toggle=(
      '[[ $FZF_KEY == ctrl-r ]] && flag=here || flag=colour'
      '[[ -e $CMDLOG_HISTORY_STATE/$flag ]] && rm $CMDLOG_HISTORY_STATE/$flag || touch $CMDLOG_HISTORY_STATE/$flag'
      'args= header="all directories" env='
      '[[ -e $CMDLOG_HISTORY_STATE/here ]] && args=--here header="${PWD/#$HOME/~}"'
      '[[ -e $CMDLOG_HISTORY_STATE/colour ]] || env="CMDLOG_HIGHLIGHT= "'
      'echo "execute-silent(python3 \"\$FZF_SEARCH_HELPER\" set-source \"${env}cmdlog search $args\")+reload(python3 \"\$FZF_SEARCH_HELPER\" query)+change-header:$header"'
    )
    local FZF_OPTS=(  # fzf options specific to this widget, in addition to FZF_DEFAULT_OPTS
      --delimiter=$'\t'  # cmdlog search gives `id<TAB>time<TAB>status<TAB>command`.
      --with-nth=2..  # Hide the id.
      # Only search the command (fields counted after `--with-nth`, so the 3rd shown field).
      --nth=3..
      --accept-nth=1  # Only output the id.
      --ansi  # Preserve colours.
      --scheme=history
      --layout=default  # Newest commands nearest the command line
      --preview='cmdlog show {1}'
      --preview-window=up,50%,sharp,wrap
      --header='all directories'
      --bind="ctrl-r,ctrl-t:transform:${(j:; :)toggle}"
    )
    local hints=(
      'export FZF_HELP_ACTIVE_KEYS='
      '[[ -e $CMDLOG_HISTORY_STATE/here ]] || FZF_HELP_ACTIVE_KEYS+="|ctrl+r|"'
      '[[ -e $CMDLOG_HISTORY_STATE/colour ]] && FZF_HELP_ACTIVE_KEYS+="|ctrl+t|"'
    )
    local reply REPLY
    _fzf_help -c "${(j:; :)hints}" ctrl+r 'all directories' ctrl+s 'search mode' ctrl+i insensitive \
      ctrl+t highlight \
      shift+up/down 'scroll output' \
      alt+z 'wrap output' enter insert esc quit
    FZF_OPTS+=($reply --bind="ctrl-r,ctrl-t:+transform-border-label:$REPLY")
    _fzf_search_mode_opts
    FZF_OPTS+=($reply)
    # cmdlog colours the commands (in the list and the preview) as they're coloured on the command
    # line, using ~/.zsh/highlighting/highlight-commands.zsh, which needs this shell's context.
    local context
    _save_highlight_context || return
    context=$REPLY
    local -x CMDLOG_HISTORY_STATE
    {
      CMDLOG_HISTORY_STATE=$(mktemp -d) || return
      (( colour_rows )) && touch $CMDLOG_HISTORY_STATE/colour
      # Export for cmdlog, including when run by fzf.
      local -x \
        CMDLOG_HIGHLIGHT="zsh -f ${(q)HOME}/.zsh/highlighting/highlight-commands.zsh ${(q)context}"
      local id
      local source='cmdlog search'
      (( colour_rows )) || source='CMDLOG_HIGHLIGHT= cmdlog search'
      id=$(_fzf_search "$source" 4.. history "${FZF_OPTS[@]}")
      if [[ -n "$id" ]]; then
        LBUFFER+=$(cmdlog get "$id")  # Leave the cursor after the inserted command.
      fi
    } always {
      command rm -f -- $context
      [[ -n $CMDLOG_HISTORY_STATE ]] && command rm -r -- $CMDLOG_HISTORY_STATE
    }
    zle reset-prompt
  }

  zle -N cmdlog-history-widget
  # fzf binds ctrl+r in all three of these keymaps, so replace it in all of them (not just the
  # current one).
  bindkey -M emacs '^R' cmdlog-history-widget
  bindkey -M viins '^R' cmdlog-history-widget
  bindkey -M vicmd '^R' cmdlog-history-widget
fi

# Ghostty, kitty and VS Code only set up their shell integration (e.g. Ghostty's
# click-to-move-cursor) automatically in the shell they start themselves, which cmdlog replaced with
# this one, so set it up manually here.
if [[ -n "$CMDLOG_SESSION" ]]; then
  if [[ -n "$GHOSTTY_RESOURCES_DIR" ]]; then
    source "$GHOSTTY_RESOURCES_DIR/shell-integration/zsh/ghostty-integration"
  fi
  if [[ -n "$KITTY_INSTALLATION_DIR" ]]; then
    # kitty's script reads its options from this (unset once the first shell ran).
    export KITTY_SHELL_INTEGRATION=enabled
    autoload -Uz -- "$KITTY_INSTALLATION_DIR/shell-integration/zsh/kitty-integration"
    kitty-integration
    unfunction kitty-integration
  fi
  if [[ "$TERM_PROGRAM" == vscode && -r "$CMDLOG_VSCODE_RC" \
    && -z "$VSCODE_SHELL_INTEGRATION" ]]; then
    unset VSCODE_INJECTION  # Otherwise VS Code's script would source ~/.zshrc again.
    source "$CMDLOG_VSCODE_RC"
  fi
fi
