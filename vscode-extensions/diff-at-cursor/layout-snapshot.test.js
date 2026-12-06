const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { debuggingPort } = require('./layout-snapshot');

test('endpoint discovery follows the active profile back to its random port', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'blame-port-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  await fs.writeFile(path.join(root, 'DevToolsActivePort'), '54321\n/devtools/browser/test\n');
  const context = {globalStorageUri: {fsPath: path.join(root, 'User/profiles/custom/globalStorage/extension')}};
  assert.equal(await debuggingPort(context), 54321);
});

test('an invalid stale port cannot be used as a debugging endpoint', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'blame-port-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  await fs.writeFile(path.join(root, 'DevToolsActivePort'), '-1\n');
  // A valid ancestor takes precedence over a malformed nested discovery file.
  await fs.mkdir(path.join(root, 'User'));
  await fs.writeFile(path.join(root, 'User/DevToolsActivePort'), '70000\n');
  await fs.writeFile(path.join(root, 'DevToolsActivePort'), '54322\n');
  assert.equal(await debuggingPort({globalStorageUri: {fsPath: path.join(root, 'User/globalStorage/extension')}}), 54322);
});
