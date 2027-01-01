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
