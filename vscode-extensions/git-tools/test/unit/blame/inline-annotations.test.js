const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../../../src/blame/inline-annotations');

for (const lineNumbers of [0, 1, 2, 3]) {
  test(`sticky refresh restores line-number style ${lineNumbers} after applying and clearing blame`, () => {
    const events = [];
    const options = { lineNumbers, tabSize: 4, cursorStyle: 2 };
    const editor = {
      document: { uri: {}, lineCount: 1 },
      get options() { return options; },
      set options(value) {
        Object.assign(options, value);
        events.push({ options: value });
      },
      setDecorations(type, entries) { events.push({ entries }); },
    };
    let sticky = true;
    const annotations = create({
      workspace: {
        getConfiguration: () => ({
          get: (name, fallback) => name === 'stickyScroll.enabled' ? sticky : fallback,
          update() { assert.fail('refreshing must never write settings'); },
        }),
      },
      window: {
        activeColorTheme: { kind: 2 },
        createTextEditorDecorationType: () => ({ dispose() {} }),
      },
      TextEditorLineNumbersStyle: { Off: 0, On: 1, Relative: 2, Interval: 3 },
      ColorThemeKind: { Dark: 2, HighContrast: 3 },
      ThemeColor: class {},
      Range: class {},
      MarkdownString: class {},
    });
    const state = { lines: [] };
    const expected = [
      { options: { lineNumbers: lineNumbers === 3 ? 1 : 3 } },
      { options: { lineNumbers } },
    ];
    annotations.paint(editor, state, false);
    assert.deepEqual(events, [], 'preparing hidden annotations must not change editor options');
    annotations.paint(editor, state);
    assert.ok(events.slice(0, -2).every(event => event.entries.length === 1));
    assert.deepEqual(events.slice(-2), expected, 'refresh only after publishing all attachments');
    assert.deepEqual(options, { lineNumbers, tabSize: 4, cursorStyle: 2 });
    events.length = 0;
    annotations.paint(editor, state);
    assert.deepEqual(events, [], 'unchanged paints must not refresh again');
    annotations.clear(editor, state);
    assert.ok(events.slice(0, -2).every(event => event.entries.length === 0));
    assert.deepEqual(events.slice(-2), expected, 'refresh only after clearing all attachments');
    events.length = 0;
    annotations.clear(editor, state);
    assert.deepEqual(events, [], 'already cleared annotations must not refresh again');
    sticky = false;
    annotations.paint(editor, state);
    annotations.clear(editor, state);
    assert.ok(events.length > 0);
    assert.ok(events.every(event => 'entries' in event), 'skip option changes when sticky scroll is disabled');
    annotations.dispose();
  });
}
