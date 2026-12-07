const test = require('node:test');
const assert = require('node:assert/strict');
const install = require('../../../src/layout/editor-gutters');

function harness() {
  const environment = {};
  const callbacks = {};
  const editors = [];
  const event = (owner, name) => handler => {
    owner[name] = handler;
    return { dispose: () => delete owner[name] };
  };
  const editor = (document, inDiffEditor = false) => {
    const events = {};
    const calls = [];
    let width = 10;
    const instance = {
      document,
      getModel() { return { uri: { toString: () => this.document } }; },
      getRawOptions: () => ({ lineDecorationsWidth: width, inDiffEditor }),
      updateOptions(options) { if ('lineDecorationsWidth' in options) width = options.lineDecorationsWidth; },
      setDecorationsByType(...args) { calls.push(['full', ...args]); },
      setDecorationsByTypeFast(...args) { calls.push(['fast', ...args]); },
      onDidChangeModel: event(events, 'model'),
      switchTo(document) { this.document = document; events.model?.(); },
      width: () => width,
      calls,
    };
    editors.push(instance);
    callbacks.add?.(instance);
    return instance;
  };
  const first = editor('file:a');
  let active = first;
  let layoutRequests = 0;
  const sidebarChanges = [];
  const editorService = {
    onDidActiveEditorChange: event(callbacks, 'active'),
  };
  const originalUpdate = first.updateOptions;
  install('gutters', {
    listCodeEditors: () => editors,
    onCodeEditorAdd: event(callbacks, 'add'),
    onCodeEditorRemove: event(callbacks, 'remove'),
    getActiveCodeEditor: () => active,
    editorService,
  }, environment, () => {
    layoutRequests++;
    return { setPartHidden: (hidden, part) => sidebarChanges.push({ hidden, part }) };
  });
  return {
    api: environment.gutters, environment, editor, first, originalUpdate,
    sidebarChanges, editorService, layoutRequests: () => layoutRequests,
    focus(instance) { active = instance; callbacks.active?.(); },
  };
}

test('gutter width follows each editor model synchronously and honours later settings changes', () => {
  const h = harness();
  h.api.setDocuments([{ uri: 'file:a', width: '43ch', keys: [] }]);
  assert.equal(h.first.width(), '43ch');
  const second = h.editor('file:b');
  assert.equal(second.width(), 10, 'a split editor showing another file keeps its own width');
  h.first.updateOptions({ lineDecorationsWidth: 20 });
  assert.equal(h.first.width(), '43ch');
  h.first.switchTo('file:b');
  assert.equal(h.first.width(), 20);
  second.switchTo('file:a');
  assert.equal(second.width(), '43ch');
  h.api.dispose();
  assert.equal(h.first.updateOptions, h.originalUpdate);
  assert.equal(second.width(), 10);
  assert.equal(h.environment.gutters, undefined);
});

test('cached decorations return within the model-change callback, including host-prefixed keys', () => {
  const h = harness();
  h.api.setDocuments([{ uri: 'file:a', width: '43ch', keys: ['label', 'layout'] }]);
  h.first.setDecorationsByType('extension', 'host-label', [{ range: 'line 1' }]);
  h.first.setDecorationsByTypeFast('host-layout', ['whole file']);
  h.first.switchTo('file:b');
  const before = h.first.calls.length;
  h.first.switchTo('file:a');
  assert.deepEqual(h.first.calls.slice(before), [
    ['full', 'extension', 'host-label', [{ range: 'line 1' }]],
    ['fast', 'host-layout', ['whole file']],
  ]);
  h.api.setDocuments([]);
  const cleared = h.first.calls.length;
  h.first.switchTo('file:b');
  h.first.switchTo('file:a');
  assert.equal(h.first.width(), 10);
  assert.equal(h.first.calls.length, cleared, 'disabled blame must not replay cached labels');
  h.api.dispose();
});

test('diff panes never widen the gutter or receive cached or newly published blame decorations', () => {
  const h = harness();
  h.api.setDocuments([{ uri: 'file:a', width: '43ch', keys: ['label', 'layout'] }]);
  h.first.setDecorationsByType('extension', 'host-label', [{ range: 'line 1' }]);
  h.first.setDecorationsByTypeFast('host-layout', ['whole file']);
  const diff = h.editor('file:a', true);
  assert.equal(diff.width(), 10);
  assert.deepEqual(diff.calls, [], 'opening a diff must not replay the file’s cached blame');
  diff.setDecorationsByType('extension', 'host-label', [{ range: 'line 1' }]);
  diff.setDecorationsByTypeFast('host-layout', ['whole file']);
  assert.deepEqual(diff.calls, [
    ['full', 'extension', 'host-label', []],
    ['fast', 'host-layout', []],
  ]);
  diff.updateOptions({ lineDecorationsWidth: 20 });
  diff.switchTo('git:revision');
  diff.switchTo('file:a');
  assert.equal(diff.width(), 20);
  assert.equal(diff.calls.length, 2, 'model changes in a diff must not replay blame either');
  const before = h.first.calls.length;
  h.first.switchTo('file:b');
  h.first.switchTo('file:a');
  assert.deepEqual(h.first.calls.slice(before), [
    ['full', 'extension', 'host-label', [{ range: 'line 1' }]],
    ['fast', 'host-layout', ['whole file']],
  ], 'clearing a diff must not overwrite the ordinary editor’s cached blame');
  h.api.dispose();
});

test('opt-in sidebar restoration and gutter layout finish within the native model change', () => {
  const h = harness();
  h.api.setDocuments([{ uri: 'file:a', width: '43ch', keys: [], autoHideSidebar: true, restoreSidebar: true }]);
  assert.deepEqual(h.sidebarChanges, [], 'toggles still use the existing captured-frame commands');
  h.first.switchTo('file:b');
  assert.equal(h.first.width(), 10);
  assert.deepEqual(h.sidebarChanges, [{ hidden: false, part: 'workbench.parts.sidebar' }]);
  h.first.switchTo('file:a');
  assert.equal(h.first.width(), '43ch');
  assert.deepEqual(h.sidebarChanges.at(-1), { hidden: true, part: 'workbench.parts.sidebar' });
  h.api.dispose();
});

test('the default path never resolves the sidebar service or changes its visibility', () => {
  const h = harness();
  h.api.setDocuments([{ uri: 'file:a', width: '43ch', keys: [] }]);
  h.first.switchTo('file:b');
  h.first.switchTo('file:a');
  assert.equal(h.layoutRequests(), 0);
  assert.deepEqual(h.sidebarChanges, []);
  h.api.dispose();
});

test('sidebar changes follow focus between split editors and ignore background model changes', () => {
  const h = harness();
  h.api.setDocuments([{ uri: 'file:a', width: '43ch', keys: [], autoHideSidebar: true, restoreSidebar: true }]);
  const second = h.editor('file:b');
  second.switchTo('file:c');
  h.focus(h.first);
  assert.deepEqual(h.sidebarChanges, [], 'background activity must preserve a manually reopened sidebar');
  h.focus(second);
  assert.equal(h.sidebarChanges.at(-1).hidden, false);
  h.focus(h.first);
  assert.equal(h.sidebarChanges.at(-1).hidden, true);
  h.api.dispose();
});

test('blame files share restoration and diff retains sidebar ownership', () => {
  const h = harness();
  h.api.setDocuments([
    { uri: 'file:a', width: '43ch', keys: [], autoHideSidebar: true, restoreSidebar: true },
    { uri: 'file:b', width: '43ch', keys: [], autoHideSidebar: true, restoreSidebar: false },
  ]);
  h.first.switchTo('file:b');
  assert.deepEqual(h.sidebarChanges, [], 'another blame file must retain the hidden sidebar');
  h.editorService.activeTextEditorControl = { getModifiedEditor() {} };
  h.first.switchTo('git:revision');
  assert.deepEqual(h.sidebarChanges, [], 'opening a diff must retain the hidden sidebar');
  h.editorService.activeTextEditorControl = undefined;
  h.first.switchTo('file:c');
  assert.equal(h.sidebarChanges.at(-1).hidden, false);
  h.api.dispose();
});

test('blame opened with a hidden sidebar never requests restoration', () => {
  const h = harness();
  h.api.setDocuments([{ uri: 'file:a', width: '43ch', keys: [], autoHideSidebar: true, restoreSidebar: false }]);
  h.first.switchTo('file:b');
  h.first.switchTo('file:a');
  assert.deepEqual(h.sidebarChanges, []);
  h.api.dispose();
});
