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

# cd with automatic mkdir
mkcd() {
  mkdir -p "$1" && cd "$1"
}

# Snapshot files/directories under ~/backups, mirroring their parent paths within home. With no
# paths, snapshot the current directory. Use -- for paths beginning with -. bak -x command [args
# ...] runs in ~/backups with this shell's functions and aliases; pass command arguments separately,
# just as when running the command directly.
bak() {
  if [[ "$1" == -x ]]; then
    shift
    (( $# )) || { print -u2 -r -- 'usage: bak -x command [args ...]'; return 1 }
    (
      builtin cd -- "$HOME/backups" || return
      # Reparse quoted words so aliases expand, while arguments remain literal.
      eval "${(q)1} ${(j: :)${(@qq)@[2,-1]}}"
    )
    return $?
  fi
  if [[ "$1" == -- ]]; then
    shift
  elif [[ "$1" == -* ]]; then
    print -u2 -r -- 'usage: bak [--] [path ...] | bak -x command [args ...]'
    return 1
  fi
  (( $# )) || set -- "$PWD"
  local source_path stamp result=0
  stamp=$(command date +%y-%m-%d_%H-%M-%S) || return
  for source_path in "$@"; do
    _bak_snapshot "$source_path" "$stamp" || result=1
  done
  return $result
}

_bak_snapshot() {
  local source_path="${1:A}" stamp="$2" home_dir="${HOME:A}"
  local backup_root="${HOME}/backups"
  backup_root="${backup_root:A}"
  if [[ ! -f "$source_path" && ! -d "$source_path" ]]; then
    print -u2 -r -- "bak: not a regular file or directory: $1"
    return 1
  fi
  if [[ "$source_path" != "$home_dir"/* ]]; then
    print -u2 -r -- "bak: path must be inside your home directory: $1"
    return 1
  fi
  if [[ "$source_path" == "$backup_root" || "$source_path" == "$backup_root"/* \
    || "$backup_root" == "$source_path"/* ]]; then
    print -u2 -r -- 'bak: cannot copy the backups directory or copy a directory into itself'
    return 1
  fi
  local relative="${source_path#"$home_dir"/}"
  local parent="$backup_root/${relative:h}"
  # Resolve existing symlinks in the mirrored parent too, before creating anything.
  parent="${parent:A}"
  if [[ "$parent" == "$source_path" || "$parent" == "$source_path"/* ]]; then
    print -u2 -r -- "bak: destination would be inside the source: $1"
    return 1
  fi
  local destination="$parent/${stamp}_${source_path:t}"
  command mkdir -p -- "$parent" || return
  # Reserve the name atomically: even two calls in the same second cannot merge snapshots.
  local copy_source="$source_path" copy_destination="$destination"
  if [[ -d "$source_path" ]]; then
    command mkdir -- "$destination" || return
    copy_source="$source_path/."
    copy_destination="$destination/"
  else
    ( setopt noclobber; : > "$destination" ) || return
  fi
  if command cp -a -- "$copy_source" "$copy_destination"; then
    print -r -- "$destination"
  else
    print -u2 -r -- "bak: copy failed; partial snapshot remains at $destination"
    return 1
  fi
}

# Prints the directory that mkcp/mkmv must create, given the command (cp or mv) and its args, using
# the same rule as cp/mv themselves: with GNU's `-t DIR` it's DIR, otherwise the destination (last
# operand) is a directory if it ends in / or there are multiple sources, else it's a file path, so
# take its parent. Flags are passed through to cp/mv, so aren't counted as operands, and nor are
# flag values. GNU's `-t`/`--target-directory` and `-S`/`--suffix` take a value, but no BSD flag
# does (BSD cp has an unrelated `-S` that takes none), hence checking which version is installed.
_mkdestdir() {
  local cmd=$1; shift
  local gnu=0
  command $cmd --version &>/dev/null && gnu=1  # BSD rejects `--version`.
  local -a operands
  local arg name val target i
  for (( i = 1; i <= $#; i++ )); do
    arg="${@[i]}"
    if [[ "$arg" == -- ]]; then
      operands+=("${@[i+1,-1]}")
      break
    elif [[ "$arg" != -?* ]]; then
      operands+=("$arg")
    elif (( ! gnu )); then
      continue
    elif [[ "$arg" == --* ]]; then
      # GNU accepts any unambiguous prefix of a long option, e.g. `--target` for
      # `--target-directory`.
      name="${arg%%=*}"
      if (( ${#name} >= 3 )) && [[ --target-directory == "$name"* ]]; then
        if [[ "$arg" == *=* ]]; then target="${arg#*=}"; else target="${@[++i]}"; fi
      elif (( ${#name} >= 4 )) && [[ --suffix == "$name"* && "$arg" != *=* ]]; then
        (( i++ ))
      fi
    elif [[ "$arg" =~ '^-[^tS]*([tS])(.*)$' ]]; then
      # Short flags can be bundled, and the value attached, e.g. `-vt DIR` or `-vtDIR`.
      val="${match[2]}"
      [[ -z "$val" ]] && val="${@[++i]}"
      [[ "${match[1]}" == t ]] && target="$val"
    fi
  done
  if [[ -n "$target" ]]; then
    print -r -- "$target"
  elif [[ "${operands[-1]}" == */ ]] || (( ${#operands} > 2 )); then
    print -r -- "${operands[-1]}"
  else
    print -r -- "${operands[-1]:h}"
  fi
}

# Runs cp or mv (`$1`) on the remaining args, first creating the directory they need. If the command
# fails, the directories this created are removed again, but only while empty (rmdir), so anything
# it did manage to copy/move stays.
_mkrun() {
  local cmd=$1; shift
  local dir="$(_mkdestdir $cmd "$@")"
  local -a created  # Deepest first, so rmdir empties each one's parent before reaching it.
  local d="$dir"
  while [[ ! -e "$d" ]]; do
    created+=("$d")
    d="${d:h}"
  done
  mkdir -p -- "$dir" || return
  _ask_run $cmd "$@" && return
  local ret=$?
  (( ${#created} )) && rmdir -- "${created[@]}" 2>/dev/null
  return $ret
}

# cp with automatic mkdir
mkcp() {
  (( $# >= 2 )) || { echo 'usage: mkcp [flags] source... destination' >&2; return 1 }
  _mkrun cp "$@"
}

# mv with automatic mkdir
mkmv() {
  (( $# >= 2 )) || { echo 'usage: mkmv [flags] source... destination' >&2; return 1 }
  _mkrun mv "$@"
}

# Creates the parent directory of file path `$1`, then prints the path. Useful for redirecting to
# with automatic mkdir, e.g. `cmd > "$(mkp out/sub/file)"`.
mkp() {
  (( $# == 1 )) || { echo 'usage: mkp path' >&2; return 1 }
  mkdir -p -- "${1:h}" && print -r -- "$1"
}

# Runs cp or mv (`$1`) with `-i` on the remaining args, so it asks before overwriting an existing
# file (declining is the default). Reads the answer from the terminal rather than stdin, so a prompt
# in e.g. `fd | while read f; do cp $f dest/; done` doesn't use up the list being read, but keeps
# stdin if there's no terminal or a source is /dev/stdin (e.g. `pbpaste | cp /dev/stdin file`).
_ask_run() {
  local cmd=$1; shift
  if (( ${@[(Ie)/dev/stdin]} || ${@[(Ie)/dev/fd/0]} )) || ! { : </dev/tty } 2>/dev/null; then
    command $cmd -i "$@"
  else
    command $cmd -i "$@" </dev/tty
  fi
}

# Makes cp and mv ask before overwriting (as do mkcp and mkmv). Aliases to functions rather than
# functions named cp and mv, so `\cp`/`\mv` (or `command cp`/`command mv`) still give the real
# commands, to overwrite without asking. On macOS, `mv -f` also skips the prompt but `cp -f`
# doesn't. Declined cp returns 1, but declined mv returns 0. Scripts don't use these aliases.
_cp_ask() { _ask_run cp "$@"; }
_mv_ask() { _ask_run mv "$@"; }
# zsh completes an alias as the command it expands to. The IPython worker skips completion setup.
if (( $+functions[compdef] )); then
  compdef _cp _cp_ask
  compdef _mv _mv_ask
fi
alias cp=_cp_ask
alias mv=_mv_ask

# Usage: `rm [-dfrRv] [<file>...]`
#
# Like rm, but move things to the Bin rather than deleting them, so they can be restored with
# Finder's Put Back (the Bin deletes items after 30 days, see copy.sh). Also ask for confirmation
# before removing my home directory, a directory directly in it (e.g. ~/Downloads) or a directory
# above it, cancelling the whole rm if declined. Otherwise, behave like rm: a directory needs `-r`
# (or `-d` if empty), `-f` ignores missing files, and a problem with one file doesn't stop the
# others. Use `\rm` or `command rm` to delete permanently (e.g. to free up space straight away, or
# for secrets), or for other flags. An alias to a function, like cp and mv, so `\rm` still gives the
# real rm. Only defined where macOS has /usr/bin/trash (macOS 15 onwards). My functions use `command
# rm` for their own temporary files.
#
# With no files, choose them with my file browser instead (like `cd`), implying `-r`, as choosing a
# directory is asking to remove it. `rm -f` with no files still does nothing, as with rm, so e.g.
# `rm -f $maybe_empty` doesn't open the browser.
if [[ -x /usr/bin/trash ]]; then
  _rm_bin() {
    setopt local_options extended_glob  # For `/##` (one or more slashes) below
    local recursive=0 force=0 dirs=0 verbose=0 ret=0 arg name real c
    while [[ "$1" == -?* ]]; do
      [[ "$1" == -- ]] && { shift; break }
      for c in ${(s::)1#-}; do
        case $c in
          r|R) recursive=1 ;;
          f) force=1 ;;
          d) dirs=1 ;;
          v) verbose=1 ;;
          *)
            echo \
              "rm: -$c isn't supported (as rm moves to the Bin), so use \`command rm\` instead" >&2
            return 1 ;;
        esac
      done
      shift
    done
    if (( ! $# )); then
      (( force )) && return 0  # Same as rm
      local chosen
      chosen=$(browse) && [[ -n "$chosen" ]] || return 1  # Else an empty name would become / below.
      set -- "${(@f)chosen}"
      recursive=1
    fi

    local home="${HOME:A}" target
    local -a targets protected contents
    for arg in "$@"; do
      # trash ignores trailing slashes, so removes a symlink itself rather than its target.
      name="${arg%%/##}"
      [[ -z "$name" ]] && name=/
      if [[ "${name:t}" == (.|..) ]]; then
        echo 'rm: "." and ".." may not be removed' >&2
        ret=1
        continue
      elif [[ ! -e "$name" && ! -L "$name" ]]; then
        (( force )) || { echo "rm: $arg: No such file or directory" >&2; ret=1 }
        continue
      elif [[ -d "$name" && ! -L "$name" ]]; then
        if (( ! recursive )); then
          contents=("$name"/*(DN[1]))
          if (( ! dirs )); then
            echo "rm: $arg: is a directory" >&2
            ret=1
            continue
          elif (( ${#contents} )); then
            echo "rm: $arg: Directory not empty" >&2
            ret=1
            continue
          fi
        fi
        real="${name:A}"
        if [[ "$real" == "$home" || "${real:h}" == "$home" \
          || "$home" == "$real"/* || "$real" == / ]]; then
          protected+=("$real")
        fi
      fi
      [[ "$name" == -* ]] && name="./$name"  # Otherwise trash takes it as an option.
      targets+=("$name")
    done

    if (( ${#protected} )); then
      echo \
        'rm: these are your home directory, a directory directly in it, or a directory above it:' >&2
      print -rl -- "  "${^protected} >&2
      read -q "?Move them to the Bin anyway? [y/N] "
      local answer=$?
      echo
      (( answer == 0 )) || return 1
    fi

    (( ${#targets} )) || return $ret
    # If user passes multiple remove targets, they are passed to /usr/bin/trash one-by-one instead
    # of batched, because it seems that only the first target given to /usr/bin/trash ends up having
    # the "Put Back" option.
    for target in "${targets[@]}"; do
      if ! /usr/bin/trash ${${verbose:#0}:+-v} "$target"; then
        ret=1
      fi
    done
    (( ret == 0 )) || {
      echo \
        'rm: not everything could be moved to the Bin (see above), so use `command rm` to delete permanently' >&2
      return 1
    }
    return $ret
  }
  (( $+functions[compdef] )) && compdef _rm _rm_bin
  alias rm=_rm_bin
fi
