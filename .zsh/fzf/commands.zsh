# Usage: `browse [options] [directory]`
#
# Custom file browser. Output: full path to the chosen file/directory. By default, allow multi-select (Ctrl+Space to select,
# confirm selection with enter, sent as separate lines of stdout). Selections are kept while moving between
# directories, and the header shows how many there are, along with the directory being browsed. If initial directory
# not provided, assume current working directory. From the initial directory, can interactively browse by pressing left
# to come out of the directory (with the cursor on the directory just left), right to go into the highlighted
# directory. Press ctrl+r to instead search everything below the directory, and again to go back to browsing it (both
# keeping the query). Press ctrl+s to cycle the search mode (see _fzf_search_mode_opts).
#
# fzf's own multi-select can't do this, as it forgets any selected entry its new list lacks. So each key runs
# browse-action, which keeps the directory, the selections etc in a temporary directory, and shows each entry's
# selection itself as part of the entry.
#
# Options:
#   - `--group-directories-first`: self explanatory
#   - `--no-multi`: opt out of multi-select.
browse() {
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
    --bind="shift-up,preview-scroll-up:transform(display-contents --scroll up {1})"  # E.g. turns a PDF's pages
    --bind="shift-down,preview-scroll-down:transform(display-contents --scroll down {1})"
    --ansi  # Preserve colours
  )

  local help=(←/→ out/in ⌃s 'search mode' ⌃i insensitive ⌃r recursive ⌃o 'sort order' ⌃t types ⌃h 'show hidden')
  if [[ "$multi" == true ]]; then
    FZF_OPTS+=(--bind="ctrl-space:transform(browse-action mark {1})")
    help+=(⌃space select)
  fi
  help+=(⇧↑/↓ 'scroll preview' ⌥z 'wrap preview' enter choose esc quit)
  local reply REPLY
  _fzf_help -c '[[ -e $BROWSE_STATE/searching ]] && export FZF_HELP_ACTIVE_KEYS="|⌃r|"; [[ -e $BROWSE_STATE/hidden ]] && export FZF_HELP_ACTIVE_KEYS="${FZF_HELP_ACTIVE_KEYS:-}|⌃h|"' $help
  local -x BROWSE_HELP=$REPLY
  FZF_OPTS+=(--border-label-pos=3 --bind='start,resize:+transform-border-label:browse-action help')
  _fzf_search_mode_opts
  FZF_OPTS+=($reply)

  # Output the selections if there are any, else the highlighted entry fzf outputs (unless fzf was cancelled).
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

# Wrap cd so that, if no argument is provided, it uses my custom file browser.
cd() {
  if (( $# == 0 )); then
    builtin cd "$(browse --no-multi --group-directories-first)"
  else
    builtin cd "$@"  # Pass through so special arguments like `-`, `-2` and `-P` still work.
  fi
}

# Ctrl+f: choose file(s) with my file browser, and insert them into the command line at the cursor (like fzf's ctrl+t).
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

# Usage: `switch [<git switch args>]`
#
# Custom git branch switcher that previews the log of each branch. With any arguments, just run `git switch` with them
# instead (like `cd` with `browse`).
switch() {
  if (( $# )); then
    git switch "$@"
    return
  fi

  if ! git rev-parse --git-dir &>/dev/null; then
    echo 'switch: not in a git repository' >&2
    return 1
  fi
  # List the branches in the order their tips appear in the preview's graph (--graph implies --topo-order), so down
  # always moves down it. Date order would jump back up wherever a branch points into the middle of another's line (e.g.
  # a stale or merged branch), as the graph shows that line in one go. awk numbers each commit by its row in the graph,
  # then tags each branch with its tip's row, for sort to order them by (stably, so branches on the same commit stay
  # in name order).
  local branches=$(
    awk 'NR == FNR { row[$1] = NR; next } { print row[$1], $2 }' \
      <(git log --all --topo-order --format=%H) \
      <(git for-each-ref --format='%(objectname) %(refname:short)' refs/heads/) |
      sort -s -n -k1,1 | cut -d' ' -f2-
  )
  if [[ -z "$branches" ]]; then
    echo "switch: no branches found" >&2
    return 1
  fi

  local FZF_OPTS=(  # fzf options specific to this function, in addition to FZF_DEFAULT_OPTS
    --preview="display-logs {}"  # `{}` injects the branch name currently selected.
    --no-sort  # Keep the graph order while filtering, rather than ranking by match quality.
    --exact  # Match substrings only, as unsorted subsequence matches are mostly noise (see `zi`).
    # fzf always keeps at least one list row, plus one more for each border line the preview window has, so hide the
    # preview's border and the separator line to leave only the prompt and one list row above the preview. Then colour
    # everything in that row with fzf's background colour (`bg` in FZF_DEFAULT_OPTS), so it looks like a gap. noinfo
    # hides the preview's scroll position, as it's meant to be left at the top, with just up/down choosing the branch.
    --preview-window=down,99%,border-none,noinfo  # Make preview window take up as much space as possible
    --no-separator
    --color='fg+:#1e1e2e,bg+:#1e1e2e,hl+:#1e1e2e,pointer:#1e1e2e,gutter:#1e1e2e,scrollbar:#1e1e2e'
    --color='preview-scrollbar:#585b70'  # Restore the `border` colour, as setting `scrollbar` also changed this.
  )

  local reply
  _fzf_help ⌥z 'wrap preview' enter switch esc quit
  FZF_OPTS+=($reply)

  local branch
  branch=$(echo "$branches" | fzf "${FZF_OPTS[@]}") || return  # Don't switch if fzf was cancelled.
  git switch "$branch"
}

# Usage: `claude-search`
#
# Search every Claude Code session I've had, message by message (each of my prompts and each of Claude's replies, as
# `_claude-transcript` prints them, cached by `claude-transcripts`), with each message on one line, labelled by its
# session's date and directory and who sent it. Newer sessions are ranked first among equally good matches. The preview
# shows the message in its session's transcript. Press enter to continue that session with `claude --resume`, in the
# directory it was started in (which this shell then stays in). Starts in the words search mode, as a short fuzzy query
# matches almost any long message somewhere. Press ctrl+s to cycle the search mode (see _fzf_search_mode_opts), and
# ctrl+r to toggle between sessions in all directories and only those started in the current directory (as in my
# ctrl+r).
claude-search() {
  local cache
  cache=$(claude-transcripts) || return
  local transcripts=($cache/*/*.md(N.om))  # Newest session first
  if (( ! $#transcripts )); then
    echo 'claude-search: no Claude Code sessions found' >&2
    return 1
  fi

  # Ctrl+r reloads between the list of every session's messages (`all.tsv` in $CLAUDE_SEARCH_STATE) and the list of
  # those in sessions started in this directory (`here.tsv`), with the header showing which directory is shown. `here`
  # exists while it's this one. (fzf runs this in a new shell, in this directory. The header is set with the `:` form,
  # as the last action, so a directory name containing brackets can't break it.)
  local -x CLAUDE_SEARCH_STATE
  CLAUDE_SEARCH_STATE=$(mktemp -d) || return
  local toggle=(
    'list=here header="${PWD/#$HOME/~}"'
    '[[ -e $CLAUDE_SEARCH_STATE/here ]] && list=all header="all directories"'
    '[[ $list == here ]] && touch $CLAUDE_SEARCH_STATE/here || rm $CLAUDE_SEARCH_STATE/here'
    'echo "execute-silent(python3 \"\$FZF_SEARCH_HELPER\" set-source \"cat \$CLAUDE_SEARCH_STATE/$list.tsv\")+reload(python3 \"\$FZF_SEARCH_HELPER\" query)+change-header:$header"'
  )
  local FZF_OPTS=(  # fzf options specific to this function, in addition to FZF_DEFAULT_OPTS
    --delimiter=$'\t'  # fzf is provided `transcript<TAB>line number<TAB>label and message` fields.
    --with-nth=3..  # Only use the label and message for display/search.
    --accept-nth=1  # Only output the transcript.
    --scheme=history  # Rank equally good matches by their order, i.e. newest session first.
    --ansi  # Preserve the label's colour
    --preview='bat --color=always --style=plain --language=markdown --highlight-line={2} {1}'
    # Stack the preview below the list, as both have long lines. Scroll it to put the message's heading at the top.
    --preview-window='down,50%,sharp,wrap,+{2}'
    --header='all directories'
    --bind="ctrl-r:transform:${(j:; :)toggle}"
  )

  # Ctrl+r's help is green while sessions from all directories are included.
  local reply REPLY
  _fzf_help -c 'export FZF_HELP_ACTIVE_KEYS=; [[ -e $CLAUDE_SEARCH_STATE/here ]] || FZF_HELP_ACTIVE_KEYS="|⌃r|"' \
    ⌃r 'all directories' ⌃s 'search mode' ⌃i insensitive ⇧↑/↓ 'scroll preview' ⌥z 'wrap preview' enter resume esc quit
  FZF_OPTS+=($reply --bind="ctrl-r:+transform-border-label:$REPLY")
  _fzf_search_mode_opts
  FZF_OPTS+=($reply --prompt='words> ')

  # Print each message as one line, its lines joined by two spaces, after its heading's line number (where the preview
  # starts), and also to `here.tsv` if its session was started in this directory. Take each session's date and
  # directory for the label from line 3 of the header `_claude-transcript` gives it (`<date> <time> · <directory> ·
  # <session id>`). A message ends at the next heading or the end of its transcript, i.e. when the next transcript
  # starts or the input ends.
  local messages='
    function flush() {
      if (text != "") {
        line = file OFS start OFS label sprintf("%-6s", role) "\033[0m  " text
        print line
        if (here) {
          print line > (ENVIRON["CLAUDE_SEARCH_STATE"] "/here.tsv")
        }
      }
      text = ""
      start = 0
    }
    FNR == 1 { flush() }
    FNR == 3 {
      split($0, header, " · ")
      here = header[2] == ENVIRON["PWD"]
      n = split(header[2], directory, "/")
      label = "\033[38;2;127;132;156m" substr(header[1], 1, 10) " " directory[n] "  "
    }
    FNR > 4 && /^## (Me ·|Claude$)/ {
      flush()
      file = FILENAME
      start = FNR
      role = $2
      next
    }
    start && NF {
      gsub(/\t/, " ")
      text = text (text == "" ? "" : "  ") $0
    }
    END { flush() }
  '
  # Save both directory scopes before starting fzf.
  local transcript
  {
    touch $CLAUDE_SEARCH_STATE/here.tsv
    # Complete the caches before switching sources can cancel their producer.
    awk -v OFS='\t' $messages $transcripts > $CLAUDE_SEARCH_STATE/all.tsv
    transcript=$(_fzf_search 'cat "$CLAUDE_SEARCH_STATE/all.tsv"' 3.. history "${FZF_OPTS[@]}")
  } always {
    command rm -r -- $CLAUDE_SEARCH_STATE
  }
  [[ -n $transcript ]] || return  # Don't resume if cancelled.

  local header=(${(s: · :)"$(sed -n 3p $transcript)"})
  builtin cd $header[2] && claude --resume $header[3]
}
