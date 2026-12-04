# Usage: `browse [options] [directory]`
#
# Custom file browser. Output: full path to the chosen file/directory. By default, allow
# multi-select (ctrl+space to select, confirm selection with enter, sent as separate lines of
# stdout). Selections are kept while moving between directories, and the header shows how many there
# are, along with the directory being browsed. If initial directory not provided, assume current
# working directory. From the initial directory, can interactively browse by pressing left to come
# out of the directory (with the cursor on the directory just left), right to go into the
# highlighted directory. Press ctrl+r to instead search everything below the directory, and again to
# go back to browsing it (both keeping the query). Press ctrl+s to cycle the search mode (see
# _fzf_search_mode_opts).
#
# fzf's own multi-select can't do this, as it forgets any selected entry its new list lacks. So each
# key runs browse-action (in ~/.local/share/browse/), which keeps the directory, the selections etc
# in a temporary directory, and shows each entry's selection itself as part of the entry.
#
# Options:
#   - `--group-directories-first`: self explanatory
#   - `--no-multi`: opt out of multi-select.
browse() {
  # fzf runs the private callbacks in new shells. Expose their directory only for this browser
  # invocation.
  local -x PATH="$HOME/.local/share/browse:$PATH"
  local group=false
  local multi=true
  local directory=""

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --group-directories-first)
        group=true
        shift
        ;;
      --no-multi)
        multi=false
        shift
        ;;
      *)
        directory="$1"
        shift
        ;;
    esac
  done

  if [[ -z "$directory" ]]; then
    directory=$(pwd)
  elif [[ ! -d "$directory" ]]; then
    echo "browse: no such directory: $directory" >&2
    return 1
  fi

  local -x BROWSE_PROVIDE_OPTS=  # For browse-action
  if [[ "$group" == true ]]; then
    BROWSE_PROVIDE_OPTS=--group-directories-first
  fi
  local -x BROWSE_STATE=$(mktemp -d)  # See browse-action.
  print -r -- ${directory:A} > $BROWSE_STATE/dir
  touch $BROWSE_STATE/marks

  local FZF_OPTS=(  # fzf options specific to this browse function, in addition to FZF_DEFAULT_OPTS
    --delimiter=$'\t'  # fzf is provided `full_path<TAB>mark<TAB>pretty_path` fields.
    --with-nth=2..  # Only display the mark and pretty path.
    --nth=2  # Only search the pretty path (the 2nd field displayed).
    --tiebreak=index  # Keep equal match scores in their original order.
    --accept-nth=1  # Only output the full path.
    --bind="right:transform(browse-action in {1}),left:transform(browse-action out)"
    --bind="ctrl-o:transform(browse-action sort)"
    --bind="ctrl-t:transform(browse-action type)"
    --bind="ctrl-h:transform(browse-action hidden)"
    --bind="ctrl-r:transform(browse-action search)"
    --bind="start:transform-header(browse-action header),load:transform(browse-action load)"
    --bind="result:transform(browse-action result)"
    --preview="display-contents {1}"  # Pass the full path for displaying contents.
    # E.g. turns a PDF's pages
    --bind="shift-up,preview-scroll-up:transform(display-contents --scroll up {1})"
    --bind="shift-down,preview-scroll-down:transform(display-contents --scroll down {1})"
    --ansi  # Preserve colours.
  )

  local help=(left/right out/in ctrl+s 'search mode' ctrl+i insensitive ctrl+r recursive ctrl+o 'sort order' ctrl+t types \
    ctrl+h 'show hidden')
  if [[ "$multi" == true ]]; then
    FZF_OPTS+=(--bind="ctrl-space:transform(browse-action mark {1})")
    help+=(ctrl+space select)
  fi
  help+=(shift+up/down 'scroll preview' alt+z 'wrap preview' enter choose esc quit)
  local reply REPLY
  _fzf_help -c '[[ -e $BROWSE_STATE/searching ]] && export FZF_HELP_ACTIVE_KEYS="|ctrl+r|"; [[ -e $BROWSE_STATE/hidden ]] && export FZF_HELP_ACTIVE_KEYS="${FZF_HELP_ACTIVE_KEYS:-}|ctrl+h|"' \
    $help
  local -x BROWSE_HELP=$REPLY
  FZF_OPTS+=(--border-label-pos=3 --bind='start,resize:+transform-border-label:browse-action help')
  _fzf_search_mode_opts
  FZF_OPTS+=($reply)

  # Output the selections if there are any, else the highlighted entry fzf outputs (unless fzf was
  # cancelled).
  local chosen
  chosen=$(_fzf_search 'browse-action list' 3 default "${FZF_OPTS[@]}")
  local exit_status=$?
  if (( exit_status == 0 )) && [[ -s $BROWSE_STATE/marks ]]; then
    cat $BROWSE_STATE/marks
  elif [[ -n $chosen ]]; then
    print -r -- $chosen
  fi
  command rm -r $BROWSE_STATE
  return $exit_status
}

# Wraps cd so that, if no argument is provided, it uses my custom file browser.
cd() {
  if (( $# == 0 )); then
    builtin cd "$(browse --no-multi --group-directories-first)"
  else
    builtin cd "$@"  # Pass through so special arguments like `-`, `-2` and `-P` still work.
  fi
}

# ctrl+f: chooses file(s) with my file browser, and inserts them into the command line at the cursor
# (like fzf's ctrl+t).
browse-widget() {
  local selected=( ${(f)"$(browse)"} )  # One entry per line (empty if cancelled)
  if (( ${#selected} )); then
    LBUFFER+="${(j: :)${(@q-)selected}} "  # Quote each path only if needed, then join with spaces.
  fi
  zle reset-prompt
}

zle -N browse-widget
bindkey -M emacs '^F' browse-widget
bindkey -M viins '^F' browse-widget
bindkey -M vicmd '^F' browse-widget
