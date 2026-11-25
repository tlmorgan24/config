# Record every command (and its output) with my cmdlog program (source in the cmdlog/ folder of my
# config repo). It has to sit between the terminal and zsh, so this shell replaces itself with
# `cmdlog record`, which starts a new zsh (that re-reads this file, with CMDLOG_SESSION set so it
# doesn't do this again). Done first, so nothing below runs twice. If cmdlog can't record, it starts
# the shell anyway (unrecorded). To stop recording, delete ~/.local/bin/cmdlog.

# CMDLOG_SESSION is passed on to every program run from a recorded shell, including ones that open
# new terminals (e.g. a VS Code window opened with `code .`), whose terminals would then skip
# recording. So only trust it on the terminal it was set for, while the shell that set it is still
# running (so it's not fooled by a closed terminal's reused number).
if [[ -n "$CMDLOG_TTY" ]] && ! { [[ "$CMDLOG_TTY" == "$TTY" ]] \
  && kill -0 "$CMDLOG_PID" 2>/dev/null }; then
  unset CMDLOG_SESSION CMDLOG_TTY CMDLOG_PID
fi
if [[ -o interactive && -t 0 && -t 1 && "$TERM" != dumb && -z "$CMDLOG_SESSION" ]] \
  && (( $+commands[cmdlog] )); then
  # VS Code's shell integration script is in a temporary folder only known to this shell, so pass
  # its location on (see ~/.zsh/cmdlog.zsh).
  [[ -n "$VSCODE_ZDOTDIR" ]] && export CMDLOG_VSCODE_RC="$VSCODE_ZDOTDIR/.zshrc"
  exec cmdlog record "${commands[zsh]:-/bin/zsh}"
fi
# Note which terminal CMDLOG_SESSION belongs to, and this shell's process, for the check above in
# shells started later.
[[ -n "$CMDLOG_SESSION" && -z "$CMDLOG_TTY" ]] && export CMDLOG_TTY=$TTY CMDLOG_PID=$$

# Stop here for Claude Code's shell (i.e., the shell it uses to run its own commands), as otherwise
# my options/aliases below depart from its expected command behaviour and cause things to break.
[[ -n "$CLAUDECODE" ]] && return

setopt interactive_comments  # Interpret '#' as comment, even interactively (i.e. outside scripts).

# Use zsh's completion system, which completes each command's subcommands, flags and arguments (e.g.
# git branches), rather than just file and command names. Includes the completions Homebrew installs
# in its site-functions folder. zsh/complist, loaded first, provides the menu and colours below.
zmodload zsh/complist
autoload -Uz compinit
compinit
# Show matches as a menu, moved through with the arrow keys or Tab and Shift+Tab, with the current
# match highlighted and inserted.
zstyle ':completion:*' menu select
bindkey -M menuselect $'\e[Z' reverse-menu-complete  # Shift+Tab
# Complete paths as far as they are unambiguous, rather than one directory at a time.
zstyle ':completion:*' expand suffix
# Let lowercase letters also match uppercase ones, so `re<tab>` completes README.md, while uppercase
# letters still only match uppercase.
zstyle ':completion:*' matcher-list 'm:{[:lower:]}={[:upper:]}'
# Colour matches by file type, as eza (i.e. ls) does rather than zsh's default (e.g. red
# directories), and list them in groups under headings (e.g. aliases, functions and external
# commands).
zstyle ':completion:*' list-colors 'di=1;34' 'ln=36' 'ex=1;32'
zstyle ':completion:*' group-name ''
zstyle ':completion:*:descriptions' format '%F{yellow}%d%f'
# Cache the results of slow completions (e.g. brew's package names).
zstyle ':completion:*' use-cache on

# Completion puts a space after the completed word, which zsh removes again if the next character
# typed is ;, & or | (e.g. `git add README.md;`). Keep the space for & and |, so `git add RE<tab>&&`
# gives `git add README.md &&` rather than `git add README.md&&`.
ZLE_SPACE_SUFFIX_CHARS=$'&|'

# Freeze terminal modes, so zsh puts them back after every command instead of keeping whatever a
# command left behind. E.g. in `head -n 10 $(fzf) | bat`, fzf and less run at the same time: less
# saves fzf's raw mode as the mode to restore, so after it exits every later command's output
# stair-steps (no carriage return after newlines) and ctrl+c stops working. To change modes on
# purpose: `ttyctl -u; stty ...; ttyctl -f`.
ttyctl -f

# Configure command history.
HISTFILE=~/.zsh_history
HISTSIZE=10000
SAVEHIST=10000
# Write to history file on each command, instead of batching commands to write when shell is closed.
setopt INC_APPEND_HISTORY
setopt HIST_IGNORE_ALL_DUPS  # Discard older duplicate commands in in-memory history.
setopt HIST_SAVE_NO_DUPS  # Discard older duplicate commands when saving to history file.
# If, despite the above, there are still duplicates, do not show them in history search (otherwise
# pain to scroll back to find the command you want).
setopt HIST_FIND_NO_DUPS

# Set the editor.
export EDITOR=vim
export VISUAL=vim

# Use emacs-style line editing (e.g. ctrl+_ to undo, sent by cmd+z). Zsh picks vi mode instead if
# `$EDITOR` or `$VISUAL` contains "vi" when it starts, which happens in shells started by programs
# that inherited them from this file (e.g. VS Code opened with `code .`).
bindkey -e

eval "$(starship init zsh)"  # After `brew install starship`

# Succeeds if exit status `$1` means the command was suspended (e.g. with ctrl+z) rather than
# finished. Such a status is 128 + the number of the signal that stopped it (e.g. 146 for SIGTSTP,
# number 18 on macOS).
_is_suspended_status() {
  (( $1 > 128 )) && [[ ${signals[$1 - 127]} == (TSTP|TTIN|TTOU|STOP) ]]
}

# After a command is suspended, show starship's "suspended" profile (see starship.toml) instead of
# the usual prompt, which would show the status like a failure. Starship's prompt command gets
# `$_starship_profile`, empty unless suspended.
PROMPT=${PROMPT/" prompt --terminal-width"/" prompt \$_starship_profile --terminal-width"}
_starship_suspended_precmd() {
  local cmd_status=$?
  _starship_profile=
  _is_suspended_status $cmd_status && _starship_profile=--profile=suspended
  return $cmd_status  # Leave `$?` as it was for any later precmd hooks.
}

precmd_functions+=(_starship_suspended_precmd)

# Keep starship from mangling prompts when the window is resized.
#
# zsh can't redraw old prompts, so when the window shrinks, the right prompt on each wraps onto a
# new line. TRANSIENT_RPROMPT removes it from each prompt once its command runs, so only the current
# prompt has one.
#
# zsh redraws the current prompt on each resize, but while dragging the window narrower, a redraw
# can arrive laid out for a wider window than it is by then. The right prompt then runs past the
# edge and wraps, leaving the cursor a row lower than zsh thinks, so every later redraw starts a row
# lower, leaving a blank row above the prompt each time. Turning off autowrap (`\e[?7l`) while it's
# drawn clips it at the edge instead, until the redraw after the last resize puts it right. This is
# safe, as zsh only draws the right prompt when it fits. The left prompt and the command line still
# wrap, as zsh relies on that, so this only helps while the window stays wider than them.
setopt TRANSIENT_RPROMPT
RPROMPT=$'%{\e[?7l%}'$RPROMPT$'%{\e[?7h%}'

alias ..='cd ..'
alias ...='cd ../..'
alias ....='cd ../../..'
alias c='pbcopy'
alias v='pbpaste'
# zcalc is a REPL calculator which removes the need for `echo $((...))`, whilst still being able to
# work with the shell's variables, command substitution etc.
autoload -U zcalc
# So, simply execute `calc` to enter the zcalc REPL calculator (Ctrl-D to exit). Use `-f` to make
# everything a float (prevent `3/4 = 0` etc).
alias calc='zcalc -f'

source "${${(%):-%x}:A:h}/.zsh/filesystem.zsh"

# Replace BSD with GNU, where I prefer the GNU features (must have done `brew install coreutils`
# first).
#
# `-E` to always use extended regex, gsed to allow e.g. `-i` without providing a backup file
alias sed='gsed -E'
alias head='ghead'  # For e.g. `head -n -N file` to get all except the last N lines
# `-P` to always use PCRE (maximal regex features), ggrep to allow GNU-specific features (but still
# prefer rg most of the time).
alias grep='ggrep -P'
alias find='gfind'  # But still prefer fd most of the time.
alias tac='gtac'

# Like `eza -1 --no-quotes --icons=auto`, but allows passing `--plain` as shorthand for
# `--icons=never --color=never`.
ls() {
  local args=()
  for arg in "$@"; do
    if [[ $arg == --plain ]]; then
      args+=(--icons=never --color=never)
    else
      args+=("$arg")
    fi
  done
  # If `--plain` passed, `--icons=auto` gets overwritten by `--icons=never`.
  command eza -1 --no-quotes --icons=auto "${args[@]}"
}

alias lst='ls --tree'

# `-P` to always use PCRE (maximal regex features). Note fd does not support this, but still has
# most features except backreferences & lookarounds.
alias rg='rg -P'

# Adds `-v`/`--invert-match` to fd (including bundles like `-Hvtf`). The helper uses fd itself to
# match, so case sensitivity, basename/full-path matching, globs and `--and` keep their native
# meaning. It subtracts NUL-delimited paths, never lines. Inverse output is plain paths; use ff/bf
# for shell code. See .zsh/fd/fd-invert.py for supported options and tradeoffs.
fd() {
  local arg
  for arg in "$@"; do
    if [[ $arg == --invert-match || ( $arg == -?* && $arg != --* && $arg == *v* ) ]]; then
      python3 "$HOME/.zsh/fd/fd-invert.py" "$@"
      return $?
    fi
  done
  command fd "$@"
}

# Load command definitions before perlify, which shares their parsers and code builders.
source "${${(%):-%x}:A:h}/.zsh/text-processing/p.zsh"
source "${${(%):-%x}:A:h}/.zsh/text-processing/shuffle.zsh"
source "${${(%):-%x}:A:h}/.zsh/text-processing/perlify/perlify.zsh"

source "${${(%):-%x}:A:h}/.zsh/text-processing/loops.zsh"

alias python='python3'
alias pip='pip3'

# Usage: `goinit [directory [module name]]`
#
# Quickly initialises a Go program: mkcd into the directory, init a module there, create boilerplate
# main.go, and open in VS Code for you to edit and run. Directory defaults to CWD (pass "" to give a
# module name without changing directory) and the module name defaults to draft. Aborts if main.go
# already exists in the directory (should use `code .` to open existing project).
goinit() {
  local dir="${1:-.}"
  local mod="${2:-draft}"

  if [[ -e "$dir/main.go" || -e "$dir/go.mod" ]]; then
    echo "goinit: $dir already has main.go or go.mod" >&2
    return 1
  fi

  mkcd "$dir" || return
  go mod init "$mod" || return

  cat > main.go <<'EOF'
package main

import "fmt"

func main() {
	fmt.Println("Hello, world!")
}
EOF

  code . -g main.go:6:30 # Open at end of line 6 (the Println line).
}

# Usage: `pyinit [directory]`
#
# Quickly initialises a Python program: mkcd into the directory, create a .venv there, activate it
# in the current shell, create boilerplate main.py, and open in VS Code for you to edit and run.
# Directory defaults to CWD. Aborts if main.py or .venv already exists in the directory (should use
# `code .` to open existing project).
pyinit() {
  local dir="${1:-.}"

  if [[ -e "$dir/main.py" || -e "$dir/.venv" ]]; then
    echo "pyinit: $dir already has main.py or .venv" >&2
    return 1
  fi

  mkcd "$dir" || return
  python3 -m venv .venv || return
  source .venv/bin/activate || return

  cat > main.py <<'EOF'
def main():
    print("Hello, world!")


if __name__ == "__main__":
    main()
EOF

  code . -g main.py:2:27 # Open at end of line 2 (the print line).
}

alias code='code -g' # To allow `file:number` syntax to open at specified line

# Allows `vim file:number` to also open at specified line (alternative to `vim file +number`).
vim() {
  local -a args=()
  local arg
  local MATCH
  local -a match
  for arg in "$@"; do
    if [[ "$arg" =~ '^(.+):([0-9]+)$' ]]; then
      args+=("+${match[2]}" "${match[1]}")
    else
      args+=("$arg")
    fi
  done
  command vim "${args[@]}"
}

source "${${(%):-%x}:A:h}/.zsh/git.zsh"

source "${${(%):-%x}:A:h}/.zsh/fzf/config.zsh"

export BAT_THEME="Catppuccin Mocha"
eval "$(zoxide init zsh)"  # After `brew install zoxide`

source "${${(%):-%x}:A:h}/.zsh/browse.zsh"
source "${${(%):-%x}:A:h}/.zsh/claude.zsh"

source "${${(%):-%x}:A:h}/.zsh/highlighting/context.zsh"
source "${${(%):-%x}:A:h}/.zsh/cmdlog.zsh"

# Programs like vim can change the cursor shape and leave it changed when they exit. Ghostty's shell
# integration resets it to a line at each prompt, but VS Code's doesn't, so do that here (`\e[5 q` =
# blinking line, matching Ghostty).
if [[ "$TERM_PROGRAM" == vscode ]]; then
  _vscode_reset_cursor_precmd() {
    local cmd_status=$?
    print -n '\e[5 q'
    return $cmd_status  # Leave `$?` as it was for any later precmd hooks.
  }

  precmd_functions+=(_vscode_reset_cursor_precmd)
fi

source "${${(%):-%x}:A:h}/.zsh/command-queue.zsh"

source "${${(%):-%x}:A:h}/.zsh/line-editing.zsh"

# Highlight the syntax of the command being typed. Load this after everything that defines zle
# widgets, as required by zsh-syntax-highlighting.
source ~/.zsh/highlighting/syntax-highlighting.zsh

# Split unquoted command substitution on newlines, preserving spaces and tabs. Set this after
# third-party initialisations. Functions loaded earlier but called later still see this updated IFS.
IFS=$'\n'
