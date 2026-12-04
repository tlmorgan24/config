" Shared paragraph/punctuation parsing; Vim owns its cursor, Visual mode and undo history.
let s:root = fnamemodify(resolve(expand('<sfile>:p')), ':h:h:h')
let s:bridge = s:root . '/.local/share/text-editing/bridge.js'
if !filereadable(s:bridge)
  let s:bridge = expand('~/.local/share/text-editing/bridge.js')
endif

function! s:Text() abort
  return join(getline(1, '$'), "\n")
endfunction

function! s:Offset(pos) abort
  return line2byte(a:pos[1]) - 1 + a:pos[2] - 1
endfunction

function! s:Position(offset) abort
  let row = byte2line(a:offset + 1)
  if row < 1
    let row = line('$')
  endif
  return [0, row, a:offset - line2byte(row) + 2, 0]
endfunction

function! s:Request(operation, extra) abort
  let request = extend({'operation': a:operation, 'text': s:Text(), 'language': &filetype,
        \ 'unit': 'bytes', 'cursor': s:Offset(getpos('.'))}, a:extra)
  let answer = system('node ' . shellescape(s:bridge), json_encode(request))
  if v:shell_error
    echohl ErrorMsg | echomsg trim(answer) | echohl None
    throw 'Text editing parser failed'
  endif
  return json_decode(answer)
endfunction

function! s:Range() abort
  let first = s:Offset(getpos('v'))
  let last = s:Offset(getpos('.'))
  let start = min([first, last])
  let end = max([first, last])
  if mode() ==# 'V'
    let start = line2byte(min([line('v'), line('.')])) - 1
    let row = max([line('v'), line('.')])
    let end = line2byte(row) - 1 + strlen(getline(row))
  elseif &selection !=# 'exclusive'
    let end += strlen(strcharpart(strpart(s:Text(), end), 0, 1))
  endif
  return [start, end]
endfunction

function! s:Select(start, end, reversed) abort
  if mode() =~# '[vV\x16]'
    execute "normal! \<Esc>"
  endif
  let last = a:end
  if &selection !=# 'exclusive' && a:end > a:start
    let before = strpart(s:Text(), 0, a:end)
    let last -= strlen(strcharpart(before, strchars(before) - 1, 1))
  endif
  " Enter Visual mode before placing an anchor on a line break: Normal mode clamps that
  " position onto the preceding character.
  normal! v
  call setpos('.', s:Position(a:reversed ? last : a:start))
  normal! o
  call setpos('.', s:Position(a:reversed ? a:start : last))
endfunction

function! s:Paragraph(direction) abort
  let current = s:Offset(getpos('.'))
  " Normal/Visual cursors sit on the final character, whereas the shared boundary is after it.
  " Count that character as reached so repeated Down can advance to the following paragraph.
  if mode() !=# 'i' && a:direction > 0 && col('.') < col('$')
    let width = strlen(strcharpart(strpart(getline('.'), col('.') - 1), 0, 1))
    if col('.') + width >= col('$')
      let current += width
    endif
  endif
  let target = s:Request('paragraph', {'direction': a:direction, 'cursor': current})
  if mode() ==# 'v' && &selection !=# 'exclusive' && a:direction > 0 && target > 0
    let before = strpart(s:Text(), 0, target)
    let target -= strlen(strcharpart(before, strchars(before) - 1, 1))
  endif
  call setpos('.', s:Position(target))
endfunction

function! s:Snapshot() abort
  return [b:changedtick, getpos('.'), mode() =~# '[vV\x16]' ? getpos('v') : [], mode()]
endfunction

function! s:Expand(shrink) abort
  if get(b:, 'text_editing_snapshot', []) !=# s:Snapshot()
    let b:text_editing_stack = []
  endif
  let stack = get(b:, 'text_editing_stack', [])
  if a:shrink
    if empty(stack) | return | endif
    let previous = remove(stack, -1)
    execute "normal! \<Esc>"
    call setpos('.', previous.cursor)
    if !empty(previous.anchor)
      call setpos('.', previous.anchor)
      execute 'normal! ' . previous.mode
      call setpos('.', previous.cursor)
    endif
  else
    let visual = mode() =~# '[vV\x16]'
    let bounds = visual ? s:Range() : [s:Offset(getpos('.')), s:Offset(getpos('.'))]
    let result = s:Request('expand', {'anchor': bounds[0], 'cursor': bounds[1]})
    if result is v:null | return | endif
    call add(stack, {'cursor': getpos('.'), 'anchor': visual ? getpos('v') : [], 'mode': mode()})
    call s:Select(result[0], result[1], visual && s:Offset(getpos('.')) < s:Offset(getpos('v')))
  endif
  let b:text_editing_stack = stack
  let b:text_editing_snapshot = s:Snapshot()
endfunction

function! s:Replace(text) abort
  let lines = split(a:text, "\n", 1)
  let oldcount = line('$')
  call setline(1, lines)
  if oldcount > len(lines)
    undojoin
    call deletebufline('%', len(lines) + 1, oldcount)
  endif
endfunction

function! s:Wrap(open, close) abort
  let bounds = s:Range()
  let text = s:Text()
  call s:Replace(strpart(text, 0, bounds[0]) . a:open .
        \ strpart(text, bounds[0], bounds[1] - bounds[0]) . a:close . strpart(text, bounds[1]))
  execute "normal! \<Esc>"
  call setpos('.', s:Position(bounds[1] + strlen(a:open)))
  " Continue typing after the closing mark, including when it is at the end of a line.
  if col('.') == col('$') - 1
    startinsert!
  else
    normal! l
    startinsert
  endif
endfunction

function! s:Lines(direction, duplicate) abort
  let visual = mode() =~# '[vV\x16]'
  let first = visual ? min([line('v'), line('.')]) : line('.')
  let last = visual ? max([line('v'), line('.')]) : line('.')
  " A characterwise selection ending at column one excludes that final line.
  if visual && mode() ==# 'v' && &selection ==# 'exclusive'
    if line('.') > line('v') && col('.') == 1 | let last -= 1 | endif
    if line('v') > line('.') && col('v') == 1 | let last -= 1 | endif
  endif
  if !a:duplicate && (a:direction < 0 ? first == 1 : last == line('$')) | return | endif
  let saved = getpos('.')
  let anchor = visual ? getpos('v') : []
  let kind = mode()
  let line_count = last - first + 1
  if a:duplicate
    call append(last, getline(first, last))
    let shift = a:direction < 0 ? 0 : line_count
  else
    execute first . ',' . last . 'move ' . (a:direction < 0 ? first - 2 : last + 1)
    let shift = a:direction
  endif
  let saved[1] += shift
  if visual
    execute "normal! \<Esc>"
    let anchor[1] += shift
    call setpos('.', anchor)
    execute 'normal! ' . kind
  endif
  call setpos('.', saved)
endfunction

" Plain Option movement extends an existing Visual selection, like the other Vim movements.
for [s:suffix, s:direction] in [['A', -1], ['B', 1]]
  execute 'nnoremap <silent> <Esc>[1;3' . s:suffix . ' <Cmd>call <SID>Paragraph(' . s:direction . ')<CR>'
  execute 'inoremap <silent> <Esc>[1;3' . s:suffix . ' <Cmd>call <SID>Paragraph(' . s:direction . ')<CR>'
  execute 'xnoremap <silent> <Esc>[1;3' . s:suffix . ' <Cmd>call <SID>Paragraph(' . s:direction . ')<CR>'
  execute 'nnoremap <silent> <Esc>[1;4' . s:suffix . ' v<Cmd>call <SID>Paragraph(' . s:direction . ')<CR>'
  execute 'inoremap <silent> <Esc>[1;4' . s:suffix . ' <C-o>v<Cmd>call <SID>Paragraph(' . s:direction . ')<CR>'
  execute 'xnoremap <silent> <Esc>[1;4' . s:suffix . ' <Cmd>call <SID>Paragraph(' . s:direction . ')<CR>'
  for s:map in ['nnoremap', 'xnoremap']
    execute s:map . ' <silent> <Esc>[1;7' . s:suffix . ' <Cmd>call <SID>Expand(' . (s:direction > 0) . ')<CR>'
  endfor
  execute 'inoremap <silent> <Esc>[1;7' . s:suffix . ' <C-o><Cmd>call <SID>Expand(' . (s:direction > 0) . ')<CR>'
  for [s:modifier, s:duplicate] in [[13, 0], [15, 1]]
    for s:map in ['nnoremap', 'xnoremap', 'inoremap']
      execute s:map . ' <silent> <Esc>[1;' . s:modifier . s:suffix .
            \ ' <Cmd>call <SID>Lines(' . s:direction . ',' . s:duplicate . ')<CR>'
    endfor
  endfor
endfor
for [s:open, s:close] in [['(', ')'], ['[', ']'], ['{', '}'], ["'", "'"], ['"', '"'], ['`', '`']]
  execute 'xnoremap <silent> ' . s:open . ' <Cmd>call <SID>Wrap(' . string(s:open) . ',' . string(s:close) . ')<CR>'
endfor

" Invalidate expansion history on unrelated movements, even if the cursor later returns.
augroup text_editing_history
  autocmd!
  autocmd CursorMoved,CursorMovedI,TextChanged,TextChangedI *
        \ if get(b:, 'text_editing_snapshot', []) !=# s:Snapshot() |
        \ let b:text_editing_stack = [] | endif
augroup END

" Vim may decode standard modified arrows before matching a literal escape sequence, depending
" on the terminal's capability replies. Accept both representations.
for [s:key, s:direction] in [['Up', -1], ['Down', 1]]
  for s:map in ['nnoremap', 'inoremap', 'xnoremap']
    execute s:map . ' <silent> <M-' . s:key . '> <Cmd>call <SID>Paragraph(' . s:direction . ')<CR>'
    let s:enter = s:map ==# 'nnoremap' ? 'v' : s:map ==# 'inoremap' ? '<C-o>v' : ''
    execute s:map . ' <silent> <M-S-' . s:key . '> ' . s:enter . '<Cmd>call <SID>Paragraph(' . s:direction . ')<CR>'
    let s:enter = s:map ==# 'inoremap' ? '<C-o>' : ''
    execute s:map . ' <silent> <C-M-' . s:key . '> ' . s:enter . '<Cmd>call <SID>Expand(' . (s:direction > 0) . ')<CR>'
  endfor
endfor
