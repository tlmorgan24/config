# Auto-pair quotes and brackets (typing " inserts "", typing the closing " skips over it, backspace
# between "" deletes both), after `brew install zsh-autopair`. It normally binds those keys (and
# backspace) itself, which would replace the selection-aware typing/backspace widgets below, so stop
# it binding anything and call its widgets from those instead. Its fallback widgets are set to zle's
# own, since mine (which would otherwise be picked up) call autopair's.
AUTOPAIR_INHIBIT_INIT=1
AUTOPAIR_SPC_WIDGET=self-insert
AUTOPAIR_BKSPC_WIDGET=backward-delete-char
source /opt/homebrew/share/zsh-autopair/autopair.zsh
zle -N autopair-insert
zle -N autopair-close
zle -N autopair-delete

# The shortcuts below make editing the current terminal command resemble the behaviour of
# non-terminal text editors. They are coded based off either:
#   - The exact key sequences Ghostty & VS Code send when pressing the shortcuts at the time of
#     writing (so far, both always agree with each other, but may not work with other
#     terminals/configs).
#   - For key sequences intercepted by the app/terminal before reaching the command-line program,
#     explicitly provided keybindings in VS Code's keybindings.json and Ghostty's config.ghostty

# Do not consider '/' as part of a word (word splitting is not impacted). E.g. if command populated
# with folder/subfolder/file123.txt, deleting word becomes folder/subfolder/.
WORDCHARS=${WORDCHARS//\//}

# Shift+left: selects previous character.
select-backward-char() {
  if (( ! REGION_ACTIVE )); then
    MARK=$CURSOR
  fi
  REGION_ACTIVE=1
  zle backward-char
}

zle -N select-backward-char
bindkey $'\e[1;2D' select-backward-char

# Shift+right: selects next character.
select-forward-char() {
  if (( ! REGION_ACTIVE )); then
    MARK=$CURSOR
  fi
  REGION_ACTIVE=1
  zle forward-char
}

zle -N select-forward-char
bindkey $'\e[1;2C' select-forward-char

# Alt+shift+left: selects previous word.
select-backward-word() {
  if (( ! REGION_ACTIVE )); then
    MARK=$CURSOR
  fi
  REGION_ACTIVE=1
  zle backward-word
}

zle -N select-backward-word
bindkey $'\e[1;4D' select-backward-word

# Alt+shift+right: selects next word.
select-forward-word() {
  if (( ! REGION_ACTIVE )); then
    MARK=$CURSOR
  fi
  REGION_ACTIVE=1
  zle forward-word
}

zle -N select-forward-word
bindkey $'\e[1;4C' select-forward-word

# Cmd+shift+left: selects to beginning of current line.
select-backward-line() {
  if (( ! REGION_ACTIVE )); then
    MARK=$CURSOR
  fi
  local line_start=${BUFFER[1,$CURSOR]##*$'\n'}
  local target=$(( CURSOR - ${#line_start} ))
  CURSOR=$target
  REGION_ACTIVE=1
}

zle -N select-backward-line
bindkey $'\e[1;10D' select-backward-line

# Cmd+shift+right: selects to end of current line.
select-forward-line() {
  if (( ! REGION_ACTIVE )); then
    MARK=$CURSOR
  fi
  local after_cursor=${BUFFER[$((CURSOR + 1)),-1]}
  local line_end=${after_cursor%%$'\n'*}
  local target=$(( CURSOR + ${#line_end} ))
  CURSOR=$target
  REGION_ACTIVE=1
}

zle -N select-forward-line
bindkey $'\e[1;10C' select-forward-line

# Shift+up: selects up a line (or to the start of the command if already on the first line).
select-up-line() {
  if (( ! REGION_ACTIVE )); then
    MARK=$CURSOR
  fi
  REGION_ACTIVE=1
  local old=$CURSOR
  zle up-line
  if (( CURSOR == old )); then
    CURSOR=0
  fi
}

zle -N select-up-line
bindkey $'\e[1;2A' select-up-line

# Shift+down: selects down a line (or to the end of the command if already on the last line).
select-down-line() {
  if (( ! REGION_ACTIVE )); then
    MARK=$CURSOR
  fi
  REGION_ACTIVE=1
  local old=$CURSOR
  zle down-line
  if (( CURSOR == old )); then
    CURSOR=${#BUFFER}
  fi
}

zle -N select-down-line
bindkey $'\e[1;2B' select-down-line

# Cmd+shift+up: selects to beginning of the whole command.
select-to-beginning-of-command() {
  if (( ! REGION_ACTIVE )); then
    MARK=$CURSOR
  fi
  REGION_ACTIVE=1
  CURSOR=0
}

zle -N select-to-beginning-of-command
bindkey $'\e[1;10A' select-to-beginning-of-command

# Cmd+shift+down: selects to end of the whole command.
select-to-end-of-command() {
  if (( ! REGION_ACTIVE )); then
    MARK=$CURSOR
  fi
  REGION_ACTIVE=1
  CURSOR=${#BUFFER}
}

zle -N select-to-end-of-command
bindkey $'\e[1;10B' select-to-end-of-command

# Deletes the active selection (helper for the widgets below).
delete-active-selection() {
  local start=$MARK
  local end=$CURSOR

  if (( start > end )); then
    local tmp=$start
    start=$end
    end=$tmp
  fi

  BUFFER="${BUFFER[1,start]}${BUFFER[end+1,-1]}"
  CURSOR=$start
  REGION_ACTIVE=0
}

# Backspace: deletes selection if there is one, otherwise deletes previous character.
delete-selection-or-backspace() {
  if (( REGION_ACTIVE )); then
    delete-active-selection
    zle redisplay
  else
    # backward-delete-char, but also deletes the closing half of an empty pair, e.g. `"|"`.
    zle autopair-delete
  fi
}

zle -N delete-selection-or-backspace
bindkey '^?' delete-selection-or-backspace

# Typing wraps a non-empty selection in opening punctuation; otherwise replaces the selection
# and inserts the typed character (auto-paired for quotes and brackets).
self-insert-or-replace-selection() {
  local closing
  case $KEYS in
    '(') closing=')' ;; '[') closing=']' ;; '{') closing='}' ;;
    "'") closing="'" ;; '"') closing='"' ;; '`') closing='`' ;;
  esac
  if (( REGION_ACTIVE && MARK != CURSOR )) && [[ -n $closing ]]; then
    local first=$(( MARK < CURSOR ? MARK : CURSOR ))
    local last=$(( MARK > CURSOR ? MARK : CURSOR ))
    local target=$(( last + 2 ))
    BUFFER="${BUFFER[1,first]}${KEYS}${BUFFER[first+1,last]}${closing}${BUFFER[last+1,-1]}"
    CURSOR=$target
    MARK=$target
    REGION_ACTIVE=0
    return
  fi
  if (( REGION_ACTIVE )); then
    delete-active-selection
  fi
  if [[ -n ${AUTOPAIR_PAIRS[$KEYS]} ]]; then
    # Opening character (quotes, brackets, and space, which pairs to `{ | }` inside brackets)
    zle autopair-insert
  elif (( ${${(v)AUTOPAIR_PAIRS}[(Ie)$KEYS]} )); then
    zle autopair-close  # Closing bracket
  else
    zle self-insert
  fi
}

zle -N self-insert-or-replace-selection
bindkey -R ' '-'~' self-insert-or-replace-selection  # Printable ASCII characters

# Left: collapses the selection if there is one, otherwise moves cursor left by one character.
left-or-cancel-selection() {
  if (( REGION_ACTIVE )); then
    # Collapse to the left edge of the selection.
    if (( CURSOR > MARK )); then
      CURSOR=$MARK
    fi
    REGION_ACTIVE=0
    zle redisplay
  else
    zle backward-char
  fi
}

zle -N left-or-cancel-selection
bindkey $'\e[D' left-or-cancel-selection

# Right: collapses the selection if there is one, otherwise moves cursor right by one character.
right-or-cancel-selection() {
  if (( REGION_ACTIVE )); then
    # Collapse to the right edge of the selection.
    if (( CURSOR < MARK )); then
      CURSOR=$MARK
    fi
    REGION_ACTIVE=0
    zle redisplay
  else
    zle forward-char
  fi
}

zle -N right-or-cancel-selection
bindkey $'\e[C' right-or-cancel-selection

# Alt+left: moves back one word, cancelling any selection.
backward-word-cancel-selection() {
  REGION_ACTIVE=0
  zle backward-word
}

zle -N backward-word-cancel-selection
bindkey $'\eb' backward-word-cancel-selection

# Alt+right: moves forward one word, cancelling any selection.
forward-word-cancel-selection() {
  REGION_ACTIVE=0
  zle forward-word
}

zle -N forward-word-cancel-selection
bindkey $'\ef' forward-word-cancel-selection

# Cmd+left: moves to start of line, cancelling any selection.
beginning-of-line-cancel-selection() {
  REGION_ACTIVE=0
  zle beginning-of-line
}

zle -N beginning-of-line-cancel-selection
bindkey $'^A' beginning-of-line-cancel-selection

# Cmd+right: moves to end of line, cancelling any selection.
end-of-line-cancel-selection() {
  REGION_ACTIVE=0
  zle end-of-line
}

zle -N end-of-line-cancel-selection
bindkey $'^E' end-of-line-cancel-selection

# Up: cancels any selection, then moves up a line (or to the previous history entry if on the first
# line).
up-cancel-selection() {
  REGION_ACTIVE=0
  zle up-line-or-history
}

zle -N up-cancel-selection
bindkey $'\e[A' up-cancel-selection
bindkey $'\eOA' up-cancel-selection

# Down: cancels any selection, then moves down a line (or to the next history entry if on the last
# line).
down-cancel-selection() {
  REGION_ACTIVE=0
  zle down-line-or-history
}

zle -N down-cancel-selection
bindkey $'\e[B' down-cancel-selection
bindkey $'\eOB' down-cancel-selection

# Cmd+up: moves to start of the whole command (not just the current line), cancelling any selection.
beginning-of-command() {
  REGION_ACTIVE=0
  CURSOR=0
}

zle -N beginning-of-command
bindkey $'\e[1;9A' beginning-of-command

# Cmd+down: moves to end of the whole command, cancelling any selection.
end-of-command() {
  REGION_ACTIVE=0
  CURSOR=${#BUFFER}
}

zle -N end-of-command
bindkey $'\e[1;9B' end-of-command

# Cmd+backspace: deletes from cursor to beginning of current line (regardless of active selection).
delete-backward-line() {
  local line_start=${BUFFER[1,$CURSOR]##*$'\n'}
  local count=${#line_start}
  if (( count > 0 )); then
    # Computed before assigning BUFFER, since that clamps CURSOR to the new length if the cursor was
    # at the end.
    local target=$(( CURSOR - count ))
    BUFFER="${BUFFER[1,$target]}${BUFFER[$((CURSOR + 1)),-1]}"
    CURSOR=$target
  fi
}

zle -N delete-backward-line
bindkey $'^U' delete-backward-line

# Cmd+c: copy active selection to clipboard. In Ghostty / VS Code, I actually only send if press
# cmd+shift+c, because cmd+c is already used by them to mean copy TERMINAL's selection (e.g.
# following mouse drag) rather than ZSH's.
copy-selection-to-clipboard() {
  if (( REGION_ACTIVE )); then
    local start=$MARK
    local end=$CURSOR

    if (( start > end )); then
      local tmp=$start
      start=$end
      end=$tmp
    fi

    print -rn -- "${BUFFER[start+1,end]}" | pbcopy
  fi
}

zle -N copy-selection-to-clipboard
bindkey $'\e[99;9u' copy-selection-to-clipboard

# Cmd+x: cut active selection to clipboard.
cut-selection-to-clipboard() {
  if (( REGION_ACTIVE )); then
    local start=$MARK
    local end=$CURSOR

    if (( start > end )); then
      local tmp=$start
      start=$end
      end=$tmp
    fi

    print -rn -- "${BUFFER[start+1,end]}" | pbcopy

    BUFFER="${BUFFER[1,start]}${BUFFER[end+1,-1]}"
    CURSOR=$start
    REGION_ACTIVE=0
  fi
}

zle -N cut-selection-to-clipboard
bindkey $'\e[120;9u' cut-selection-to-clipboard

# Cmd+e: edits the command line in `$EDITOR`. Zsh's temp file ends in .zsh, so Vim highlights it as
# zsh. Saving and quitting puts the edited text back on the command line, without running it. With a
# selection active, only the selection is edited. Vim then colours it exactly as the command line is
# coloured (see ~/.vim/plugin/zsh-command-line.vim), given this shell's context in
# `$ZSH_HIGHLIGHT_CONTEXT`. Vim starts in normal mode at the cursor (zsh's edit-command-line puts it
# there), or in insert mode if the command line is empty (see ~/.vim/plugin/insert-when-empty.vim).
#
# Vim leaves the terminal's default cursor shape (a block in Ghostty), so put back the line the
# prompt has (as in _vscode_reset_cursor_precmd in ~/.zshrc).
autoload -Uz edit-command-line
edit-command-line-highlighted() {
  local REPLY
  if ! _save_highlight_context; then
    edit-command-line
    print -n '\e[5 q'
    return
  fi
  local context=$REPLY
  {
    local -x ZSH_HIGHLIGHT_CONTEXT=$context
    edit-command-line
  } always {
    command rm -f -- $context
    print -n '\e[5 q'
  }
}

zle -N edit-command-line-highlighted
bindkey $'\e[101;9u' edit-command-line-highlighted

# Bind redo (undo is already the response to '^_', so needs no binding).
bindkey '^[/' redo

# The parser is shared with VS Code, Vim and Claude. ZLE counts characters, rather than bytes or
# JavaScript UTF-16 units, so the bridge converts both ways.
typeset -g _TEXT_EDITING_BRIDGE="${${(%):-%N}:A:h:h}/.local/share/text-editing/bridge.js"
typeset -ga _wrap_selection_stack=()
typeset -g _wrap_selection_buffer=''
typeset -g _wrap_selection_state=''

wrap-selection-expand() {
  local current="$CURSOR $MARK $REGION_ACTIVE"
  if [[ $BUFFER != $_wrap_selection_buffer || $current != $_wrap_selection_state ]]; then
    _wrap_selection_stack=()
  fi
  local anchor=$CURSOR
  (( REGION_ACTIVE )) && anchor=$MARK
  local result
  result=$(print -rn -- "$BUFFER" | command node "$_TEXT_EDITING_BRIDGE" --shell "$CURSOR" "$anchor") || return
  [[ -n $result ]] || return
  local -a bounds=(${=result})
  _wrap_selection_stack+=("$current")
  if (( MARK > CURSOR && REGION_ACTIVE )); then
    MARK=$bounds[2]
    CURSOR=$bounds[1]
  else
    MARK=$bounds[1]
    CURSOR=$bounds[2]
  fi
  REGION_ACTIVE=1
  _wrap_selection_buffer=$BUFFER
  _wrap_selection_state="$CURSOR $MARK $REGION_ACTIVE"
}

wrap-selection-shrink() {
  if [[ $BUFFER != $_wrap_selection_buffer || "$CURSOR $MARK $REGION_ACTIVE" != $_wrap_selection_state ]]; then
    _wrap_selection_stack=()
  fi
  (( ${#_wrap_selection_stack} )) || return 0
  local -a previous=(${=_wrap_selection_stack[-1]})
  _wrap_selection_stack[-1]=()
  CURSOR=$previous[1]
  MARK=$previous[2]
  REGION_ACTIVE=$previous[3]
  _wrap_selection_state="$CURSOR $MARK $REGION_ACTIVE"
}

zle -N wrap-selection-expand
zle -N wrap-selection-shrink
bindkey $'\e[1;7A' wrap-selection-expand
bindkey $'\e[1;7B' wrap-selection-shrink

# Observe each displayed state so moving away and back invalidates history, while copying leaves
# it available. Always succeed so other redraw hooks still run.
_wrap_selection_check() {
  if [[ $BUFFER != $_wrap_selection_buffer || "$CURSOR $MARK $REGION_ACTIVE" != $_wrap_selection_state ]]; then
    _wrap_selection_stack=()
  fi
  return 0
}
autoload -Uz add-zle-hook-widget
add-zle-hook-widget line-pre-redraw _wrap_selection_check
