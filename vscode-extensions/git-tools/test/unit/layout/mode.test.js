const test = require('node:test');
const assert = require('node:assert/strict');
const { resolve } = require('../../../src/layout/mode');
const { create } = require('../../../src/layout/renderer');

function configuration(settings = {}) {
  return { workspace: { getConfiguration: () => ({
    get: (name, fallback) => settings[name] ?? fallback,
  }) } };
}

test('inline is the default regardless of sidebar automation', () => {
  for (const [settings, expected] of [
    [{}, 'inline'],
    [{ autoHideSidebar: false }, 'inline'],
    [{ autoHideSidebar: true }, 'inline'],
    [{ autoHideSidebar: true, blameLayout: 'inline' }, 'inline'],
    [{ autoHideSidebar: false, blameLayout: 'gutter' }, 'gutter'],
    [{ autoHideSidebar: true, blameLayout: 'gutter' }, 'gutter'],
  ]) assert.equal(resolve(configuration(settings)), expected);
});

test('inline mode never creates a renderer service, including with sidebar automation', async () => {
  for (const settings of [{}, { autoHideSidebar: true }, { autoHideSidebar: true, blameLayout: 'inline' }]) {
    const renderer = create(configuration(settings), {}, () => assert.fail('renderer initialised'));
    await renderer.prepare();
    await (await renderer.freeze())();
    assert.equal(await renderer.setBlameDocuments([{ uri: 'file:test' }]), false);
    await renderer.dispose();
  }
});

test('renderer services are lazy and disposed across layout changes', async () => {
  const settings = { blameLayout: 'gutter' };
  const calls = [];
  const renderer = create(configuration(settings), {}, () => {
    calls.push('create');
    return {
      prepare: async () => calls.push('prepare'),
      freeze: async () => { calls.push('freeze'); return async () => calls.push('release'); },
      setBlameDocuments: async () => { calls.push('documents'); return true; },
      dispose: async () => calls.push('dispose'),
    };
  });
  assert.deepEqual(calls, []);
  await renderer.prepare();
  await (await renderer.freeze())();
  assert.equal(await renderer.setBlameDocuments([]), true);
  settings.blameLayout = 'inline';
  await renderer.dispose();
  await renderer.prepare();
  await (await renderer.freeze())();
  assert.deepEqual(calls, ['create', 'prepare', 'freeze', 'release', 'documents', 'dispose']);
  settings.blameLayout = 'gutter';
  await renderer.prepare();
  await renderer.dispose();
  assert.deepEqual(calls.slice(-3), ['create', 'prepare', 'dispose']);
});
