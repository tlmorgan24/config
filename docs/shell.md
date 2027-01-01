### Settings

Shell configuration lives in `.zshrc`, with feature modules under `.zsh/`. Standalone commands live in `.local/bin/` (or are compiled to there when running `./copy.sh`), with private helpers under `.local/share/`.

I keep `SH_WORD_SPLIT` and `GLOB_SUBST` off, and set IFS to be `\n`. This means word splitting never occurs for parameter expansion, and only splits at newlines for command substitution. This is because my commands which output a list of items generally output one item per line (if a line has spaces, it is still the same item). If you do ever want arguments to be split on whitespace, can use my custom `bw` command as alternative (below).

### Search and navigation

* `fzf` - each line of its stdin becomes an option you can choose from interactively. Type to fuzzy search, navigate options with up/down arrows, then choose one by pressing enter. The chosen option then gets passed to its stdout.
* Tab - autocomplete command/argument (e.g. `vim fi<TAB>` might autocomplete as `vim file123.txt`)
* ctrl+r (see `cmdlog` below) - type to fuzzy search through command history, navigate with up/down arrows. Press enter to paste the command into the command line at the cursor. The preview shows where and when the command was last run, its exit status and its output. Press alt+r to toggle between commands from all directories and only those run in the current directory. Press alt+t to toggle syntax highlighting of the listed commands. Press alt+s to cycle the search mode (shown in the prompt) between fuzzy, words (each word must appear exactly, in any order), phrase (the whole query must appear exactly, spaces included), and regex (ripgrep syntax). alt+i toggles case-insensitive search (on by default).

#### Directory navigation: `browse`, `cd`, `z` and `zi`

* `browse` - opens interactive file browser. Type to fuzzy search, navigate within directory with up/down arrows, navigate out/into directories with left/right. Use alt+left/right to move the search cursor one character at a time. Preview shows the highlighted file, directory, or image (images only in Ghostty and kitty, as VS Code draws them badly). shift+up/down scrolls preview, alt+z toggles text wrapping of preview. Press enter to send highlighted file/directory to stdout. E.g. `vim "$(browse)"` lets you interactively choose a file to edit. Can also select multiple entries with Tab (enter to send all of them as separate lines of stdout). Like with the ctrl+r tool, can search fuzzy, words, phrase, and regex (alt+s cycles between them) and alt+i toggles case-insensitive search (on by default). Press alt+r to toggle between default browsing mode (only shows/searches entries directly inside the directory) and recursive (search everything below the current directory, at any depth). Hidden entries are hidden by default; press alt+h to toggle them. Press alt+t to cycle between all entry types, files only and directories only. When in recursive mode, press left to jump to browsing the directory the highlighted file directly sits in (useful for skipping lots of directory traversals). Press alt+o to cycle through sort orders (ordinary browsing is A-Z by default; recursive mode is unsorted by default so it can start streaming results immediately).
* ctrl+f - as with `browse`, but press enter to insert the chosen file(s)/directories into the command line at the cursor. E.g. type `vim `, press ctrl+f, choose a file, then press enter to run `vim <file>`.
* `cd` (no arguments) - as with `browse`, but press enter to change directory to the highlighted directory (no multi-select).
* `z <directory-substring>` - changes to most likely directory based on substring and your previous directory changes.
* `z -` or `cd -` - changes to previous working directory
* `zi` - similar to my custom `cd`, but rank according to `z`'s likelihood, without changing order based off the search input. Also, lists all directories rather than a navigable tree.

Note fzf provides ctrl+r (search command history) ctrl+t (search for file/directory) and alt+c (search for directory to cd into) shortcuts, but these are superseded by my ctrl+r, ctrl+f, and cd. My ctrl+r replaces fzf's, but ctrl+t and alt+c remain available if desired.

### Networking

* `curl` is wrapped to have a `--wf`/`--waterfall` option to show network timings as a waterfall. If waterfall is enabled:
  * `--width n` sets chart width
  * `--runs n` does same request `n` times in a fresh curl process, and reports the xth-percentile with x determined by the `-px` option. E.g. `-p90 --runs 20` reports p90 timings across 20 runs. `-px` without `--runs` defaults to 10 runs; `--runs` without `-px` defaults to p50 (median). Bare `-p` retains curl’s `--proxytunnel` meaning. 
  * Each run measures one HTTP(S) transfer: redirects, retries, multiple URLs, configuration files, remote filename output and custom `--write-out` are rejected.
* `har recording.har` - show network timings waterfall for each request in a HAR file, in its recorded entry order. Use `--entry n` to select one request by its 1-based position; `--width n` to set the chart width.

### General utilities

#### Command queue: `unqueue` and `requeue`

* ctrl+z then cmd+enter - queue commands. While a command runs, press ctrl+z to suspend it, then type the next command and press cmd+enter to queue it and resume the first. Queued commands run in turn once the previous one succeeds (ctrl+z then cmd+enter again to queue more). cmd+enter on an empty line just resumes without adding anything more to queue. A failure, ctrl+c, or `unqueue` drops the queue. `requeue` repopulates and executes the queue. E.g. if `cmd` fails, running `cmd && requeue` retries it with the same queue that the previous failure dropped.

#### Other utilities

* `c` - copies its stdin to clipboard
* `v` - pastes clipboard to its stdout
* `ls [directory]` - like standard `ls`, but with colours/icons. To remove them, pass `--plain`.
* `lst [directory]` - list directory contents, including subdirectories etc, with a tree view (and colours/icons, removable by passing `--plain`). `--level n` traverses only `n` levels deep.
* `cp`/`mv` - ask before overwriting an existing file (declining is the default). Use `\cp`/`\mv` (or `command cp`/`command mv`) to overwrite without asking.
* `rm [-dfrRv] [<file>...]` - moves files/directories to the Bin instead of deleting them, so Finder's "Put Back" can restore them to where they were. Needs macOS 15 or later (for `/usr/bin/trash`). Also asks for confirmation before removing your home directory, a directory directly in it (e.g. `~/Downloads`), or a directory above it. Otherwise behaves like `rm` (e.g. directories need `-r`). If no paths provided, lets you choose interactively (i.e., works like `browse | bl 'rm -r [options] $l'`). Use `\rm` (or `command rm`) to delete permanently, e.g. to free up space straight away.
* `bak [paths]` - snapshots the directories/files specified by `paths` (or current directory if no `paths`), saved under `~/backups`, mirroring its parent path within your home directory. E.g. `~/projects/example` becomes `~/backups/projects/26-12-01_14-30-05_example`. Includes hidden files and preserves symlinks and permissions. Use `bak -x <command>` to execute a command in `~/backups` (e.g. to list/remove files).
* `fd` is wrapped to accept an extra `-v` option to invert the match (like you can with `rg`). Implemented by effectively calculating the set difference `fd -v <pattern>` = `fd` - `fd <pattern>`.
* `rg` is wrapped to accept the following extra options:
  * `--prose` - allows a space in the pattern to automatically match arbitrary whitespaces (but no more than one `\n`) and typical comment prefixes (`#`, `//`, `///`, `//!`, `--`, `;`, `%`, `*` or `>`). E.g. `rg --prose 'keep downloaded'` will match `keep\n\t# downloaded`. This makes it easier to get matches when searching through comments. It is permissive and does not attempt to restrict the match to what the comment-wrap tool (see below) considers a "paragraph". Results keep the original text and line numbers.
  * `--git` (only in a Git repository) - searches through diffs of commit history reachable from HEAD. With this option, only the following subset of rg's usual options can be used: accept `-e`, `-f`, `-i`, `-s`, `-S`, `-F`, `-w`, `-x`, `-P`, `-U`, `--engine`, `--color`, and my custom `--prose`.
  * `--git-all` - like `--git`, but searches through all diffs in repo (even deleted commits, if not yet garbage-collected).
* `mkcd <dir>` - like `cd`, but creates the directory first if does not exist.
* `flatten [-r] <directory>` - moves directory's contents (including subdirectories, if `-r`/`--recursive` option given) into its parent, then removes the empty directory(s).
* `mkcp [flags] <source>... <dest>` / `mkmv [flags] <source>... <dest>` - like `cp`/`mv`, but creates the destination directory first if does not exist (and, like my `cp`/`mv`, asks before overwriting). As per `cp`/`mv`'s rules, the directory is `dest` itself if it ends in `/` or there are multiple sources, otherwise its parent (or the directory given to GNU's `-t`).
* `mkp <path>` - creates the parent directory of `path` if it does not exist, then prints `path`. Useful for redirecting with automatic mkdir, e.g. `cmd > "$(mkp out/sub/file)"` (also works with `>>`, `2>`, etc).
* `goinit [directory [module name]]` - quickly initialise a Go program: mkcd into the directory, init a module there, create boilerplate main.go, and open in VS Code for you to edit and run. Directory defaults to CWD (pass "" to give a module name without changing directory) and the module name defaults to draft. Aborts if main.go already exists in the directory (should use `code .` to open existing project).
* `pyinit [directory]` - quickly initialise a Python program: mkcd into the directory, create a .venv there with `uv venv`, activate it in the current shell, create boilerplate main.py, and open in VS Code for you to edit and run. Directory defaults to CWD. Aborts if main.py or .venv already exists in the directory (should use `code .` to open existing project).

<!-- help: cp mv rm mkcp mkmv -->
Note the `cp`/`mv`/`rm` protections only apply to commands the shell itself runs: typed directly, loops, subshells etc. Commands started by other programs get the real ones, e.g. `fd -x`, `find -exec`/`-delete`, `xargs`, `sudo`, `sh -c` and scripts. However, my custom `ff`/`fr`/`fl`/`bf`/`br`/`bl` are set up to run through the shell, so the protections apply. Therefore, prefer `ff`/`bf` over `fd -x`/`fd -X` for anything that might be destructive.

<!-- /help -->

### Text processing

* `p` - alias for `perl -ane`, while still allowing extra flags to be passed without `-e` swallowing them. Also supports extra options/syntax:
  * `-R<sep>` option, where `<sep>` is a custom record separator, acting like the record counterpart of `-F` (separator is a regex pattern, just like `-F`). For fixed-string separators (i.e., where the regex can only represent one string), `$/` is set to this throughout, and normal Perl behaviour applies. Otherwise, `$/` changes per-record as the separator that ended the current record (`undef` outside the loop or for an unterminated final record), and explicitly assigning it reverts to usual Perl behaviour (becomes the separator that will end the next record, and is preserved until reassigned). Empty `-R ` slurps each file as one record (like `perl -0777`) and `$/` is `undef`.
  * `once(<range>)` latches a flip-flop operator after its first range, instead of allowing it to flip back on. E.g. `once(/START/ ... /END/)` is truthy from first record containing START to next record containing END (inclusive), and stays falsy thereafter even if START is seen again. Do not use two `once()`s in the same line of perl, as they would share state.
  * Perl's usual backticks and `qx(...)` to run shell code are set up to run in one persistent zsh, which loads `.zshrc`, so can use my aliases, functions etc. They return stdout and display any stderr. Shell commands have empty stdin unless redirected, so they cannot consume p's record input. Interactive programs and background jobs are unsupported. 
  * Set up to inherit scalar variables from the calling shell, including unexported ones, at startup as Perl strings. Shell assignments made during the session (e.g. `qx(price=25)`) do not change the Perl variables, and are applied to the calling shell on exit. Standard Perl assignments stay within Perl.

#### Fields: `shuffle`, `sort` and `uniq`

* `uniq` is wrapped to support a `-g`/`--global` option, which compares records across the entire input (rather than just adjacent ones). This works intuitively with the usual `uniq` options: `-g` alone keeps the first occurrence of each record; `-gd` keeps the first occurrence of records that have duplicates; `-gD` prints every occurrence of records that have duplicates, in their original input order.

* `shuffle [options] [new-order [files]]` - rearrange/modify fields with a simpler syntax than awk/perl.
  * Use `-R<sep>` and `-F<sep>` for input record/field separator (regex), `-r<sep>` and `-f<sep>` for output separator (string, defaulting to what was matched by `-R` and `-F`). `-A<re>`/`-Z<re>` to remove start/end record boundaries (regex) before processing, and `-a<str>`/`-z<str>` to add back at end (default to what was matched by `-A<re>`/`-Z<re>`). `-t` trims whitespace from each field before processing. If a record doesn't have enough fields or doesn't match the boundary regex, error is thrown by default. Alternatively, `-p` prints it out unchanged or `-x`/`--skip` skips it.
  * `new-order` comprises comma-separated entries to build the output from the input fields: 0-based indices (negative counts from end), inclusive ranges in either direction (`0--2`, `-1-0`), exclusions from `...` (`!i`, `!i-j`), remaining fields `...`, strings `"s"`, or `join("delimiter", list)` (e.g. `join("",1-5,7)`).
  * `new-order` can be omitted if providing stdin rather than files, defaulting to `0--1` (all fields).
  * Use `--uniq [uniq options]` or `--sort [sort options]` to automatically use `sort` and `uniq` (see below) before the shuffle itself without having to respecify the same input separators. The order is `sort -> uniq -> shuffle` regardless of option order.
* `sort` and `uniq` are wrapped to accept `--fields <selection>` to use a tuple of the selected fields as the comparison key. Selections use the same grammar as `shuffle` (zero-based, comma-separated fields/ranges).
  * When `--fields` is used, `shuffle`'s input options are additionally accepted (`-R`, `-F`/`--field-sep`, `-A`/`--start`, `-Z`, etc), but not its output formatting options (e.g. `-r`, `f`, `a`, `z`). This means, for `sort --fields`, `-R` and `-t` mean "record separator" and "trim", whereas without `--fields`, they use `sort`'s native meaning. The native meaning is preserved for other options (e.g. `-r` means "reverse", regardless of whether `--fields` is used).

#### `ff`, `fr`, `fl`, `fw`, `bf`, `br`, `bl` and `bw`

* `ff [fd args] <code>` - "for each file": runs arbitrary shell code for each file/directory `fd` finds, with the path in `$f`. E.g. `ff -e md 'echo $f; head -1 $f'` prints each Markdown file's name and first line.
* `fr <sep> <code> [files]` - "for each record": like `ff`, but for records split on a regex (as with `p -R`), with the record (excluding separator) in `$r` and the separator that ended it in `$s`. Reads stdin if no files given. E.g. `printf 'a,b,c' | fr , 'echo "item: $r"'`.
* `fl <code> [files]` - "for each line": `fr` with a newline separator, but with the line in `$l`. E.g. `fl 'mkdir $l' names.txt` makes a directory for each line.
* `fw <code> [files]` - "for each word": `fr` with whitespace separator, but with the word in `$w`. Ignores leading whitespace, so there are no empty words.
* `bf [fd args] <code>` / `br <sep> <code> [files]` / `bl <code> [files]` / `bw <code> [files]` - "batch files/records/lines/words": like `ff`/`fr`/`fl`/`fw`, but run the code once, with all the paths/records/lines/words in the array `$f`/`$r`/`$l`/`$w` (and no `$s`). Can then make use of the fact that providing an array (without extra quotes) in Zsh passes each element as its own argument. E.g., while `ff -e md 'wc -l $f'` runs `wc` once per file (`wc -l file1`, `wc -l file2`, ...), `bf -e md 'wc -l $f'` runs it once on all of them (`wc -l file1 file2 ...`). This is like `fd -x` vs `fd -X`.

Limitations of `ff`/`fr`/`fl`/`fw`/`bf`/`br`/`bl`/`bw`:
* Single-quote the code, otherwise the shell expands `$f` etc. before the function sees it.
* When getting their input from stdin (e.g. `cat list | fl ...`, rather than `fl ... list`), commands in the code would share that stdin by default (only overridden by pipe/redirect *inside* the code). This would be dangerous, as the parts read by the commands in the code would be stolen away from `fr`/`fl`/`fw`/`br`/`bl`/`bw` and wouldn't be part of the record parsing. So:
  * When they get their input from stdin, commands in the code have their stdin redirected to read from terminal's keyboard input by default (so no clash). If there is no terminal, commands get empty input by default.
  * When `fr`/`fl`/`fw`/`br`/`bl`/`bw` get their input from a file argument, commands in the code can read stdin as normal.
* Zsh's behaviour is for an empty value to disappear when unquoted. E.g. for an empty line, `cat $l` becomes `cat`, meaning `cat` will wait for stdin to come from elsewhere (e.g. terminal input, as per above). To instead keep an empty argument, use e.g. `"$l"` in `fl` or `"$l[@]"` in `bl`.
* The code runs in the current shell, so a `cd` or variable assignment carries over to the next file/record and stays afterwards, and `exit` closes the terminal. Wrap the code in `( )` to prevent this.
* Records containing NUL bytes are split at them.
* Unlike `fd -X` and `xargs` (which split a long list of arguments across several runs), `bf`/`br`/`bl` pass all arguments at once. If it's a huge list (tens of thousands), the command taking the arguments can fail with "argument list too long".

#### `shellify`

`shellify [-f] [destination]` reads shell source from stdin and exports standalone shell source, where my custom aliases and functions used in the code are integrated so it can run without depending on my config. Omit the destination (or use `-`) to print the converted script; `-f` allows overwriting a file. You can also pass the source as a second argument after the destination. Use `"$@"` wherever the script should accept runtime arguments. If running the exported script myself, I should use a fresh shell without my custom configuration, e.g. `zsh -f transform.sh` (because otherwise my custom wrappers of standard commands would interfere).

```zsh
# Converting:
shellify transform.sh <<'EOF'
rg 'error' "$@" | p -l 'print uc' | shuffle 1,0
EOF
# Running the outputted script:
zsh -f transform.sh log.txt  # Or bash, if the source is compatible.
```

All aliases and certain supported functions are converted directly within the output code, while the rest get their definitions pasted above the output code as a fallback (within those definitions, calls to other, supported functions may still be converted in-place).

Custom functions that currently support direct conversion: `p`, `shuffle`, `sort`, `uniq`, `fd`, `rg` (except for `--git` and `--git-all` options). Dynamic calls such as `p "$code"` or `shuffle "$order"` always get their full definitions pasted above the code, rather than being converted. Inside exported `p` code, ordinary backticks and `qx(...)` keep Perl's native execution. Commands needing helper definitions or richer shell syntax use a fresh instance of the interpreter executing the generated script. This works recursively, including commands that call `p` again. Unlike interactive `p`, separate backtick calls do not share shell state.

The outputted script still depends on whatever external tools the original code used.
