alias ga='git add'
alias gaa='ga -u'  # Add tracked files (like the `-a` in `git commit -a`).
# 'd' stands for 'dot' or 'directory', as stages entire current directory (except .gitignored)
alias gad='ga .'
alias gap='ga -p .'  # Stage changes interactively, patch by patch (instead of entire files).

# gaar and gadr are functions rather than aliases, because zsh expands an alias before completing
# it, so it would complete the paths as `git restore --staged` does, offering only files already
# staged. Complete them instead as the commands that offer the files the first step will stage: `git
# restore` for gaar (tracked files with unstaged changes, as `git add -u` stages) and `git add` for
# gadr (modified and untracked files, as `git add .` stages).
(( $+functions[compdef] )) && compdef _git gaar=git-restore
gaar() { gaa && git restore --staged "$@"; }
(( $+functions[compdef] )) && compdef _git gadr=git-add
gadr() { gad && git restore --staged "$@"; }

# Usage: `gc [<options>...] [<message>] [<options/paths>...]`. The first bare argument is the
# message, unless a message option (e.g. -m) was supplied. Use -- before paths when omitting the
# message.
_git-commit() {
  local -a args original option_specs matches
  local arg flag spec name selected
  local -i takes_value i explicit_message=0
  original=("$@")
  while (( $# )); do
    arg="$1"
    shift
    if [[ "$arg" == -- ]]; then
      args+=("$arg" "$@")
      break
    elif [[ "$arg" == --* ]]; then
      # Git's own completion metadata marks required values with '=' and includes negated and hidden
      # options. Resolve abbreviations against that same inventory.
      if (( ! ${#option_specs} )); then
        option_specs=(${(z)$(git commit --git-completion-helper-all)})
      fi
      name="${arg%%=*}"
      matches=()
      for spec in "${option_specs[@]}"; do
        [[ "$spec" == -- ]] && continue
        if [[ "${spec%=}" == "$name" ]]; then
          matches=("$spec")
          break
        elif [[ "${spec%=}" == "$name"* ]]; then
          matches+=("$spec")
        fi
      done
      # Leave unknown or ambiguous options untouched so Git reports its own error.
      if (( ${#matches} != 1 )); then
        git commit "${original[@]}"
        return $?
      fi
      selected="${matches[1]}"
      args+=("$arg")
      case "${selected%=}" in
        --message|--file|--reuse-message|--reedit-message) explicit_message=1 ;;
      esac
      if [[ "$selected" == *= && "$arg" != *=* ]] && (( $# )); then
        args+=("$1")
        shift
      fi
    elif [[ "$arg" == -?* ]]; then
      args+=("$arg")
      takes_value=0
      # Required short-option values can be attached or follow a bundle, e.g. -avm.
      for (( i = 2; i <= ${#arg}; i++ )); do
        flag="${arg[i]}"
        case "$flag" in
          F|m|c|C|t)
            [[ "$flag" != t ]] && explicit_message=1
            (( i == ${#arg} )) && takes_value=1
            break
            ;;
          S|u) break ;;  # Git requires optional values to be attached.
        esac
      done
      if (( takes_value && $# )); then
        args+=("$1")
        shift
      fi
    else
      (( ! explicit_message )) && args+=(-m)
      args+=("$arg" "$@")
      break
    fi
  done
  git commit "${args[@]}"
}

gc() { _git-commit "$@"; }
alias gaac='gaa && gc'
alias gadc='gad && gc'
alias gapc='gap && gc'
# ge stands for 'git edit', because its effect is equivalent to an `edit` in a rebase.
ge() { _git-commit --amend "$@"; }
alias gaae='gaa && ge'
alias gade='gad && ge'
alias gape='gap && ge'
# gf stands for 'git fixup', because its effect is equivalent to a `fixup` in a rebase.
alias gf='git commit --amend --no-edit'
alias gaaf='gaa && gf'
alias gadf='gad && gf'
alias gapf='gap && gf'

alias gl='git log --oneline'
alias glt='gl --graph --all'  # Tree view of all commits
alias gs='git status'

# Usage: `push [<options>]`
#
# Pushes current branch to its upstream (if one is configured) or the same-name branch on origin
# (setting this as the upstream). Options (e.g. `--tags`) are passed to `git push`, except
# `-f`/`--force` becomes `--force-with-lease` `--force-if-includes`, so a force push can't overwrite
# commits on the remote that haven't been integrated locally. Run `git push --force` directly to
# overwrite them anyway.
push() {
  local -a args lease=(--force-with-lease --force-if-includes)
  local arg pre post i
  for (( i = 1; i <= $#; i++ )); do
    arg="${@[i]}"
    if [[ "$arg" == -- ]]; then
      args+=("${@[i,-1]}")
      break
    elif [[ "$arg" == --force ]]; then
      args+=("${lease[@]}")
    elif [[ "$arg" == -[^-]* ]]; then
      # Short flags can be bundled (e.g. `-uf`), and `-o` takes the rest of the bundle (or the next
      # argument) as its value.
      pre="${${arg#-}%%o*}"  # Flags before any o
      post="${arg:$(( ${#pre} + 1 ))}"  # o and its value, if present
      if [[ "$pre" == *f* ]]; then
        pre="${pre//f}"
        # Before the rest of the bundle, which may end in an `-o` awaiting its value
        args+=("${lease[@]}")
        [[ -n "$pre$post" ]] && args+=("-$pre$post")
      else
        args+=("$arg")
      fi
      [[ "$post" == o ]] && args+=("${@[++i]}")
    else
      args+=("$arg")
    fi
  done

  if git rev-parse '@{u}' >/dev/null 2>&1; then
    git push "${args[@]}"
  else
    git push -u "${args[@]}" origin HEAD
  fi
}

# Usage: `pull [<options>]`
#
# Merges current branch's remote into local (assuming remote source is called "origin"). Options
# (e.g. `--rebase`) are passed to `git pull`.
pull() {
  local branch="$(git branch --show-current)"
  if [[ -z "$branch" ]]; then
    echo "pull: must be on a branch" >&2
    return 1
  fi

  git pull "$@" origin "$branch"
}

# Usage: `reset-origin <branch>`
#
# Resets chosen local branch to its corresponding remote branch (assumes remote source is called
# "origin"). The remote branch is automatically fetched. If specified branch is current branch, uses
# `git reset --keep`. If specified branch is NOT current branch, uses `git branch -f`. Both ensure
# uncommitted changes are preserved (but `--keep` does not preserve whether a change is staged vs
# unstaged; all become unstaged).
#
# Before resetting, asks for confirmation if the local branch has commits that the remote branch
# doesn't, listing them, as the reset drops them (leaving them only in the reflog).
reset-origin() {
  local target="$1"
  if [[ -z "$target" ]]; then
    echo "reset-origin: must explicitly supply a branch" >&2
    return 1
  fi

  local current_branch="$(git branch --show-current)"  # Empty if not currently on a branch
  if [[ "$target" == HEAD && -n "$current_branch" ]]; then
    # Must use full branch name, not HEAD, as origin/HEAD refers to origin/main, not necessarily the
    # intended branch.
    target="$current_branch"
  elif [[ "$target" == HEAD ]]; then
    echo "reset-origin: supplied HEAD as the branch, but not currently on any branch" >&2
    return 1
  fi

  git fetch origin "$target" || { echo "reset-origin: no remote branch fetched" >&2; return 1; }

  # Local commits not on the remote branch (empty if the local branch doesn't exist yet)
  local dropped
  dropped="$(git log --oneline "origin/$target..refs/heads/$target" 2>/dev/null)"
  if [[ -n "$dropped" ]]; then
    echo \
      "reset-origin: $target has commits that origin/$target doesn't, which the reset will drop:" >&2
    echo "$dropped" >&2
    read -q "?Continue? [y/N] "
    local answer=$?
    echo
    [[ $answer -eq 0 ]] || return 1
  fi

  if [[ "$target" == "$current_branch" ]]; then
    git reset --keep "origin/$target"
  else
    git branch -f "$target" "origin/$target"
  fi
}

reset-main() {
  reset-origin main
}

# Usage: `rebase-origin <branch> [<options>]`
#
# Rebases current branch onto chosen remote branch (assumes remote source is called "origin"). The
# remote branch is automatically fetched before the rebase. Options (e.g. `--autostash`) are passed
# to `git rebase`.
rebase-origin() {
  local target="$1"
  if [[ -z "$target" ]]; then
    echo "rebase-origin: must explicitly supply a target branch" >&2
    return 1
  fi

  local current_branch="$(git branch --show-current)"  # Empty if not currently on a branch
  if [[ -z "$current_branch" ]]; then
    echo "rebase-origin: not currently on any branch" >&2
    return 1
  fi

  git fetch origin "$target" || { echo "rebase-origin: no remote branch fetched" >&2; return 1; }
  git rebase "${@:2}" "origin/$target"
}

# Usage: `rebase-main [<options>]`
rebase-main() {
  rebase-origin main "$@"
}

# Usage: `merge-origin <branch> [<options>]`
#
# Merges chosen remote branch into current branch (assumes remote source is called "origin"). The
# remote branch is automatically fetched before the merge. Options (e.g. `--no-ff`) are passed to
# `git merge`.
merge-origin() {
  local source="$1"
  if [[ -z "$source" ]]; then
    echo "merge-origin: must explicitly supply a source branch" >&2
    return 1
  fi

  local current_branch="$(git branch --show-current)"  # Empty if not currently on a branch
  if [[ -z "$current_branch" ]]; then
    echo "merge-origin: not currently on any branch" >&2
    return 1
  fi

  git fetch origin "$source" || { echo "merge-origin: no remote branch fetched" >&2; return 1; }
  git merge "${@:2}" "origin/$source"
}

# Usage: `merge-main [<options>]`
merge-main() {
  merge-origin main "$@"
}

# restore: like `git restore`, but defaults to `--staged` `--worktree`.
#   `restore <paths>`             index + worktree (`--source` defaults to HEAD)
#   `restore --staged <paths>`    index only (`--source` defaults to HEAD)
#   `restore --worktree <paths>`  worktree only (`--source` defaults to index)
# Snapshots tracked changes to refs/restore-snapshot (separate from `git stash`) first, and asks for
# confirmation if untracked files would be overwritten.
#   List snapshots:  git reflog show refs/restore-snapshot
#   Recover one:     git stash apply refs/restore-snapshot@{0}
restore() {
  emulate -L zsh
  git rev-parse --git-dir >/dev/null 2>&1 || { print -u2 "restore: not in a git repo"; return 2 }

  local -a orig=("$@") pathspec clobber
  local s= w= p= src= dd=

  # Parse just enough to know the target locations, source, and pathspecs.
  while (( $# )); do
    if [[ -n $dd ]]; then
      pathspec+=("$1")
    else
      case $1 in
        --)         dd=1 ;;
        --staged)   s=1 ;;
        --worktree) w=1 ;;
        --patch)    p=1 ;;
        --source=*) src=${1#--source=} ;;
        --source|-s) src=$2; shift ;;
        -s?*)       src=${1#-s} ;;
        --*)        ;;                       # Other long flags: pass through.
        -?*)        [[ $1 == *S* ]] && s=1   # Short clusters: `-S`, `-W`, `-p`, `-SW`, ...
                    [[ $1 == *W* ]] && w=1
                    [[ $1 == *p* ]] && p=1 ;;
        *)          pathspec+=("$1") ;;
      esac
    fi
    shift
  done

  if (( ! ${#pathspec} )); then
    print -u2 "usage: restore [--staged / --worktree] [--source=<tree>] [-p] <path>..."
    return 2
  fi

  # Neither flag given: restore both.
  if [[ -z $s && -z $w ]]; then
    orig=(--staged --worktree "${orig[@]}")
    s=1 w=1
  fi

  # Snapshot tracked changes (staged + unstaged) to a private ref's reflog, so `git stash list` /
  # `git stash pop` are unaffected. Skipped for `-p`.
  if [[ -z $p ]]; then
    local snap
    snap=$(git stash create 2>/dev/null)
    [[ -n $snap ]] && git update-ref --create-reflog -m "restore snapshot: ${(j: :)orig}" \
      refs/restore-snapshot "$snap"
  fi

  # Untracked files get overwritten only if the worktree is restored from a tree that tracks a
  # same-name file. With the index as the source this can't happen, so skip the check.
  if [[ -n $w ]]; then
    local from=
    if [[ -n $src ]]; then from=$src
    elif [[ -n $s ]]; then from=HEAD
    fi
    if [[ -n $from ]]; then
      clobber=( ${(f)"$(comm -12 \
        <(git -c core.quotepath=off ls-files --others --exclude-standard --full-name \
          -- "${pathspec[@]}" \
          | sort) \
        <(git -c core.quotepath=off ls-tree -r --name-only --full-name "$from" | sort))"} )
    fi
  fi

  if (( ${#clobber} )); then
    print -u2 "These untracked files would be overwritten (not recoverable):"
    print -lu2 -- "  ${^clobber}"
    read -q "?Continue? [y/N] " || { print -u2 "\nAborted."; return 1 }
    print -u2
  fi

  git restore "${orig[@]}"
}

# Make gh CLI prompt inputs more natural (otherwise, sending escape sequences like alt+backspace
# causes a crash).
export GH_EXPERIMENTAL_PROMPTER=1

# Usage: `pr [options]`
#
# Pushes current branch and creates PR for it, using the .md file passed with `--md <filepath>` (or
# `--md=<filepath>`) and taking its level-1 header as the PR title. Other options are passed to `gh
# pr create`. If `--base` not specified, the branch to merge into will be the repository's default
# branch (i.e. main).
#
# Before pushing, refuses if the current branch is the base branch, has no commits that aren't in
# the base, or already has an open PR, and asks for confirmation if the branch already exists on
# origin (e.g. it's someone else's branch you checked out).
pr() {
  local filepath=""
  local base=""  # Branch to merge into
  local -a opts  # Options to pass to `gh pr create`
  local title_body_opt=""  # Title/body option passed, which would conflict with `--md`

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --md)
        if [[ $# -lt 2 ]]; then
          echo "pr: --md requires a filepath" >&2
          return 1
        fi
        filepath="$2"
        shift 2
        ;;
      --md=*)
        filepath="${1#--md=}"
        shift
        ;;
      -B|--base)
        if [[ $# -lt 2 ]]; then
          echo "pr: $1 requires a branch" >&2
          return 1
        fi
        base="$2"
        opts+=("$1" "$2")
        shift 2
        ;;
      -B?*|--base=*)
        base="${1#(-B|--base=)}"
        opts+=("$1")
        shift
        ;;
      -[tbF]*|--title|--title=*|--body|--body=*|--body-file|--body-file=*)
        title_body_opt="${1%%=*}"
        opts+=("$1")
        shift
        ;;
      *)
        opts+=("$1")
        shift
        ;;
    esac
  done

  if [[ -n "$filepath" && ! -f "$filepath" ]]; then
    echo "pr: no such file: $filepath" >&2
    return 1
  fi
  if [[ -n "$filepath" && -n "$title_body_opt" ]]; then
    echo "pr: can't combine $title_body_opt with --md, which already sets the title and body" >&2
    return 1
  fi

  if ! gh auth status >/dev/null 2>&1; then
    echo "Not authenticated - follow steps below to log in..."
    if ! gh auth login; then
      echo "pr: failed to authenticate. Either the login failed or you have not installed gh" >&2
      return 1
    fi
  fi

  local branch="$(git branch --show-current)"
  if [[ -z "$branch" ]]; then
    echo "pr: must be on a branch" >&2
    return 1
  fi
  if [[ -z "$base" ]]; then
    base="$(gh repo view --json defaultBranchRef -q .defaultBranchRef.name)" || return 1
  fi
  if [[ "$branch" == "$base" ]]; then
    echo "pr: current branch is the base branch ($base); create a new branch for the PR first" >&2
    return 1
  fi

  # Fetch the base first so commits already merged into it don't look new.
  git fetch -q origin "$base" || return 1
  if [[ -z "$(git rev-list "origin/$base..HEAD")" ]]; then
    echo "pr: $branch has no commits that aren't already in $base" >&2
    return 1
  fi

  local open_prs  # URLs of open PRs from the current branch
  open_prs="$(gh pr list --head "$branch" --state open --json url -q '.[].url')" || return 1
  if [[ -n "$open_prs" ]]; then
    echo "pr: $branch already has an open PR, so not pushing:" >&2
    echo "$open_prs" >&2
    return 1
  fi

  if git ls-remote --exit-code --heads origin "$branch" >/dev/null 2>&1; then
    read -q "?pr: $branch already exists on origin, so pushing will add to it. Continue? [y/N] "
    local answer=$?
    echo
    [[ $answer -eq 0 ]] || return 1
  fi

  if [[ -z "$filepath" ]]; then
    # Use gh's default prompt to ask for title/body.
    push || return 1
    gh pr create "${opts[@]}"
    return 0
  fi

  local tmp  # Temporary file with title removed, to use as PR body
  tmp=$(mktemp) || return 1
  # Remove tmp afterwards with the `always` construct (`trap 'rm -f "$tmp"' RETURN` isn't valid zsh
  # syntax).
  {
    local title=""
    local line
    while IFS= read -r line || [[ -n "$line" ]]; do
      if [[ "$line" == '# '* ]]; then
        if [[ -n "$title" ]]; then
          echo "pr: multiple level-1 headers" >&2
          return 1
        fi
        title="${line#\# }"
      else
        printf '%s\n' "$line" >> "$tmp"
      fi
    done < "$filepath"

    if [[ -z "$title" ]]; then
      echo "pr: no level-1 header found" >&2
      return 1
    fi

    push || return 1
    gh pr create -t "$title" -F "$tmp" "${opts[@]}"
  } always {
    command rm -f "$tmp"
  }
}

# Usage: `repo [gh repo create options] <path>`
#
# Creates a GitHub repo, set as the origin of the directory specified by `<path>` (and named as the
# part of the absolute path after the final `/`). Private by default: pass `--public` or
# `--internal` to override. Other options are passed to `gh repo create`. If the path is an existing
# directory (e.g. `.`), it's git initialised (if not already), and any commits are pushed to the new
# GitHub repo. If the path doesn't exist, the new GitHub repo is cloned to that location. gh doesn't
# allow `--license`, `--gitignore` or `--template` in the former case. In either case, the CWD
# becomes the directory specified by `<path>` (i.e., the repo clone). Refuses if the directory
# already has an origin remote, before creating anything.
repo() {
  local dir="$argv[-1]"
  if [[ $# -eq 0 || "$dir" == -* ]]; then
    echo "repo: must supply a path as the last argument" >&2
    return 1
  fi
  local -a opts=("${argv[1,-2][@]}")
  local abs="${dir:a}"
  local name="${abs:t}"

  local visibility=--private
  local opt
  for opt in "${opts[@]}"; do
    if [[ "$opt" == --public || "$opt" == --private || "$opt" == --internal ]]; then
      visibility=""
    fi
  done
  opts=(${visibility:+"$visibility"} "${opts[@]}")

  if ! gh auth status >/dev/null 2>&1; then
    echo "Not authenticated - follow steps below to log in..."
    if ! gh auth login; then
      echo "repo: failed to authenticate. Either the login failed or you have not installed gh" >&2
      return 1
    fi
  fi

  # Check before creating anything, so a GitHub repo isn't created that can't then be set as the
  # origin.
  if [[ -d "$abs" && "$(git -C "$abs" rev-parse --show-toplevel 2>/dev/null)" == "${abs:A}" ]] &&
    git -C "$abs" remote get-url origin >/dev/null 2>&1; then
    echo "repo: $dir already has an origin remote" >&2
    return 1
  fi
  if gh repo view "$name" >/dev/null 2>&1; then
    echo "repo: you already have a GitHub repo named $name" >&2
    return 1
  fi

  if [[ ! -e "$abs" ]]; then
    # gh clones into ./name, so run it from the parent directory.
    mkdir -p "${abs:h}" && (cd "${abs:h}" && gh repo create "$name" --clone "${opts[@]}") \
      && cd "$abs"
  elif [[ -d "$abs" ]]; then
    if [[ "$(git -C "$abs" rev-parse --show-toplevel 2>/dev/null)" != "${abs:A}" ]]; then
      git -C "$abs" init || return 1
    fi
    if git -C "$abs" rev-parse -q --verify HEAD >/dev/null; then
      opts+=(--push)
    fi
    gh repo create "$name" --source="$abs" "${opts[@]}" && cd "$abs"
  else
    echo "repo: $dir exists but isn't a directory" >&2
    return 1
  fi
}

# `git clone` with automatic cd into cloned repository. Takes the same args as `git clone`.
clonecd() {
  setopt local_options extended_glob  # For `/##` (one or more slashes) below
  local -a valued=(--origin --branch --upload-pack --template --config --depth
    --shallow-since --shallow-exclude
    --reference --reference-if-able --separate-git-dir --jobs --filter
      --server-option --bundle-uri --ref-format
    --revision)
  local -a operands
  local arg i bare=0
  for (( i = 1; i <= $#; i++ )); do
    arg="${@[i]}"
    if [[ "$arg" == -- ]]; then
      operands+=("${@[i+1,-1]}")
      break
    elif [[ "$arg" != -?* ]]; then
      operands+=("$arg")
    elif [[ "$arg" == --bare || "$arg" == --mirror ]]; then
      bare=1
    elif (( ${valued[(Ie)$arg]} )); then
      (( i++ ))
    elif [[ "$arg" =~ '^-[^obucj]*[obucj]$' ]]; then
      # Short flags can be bundled, e.g. `-qb` main, and only the last one can take a value.
      (( i++ ))
    fi
  done
  [[ -n "${operands[1]}" ]] || \
    { echo 'usage: clonecd [flags] repository [directory]' >&2; return 1 }
  local dir="${operands[2]}"
  if [[ -z "$dir" ]]; then
    # Name it the way git does, e.g. https://github.com/user/repo.git/ and
    # git@github.com:user/repo.git both give repo (or repo.git if bare).
    dir="${operands[1]%%/##}"
    dir="${${${dir%/.git}%.git}%.bundle}"
    dir="${dir##*[/:]}"
    (( bare )) && dir+=.git
  fi
  git clone "$@" && cd -- "$dir"
}

# Like clonecd, but also opens the cloned repository in VS Code.
clonecode() {
  clonecd "$@" && code .
}

# Usage: `switch [<git switch args>]`
#
# Custom git branch switcher that previews the log of each branch. With any arguments, just runs
# `git switch` with them instead (like `cd` with `browse`).
switch() {
  if (( $# )); then
    git switch "$@"
    return
  fi

  if ! git rev-parse --git-dir &>/dev/null; then
    echo 'switch: not in a git repository' >&2
    return 1
  fi
  # List the branches in the order their tips appear in the preview's graph (`--graph` implies
  # `--topo-order`), so down always moves down it. Date order would jump back up wherever a branch
  # points into the middle of another's line (e.g. a stale or merged branch), as the graph shows
  # that line in one go. awk numbers each commit by its row in the graph, then tags each branch with
  # its tip's row, for sort to order them by (stably, so branches on the same commit stay in name
  # order).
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
    # `{}` injects the branch name currently selected.
    --preview='"$HOME/.local/share/git-tools/preview" {}'
    --no-sort  # Keep the graph order while filtering, rather than ranking by match quality.
    --exact  # Match substrings only, as unsorted subsequence matches are mostly noise (see `zi`).
    # fzf always keeps at least one list row, plus one more for each border line the preview window
    # has, so hide the preview's border and the separator line to leave only the prompt and one list
    # row above the preview. Then colour everything in that row with fzf's background colour (`bg`
    # in FZF_DEFAULT_OPTS), so it looks like a gap. noinfo hides the preview's scroll position, as
    # it's meant to be left at the top, with just up/down choosing the branch.
    #
    # Make preview window take up as much space as possible.
    --preview-window=down,99%,border-none,noinfo
    --no-separator
    --color='fg+:#1e1e2e,bg+:#1e1e2e,hl+:#1e1e2e,pointer:#1e1e2e,gutter:#1e1e2e,scrollbar:#1e1e2e'
    # Restore the `border` colour, as setting `scrollbar` also changed this.
    --color='preview-scrollbar:#585b70'
  )

  local reply
  _fzf_help ⌥z 'wrap lines' enter switch esc quit
  FZF_OPTS+=($reply)

  local branch
  branch=$(echo "$branches" | fzf "${FZF_OPTS[@]}") || return  # Don't switch if fzf was cancelled.
  git switch "$branch"
}
