# Usage: `claude-search`
#
# Searches every Claude Code session I've had, message by message (each of my prompts and each of
# Claude's replies, as ~/.local/share/claude-transcripts/_claude-transcript prints them, cached by
# `claude-transcripts`), with each message on one line, labelled by its session's date and directory
# and who sent it. Newer sessions are ranked first among equally good matches. The preview shows the
# message in its session's transcript. Press enter to continue that session with `claude --resume`,
# in the directory it was started in (which this shell then stays in). Starts in the words search
# mode, as a short fuzzy query matches almost any long message somewhere. Press alt+s to cycle the
# search mode (see _fzf_search_mode_opts), and alt+r to toggle between sessions in all directories
# and only those started in the current directory (as in my ctrl+r tool). Other results from the
# focused session share a softer highlight; the cursor still chooses the message to preview.
claude-search() {
  local cache
  cache=$(claude-transcripts) || return
  local transcripts=($cache/*/*.md(N.om))  # Newest session first
  if (( ! $#transcripts )); then
    echo 'claude-search: no Claude Code sessions found' >&2
    return 1
  fi

  # alt+r reloads between the list of every session's messages (`all.tsv` in
  # `$CLAUDE_SEARCH_STATE`) and the list of those in sessions started in this directory
  # (`here.tsv`), with the header showing which directory is shown. `here` exists while it's this
  # one. (fzf runs this in a new shell, in this directory. The header is set with the `:` form, as
  # the last action, so a directory name containing brackets can't break it.)
  local -x CLAUDE_SEARCH_STATE
  CLAUDE_SEARCH_STATE=$(mktemp -d) || return
  local toggle=(
    'list=here header="${PWD/#$HOME/~}"'
    '[[ -e $CLAUDE_SEARCH_STATE/here ]] && list=all header="all directories"'
    '[[ $list == here ]] && touch $CLAUDE_SEARCH_STATE/here || rm $CLAUDE_SEARCH_STATE/here'
    'echo "execute-silent(python3 \"\$FZF_SEARCH_HELPER\" set-source \"cat \$CLAUDE_SEARCH_STATE/$list.tsv\")+reload(python3 \"\$FZF_SEARCH_HELPER\" query)+change-header:$header"'
  )
  # Use native selection colours for the focused session. fzf applies the whole action chain
  # before redrawing or checking focus, so visiting matching rows and returning to the cursor
  # neither shows intermediate movements nor changes the preview. Only transcript paths cross
  # the temporary file, rather than potentially very long messages. Rebuild on result as well as
  # focus: filtering can change the group even when the focused message stays the same.
  local highlight='
    CLAUDE_SEARCH_SESSION={1} awk '\''
      BEGIN { printf "clear-multi" }
      $0 == ENVIRON["CLAUDE_SEARCH_SESSION"] { printf "+pos(%d)+select", NR }
      END {
        if (ENVIRON["FZF_POS"] > 0) printf "+pos(%d)", ENVIRON["FZF_POS"]
        print ""
      }
    '\'' {*f1}
  '
  local FZF_OPTS=(  # fzf options specific to this function, in addition to FZF_DEFAULT_OPTS
    --delimiter=$'\t'  # fzf is provided `transcript<TAB>line number<TAB>label and message` fields.
    --with-nth=3..  # Only use the label and message for display/search.
    --accept-nth=1  # Only output the transcript.
    --scheme=history  # Rank equally good matches by their order, i.e. newest session first.
    --ansi  # Preserve the label's colour.
    --multi --marker='' --highlight-line
    --color='selected-bg:#292939,selected-fg:#cdd6f4,selected-hl:#cba6f7'
    --bind="focus,result:transform:$highlight"
    # Selection is visual only. Enter must still return just the focused transcript.
    --bind='tab:ignore,btab:ignore,right-click:ignore,shift-left-click:ignore,shift-right-click:ignore'
    --bind='enter,double-click:clear-multi+accept'
    --preview='bat --color=always --style=plain --language=markdown --highlight-line={2} {1}'
    # Stack the preview below the list, as both have long lines. Scroll it to put the message's
    # heading at the top.
    --preview-window='down,50%,sharp,wrap,+{2}'
    --header='all directories'
    --bind="alt-r:transform:${(j:; :)toggle}"
  )

  # alt+r's help is green while sessions from all directories are included.
  local reply REPLY
  _fzf_help -c \
    'export FZF_HELP_ACTIVE_KEYS=; [[ -e $CLAUDE_SEARCH_STATE/here ]] || FZF_HELP_ACTIVE_KEYS="|⌥r|"' \
    ⌥r 'all directories' ⌥s 'search mode' ⌥i insensitive \
      ⇧↑/↓ 'scroll preview' ⌥z 'wrap preview' enter resume esc quit
  FZF_OPTS+=($reply --bind="alt-r:+transform-border-label:$REPLY")
  _fzf_search_mode_opts
  FZF_OPTS+=($reply --prompt='words> ')

  # Print each message as one line, its lines joined by two spaces, after its heading's line number
  # (where the preview starts), and also to `here.tsv` if its session was started in this directory.
  # Take each session's date and directory for the label from line 3 of the header
  # `_claude-transcript` gives it (`<date> <time> · <directory> · <session id>`). A message ends at
  # the next heading or the end of its transcript, i.e. when the next transcript starts or the input
  # ends.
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
