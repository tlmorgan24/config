# Remember Ghostty's and kitty's directories separately, even when their last window is closed
# before the app quits. Only restore on the first shell in a new app process, and only if it starts
# in home: new tabs/splits and launches into a non-home folder keep their given directory.
() {
  [[ -o interactive && -n "$TTY" && -z "$_CONFIG_SHELL_WORKER" \
    && -z "$SSH_CONNECTION" && "$TERM_PROGRAM" != vscode ]] || return 0
  local terminal
  if [[ "$TERM_PROGRAM" == ghostty ]]; then
    terminal=ghostty
  elif [[ -n "$KITTY_WINDOW_ID" ]]; then
    terminal=kitty
  else
    return 0
  fi

  # A nested zsh (or sourcing .zshrc again) must not restore or save independently. Include the
  # shell's PID, as terminal numbers can be reused after a window closes.
  if [[ "$_CONFIG_TERMINAL_DIRECTORY_TTY" == "$TTY" ]] \
    && kill -0 "${_CONFIG_TERMINAL_DIRECTORY_PID:-0}" 2>/dev/null; then
    return 0
  fi

  # cmdlog sits between the app and zsh, so walk ancestors rather than assuming the parent is the
  # terminal. Include its start time to distinguish a later process that reuses the same PID.
  local pid=$$ parent executable session started
  while (( pid > 1 )); do
    IFS=$' \t' read -r parent executable <<< "$(command ps -p "$pid" -o ppid= -o comm= 2>/dev/null)"
    [[ "$parent" == <-> && -n "$executable" ]] || return 0
    if [[ "${executable:t:l}" == "$terminal" ]]; then
      started=$(command ps -p "$pid" -o lstart= 2>/dev/null) || return 0
      session="$pid $started"
      break
    fi
    pid=$parent
  done
  [[ -n "$session" ]] || return 0

  local state_dir="${XDG_STATE_HOME:-$HOME/.local/state}/terminal-directory"
  (umask 077; command mkdir -p -- "$state_dir") 2>/dev/null || return 0
  typeset -g _terminal_directory_file="$state_dir/$terminal-directory"

  # Atomic replacement prevents another window from reading a partially written path. NUL
  # termination preserves even directory names containing newlines; never evaluate saved text.
  _terminal_directory_write() (
    umask 077
    local temporary="$1.$$.tmp"
    { builtin print -rn -- "$2"$'\0' >| "$temporary" \
      && command mv -f -- "$temporary" "$1" } 2>/dev/null
    local ret=$?
    (( ret == 0 )) || command rm -f -- "$temporary" 2>/dev/null
    return $ret
  )

  local previous_session saved_directory
  { IFS= read -r -d '' previous_session < "$state_dir/$terminal-session" } 2>/dev/null
  if [[ "$previous_session" != "$session" ]]; then
    if [[ "${PWD:A}" == "${HOME:A}" ]] \
      && { IFS= read -r -d '' saved_directory < "$_terminal_directory_file" } 2>/dev/null \
      && [[ "$saved_directory" == /* && -d "$saved_directory" ]]; then
      builtin cd -- "$saved_directory" 2>/dev/null
    fi
    _terminal_directory_write "$state_dir/$terminal-session" "$session"
  fi

  export _CONFIG_TERMINAL_DIRECTORY_TTY=$TTY _CONFIG_TERMINAL_DIRECTORY_PID=$$
  _terminal_directory_save() {
    (( ZSH_SUBSHELL == 0 )) || return 0  # Ignore e.g. `$(cd elsewhere; some-command)`.
    _terminal_directory_write "$_terminal_directory_file" "$PWD"
    return 0
  }
  autoload -Uz add-zsh-hook
  add-zsh-hook chpwd _terminal_directory_save
  add-zsh-hook zshexit _terminal_directory_save
  _terminal_directory_save
}
