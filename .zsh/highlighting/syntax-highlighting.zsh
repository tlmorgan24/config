# Syntax highlighting of the command being typed, with zsh-syntax-highlighting (after `brew install
# zsh-syntax-highlighting`). Sourced at the very end of .zshrc (the plugin's docs require it to be
# sourced after everything else that defines zle widgets), and also by highlight-commands.zsh, which
# colours commands the same way for cmdlog's ctrl+r.

zle_highlight=(
  # Zsh default colour (fallback for anything zsh-syntax-highlighting doesn't colour)
  'default:fg=#cdd6f4'
  'region:none'  # The selection, coloured by my selection highlighter below instead
  'paste:none'  # Pasted/yanked text, likewise
)
source /opt/homebrew/share/zsh-syntax-highlighting/zsh-syntax-highlighting.zsh

# Recognise ~'/path with spaces' and ~"/path with spaces" as home-relative paths. The plugin
# expands tildes before removing quotes, so move the first slash outside the quote for its check.
# This wraps a plugin internal; an upgrade could require adjusting the override.
functions[_config_highlight_expand_path_original]=$functions[_zsh_highlight_main_highlighter_expand_path]

_zsh_highlight_main_highlighter_expand_path() {
  local word=$1
  if [[ $word[1,3] == "~'/" || $word[1,3] == '~"/' ]]; then
    word="~/${word[2]}${word[4,-1]}"
  fi
  _config_highlight_expand_path_original "$word"
}

# Colours are from the Catppuccin Mocha palette, assigned as per Catppuccin's style guide
# (https://github.com/catppuccin/catppuccin/blob/main/docs/style-guide.md).

# Defaults
ZSH_HIGHLIGHT_STYLES[default]='fg=#cdd6f4'  # Text: positional arguments etc
ZSH_HIGHLIGHT_STYLES[arg0]='fg=#cdd6f4'  # Text: command names the styles below don't cover

# Commands: blue (the guide's colour for functions)
ZSH_HIGHLIGHT_STYLES[command]='fg=#89b4fa'
ZSH_HIGHLIGHT_STYLES[hashed-command]='fg=#89b4fa'
ZSH_HIGHLIGHT_STYLES[function]='fg=#89b4fa'
ZSH_HIGHLIGHT_STYLES[builtin]='fg=#89b4fa'
ZSH_HIGHLIGHT_STYLES[alias]='fg=#89b4fa'
ZSH_HIGHLIGHT_STYLES[suffix-alias]='fg=#89b4fa'
ZSH_HIGHLIGHT_STYLES[global-alias]='fg=#89b4fa'
ZSH_HIGHLIGHT_STYLES[precommand]='fg=#89b4fa,italic'  # sudo, exec, etc
# Peach: a directory typed as a command (to cd into it)
ZSH_HIGHLIGHT_STYLES[autodirectory]='fg=#fab387,italic'

# Control flow: mauve (the guide's colour for keywords). reserved-word covers if, for, do, etc (and
# return, break, continue and in, via my keywords highlighter below).
ZSH_HIGHLIGHT_STYLES[reserved-word]='fg=#cba6f7'

# Options: peach
ZSH_HIGHLIGHT_STYLES[single-hyphen-option]='fg=#fab387'
ZSH_HIGHLIGHT_STYLES[double-hyphen-option]='fg=#fab387'

# Operators: sky
ZSH_HIGHLIGHT_STYLES[redirection]='fg=#89dceb'  # `>` `<` `>>` etc
# `|` `&&` `||` `&` (as logical operators are in other languages). `;` is recoloured below.
ZSH_HIGHLIGHT_STYLES[commandseparator]='fg=#89dceb'
# The `=` in `var=value` (used by my separators highlighter below)
ZSH_HIGHLIGHT_STYLES[assign-operator]='fg=#89dceb'
ZSH_HIGHLIGHT_STYLES[numeric-fd]='fg=#fab387'  # Peach (numbers): the 2 in `2>&1`
ZSH_HIGHLIGHT_STYLES[named-fd]='fg=#cdd6f4'  # Text: the fd in `{fd}>file`

# Strings: green
ZSH_HIGHLIGHT_STYLES[single-quoted-argument]='fg=#a6e3a1'
ZSH_HIGHLIGHT_STYLES[double-quoted-argument]='fg=#a6e3a1'
ZSH_HIGHLIGHT_STYLES[dollar-quoted-argument]='fg=#a6e3a1'  # `$'...'`
ZSH_HIGHLIGHT_STYLES[command-substitution-quoted]='fg=#a6e3a1'  # `"$(command)"`

# Variables: rosewater (the guide's colour for macros, which like variables get replaced by
# something else before running)
ZSH_HIGHLIGHT_STYLES[dollar-double-quoted-argument]='fg=#f5e0dc'  # `$var` inside `"..."`
# `$var` elsewhere (used by my parameter and arithmetic highlighters below)
ZSH_HIGHLIGHT_STYLES[parameter]='fg=#f5e0dc'
# Positional parameters (`$1`, `${1}`, `$@`): maroon, italic.
# Used by the parameter and arithmetic highlighters below.
ZSH_HIGHLIGHT_STYLES[positional-parameter]='fg=#eba0ac,italic'

# Escape sequences and patterns: pink
#
# The `\` of `\"` `\$` etc inside `"..."`
ZSH_HIGHLIGHT_STYLES[back-double-quoted-argument]='fg=#f5c2e7'
ZSH_HIGHLIGHT_STYLES[back-dollar-quoted-argument]='fg=#f5c2e7'  # `\n` `\t` etc inside `$'...'`
# The `\` of `\*` etc outside quotes (used by my edit below)
ZSH_HIGHLIGHT_STYLES[back-unquoted-argument]='fg=#f5c2e7'
ZSH_HIGHLIGHT_STYLES[rc-quote]='fg=#f5c2e7'  # `''` inside `'...'` (with the RC_QUOTES option)
ZSH_HIGHLIGHT_STYLES[globbing]='fg=#f5c2e7'  # `*` `?` `[...]`

# Delimiters: overlay 2
#
# The backquotes around a backquoted command
ZSH_HIGHLIGHT_STYLES[back-quoted-argument-delimiter]='fg=#9399b2'
ZSH_HIGHLIGHT_STYLES[command-substitution-delimiter]='fg=#9399b2'  # The `$( )` around `$(command)`
# The `$( )` around `$(command)` in an unquoted argument
ZSH_HIGHLIGHT_STYLES[command-substitution-delimiter-unquoted]='fg=#9399b2'
# The `$( )` around `"$(command)"`
ZSH_HIGHLIGHT_STYLES[command-substitution-delimiter-quoted]='fg=#9399b2'
ZSH_HIGHLIGHT_STYLES[process-substitution-delimiter]='fg=#9399b2'  # The `<( )` around `<(command)`
# `;` (as in other languages), which the plugin colours as a commandseparator (used by my separators
# highlighter below)
ZSH_HIGHLIGHT_STYLES[statement-terminator]='fg=#9399b2'

# Bracket colours cycle by nesting depth, from peach to lavender. Red is reserved for errors.
# Used by the rainbow and regex highlighters below.
ZSH_HIGHLIGHT_STYLES[bracket-depth-1]='fg=#fab387'  # Peach
ZSH_HIGHLIGHT_STYLES[bracket-depth-2]='fg=#f9e2af'  # Yellow
ZSH_HIGHLIGHT_STYLES[bracket-depth-3]='fg=#a6e3a1'  # Green
ZSH_HIGHLIGHT_STYLES[bracket-depth-4]='fg=#74c7ec'  # Sapphire
ZSH_HIGHLIGHT_STYLES[bracket-depth-5]='fg=#cba6f7'  # Mauve
ZSH_HIGHLIGHT_STYLES[bracket-depth-6]='fg=#b4befe'  # Lavender
# Maroon: a `)` `]` or `}` that doesn't close anything
ZSH_HIGHLIGHT_STYLES[bracket-unexpected]='fg=#eba0ac'

# Paths: text, underlined
ZSH_HIGHLIGHT_STYLES[path]='fg=#cdd6f4,underline'
ZSH_HIGHLIGHT_STYLES[path_prefix]='fg=#cdd6f4,underline'  # A path that's still being typed
ZSH_HIGHLIGHT_STYLES[path_pathseparator]='fg=#cba6f7,underline'  # Mauve: the `/` in paths
# Mauve: the `/` in paths for a path that's still being typed
ZSH_HIGHLIGHT_STYLES[path_prefix_pathseparator]='fg=#cba6f7,underline'

# Arithmetic, i.e. inside `(( ))` and `$(( ))`. Only the arithmetic-expansion style is the plugin's
# (which it applies to a whole `$(( ))`); the others are used by my arithmetic highlighter below.
# arithmetic-expansion must stay "none", as that highlighter finds the `$(( ))`s by it.
ZSH_HIGHLIGHT_STYLES[arithmetic-expansion]='none'
# Overlay 2: the `$(( ))` around `$((1 + 1))` (`(( ))` are reserved-words).
ZSH_HIGHLIGHT_STYLES[arithmetic-delimiter]='fg=#9399b2'
ZSH_HIGHLIGHT_STYLES[arithmetic-bracket]='fg=#9399b2'  # Overlay 2
ZSH_HIGHLIGHT_STYLES[arithmetic-operator]='fg=#89dceb'  # Sky: `+` `-` `*` `/` `==` etc
ZSH_HIGHLIGHT_STYLES[arithmetic-number]='fg=#fab387'  # Peach

# Regexes, in the arguments of the commands that take Perl-style ones (see my regex highlighter
# below). Their groups and character classes are coloured as brackets (by depth, as above), the
# variables interpolated into Perl's as Perl variables (below), and the `(?#...)` comments as
# comments.
#
# Pink (the guide's colour for regex): `\[` `\d` `.` `[:alpha:]` etc
ZSH_HIGHLIGHT_STYLES[regex-escape]='fg=#f5c2e7'
# Sky: `*` `+?` `{2,3}` `|` `^` `$`, and the `^` and `-` in `[^a-z]`
ZSH_HIGHLIGHT_STYLES[regex-operator]='fg=#89dceb'
# Mauve: the `?:` `?=` `?<name>` `?i` etc in `(?:...)`, and `*SKIP` etc
ZSH_HIGHLIGHT_STYLES[regex-group]='fg=#cba6f7'
# Red: what a regex or Perl string can't have, e.g. `(?=` and `\1` in fd, `\d` in sed, `\q`
# anywhere, and what shuffle's `<new-order>` can't have
ZSH_HIGHLIGHT_STYLES[syntax-error]='fg=#f38ba8'

# sed scripts, in the arguments of sed (also see my regex highlighter below). Their text (e.g. a
# replacement) is left green, as the shell string it's in, and their `{ }` are coloured by depth (as
# above).
#
# Mauve: `s` `d` `p` `y` etc, and the flags of `s` (`g` `I` etc)
ZSH_HIGHLIGHT_STYLES[sed-command]='fg=#cba6f7'
# Peach (numbers): the `1` `$` `0~2` etc that pick lines
ZSH_HIGHLIGHT_STYLES[sed-address]='fg=#fab387'
ZSH_HIGHLIGHT_STYLES[sed-operator]='fg=#89dceb'  # Sky: the `,` `!` `~` `+` of addresses
# Rosewater (variables): `&` and `\1` etc in a replacement
ZSH_HIGHLIGHT_STYLES[sed-reference]='fg=#f5e0dc'
# Pink: `\n` `\&` `\/` etc in a replacement, and `\U` `\l` etc
ZSH_HIGHLIGHT_STYLES[sed-escape]='fg=#f5c2e7'
ZSH_HIGHLIGHT_STYLES[sed-delimiter]='fg=#9399b2'  # Overlay 2: the `/`s of `s/.../.../` etc, and `;`
ZSH_HIGHLIGHT_STYLES[sed-label]='fg=#89b4fa'  # Blue (functions): the `loop` of `:loop` and `b loop`

# Perl code, in the arguments of perl and my p function (also see my regex highlighter below),
# coloured as the shell's own code is above. Its brackets are coloured by depth (as above). The
# `<new-order>` of my shuffle function is coloured with these styles too (its numbers, `-`s, `...`,
# strings, escapes and commas).
#
# Text: the rest, rather than the green of the shell string it's in
ZSH_HIGHLIGHT_STYLES[perl-default]='fg=#cdd6f4'
ZSH_HIGHLIGHT_STYLES[perl-keyword]='fg=#cba6f7'  # Mauve: `if` `my` `sub` `return` etc
ZSH_HIGHLIGHT_STYLES[perl-function]='fg=#89b4fa'  # Blue: `print` `split` etc, and subs and methods
# Yellow (the guide's colour for classes): e.g. `List::Util`
ZSH_HIGHLIGHT_STYLES[perl-module]='fg=#f9e2af'
# Rosewater: `$x` `@F` `%h` `$_` `$1` etc, also in strings and regexes
ZSH_HIGHLIGHT_STYLES[perl-variable]='fg=#f5e0dc'
ZSH_HIGHLIGHT_STYLES[perl-number]='fg=#fab387'  # Peach
ZSH_HIGHLIGHT_STYLES[perl-operator]='fg=#89dceb'  # Sky: `=~` `&&` `->` `eq` etc
ZSH_HIGHLIGHT_STYLES[perl-punctuation]='fg=#9399b2'  # Overlay 2: `;` and `,`
ZSH_HIGHLIGHT_STYLES[perl-string]='fg=#a6e3a1'  # Green, including the literal parts of regexes
ZSH_HIGHLIGHT_STYLES[perl-escape]='fg=#f5c2e7'  # Pink: `\n` `\t` `\"` etc in strings
ZSH_HIGHLIGHT_STYLES[perl-comment]='fg=#9399b2,italic'  # Overlay 2, italic
# Pink: escapes interpreted by print, echo and printf
ZSH_HIGHLIGHT_STYLES[output-escape]='fg=#f5c2e7'
# Rosewater (placeholders): printf conversions and print `-P` sequences
ZSH_HIGHLIGHT_STYLES[output-format]='fg=#f5e0dc'
# Mauve: `m` `s` `qr` `q` `tr` etc and their flags (`g` `i` etc)
ZSH_HIGHLIGHT_STYLES[perl-quote-operator]='fg=#cba6f7'
ZSH_HIGHLIGHT_STYLES[perl-delimiter]='fg=#9399b2'  # Overlay 2: the `/`s of `/.../` `s/.../.../` etc
# Yellow: an included field number in shuffle's `<new-order>`
ZSH_HIGHLIGHT_STYLES[shuffle-number]='fg=#f9e2af'
# Overlay 2: a field excluded from `...` with `!`
ZSH_HIGHLIGHT_STYLES[shuffle-excluded-number]='fg=#9399b2'

# Other
#
# `var=value`: "none" shows as text, like `"fg=#cdd6f4"` would, but lets my separators highlighter
# below tell an assignment apart from an argument that just contains an `=` (`echo a=b`).
ZSH_HIGHLIGHT_STYLES[assign]='none'
ZSH_HIGHLIGHT_STYLES[history-expansion]='fg=#cba6f7'  # Mauve: `!!` `!$` etc
ZSH_HIGHLIGHT_STYLES[comment]='fg=#9399b2,italic'  # Overlay 2, italic
# Surface 1 (as Vim's selection), added to the selected text's own style
ZSH_HIGHLIGHT_STYLES[selection]='bg=#45475a'
# Surface 0, fainter than the selection, added to pasted/yanked text's own style
ZSH_HIGHLIGHT_STYLES[paste]='bg=#313244'

# Errors: red
ZSH_HIGHLIGHT_STYLES[unknown-token]='fg=#f38ba8'  # E.g. a command that doesn't exist
ZSH_HIGHLIGHT_STYLES[single-quoted-argument-unclosed]='fg=#f38ba8'
ZSH_HIGHLIGHT_STYLES[double-quoted-argument-unclosed]='fg=#f38ba8'
ZSH_HIGHLIGHT_STYLES[dollar-quoted-argument-unclosed]='fg=#f38ba8'
ZSH_HIGHLIGHT_STYLES[back-quoted-argument-unclosed]='fg=#f38ba8'

# Colours the `\` of backslash escapes outside quotes (`\*` `\ ` `\$` etc, and a `\` at the end of a
# line, which escapes the newline) with back-unquoted-argument, rather than leaving it uncoloured.
# The escaped character keeps the colour of the text around it, as it is just a literal character
# (e.g. the `*` of `\*` is not a glob, and the `n` of `\n` is just an n). This edits the plugin's
# internal (undocumented) function that colours an argument, to add a highlight where it skips over
# a backslash and the character after it. Command words don't go through that function, so the `\`
# in `\ls` (there to skip the alias) stays the colour of the command. If a plugin upgrade changes
# the line this looks for, the edit just doesn't happen, and those backslashes are uncoloured again
# (see the pathunderline highlighter below for what to do then).
() {
  local name=_zsh_highlight_main_highlighter_highlight_argument
  local colour='highlights+=($(( start_pos + i - 1 )) $(( start_pos + i )) back-unquoted-argument)'
  functions[$name]=${functions[$name]/'("\\") (( i += 1 ))'/'("\\") '$colour'; (( i += 1 ))'}
}

# Likewise colour only the `\` of `\"` `\$` etc inside `"..."`, rather than also the character after
# it as zsh-syntax-highlighting does, as that character is just a literal character too. This wraps
# the plugin's internal (undocumented) function that colours a double-quoted string, and shortens
# each back-double-quoted-argument highlight it adds for a `\` and the character after it to just
# the `\`. A plugin upgrade could stop it working, in which case both characters are coloured again
# (see the pathunderline highlighter below for what to do then).
functions[_zsh_highlight_double_quote_plain]=$functions[_zsh_highlight_main_highlighter_highlight_double_quote]

_zsh_highlight_main_highlighter_highlight_double_quote() {
  _zsh_highlight_double_quote_plain "$@"
  local -i n
  for (( n = 3; n <= $#reply; n += 3 )); do  # `$reply` is "start end style" triples.
    if [[ $reply[n] == back-double-quoted-argument ]] && (( reply[n-1] - reply[n-2] == 2 )); then
      (( reply[n-1]-- ))
    fi
  done
}

# Apply the same rule in `$'...'`: literal characters keep the string's colour, while escapes that
# produce a special value (e.g. `\n` or `\x41`) keep their full highlight. As above, this wraps a
# plugin internal.
functions[_zsh_highlight_dollar_quote_plain]=$functions[_zsh_highlight_main_highlighter_highlight_dollar_quote]

_zsh_highlight_main_highlighter_highlight_dollar_quote() {
  _zsh_highlight_dollar_quote_plain "$@"
  local -i n i j
  for (( n = 3; n <= $#reply; n += 3 )); do
    [[ $reply[n] == back-dollar-quoted-argument ]] || continue
    (( i = reply[n-2] - start_pos + 2 ))  # The character after the backslash, in `$arg`
    if [[ $arg[i] != [abefnrtvExuUCM0-7] ]]; then
      reply[n-1]=$(( reply[n-2] + 1 ))
    elif [[ $arg[i] == [CM] ]]; then
      # Control/meta escapes include the character they transform, and can nest: `\M-\C-x`.
      j=i
      while [[ $arg[j] == [CM] ]]; do
        (( j++ ))
        [[ $arg[j] == - ]] && (( j++ ))
        [[ $arg[j] == '\' && $arg[j+1] == [CM] ]] || break
        (( j++ ))
      done
      (( j <= $#arg )) && reply[n-1]=$(( start_pos + j ))
    fi
  done
}

# Backticks remove a layer of backslashes before highlighting the enclosed shell code. Colour those
# removed backslashes too; the plugin maps the enclosed code's colours back onto the remaining
# characters.
functions[_zsh_highlight_backtick_plain]=$functions[_zsh_highlight_main_highlighter_highlight_backtick]

_zsh_highlight_main_highlighter_highlight_backtick() {
  _zsh_highlight_backtick_plain "$@"
  local -i i
  for (( i = $1 + 1; i < REPLY; i++ )); do
    if [[ $arg[i] == '\' ]]; then
      [[ $arg[i+1] == [\$\`\\] ]] &&
        reply+=($(( start_pos + i - 1 )) $(( start_pos + i )) back-unquoted-argument)
      (( i++ ))
    fi
  done
}

# Colour the shell code given to my ff, fr, fl, fw, bf, br, bl and bw functions (in
# .zsh/text-processing/loops.zsh), which they run with eval, as the shell's own code, as
# zsh-syntax-highlighting colours the code in a `$( )`. This wraps the plugin's internal
# (undocumented) function that colours a list of commands, so a plugin upgrade could stop it working
# (see the pathunderline highlighter below for what to do then). Once the plugin's function has
# coloured the whole command line, it finds the code's words among the results (as the regex
# highlighter below finds regexes), and runs the plugin's function again on the code in each, adding
# the results straight after the word's own. That's only for code that reaches the function as typed
# (bar quotes and backslashes), so e.g. not in `"..."` with a `$f` in, which the shell would expand
# first. The highlighters below then see the code as more commands, as in a `$( )`, and colour it as
# they colour the rest, e.g. its regexes.
#
# If the arguments of ff, fr, fl, fw, bf, br, bl or bw change, update _zsh_highlight_code_command to
# match.
#
# The code's words: start -> "end <how many of the results are the word's own>"
typeset -gA _zsh_highlight_code_words
# Whether the code is being looked for, so the function's own calls are left alone
typeset -gi _zsh_highlight_code_busy
functions[_zsh_highlight_code_list_plain]=$functions[_zsh_highlight_main_highlighter_highlight_list]

_zsh_highlight_main_highlighter_highlight_list() {
  (( _zsh_highlight_code_busy )) && { _zsh_highlight_code_list_plain "$@"; return }
  local -i ret
  local saved
  {
    _zsh_highlight_code_busy=1
    _zsh_highlight_code_list_plain "$@"
    ret=$? saved=$REPLY
    _zsh_highlight_code_words=()
    # Unless there can't be any, as is quick to rule out
    [[ $BUFFER == *[fb][frlw]* ]] || (( ${#${(M)aliases:#*[fb][frlw]*}} )) \
      && _zsh_highlight_code_expand
    REPLY=$saved
  } always {
    _zsh_highlight_code_busy=0
  }
  return ret
}

# Adds the results for the shell code in the arguments of ff, fr, fl, fw, bf, br, bl and bw to
# `$reply`, the results of the plugin's function (as "start end style" triples, the style being a
# name in ZSH_HIGHLIGHT_STYLES), each straight after those of the code's word, and notes the words
# in _zsh_highlight_code_words. This runs in the main highlighter's paint function (with its options
# and variables, which the plugin's function needs).
_zsh_highlight_code_expand() {
  local start end_ style word code
  local -a triples=("${reply[@]}") entries found nested positions
  local -i i j k first after
  # The results in the format of the main highlighter's cache (see the other highlighters below),
  # for _zsh_highlight_commands. Each style is the first of it and its fallbacks that's set, as the
  # plugin does.
  for start end_ style in $triples; do
    _zsh_highlight_main_calculate_fallback $style
    for style in $reply; do (( $+ZSH_HIGHLIGHT_STYLES[$style] )) && break; done
    entries+=("$start $end_ $ZSH_HIGHLIGHT_STYLES[$style],")
  done
  _zsh_highlight_commands _zsh_highlight_code_command
  # From the last word to the first, so adding results doesn't move those of the words still to do.
  for word in ${(On)found}; do
    start=${word% *} end_=${word#* }
    first=${entries[(i)$start $end_ *]}
    for (( after = first + 1; after <= $#entries; after++ )); do
      (( ${entries[after]%% *} < end_ )) || break
    done
    _zsh_highlight_regex_unquote $start $end_ || continue
    code=$REPLY positions=("${reply[@]}")
    (( $#code )) || continue
    # The code's results are relative to it, so are moved to the positions of its characters on the
    # command line, a stretch at a time, as they're not all next to each other (e.g. with a `'\''`
    # in it).
    _zsh_highlight_code_list $(( positions[-1] == $#BUFFER )) "$code"
    nested=()
    for i j style in $reply; do
      (( i < 0 )) && i=0
      (( j > $#code )) && j=$#code
      for (( i++; i <= j; i = k + 1 )); do
        for (( k = i; k < j && positions[k+1] == positions[k] + 1; k++ )); do :; done
        nested+=($(( positions[i] - 1 )) $positions[k] $style)
      done
    done
    # The code can have its own ff, fr, fl, fw, bf, br, bl and bw in.
    reply=("${nested[@]}")
    _zsh_highlight_code_expand
    triples[3*after-2,3*after-3]=("${reply[@]}")
    _zsh_highlight_code_words[$start]="$end_ $(( after - first ))"
  done
  reply=("${triples[@]}")
}

# Usage: `_zsh_highlight_code_list <has end> <code>`
#
# Runs the plugin's function on the code, as on a command line of its own (as the plugin reads some
# things from `$BUFFER` itself), and puts its results in `$reply`. Has end is 1 if the code runs to
# the end of the command line (so e.g. a path in it can be still being typed).
_zsh_highlight_code_list() {
  local -h BUFFER=$2
  _zsh_highlight_code_list_plain 0 '' $1 "$2"
}

# Usage: `_zsh_highlight_code_command <start> <end> <after precommand> <start:end>...`
#
# If the command at `$BUFFER[start+1,end]` is ff, fr, fl, fw, bf, br, bl or bw, adds the word of its
# arguments (the `start:end` words) that's the code to `$found` (the caller's), as "start end".
_zsh_highlight_code_command() {
  emulate -L zsh
  local name
  local -a values starts ends
  local -i i
  _zsh_highlight_command_args '(ff|fr|fl|fw|bf|br|bl|bw)' "$@" || return
  (( $+functions[$name] )) || return
  case $name in
    (ff|bf) i=$#values ;;  # `ff [fd args] <code>`, and bf alike
    (fr|br) i=2 ;;  # `fr <sep> <code> [files]`, and br alike
    (fl|fw|bl|bw) i=1 ;;  # `fl <code> [files]`, and fw, bl and bw alike
  esac
  (( i >= 1 && i <= $#values && starts[i] >= 0 )) && found+=("$starts[i] $ends[i]")
}

# Underlines quoted paths too. zsh-syntax-highlighting recognises "/etc/hosts" as a path, but
# colours it as a string afterwards, which replaces the path's underline rather than adding to it.
# This highlighter runs straight after the main one and redraws any part of a path that was
# recoloured (e.g. a quoted string) in that colour plus underline. It reads the main highlighter's
# results from the plugin's internal (undocumented) cache variable, so a plugin upgrade could stop
# it working, in which case quoted paths just aren't underlined (a zsh upgrade could too, as zsh
# controls the "start end style" format of the cached entries). If an upgrade breaks it, go back to
# the zsh-syntax-highlighting and zsh versions in VERSIONS.md, and `brew pin
# zsh-syntax-highlighting`.
_zsh_highlight_highlighter_pathunderline_predicate() { _zsh_highlight_highlighter_main_predicate }

_zsh_highlight_highlighter_pathunderline_paint() {
  emulate -L zsh
  local entry
  local -a fields paths
  for entry in $_zsh_highlight__highlighter_main_cache; do  # Entries are "start end style ...".
    fields=(${(s: :)entry})
    if [[ ${fields[3]%,} == ($ZSH_HIGHLIGHT_STYLES[path]|$ZSH_HIGHLIGHT_STYLES[path_prefix]) ]]; then
      paths+=($fields[1] $fields[2])
    fi
  done
  (( $#paths )) || return
  local -i i
  local -a separators
  for entry in $_zsh_highlight__highlighter_main_cache; do
    fields=(${(s: :)entry})
    for (( i = 1; i < $#paths; i += 2 )); do
      if (( fields[1] >= paths[i] && fields[2] <= paths[i+1] )); then
        if [[ ${fields[3]%,} == ($ZSH_HIGHLIGHT_STYLES[path_pathseparator]|$ZSH_HIGHLIGHT_STYLES[path_prefix_pathseparator]) ]]; then
          separators+=("$fields[1] $fields[2] ${fields[3]%,}, memo=zsh-syntax-highlighting")
        elif [[ $fields[3] != *underline* ]]; then
          region_highlight+=( \
            "$fields[1] $fields[2] ${fields[3]%,},underline, memo=zsh-syntax-highlighting")
        fi
        break
      fi
    done
  done
  # Re-add the `/`s' own highlights last, as the redrawn strings above would otherwise cover them.
  region_highlight+=($separators)
}

# Colours a `\` at the end of a line that continues the command onto the next, in a command line of
# several lines (e.g. one from history). zsh-syntax-highlighting drops the `\` and the newline when
# it splits the command line into words, so my edit above never sees it. Like the pathunderline
# highlighter, this relies on the main highlighter's cache: a `\` before a newline that none of its
# entries cover is outside quotes and comments, and not itself escaped.
_zsh_highlight_highlighter_continuation_predicate() { _zsh_highlight_highlighter_main_predicate }

_zsh_highlight_highlighter_continuation_paint() {
  emulate -L zsh
  [[ $BUFFER == *\\$'\n'* ]] || return
  local entry
  local -a fields
  local -i i covered
  for (( i = 1; i < $#BUFFER; i++ )); do
    [[ $BUFFER[i,i+1] == \\$'\n' ]] || continue
    covered=0
    for entry in $_zsh_highlight__highlighter_main_cache; do  # Entries are "start end style ...".
      fields=(${(s: :)entry})
      (( fields[1] < i && fields[2] >= i )) && { covered=1; break }
    done
    (( covered )) || _zsh_highlight_add_highlight $(( i - 1 )) $i back-unquoted-argument
  done
}

# Colours the insides of `(( ))` and `$(( ))` (numbers, operators, etc), which
# zsh-syntax-highlighting leaves uncoloured. Like the pathunderline highlighter, this runs after the
# main one and relies on its cache: it finds `(( ))` commands by their `((` and `))` entries, and
# `$(( ))` expansions by their arithmetic-expansion entries, then colours what's between.
_zsh_highlight_highlighter_arithmetic_predicate() { _zsh_highlight_highlighter_main_predicate }

_zsh_highlight_highlighter_arithmetic_paint() {
  emulate -L zsh
  local entry
  local -a fields opens closes
  local -A expansions  # start -> finish
  for entry in $_zsh_highlight__highlighter_main_cache; do  # Entries are "start end style ...".
    fields=(${(s: :)entry})
    case $BUFFER[fields[1]+1,fields[2]] in
      ('((') opens+=($fields[1]) ;;  # A `(( ))` command, including in a for loop
      ('))') closes+=($fields[1]) ;;
      ('$(('*)
        # A `$(( ))` expansion. If another entry starts at the same place, it's for a longer
        # argument that the expansion is only the start of.
        if [[ $fields[3] == $ZSH_HIGHLIGHT_STYLES[arithmetic-expansion], ]] &&
           (( ! $+expansions[$fields[1]] || fields[2] < expansions[$fields[1]] )); then
          expansions[$fields[1]]=$fields[2]
        fi ;;
    esac
  done
  local -i start finish close
  for start in ${(u)opens}; do
    finish=-1
    for close in ${(n)closes}; do (( close > start )) && { finish=$close; break }; done
    # Highlight the `((`, as the main highlighter doesn't for a for loop's `((`.
    _zsh_highlight_add_highlight $start $(( start + 2 )) reserved-word
    if (( finish < 0 )); then
      # Unclosed, so its contents run to the end of the line.
      _zsh_highlight_arithmetic_contents $(( start + 3 )) $#BUFFER
    else
      _zsh_highlight_add_highlight $finish $(( finish + 2 )) reserved-word
      _zsh_highlight_arithmetic_contents $(( start + 3 )) $finish
    fi
  done
  for start finish in ${(kv)expansions}; do
    _zsh_highlight_add_highlight $start $(( start + 3 )) arithmetic-delimiter
    if [[ $BUFFER[finish-1,finish] == '))' ]]; then
      _zsh_highlight_add_highlight $(( finish - 2 )) $finish arithmetic-delimiter
      (( finish -= 2 ))
    fi
    _zsh_highlight_arithmetic_contents $(( start + 4 )) $finish
  done
}

# Colours the numbers, variables, operators and brackets in `$BUFFER[$1,$2]`. Anything else (like a
# `$(command)` inside) is left as the main highlighter coloured it.
_zsh_highlight_arithmetic_contents() {
  local -i i=$1 j depth
  local REPLY
  while (( i <= $2 )); do
    case $BUFFER[i] in
      ([0-9])  # E.g. 42, 1.5, 0x1f, 16#ff
        j=i; while (( j < $2 )) && [[ $BUFFER[j+1] == [[:alnum:]_.#] ]]; do (( j++ )); done
        _zsh_highlight_add_highlight $(( i - 1 )) $j arithmetic-number
        i=j ;;
      ([[:alpha:]_$])
        if [[ $BUFFER[i] == '$' && ( $BUFFER[i+1] == '{' || $BUFFER[i+1] == '(' \
          && $BUFFER[i+2] != '(' ) ]]; then
          # `${param}` or `$(command)`: skip to its end.
          for (( j = i + 1, depth = 0; j <= $2; j++ )); do
            [[ $BUFFER[j] == [\({] ]] && (( depth++ ))
            [[ $BUFFER[j] == [\)}] ]] && (( --depth == 0 )) && break
          done
          i=j
        elif [[ $BUFFER[i] == '$' && $BUFFER[i+1] == '(' ]]; then
          # A nested `$(( ))`: the loop over expansions colours its delimiters, so just move past
          # the `$`.
          :
        else  # A variable, with or without a `$`
          j=i; while (( j < $2 )) && [[ $BUFFER[j+1] == [[:alnum:]_] ]]; do (( j++ )); done
          _zsh_highlight_parameter_style $i $j
          _zsh_highlight_add_highlight $(( i - 1 )) $j $REPLY
          i=j
        fi ;;
      ('`')  # A backquoted command: skip to its end.
        j=i+1; while (( j < $2 )) && [[ $BUFFER[j] != '`' ]]; do (( j++ )); done
        i=j ;;
      ([\(\)]) _zsh_highlight_add_highlight $(( i - 1 )) $i arithmetic-bracket ;;
      # The main highlighter colours a `!` as a history expansion unless it's followed by one of
      # these.
      ('!')
        [[ $BUFFER[i+1] == ['=({'[:blank:]] ]] \
          && _zsh_highlight_add_highlight $(( i - 1 )) $i arithmetic-operator ;;
      ([-+*/%\<\>=~^\&\|?:,\;]) _zsh_highlight_add_highlight $(( i - 1 )) $i arithmetic-operator ;;
    esac
    (( i++ ))
  done
}

# Colours `$variables` in arguments, which zsh-syntax-highlighting leaves the same as the rest of
# the argument (it only colours them inside "...", and there only the simplest ones, like `$var` and
# `${var}`, not `${arr[@]}` or `${var:-default}`). Like the highlighters above, this relies on the
# main highlighter's cache: it looks in the entries for plain arguments and "..." strings, skipping
# any part that has its own entry (a quoted string, a `$(command)`, etc), as those are coloured
# already. A `$variable` used as a command isn't affected, as the main highlighter colours it as
# whatever command it runs.
_zsh_highlight_highlighter_parameter_predicate() { _zsh_highlight_highlighter_main_predicate }

_zsh_highlight_highlighter_parameter_paint() {
  emulate -L zsh
  local entry inner REPLY
  local -a fields inner_fields
  local -A covered  # The positions in the argument that have their own entry
  local -i i j depth
  for entry in $_zsh_highlight__highlighter_main_cache; do  # Entries are "start end style ...".
    fields=(${(s: :)entry})
    # The `$variables` the plugin colours inside "..." include positional parameters, which get
    # their own style.
    if [[ ${fields[3]%,} == $ZSH_HIGHLIGHT_STYLES[dollar-double-quoted-argument] ]]; then
      _zsh_highlight_parameter_style $(( fields[1] + 1 )) $fields[2]
      [[ $REPLY == positional-parameter ]] \
        && _zsh_highlight_add_highlight $fields[1] $fields[2] $REPLY
      continue
    fi
    # "..." shares its style with '...', so is told apart by its first character.
    [[ ${fields[3]%,} == $ZSH_HIGHLIGHT_STYLES[default] ||
       ${fields[3]%,} == $ZSH_HIGHLIGHT_STYLES[double-quoted-argument] \
         && $BUFFER[fields[1]+1] == '"' ]] || continue
    covered=()
    for inner in $_zsh_highlight__highlighter_main_cache; do
      [[ $inner == $entry ]] && continue
      inner_fields=(${(s: :)inner})
      if (( inner_fields[1] >= fields[1] && inner_fields[2] <= fields[2] )) &&
         [[ ${inner_fields[3]%,} != $ZSH_HIGHLIGHT_STYLES[default] ]]; then
        for (( i = inner_fields[1] + 1; i <= inner_fields[2]; i++ )); do covered[$i]=1; done
      fi
    done
    for (( i = fields[1] + 1; i <= fields[2]; i++ )); do
      [[ $BUFFER[i] == '$' ]] && (( ! $+covered[$i] )) || continue
      # Skip an escaped `\$` (one after an odd number of `\`s).
      j=i-1; while (( j > fields[1] )) && [[ $BUFFER[j] == '\' ]]; do (( j-- )); done
      (( (i - 1 - j) % 2 )) && continue
      j=i+1
      case $BUFFER[j] in
        ('{')  # `${...}`: up to the matching `}`
          depth=0
          while (( j < fields[2] )); do
            [[ $BUFFER[j] == '{' ]] && (( depth++ ))
            [[ $BUFFER[j] == '}' ]] && (( --depth == 0 )) && break
            (( j++ ))
          done ;;
        ([[:alpha:]_]) while (( j < fields[2] )) && [[ $BUFFER[j+1] == [[:alnum:]_] ]]; \
          do (( j++ )); done ;;
        ([0-9]) while (( j < fields[2] )) && [[ $BUFFER[j+1] == [0-9] ]]; do (( j++ )); done ;;
        ([*@#?\$!-]) ;;  # Special parameters like `$?` and `$#`
        (*) continue ;;  # Not a variable, e.g. a `$` on its own
      esac
      _zsh_highlight_parameter_style $i $j
      _zsh_highlight_add_highlight $(( i - 1 )) $j $REPLY
      i=j
    done
  done
}

# Puts the style for the parameter `$BUFFER[$1,$2]` in `$REPLY`: positional-parameter for `$1`,
# `${1}`, `${1:-default}`, `$@` etc, and parameter for any other.
_zsh_highlight_parameter_style() {
  emulate -L zsh -o extended_glob
  [[ $BUFFER[$1,$2] == ('$'([0-9]##|@)|'${'[[:space:]]#[0-9]*) ]] \
    && REPLY=positional-parameter || REPLY=parameter
}

# Colours names being declared in `name()` function definitions. The main highlighter recognises
# the `()` as a reserved word, but colours the preceding name as a command lookup, so a new name
# is red. Use its parsed `()` tokens to avoid matching parentheses in strings or comments.
_zsh_highlight_highlighter_functiondefs_predicate() { _zsh_highlight_highlighter_main_predicate }

_zsh_highlight_highlighter_functiondefs_paint() {
  emulate -L zsh -o extended_glob
  local entry text style previous_text gap
  local -a fields previous
  for entry in $_zsh_highlight__highlighter_main_cache; do
    fields=(${(s: :)entry})
    text=$BUFFER[fields[1]+1,fields[2]] style=${fields[3]%,}
    if [[ $text == '()' && $style == $ZSH_HIGHLIGHT_STYLES[reserved-word] ]] &&
        (( $#previous )); then
      previous_text=$BUFFER[previous[1]+1,previous[2]]
      gap=$BUFFER[previous[2]+1,fields[1]]
      if [[ $previous_text == [[:IDENT:]][[:IDENT:]0-9]# && $gap == [[:blank:]]# ]]; then
        _zsh_highlight_add_highlight $previous[1] $previous[2] function
      fi
    fi
    previous=("${fields[@]}")
  done
}

# Colours return, break and continue as keywords (as they are in other languages) rather than as
# builtins, and the in of for/select/foreach/case, which zsh-syntax-highlighting leaves uncoloured.
# Like the highlighters above, this relies on the main highlighter's cache.
_zsh_highlight_highlighter_keywords_predicate() { _zsh_highlight_highlighter_main_predicate }

_zsh_highlight_highlighter_keywords_paint() {
  emulate -L zsh
  local entry text style
  local -a fields
  local -i expect_in=0  # Whether an in is due (after a for, select, foreach or case)
  for entry in $_zsh_highlight__highlighter_main_cache; do  # Entries are "start end style ...".
    fields=(${(s: :)entry})
    text=$BUFFER[fields[1]+1,fields[2]] style=${fields[3]%,}
    if [[ $style == $ZSH_HIGHLIGHT_STYLES[reserved-word] ]]; then
      [[ $text == (for|select|foreach|case) ]] && expect_in=1 || expect_in=0
    elif [[ $style == $ZSH_HIGHLIGHT_STYLES[builtin] && $text == (return|break|continue) ]]; then
      _zsh_highlight_add_highlight $fields[1] $fields[2] reserved-word
    elif (( expect_in )) && [[ $style == $ZSH_HIGHLIGHT_STYLES[default] && $text == in ]]; then
      _zsh_highlight_add_highlight $fields[1] $fields[2] reserved-word
      expect_in=0
    elif [[ $style == $ZSH_HIGHLIGHT_STYLES[commandseparator] ]]; then
      expect_in=0
    fi
  done
}

# Colours `;` as punctuation, rather than as an operator like `&&` and `||` (zsh-syntax-highlighting
# styles them all as commandseparators), and the `=` (or `+=`) of an assignment as an operator.
# Assignments are found by their assign style (see above), or as the `name=value` arguments of
# export, local etc, which the plugin colours as plain arguments. Like the highlighters above, this
# relies on the main highlighter's cache.
_zsh_highlight_highlighter_separators_predicate() { _zsh_highlight_highlighter_main_predicate }

_zsh_highlight_highlighter_separators_paint() {
  emulate -L zsh -o extended_glob
  local entry text style
  local -a fields match mbegin mend
  local -i declaring=0  # Whether in the arguments of export, local etc
  for entry in $_zsh_highlight__highlighter_main_cache; do  # Entries are "start end style ...".
    fields=(${(s: :)entry})
    text=$BUFFER[fields[1]+1,fields[2]] style=${fields[3]%,}
    if [[ $style == $ZSH_HIGHLIGHT_STYLES[commandseparator] ]]; then
      declaring=0
      # Including case's `;;` `;&` `;|`
      [[ $text == \;* ]] && _zsh_highlight_add_highlight $fields[1] $fields[2] statement-terminator
    elif [[ $style == $ZSH_HIGHLIGHT_STYLES[reserved-word] ]]; then
      [[ $text == (export|local|typeset|declare|readonly|integer|float|private) ]] \
        && declaring=1 || declaring=0
    elif [[ $style == $ZSH_HIGHLIGHT_STYLES[assign] ]] || \
      { (( declaring )) && [[ $style == $ZSH_HIGHLIGHT_STYLES[default] ]] }; then
      # Match name, or `name[subscript]`, then `=` or `+=`.
      [[ $text == (#b)([[:IDENT:]]##(\[[^]]#\])#)(+|)=* ]] &&
        _zsh_highlight_add_highlight $(( fields[1] + $#match[1] )) \
          $(( fields[1] + $#match[1] + $#match[3] + 1 )) assign-operator
    fi
  done
}

# Colour brackets by nesting depth. Ignore brackets in strings, comments and plain arguments,
# except `${...}` expansions and the `]` of `[ ... ]`. Uses the main highlighter's cache and
# the parameter highlighter's cache for `${...}`.
_zsh_highlight_highlighter_rainbow_predicate() { _zsh_highlight_highlighter_main_predicate }

_zsh_highlight_highlighter_rainbow_paint() {
  emulate -L zsh
  local entry style text char code
  local -a fields stack  # stack: the positions of the brackets still open
  # For each position: whether it's in a string or comment, the style and text of the last entry
  # covering it (the one zle shows), and whether it's in a `${...}`.
  local -a quoted last last_text parameter escaped
  # code_entries: how many entries are left of a word of code's own (see below)
  local -i i code_entries
  for entry in $_zsh_highlight__highlighter_main_cache; do  # Entries are "start end style ...".
    fields=(${(s: :)entry})
    style=${fields[3]%,} text=$BUFFER[fields[1]+1,fields[2]]
    # An escaped bracket is ordinary text, even when its word is styled as an existing path or
    # option. Use the shell parser's escape spans so doubled backslashes still behave correctly.
    if [[ $style == $ZSH_HIGHLIGHT_STYLES[back-unquoted-argument] && $text == '\' ]]; then
      escaped[fields[2]+1]=1
    fi
    # The string that the shell code given to ff, fr, fl, fw, bf, br, bl or bw is in doesn't count,
    # as the code's own entries follow.
    if (( ! code_entries )); then
      code=$_zsh_highlight_code_words[$fields[1]]
      [[ ${code%% *} == $fields[2] ]] && code_entries=${code#* }
    fi
    for (( i = fields[1] + 1; i <= fields[2]; i++ )); do
      # Strings (which share one style) and comments, including unclosed strings (styled as errors,
      # so told apart by their first character)
      if (( ! code_entries )) &&
         [[ $style == ($ZSH_HIGHLIGHT_STYLES[double-quoted-argument]|$ZSH_HIGHLIGHT_STYLES[comment]) \
           ||
            $style == $ZSH_HIGHLIGHT_STYLES[double-quoted-argument-unclosed] \
              && $text == (\'|\"|\$\')* ]]; then
        quoted[i]=1
      fi
      last[i]=$style last_text[i]=$text
    done
    (( code_entries )) && (( code_entries-- ))
  done
  for entry in $_zsh_highlight__highlighter_parameter_cache; do
    fields=(${(s: :)entry})
    for (( i = fields[1] + 1; i <= fields[2]; i++ )); do parameter[i]=1; done
  done
  for (( i = 1; i <= $#BUFFER; i++ )); do
    char=$BUFFER[i]
    [[ $char == [\(\)\[\]\{\}] ]] || continue
    (( quoted[i] || escaped[i] )) && continue
    [[ $last[i] == $ZSH_HIGHLIGHT_STYLES[default] ]] && (( ! parameter[i] )) \
      && [[ $last_text[i] != ']' ]] && continue
    if [[ $char == [\(\[\{] ]]; then
      stack+=($i)
      _zsh_highlight_add_highlight $(( i - 1 )) $i bracket-depth-$(( ($#stack - 1) % 6 + 1 ))
    elif (( $#stack )) && [[ $BUFFER[stack[-1]]$char == ('()'|'[]'|'{}') ]]; then
      _zsh_highlight_add_highlight $(( i - 1 )) $i bracket-depth-$(( ($#stack - 1) % 6 + 1 ))
      stack[-1]=()
    else
      _zsh_highlight_add_highlight $(( i - 1 )) $i bracket-unexpected
    fi
  done
}

# Colours the regexes given to the commands that take Perl-style ones, or much the same (see
# _zsh_highlight_regex_pattern): GNU grep with `-P` or `-E`, rg, fd, GNU sed with `-E`, perl, p and
# shuffle, plus fr, br, ff and bf from .zsh/text-processing/loops.zsh. That's the pattern arguments
# of grep, rg and fd (and ff and bf, which pass them to fd), the `-F` field separators of perl, p
# and shuffle, and the `-R` record separators of p, fr and br. Shuffle's `-A`, `-Z` and `-B`
# record-boundary regexes are also coloured. The code given to perl and p, and the scripts given to
# sed, are coloured as a whole, with their regexes among them, and so is the `<new-order>` given to
# shuffle (see _zsh_highlight_regex_order). What a command is, and so which regexes it takes, is
# worked out as it would be run: aliases are expanded as zsh would (so my `grep` is `ggrep -P`, and
# `sed` is `gsed -E`), and a grep or sed counts only if it's GNU's (as ggrep and gsed are on macOS,
# and grep and sed are on Linux), by its `--version`. Then the options decide: e.g. `-P` or `-E` for
# grep (a mix, like `grep -E` with my alias, has the ones typed coloured as errors, as grep rejects
# it), `-P` for rg (else its default, Rust's regexes, as fd's), and `-F` or `-g` (for fd) for none.
# Only arguments that reach the command as typed (bar quotes and backslashes) are coloured, so not
# ones with a `$var`, `$(command)`, glob etc in. Like the highlighters above, this relies on the
# main highlighter's cache, which lists the words in order, including those of commands in `$( )`
# and `<( )` and in the shell code given to ff, fr, fl, fw, bf, br, bl and bw (and the rainbow
# highlighter's, so a regex's brackets carry on the depth of the brackets around it).
#
# If the options of p, shuffle, fr, br, ff or bf change, update the parsing of them below to match,
# and if the grammar of shuffle's `<new-order>` changes, update _zsh_highlight_regex_order.
_zsh_highlight_highlighter_regex_predicate() { _zsh_highlight_highlighter_main_predicate }

_zsh_highlight_highlighter_regex_paint() {
  local -a entries=("${_zsh_highlight__highlighter_main_cache[@]}")
  _zsh_highlight_commands _zsh_highlight_regex_command
}

# Usage: `_zsh_highlight_commands <function>`
#
# Runs the function for each command in `$entries` (the caller's, entries in the format of the main
# highlighter's cache, "start end style ..."), as `<function> <start> <end> <after precommand>
# <start:end>...`: the command's word is at `$BUFFER[start+1,end]`, it follows a precommand or not
# (1 or 0, as aliases aren't expanded after one, e.g. `sudo grep`), and its arguments are the
# `start:end` words. The entries list the words in order, including those of commands in `$( )` and
# `<( )`, and in the shell code given to ff, fr, fl, fw, bf, br, bl and bw (as noted in
# _zsh_highlight_code_words, see above), which are commands of their own.
_zsh_highlight_commands() {
  emulate -L zsh
  local callback=$1 entry text style code
  local -a fields
  # For each level of `$( )` or code the words are in: its current command, as "start end" (empty if
  # none yet), whether that follows a precommand, its arguments, as "start:end" words, whether the
  # next word is a redirection's target rather than an argument, the end of the last word, so the
  # entries for parts of it (e.g. its quoted strings) are skipped, whether it's code, and the end of
  # the code it's in, if any (as a `$( )` in code ends with it if unclosed).
  local -a command_words=('') precommand=(0) arguments=('') redirected=(0) \
    ends=(0) in_code=(0) limits=(0)
  local -i level=1 skip=0
  for entry in $entries; do
    (( skip )) && { (( skip-- )); continue }
    fields=(${(s: :)entry})
    while (( level > 1 && limits[level] && fields[1] >= limits[level] )); do
      _zsh_highlight_commands_end
      (( level-- ))
    done
    text=$BUFFER[fields[1]+1,fields[2]] style=${fields[3]%,}
    # The `$(` `<(` etc and `)` of a command or process substitution
    if [[ $style == $ZSH_HIGHLIGHT_STYLES[command-substitution-delimiter] \
      && $text == ([\$\<\>=]\(|\)) ]]; then
      if [[ $text == ')' ]]; then
        (( level > 1 && ! in_code[level] )) || continue
        _zsh_highlight_commands_end
        (( level-- ))
      else
        (( level++ ))
        command_words[level]= precommand[level]=0 arguments[level]= \
          redirected[level]=0 ends[level]=0
        in_code[level]=0 limits[level]=$limits[level-1]
      fi
      continue
    fi
    (( fields[1] < ends[level] )) && continue
    ends[level]=$fields[2]
    # Also the style of aliases, functions, builtins etc
    if [[ $style == $ZSH_HIGHLIGHT_STYLES[command] ]]; then
      [[ -n $command_words[level] ]] && _zsh_highlight_commands_end
      command_words[level]="$fields[1] $fields[2]"
    elif [[ $style == $ZSH_HIGHLIGHT_STYLES[precommand] ]]; then
      _zsh_highlight_commands_end
      precommand[level]=1
    # Redirections share their style with `;` `|` `&&` etc, so are told apart by their `<` or `>`.
    elif [[ $style == $ZSH_HIGHLIGHT_STYLES[redirection] && $text == *[\<\>]* ]]; then
      redirected[level]=1
    elif [[ $style == ($ZSH_HIGHLIGHT_STYLES[commandseparator]|$ZSH_HIGHLIGHT_STYLES[reserved-word]) ]]; then
      _zsh_highlight_commands_end
    elif (( redirected[level] )); then
      redirected[level]=0
    elif [[ -n $command_words[level] ]]; then
      arguments[level]+=" $fields[1]:$fields[2]"
      # A word of code: skip the rest of the word's own entries, and go into the code's.
      code=$_zsh_highlight_code_words[$fields[1]]
      if [[ ${code%% *} == $fields[2] ]]; then
        skip=$(( ${code#* } - 1 ))
        (( level++ ))
        command_words[level]= precommand[level]=0 arguments[level]= \
          redirected[level]=0 ends[level]=0
        in_code[level]=1 limits[level]=$fields[2]
      fi
    fi
  done
  # Including any unclosed `$(`
  for (( ; level >= 1; level-- )); do _zsh_highlight_commands_end; done
}

# Runs the function given to _zsh_highlight_commands for the command at the current level (in its
# variables), if any, then clears the level for the next command.
_zsh_highlight_commands_end() {
  [[ -n $command_words[level] ]] && $callback ${(s: :)command_words[level]} \
    $precommand[level] ${(s: :)arguments[level]}
  command_words[level]= precommand[level]=0 arguments[level]= redirected[level]=0
}

# Usage: `_zsh_highlight_command_args <pattern> <start> <end> <after precommand> <start:end>...`
#
# Puts the name of the command at `$BUFFER[start+1,end]` in `$name`, and its arguments (the
# `start:end` words) in `$values`, their text (unquoted), with their start and end on the command
# line in `$starts` and `$ends` (-1 for those of an alias), all the caller's. Aliases are expanded
# as zsh would, again and again (but not an alias inside its own expansion, as in `alias rg='rg
# -P'`), and not after a precommand. Fails, before doing the arguments, if the name doesn't match
# the pattern.
_zsh_highlight_command_args() {
  emulate -L zsh
  local word REPLY
  local -a expansion reply
  local -A expanded
  name=$BUFFER[$2+1,$3] values=() starts=() ends=()
  if (( ! $4 )); then
    while (( $+aliases[$name] && ! $+expanded[$name] )); do
      expanded[$name]=1
      expansion=("${(@Q)${(z)aliases[$name]}}")
      name=$expansion[1]
      values=("${(@)expansion[2,-1]}" "${(@)values}")
      starts=(${expansion[2,-1]/*/-1} $starts) ends=(${expansion[2,-1]/*/-1} $ends)
    done
  fi
  name=${(Q)name}  # E.g. `\grep` (which skips the alias) is grep.
  [[ ${name:t} == ${~1} ]] || return
  for word in ${@:5}; do
    starts+=(${word%:*}) ends+=(${word#*:})
    if _zsh_highlight_regex_unquote ${word%:*} ${word#*:}; then
      values+=("$REPLY")
    else
      values+=("${(Q)BUFFER[${word%:*}+1,${word#*:}]}")
    fi
  done
}

# Usage: `_zsh_highlight_regex_command <start> <end> <after precommand> <start:end>...`
#
# Colours the regexes in the arguments (the `start:end` words) of the command at
# `$BUFFER[start+1,end]`, if it's one that takes Perl-style regexes.
_zsh_highlight_regex_command() {
  emulate -L zsh -o extended_glob
  local name value option item kind flavour=pcre REPLY
  # The arguments: their text (unquoted), and their start and end on the command line (-1 for those
  # of an alias)
  local -a values starts ends found reply positions fields
  local -i i k
  _zsh_highlight_command_args '(grep|ggrep|rg|fd|fdfind|ff|bf|perl|p|shuffle|sort|uniq|fr|br|sed|gsed)' \
    "$@" || return
  # Which program it is, by its name, but for grep and sed, by whether it's GNU's (whose regexes
  # these follow), as ggrep and gsed are on macOS (where grep and sed are BSD's), and grep and sed
  # are on Linux. Any other grep or sed isn't coloured.
  local tool=${name:t}
  case $tool in
    (grep|ggrep) _zsh_highlight_regex_is_gnu $name grep && tool=gnu-grep || return ;;
    (sed|gsed) _zsh_highlight_regex_is_gnu $name sed && tool=gnu-sed || return ;;
    (fdfind) tool=fd ;;  # fd's name on Debian and Ubuntu
  esac
  # Find the regexes, as "index offset kind": the regex is in the index'th argument, starting at its
  # offset'th character, and it's a pattern, Perl code (with regexes in), a pattern optionally
  # written `/like this/`, or shuffle's `<new-order>`.
  case $tool in
    (gnu-grep|rg)
      local short
      local -a long
      # The options that take a value, and for rg, its regex engine (pcre for PCRE2, else rust, its
      # default) and whether the regexes are fixed strings (the last of the options that set these
      # wins). For grep, the matchers given (`-P` `-E` `-G` `-F`), as "letter index", of which it
      # rejects a mix, e.g. `-E` with my alias's `-P`.
      if [[ $tool == gnu-grep ]]; then
        short=efmdDABC
        long=(regexp file max-count directories devices before-context after-context
          context label binary-files include
          exclude exclude-from exclude-dir group-separator)
      else
        short=efEmjgdtTABCMr
        long=(regexp file encoding max-count threads glob max-depth type type-not after-context
          before-context context
          max-columns replace pre pre-glob dfa-size-limit engine regex-size-limit iglob
          ignore-file max-filesize
          type-add type-clear color colors context-separator field-context-separator
          field-match-separator hostname-bin
          hyperlink-format path-separator sort sortr generate)
      fi
      local engine=rust
      # given: whether patterns were given by `-e` or `-f`, not positionally
      local -i fixed=0 given=0 ended=0
      local -a positional matchers
      for (( i = 1; i <= $#values; i++ )); do
        value=$values[i]
        if (( ended )) || [[ $value != -?* ]]; then
          positional+=($i)
        elif [[ $value == -- ]]; then
          ended=1
        elif [[ $value == --* ]]; then
          option=${${value#--}%%=*}
          if [[ $tool == gnu-grep ]]; then
            case $option in
              (perl-regexp) matchers+=("P $i") ;;
              (extended-regexp) matchers+=("E $i") ;;
              (basic-regexp) matchers+=("G $i") ;;
              (fixed-strings) matchers+=("F $i") ;;
            esac
          fi
          if [[ $value == *=* ]]; then
            item="$i $(( $#option + 4 ))" value=${value#*=}
          elif (( $long[(Ie)$option] )); then
            (( i++ ))
            item="$i 1" value=$values[i]
          fi
          case $option in
            (regexp) found+=("$item pattern"); given=1 ;;
            (file) given=1 ;;
            (pcre2|auto-hybrid-regex) engine=pcre ;;
            (no-pcre2|no-auto-hybrid-regex) engine=rust ;;
            # auto uses PCRE2 for what needs it.
            (engine) [[ $value == default ]] && engine=rust || engine=pcre ;;
            (fixed-strings) fixed=1 ;;
            (no-fixed-strings) fixed=0 ;;
          esac
        else  # A bundle of short options, e.g. `-iA3`
          for (( k = 2; k <= $#value; k++ )); do
            if [[ $tool == gnu-grep ]]; then
              [[ $value[k] == [PEGF] ]] && matchers+=("$value[k] $i")
            else
              [[ $value[k] == P ]] && engine=pcre
              [[ $value[k] == F ]] && fixed=1
            fi
            [[ $short == *"$value[k]"* ]] || continue
            # The option's value is the rest of the bundle, or else the next argument.
            if (( k < $#value )); then item="$i $(( k + 1 ))"; else (( i++ )); item="$i 1"; fi
            [[ $value[k] == e ]] && found+=("$item pattern")
            [[ $value[k] == [ef] ]] && given=1
            break
          done
        fi
      done
      (( ! given && $#positional )) && found+=("$positional[1] 1 pattern")
      if [[ $tool == gnu-grep ]]; then
        local -a letters=(${(u)matchers%% *})
        # Colour the typed matchers (not those from an alias) as errors.
        if (( $#letters > 1 )); then
          for item in $matchers; do
            i=${item#* }
            (( starts[i] >= 0 )) && _zsh_highlight_add_highlight $starts[i] $ends[i] syntax-error
          done
          found=()
        elif [[ $letters == P ]]; then
          flavour=pcre
        elif [[ $letters == E ]]; then
          flavour=ere
        else  # Basic regexes (the default) or fixed strings
          found=()
        fi
      else
        (( fixed )) && found=() || flavour=$engine
      fi ;;
    (perl)
      # The code comes from `-e` (or `-E`) options, without which the first argument is a script's
      # file. The switches that take a value use the rest of their bundle (or the next argument, for
      # `-e`), as in p below.
      for (( i = 1; i <= $#values; i++ )); do
        value=$values[i]
        [[ $value == -?* ]] || break
        [[ $value == -- ]] && break
        for (( k = 2; k <= $#value; k++ )); do
          case $value[k] in
            ([eE])
              if (( k < $#value )); then found+=("$i $(( k + 1 )) code"); \
                else (( i++ )); found+=("$i 1 code"); fi
              break ;;
            (F) found+=("$i $(( k + 1 )) slashed"); break ;;
            (0) if [[ $value[k+1] == x ]]; then (( k++ )); \
              while [[ $value[k+1] == [[:xdigit:]] ]]; do (( k++ )); done
                else while [[ $value[k+1] == [0-7] ]]; do (( k++ )); done; fi ;;
            (l) while [[ $value[k+1] == [0-7] ]]; do (( k++ )); done ;;
            ([acnpsStTuUvwWX]) ;;
            # Like `-i`, `-M` and `-I`, the rest of the switches take the rest of the bundle.
            (*) break ;;
          esac
        done
      done ;;
    (p)
      (( $+functions[$name] )) || return
      # As p parses them: switches, then the code. A switch that takes a value (like `-R`, `-F`,
      # `-i` or `-M`) uses the rest of its bundle.
      for (( i = 1; i <= $#values; i++ )); do
        value=$values[i]
        [[ $value == -* ]] || break
        [[ $value == -- ]] && { (( i++ )); break }
        for (( k = 2; k <= $#value; k++ )); do
          case $value[k] in
            ([RF]) found+=("$i $(( k + 1 )) slashed"); break ;;
            (0) if [[ $value[k+1] == x ]]; then (( k++ )); \
              while [[ $value[k+1] == [[:xdigit:]] ]]; do (( k++ )); done
                else while [[ $value[k+1] == [0-7] ]]; do (( k++ )); done; fi ;;
            (l) while [[ $value[k+1] == [0-7] ]]; do (( k++ )); done ;;
            ([anpscSTtUuWwX]) ;;
            (*) break ;;
          esac
        done
      done
      found+=("$i 1 code") ;;
    (shuffle|sort|uniq)
      (( $+functions[$name] )) || return
      # As shuffle parses them: options, then the order (which may start with a dash followed by a
      # digit, as no option does), then files. Short options take the rest of their bundle (possibly
      # empty), while long options take either `--name=value` or the next argument.
      local -A long_regex=(
        record-sep R field-sep F start A end Z bounds B
      )
      local -A long_fixed=(
        out-record-sep r out-field-sep f out-start a out-end z out-bounds b
      )
      local -i field_wrapper=0 field_selection=0
      local native_valued= native_long=
      if [[ $tool != shuffle ]]; then
        field_wrapper=1
        long_fixed=()
        if [[ $tool == sort ]]; then
          native_valued=kSTo
          native_long=' key buffer-size temporary-directory output sort batch-size parallel compress-program random-source files0-from field-separator '
        else
          native_valued=fsw
          native_long=' skip-fields skip-chars check-chars '
        fi
      fi
      for (( i = 1; i <= $#values; i++ )); do
        value=$values[i]
        if [[ $value != -* || $value == - || $value == -[0-9]* ]]; then
          (( field_wrapper )) && continue
          break
        fi
        [[ $value == -- ]] && { (( i++ )); break }
        if [[ $value == --* ]]; then
          option=${${value#--}%%=*}
          if [[ $tool == shuffle && $option == (sort|uniq) ]]; then
            if [[ $value == *=* ]]; then
              found+=("$i $(( ${#option} + 4 )) $option-options")
            elif (( i < $#values )); then
              (( i++ )); found+=("$i 1 $option-options")
            fi
            continue
          fi
          if (( field_wrapper )) && [[ $option == fields ]]; then
            field_selection=1
            if [[ $value == *=* ]]; then
              found+=("$i 10 order")
            elif (( i < $#values )); then
              (( i++ )); found+=("$i 1 order")
            fi
            continue
          fi
          kind=
          [[ -n $long_regex[$option] ]] && kind=slashed
          [[ -n $long_fixed[$option] ]] && kind=fixed
          if [[ -n $kind ]]; then
            if [[ $value == *=* ]]; then
              found+=("$i $(( ${#option} + 4 )) $kind")
            elif (( i < $#values )); then
              (( i++ )); found+=("$i 1 $kind")
            fi
          elif (( field_wrapper )) && [[ $value != *=* && $native_long == *" $option "* ]]; then
            (( i++ ))
          fi
          continue
        fi
        for (( k = 2; k <= $#value; k++ )); do
          if (( field_wrapper )) && [[ $native_valued == *$value[k]* ]]; then
            (( k == $#value )) && (( i++ ))
            break
          fi
          case $value[k] in
            ([RrFfAaZzBb])
              if (( field_wrapper )) && [[ $value[k] == [rfazb] ]]; then
                continue
              fi
              kind=slashed
              [[ $value[k] == [rfazb] ]] && kind=fixed
              if (( k < $#value )); then found+=("$i $(( k + 1 )) $kind")
              fi
              break ;;
            ([tpxe]) ;;
            (*) (( field_wrapper )) || break ;;
          esac
        done
      done
      if (( field_wrapper )); then
        (( field_selection )) || found=()
      else
        (( i <= $#values )) && found+=("$i 1 order")
      fi ;;
    # `fr <separator> <code>`, and br alike (the code is the shell's)
    (fr|br) (( $+functions[$name] )) && found=("1 1 slashed") ;;
    (fd|ff|bf)
      # ff and bf pass all their arguments but the last (the code to run) to fd.
      local -i last=$#values glob=0 fixed=0 ended=0
      if [[ $name == (ff|bf) ]]; then
        (( $+functions[$name] )) || return
        (( last-- ))
      fi
      local short=dEtecSojC
      local -a positional long=(and max-depth min-depth exact-depth exclude type extension
        size changed-within
        changed-before newer older change-newer-than change-older-than owner format
        batch-size ignore-file color
        ignore-contain threads max-results base-directory path-separator search-path)
      for (( i = 1; i <= last; i++ )); do
        value=$values[i]
        if (( ended )) || [[ $value != -?* ]]; then
          positional+=($i)
        elif [[ $value == -- ]]; then
          ended=1
        elif [[ $value == --* ]]; then
          option=${${value#--}%%=*}
          if [[ $value == *=* ]]; then
            item="$i $(( $#option + 4 ))"
          elif (( $long[(Ie)$option] )); then
            (( i++ ))
            item="$i 1"
          fi
          case $option in
            (and) found+=("$item pattern") ;;  # Another pattern, which files must match too
            (glob) glob=1 ;;
            (regex) glob=0 ;;
            (fixed-strings) fixed=1 ;;
            (exec|exec-batch) _zsh_highlight_regex_skip_command ;;
          esac
        else  # A bundle of short options, e.g. `-HId2`
          for (( k = 2; k <= $#value; k++ )); do
            case $value[k] in
              (g) glob=1 ;;
              (F) fixed=1 ;;
              ([xX]) _zsh_highlight_regex_skip_command; break ;;
            esac
            [[ $short == *"$value[k]"* ]] || continue
            # The option's value is the rest of the bundle, or else the next argument.
            (( k < $#value )) || (( i++ ))
            break
          done
        fi
      done
      # The second is the directory to search.
      (( $#positional )) && found+=("$positional[1] 1 pattern")
      (( glob || fixed )) && found=()
      flavour=rust ;;
    (gnu-sed)
      # The script comes from `-e` options, without which it's the first argument. Only extended
      # regexes (`-E` or `-r`, which my alias for sed adds) are coloured, as the basic ones' differ
      # (e.g. `\(` is a group, `(` a bracket).
      local -i extended=0 given=0 ended=0
      local -a positional long=(expression file line-length)
      for (( i = 1; i <= $#values; i++ )); do
        value=$values[i]
        if (( ended )) || [[ $value != -?* ]]; then
          positional+=($i)
        elif [[ $value == -- ]]; then
          ended=1
        elif [[ $value == --* ]]; then
          option=${${value#--}%%=*}
          if [[ $value == *=* ]]; then
            item="$i $(( $#option + 4 ))"
          elif (( $long[(Ie)$option] )); then
            (( i++ ))
            item="$i 1"
          fi
          case $option in
            (expression) found+=("$item sed"); given=1 ;;
            (file) given=1 ;;
            (regexp-extended) extended=1 ;;
          esac
        else  # A bundle of short options, e.g. `-nE`
          for (( k = 2; k <= $#value; k++ )); do
            case $value[k] in
              ([Er]) extended=1 ;;
              (i) break ;;  # `-i` takes the rest of the bundle as its backup suffix.
              ([efl])
                if (( k < $#value )); then item="$i $(( k + 1 ))"; else (( i++ )); item="$i 1"; fi
                [[ $value[k] == e ]] && found+=("$item sed")
                [[ $value[k] == [ef] ]] && given=1
                break ;;
            esac
          done
        fi
      done
      (( ! given && $#positional )) && found+=("$positional[1] 1 sed")
      (( extended )) || found=() ;;
  esac
  for item in $found; do
    fields=(${(s: :)item})
    i=$fields[1] k=$fields[2] kind=$fields[3]
    (( i <= $#values && starts[i] >= 0 )) || continue
    _zsh_highlight_regex_unquote $starts[i] $ends[i] || continue
    value=${REPLY[k,-1]} positions=("${(@)reply[k,-1]}")
    (( $#value )) || continue
    _zsh_highlight_regex_depth $positions[1]
    case $kind in
      (pattern) _zsh_highlight_regex_pattern $flavour $REPLY "$value" $positions ;;
      (code) _zsh_highlight_regex_code $REPLY "$value" $positions ;;
      (sed) _zsh_highlight_regex_sed $REPLY "$value" $positions ;;
      (order) _zsh_highlight_regex_order "$value" $positions ;;
      (sort-options|uniq-options) _zsh_highlight_shuffle_options ${kind%-options} "$value" $positions ;;
      (fixed)
        local s=$value
        local -a pos=("${positions[@]}")
        _zsh_highlight_output_escapes echo ;;  # Zsh printf %b uses echo's escape rules.
      (slashed)
        if [[ $value == /?*/ ]]; then
          _zsh_highlight_add_highlight $(( positions[1] - 1 )) $positions[1] perl-delimiter
          _zsh_highlight_add_highlight $(( positions[-1] - 1 )) $positions[-1] perl-delimiter
          value=$value[2,-2] positions=("${(@)positions[2,-2]}")
        fi
        _zsh_highlight_regex_pattern pcre $REPLY "$value" $positions ;;
    esac
  done
}

# Nested shuffle options use Python shlex.split's quoting rules, without shell expansion. Keep
# each character's original buffer position through this second quoting layer, then reuse the
# ordinary field-order highlighter. Incomplete quotes are tolerated while the user is typing.
_zsh_highlight_shuffle_options() {
  emulate -L zsh
  local tool=$1 text=$2 word= quote= char value option short long
  local -a source_positions=("${@:3}") words maps word_positions=() positions
  local -i i active=0 k offset
  for (( i = 1; i <= $#text; i++ )); do
    char=$text[i]
    if [[ $quote == "'" ]]; then
      if [[ $char == "'" ]]; then quote=; continue; fi
    elif [[ $quote == '"' ]]; then
      case $char in
        ('"') quote=; continue ;;
        ('\') [[ $text[i+1] == [\"\\] ]] && (( i++ )) ;;
      esac
    else
      case $char in
        ($' '|$'\t'|$'\r'|$'\n')
          if (( active )); then
            words+=("$word") maps+=("${(j: :)word_positions}")
            word= word_positions=() active=0
          fi
          continue ;;
        ([\'\"]) quote=$char; active=1; continue ;;
        ('\') (( ++i <= $#text )) || break ;;
      esac
    fi
    active=1 word+=$text[i] word_positions+=($source_positions[i])
  done
  if (( active )); then
    words+=("$word") maps+=("${(j: :)word_positions}")
  fi
  # Skip operands of other options, so an operand literally named --fields=0 is left alone.
  if [[ $tool == sort ]]; then
    short=kSTo
    long=' key buffer-size temporary-directory output sort batch-size parallel compress-program random-source files0-from field-separator '
  else
    short=fsw
    long=' skip-fields skip-chars check-chars '
  fi
  for (( i = 1; i <= $#words; i++ )); do
    value=$words[i]
    [[ $value == -- ]] && break
    if [[ $value == --fields || $value == --fields=* ]]; then
      offset=10
      if [[ $value == --fields ]]; then
        (( ++i <= $#words )) || break
        offset=1
      fi
      value=$words[i] positions=(${=maps[i]})
      value=${value[offset,-1]} positions=("${(@)positions[offset,-1]}")
      (( $#value )) && _zsh_highlight_regex_order "$value" $positions
    elif [[ $value == --* ]]; then
      option=${value#--}
      [[ $value != *=* && $long == *" $option "* ]] && (( i++ ))
    elif [[ $value == -?* ]]; then
      for (( k = 2; k <= $#value; k++ )); do
        [[ $tool == uniq && $value[k] == D ]] && break
        # Shuffle-style short input options consume their bundle's rest, even when empty.
        [[ $value[k] == [RFAZB] ]] && break
        if [[ $short == *$value[k]* ]]; then
          (( k == $#value )) && (( i++ ))
          break
        fi
      done
    fi
  done
}

# Skips the command that fd's `-x` or `-X` runs, up to the `;` that ends it (or the end), in the
# arguments of _zsh_highlight_regex_command (in its variables).
_zsh_highlight_regex_skip_command() {
  while (( i < last )) && [[ $values[i+1] != ';' ]]; do (( i++ )); done
  (( i++ ))
}

# Succeeds if the command `$1` (a name, or a path) is GNU's `$2` (e.g. GNU grep, as ggrep is on
# macOS and grep is on Linux), going by its `--version`. That's run once per command (and the
# results passed to my ctrl+r's highlighting, see .zsh/highlighting/context.zsh), and only for the
# one found in `$PATH` (so for a path, only if it's to that same file), so that typing the path to
# some other program called e.g. grep never runs it.
typeset -gA _zsh_highlight_regex_gnu  # Command's file -> 0 if it's GNU's, else 1
_zsh_highlight_regex_is_gnu() {
  emulate -L zsh
  local file=$commands[${1:t}]
  [[ -n $file ]] || return 1
  [[ $1 != */* || ${1:A} == ${file:A} ]] || return 1
  if (( ! $+_zsh_highlight_regex_gnu[$file] )); then
    # E.g. "grep (GNU grep) 3.12", whereas macOS's says "grep (BSD grep, GNU compatible)
    # 2.6.0-FreeBSD".
    [[ ${${(f)"$($file --version 2>/dev/null </dev/null)"}[1]} == *"(GNU $2)"* ]]
    _zsh_highlight_regex_gnu[$file]=$?
  fi
  (( _zsh_highlight_regex_gnu[$file] == 0 ))
}

# Puts the text that the word at `$BUFFER[$1+1,$2]` passes to its command (i.e. without its quotes
# and backslashes) in `$REPLY`, and the position on the command line of each of its characters in
# `$reply`. Fails if it's not passed as is (e.g. it has a `$var`, `$'...'` or glob), as then the
# positions don't match up. An unclosed quote (e.g. while still typing) counts as closed at the end
# of the word.
_zsh_highlight_regex_unquote() {
  emulate -L zsh
  local quote= char
  local -i i
  REPLY= reply=()
  for (( i = $1 + 1; i <= $2; i++ )); do
    char=$BUFFER[i]
    if [[ $quote == "'" ]]; then
      [[ $char == "'" ]] && { quote=; continue }
    elif [[ $quote == '"' ]]; then
      case $char in
        ('"') quote=; continue ;;
        ('\') [[ $BUFFER[i+1] == [\$\`\"\\] ]] && (( i++ )) ;;  # Otherwise the `\` is kept.
        ([\$\`!]) return 1 ;;
      esac
    else
      case $char in
        ([\'\"]) quote=$char; continue ;;
        ('\') (( ++i <= $2 )) || break ;;
        ([[:alnum:]_.,:/+%@-]) ;;
        ('=') (( i > $1 + 1 )) || return 1 ;;  # At the start, it's an `=command` expansion.
        ('^') [[ $zsyh_user_options[extendedglob] == off ]] || return 1 ;;
        (*) return 1 ;;
      esac
    fi
    REPLY+=$BUFFER[i] reply+=($i)
  done
  return 0
}

# Puts in `$REPLY` how many of the brackets that the rainbow highlighter coloured are open at
# position `$1` of the command line.
_zsh_highlight_regex_depth() {
  emulate -L zsh
  local entry
  local -a fields
  REPLY=0
  for entry in $_zsh_highlight__highlighter_rainbow_cache; do  # Entries are "start end style ...".
    fields=(${(s: :)entry})
    (( fields[2] < $1 )) || continue
    case $BUFFER[fields[2]] in
      ([\(\[\{]) (( REPLY++ )) ;;
      ([\)\]\}]) [[ ${fields[3]%,} == $ZSH_HIGHLIGHT_STYLES[bracket-unexpected] ]] \
        || (( REPLY-- )) ;;
    esac
  done
}

# Usage: `_zsh_highlight_regex_pattern <flavour> <depth> <regex> <position>...`
#
# Colours a Perl-style regex, whose characters are at the given positions on the command line. Its
# brackets carry on from the depth given. The flavour is pcre (PCRE2's, as in grep and rg), perl
# (the same, but in Perl code, so a `$` or `@` followed by a name is a variable), rust (Rust's regex
# crate's, as in fd), which lacks lookarounds, backreferences and some escapes and groups (coloured
# as errors), but has classes in classes, e.g. `[a-z&&[^aeiou]]`, ere (GNU's extended regexes, as in
# grep `-E`), which only has the escapes `\w` `\W` `\s` `\S` `\b` `\B` `\<` `\>` and `\1` etc
# (others, like `\d`, match the letter instead, with a warning), no `(?...)` groups or lazy
# quantifiers (`a*?` is `(a*)?`), and in a `[...]`, a `\` is literal, or sed (the same, as in sed
# `-E`, but with sed's own escapes too, e.g. `\n` `\t` `\x41`, which also work in a `[...]`, while
# other escapes silently match the letter).
_zsh_highlight_regex_pattern() {
  emulate -L zsh -o extended_glob
  local s=$3 close style
  local -a pos=("${@:4}") groups match mbegin mend  # groups: the positions of the `(`s still open
  # class: how many `[`s are open (only ever 1 but in rust), and first: where the innermost one's
  # contents start
  local -i depth=$2 i j n=$#3 class=0 first quoted=0 rust=0 gnu=0 sed=0 interpolate=0
  [[ $1 == rust ]] && rust=1
  [[ $1 == (ere|sed) ]] && gnu=1
  [[ $1 == sed ]] && sed=1
  [[ $1 == perl ]] && interpolate=1
  for (( i = 1; i <= n; i = j + 1 )); do
    j=i
    if (( quoted )); then  # In `\Q...\E`, where everything is literal
      [[ $s[i,i+1] == '\E' ]] && { quoted=0 j=i+1; _zsh_highlight_regex_add $i $j regex-escape }
      continue
    fi
    # An escape: `\[` `\d` `\x41` `\x{263A}` `\p{L}` `\k<name>` `\g-1` `\12` etc
    if [[ $s[i] == '\' ]]; then
      if (( gnu && class )) &&
         { (( ! sed )) || [[ $s[i+1] != [ntfvarc] \
           && $s[i+1,i+2] != (d[0-9]|o[0-7]|x[[:xdigit:]]) ]] }; then
        continue  # A literal `\`
      fi
      (( j++ ))
      case $s[j] in
        ([xopPNgkb])
          # Including rust's `\b{start}` etc
          if [[ $s[j+1] == '{' && ( $s[j] != b || rust -eq 1 ) ]]; then
            (( j += 2 )); while (( j < n )) && [[ $s[j] != '}' ]]; do (( j++ )); done
          elif [[ $s[j] == [gk] && $s[j+1] == [\<\'] ]]; then
            close=${s[j+1]/\</>}
            (( j += 2 )); while (( j < n )) && [[ $s[j] != "$close" ]]; do (( j++ )); done
          elif [[ $s[j] == x ]]; then
            while (( j < i + 3 )) && [[ $s[j+1] == [[:xdigit:]] ]]; do (( j++ )); done
          elif [[ $s[j] == g ]]; then
            [[ $s[j+1] == - ]] && (( j++ )); while [[ $s[j+1] == [0-9] ]]; do (( j++ )); done
          elif [[ $s[j] == [pP] ]]; then
            (( j++ ))
          elif (( sed )) && [[ $s[j] == o ]]; then  # sed's `\o101`
            while (( j < i + 4 )) && [[ $s[j+1] == [0-7] ]]; do (( j++ )); done
          fi ;;
        # sed's `\d097`
        (d) (( sed )) && while (( j < i + 4 )) && [[ $s[j+1] == [0-9] ]]; do (( j++ )); done ;;
        (c) (( j++ )) ;;
        ([0-9]) while [[ $s[j+1] == [0-9] ]]; do (( j++ )); done ;;
        (Q) (( rust || gnu )) || quoted=1 ;;
      esac
      (( j > n )) && j=n
      style=regex-escape
      # Only these letters (and digits) can be escaped, while any other character can (e.g. `\(` is
      # just `(`). PCRE's `\l` `\L` `\u` `\U` `\F` are errors, but in Perl, they're string escapes
      # that change the case of what follows.
      if (( rust )); then
        [[ $s[i+1] == [[:alnum:]] && $s[i+1] != [dDwWsSbBAzxpPtnrfva] ]] && style=syntax-error
      elif (( sed )); then
        [[ $s[i+1] == [[:alnum:]] ]] && ! [[ $s[i+1] == [wWsSbBntfvarc1-9] ]] &&
          ! { [[ $s[i+1] == [dox] ]] && (( j > i + 1 )) } && style=syntax-error
      elif (( gnu )); then
        [[ $s[i+1] == [[:alnum:]] && $s[i+1] != [wWsSbB1-9] ]] && style=syntax-error
      else
        [[ $s[i+1] == [iIjJmMOqTyY] || $s[i+1] == o && $s[i+2] != '{' ]] && style=syntax-error
        (( ! interpolate )) && [[ $s[i+1] == [lLuUF] ]] && style=syntax-error
      fi
      if [[ $style == regex-escape && $s[i+1] != [[:alnum:]] ]] && (( j == i + 1 )) &&
         ! { (( gnu )) && [[ $s[i+1] == [\<\>\`\'] ]]; }; then
        # An escaped metacharacter is literal, so only its backslash is an escape.
        _zsh_highlight_regex_add $i $i $style
      else
        _zsh_highlight_regex_add $i $j $style
      fi
    elif (( class )); then  # In a `[...]`
      if [[ $s[i] == ']' ]] && (( i > first )); then  # A `]` first in the class is literal.
        _zsh_highlight_regex_add $i $i bracket-depth-$(( (depth + $#groups + class - 1) % 6 + 1 ))
        (( class-- ))
      elif [[ $s[i,-1] == (#b)(\[:\^#[[:alpha:]]##:\])* ]]; then  # E.g. `[:alpha:]`
        (( j += $#match[1] - 1 ))
        _zsh_highlight_regex_add $i $j regex-escape
      elif (( rust )) && [[ $s[i] == '[' ]]; then  # A class in the class
        _zsh_highlight_regex_class
      # Intersection, difference, symmetric difference
      elif (( rust )) && [[ $s[i,i+1] == ('&&'|'--'|'~~') ]]; then
        (( j++ ))
        _zsh_highlight_regex_add $i $j regex-operator
      elif [[ $s[i] == - ]] && (( i > first )) && [[ $s[i+1] != ']' ]]; then  # A range
        _zsh_highlight_regex_add $i $i regex-operator
      fi
    else
      case $s[i] in
        ('[') _zsh_highlight_regex_class ;;
        ('(')
          if [[ $s[i,i+2] == '(?#' ]]; then  # A comment, up to the next `)`
            while (( j < n )) && [[ $s[j] != ')' ]]; do (( j++ )); done
            (( rust || gnu )) && style=syntax-error || style=comment
            _zsh_highlight_regex_add $i $j $style
            continue
          fi
          groups+=($i)
          _zsh_highlight_regex_add $i $i bracket-depth-$(( (depth + $#groups - 1) % 6 + 1 ))
          # What kind of group it is: `?:` `?=` `?!` `?>` `?|` `?<=` `?<!` `?<name>` `?'name'`
          # `?P<name>`, flags like `?i` or `?i-x:`, a recursion like `?R` `?1` `?&name` `?P>name`
          # (all up to the `)`), or a verb like `*SKIP`
          if [[ $s[i+1] == '?' ]]; then
            j=i+1
            case $s[i+2] in
              ([:=!\>\|]) j=i+2 ;;
              ('<') if [[ $s[i+3] == [=!] ]]; then j=i+3
                    else while (( j < n )) && [[ $s[j] != '>' ]]; do (( j++ )); done; fi ;;
              ("'") (( j++ )); \
                while (( j < n )) && [[ $s[j+1] != "'" ]]; do (( j++ )); done; (( j++ )) ;;
              (P) if [[ $s[i+3] == '<' ]]; then \
                while (( j < n )) && [[ $s[j] != '>' ]]; do (( j++ )); done
                  else while (( j < n )) && [[ $s[j+1] != ')' ]]; do (( j++ )); done; fi ;;
              (*) while [[ $s[j+1] == [[:alnum:]_^\&+-] ]]; do (( j++ )); done; \
                [[ $s[j+1] == : ]] && (( j++ )) ;;
            esac
            style=regex-group
            # Keep lookaround prefixes the colour of their opening bracket: Ghostty shapes each
            # colour separately, and the font needs the whole `(?<=` (including `(`) to suppress the
            # `<=` ligature.
            [[ $s[i+1,j] == ('?='|'?!'|'?<='|'?<!') ]] &&
              style=bracket-depth-$(( (depth + $#groups - 1) % 6 + 1 ))
            # Rust only has these: `?:` `?<name>` `?P<name>` and flags (`R` being one, not a
            # recursion).
            (( rust )) && [[ $s[i+1,j] != ('?:'|'?<'[^=!]*|'?P<'*|'?'[imsxRU-]##(|:)) ]] \
              && style=syntax-error
            (( gnu )) && style=syntax-error  # GNU's have none.
            _zsh_highlight_regex_add $(( i + 1 )) $j $style
          elif [[ $s[i+1] == '*' && $s[i+2] == [[:upper:]] ]]; then
            (( j++ )); while (( j < n )) && [[ $s[j+1] != ')' ]]; do (( j++ )); done
            (( rust || gnu )) && style=syntax-error || style=regex-group
            _zsh_highlight_regex_add $(( i + 1 )) $j $style
          fi ;;
        (')')
          if (( $#groups )); then
            _zsh_highlight_regex_add $i $i bracket-depth-$(( (depth + $#groups - 1) % 6 + 1 ))
            groups[-1]=()
          else
            _zsh_highlight_regex_add $i $i bracket-unexpected
          fi ;;
        ([\$@])
          if (( interpolate )) && [[ $s[i+1] == [[:alnum:]_:{] ]] \
            && [[ $s[i] == '$' || $s[i+1] != [0-9] ]]; then
            if [[ $s[i+1] == '{' ]]; then
              while (( j < n )) && [[ $s[j] != '}' ]]; do (( j++ )); done
            else
              while [[ $s[j+1] == [[:alnum:]_:] ]]; do (( j++ )); done
            fi
            _zsh_highlight_regex_add $i $j perl-variable
          elif [[ $s[i] == '$' ]]; then
            _zsh_highlight_regex_add $i $i regex-operator
          fi ;;
        ([\|^]) _zsh_highlight_regex_add $i $i regex-operator ;;
        (.) _zsh_highlight_regex_add $i $i regex-escape ;;
        # A quantifier (as is a `{` before e.g. `2}` `2,}` `2,3}` `,3}`), lazy or possessive or not
        ([*+?{])
          style=regex-operator
          if [[ $s[i] == '{' ]]; then
            [[ $s[i,-1] == (#b)(\{[0-9]#(,[0-9]#|)\})* && $match[1] == *[0-9]* ]] || continue
            (( j += $#match[1] - 1 ))
            (( rust )) && [[ $match[1] == '{,'* ]] && style=syntax-error  # Rust needs the minimum.
          fi
          _zsh_highlight_regex_add $i $j $style
          if [[ $s[j+1] == [?+] ]]; then  # Lazy or possessive, which GNU's don't have
            (( j++ ))
            (( gnu )) && style=syntax-error
            _zsh_highlight_regex_add $j $j $style
          fi ;;
      esac
    fi
  done
}

# Colours the `[` at `$s[i]` that starts a class, and its `^` if it has one, for
# _zsh_highlight_regex_pattern (in its variables).
_zsh_highlight_regex_class() {
  (( class++ ))
  _zsh_highlight_regex_add $i $i bracket-depth-$(( (depth + $#groups + class - 1) % 6 + 1 ))
  first=i+1
  [[ $s[i+1] == '^' ]] && \
    { _zsh_highlight_regex_add $first $first regex-operator; (( first++, j++ )) }
}

# Usage: `_zsh_highlight_regex_code <depth> <code> <position>...`
#
# Colour some Perl code, whose characters are at the given positions on the command line: its
# keywords, functions, variables, strings, numbers, operators, comments and brackets (carrying on
# from the depth given), and its regexes, in `/.../` (where a value is expected, else it's a
# division), `m/.../`, `s/.../.../` and `qr/.../` (with any delimiters). It's a simple tokenizer
# rather than a parser (only perl can parse Perl), so e.g. heredocs and POD aren't recognised, which
# one-liners rarely have.
_zsh_highlight_regex_code() {
  emulate -L zsh -o extended_glob
  local s=$2 word previous style  # previous: the last token, if it was a word
  # brackets: the brackets still open; hashkeys: which are subscripts
  local -a pos=("${@:3}") brackets hashkeys
  # regex: whether a `/` here would start a regex
  local -i depth=$1 i j k n=$#2 regex=1 parts quoted interpolate
  # Whether a following `{` would be a hash subscript, rather than a block
  local -i subscript=0 after_subscript
  # Colour the code as text, rather than as the shell string it's in, a stretch at a time (as e.g. a
  # `'\''` in it keeps the shell's colours).
  for (( i = 1; i <= n; i = j + 1 )); do
    for (( j = i; j < n && pos[j+1] == pos[j] + 1; j++ )); do :; done
    _zsh_highlight_regex_add $i $j perl-default
  done
  for (( i = 1; i <= n; i++ )); do
    [[ $s[i] == [[:space:]] ]] && continue
    after_subscript=subscript subscript=0
    word=
    case $s[i] in
      ('#')
        for (( j = i; j < n; j++ )); do [[ $s[j+1] == $'\n' ]] && break; done
        _zsh_highlight_regex_add $i $j perl-comment
        i=j ;;
      ([\'\"\`])
        for (( j = i + 1; j <= n; j++ )); do
          [[ $s[j] == '\' ]] && { (( j++ )); continue }
          [[ $s[j] == "$s[i]" ]] && break
        done
        _zsh_highlight_regex_add $i $(( j > n ? n : j )) perl-string
        [[ $s[i] == "'" ]] && interpolate=0 || interpolate=1
        _zsh_highlight_regex_string $(( i + 1 )) $(( j - 1 )) $interpolate "$s[i]"
        i=j regex=0 ;;
      ([\$@%])  # A variable, e.g. `$x` `@x` `%x` `$#x` `${x}` `$1` `$/`, or else `%` as modulus
        if [[ $s[i] == % ]] && { (( ! regex )) || [[ $s[i+1] != [[:alpha:]_{^] ]] }; then
          _zsh_highlight_regex_add $i $i perl-operator
          regex=1
          continue
        fi
        j=i
        [[ $s[j,j+1] == '$#' ]] && (( j++ ))
        case $s[j+1] in
          ('{') while (( j < n )) && [[ $s[j] != '}' ]]; do (( j++ )); done ;;
          ([[:alpha:]_:]) while [[ $s[j+1] == [[:alnum:]_:] ]]; do (( j++ )); done ;;
          ([0-9]) while [[ $s[j+1] == [0-9] ]]; do (( j++ )); done ;;
          ('^') (( j += 2 )) ;;
          ([^[:space:]]) [[ $s[i] == '$' ]] && (( j++ )) ;;
        esac
        (( j > n )) && j=n
        _zsh_highlight_regex_add $i $j perl-variable
        i=j regex=0 subscript=1 ;;
      ([0-9])  # E.g. `42` `1.5` `1_000` `0x1f` `1e3`, but not the `..` of `1..9`
        for (( j = i; j < n; j++ )); do
          [[ $s[j+1] == [[:alnum:]_] || $s[j+1] == . && $s[j+2] == [0-9] ]] || break
        done
        _zsh_highlight_regex_add $i $j perl-number
        i=j regex=0 ;;
      ([[:alpha:]_])  # A word, including a module's, e.g. `List::Util`
        j=i
        while [[ $s[j+1] == [[:alnum:]_] || $s[j+1,j+2] == '::' ]]; do
          [[ $s[j+1] == : ]] && (( j += 2 )) || (( j++ ))
        done
        word=$s[i,j]
        # A quote-like operator, unless it's a method (`->s`) or a hash key (`{s}` or `s => 1`). Its
        # delimiter follows straight after, or after spaces if it's a bracket.
        k=j+1 quoted=0
        while [[ $s[k] == [[:space:]] ]]; do (( k++ )); done
        if [[ $word == (m|qr|s|tr|y|q|qq|qw|qx) && $s[i-2,i-1] != '->' ]]; then
          [[ $s[k] == [\(\[\{\<] ]] && quoted=1
          (( k == j + 1 )) && [[ $s[k] == [^[:alnum:][:space:]_=\;\)\]\}\>] ]] && quoted=1
        fi
        if (( quoted )); then
          _zsh_highlight_regex_add $i $j perl-quote-operator
          parts=1
          [[ $word == (s|tr|y) ]] && parts=2
          _zsh_highlight_regex_quoted $k $word $parts
          i=$REPLY regex=0 word=
          continue
        fi
        style=
        if [[ $s[k,k+1] == '=>' || $s[i-1] == '{' && $s[k] == '}' && $hashkeys[-1] == 1 ]]; then
          :  # A hash key
        elif [[ $previous == (use|no|require|package) ]]; then
          style=perl-module
        elif [[ $previous == sub || $s[i-2,i-1] == '->' ]]; then  # A sub's name, or a method
          style=perl-function
        elif (( $_zsh_highlight_perl_keywords[(Ie)$word] )); then
          style=perl-keyword
        elif (( $_zsh_highlight_perl_word_operators[(Ie)$word] )); then
          style=perl-operator
        elif (( $_zsh_highlight_perl_functions[(Ie)$word] )) || [[ $s[k] == '(' ]]; then
          style=perl-function
        elif [[ $word == *::* ]]; then
          style=perl-module
        fi
        [[ -n $style ]] && _zsh_highlight_regex_add $i $j $style
        # After a keyword, an operator or some functions, a value is expected, so e.g. a `/` starts
        # a regex and a `%` starts a hash.
        [[ $style == (perl-keyword|perl-operator) ]] || \
          (( $_zsh_highlight_perl_before_value[(Ie)$word] )) &&
          regex=1 || regex=0
        i=j ;;
      ('/')
        if (( regex )); then
          _zsh_highlight_regex_quoted $i m 1
          i=$REPLY regex=0
        else  # A division, or `//` (defined-or) or `/=`
          j=i
          [[ $s[j+1] == / ]] && (( j++ ))
          [[ $s[j+1] == = ]] && (( j++ ))
          _zsh_highlight_regex_add $i $j perl-operator
          i=j regex=1
        fi ;;
      ([\(\[\{])
        brackets+=($s[i])
        if [[ $s[i] == '{' ]] && (( after_subscript )); then
          hashkeys+=(1)
        else
          hashkeys+=(0)
        fi
        _zsh_highlight_regex_add $i $i bracket-depth-$(( (depth + $#brackets - 1) % 6 + 1 ))
        regex=1 ;;
      ([\)\]\}])
        if (( $#brackets )) && [[ $brackets[-1]$s[i] == ('()'|'[]'|'{}') ]]; then
          _zsh_highlight_regex_add $i $i bracket-depth-$(( (depth + $#brackets - 1) % 6 + 1 ))
          brackets[-1]=()
          hashkeys[-1]=()
        else
          _zsh_highlight_regex_add $i $i bracket-unexpected
        fi
        regex=0
        [[ $s[i] == (']'|'}') ]] && subscript=1 ;;
      ([\;,]) _zsh_highlight_regex_add $i $i perl-punctuation; regex=1 ;;
      (*)
        _zsh_highlight_regex_add $i $i perl-operator; regex=1
        [[ $s[i-1,i] == '->' ]] && subscript=1 ;;
    esac
    previous=$word
  done
}

typeset -ga _zsh_highlight_perl_keywords=(my our local state if elsif else unless while until
  for foreach do last next
  redo goto return sub package use no require BEGIN END)
typeset -ga _zsh_highlight_perl_word_operators=(and or not xor eq ne lt gt le ge cmp x isa)
typeset -ga _zsh_highlight_perl_functions=(print printf say split join push pop shift unshift splice
  grep map sort
  reverse keys values each delete exists defined undef length substr index rindex sprintf lc uc
  lcfirst ucfirst fc chomp
  chop chr ord abs int sqrt sin cos atan2 exp log hex oct rand srand exit die warn eval open
  close binmode
  eof readline
  time localtime gmtime sleep system exec wantarray ref bless scalar wait waitpid unlink rename
  mkdir rmdir chdir
  opendir readdir closedir stat lstat pack unpack quotemeta glob select seek tell read sysread
  syswrite getc fileno
  utime chmod chown kill fork pipe caller lock)
# The functions after which a value is expected (as after the keywords and word operators above)
typeset -ga _zsh_highlight_perl_before_value=(split grep map join print say push unshift die warn)

# Usage: `_zsh_highlight_regex_quoted <start> <operator> <parts>`
#
# Colours a quote-like operator (`m` `qr` `s` `q` `tr` and the like, or a `/.../`) in the code of
# _zsh_highlight_regex_code (in its variables): its delimiters (the first at start), its contents,
# which are 1 or 2 parts (e.g. the pattern and the replacement of `s`), and its flags. Puts the
# position of its last character in `$REPLY`.
_zsh_highlight_regex_quoted() {
  emulate -L zsh -o extended_glob
  local open close kind flavour
  local -i k=$1 j part nesting flags replacement_start=0 replacement_end=0
  for (( part = 1; part <= $3; part++ )); do
    # The second part has its own delimiters if the first's were brackets (e.g. `s{...}{...}`, with
    # spaces allowed between), else shares the first's closing one (e.g. `s/.../.../`).
    if (( part == 2 )); then
      (( j > n )) && break  # The first part is unclosed.
      if [[ $open == "$close" ]]; then
        k=j
      else
        for (( k = j + 1; k < n; k++ )); do [[ $s[k] == [[:space:]] ]] || break; done
      fi
    fi
    open=$s[k] close=$s[k]
    case $open in
      ('(') close=')' ;;
      ('[') close=']' ;;
      ('{') close='}' ;;
      ('<') close='>' ;;
    esac
    nesting=0
    for (( j = k + 1; j <= n; j++ )); do
      if [[ $s[j] == '\' ]]; then
        (( j++ ))
      elif [[ $s[j] == "$close" ]]; then
        (( nesting-- == 0 )) && break
      elif [[ $s[j] == "$open" ]]; then
        (( nesting++ ))
      fi
    done
    if [[ $2 == s ]] && (( part == 2 )); then
      replacement_start=k+1 replacement_end=j-1
    fi
    # What the part is: a regex (the first of `m`, `qr` and `s`), a string that variables are
    # interpolated into (`qq`, `qx` and the second of `s`), or a plain string. A `'` delimiter stops
    # variables being interpolated, as in a string.
    case $2 in
      (m|qr) kind=regex ;;
      (s) (( part == 1 )) && kind=regex || kind=interpolated ;;
      (qq|qx) kind=interpolated ;;
      (*) kind=plain ;;
    esac
    [[ $open == "'" ]] && interpolate=0 || interpolate=1
    [[ $kind == interpolated ]] && (( ! interpolate )) && kind=plain
    (( j > k + 1 )) && _zsh_highlight_regex_add $(( k + 1 )) $(( j - 1 )) perl-string
    case $kind in
      (regex)
        (( interpolate )) && flavour=perl || flavour=pcre
        _zsh_highlight_regex_pattern $flavour $(( depth + $#brackets )) "$s[k+1,j-1]" \
          "${(@)pos[k+1,j-1]}" ;;
      (interpolated) _zsh_highlight_regex_string $(( k + 1 )) $(( j - 1 )) 1 "$close" ;;
      (plain) _zsh_highlight_regex_string $(( k + 1 )) $(( j - 1 )) 0 "$close" ;;
    esac
    [[ $part == 1 || $open != "$close" ]] && _zsh_highlight_regex_add $k $k perl-delimiter
    (( j <= n )) && _zsh_highlight_regex_add $j $j perl-delimiter
  done
  (( j > n )) && j=n
  flags=j+1
  while [[ $s[j+1] == [[:alpha:]] ]]; do (( j++ )); done  # E.g. `g` `i` `x`
  (( j >= flags )) && _zsh_highlight_regex_add $flags $j perl-quote-operator
  # With /e the replacement is Perl code, so recolour it after reading the flags. This also handles
  # substitutions nested inside it, whose replacements can themselves have /e.
  if [[ $2 == s && $s[flags,j] == *e* ]] && (( replacement_start <= replacement_end )); then
    _zsh_highlight_regex_code $(( depth + $#brackets )) "$s[replacement_start,replacement_end]" \
      "${(@)pos[replacement_start,replacement_end]}"
  fi
  REPLY=$j
}

# Usage: `_zsh_highlight_regex_string <start> <end> <interpolate> <delimiter>`
#
# Colours the escapes in `$s[start,end]`, a string in the code of _zsh_highlight_regex_code (in its
# variables) that ends with the delimiter given, and if interpolate is 1, the variables interpolated
# into it. Without interpolation, the only escapes are `\\` and the delimiter's.
_zsh_highlight_regex_string() {
  emulate -L zsh
  local -i k j escape_end
  for (( k = $1; k <= $2; k = j + 1 )); do
    j=k
    if [[ $s[k] == '\' ]]; then  # E.g. `\n` `\"` `\x41` `\x{263A}` `\N{U+263A}` `\cA` `\012`
      if (( $3 )); then
        (( j++ ))
        case $s[j] in
          ([xNo])
            if [[ $s[j+1] == '{' ]]; then
              while (( j < $2 )) && [[ $s[j] != '}' ]]; do (( j++ )); done
            elif [[ $s[j] == x ]]; then
              while (( j < k + 3 )) && [[ $s[j+1] == [[:xdigit:]] ]]; do (( j++ )); done
            fi ;;
          (c) (( j++ )) ;;
          ([0-7]) while (( j < k + 3 )) && [[ $s[j+1] == [0-7] ]]; do (( j++ )); done ;;
        esac
      elif [[ $s[k+1] == '\' || $s[k+1] == "$4" ]]; then
        (( j++ ))
      else
        continue
      fi
      style=perl-escape
      # Perl warns of an escape of any other letter (but any other character can be escaped, e.g.
      # `\(` is just `(`).
      (( $3 )) && [[ $s[k+1] == [[:alpha:]] && $s[k+1] != [tnrfbaexNocluLUFQE] ]] \
        && style=syntax-error
      (( escape_end = j > $2 ? $2 : j ))
      # Escaped punctuation is literal (e.g. `\\`, `\"`, `\$`), so only its backslash is an escape.
      # Keep j past both characters so the literal one isn't read again as an escape or variable.
      [[ $s[k+1] != [[:alnum:]] ]] && (( j == k + 1 )) && escape_end=k
      _zsh_highlight_regex_add $k $escape_end $style
    elif (( $3 )) && [[ $s[k] == [\$@] && $s[k+1] == [[:alpha:]_{:] \
      || $s[k] == '$' && $s[k+1] == [0-9] ]]; then
      if [[ $s[k+1] == '{' ]]; then
        while (( j < $2 )) && [[ $s[j] != '}' ]]; do (( j++ )); done
      else
        while (( j < $2 )) && [[ $s[j+1] == [[:alnum:]_:] ]]; do (( j++ )); done
      fi
      _zsh_highlight_regex_add $k $j perl-variable
    fi
  done
}

# Usage: `_zsh_highlight_regex_sed <depth> <script> <position>...`
#
# Colours a sed script (as GNU sed reads it), whose characters are at the given positions on the
# command line: its commands, addresses (line numbers and `/regex/`s), regexes, the `&` and `\1` etc
# in its replacements, labels, comments and `{ }` (carrying on from the depth given). Its text (e.g.
# the replacements, and what `a` `i` and `c` add) is left in the colour of the shell string it's in.
_zsh_highlight_regex_sed() {
  emulate -L zsh -o extended_glob
  local s=$2
  local -a pos=("${@:3}") brackets  # brackets: the `{`s still open
  local -i depth=$1 i j k n=$#2
  for (( i = 1; i <= n; i++ )); do
    case $s[i] in
      ([[:space:]]) ;;
      (\;) _zsh_highlight_regex_add $i $i sed-delimiter ;;
      ('#')
        for (( j = i; j < n; j++ )); do [[ $s[j+1] == $'\n' ]] && break; done
        _zsh_highlight_regex_add $i $j comment
        i=j ;;
      ('{')
        brackets+=($i)
        _zsh_highlight_regex_add $i $i bracket-depth-$(( (depth + $#brackets - 1) % 6 + 1 )) ;;
      ('}')
        if (( $#brackets )); then
          _zsh_highlight_regex_add $i $i bracket-depth-$(( (depth + $#brackets - 1) % 6 + 1 ))
          brackets[-1]=()
        else
          _zsh_highlight_regex_add $i $i bracket-unexpected
        fi ;;
      ([0-9\$])  # A line number, or `$` for the last line
        for (( j = i; j < n; j++ )); do [[ $s[j+1] == [0-9] ]] || break; done
        _zsh_highlight_regex_add $i $j sed-address
        i=j ;;
      ([,\!~+]) _zsh_highlight_regex_add $i $i sed-operator ;;  # E.g. `1,5` `/a/!` `0~2` `/a/,+3`
      # A `/regex/` address (or `\%regex%` with another delimiter), with its flags (`I` `M`)
      ([/\\])
        k=i
        [[ $s[i] == '\' ]] && (( k++ ))
        _zsh_highlight_regex_sed_part $k regex
        for (( i = REPLY; i < n; i++ )); do [[ $s[i+1] == [IM] ]] || break; done
        (( i > REPLY )) && _zsh_highlight_regex_add $(( REPLY + 1 )) $i sed-command ;;
      # `s/regex/replacement/flags`, the flags being e.g. `g` `2` `I`, or `w` and a file to write to
      (s)
        _zsh_highlight_regex_add $i $i sed-command
        _zsh_highlight_regex_sed_part $(( i + 1 )) regex
        _zsh_highlight_regex_sed_part $REPLY replacement
        for (( i = REPLY; i < n; i++ )); do [[ $s[i+1] == [gpiImMe0-9] ]] || break; done
        (( i > REPLY )) && _zsh_highlight_regex_add $(( REPLY + 1 )) $i sed-command
        if [[ $s[i+1] == w ]]; then
          _zsh_highlight_regex_add $(( i + 1 )) $(( i + 1 )) sed-command
          for (( ; i < n; i++ )); do [[ $s[i+1] == $'\n' ]] && break; done
        fi ;;
      (y)  # `y/abc/xyz/`
        _zsh_highlight_regex_add $i $i sed-command
        _zsh_highlight_regex_sed_part $(( i + 1 )) text
        _zsh_highlight_regex_sed_part $REPLY text
        i=$REPLY ;;
      # Followed by text, a file or a command, up to the end of the line (with `\` continuing it)
      ([aicrRwWe])
        _zsh_highlight_regex_add $i $i sed-command
        for (( ; i < n; i++ )); do
          [[ $s[i+1] == $'\n' ]] && break
          [[ $s[i+1] == '\' ]] && (( i++ ))
        done ;;
      ([btT:])  # A label, after `:`, or after `b` `t` `T` to jump to it
        _zsh_highlight_regex_add $i $i sed-command
        for (( j = i; j < n; j++ )); do [[ $s[j+1] == [[:blank:]] ]] || break; done
        for (( k = j; k < n; k++ )); do [[ $s[k+1] == [\;$'\n'[:blank:]] ]] && break; done
        (( k > j )) && _zsh_highlight_regex_add $(( j + 1 )) $k sed-label
        i=k ;;
      ([dDgGhHlLnNpPqQxzF=]) _zsh_highlight_regex_add $i $i sed-command ;;
    esac
  done
}

# Colours the part of an `s` or `y` command, or `/regex/` address, in the script of
# _zsh_highlight_regex_sed (in its variables) whose delimiter is at `$1`: a regex, a replacement, or
# text. Puts the position of its closing delimiter in `$REPLY` (or of the script's end, if it's
# unclosed).
_zsh_highlight_regex_sed_part() {
  local -i k=$1 j end escape_end
  local delimiter=$s[$1] char style
  for (( j = k + 1; j <= n; j++ )); do
    [[ $s[j] == '\' ]] && { (( j++ )); continue }
    [[ $s[j] == "$delimiter" ]] && break
  done
  (( end = j > n ? n : j - 1 ))
  if (( k <= n )) && [[ $delimiter != [[:space:]] ]]; then
    _zsh_highlight_regex_add $k $k sed-delimiter
    (( j <= n )) && _zsh_highlight_regex_add $j $j sed-delimiter
  fi
  case $2 in
    (regex) _zsh_highlight_regex_pattern sed $(( depth + $#brackets )) "$s[k+1,end]" \
      "${(@)pos[k+1,end]}" ;;
    # A replacement's `&` and `\1` etc are the match and its groups, and its `\L` `\U` `\l` `\u`
    # `\E` convert the case.
    (*)
      for (( k = k + 1; k <= end; k++ )); do
        char=$s[k]
        if [[ $char == '\' ]] && (( k < end )); then
          [[ $2 == replacement && $s[k+1] == [0-9] ]] && style=sed-reference || style=sed-escape
          # Escapes of other letters silently give the letter (e.g. `\q` is `q`), as do those of
          # other characters.
          if [[ $s[k+1] == [[:alpha:]] && $s[k+1] != [ntfvarc] ]]; then
            [[ $2 == replacement && $s[k+1] == [LlUuE] ]] \
              || [[ $s[k+1] == [dox] && $s[k+2] == [[:xdigit:]] ]] ||
              style=syntax-error
          fi
          escape_end=k+1
          # `\\`, `\&` and escaped delimiters produce literal characters, as in regexes and Perl
          # strings.
          [[ $style == sed-escape && $s[k+1] != [[:alnum:]] ]] && escape_end=k
          _zsh_highlight_regex_add $k $escape_end $style
          (( k++ ))
        elif [[ $2 == replacement && $char == '&' ]]; then
          _zsh_highlight_regex_add $k $k sed-reference
        fi
      done ;;
  esac
  REPLY=$(( j > n ? n : j ))
}

# Usage: `_zsh_highlight_regex_order <order> <position>...`
#
# Colours the `<new-order>` given to my shuffle function (in .zsh/text-processing/shuffle/shuffle.zsh),
# whose characters are at the given positions on the command line, as shuffle reads it:
# comma-separated items, each a field number `2` or a range `1-3` (numbers, with the `-` an
# operator; either endpoint may be negative), an exclusion `!2` or `!1-3`, `...`, a "string"
# (with its `\` escapes), or `join("delimiter", items...)` (which may nest). The commas are
# punctuation, and what shuffle rejects (an unknown item, two items with no comma between them, a
# lone `-`, a leading, doubled or trailing comma) is coloured as an error, from where it starts to
# the end (except a comma, which is just itself). An unclosed string is left as a string, as it may
# still be being typed. If shuffle's grammar changes, update this.
_zsh_highlight_regex_order() {
  emulate -L zsh
  local s=$1
  local -a pos=("${@:2}") joins=()
  local numeric number_style
  # item: whether an item has just been read, comma: where a trailing comma is
  local -i i j k n=$#1 item=0 comma=0
  # Colour the order as text, rather than as the shell string it's in, a stretch at a time (as
  # _zsh_highlight_regex_code does).
  for (( i = 1; i <= n; i = j + 1 )); do
    for (( j = i; j < n && pos[j+1] == pos[j] + 1; j++ )); do :; done
    _zsh_highlight_regex_add $i $j perl-default
  done
  for (( i = 1; i <= n; i++ )); do
    [[ $s[i] == [[:space:]] ]] && continue
    if [[ $s[i] == ')' ]]; then
      if (( ! $#joins || ! item )) || [[ $joins[-1] != list ]]; then
        _zsh_highlight_regex_add $i $n syntax-error
        return
      fi
      _zsh_highlight_regex_add $i $i perl-punctuation
      joins[-1]=()
      item=1 comma=0
      continue
    fi
    if [[ $s[i] == , ]]; then
      [[ $joins[-1] == delimiter-comma ]] && joins[-1]=list
      _zsh_highlight_regex_add $i $i perl-punctuation
      (( item )) || _zsh_highlight_regex_add $i $i syntax-error  # Nothing before it
      item=0 comma=i
      continue
    fi
    if (( item )); then  # Two items with no comma between them
      _zsh_highlight_regex_add $i $n syntax-error
      return
    fi
    if [[ $joins[-1] == delimiter && $s[i] != '"' ]]; then
      _zsh_highlight_regex_add $i $n syntax-error
      return
    fi
    if [[ ${s[i,-1]} =~ '^join[[:space:]]*\(' ]]; then
      _zsh_highlight_regex_add $i $(( i + 3 )) perl-keyword
      (( i += ${#MATCH} - 1 ))
      _zsh_highlight_regex_add $i $i perl-punctuation
      joins+=(delimiter)
      continue
    fi
    case $s[i] in
      ('"')
        for (( j = i + 1; j <= n; j++ )); do
          [[ $s[j] == '\' ]] && { (( j++ )); continue }
          [[ $s[j] == '"' ]] && break
        done
        (( j > n )) && j=n  # Unclosed, e.g. while still typing
        _zsh_highlight_regex_add $i $j perl-string
        for (( k = i + 1; k < j; k++ )); do
          # Shuffle removes every backslash without interpreting escapes, so even `\n` is a literal
          # `n`.
          [[ $s[k] == '\' ]] && { _zsh_highlight_regex_add $k $k perl-escape; (( k++ )) }
        done
        [[ $joins[-1] == delimiter ]] && joins[-1]=delimiter-comma
        i=j ;;
      ('!'|-|[0-9])  # Signed selections or exclusions, resolved per record by shuffle.
        if [[ ${s[i,-1]} =~ '^(![[:space:]]*)?-?[0-9]+([[:space:]]*-[[:space:]]*-?[0-9]+)?' ]]; then
          numeric=$MATCH
          number_style=shuffle-number
          [[ $s[i] == '!' ]] && number_style=shuffle-excluded-number
          for (( j = i; j < i + $#numeric; j++ )); do
            if [[ $s[j] == [-!] ]]; then
              _zsh_highlight_regex_add $j $j perl-operator
            elif [[ $s[j] == [0-9] ]]; then
              _zsh_highlight_regex_add $j $j $number_style
            fi
          done
          (( i += $#numeric - 1 ))
        else
          _zsh_highlight_regex_add $i $n syntax-error
          return
        fi ;;
      (.)
        if [[ $s[i,i+2] == '...' ]]; then
          _zsh_highlight_regex_add $i $(( i + 2 )) perl-keyword
          (( i += 2 ))
        else
          _zsh_highlight_regex_add $i $n syntax-error
          return
        fi ;;
      (*)
        _zsh_highlight_regex_add $i $n syntax-error
        return ;;
    esac
    item=1 comma=0
  done
  (( comma )) && _zsh_highlight_regex_add $comma $comma syntax-error  # A trailing comma
}

# Colours `$s[$1,$2]` in style `$3`, given the positions on the command line of s's characters in
# `$pos` (both the caller's).
_zsh_highlight_regex_add() {
  _zsh_highlight_add_highlight $(( pos[$1] - 1 )) $pos[$2] $3
}

# Colours the literal arguments of zsh's output builtins, after shell quoting has been removed. The
# command traversal also covers aliases, pipelines, command substitutions and the shell code passed
# to ff etc. Dynamic arguments are left to the shell highlighters when they affect options or the
# format. Known text around variables in double-quoted data arguments can still be coloured, with
# the variable contents acting as unknown boundaries.
_zsh_highlight_highlighter_output_predicate() { _zsh_highlight_highlighter_main_predicate }

_zsh_highlight_highlighter_output_paint() {
  local -a entries=("${_zsh_highlight__highlighter_main_cache[@]}")
  _zsh_highlight_commands _zsh_highlight_output_command
}

_zsh_highlight_output_command() {
  emulate -L zsh -o extended_glob
  local name value option s REPLY
  local -a values starts ends reply pos format_slots
  local -i i=1 k escapes=1 bsd=0 bindkey=0 format=0 format_offset=1 \
    want_prompt=0 pattern=0 repeat_format=1
  local -i base slot consumed=0 reordered=0
  _zsh_highlight_command_args '(print|echo|printf)' "$@" || return
  [[ $name == (print|echo|printf) ]] && (( ! $+functions[$name] )) || return
  [[ $name == echo && $zsyh_user_options[bsdecho] == on ]] && escapes=0
  while (( i <= $#values )); do
    value=$values[i]
    # Options have to be known literally. A variable could supply `-r`, `-f`, --, etc.
    if (( starts[i] >= 0 )); then
      if ! _zsh_highlight_regex_unquote $starts[i] $ends[i]; then
        # A known non-option prefix in a quoted argument ends option parsing even if the rest
        # contains variables.
        [[ $BUFFER[starts[i]+1,starts[i]+2] == '"'[[:alnum:]] ]] && break
        return
      fi
    fi
    [[ $value == - ]] && { (( i++ )); break }
    [[ $value == -- && $name != echo ]] && { (( i++ )); break }
    [[ $value == -?* ]] || break
    if [[ $name == echo ]] || (( bsd )); then
      [[ $value == -[neE]## ]] || break
      (( bsd )) && [[ $value == *E* ]] && break
      for (( k = 2; k <= $#value; k++ )); do
        [[ $value[k] == e ]] && escapes=1
        [[ $value[k] == E ]] && escapes=0
      done
    else
      for (( k = 2; k <= $#value; k++ )); do
        option=$value[k]
        [[ $name == printf && $option != v ]] && return
        case $option in
          (r) escapes=0 repeat_format=0 ;;
          (R) escapes=0 bsd=1 ;;
          (e) (( bsd )) && escapes=1 || return ;;
          (P) want_prompt=1 ;;
          (m) pattern=1 reordered=1 ;;
          ([oO]) reordered=1 ;;
          (b) bindkey=1 ;;
          ([fuCvxX])
            # These options take the rest of the bundle, or the next argument.
            if (( k < $#value )); then
              # The format may be attached to `-f`; keep its offset in the original word.
              [[ $option == f ]] && { format=i; format_offset=k+1; }
              break
            fi
            (( i++ ))
            [[ $option == f ]] && { format=i; format_offset=1; }
            break ;;
          ([acDilnNpsSz]) ;;
          (*) return ;;
        esac
      done
    fi
    (( i++ ))
  done
  [[ $name == printf ]] && { format=i; (( i++ )); }
  if (( format )); then
    (( format <= $#values )) || return
    _zsh_highlight_output_word $format || return
    # An attached `print -f` format starts after the option letter.
    s=$s[format_offset,-1] pos=("${(@)pos[format_offset,-1]}")
    _zsh_highlight_output_format
    _zsh_highlight_output_escapes printf  # `print -r` disables reuse of a format, not its escapes.
    if (( want_prompt )); then
      for (( base = i; base <= $#values; base++ )); do
        _zsh_highlight_output_word $base 1 && _zsh_highlight_output_prompt
      done
    fi
    # `%b` arguments are the only data arguments that printf interprets as backslash escapes.
    # Account for widths, precision, positional conversions and reuse of the format when more
    # arguments are supplied.
    (( consumed && ! reordered )) || return
    for (( base = i; base >= i && base <= $#values; base += consumed )); do
      for (( slot = 1; slot <= $#format_slots; slot++ )); do
        [[ $format_slots[slot] == b ]] || continue
        (( base + slot - 1 <= $#values )) || continue
        _zsh_highlight_output_word $(( base + slot - 1 )) 1 || continue
        _zsh_highlight_output_escapes echo
      done
      (( repeat_format )) || break
    done
    return
  fi
  (( pattern )) && (( i++ ))  # `print -m`'s first argument is a matching pattern.
  for (( ; i <= $#values; i++ )); do
    _zsh_highlight_output_word $i 1 || continue
    if (( escapes )); then
      if (( bindkey )); then
        _zsh_highlight_output_escapes bindkey
      elif [[ $name == print && bsd -eq 0 ]]; then
        _zsh_highlight_output_escapes print
      else
        _zsh_highlight_output_escapes echo
      fi
    fi
    (( want_prompt )) && _zsh_highlight_output_prompt
  done
}

# Gets an argument's literal text and source positions. Alias-supplied arguments can affect parsing
# but have no text to colour; zero positions let the same parsers handle them without adding
# highlights.
_zsh_highlight_output_word() {
  local -i index=$1 character
  if (( starts[index] < 0 )); then
    s=$values[index] pos=()
    for (( character = 1; character <= $#s; character++ )); do pos+=(0); done
  else
    if ! _zsh_highlight_regex_unquote $starts[index] $ends[index]; then
      (( $2 )) && _zsh_highlight_output_dynamic $starts[index] $ends[index] || return
    fi
    s=$REPLY pos=("${reply[@]}")
  fi
}

# Masks variables in double-quoted data without evaluating them. Their original shell colours remain
# untouched. The private-use character is only an internal barrier; it prevents an escape from being
# inferred across a variable.
_zsh_highlight_output_dynamic() {
  local -h BUFFER=$BUFFER
  local entry
  local -a fields
  local -i character
  [[ $BUFFER[$1+1] == '"' ]] || return 1
  for entry in $_zsh_highlight__highlighter_main_cache; do
    fields=(${(s: :)entry})
    [[ ${fields[3]%,} == $ZSH_HIGHLIGHT_STYLES[dollar-double-quoted-argument] ]] || continue
    (( fields[1] >= $1 && fields[2] <= $2 )) || continue
    for (( character = fields[1] + 1; character <= fields[2]; character++ )); do
      BUFFER[character]=$'\uE000'
    done
  done
  _zsh_highlight_regex_unquote "$@"
}

# Unlike a simple bounding range, this preserves shell quotes between joined pieces of an argument.
_zsh_highlight_output_add() {
  local -i first=$1 last
  while (( first <= $2 )); do
    [[ $s[first] == $'\uE000' ]] && { (( first++ )); continue }
    last=first
    while (( last < $2 && pos[last+1] == pos[last] + 1 )) && [[ $s[last+1] != $'\uE000' ]]; do
      (( last++ ))
    done
    (( pos[first] > 0 )) && _zsh_highlight_add_highlight $(( pos[first] - 1 )) $pos[last] $3
    first=last+1
  done
}

_zsh_highlight_output_escapes() {
  local mode=$1 char
  local -i k j limit digits
  for (( k = 1; k <= $#s; k = j + 1 )); do
    j=k
    if [[ $mode == bindkey && $s[k] == '^' ]] && (( k < $#s )); then
      (( j++ )); _zsh_highlight_output_add $k $j output-escape; continue
    fi
    [[ $s[k] == '\' && k -lt $#s && $s[k+1] != $'\uE000' ]] || continue
    char=$s[k+1]
    (( j++ ))
    case $char in
      ([abefnrtv]) ;;
      (c)
        if [[ $mode == bindkey ]]; then
          _zsh_highlight_output_add $k $k output-escape; continue
        fi
        _zsh_highlight_output_add $k $j output-escape; return ;;
      ([xuU])
        case $char in (x) digits=2 ;; (u) digits=4 ;; (U) digits=8 ;; esac
        limit=j+digits
        while (( j < limit )) && [[ $s[j+1] == [[:xdigit:]] ]]; do (( j++ )); done ;;
      ([0-7])
        [[ $mode == echo && $char != 0 ]] && continue
        limit=k+3
        [[ $mode == echo ]] && (( limit++ ))
        while (( j < limit )) && [[ $s[j+1] == [0-7] ]]; do (( j++ )); done ;;
      (E) [[ $mode == (print|bindkey) ]] || continue ;;
      ([CM])
        [[ $mode == (print|bindkey) ]] || continue
        while [[ $s[j] == [CM] ]]; do
          (( j++ ))
          [[ $s[j] == - ]] && (( j++ ))
          [[ $s[j] == '\' && $s[j+1] == [CM] ]] || break
          (( j++ ))
        done ;;
      (*)
        # echo/printf preserve unknown escapes; print strips the backslash. In either case, a
        # literal escaped character never receives the escape colour. Consume both characters even
        # when only colouring the slash.
        [[ $char == '\' || $mode == (print|bindkey) ]] \
          && _zsh_highlight_output_add $k $k output-escape
        continue ;;
    esac
    (( j > $#s )) && j=$#s
    _zsh_highlight_output_add $k $j output-escape
  done
}

# Records each conversion's data slot so `%b` can colour the correct argument. Width/precision stars
# consume slots too.
_zsh_highlight_output_format() {
  local -i k j start next=1 number target phase
  local char
  format_slots=() consumed=0
  for (( k = 1; k <= $#s; k = j + 1 )); do
    j=k
    [[ $s[k] == % ]] || continue
    if [[ $s[k+1] == % ]]; then
      _zsh_highlight_output_add $k $k output-escape
      (( j++ )); continue
    fi
    j=k+1 start=j
    while [[ $s[j] == [0-9] ]]; do (( j++ )); done
    target=0
    if [[ $s[j] == '$' && j -gt start ]]; then
      target=$(( 10#${s[start,j-1]} )); (( j++ ))
    else
      j=start
    fi
    while [[ $s[j] == [-+\ \#0\'] ]]; do (( j++ )); done
    for phase in 1 2; do
      if (( phase == 2 )); then
        [[ $s[j] == . ]] || break
        (( j++ ))
      fi
      if [[ $s[j] == '*' ]]; then
        (( j++ )); start=j
        while [[ $s[j] == [0-9] ]]; do (( j++ )); done
        if [[ $s[j] == '$' && j -gt start ]]; then
          number=$(( 10#${s[start,j-1]} )); (( j++ ))
        else
          number=next; (( next++ )); j=start
        fi
        (( number > consumed )) && consumed=number
      else
        while [[ $s[j] == [0-9] ]]; do (( j++ )); done
      fi
    done
    while [[ $s[j] == [hlLjzt] ]]; do (( j++ )); done
    char=$s[j]
    if [[ $char == [csdiouxXeEfgGbqn] ]]; then
      (( target )) || { target=next; (( next++ )); }
      if (( target > 0 && target <= $#values )) && [[ $format_slots[target] != b ]]; then
        format_slots[target]=$char
      fi
      (( target > consumed )) && consumed=target
      _zsh_highlight_output_add $k $j output-format
    else
      (( j > $#s )) && j=$#s
      _zsh_highlight_output_add $k $j syntax-error
    fi
  done
}

# Common prompt sequences, including colour/date arguments. Leave the surrounding literal text in
# its shell colour.
_zsh_highlight_output_prompt() {
  [[ $zsyh_user_options[promptpercent] == off ]] && return
  local codes='lMmny#?_^d/~ehiIjLNxc.CDTt@*wWBEUuSsFfKkG{}()<>[]!'
  local -i k j
  for (( k = 1; k <= $#s; k = j + 1 )); do
    j=k
    [[ $s[k] == % ]] || continue
    (( j++ ))
    [[ $s[j] == % ]] && { _zsh_highlight_output_add $k $k output-escape; continue }
    while [[ $s[j] == [-0-9] ]]; do (( j++ )); done
    [[ -n $s[j] && $codes == *"$s[j]"* ]] || continue
    if [[ $s[j] == [FKD] && $s[j+1] == '{' ]]; then
      (( j += 2 ))
      while (( j < $#s )) && [[ $s[j] != '}' ]]; do (( j++ )); done
    fi
    (( j <= $#s )) && _zsh_highlight_output_add $k $j output-format
  done
}

# The plugin does not parse heredoc bodies. Hide them from its shell parser, preserving
# character positions and newlines, then draw them as strings after the other highlighters.
# Discovery uses the plugin's redirection and newline tokens, so quoted operators, comments,
# here-strings and arithmetic shifts are left alone. Reparse after each body so literal quotes
# in it cannot hide a later heredoc or change the highlighting of subsequent commands.
functions[_zsh_highlight_heredoc_main]=$functions[_zsh_highlight_highlighter_main_paint]
functions[_zsh_highlight_heredoc_main]=${functions[_zsh_highlight_heredoc_main]/'local start end_ style'/'_zsh_highlight_heredoc_overlays; local start end_ style'}
functions[_zsh_highlight_heredoc_quote]=$functions[_zsh_highlight_double_quote_plain]
functions[_zsh_highlight_heredoc_quote]=${functions[_zsh_highlight_heredoc_quote]/\(\'\"\'\)\ break/\(\'\"\'\)\ continue}
functions[_zsh_highlight_heredoc_quote]=${functions[_zsh_highlight_heredoc_quote]//double-quoted-argument-unclosed/double-quoted-argument}
# A backslash before a double quote is literal in a heredoc, unlike in a double-quoted string.
functions[_zsh_highlight_heredoc_quote]=${functions[_zsh_highlight_heredoc_quote]/'\\\`\"\$'/'\\\`\$'}
typeset -ga _zsh_highlight_heredoc_ranges

_zsh_highlight_highlighter_main_paint() {
  emulate -L zsh -o extended_glob
  [[ $PREBUFFER$BUFFER == *'<<'* && $CONTEXT != (select|vared) ]] || {
    _zsh_highlight_heredoc_ranges=()
    _zsh_highlight_heredoc_main
    return
  }
  local original=$PREBUFFER$BUFFER entry token word delimiter line op
  local -i prefix=$#PREBUFFER offset start finish newline body end_ close scan paint_docs=0
  local -a fields tokens docs
  local -A seen next_body
  local -h BUFFER=$original PREBUFFER=
  while true; do
    region_highlight=()
    _zsh_highlight_heredoc_main
    start=-1 newline=-1
    for entry in $region_highlight; do
      fields=(${(s: :)entry})
      (( fields[1] < 0 || $+seen[$fields[1]] )) && continue
      token=$BUFFER[fields[1]+1,fields[2]]
      if [[ $token == ('<<'|'<<-') && ${fields[3]%,} == $ZSH_HIGHLIGHT_STYLES[redirection] ]]; then
        start=$fields[1] finish=$fields[2] op=$token
        break
      fi
    done
    (( start >= 0 )) || break
    seen[$start]=1
    # The first lexer word after the operator is the delimiter, with quoting retained.
    scan=finish+1
    while [[ $BUFFER[scan] == (' '|$'\t') ]]; do (( scan++ )); done
    tokens=("${(@z)BUFFER[scan,-1]}")
    (( $#tokens )) || continue
    word=$tokens[1]
    [[ $word != $'\n' && $word != ';' ]] || continue
    finish=$(( scan + $#word - 1 ))
    for entry in $region_highlight; do
      fields=(${(s: :)entry})
      if (( fields[1] >= finish )) && [[ $BUFFER[fields[1]+1,fields[2]] == $'\n' ]]; then
        newline=$fields[2]
        break
      fi
    done
    (( newline >= 0 )) || continue
    delimiter=${(Q)word}
    body=${next_body[$newline]:-$newline}
    end_=$#BUFFER close=$#BUFFER offset=$#BUFFER
    for (( scan = body + 1; scan <= $#BUFFER; scan = offset + 1 )); do
      offset=scan
      while (( offset <= $#BUFFER )) && [[ $BUFFER[offset] != $'\n' ]]; do (( offset++ )); done
      line=$BUFFER[scan,offset-1]
      [[ $op == '<<-' ]] && line=${line##$'\t'#}
      if [[ $line == "$delimiter" ]]; then
        end_=$(( scan - 1 )) close=$(( offset - 1 ))
        break
      fi
    done
    next_body[$newline]=$offset
    # Body bounds, closing delimiter bounds, expansion flag, opening delimiter bounds.
    offset=0
    [[ $word == "$delimiter" ]] && offset=1
    docs+=($body $end_ $close $offset $(( finish - $#word )) $finish)
    for (( scan = body + 1; scan <= close; scan++ )); do
      [[ $BUFFER[scan] == $'\n' ]] || BUFFER[scan]=' '
    done
  done
  # Split the masked source at the original continuation prompt boundary.
  local masked=$BUFFER
  BUFFER=$masked[prefix+1,-1] PREBUFFER=$masked[1,prefix]
  paint_docs=1
  region_highlight=()
  _zsh_highlight_heredoc_ranges=()
  _zsh_highlight_heredoc_main
}

# Runs inside the plugin painter, where its command parsing tables are available to expansions.
_zsh_highlight_heredoc_overlays() {
  (( ${paint_docs:-0} )) || return 0
  local -a saved=("${reply[@]}") overlays
  local -i body end_ close expand open finish start_pos has_end=1
  local arg histchars=  # History expansion does not apply to heredoc bodies.
  for body end_ close expand open finish in $docs; do
    overlays+=($(( open - prefix )) $(( finish - prefix )) here-doc-delimiter)
    (( close > end_ )) && overlays+=($(( end_ - prefix )) $(( close - prefix )) here-doc-delimiter)
    (( end_ > body )) || continue
    overlays+=($(( body - prefix )) $(( end_ - prefix )) double-quoted-argument)
    if (( expand )); then
      # The helper starts after an opening quote. Quotes in the body are ordinary text;
      # command substitutions still use the plugin's usual shell parser and quote handling.
      arg='"'$original[body+1,end_] start_pos=$(( body - prefix - 1 ))
      _zsh_highlight_heredoc_quote 1
      overlays+=("${reply[@]}")
    fi
  done
  _zsh_highlight_heredoc_ranges=("${overlays[@]}")
  reply=("${saved[@]}" "${overlays[@]}")
}

ZSH_HIGHLIGHT_STYLES[here-doc-delimiter]=$ZSH_HIGHLIGHT_STYLES[reserved-word]
_zsh_highlight_highlighter_heredoc_predicate() { _zsh_highlight_highlighter_main_predicate }
_zsh_highlight_highlighter_heredoc_paint() {
  local start finish style
  for start finish style in $_zsh_highlight_heredoc_ranges; do
    (( finish > 0 && start < finish )) || continue
    (( start < 0 )) && start=0
    _zsh_highlight_add_highlight $start $finish $style
  done
}

# Give the selection a background while preserving its syntax colours. The built-in selection
# highlighting (zle_highlight's region) cannot do this: zle draws each
# character in the style of the last highlight covering it, rather than combining them, so a
# background-only highlight would also turn the selected text plain. Hence zsh's default for it is
# to invert the colours instead. This highlighter runs last, and redraws each selected character in
# the style the other highlighters left it in, plus the background. Text just pasted or yanked gets
# the same treatment, with a fainter background, in place of zsh's default of inverting it too.
#
# The selection can change without the command line changing.
_zsh_highlight_highlighter_selection_predicate() { true }

_zsh_highlight_highlighter_selection_paint() {
  emulate -L zsh
  (( REGION_ACTIVE || YANK_ACTIVE )) || return
  # The ranges to give a background, as "start end style", the selection last so it wins where they
  # overlap. lo and hi cover them all.
  integer min max lo=$#BUFFER hi=0 i
  local -a ranges
  if (( YANK_ACTIVE )); then
    (( min = YANK_START < YANK_END ? YANK_START : YANK_END, max = YANK_START + YANK_END - min ))
    ranges+=("$min $max paste")
    (( lo = min < lo ? min : lo, hi = max > hi ? max : hi ))
  fi
  if (( REGION_ACTIVE )); then
    # The selection's bounds, worked out as zsh-syntax-highlighting does for zle_highlight's region
    if (( MARK > CURSOR )); then
      min=$CURSOR max=$MARK
    else
      min=$MARK max=$CURSOR
    fi
    if (( REGION_ACTIVE == 1 )); then
      [[ $KEYMAP == vicmd ]] && (( max++ ))
    # A whole-line selection (vi's V), not including the newline
    elif (( REGION_ACTIVE == 2 )); then
      (( min = ${BUFFER[(Ib:min:)$'\n']} ))
      (( max = ${BUFFER[(ib:max:)$'\n']} - 1 ))
    fi
    ranges+=("$min $max selection")
    (( lo = min < lo ? min : lo, hi = max > hi ? max : hi ))
  fi
  # The style of each character, from the highlighters before this one (the last highlight covering
  # a character wins)
  local highlighter entry range style
  local -a fields styles
  for highlighter in $ZSH_HIGHLIGHT_HIGHLIGHTERS; do
    [[ $highlighter == selection ]] && break
    # Entries are "start end style ...".
    for entry in "${(@P)${:-_zsh_highlight__highlighter_${highlighter}_cache}}"; do
      fields=(${(s: :)entry})
      for (( i = (fields[1] > lo ? fields[1] : lo) + 1; i <= (fields[2] < hi ? fields[2] : hi); \
        i++ )); do
        styles[i]=${fields[3]%,}
      done
    done
  done
  for range in $ranges; do
    fields=(${(s: :)range})
    for (( i = fields[1] + 1; i <= fields[2]; i++ )); do
      style=${styles[i]:-none}
      [[ $style == none ]] && style=${${zle_highlight[(r)default:*]#default:}:-none}
      region_highlight+=( \
        "$(( i - 1 )) $i ${style/#none/},$ZSH_HIGHLIGHT_STYLES[$fields[3]], memo=zsh-syntax-highlighting")
    done
  done
}

# Run these after main, so they can override main's colours (and regex after rainbow, as it needs
# rainbow's brackets, and selection last, as it needs everything else's colours).
ZSH_HIGHLIGHT_HIGHLIGHTERS=(
  main continuation pathunderline arithmetic parameter functiondefs keywords separators rainbow
  regex output heredoc selection
)
