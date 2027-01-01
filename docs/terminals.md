The terminals covered here are Ghostty, Kitty & VS Code.

### Shortcuts

* ctrl+up/down - jump to the previous/next command's prompt, e.g. to get back past a long output.

### Comparison

The differences I am aware of at the time of writing are:
* Options to apply a Ghostty's keybinding conditionally are limited (VS Code has `when` clauses, and Kitty can run a Python kitten). So, can't depend on what's running in the terminal, so Ghostty's ctrl+up/down prompt jumping can't hand the keys over to Claude Code instead. This is also the reason why Ghostty can only send through cmd+c if a program enables the Kitty keyboard protocol (see above).
* VS Code doesn't support the Kitty graphics protocol, and draws images badly with the two protocols it does have (Sixel and iTerm2's), so `browse` doesn't show images there.
* VS Code has cursor delay when switching vim mode (e.g. if insert mode is bar cursor and normal mode is block cursor, it takes about a second for it to change to a block cursor when entering normal mode). AI keeps saying it would be fixed by ttimeoutlen, but it is wrong.
* VS Code needs alt+click, while others just need a click, to move the cursor within the command at the zsh prompt. Kitty is has a massive delay when doing click-to-move, which I couldn't solve. None of the terminals allow clicking to move on a multi-line command (as the earlier lines have already been sent to e.g. Zsh).
* In programs that use the mouse themselves (e.g. Vim), shift+drag makes a terminal selection in Ghostty and Kitty, but VS Code can only do this with alt+drag, and only after turning on `terminal.integrated.macOptionClickForcesSelection`. This stops alt+click moving the cursor in the command, so I leave it off.
* VS Code requires opening the full app, which is more overhead.
* VS Code's terminal can integrate with the rest of VS Code (e.g. cmd+click on a `file:line` reference in any output opens the file at that line, Claude Code sees the lines selected in the editor, etc).
