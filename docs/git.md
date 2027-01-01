### Simple aliases

* `ga` - alias for `git add` 
* `gaa` - alias for `git add -u` - adds tracked files (like the -a in `git commit -a`)
* `gad` - alias for `git add .` - 'd' stands for 'dot' or 'directory', as stages entire current directory (except .gitignored files)
* `gap` - alias for `git add -p .` - stages changes interactively, patch by patch (instead of entire files)
* `gaar` - alias for `git add -u && git restore --staged`
* `gadr` - alias for `git add . && git restore --staged`

#### Commits: `gc`, `ge` and `gf`

* `gc` - like `git commit`, but allows providing message as a positional argument instead of requiring `-m` (if neither `-m` nor positional argument provided, opens editor as usual).
* `gaac` - alias for `git add -u && gc`
* `gadc` - alias for `git add . && gc`
* `gapc` - alias for `git add -p . && gc`
* `ge` - like `gc`, but with `--amend` option included. 'ge' stands for 'git edit', because its effect is equivalent to an "edit" in a rebase.
* `gaae` - alias for `git add -u && ge`
* `gade` - alias for `git add . && ge`
* `gape` - alias for `git add -p . && ge`
* `gf` - alias for `git commit --amend --no-edit` - 'gf' stands for 'git fixup', because its effect is equivalent to a "fixup" in a rebase.
* `gaaf` - alias for `git add -u && gf`
* `gadf` - alias for `git add . && gf`
* `gapf` - alias for `git add -p . && gf`

#### Logs and status

* `gl` - alias for `git log --oneline`
* `glt` - alias for `git log --graph --oneline --all` - tree view of all commits
* `gs` - alias for `git status`

### Syncing with remotes

* `push [options]` - pushes current branch to its upstream (if one is configured) or the same-name branch on origin (setting this as the upstream). Options (e.g. `--tags`) are passed to `git push`, except `-f`/`--force` becomes `--force-with-lease --force-if-includes`, so a force push can't overwrite remote commits you haven't integrated locally (use `git push --force` directly to overwrite them anyway).
* `pull [options]` - merges current branch's remote into local. Options (e.g. `--rebase`) are passed to `git pull`.

#### `reset-origin` and `reset-main`

* `reset-origin <branch>` - resets chosen local branch to its corresponding remote branch, keeping uncommitted changes (aborts if any are in files that differ from the remote branch). The remote branch is automatically fetched. If the local branch has commits that the remote branch doesn't, lists them and asks for confirmation before dropping them.
* `reset-main` - equivalent to `reset-origin main`

#### `rebase-origin` and `rebase-main`

* `rebase-origin <branch> [options]` - rebases current branch onto chosen remote branch. The remote branch is automatically fetched before the rebase. Options (e.g. `--autostash`) are passed to `git rebase`.
* `rebase-main [options]` - equivalent to `rebase-origin main [options]`

#### `merge-origin` and `merge-main`

* `merge-origin <branch> [options]` - merges chosen remote branch into current branch. The remote branch is automatically fetched before the merge. Options (e.g. `--no-ff`) are passed to `git merge`.
* `merge-main [options]` - equivalent to `merge-origin main [options]`

### Other

* `restore [options] <path>` - like `git restore` (with same options), but defaults to `--staged --worktree` and asks for confirmation before overwriting untracked files. 

#### `clonecd` and `clonecode`

* `clonecd [flags] <repository> [directory]` - like `git clone`, but then `cd`s into the cloned repository. Arguments are same as `git clone`.
* `clonecode [flags] <repository> [directory]` - like `clonecd`, but also opens the repository in VS Code.

### GitHub

* `pr [options]` - pushes current branch and creates PR to merge it into main. The .md file passed with `--md <filepath>` (anywhere among the options) is parsed to use its level-1 header (e.g. `# My PR title`) as the PR title and the rest of the file as the body (assuming no other level-1 headers). Other options (e.g. `--draft`) are passed to `gh pr create`, except title/body options can't be combined with `--md`. If neither these nor `--md` are provided, will be prompted to enter title and body manually.
* `repo [gh repo create options] <path>` - creates private GitHub repo (unless `--public`/`--internal` passed) set as the origin of the directory specified by `<path>`. Last component of path == name of repo. If the directory exists (e.g. `.`), it is `git init`ed (if not already) and any commits are pushed. Refuses if the directory already has an `origin` remote. If the directory doesn't exist, the repo is created and then `git clone`d.

### Interactive tools

* `rebase` - `git rebase -i --autostash` with interactive todo list, showing a graph of all branches as it will be once rebased. The preview shows the diff of the highlighted commit. Commit hashes are yellow if not yet pushed, and red if a remote branch (e.g. `origin/main`) already has them. Mark the commit with p/r/e/s/f/d for pick/reword/edit/squash/fixup/drop. Mark with b/c for base/cutoff. Reorder commits with ctrl+cmd+up/down. Can provide arguments like for `git rebase` to prepopulate the base/cutoff. Note that staged changes come back unstaged after the rebase (git's autostash doesn't keep the index). Written as a Go program in `git-tools/`, built into `~/.local/bin` by `./copy.sh`.
* `pick` - interactive `git cherry-pick`, using same tool as `rebase`, but where any arguments are as per `git cherry-pick` to prepopulate the commits to pick. Press p on any commit to mark it for cherry-picking and shift+p to pick every commit between it and the last p. Each newly picked commit goes on top (applied last). Internally implemented with `git rebase -i --autostash HEAD`, so after a conflict or edit, continue with `git rebase --continue` (or `git rebase --abort`), not `git cherry-pick --continue`.
* `drop` - interactive removal of commits from history, using same tool as `rebase`, but where any arguments are like for `pick` to prepopulate the commits to drop. If later commits conflict with the removal, it stops so you can resolve them, then continue with `git rebase --continue` (or `git rebase --abort`).
* `checkout` - interactive `git checkout` of any commit, using same tool as `rebase`, but just to look around the graph of all branches, with the preview showing the diff of the highlighted commit. Starts on the current commit (HEAD). Choose the commit to check out (leaving HEAD detached there) by pressing enter. If given any arguments, runs `git checkout` with them directly (non-interactive).
* `switch` - interactive `git switch` that previews the logs of each branch. Type to fuzzy search, navigate with up/down arrows. Choose the branch to switch to by pressing enter. If given any arguments, runs `git switch` with them directly (non-interactive).

<!-- help: rebase pick drop -->
Note (to make the tools work intuitively), `pick` can mark any commit HEAD doesn't already contain, whereas `rebase` and `drop` can only mark commits it DOES contain (with further limitations if there are merge commits).
<!-- /help -->
