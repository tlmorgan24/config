# How to use

1. Clone this repo
2. Run `./setup.sh`

I.e.:
```bash
git clone https://github.com/tlmorgan24/config.git
config/setup.sh
rm -r config
```

This runs the two separate scripts required to set everything up. You can run them separately if you prefer, which also gives you the opportunity to enable full disk access (optional, but helpful for some parts of `./copy.sh`):
1. `./install.sh` - install the tools I use and add them to PATH.
2. System Settings -> Privacy & Security -> Full Disk Access -> turn on the terminal you use. Quit and reopen the terminal.
3. `./copy.sh` - to copy the associated config files into their appropriate places in your home directory (assumes same structure as on my mac), and apply any app settings that are set with commands rather than config files. Note this causes Safari to quit. To prevent this and skip the Safari-specific settings, pass `--skip-safari` as an argument to `./copy.sh`.

WARNING: the copying of files into the appropriate places in your home directory will overwrite any file that already exists at the same filepath. If you have parts of an existing config file you want to preserve, copy them into the repo files before running `./setup.sh` or `./copy.sh`.

Note, no `chmod +x` is needed for the setup scripts if cloning from my repo, as they are already tracked as executable. The .local/bin executables are also tracked as such, and `./copy.sh` (therefore `./setup.sh`) preserves these permissions, so no `chmod +x` is needed for these either.

Note .zprofile is not shown in the repo, because your .zprofile is instead appended to programmatically in `./install.sh`.

# Versions

`VERSIONS.md` records the version of every tool this config was last confirmed working with. `./install.sh` always installs the latest versions, so if something breaks after an upgrade, this is what to go back to.

* To generate `VERSIONS.md`, run `./versions.sh`.
* To go back to a Homebrew formula's version - Homebrew only installs the latest version, so copy the old one into a local tap: `brew tap-new $USER/local`, `brew extract --version=<version> <formula> $USER/local`, then `brew uninstall <formula>` and `brew install $USER/local/<formula>@<version>`. Run `brew pin <formula>` to stop a working version from being upgraded in the first place.
* To go back to a Homebrew cask's (app's) version - download that version from the app's website or GitHub releases.
* To go back to a VS Code extension's version - `code --install-extension <id>@<version>`, then turn off auto-update for it (right-click it in the Extensions view).
* To go back to Claude Code's version - `claude install <version>`.

# Keybindings

The convention I use for documenting shortcuts: keys joined by `+` without spaces, and modifiers in `ctrl+alt+cmd+shift` order. Use `alt` for the Mac Option key, `up`/`down`/`left`/`right` for arrow keys, `backspace` and `enter`.

Note certain config files have a required syntax that may depart from this convention.

Different keyboard layouts exist, so shift + a given character may represent different characters on different keyboards. This can be confusing, e.g. is the shortcut `cmd+shift+1` or `cmd+!`? They are the same combination of keys on a US keyboard, but if you move to another keyboard with `1`/`!` in different places, which character do you follow? I aim to document things as follows: for letters, always write in lowercase, with shift used explicitly where necessary (e.g. `ctrl+shift+d`, rather than `ctrl+D`, which could be confused for `ctrl+d`). For non-letters, write either the shifted character or `shift` + the unshifted character, depending on which one the application expects you to follow on an arbitrary keyboard.

## Background

A terminal sends the commands you type to the command-line program it is connected to (e.g. Zsh). It’s easy to assume that the terminal "holds" the text you type, and only sends it once you press enter. But actually, everything you type immediately gets sent to the program (and the program usually prints the character you sent, so you can see it).

For this reason, if you want to edit the command you’re typing, it’s the program’s job (not the terminal’s). I.e.: you type a character → terminal sends character (or an associated **keybinding**) to the program → programs responds according to its own rules/config.

While it’s up to the program, there are some common shortcuts many implement. E.g. `ctrl+a` usually moves cursor to start of line. But these shortcuts are not always intuitive, and generally do not match the natural Mac text-editing shortcuts (e.g. `cmd+left` to move to start of line). Therefore, I prefer to give the terminal a keybinding to let me type the natural shortcut while the command-line program handles its more expected shortcut (e.g. `cmd+left` gets sent as `ctrl+a`). If the program still does not respond to the shortcut as I want, I edit its config on a program-by-program basis.

Note there are different notations to represent the same bytes:

- `^X` denotes `ctrl+x`; the uppercase letter is part of caret notation and does not imply shift.
- `^_` denotes byte `0x1f`, which Zsh binds to undo. My terminals send this byte for `cmd+z`; the notation describes the byte, not the physical keys.
- `^?` (**delete**) may equivalently be written as `DEL`.
- `\e` (**escape**) may equivalently be written as `ESC`, `^[`, `\x1b` or `\u001b`. Also, pressing `alt+<character>` is mapped by most terminals to send the same as `\e<character>`.

## My keybindings & associated shortcuts

The keybinding I choose is either the most standard one for the intended behaviour (maximising the likelihood it will be properly interpreted by various programs, therefore minimising amount of program-specific config required), or the one already used by Ghostty & VS Code (presumably with the same reason in mind).

In the table, I specify whether the keybinding is already used by the terminal (Ghostty / Kitty / VS Code) by default or if I custom-specified it. The Zsh and Vim columns give the intended behaviour in each program, followed by whether the program does it by default or through my custom config (e.g. "Default (1), custom (2)" when the default only does part (1)). The Claude Code column compares Claude Code's prompt box with the intended Zsh behaviour, saying whether it does so by default or through my `prompt-select` mod (see Claude Code below).

| **Shortcut** | **Keybinding used** | **Other popular bindings** | **Ghostty** | **Kitty** | **VS Code Terminal** | **VS Code** | **Vim** | **Zsh** | **Claude Code** |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Type a printable ASCII character other than "wrapping punctuation" | N/A | N/A | N/A | N/A | N/A | (1) If text is selected, erase that text (2) Insert the character. Default | Insert character in INSERT mode, command in NORMAL/VISUAL mode. Default | Same as VS Code. Default (2), custom (1) | Same as Zsh |
| Type an opening "wrapping punctuation" mark (`(`, `[`, `{`, `'`, `"`, or backtick). | N/A | N/A | N/A | N/A | N/A | If text is selected, wrap that text (e.g. with `foo` selected, typing `[` yields `[foo]`); else, insert the character as normal. Default | In VISUAL MODE, wrap selected text, then enter INSERT mode (other modes unchanged). Custom | Same as VS Code. Custom | Same as Zsh |
| left | `\e[D` | `^B` | Default | Default | Default | (1) If nothing selected, move back one character (2) Else, cancel selection. Default | Move in NORMAL/INSERT mode, expand selection in VISUAL mode. Default | Same as VS Code. Default (1), custom (2) | Same as Zsh |
| right  | `\e[C` | `^F` | Default | Default | Default | (1) If nothing selected, move forward one character (2) Else, cancel selection. Default | Move in NORMAL/INSERT mode, expand selection in VISUAL mode. Default | Same as VS Code. Default (1), custom (2) | Same as Zsh |
| alt+left | `\eb` | | Default | Custom | Default | Move back one word, cancelling selection if there is one. Default | Move in NORMAL/INSERT mode, expand selection in VISUAL mode. Custom | Same as VS Code. Default movement, custom cancelling | Same as Zsh |
| alt+right | `\ef` | | Default | Custom | Default | Move forward one word, cancelling selection if there is one. Default | Move in NORMAL/INSERT mode, expand selection in VISUAL mode. Custom | Same as VS Code. Default movement, custom cancelling | Same as Zsh |
| cmd+left | `^A` | | Default | Custom | Default | Move to immediately before first non-whitespace character of line (if already there, move to start of line), cancelling selection if there is one. Custom | Same as VS Code, but move in NORMAL/INSERT mode and expand selection in VISUAL mode. Custom | Move to start of line, cancelling selection if there is one. Default movement, custom cancelling | Same as Zsh |
| cmd+right | `^E` | | Default | Custom | Default | Move to end of line, cancelling selection if there is one. Default | Move in NORMAL/INSERT mode, expand selection in VISUAL mode. Custom | Same as VS Code. Default movement, custom cancelling | Same as Zsh |
| up | `\e[A` | `^P` | Default | Default | Default | Move up a line as wrapped on screen (or start of line if on first line), cancelling selection if there is one. Default | Move up a "true" line (not as wrapped on screen) in NORMAL/INSERT mode, expand selection in VISUAL mode. Default | Like VS Code, but move by "true" line, or to previous command if on first line. Custom selection-cancellation, otherwise default | Like Zsh, but move by line as wrapped on screen |
| down | `\e[B` | `^N` | Default | Default | Default | Move down a line as wrapped on screen (or start of line if on first line), cancelling selection if there is one. Default | Move up a "true" line (not as wrapped on screen) in NORMAL/INSERT mode, expand selection in VISUAL mode. Default | Like VS Code, but move by "true" line, or to next command if on last line. Custom selection-cancellation, otherwise default | Like Zsh, but move by line as wrapped on screen |
| alt+up | `\e[1;3A` |  | Custom | Custom | Custom | Move to start of paragraph (jumps to above paragraph if already at start of current paragraph), cancelling selection if there is one. Custom | As for VS Code, moving in NORMAL/INSERT mode and extending selection in VISUAL mode | | As for VS Code |
| alt+down | `\e[1;3B` |  | Custom | Custom | Custom | Move to end of paragraph (jumps to below paragraph if already at end of current paragraph), cancelling selection if there is one. Custom | As for VS Code, moving in NORMAL/INSERT mode and extending selection in VISUAL mode | | As for VS Code |
| cmd+up | `\e[1;9A` | | Custom | Custom | Custom | Move to start of file, cancelling selection if there is one. Default | Move to start of file in NORMAL/INSERT mode, expand selection in VISUAL mode. Custom | Move to start of command, cancelling selection if there is one. Custom | Same as Zsh |
| cmd+down | `\e[1;9B` | | Custom | Custom | Custom | Move to end of file, cancelling selection if there is one. Default | Move to end of file in NORMAL/INSERT mode, expand selection in VISUAL mode. Custom | Move to end of command, cancelling selection if there is one. Custom | Same as Zsh |
| backspace | `^?` | `^H` | Default | Default | Default | If text is selected, erase that text; otherwise, delete the character before the cursor. Default | Delete character before cursor in INSERT mode, act like `c` (rather than Vim's default `d`) in VISUAL mode. Default INSERT, custom VISUAL | Same as VS Code. Default (non-selection), custom (selection) | Same as Zsh |
| fn+backspace | `\e[3~` | `^D` | Default | Default | Default | Delete the character under the cursor. Default | | Same as VS Code. Default | Same as Zsh |
| alt+backspace | `\e^?` | `^W` | Default | Default | Default | Delete back to the start of the current word. Default | Do so in INSERT mode. Custom | Same as VS Code. Default | Same as Zsh |
| cmd+backspace | `^U` |  | Default | Custom | Default | Delete to immediately before first non-whitespace character of line (if already there, delete to start of line). Custom | Same as VS Code, but only in INSERT mode. Custom | Delete back to start of line. Custom | Same as Zsh |
| shift+left | `\e[1;2D` |  | Default | Default | Default | Expand the selection left by one character. Default | Do so in VISUAL mode (automatically enter VISUAL mode if currently in NORMAL/INSERT). Custom | Same as VS Code. Custom | Same as Zsh |
| shift+right | `\e[1;2C` |  | Default | Default | Default | Expand the selection right by one character. Default | Do so in VISUAL mode (automatically enter VISUAL mode if currently in NORMAL/INSERT). Custom | Same as VS Code. Custom | Same as Zsh |
| alt+shift+left | `\e[1;4D` |  | Default | Default | Default | Expand the selection to the start of the current word. Default | Do so in VISUAL mode (automatically enter VISUAL mode if currently in NORMAL/INSERT). Custom | Same as VS Code. Custom | Same as Zsh |
| alt+shift+right | `\e[1;4C` |  | Default | Default | Default | Expand the selection to the end of the current word. Default | Do so in VISUAL mode (automatically enter VISUAL mode if currently in NORMAL/INSERT). Custom | Same as VS Code. Custom | Same as Zsh |
| cmd+shift+left | `\e[1;10D` |  | Default | Default | Custom | Expand the selection to the location that cmd+left would reach. Default | Do so in VISUAL mode (automatically enter VISUAL mode if currently in NORMAL/INSERT). Custom | Same as VS Code. Custom | Same as Zsh |
| cmd+shift+right | `\e[1;10C` |  | Default | Default | Custom | Expand the selection to the location that cmd+right would reach. Default | Do so in VISUAL mode (automatically enter VISUAL mode if currently in NORMAL/INSERT). Custom | Same as VS Code. Custom | Same as Zsh |
| shift+up | `\e[1;2A` |  | Default | Default | Default | Expand selection to location that would be reached by up. Default | Do so in VISUAL mode (automatically enter VISUAL mode if currently in NORMAL/INSERT). Custom | Same as VS Code. Custom | Not possible: the prompt box handles shift+up/down itself without telling mods, and no keybinding can take them first |
| shift+down | `\e[1;2B` |  | Default | Default | Default | Expand selection to location that would be reached by down. Default | Do so in VISUAL mode (automatically enter VISUAL mode if currently in NORMAL/INSERT). Custom | Same as VS Code. Custom | Not possible (see shift+up) |
| alt+shift+up | `\e[1;4A` |  | Custom | Custom | Custom | Expand selection to location that would be reached by alt+up. Custom | Do so in VISUAL mode (automatically enter VISUAL mode if currently in NORMAL/INSERT). Custom | | As for VS Code |
| alt+shift+down | `\e[1;4B` |  | Custom | Custom | Custom | Expand selection to location that would be reached by alt+down. Custom |Do so in VISUAL mode (automatically enter VISUAL mode if currently in NORMAL/INSERT). Custom | | As for VS Code |
| cmd+shift+up | `\e[1;10A` |  | Custom | Default | Custom | Expand selection to start of file. Default | Expand selection to start of file in VISUAL mode (automatically enter VISUAL mode if currently in NORMAL/INSERT). Custom | Expand selection to start of command. Custom | Same as Zsh, except forced to make the cursor end up at the far end of the selection rather than going to the start (a mod can't otherwise make backspace delete a selection reaching the start) |
| cmd+shift+down | `\e[1;10B` |  | Custom | Default | Custom | Expand selection to end of file. Default | Expand selection to end of file in VISUAL mode (automatically enter VISUAL mode if currently in NORMAL/INSERT). Custom | Expand selection to end of command. Custom | Same as Zsh |
| ctrl+alt+up | `\e[1;7A` |  | Custom | Custom | Custom | Expand selection to contents of enclosing "wrapping punctuation". This includes `()`, `[]`, `{}`, `''`, `""`, backticks, or (for XML-style languages) markup element. Custom | Same as VS Code, using VISUAL mode | Same as VS Code | Same as VS Code |
| ctrl+alt+down | `\e[1;7B` |  | Custom | Custom | Custom | Shrink back to the selection before the last ctrl+alt+up expansion. Custom | Same as VS Code, using VISUAL mode | Same as VS Code | Same as VS Code |
| ctrl+cmd+up | `\e[1;13A` |  | Custom | Custom | Custom | Move the current line or selected lines up. Rebinded the default shortcut | As for VS Code. Custom | | |
| ctrl+cmd+down | `\e[1;13B` |  | Custom | Custom | Custom | Move the current line or selected lines down. Rebinded the default shortcut | As for VS Code. Custom | | |
| ctrl+alt+cmd+up | `\e[1;15A` |  | Custom | Custom | Custom | Duplicate the current line or selected lines up. Rebinded the default shortcut | As for VS Code. Custom | | |
| ctrl+alt+cmd+down | `\e[1;15B` |  | Custom | Custom | Custom | Duplicate the current line or selected lines down. Rebinded the default shortcut | As for VS Code. Custom | | |
| cmd+a | `\e[97;9u` |  | Custom | Custom | Custom | Select all. Default | Select the whole file. Custom | | |
| cmd+c (see below) | `\e[99;9u` |  | Default | Custom | Custom | Copy selection. Default | Copy visual mode selection to clipboard (not to Vim register, which is done with `y`). Custom | Copy program's selection to the clipboard. Custom | Same as Zsh, except if nothing selected in the prompt box, copies what is selected with the mouse instead |
| cmd+x | `\e[120;9u` |  | Custom | Default | Custom | Cut the selection (i.e. delete it and copy it to the clipboard). Default | As for copy, but also erase selected text and enter insert mode. Custom | Same as VS Code. Custom | Same as Zsh |
| cmd+v | | | | | | If text is selected, delete it; then paste from the clipboard. Default | Paste from clipboard in INSERT mode. Default | Same as VS Code. Custom deletion of selection, otherwise default | Same as Zsh |
| cmd+z | `^_` |  | Custom | Custom | Custom | Undo. Default | Undo. Custom | Undo. Default | Undo. Default |
| cmd+shift+z | `^[/` |  | Custom | Custom | Custom | Redo. Default | Redo. Custom | Redo. Custom | Not supported: Claude Code has no redo, and reads `^[/` as alt+/, which types `/` (and reaches mods exactly like typing `/`, so a mod can't add redo) |
| tab | `^I` |  | Default | Default | Default | Insert an indent in the current line, or indent selected lines by one level. Default | Insert indent in INSERT mode, indent selected lines by one level in VISUAL mode. Default INSERT, custom VISUAL | Autocomplete. Default | Autocomplete. Default |
| shift+tab | `\e[Z` |  | Default | Default | Default | Unindent the current line or selected lines by one level. Default | Unindent current line (INSERT mode) or selected lines (VISUAL mode) by one level. Custom | | |
| cmd+] | `\e[93;9u` |  | Custom | Default | Custom | Indent the current line or selected lines by one level. Default | Indent current line (NORMAL/INSERT mode) or selected lines (VISUAL mode) by one level. Custom | | |
| cmd+[ | `\e[91;9u` |  | Custom | Default | Custom | Unindent the current line or selected lines by one level. Default | Unindent current line (NORMAL/INSERT mode) or selected lines (VISUAL mode) by one level. Custom | | |
| cmd+enter | `\e[13;9u` |  | Custom | Custom | Custom | Start new line below current line (regardless of cursor position within current line). Default | Save and quit (i.e., `:wq`), from any mode | Queue a command (see details below). Custom | Queue a prompt (see custom mod below) |
| cmd+e | `\e[101;9u` | `^X^E` | Custom | Default | Custom | | | Edit command line (or just the selection, if there is one) in `$EDITOR` (Vim), starting in NORMAL mode at the cursor (INSERT mode if the command line is empty). Saving and quitting puts the edited text back on the command line, without running it. Custom: wrapped an existing function, to pass the shell's aliases etc to Vim, and ensured Vim colours the command exactly as zsh does. Vim starts in INSERT mode on an empty command line by `.vim/plugin/insert-when-empty.vim` | Edit the whole prompt in `$EDITOR` (Vim), even if there is a selection (default action, bound in `keybindings.json`), starting in NORMAL mode at the start of the cursor's line (Claude Code tells Vim the cursor's line, but not its column), or in INSERT mode if the prompt is empty. |
| cmd+s | `\e[115;9u` |  | Custom | Default | Custom | Save. Default | Save (i.e., `:w`), from any mode. Custom | | |

Selections in the table refer to the program's selection, rather than the terminal's selection (e.g. from a mouse drag in most situations). If the terminal has a selection, cmd+c copies the terminal's selection; else, the keybinding (`\x1b[99;9u`) gets sent to the program. The exception is Ghostty, which only sends the keybinding if the program enables the Kitty keyboard protocol (e.g. Vim does, so cmd+c works there). I also configure cmd+shift+c to send the same `\x1b[99;9u` keybinding, regardless of terminal selection, so there is always a way to send a copy instruction to the program.

In Claude Code and Vim, the first character of a leftward selection shows unhighlighted, as they never highlight the character under the cursor.

# Terminals (Ghostty, Kitty & VS Code)

## Shortcuts

* ctrl+up/down - jump to the previous/next command's prompt, e.g. to get back past a long output.

## Comparison

The differences I am aware of at the time of writing are:
* Options to apply a Ghostty's keybinding conditionally are limited (VS Code has `when` clauses, and Kitty can run a Python kitten). So, can't depend on what's running in the terminal, so Ghostty's ctrl+up/down prompt jumping can't hand the keys over to Claude Code instead. This is also the reason why Ghostty can only send through cmd+c if a program enables the Kitty keyboard protocol (see above).
* VS Code doesn't support the Kitty graphics protocol, and draws images badly with the two protocols it does have (Sixel and iTerm2's), so `browse` doesn't show images there.
* VS Code has cursor delay when switching vim mode (e.g. if insert mode is bar cursor and normal mode is block cursor, it takes about a second for it to change to a block cursor when entering normal mode). AI keeps saying it would be fixed by ttimeoutlen, but it is wrong.
* VS Code needs alt+click, while others just need a click, to move the cursor within the command at the zsh prompt. Kitty is has a massive delay when doing click-to-move, which I couldn't solve. None of the terminals allow clicking to move on a multi-line command (as the earlier lines have already been sent to e.g. Zsh).
* In programs that use the mouse themselves (e.g. Vim), shift+drag makes a terminal selection in Ghostty and Kitty, but VS Code can only do this with alt+drag, and only after turning on `terminal.integrated.macOptionClickForcesSelection`. This stops alt+click moving the cursor in the command, so I leave it off.
* VS Code requires opening the full app, which is more overhead.
* VS Code's terminal can integrate with the rest of VS Code (e.g. cmd+click on a `file:line` reference in any output opens the file at that line, Claude Code sees the lines selected in the editor, etc).

# Other shortcuts

## Zsh

### Settings

Shell configuration lives in `.zshrc`, with feature modules under `.zsh/`. Standalone commands live in `.local/bin/` (or are compiled to there when running `./copy.sh`), with private helpers under `.local/share/`.

I keep `SH_WORD_SPLIT` and `GLOB_SUBST` off, and set IFS to be `\n`. This means word splitting never occurs for parameter expansion, and only splits at newlines for command substitution. This is because my commands which output a list of items generally output one item per line (if a line has spaces, it is still the same item). If you do ever want arguments to be split on whitespace, can use my custom `bw` command as alternative (below).

### Search and navigation

* `fzf` - each line of its stdin becomes an option you can choose from interactively. Type to fuzzy search, navigate options with up/down arrows, then choose one by pressing enter. The chosen option then gets passed to its stdout.
* Tab - autocomplete command/argument (e.g. `vim fi<TAB>` might autocomplete as `vim file123.txt`)
* ctrl+r (see `cmdlog` below) - type to fuzzy search through command history, navigate with up/down arrows. Press enter to paste the command into the command line at the cursor. The preview shows where and when the command was last run, its exit status and its output. Press alt+r to toggle between commands from all directories and only those run in the current directory. Press alt+t to toggle syntax highlighting of the listed commands. Press alt+s to cycle the search mode (shown in the prompt) between fuzzy, words (each word must appear exactly, in any order), phrase (the whole query must appear exactly, spaces included), and regex (ripgrep syntax). alt+i toggles case-insensitive search (on by default).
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

* ctrl+z then cmd+enter - queue commands. While a command runs, press ctrl+z to suspend it, then type the next command and press cmd+enter to queue it and resume the first. Queued commands run in turn once the previous one succeeds (ctrl+z then cmd+enter again to queue more). cmd+enter on an empty line just resumes without adding anything more to queue. A failure, ctrl+c, or `unqueue` drops the queue. `requeue` repopulates and executes the queue. E.g. if `cmd` fails, running `cmd && requeue` retries it with the same queue that the previous failure dropped.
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
* `uniq` is wrapped to support a `-g`/`--global` option, which compares records across the entire input (rather than just adjacent ones). This works intuitively with the usual `uniq` options: `-g` alone keeps the first occurrence of each record; `-gd` keeps the first occurrence of records that have duplicates; `-gD` prints every occurrence of records that have duplicates, in their original input order.
* `mkcd <dir>` - like `cd`, but creates the directory first if does not exist.
* `flatten [-r] <directory>` - moves directory's contents (including subdirectories, if `-r`/`--recursive` option given) into its parent, then removes the empty directory(s).
* `mkcp [flags] <source>... <dest>` / `mkmv [flags] <source>... <dest>` - like `cp`/`mv`, but creates the destination directory first if does not exist (and, like my `cp`/`mv`, asks before overwriting). As per `cp`/`mv`'s rules, the directory is `dest` itself if it ends in `/` or there are multiple sources, otherwise its parent (or the directory given to GNU's `-t`).
* `mkp <path>` - creates the parent directory of `path` if it does not exist, then prints `path`. Useful for redirecting with automatic mkdir, e.g. `cmd > "$(mkp out/sub/file)"` (also works with `>>`, `2>`, etc).
* `goinit [directory [module name]]` - quickly initialise a Go program: mkcd into the directory, init a module there, create boilerplate main.go, and open in VS Code for you to edit and run. Directory defaults to CWD (pass "" to give a module name without changing directory) and the module name defaults to draft. Aborts if main.go already exists in the directory (should use `code .` to open existing project).
* `pyinit [directory]` - quickly initialise a Python program: mkcd into the directory, create a .venv there with `uv venv`, activate it in the current shell, create boilerplate main.py, and open in VS Code for you to edit and run. Directory defaults to CWD. Aborts if main.py or .venv already exists in the directory (should use `code .` to open existing project).

Note the `cp`/`mv`/`rm` protections only apply to commands the shell itself runs: typed directly, loops, subshells etc. Commands started by other programs get the real ones, e.g. `fd -x`, `find -exec`/`-delete`, `xargs`, `sudo`, `sh -c` and scripts. However, my custom `ff`/`fr`/`fl`/`bf`/`br`/`bl` are set up to run through the shell, so the protections apply. Therefore, prefer `ff`/`bf` over `fd -x`/`fd -X` for anything that might be destructive.

### Text processing

* `p` - alias for `perl -ane`, while still allowing extra flags to be passed without `-e` swallowing them. Also supports extra options/syntax:
  * `-R<sep>` option, where `<sep>` is a custom record separator, acting like the record counterpart of `-F` (separator is a regex pattern, just like `-F`). For fixed-string separators (i.e., where the regex can only represent one string), `$/` is set to this throughout, and normal Perl behaviour applies. Otherwise, `$/` changes per-record as the separator that ended the current record (`undef` outside the loop or for an unterminated final record), and explicitly assigning it reverts to usual Perl behaviour (becomes the separator that will end the next record, and is preserved until reassigned). Empty `-R ` slurps each file as one record (like `perl -0777`) and `$/` is `undef`.
  * `once(<range>)` latches a flip-flop operator after its first range, instead of allowing it to flip back on. E.g. `once(/START/ ... /END/)` is truthy from first record containing START to next record containing END (inclusive), and stays falsy thereafter even if START is seen again. Do not use two `once()`s in the same line of perl, as they would share state.
  * Perl's usual backticks and `qx(...)` to run shell code are set up to run in one persistent zsh, which loads `.zshrc`, so can use my aliases, functions etc. They return stdout and display any stderr. Shell commands have empty stdin unless redirected, so they cannot consume p's record input. Interactive programs and background jobs are unsupported. 
  * Set up to inherit scalar variables from the calling shell, including unexported ones, at startup as Perl strings. Shell assignments made during the session (e.g. `qx(price=25)`) do not change the Perl variables, and are applied to the calling shell on exit. Standard Perl assignments stay within Perl.
* `shuffle [options] [new-order [files]]` - rearrange/modify fields with a simpler syntax than awk/perl.
  * Use `-R<sep>` and `-F<sep>` for input record/field separator (regex), `-r<sep>` and `-f<sep>` for output separator (string, defaulting to what was matched by `-R` and `-F`). `-A<re>`/`-Z<re>` to remove start/end record boundaries (regex) before processing, and `-a<str>`/`-z<str>` to add back at end (default to what was matched by `-A<re>`/`-Z<re>`). `-t` trims whitespace from each field before processing. If a record doesn't have enough fields or doesn't match the boundary regex, error is thrown by default. Alternatively, `-p` prints it out unchanged or `-x`/`--skip` skips it.
  * `new-order` comprises comma-separated entries to build the output from the input fields: 0-based indices (negative counts from end), inclusive ranges in either direction (`0--2`, `-1-0`), exclusions from `...` (`!i`, `!i-j`), remaining fields `...`, strings `"s"`, or `join("delimiter", list)` (e.g. `join("",1-5,7)`).
  * `new-order` can be omitted if providing stdin rather than files, defaulting to `0--1` (all fields).
  * Use `--uniq [uniq options]` or `--sort [sort options]` to automatically use `sort` and `uniq` (see below) before the shuffle itself without having to respecify the same input separators. The order is `sort -> uniq -> shuffle` regardless of option order.
* `sort` and `uniq` are wrapped to accept `--fields <selection>` to use a tuple of the selected fields as the comparison key. Selections use the same grammar as `shuffle` (zero-based, comma-separated fields/ranges).
  * When `--fields` is used, `shuffle`'s input options are additionally accepted (`-R`, `-F`/`--field-sep`, `-A`/`--start`, `-Z`, etc), but not its output formatting options (e.g. `-r`, `f`, `a`, `z`). This means, for `sort --fields`, `-R` and `-t` mean "record separator" and "trim", whereas without `--fields`, they use `sort`'s native meaning. The native meaning is preserved for other options (e.g. `-r` means "reverse", regardless of whether `--fields` is used).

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

#### Shellify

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

## Python

`python` is an alias for `python3`. `uv` is used to manage virtual environments, and `pip`/`pip3` are set up to run `uv pip`. Python defaults to its own personal venv, with ipython and useful packages for interactive work. Activating another venv takes precedence.

### ipython

`py` launches `ipython` with `from math import *; from statistics import *; from numpy import argmin, argmax, argsort, percentile` run automatically at startup.

IPython is like a regular python REPL, with some useful additions like `!<shell code>` to execute shell code and `{}` to substitute result of python expression within that shell code. E.g.:

```python
# Bash: price=25; ipython
price = float(price) * 1.09  # 27.25
!echo {price + 3}            # 30.25 (evaluate Python, then pass the result to shell)
output = !ls                 # Store stdout of command as string
```

`ipython` is set up to start with a persistent zsh which loads my `.zshrc`, so shell code can use my custom aliases etc. It also inherits scalar variables from the calling shell, including unexported ones, as Python strings. Shell assignments made during the session (e.g. `!price=25`) do not change the Python variables. Any updated shell values are applied to the calling shell on exit. Standard Python assignments stay within Python.

* Directory changes through shell commands, `%cd`, or `os.chdir` stay synchronised.
* ctrl+c cancels a shell command while retaining the session.
* `_exit_code` holds the status of the last-executed shell command.
* `!command` returns stdout as a single string (waits until the command finishes). Stderr is displayed separately, or use `!command 2>&1` to include stderr in the string. An empty result is `""`. Use `.splitlines()` when you want a list of lines.
* Commands have empty stdin unless they use a pipe or file redirect. Interactive programs (editors, fzf, password prompts) and background jobs are unsupported; use the normal terminal for those.

`ipython` also provides `_` for last result (like `ans` on a calculator). However, this behaviour is lost if you ever assign to `_` (which happens a lot when ignoring return values). I have not done anything to improve this.

## Git

### Simple aliases

* `ga` - alias for `git add` 
* `gaa` - alias for `git add -u` - adds tracked files (like the -a in `git commit -a`)
* `gad` - alias for `git add .` - 'd' stands for 'dot' or 'directory', as stages entire current directory (except .gitignored files)
* `gap` - alias for `git add -p .` - stages changes interactively, patch by patch (instead of entire files)
* `gaar` - alias for `git add -u && git restore --staged`
* `gadr` - alias for `git add . && git restore --staged`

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

* `gl` - alias for `git log --oneline`
* `glt` - alias for `git log --graph --oneline --all` - tree view of all commits
* `gs` - alias for `git status`

### Syncing with remotes

* `push [options]` - pushes current branch to its upstream (if one is configured) or the same-name branch on origin (setting this as the upstream). Options (e.g. `--tags`) are passed to `git push`, except `-f`/`--force` becomes `--force-with-lease --force-if-includes`, so a force push can't overwrite remote commits you haven't integrated locally (use `git push --force` directly to overwrite them anyway).
* `pull [options]` - merges current branch's remote into local. Options (e.g. `--rebase`) are passed to `git pull`.
* `reset-origin <branch>` - resets chosen local branch to its corresponding remote branch, keeping uncommitted changes (aborts if any are in files that differ from the remote branch). The remote branch is automatically fetched. If the local branch has commits that the remote branch doesn't, lists them and asks for confirmation before dropping them.
* `reset-main` - equivalent to `reset-origin main`
* `rebase-origin <branch> [options]` - rebases current branch onto chosen remote branch. The remote branch is automatically fetched before the rebase. Options (e.g. `--autostash`) are passed to `git rebase`.
* `rebase-main [options]` - equivalent to `rebase-origin main [options]`
* `merge-origin <branch> [options]` - merges chosen remote branch into current branch. The remote branch is automatically fetched before the merge. Options (e.g. `--no-ff`) are passed to `git merge`.
* `merge-main [options]` - equivalent to `merge-origin main [options]`

### Other
* `restore [options] <path>` - like `git restore` (with same options), but defaults to `--staged --worktree` and asks for confirmation before overwriting untracked files. 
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

Note (to make the tools work intuitively), `pick` can mark any commit HEAD doesn't already contain, whereas `rebase` and `drop` can only mark commits it DOES contain (with further limitations if there are merge commits).

## Vim

* Run `vim file:number` to open a file at a specific line (still accepts the usual `vim file +number` syntax).
* Mouse click -	move cursor
* Mouse drag - enter visual mode and select dragged-over region
* shift+mouse drag (not in VS Code) - terminal selection (rather than vim selection), copyable to clipboard with cmd+c
* Backspace - if in insert mode, deletes character before cursor. If in visual mode, acts like `c`
* The insert mode text editing shortcuts in the table above also work on the command line (`:`, `/` and `?`): alt+left/right (move by word, stopping where `b`/`w` do), cmd+left/right and cmd+up/down (start/end of command line), alt+backspace and cmd+backspace (delete back to start of word/line). The selection, undo and indent shortcuts have no command line equivalent
* Pasting a command that starts with `:` (e.g. `:set number`) onto an empty `:` command line drops the pasted `:`, so it doesn't end up as `::set number`

The usual vim keybindings continue to work (d/y/c to delete/yank/change, etc).

## Claude Code

`.claude/` is copied to `~/.claude` by `./copy.sh`, so it applies to every Claude Code account on the machine.

* `CLAUDE.md` - instructions for every project (e.g. no Claude attribution in anything it writes; never kill processes by name or pattern).
* `settings.json` - settings, including hooks/mods as below. Note, this replaces the machine's `~/.claude/settings.json`, so settings changed from inside Claude Code (e.g. `/model`) are lost on the next `./copy.sh` unless copied into the repo.
* ctrl+r - opens `/resume`
* Esc Esc - opens `/rewind`
* cmd+enter - sends prompt to queue, only to be run when Claude has finished answering its current prompt (and any others already in the queue). Queued messages are listed above the prompt box until they are sent.
* ctrl+left/right - navigate to older/newer queued messages for editing. Enter or cmd+enter puts the edited text back in its place in the queue, or deletes it if the box is empty. ctrl+esc cancels the editing instead, undoing every edit since the first ctrl+left. While editing queued messages, Claude is prevented from moving onto anything in the queue, to let you make any edits without fear that it will read anything before you are ready.
* ctrl+up/down - scroll the transcript to the previous/next prompt I sent, as the terminal does between shell prompts. From partway through a turn, ctrl+up first goes to that turn's own prompt. Done by my `prompt-jump` mod. This replaces Claude Code's own ctrl+up/down for scrolling the diff view's file list. Only works in VS Code and Kitty's terminals, as Ghostty can't be configured to conditionally take ctrl+up/down for itself vs pass to claude.
* `/copy-session` - copy this session's transcript to the clipboard as Markdown, e.g. to search it with `v | rg <pattern>`. Runs straight away, even while Claude is answering. Done by my `copy-session` mod.
* `claude-search` (outside of Claude) - search every Claude Code session I've had, from any directory. Each line of every transcript is an option, labelled with its session's date and directory. Like with the ctrl+r tool, can search fuzzy, words, phrase, and regex (alt+s cycles between them) and alt+i toggles case-insensitive search (on by default). Newer sessions rank first among equally good matches. alt+r toggles between sessions in all directories and only those started in the current directory (as in the ctrl+r tool). The preview shows the line in its session's transcript, with Markdown highlighting. Press enter to continue that session with `claude --resume`, in the directory it was started in (the shell then stays in that directory).
* `claude-transcripts` (outside of Claude) - bring the cache of every session's transcript (as Markdown) in `~/.cache/claude-transcripts` up to date, and print its path. E.g. `rg -i <pattern> $(claude-transcripts)`. `claude-search` runs it each time, so it is automatically up to date.
* `hooks/guard-process-kill.sh` - runs before every shell command and file write Claude makes, and makes Claude Code ask before anything that could kill processes it didn't start (`pkill`, `killall`, `kill` with `pgrep`/`ps`/`lsof`, `kill -1`, process groups, `psutil`/`killpg` in code). Added after a pattern kill force-closed all my open terminals. If the hook itself fails (e.g. `jq` missing), it blocks the action rather than letting it through. Review or disable it with `/hooks` in Claude Code.

Also, Claude Code is prevented from loading my full .zshrc by the `[[ -n "$CLAUDECODE" ]] && return` line there. This prevents the shell commands it runs having behaviour it doesn't expect.

### Review tool

Usage: `/review <spec-file> [--rounds <n>] [--model <model>] [--base <commit>]`

* Gets an independent reviewer to check the changes made in this session against a spec the user wrote. The folder must be using git. All changes since the session started are included, regardless whether made by this session's agent (the "writer") or other means (user or another agent). Alternatively, pass `--base <commit>` to diff against a commit. The writer can fix or dispute each finding in a "fix round", and each fix round is followed by another review, which checks the fixes and looks for new problems in them. If the writer disputes a finding, it does not go back to the reviewer; if the reviewer confirms a fix, it does not go back to the writer. The back-and-forth continues until all are disputed/confirmed, or until `--rounds` fix rounds are finished (default 1), after which a summary is given to the user. E.g. `--rounds 0` means reviewer reports directly back without letting writer fix anything. The reviewer's instructions are in `review/reviewer-prompt.md`, and the writer's instructions are in `commands/review.md`.
* `<spec-file>` can be an absolute or relative path. A relative path is resolved against the folder the writer's shell is in, which is the folder the session started in, unless Claude has `cd`'d somewhere else during the session. If unsure, use an absolute path. `--model` is passed straight to `claude -p --model`, so it takes an alias for the latest model of a family (`sonnet`, the default; `opus`; `haiku`; or `fable`), or a full model ID (e.g. `claude-opus-5-5`). E.g. `/review spec.md --model opus --rounds 2`.
* Beyond the necessary communication between writer and reviewer, they are isolated from each other as much as possible. The reviewer is a separate headless Claude Code (`claude -p`, Sonnet by default, with read-only tools), and its prompt is built by `review/review.sh` rather than by the writer, so it only ever sees the spec, diff and repo. It never sees the original session's conversation. The spec is copied when the review starts, so the writer is less likely to change it between reviews (and so the user can delete the original without waiting for the review to finish). At the end, the review summary is given to the writer so it can print it in the main session. This is for convenience, but while it is told to copy the summary exactly as it is, it could still misbehave. So, you can also check the original summary in `~/.cache/claude-review/<session id>/summary.md`, or run `~/.claude/review/review.sh summary` to print the latest summary from any session.

## PDFs

### Reslice

`reslice [options] input.pdf output.pdf` - re-paginate a PDF by treating its pages as one vertical strip, scaling to the target width, and cutting into new pages. Text stays selectable and vector graphics stay vector; links and bookmarks are not carried over.

* `--page a4` (default), `a3`, `a5`, `letter`, `legal`, or `<width>x<height>` in mm sets the target size.
* `--margin <mm>` adds a margin (default 0).
* `-A <fraction>`, `-B <fraction>`, or `-C <fraction>` searches for blank gaps after, before, or around each nominal cut. For example, `-C 0.1` searches within 10% of the nominal content height on either side. Page heights can then vary; the last page is padded to at least the target height.

E.g.: `reslice --page a4 -C 0.1 capture.pdf paginated.pdf`.

### Cropping PDFs

Usage: `pdfcrop [options] <input-path> <output-path> `

Options:
  * --pages <selection> - page number(s) to crop, as comma-separated ranges, e.g. '1-3,5,7'
  * --all <mm> - amount to crop from to all sides of the selected pages (can override selected sides below)
  * --top <mm> - override crop amount from top
  * --right <mm> - override crop amount from right
  * --bottom <mm> - override crop amount from bottom
  * --left <mm> - override crop amount from left
  * `--force` - allow overwriting an existing output file
  * `--upw`, `--opw`, `--upw-file`, `--opw-file` - pass PDF passwords or password file paths

Individual edges override --all regardless of option order. Cropping preserves text and vectors;
excluded content remains in the PDF (just hidden).

Uses `pdfcpu crop` (installed by `./install.sh`) internally.

### Poppler PDF tools

These tools come from Poppler (`brew install poppler` in `install.sh`):

* `pdfunite <source-paths...> <output-path>` - merge PDFs in the given order into the final output path.
* `pdfseparate <source-path> <output-path-format>` - split a PDF into one file per page. Output format uses `%d` for 1-based page number, e.g. `'page-%d.pdf'` produces `page-1.pdf`, `page-2.pdf`, etc.
* `pdfimages -all <source-path> <output-path-prefix>` - extract embedded images, saved as `<output-path-prefix>001.png`, `<output-path-prefix>002.jpg`, etc. Add `-p` to include page numbers in the suffix.

## Convert

Provides a simple, consistent interface for all sorts of file conversions.

Usage: `convert [options] <source> <destination or extension>`

With a destination path, infers the output format from its extension:
  `convert file.svg converted.pdf` -> converted.pdf
With just an extension, replaces the source's final extension and keep its name and directory:
  `convert file.svg pdf` -> file.pdf

The parent directory must exist. Success prints the absolute output path.

Options:
* `-f, --force` - Replace an existing destination file.
* `-p, --page SPEC` - Select PDF pages (1-based) to include in the conversion. Can use comma-separated pages/ranges and -i for "ith page from last", e.g. `1,3-5,-1`. By default, all pages are used. Image output formats stack the selected pages vertically in the specified order.
* `-r, --dpi N` - PDF/SVG rendering resolution, 1–2400 (default: 150).
* `-h, --help` - Show usage and supported conversions.

## VS Code

Most of these are default, some are custom (or the keybinding was customised) and some are from extensions. Third-party extensions are listed in `vscode-extensions.txt` and automatically installed by `./install.sh`; custom extensions are in the vscode-extensions directory and automatically installed by `./copy.sh`.

### Miscellaneous

* Run `code <files>` or `code <directory>` to open files/folder in VS Code (by default, files open in current window; folder opens in new window). Can use `file:number` syntax to open at specific line. If did not install VS Code through Homebrew, may have to manually add this to ~/.zprofile: `export PATH="/Applications/Visual Studio Code.app/Contents/Resources/app/bin:$PATH"`.
* cmd+r: open recent file/folder (file = new tab in current window; folder = replace current window).
* alt+cmd+c - copy relative path to current file, with reference to current line/selection if the editor is currently focused (e.g. `src/main.go`, `src/main.go:12` or `src/main.go:12-18`). With multiple cursors, copies one reference per line (separated by \n). If editor is focused, but still only want to copy only the file with no reference, do cmd+k then the same shortcut.
* alt+cmd+shift+c - as above, but absolute instead of relative path.
* alt+z: Toggle between views that wrap long lines vs let them run off the screen.

### Navigation and editing

* cmd+click - "go to definition" on a reference or "find all references" on a definition. E.g. a function declaration is a "definition", while calls of that function are "references".
* cmd+click on a `file:line` path in any VS Code terminal output opens the file at that line.
* cmd+e in the editor saves the file and prepares `p -i 'if (firstline..lastline) { | } else { print }' file` in the terminal (where `|` represents the cursor). With no selection, prepares `p -i '|' file`. Uses the primary selection's inclusive line range.
* Secondary click on a variable -> 'Rename symbol' - renames all occurrences of a symbol in a syntax-aware way (using the language server), rather than a dumb find-and-replace. Use this to change function/variable names.

* alt+click - place additional cursor. Anything you type (inserts/deletes) will apply to all cursors simultaneously.
* alt+cmd+up/down - insert additional cursor at same column on line above/below (or last column, if line too short).
* ctrl+cmd+up/down - swap current line/selection with line before/after
* ctrl+alt+cmd+up/down - duplicate current line/selection to line above/below (the result is the same either way, only difference is whether the cursor ends up on the upper copy vs lower copy).

* ctrl+tab - switch between most-recently focused files.
* ctrl+left/right - switch between most recent cursor locations (including across files). Add shift to select (if within same file).

### Git

Most of this functionality is implemented by my Git tools extension (`vscode-extensions/git-tools`), while ctrl+up/down to move between diff patches in editor is in `vscode-extensions/editor-navigation`.

* cmd+d: toggle git diff view of current file at current cursor location. From a historical diff (e.g. in the Source Control graph), the first press compares the file's left-hand revision with the editable working file. From a standalone file opened at an old commit, it compares that displayed revision with the editable working file. Further presses toggle between that comparison and the working file alone. Switching to another file resets the comparison to the default diff (working tree vs latest commit).
* ctrl+up/down - in the editor, move to the diff patch above/below the cursor (works in both normal and git diff views); add shift to select. In the file explorer, open the previous/next Git-changed file (staged, unstaged or untracked).
* ctrl+s/r - stage/revert the selection, or if no selection, the hunk the cursor is in (works in both normal and git diff views). Deletion-only hunks accept the cursor on either side of the deletion gap (but if the line also has a changed hunk, that takes priority).
* fn+left/right - replace the current editor contents with the previous/next Git revision (without saving; save explicitly to apply the changes). With local changes, the first left removes those changes; returning all the way right restores them. Editing an older revision discards the forward history, including the original local changes. Staging is left untouched. macOS sends these shortcuts as Home/End, so physical Home/End keys have the same behaviour.
* cmd+b: toggle git blame view of current file. In blame view:
  * cmd+d toggles between blame and a diff of the current line's commit against its parent. Diff views never show blame annotations. Opening a diff by another route switches off blame for that file, so cmd+d resumes its usual file/diff toggle.
  * fn+left/right applies to the blame block under the cursor. Left replaces it in the editor and displays that revision's blame on a tinted background, potentially dividing it into smaller child blocks. Right in any child restores its containing block, replacing all that parent's subdivisions. Each top-level block has an independent replacement tree. Editing a block discards return paths that would overwrite the edit, including restoration of enclosing ancestors.

Blame uses `"gitTools.blameLayout": "inline"` by default, where annotations appear after line numbers. This layout uses APIs explicitly supported by VS Code. Alternatively, set `"gitTools.blameLayout": "gutter"` for a more "hacky" solution that places annotations before line numbers using CSS workarounds.

To save horizontal space, cmd+d and cmd+b can automatically hide and restore the sidebar. Set `"gitTools.autoHideSidebar": true` to enable this. If `"gitTools.blameLayout": "gutter"` is also chosen, it uses a hacky solution so that the sidebar collapse and showing of diff/blame appear to happen in one update, preventing a flickering effect.

### Intelligent copy/paste

By default, copying and pasting in VS code preserves all that is copied. E.g. if you have `\txxx\n\tyyy`, then selecting it all, copying, and pasting will literally paste a tab, then xxx, then a newline, then a tab, then yyy. However, this is often undesirable, because it fails to appreciate the indentation context of where you are pasting. E.g. if you paste it when your cursor is at indent level 3 (`\t\t\t|`), then you end up with `\t\t\t\txxx\n\tyyy`. I.e., the two lines which were originally at the same indent level are now at totally different ones. 

I instead make cmd+c, cmd+x, and cmd+v do indent-aware copy/cut/paste as follows:

1. If the selection starts anywhere before the first non-whitespace of its line, normalise it as if all the line's leading whitespace was selected (if a selection instead starts AFTER the first non-whitespace, do not intervene).
2. Copy what you get from stripping common leading whitespace from every line of the normalised selection.
3. On paste, if there is only whitespace before the cursor, get that whitespace (e.g. `\t\t`) and apply it to every line of what is pasted EXCEPT the first line (because that whitespace already exists before the cursor) and entirely blank lines. Else (there is non-whitespace before the cursor), do not intervene.

Full example: imagine `\txxx\n\tyyy\n\t\tzzz`. You select all three lines, copy (normalises to `\txxx\n\tyyy\n\t\tzzz` regardless whether you selected it with the first line’s leading `\t` or not -> common whitespace stripped to become `xxx\nyyy\n\tzzz`). Then, you move your cursor to a 3x-indented part of the codebase (i.e. `\t\t\t|`). After pasting, the three lines look like `\t\t\txxx\n\t\t\tyyy\n\t\t\t\tzzz`.

When pasting over a selection that starts at or before its first text character, the destination supplies the selected block's minimum common indentation. This replaces the first line's indentation with that baseline before applying the usual paste rules.

Cut: deletes the normalised text from step 1 and copies the stripped text from step 2 (the clipboard is the same for both copy and cut). If the normalised range starts at column 0 and ends partway through a line (so leaves some leftover text), the cut's deletion preserves the first line's indentation (e.g. for range `<START>\txxx\n\tyyy\n\t\t<END>zzz`, cutting leaves behind `\tzzz`).

With no selection, cmd+c/cmd+x copies/cuts the entire current line, and the same intelligent rules apply.

#### Comment support

While code simply has one "indentation", comments have an "comment mark indentation", then a comment mark, then a "comment indentation", before the comment text itself starts. If all the lines to copy/cut are comment lines, these refinements to the above rules make them extra useful:

1. If the selection starts anywhere before the *comment text* of its line, normalise it as if the selection started at column 0.
2. Copy what you get from stripping common "comment mark indentation" (leaving no whitespace) and common "comment indentation" (leaving one space, if common to all), *separately*. E.g. for `\t#  xxx\n\t#    yyy`, the common `\t` before the `#` gets stripped, and the common ` ` after the `# ` gets stripped, so what gets copied is ``# xxx\n#   yyy`.
3. 
  1. Pasting into a non-comment line: rule 3 applies as normal. I.e., if there is only whitespace before the cursor, pasting applies the whitespace before the cursor to every pasted line (except the first).
  2. Pasting into a comment line (i.e., a line that already has a comment mark):
     1. If the line has no comment text (i.e., only comment mark and optional whitespace): the least "comment mark indentation" of the clipboard lines maps to the comment mark indentation of the cursor's line. With this constraint, the clipboard lines are pasted while keeping their relative comment mark indentation, and such that the first line does not duplicate the comment mark.
     2. Else: do the above, ensuring that the line's existing comment text ends up directly before/after the start/end of the pasted content (without a line break).

This is extended even further to recognise the language copied from and pasted into, such that the comment marks are changed accordingly (e.g. copying `# python comment` can paste as `// java comment`).

Unlike for code, we still intervene if the selection starts partway through a comment line: the common indentation is measured to include the entirety of the first line, preventing unwanted indentation of continuation lines.

If copying/cutting a mixture of comments and code, or pasting something that was copied from outside VS Code (even if it "looks like" it has comment marks), the standard code rules apply, rather than the special comment rules.

This tool is part of my `comment-format` extension (even though it isn't scoped only to comments), because it uses its language parser to identify the comments.

### Search

* cmd+f - open find and replace. Can press buttons to make pattern case sensitive (insensitive by default) and match entire word. More powerfully, can press button to make pattern a regex pattern. Refer to captured groups in the "replace" box with e.g. `$1`, rather than `\1`.
* cmd+p: "quick open". Allows searching and jumping to many useful things depending on what you type next (each has its own independent shortcut too, which I put in brackets):
  * Default: recently-focused files.
  * `@` (cmd+shift+o): "symbols" (e.g. classes/methods/functions) within current file. The symbols are indexed by the language server (e.g. Pylance), which is present if you have installed the appropriate extension.
  * `#` (cmd+t): as above, but across entire repository. May be more picky (e.g. only show classes) unless specifically configure the language server.
  * `:` (ctrl+g): line number
  * `>` (cmd+shift+p): "command pallete", i.e., commands which are built in or provided by extensions.

### Language-specific

Markdown:
* cmd+b - bold.
* cmd+i - italicise.
* alt+shift+f - format table.

### Formatting

Comment Format provides comment formatting, live reflow, and comment-aware editing actions. Its Go tools are in `comment-format/`, and its VS Code extension is in `vscode-extensions/comment-format/`. `./copy.sh` installs the `comment-format` executable, which you can use as `comment-format <language>`, taking the original file as stdin and outputting the formatted file as stdout. It also installs `go-format`, which formats the comments and then runs `golines` with `gofmt`. 

Configuration lives in `comment-format/config.jsonc` (all widths are in characters):

| Preference | Default | Controls |
| --- | --- | --- |
| `width` | `100` | Wrapping width (call this MAX_WIDTH in below explanation) |
| `tabWidth` | `4` | Distance between tab stops, to calculate the width a `\t` contributes |
| `minColWidth` | `30` | Such that a table column with width `> minColWidth` is never wrapped to below that `minColWidth` |
| `tableGap` | `2` | Minimum spacing between table columns |
| `blockComments` | `true` | Whether to format block comments (if supported). Python triple-quoted strings are not treated as comments. |

Special doc comment markers (e.g. leading `*` in JSDoc) are preserved as part of the comment mark itself, and ordinary prose in it is formatted, but tag sections (e.g. `@param`) are preserved - the tool does not attempt to format them.

Multiple scanners are supported for SQL, due to differing dialects. In `config.jsonc`, you can set the `scanner` to `sql` (standard-style `--` and `/* … */`, with doubled-quote escaping; this is the setting at time of writing); `postgres` (for PostgreSQL dollar/escape strings), `mysql` (for MySQL backslash/backtick strings and `#` comments), or `tsql` (for T-SQL bracketed identifiers).

Most often, you'll want to format a file automatically in VS Code rather executing `comment-format` yourself. Configuration for this lives in VS Code's `settings.json`. The below can be specified language-wide or under a specific supported language's block (e.g. `"[go]"`):

* `"editor.defaultFormatter": "tlmorgan24.comment-format"` - sets VS Code to use my custom formatter for the "Format Document" command or "Format on save". It runs `comment-format` for the file's language, except Go files, for which it runs `go-format`. Even without this setting, can still select my formatter manually with the "Format Document With…" command.
  * `"editor.formatOnSave": true` - turns on "Format on save". Can still save without formatting by doing cmd+k then s.
* `"commentFormat.liveReflow": true` - formats comments automatically as you type.
* `"commentFormat.actions": true` - makes Enter and Backspace in comments behave usefully (e.g. automatically preserve indentation and continue bullet lists).
  * `"commentFormat.indentSize"` (default 2) - extra comment-text indentation provided when Enter follows a colon.

When formatting in VS Code, its `editor.tabSize` takes priority over `config.jsonc`'s `tabWidth`.

The precise formatting rules are detailed below.

#### Definitions

Many languages require comment marks on every line of a comment. Therefore, a new comment mark doesn't mean a new logical comment; it may just be a continuation of the line above. The typical rule, which my formatter assumes, is: a "comment" is a sequence of "comment lines" whose comment marks are all at the same indent level. A line without a comment mark ends the comment, or a comment mark at a different indent level starts a different comment. Different comments are always treated as separate entities to format, and one will never spill into the other.

Given that the comment marks of a comment must be aligned, when I talk about different "indent levels" within a comment, I mean the amount of whitespace BETWEEN the comment mark and the next non-whitespace text. E.g. `// hello` vs `//   hello`.

"Paragraphs" of a comment are separated by a line whose only non-whitespace is the comment marker itself (if there were no comment marker, they would be considered separate comments, rather than paragraphs of the same comment). E.g.:
```bash
# This is paragraph one
# of the example.
#
# This is paragraph two.
```

A line is "overfull" if it goes beyond MAX_WIDTH. A line is "underfull" if the next line is non-empty (except the comment mark and whitespace) and appending the first word of the next line would not push it beyond MAX_WIDTH.

#### The basic rules

If a trailing comment (i.e., on the same line as actual code) is overfull, it gets moved to the line above the code. If this would place it directly after another comment paragraph, a blank comment separates them so subsequent formatting cannot merge them. The rest of the rules relate only to comments already on their own entire line.

An overfull line is never allowed and will be reflowed onto the next line, unless a single word is longer than the entire MAX_WIDTH. In this case, the word is given its own line and allowed to go beyond MAX_WIDTH, as words are never broken up. The only other situation where exceeding MAX_WIDTH is allowed is in certain tables (see below).

A line is only allowed to be underfull if any of these are true:

- the line below it is not part of the same paragraph (i.e., the line below is a blank comment line or not a comment line).
- the line below it has a different indent level.

Other clarifications:

- Indent level is preserved. Eg if the current line is "//   hello…overflow", when it wraps onto the line below, that line should be "//   overflow" (not "// overflow")
-	Outside the above exceptions, \n and a space are assumed interchangeable. I.e., if the current line is short and the line below is long, the \n converts into a space. If the current line is long, the space converts into \n.

#### Exceptions

If a single word is longer than the entire MAX_WIDTH, it cannot be broken up. It is given its own line and allowed to go beyond MAX_WIDTH.

A comment line consisting of 3+ backticks followed by an optional single word opens a "fenced code example". Whitespace around the word itself is optional. A closing fence is a line consisting of 3+ backticks only. Text between the opening and closing fence is not reformatted. If a fence is still not closed by the time a non-comment line is reached, this acts as the closing fence (so future unrelated comments are not impacted).

If a comment line's non-whitespace text consists entirely of the same character, this character is `-`, `_` `=`, `*`, `~`, `#`, or `/`, and there are 3 or more of them, this is assumed to be a separator line (e.g. `---------`), so stays on its own line. If this pattern is satisfied at the start AND end of the line (using the same character), but there is arbitrary text in between, this is assumed to be a heading line (e.g. `--- Helpers ---`), so also stays on its line. The trailing filler characters are shortened to fit the width when at least three filler characters can remain.

#### Special cases

The above works well for prose, but comments often use list or table-like structures where the above rules would mess things up (e.g. a short list item would absorb the start of the list item below it). Here is an example of such a comment:

```bash
# Usage: shuffle [options] <new-order> [files]
#
# <new-order> contains comma-separated fields, where each field can be:
#   an integer i, to mean the original field i (0-based).
#   a range i-j, as shorthand for i,i+1,etc,j-1,j (if i < j) or i,i-1,etc,j+1,j (if i > j) or i (if i == j).
#   -i, to mean "ignore field i" for the `...` syntax below.
#   ..., to mean "all fields not captured by explicit integers/ranges, in their original order".
#   a string "s" (double quotes are necessary and must be passed without being interpreted by the shell).
#
# Each record of the input (a line, by default) is split into fields, which are shuffled according to <new-order> and
# printed back out. Uppercase options describe the input and lowercase ones the output. Input separators and boundaries
# are perl regexes, optionally written `/like this/`; output ones are used literally.
#
# Options (short flags can be bundled, long options can take either --name=value or --name value):
#   -R<sep>, --record-sep=<sep>       input record separator, as for p (default: newline).
#   -r<sep>, --out-record-sep=<sep>   output record separator (default: whatever -R matched, so a record keeps its own
#                                     separator). A final unterminated record stays unterminated.
#   -F<sep>, --field-sep=<sep>        input field separator (default: whitespace, as in perl -a).
#   -f<sep>, --out-field-sep=<sep>    output field separator (default: the first match of -F in the record. Unlike for
#                                     records there is no "current match", as fields can be skipped and reordered).
```

So, the formatters aim to handle the most common situations properly:

##### Bullets

Certain cases (described below) are recognised as bullet points with a "text alignment level". In these cases:
1. Each bullet starts a new logical paragraph.
2. When wrapping a bullet, continuation lines align with the bullet's "text alignment level".
3. Likewise (the reverse direction), a non-bullet comment line whose first non-whitespace character is at the "text alignment level" of the bullet above (without any new paragraphs between them) is considered part of that bullet and may be pulled into it. So, the general rule that a line is only left underfull "if the line below it has a different indent level" does not apply to bullets, as the "text alignment level" is usually different to the "indent level" of the bullet marker itself.

A comment line is assumed to be a bullet point when the line starts with 0+ whitespaces, followed by `-`, `*`, `(1)`, `1)`, or `1.` (likewise for other integers), followed by either:
* 1+ whitespaces, followed by non-whitespace text. The `-`, `*`, `(1)`, `1)`, or `1.` are recognised as bullet markers, and the first non-whitespace after the marker is the "text alignment level" of that bullet.
* 0+ whitespaces, followed by `\n` (i.e., the only non-whitespace is the marker itself). Look at the next line: if non-blank and its indent is beyond the start of the marker, consider it part of the bullet and pull it up, preserving one space after the marker. Else, assume it is a bullet with no content.

E.g.:
```bash
# Below is a list.
# * item1 which is too long so will overflow
# * 
#  item2
```
Becomes:
```bash
# Below is a list.
# * item1 which is too
#   long so will overflow
# * item2
```

When a line (indent level = INTRO_INDENT) ends with a colon, and the next line (skipping over blank comment lines) has a larger indent level (LIST_INDENT), this indented line is also assumed to be a bullet point. There are three possible cases for this indented line:
  * the line uses a standard bullet marker as per above, so gets treated as such.
  * the line starts with 0+ whitespaces, followed by a single word, followed by `:` or ` -`, followed by either:
    * 1+ whitespaces, followed by non-whitespace text. The word plus `:` or ` -` is treated as a bullet marker, meaning the "text alignment level" is the first non-whitespace after the `:`/` -`.
    * 0+ whitespaces, followed by `\n` (i.e., the only non-whitespace is the marker itself). Look at the next line: if its indent is beyond LIST_INDENT (i.e., beyond the first character of the bullet marker), consider it part of the bullet but do NOT pull it up. Assume that the intended style is to preserve the bullet marker on its own line. The first line of the content is not pulled up, but apart from that, the usual rules follow (the rest of the lines may be pulled up, all including the first line may overflow down, and the "text alignment level" is still the start of the content).
  * the line does not satisfy either of the above. First see if it can be part of a table (see precedence rules below). If it can't:
    * if the line only has one word, consider it as a possible "bullet marker on its own line" (as if it ended with `:`).
    * else (the "whitespace bullet" case), assume the indent alone is acting as the bullet marker. If following the usual approach, the "text alignment level" would be the first character of the first word. But, reflowed long lines would be indistinguishable from new bullets. Instead, the first line of a bullet should be at LIST_INDENT, while reflowed lines (if part of the same bullet) should be beyond LIST_INDENT. The formatter assumes any lines beyond LIST_INDENT under a whitespace bullet are part of that bullet, and may pull them up (to prevent confusion, no nested bullets/tables are allowed under such a bullet).

The bullet list is assumed to continue (each marker returning to LIST_INDENT) until there is a line that is less indented than LIST_INDENT, or a line that is the same indent as LIST_INDENT and does not match the same bullet style (the possible styles being `-`, `*`, `(1)`, `1)`, `1.`, word+`:`, word+` -`, other). A blank comment line does not end the list.

Lists may be nested (except inside a whitespace bullet, to prevent confusion with its line continuation). Each level of nesting has its own INTRO_INDENT and LIST_INDENT (when an inner list ends, it returns to the outer LIST_INDENT).

E.g.:
```bash
# Below is a list of args:
#
#   arg1:
#     does short stuff
#
#   arg2:
#     does long stuff which will overflow. Also introduces a sublist:
#       item1 which will overflow
#       item2
#   
#   arg3: does stuff on same line
```
Becomes:
```bash
# Below is a list of args:
#
#   arg1:
#     does short stuff
#
#   arg2:
#     does long stuff
#     which will overflow.
#     Also introduces a
#     sublist:
#       item1 which will
#         overflow
#       item2
#
#   arg3: does stuff on
#         same line
```

A numerical bullet of matching style but inconsistent number is allowed. The formatter does not enforce a consistent increment (e.g., if a bullet list starts at `(2)`, it is not shifted to start at `(1)`), to prevent stale references like "see point (2)".

When `word:` appears alone on a line inside a word-style list, it could either be a bullet marker on its own line (the lines below are its content) or an intro to a nested list (the lines below it are list items). It is treated as an intro if the next line is more indented and is itself a standard or word-style bullet; otherwise it is a marker with content.

There is one more case where lines misaligned with the "text alignment level" are allowed to be pulled into a bullet. This case is a `word:` or `word -` style bullet with content on its line (i.e., not a "marker on its own line"). Here, a strict rule of requiring the below lines to align with the "text alignment level" would fail under edits, as editing the `word` would shift the text alignment level out of sync. Therefore, if a line is in the same paragraph as such a bullet, it is considered part of the bullet if it has ANY indentation more than the bullet marker AND cannot be interpreted as a bullet or table (if it can, that takes priority).


##### Tables

* A line is considered a table row if it has 2+ not-entirely-whitespace items separated by runs of 2+ whitespaces.
* Consecutive lines at the same indent level and with the same number of table items (minimum 2) are considered part of the same table. The formatter ignores the original separators and realigns the table so that each column is as narrow as its longest item plus a gap of `"tableGap"` spaces (default 2, configured in config.jsonc).
* If the table width is beyond MAX_WIDTH after the above:
  * Reduce the last column's width just enough to satisfy MAX_WIDTH, or if this would reduce the column below MIN_COL_WIDTH (e.g. 30 chars), reduce it to MIN_COL_WIDTH and accept that the table goes beyond MAX_WIDTH. I.e., `last_column_width = max(MAX_WIDTH − last_column_start, MIN_COL_WIDTH)`.
  * Reflow the last column similarly to how you would reflow bullet text (the "text alignment level" being the first character of the column), but where the max width is the column width (which, as per above, may go beyond MAX_WIDTH).
* If a line is at a different indent level or has a different number of table items to the above table row, it is checked as follows:
  * If it is a blank line, it ends the table, and the next line will be a new paragraph.
  * Else if its indent level is greater than the table's first column, it is considered part of the above row's last item (pull upwards if there is space). The line is ignored when evaluating subsequent lines as possibly part of the same table. Note, the stricter rule of requiring alignment with the table's last column's "text alignment level" breaks under edits made to the last row (e.g. if you add text to an earlier column, this pushes the "text alignment level" of the last column forward while its continuation lags behind).
  * Else, treat the table as ended, and the current line as a new paragraph (i.e., as if the line above were a blank line). Nothing prevents it from being interpreted as another, separate, table (if applicable).

##### Preventing confusion of which case to apply

If multiple cases may apply, precedence is as follows:

1. Standard bullets, i.e., `- `, `* `, `(1) `, `1) `, or `1. `
2. "Word + `: `/` - `" bullets
3. Tables
4. Whitespace bullets
5. Regular prose

When reflowing, ensure that the new lines (which should be part of the same paragraph) would not be confused for new bullet points. If it would, break at another word instead.

### Formatting while typing

#### On enter/delete

The Comment Format extension defines comment-aware actions in `vscode-extensions/comment-format/actions/actions.js`.

* Enter preserves the indentation of the current comment marker and the alignment of the *text* with respect to the comment marker. For example, `//   hello|`, then enter, creates the new line, `//   |` (where `|` represents the cursor).
* Enter at the end of a comment line ending in `:` indents beyond its text by `commentFormat.indentSize` spaces, or the indentation of existing content below (if already beyond the text). Enter in the middle of text keeps the usual behavior.
* Enter identifies the current bullet using the above formatter's bullet forms and nesting rules. It inserts a sibling marker for standard bullets (`-`, `*`, `1.`, `1)`, `(1)`). For other bullets, it returns to the appropriate starting column so you can type the next bullet.
* Enter after bullet text starts a sibling at the cursor, even when continuation text follows below; that remaining text belongs to the new sibling. Immediately after a marker on its own line (standard, word-style, or single-word) with content below, Enter starts content at the existing content's indentation. Word-style and single-word markers also start indented content when none exists yet.
* For numeric markers, Enter inserts the next number and renumbers later siblings consecutively, preserving the marker style. For example, Enter after bullet 2 in a list numbered 1, 2, 4 produces 1, 2, 3, 4. While the on-save formatter does not renumber to prevent stale references, it is considered appropriate behaviour for a live editing tool like this, as you can see the changes and intervene if it will produce stale references.
* Enter on an empty standard bullet exits one nesting level, replacing it with the enclosing list's next marker (or returning to its starting column for nonstandard bullets). At the outermost level, it just removes the marker. A marker with content below it starts that content instead. Backspace only removes the marker, preserving its indentation; Enter on the resulting blank comment line keeps the usual blank-line behavior.
* Backspace when the cursor is immediately after a bullet marker deletes the entire marker (rather than a single character) and renumbers later siblings.

To bypass all this and just insert a totally blank line below the current line, cmd+enter achieves that. But note that cmd+enter inserts below the current line regardless of cursor location, so it will not split the line at the cursor.

cmd+left / cmd+backspace (which usually move/delete back to the start of a line) are set up to instead move/delete back to just before the first non-whitespace character of a comment line. If there is no such character (or the line is not a comment line), it goes back to just before the first non-whitespace character of the whole line (for a comment line, this means going back to just before the comment mark). Finally, if there is no non-whitespace character at all, it goes back to start of line.

#### Live reflow

Live reflow while typing or deleting uses the same rules as the document formatter, but only on the active paragraph, and with extra restrictions to prevent jarring reformats.

Enter first performs the "on enter" continuation action as above. Any new boundary within the same logical paragraph stays temporarily protected: text on either side can reflow, but cannot cross that boundary while you remain in the paragraph. Moving within that paragraph keeps the protection. Leaving it (including switching editors) or running the full formatter releases the protection and reflows the paragraph normally.

Inserting spaces or tabs does not trigger live reflow. This lets you adjust spacing and indentation without repeated wrapping creating "staircases" or other messy behaviour. Deleting within a single-row table also does not trigger reflow, since a deletion can leave an accidental column separator. Typing other text resumes reflow.

Also, in any context, if a deletion would create a line break at the current cursor location, this break is prevented. Otherwise, it would be jarring or stick you in a loop where pressing backspace has no effect. Line breaks elsewhere than the cursor location can still get inserted.

Tables use their whole table as the reflow scope because column widths depend on the other rows; table reflow waits if an Enter boundary inside the table is protected.

### Doc comments

In a Go file, typing `/` at the end of a line containing only indentation and `//`, if the line is directly above a function declaration, generates `// FunctionName ` and a `//     - name: ` line for each named parameter.

## Maccy (clipboard history)

* cmd+shift+v - open clipboard history. Type to search (uses "mixed mode": case-insensitive exact matches first, then regex, then fuzzy if neither finds anything, but the fuzzy searching is very bad). Navigate with up/down arrows, press enter to paste the chosen item (without formatting).

Maccy's settings are applied by `./copy.sh` with `defaults write` (see the Maccy section there).

# macOS

## Shortcuts and tools

Some of these are default, others are custom and applied by `./copy.sh` with `defaults write` (might not take effect until next login).

* Trackpad tap to click, three-finger drag
* Four-finger swipe up for Mission Control (show all desktop windows)
* Four-finger swipe down for App Exposé (show all windows of current app)
* Four-finger swipe left/right to switch between full-screen spaces.
* cmd+tab - switch between most-recently focused apps
* alt+cmd+c - copy path(s) of currently selected Finder item(s). If multiple selected items, get copied separated by spaces.
* cmd+backspace - move currently selected Finder item(s) to bin.
* cmd+- - zoom out
* cmd+= - zoom in
* cmd+0 - reset zoom
* cmd+n - new window 
* cmd+w - close tab (if window has multiple tabs) or close window (otherwise)
* cmd+shift+w - close window (even if has multiple tabs)
* cmd+d - duplicate Safari tab (I prefer this over the default "Add bookmark")
* cmd+q - quit app
* cmd+shift+3 - screenshot entire screen.
* cmd+shift+4 - drag to select area to screenshot, or press space then click window to screenshot
* Add ctrl to either of above to save to clipboard instead of default save location.
* cmd+shift+5: show all capture options (including screen recording) and set default save location.

* touch ID button - lock screen
* `caffeinate` - prevent device from sleeping, even when device locks and display turns off (only while lid is open; a closed lid always sleeps)

### Scrollshot

`scrollshot [options] output_path` - take scrolling screenshot of current Safari tab and save as PDF (if output path ends in .pdf) or PNG (otherwise).

Three modes:
  * `--click` - waits for you to click, then uses nearest scrollable ancestor of the clicked element (or the page, if none).
  * `--selector <CSS>`: uses nearest scrollable ancestor of the element matching the CSS selector (or the page, if none).
  * Default - uses the scroller (an element, or the page itself) with the most hidden scrollable content

PDF-only options:
  * `--page <width>x<height>` - set PDF page size in mm. Default is A4. Can also use `--page max` to aim for a single page which perfectly fits all the content (if too long, falls back to maximum-possible page height for each page).
  * `-A`/`-B`/`-C` `<fraction>` - intelligently search for suitable cutting location to separate the PDF pages (passed to "reslice" tool below). Cannot use with `--page max`.

## Other custom config

* ctrl+arrow keys no longer open Mission Control / App Exposé / switch full-screen space, freeing them for other apps (e.g. terminal "jump to prompt" and VS Code "jump to previous/next cursor history location"). The functionality is not lost, thanks to the 4-finger trackpad gestures.
* Finder: show all file extensions, path bar, status bar, list view, keep all files available locally (even if backed up in iCloud), delete items from the Bin after 30 days.
* Typing: no auto-capitalisation, no double-space full stop.
* Tab moves between all controls in dialogs.
* Screenshots save to Downloads.
* Clicking the wallpaper only shows the desktop if in Stage Manager, rather than always.
* No gaps between tiled windows.

# cmdlog

Every command run in an interactive shell is recorded by `cmdlog` (a Go program in `cmdlog/`, built into `~/.local/bin` by `./copy.sh`), along with when and where it ran, its exit status and its output. ctrl+r in Zsh searches this history. I.e., `cmdlog` is my alternative to fzf's or atuin's own ctrl+r shortcut, which I found not sufficiently customisable.

* Recording works by running zsh under `cmdlog record`, which passes everything between the terminal and zsh through untouched. zsh's preexec/precmd hooks print invisible markers telling it where each command starts and finishes (see `.zsh/cmdlog.zsh`, and `cmdlog/marker.go`).
* The history is a SQLite database at `~/.local/share/cmdlog/history.db`. Query executions directly with e.g. `sqlite3 ~/.local/share/cmdlog/history.db "select command, status from commands where dir = '$PWD'"`. 
* `c`/`pbcopy` and `v`/`pbpaste` capture the text transferred when they run. Commands using paste get a second variant containing a quoted heredoc in place of the paste call (text without a final newline uses `head -c` to remove the extra newline a heredoc creates). Both variants appear as independent commands in ctrl+r.
* Output from interactive programs (vim, fzf, a pager you scrolled through like `git log`...) isn't kept (but if they print anything after they exit, this is kept). Output short enough that the pager exits by itself (e.g. `git log -1`) is kept. Each execution captures at most the last 256KiB of clipboard content and last 256 KiB of raw output, including colour codes.
* Retention keeps the latest 10,000 executions. Their total stored data has a separate 100 MiB budget, including plain and coloured output, captured clipboard bytes and generated command text. When the budget is exceeded, the oldest executions expire while their original command, directory, time and status remain. When an execution leaves the latest 10,000, its entire record expires.
* In the ctrl+r tool, pressing `enter` inserts the chosen command at the cursor (rather than replacing the command line), so e.g. `cmd1 && <ctrl+r>` can find cmd2 to follow cmd1. Therefore, unlike fzf's ctrl+r, the search starts empty, rather than with what's already typed. If prefer fzf's behaviour instead, drop commit 0692347.
* alt+c copies the selected execution's plain output, including text sent to `c`/`pbcopy` even when it never reached the terminal.
* alt+f switches between command search (the latest run of each distinct command) and output search (individual executions with retained, non-empty output). Enter and alt+c still behave the same.
* ctrl+r can show commands with the same syntax highlighting as the command line. The ctrl+r widget points cmdlog (via `$CMDLOG_HIGHLIGHT`) at `.zsh/highlighting/highlight-commands.zsh`, which runs zsh-syntax-highlighting with my settings from `.zsh/highlighting/syntax-highlighting.zsh`, plus the shell's aliases, function names and options (saved by the widget). This takes about 2ms per command, so with a long history the list can take a moment to fill in (newest first). For better performance, the list starts uncoloured by default, with only the preview highlighted, which costs ~20ms per preview independent of history size. You can then choose to press alt+t to toggle whether the list is coloured. To start with it coloured, set `colour_rows=1` in `.zsh/cmdlog.zsh`'s `cmdlog-history-widget`.
* Errors are logged to `~/.local/share/cmdlog/errors.log`. If cmdlog can't record, the shell still starts, unrecorded. To stop recording entirely, delete `~/.local/bin/cmdlog`.

# Things I could not implement

* My VS Code blame view in "inline" mode gets interfered with by wrapped lines (if wrapping is toggled on, i.e. with alt+z). There is no way around this aupported by VS Code, which is why the hacky "gutter" mode exists (trade off is it is slower and may break with VS Code updates).
* VS Code opens the gutter diffs really small; this cannot be customised.
* In VS Code, double-click selects the clicked word, triple-click selects the clicked line, and quadruple click selects the entire file. I wanted to change the behaviour so that e.g. triple click selects the whole-line except leading whitespace (much like my cmd+left behaviour), and quadruple click selects the clicked paragraph. But, it was not possible.
* ctrl+cmd+down in VS Code causes a beep. This seems to be the bug of https://github.com/electron/electron/issues/2617, which won't be fixed, but I could try the suggested workarounds it if it ends up bothering me.
