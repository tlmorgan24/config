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
  const editor = document => {
    const events = {};
    const calls = [];
    let width = 10;
    const instance = {
      document,
      getModel() { return { uri: { toString: () => this.document } }; },
      getRawOptions: () => ({ lineDecorationsWidth: width }),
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
  const originalUpdate = first.updateOptions;
  install('gutters', {
    listCodeEditors: () => editors,
    onCodeEditorAdd: event(callbacks, 'add'),
    onCodeEditorRemove: event(callbacks, 'remove'),
  }, environment);
  return { api: environment.gutters, environment, editor, first, originalUpdate };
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
