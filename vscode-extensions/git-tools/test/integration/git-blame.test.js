const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { git, blame, revisionPair } = require('../../src/git/blame');

test('blame maps unsaved lines, root commits, renames and historical line positions', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'blame-test-'));

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await git(root, ['init']);
  await git(root, ['config', 'user.name', 'Test Author']);
  await git(root, ['config', 'user.email', 'test@example.com']);
  const commit = async () => {
    await git(root, ['add', '.']);
    await git(root, ['commit', '-m', 'Change']);
  };

  await fs.writeFile(path.join(root, 'old name.txt'), 'one\ntwo\nthree\nfour\nfive\n');
  await commit();
  let data = await blame(path.join(root, 'old name.txt'), 'one\ntwo\nthree\nfour\nfive\n');

  assert.equal((await revisionPair(root, data.lines[0])).before, '');
  await git(root, ['mv', 'old name.txt', 'new name.txt']);
  await fs.writeFile(path.join(root, 'new name.txt'), 'one\nchanged\nthree\nfour\nfive\n');
  await commit();
  data = await blame(path.join(root, 'new name.txt'), 'unsaved\none\nchanged\nthree\nfour\nfive\n');
  assert.match(data.lines[0].commit, /^0+$/);
  assert.equal(data.lines[2].originalLine, 1);
  const pair = await revisionPair(root, data.lines[2]);

  assert.equal(pair.before, 'one\ntwo\nthree\nfour\nfive\n');
  assert.equal(pair.after, 'one\nchanged\nthree\nfour\nfive\n');
  assert.equal((await revisionPair(root, data.lines[1])).before, '');
});

test('files absent from HEAD are entirely uncommitted, including staged additions and empty repositories', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'blame-untracked-'));

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await git(root, ['init']);
  const file = path.join(root, 'new.txt');

  await fs.writeFile(file, 'one\ntwo\n');
  const check = async () => {
    const data = await blame(file, 'unsaved\none\ntwo\n');

    assert.equal(data.lines.length, 3);
    assert.ok(data.lines.every((line) => /^0+$/.test(line.commit)));
  };

  await check();
  await git(root, [
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    'commit',
    '--allow-empty',
    '-m',
    'Initial',
  ]);
  await check();
  await git(root, ['add', 'new.txt']);
  await check();
});
