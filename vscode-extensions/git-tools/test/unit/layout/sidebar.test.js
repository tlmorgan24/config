const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../../../src/layout/sidebar');

test('sidebar hiding defaults to disabled', async () => {
  const calls = [];
  const sidebar = create({
    workspace: { getConfiguration: () => ({ get: (name, fallback) => fallback }) },
    commands: { executeCommand: async (command) => calls.push(command) },
  });

  assert.equal(sidebar.enabled(), false);
  await sidebar.acquire('blame', true);
  await sidebar.acquire('diff', true);
  await sidebar.release('blame');
  await sidebar.release('diff');
  assert.deepEqual(calls, []);
});

for (const visible of [false, true]) {
  test(`blame and diff share an initially ${visible ? 'visible' : 'hidden'} sidebar`, async () => {
    const calls = [];
    const sidebar = create({
      workspace: { getConfiguration: () => ({ get: () => true }) },
      commands: {
        executeCommand: async (command) => {
          calls.push(command);
        },
      },
    });

    await sidebar.acquire('blame', visible);
    await sidebar.acquire('diff', false);
    await sidebar.release('blame');
    assert.ok(!calls.includes('workbench.action.focusSideBar'));
    await sidebar.acquire('blame', false);
    await sidebar.release('diff');
    assert.ok(!calls.includes('workbench.action.focusSideBar'));
    await sidebar.release('blame');
    assert.equal(
      calls.filter((command) => command === 'workbench.action.focusSideBar').length,
      visible ? 1 : 0,
    );
  });
}

test('a pending release hands sidebar ownership to the next view without reopening it', async () => {
  const calls = [];
  const sidebar = create({
    workspace: { getConfiguration: () => ({ get: () => true }) },
    commands: {
      executeCommand: async (command) => {
        calls.push(command);
      },
    },
  });

  await sidebar.acquire('blame', true);
  await Promise.all([sidebar.release('blame'), sidebar.acquire('diff', false)]);
  assert.deepEqual(calls, ['workbench.action.closeSidebar']);
  await sidebar.release('diff');
  assert.equal(calls.at(-2), 'workbench.action.focusSideBar');
});

test('disabling sidebar automation restores a sidebar hidden by the current view', async () => {
  let enabled = true;
  const calls = [];
  const sidebar = create({
    workspace: { getConfiguration: () => ({ get: () => enabled }) },
    commands: { executeCommand: async (command) => calls.push(command) },
  });
  await sidebar.acquire('blame', true);
  enabled = false;
  await sidebar.acquire('blame', true);
  assert.deepEqual(calls, ['workbench.action.closeSidebar',
    'workbench.action.focusSideBar', 'workbench.action.focusActiveEditorGroup']);
});
