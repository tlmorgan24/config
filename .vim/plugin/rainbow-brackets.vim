" Colour brackets without replacing language syntax rules. In particular, keep shell arithmetic
" and substitutions, and the languages included in Markdown fences, highlighted as before.
if exists('g:loaded_config_rainbow') || !has('textprop')
  finish
endif
let g:loaded_config_rainbow = 1
let s:colours = ['#fab387', '#f9e2af', '#a6e3a1', '#74c7ec', '#cba6f7', '#b4befe']
let s:terminal_colours = [216, 223, 150, 117, 183, 147]
let s:watchdog_script = expand('<sfile>:p:h:h') . '/syntax-watchdog.py'
let s:scan_budget = 0.5

" Vim's redraw timeout does not cover direct synstack() calls. A separate, mostly sleeping
" process can interrupt a stuck expression even while Vim cannot run its own timers.
function! s:ArmWatchdog() abort
  if !exists('s:watchdog') || job_status(s:watchdog) !=# 'run'
    let python = exepath('python3')
    if !has('job') || empty(python)
      throw 'ConfigSyntaxWatchdog: Python or Vim job support is unavailable'
    endif
    try
      let s:watchdog = job_start([python, s:watchdog_script,
            \ string(getpid()), string(s:scan_budget)],
            \ {'out_mode': 'nl', 'err_io': 'null', 'stoponexit': 'kill'})
    catch /^Vim.*:E/
      throw 'ConfigSyntaxWatchdog: could not start the watchdog: ' . v:exception
    endtry
  endif
  if job_status(s:watchdog) !=# 'run'
    throw 'ConfigSyntaxWatchdog: could not start the watchdog'
  endif
  let channel = job_getchannel(s:watchdog)
  call ch_sendraw(channel, "arm\n")
  if ch_read(channel, {'timeout': 1000}) !=# 'armed'
    call job_stop(s:watchdog, 'kill')
    throw 'ConfigSyntaxWatchdog: watchdog did not acknowledge the guard'
  endif
endfunction

function! s:DisarmWatchdog() abort
  if exists('s:watchdog') && job_status(s:watchdog) ==# 'run'
    let channel = job_getchannel(s:watchdog)
    call ch_sendraw(channel, "cancel\n")
    if ch_read(channel, {'timeout': 200}) !=# 'cancelled'
      call job_stop(s:watchdog, 'kill')
      throw 'ConfigSyntaxWatchdog: watchdog did not acknowledge cancellation'
    endif
  endif
endfunction

function! s:Disable(reason) abort
  let b:rainbow_disabled = a:reason
  let b:rainbow_pairs = {}
  unlet! b:rainbow_cache b:rainbow_tick
  " Keep this buffer disabled after further edits and colour-scheme changes. Retrying on every
  " keystroke would repeatedly burn the same CPU budget on the same expensive expression.
  setlocal syntax=
  for i in range(6)
    call prop_remove({'type': 'RainbowBracket' . i, 'all': 1}, 1, line('$'))
  endfor
  call s:ClearPair()
  echomsg 'Syntax highlighting disabled for this buffer: ' . a:reason
endfunction

function! s:Colours() abort
  for i in range(6)
    execute 'highlight RainbowBracket' . i . ' guifg=' . s:colours[i]
          \ . ' ctermfg=' . s:terminal_colours[i] . ' gui=NONE cterm=NONE'
    if empty(prop_type_get('RainbowBracket' . i))
      call prop_type_add('RainbowBracket' . i,
            \ {'highlight': 'RainbowBracket' . i, 'priority': -10})
    endif
  endfor
  highlight MatchParen guifg=NONE guibg=#45475a gui=bold ctermfg=NONE ctermbg=238 cterm=bold term=bold
endfunction

" Inner code (substitutions and f-string expressions) can occur inside a string. Read the syntax
" stack from outside in, so another string inside that code is still ignored.
def s:Context(row: number, col: number, contexts: dict<list<any>>): list<any>
  var ids = synstack(row, col)
  var key = string(ids)
  if has_key(contexts, key)
    return contexts[key]
  endif
  var literal = false
  var scope = ''
  for id in ids
    var name = synIDattr(id, 'name')
    if name =~# '^markdownHighlight_'
      scope = name
    endif
    if name =~? 'comment\|string\|character\|heredoc\|zshCasePattern\|zshQuoted'
      literal = true
    endif
    if name =~# '^zsh\%(Subst\|SubstQuoted\|MathSubst\|OldSubst\|ProcessSubst\|ParameterDelim\|PositionalSubst\|SubstDelim\)$'
          \ || name =~# '^pythonFString\%(Field\|FieldSkip\|Delimiter\)$'
          \ || name =~? '^\%(javaScriptEmbed\|typescriptInterpolation\%(Delimiter\)\=\)$'
      literal = false
    endif
  endfor
  var result = [!literal && (&filetype !=# 'markdown' || scope !=# ''), scope]
  contexts[key] = result
  return result
enddef

" Compiled Vim functions keep scanning and rebuilding text properties quick even in longer files.
" Only query syntax from the first changed line onward. Reuse an unchanged suffix once its
" starting syntax stack agrees too, so edits to multiline strings and comments propagate correctly.
def s:Scan()
  var lines = getline(1, '$')
  var old = get(b:, 'rainbow_cache', {})
  var candidates: list<list<any>> = []
  var starts: list<any> = []
  var contexts: dict<list<any>> = {}
  var tail = 0
  while tail < len(lines) && tail < len(get(old, 'lines', []))
        \ && lines[-1 - tail] ==# old.lines[-1 - tail]
    tail += 1
  endwhile
  var unchanged = get(old, 'syntax', '') ==# &syntax
  for row in range(1, len(lines))
    var text = lines[row - 1]
    unchanged = unchanged && row <= len(get(old, 'lines', []))
          \ && text ==# old.lines[row - 1]
    if unchanged
      add(candidates, old.candidates[row - 1])
      add(starts, old.starts[row - 1])
      continue
    endif
    var start_ids = synstack(row, 1)
    if row > len(lines) - tail
      var oldrow = row - len(lines) + len(old.lines)
      if start_ids == old.starts[oldrow - 1]
        extend(candidates, old.candidates[oldrow - 1 :])
        extend(starts, old.starts[oldrow - 1 :])
        break
      endif
    endif
    add(starts, start_ids)
    var entries: list<any> = []
    var offset = 0
    while true
      var [char, start, end] = matchstrpos(text, '[][(){}]', offset)
      if start < 0
        break
      endif
      var [code, scope] = s:Context(row, start + 1, contexts)
      if code
        add(entries, [start + 1, char, scope])
      endif
      offset = end
    endwhile
    add(candidates, entries)
  endfor
  b:rainbow_cache = {'lines': lines, 'candidates': candidates, 'starts': starts, 'syntax': &syntax}
  b:rainbow_pairs = {}
  var stack: list<any> = []
  var positions: list<list<any>> = map(range(6), '[]')
  var previous_scope = ''
  for row in range(1, len(lines))
    # A fence boundary must reset depth even when neither adjacent block contains brackets.
    if &filetype ==# 'markdown' && lines[row - 1] =~# '^\s*\%(`\{3,}\|\~\{3,}\)'
      stack = []
    endif
    for [col, char, scope] in candidates[row - 1]
      if scope !=# previous_scope
        stack = []
        previous_scope = scope
      endif
      var key = row .. ':' .. col
      var depth: number
      if stridx('([{', char) >= 0
        depth = len(stack) % 6
        add(stack, [char, row, col, depth])
      elseif !empty(stack) && stridx('([{', stack[-1][0]) == stridx(')]}', char)
        var [opening, openrow, opencol, opendepth] = remove(stack, -1)
        depth = opendepth
        b:rainbow_pairs[key] = [openrow, opencol]
        b:rainbow_pairs[openrow .. ':' .. opencol] = [row, col]
      else
        # A mismatched closer must not pop an unrelated opener while the user is editing.
        continue
      endif
      add(positions[depth], [row, col, row, col + 1])
    endfor
  endfor
  for i in range(6)
    prop_remove({'type': 'RainbowBracket' .. i, 'all': 1}, 1, line('$'))
    if !empty(positions[i])
      prop_add_list({'type': 'RainbowBracket' .. i}, positions[i])
    endif
  endfor
  b:rainbow_tick = b:changedtick
enddef

function! s:ClearPair() abort
  if exists('w:rainbow_pair')
    silent! call matchdelete(w:rainbow_pair)
    unlet w:rainbow_pair
  endif
endfunction

function! s:Pair() abort
  call s:ClearPair()
  let row = line('.')
  let col = col('.')
  let pairs = get(b:, 'rainbow_pairs', {})
  let key = row . ':' . col
  " Prefer the bracket under the cursor; otherwise accept a closing bracket just before it.
  if !has_key(pairs, key) && col > 1 && getline('.')[col - 2] =~# '[])}]'
    let col -= 1
    let key = row . ':' . col
  endif
  if has_key(pairs, key)
    let w:rainbow_pair = matchaddpos('MatchParen', [[row, col], pairs[key]], 20)
  endif
endfunction

function! s:Update(force) abort
  if exists('b:rainbow_disabled')
    return
  endif
  " The command-line editor has its own zsh text properties, including rainbow colours. Leave
  " those in place; the syntax-aware pair map is still useful for its cursor highlight.
  if &buftype !=# '' || &syntax ==# ''
    for i in range(6)
      call prop_remove({'type': 'RainbowBracket' . i, 'all': 1}, 1, line('$'))
    endfor
    let b:rainbow_pairs = {}
    unlet! b:rainbow_cache b:rainbow_tick
    call s:Pair()
    return
  endif
  if a:force
    unlet! b:rainbow_cache
  endif
  if a:force || get(b:, 'rainbow_tick', -1) != b:changedtick
    try
      try
        call s:ArmWatchdog()
        call s:Scan()
      finally
        call s:DisarmWatchdog()
      endtry
    catch /^Vim:Interrupt$/
      call s:Disable('syntax scan interrupted (500 ms watchdog limit)')
      return
    catch /^ConfigSyntaxWatchdog:/
      " Never run an unguarded scan if the watchdog cannot be started or contacted.
      call s:Disable(v:exception)
      return
    endtry
  endif
  call s:Pair()
endfunction

call s:Colours()
augroup configrainbow
  autocmd!
  autocmd VimEnter,WinEnter,BufWinEnter,TextChanged,TextChangedI,TextChangedP * call s:Update(0)
  autocmd WinLeave * call s:ClearPair()
  autocmd CursorMoved,CursorMovedI * call s:Update(0)
  autocmd Syntax * call s:Update(1)
  autocmd ColorScheme * call s:Colours() | call s:Update(1)
augroup END
