### `vim`

* Run `vim file:number` to open a file at a specific line (still accepts the usual `vim file +number` syntax).

### Keybindings

* Mouse click -	move cursor
* Mouse drag - enter visual mode and select dragged-over region
* shift+mouse drag (not in VS Code) - terminal selection (rather than vim selection), copyable to clipboard with cmd+c
* Backspace - if in insert mode, deletes character before cursor. If in visual mode, acts like `c`
* The insert mode text editing shortcuts in the table above also work on the command line (`:`, `/` and `?`): alt+left/right (move by word, stopping where `b`/`w` do), cmd+left/right and cmd+up/down (start/end of command line), alt+backspace and cmd+backspace (delete back to start of word/line). The selection, undo and indent shortcuts have no command line equivalent
* Pasting a command that starts with `:` (e.g. `:set number`) onto an empty `:` command line drops the pasted `:`, so it doesn't end up as `::set number`

The usual vim keybindings continue to work (d/y/c to delete/yank/change, etc).
