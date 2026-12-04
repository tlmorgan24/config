import { expect, test } from 'claude-code/testing'

test('wrapping a paragraph clears the selection and continues after the closing mark', async ($, on) => {
  let box = { text: 'first\n\nsecond', cursor: 0 }
  on('prompt.read', () => ({ value: box }))
  on('prompt.fill', (_$, e) => {
    box = { text: e.text, cursor: e.cursor ?? e.text.length }
    return { ...box, isFilled: true }
  })
  on('prompt.paint', () => ({ value: { isPainted: true } }))
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Box } = $.ui.resolve(e)
    return <Box />
  })
  on('ui.toast', () => ({ value: undefined }))
  const requests: unknown[] = []
  on('process.run', (_$, e) => {
    const request = JSON.parse(e.init?.stdin ?? '{}')
    requests.push(request)
    return { value: { exitCode: 0, stdout: JSON.stringify(request.operation === 'paragraph' ? 5 : [0, 5]),
      stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('prompt.edit', (_$, e) => {
    box = { text: e.text.slice(0, e.start) + e.inputText + e.text.slice(e.end),
      cursor: e.start + e.inputText.length }
    return box
  })
  const ui = await $.ui.mount({ plugin: 'prompt-select', surface: 'terminal',
    component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, maxRows: 20, columns: 80 } })
  await ui.press({ key: 'paragraphSelectDown' })
  expect(box.cursor).toBe(5)
  const wrapped = await $.prompt.edit({ origin: { kind: 'composer' }, text: box.text,
    cursor: box.cursor, key: { key: '[' }, start: 5, end: 5, inputText: '[' })
  expect(wrapped.text).toBe('[first]\n\nsecond')
  expect(wrapped.cursor).toBe(7)
  expect(wrapped.decorations ?? []).toEqual([])
  const typed = await $.prompt.edit({ origin: { kind: 'composer' }, text: wrapped.text,
    cursor: wrapped.cursor, key: { key: 'X' }, start: 7, end: 7, inputText: 'X' })
  expect(typed.text).toBe('[first]X\n\nsecond')
  expect(requests).toEqual([{ text: 'first\n\nsecond', cursor: 0, anchor: null,
    language: 'markdown', operation: 'paragraph', direction: 1 }])
})

test('repeated expansion/shrink returns to the original cursor and ignores stale parser replies', async ($, on) => {
  let box = { text: '([hello])', cursor: 4 }
  let stale = false
  on('prompt.read', () => ({ value: box }))
  on('prompt.fill', (_$, e) => {
    box = { text: e.text, cursor: e.cursor ?? e.text.length }
    return { ...box, isFilled: true }
  })
  on('prompt.paint', () => ({ value: { isPainted: true } }))
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Box } = $.ui.resolve(e)
    return <Box />
  })
  on('ui.toast', () => ({ value: undefined }))
  on('process.run', (_$, e) => {
    const request = JSON.parse(e.init?.stdin ?? '{}')
    const result = request.anchor === null ? [2, 7] : [1, 8]
    if (stale) box = { text: 'a new draft', cursor: 11 }
    return { value: { exitCode: 0, stdout: JSON.stringify(result), stderr: '',
      isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const ui = await $.ui.mount({ plugin: 'prompt-select', surface: 'terminal',
    component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, maxRows: 20, columns: 80 } })
  await ui.press({ key: 'wrapExpand' })
  expect(box.cursor).toBe(7)
  await ui.press({ key: 'wrapExpand' })
  expect(box.cursor).toBe(8)
  await ui.press({ key: 'wrapShrink' })
  expect(box.cursor).toBe(7)
  await ui.press({ key: 'wrapShrink' })
  expect(box.cursor).toBe(4)
  stale = true
  await ui.press({ key: 'wrapExpand' })
  expect(box).toEqual({ text: 'a new draft', cursor: 11 })
})


test('wrapping a reversed multiline Unicode selection removes sentinels and clears selection', async ($, on) => {
  on('prompt.edit', (_$, e) => ({
    text: e.text.slice(0, e.start) + e.inputText + e.text.slice(e.end),
    cursor: e.start + e.inputText.length,
  }))
  const selected = await $.prompt.edit({ origin: { kind: 'composer' }, text: '界\n😀',
    cursor: 4, key: { key: 'left', shift: true, meta: true }, start: 0, end: 0, inputText: '' })
  const wrapped = await $.prompt.edit({ origin: { kind: 'composer' }, text: selected.text,
    cursor: selected.cursor, key: { key: '[' }, start: selected.cursor, end: selected.cursor, inputText: '[' })
  expect(wrapped.text).toBe('[界\n😀]')
  expect(wrapped.cursor).toBe(6)
  expect(wrapped.decorations ?? []).toEqual([])
  const typed = await $.prompt.edit({ origin: { kind: 'composer' }, text: wrapped.text,
    cursor: wrapped.cursor, key: { key: 'X' }, start: 6, end: 6, inputText: 'X' })
  expect(typed.text).toBe('[界\n😀]X')
})
