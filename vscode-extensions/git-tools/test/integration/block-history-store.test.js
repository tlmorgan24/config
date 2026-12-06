const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { ReplacementForest } = require('../../src/history/block-history');
const { BlockHistoryStore } = require('../../src/history/block-history-store');
const { git } = require('../../src/git/commands');

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'blame-store-'));

  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'file.txt');
  const store = new BlockHistoryStore(directory);
  const forest = new ReplacementForest([
    {
      text: 'local work\n',
      disk: 'saved work\n',
      blame: [{ commit: '0'.repeat(40), filename: 'file.txt', originalLine: 0 }],
    },
  ]);
  const model = { root: directory, head: 'a'.repeat(40), forest };
  const next = new ReplacementForest(JSON.parse(JSON.stringify(forest.roots)));

  await next.left(0, async () => ({
    text: 'older\n',
    blame: [{ commit: 'b'.repeat(40), filename: 'file.txt', originalLine: 0 }],
  }));
  let buffer = forest.text();
  const document = { uri: { fsPath: file }, getText: () => buffer };

  await fs.writeFile(file, forest.disk());
  await git(directory, ['init', '-q', '-b', 'main']);
  await git(directory, ['add', '.']);
  await git(directory, [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
    'commit', '-qm', 'Initial',
  ]);
  model.head = (await git(directory, ['rev-parse', 'HEAD'])).trim();

  return {
    directory,
    file,
    store,
    model,
    next,
    document,
    buffer: (value) => {
      buffer = value;
    },
  };
}

test('an interrupted write reaching the editor resumes the desired forest', async (t) => {
  const h = await fixture(t);

  await h.store.prepare(h.file, h.model, h.next);
  await fs.writeFile(h.file, h.next.disk());
  h.buffer(h.next.text());
  const resumed = await new BlockHistoryStore(h.directory).get(h.document);

  assert.equal(resumed.forest.text(), 'older\n');
  resumed.forest.right(0);
  assert.equal(resumed.forest.text(), 'local work\n');
  assert.equal(resumed.forest.disk(), 'saved work\n');
  assert.ok(!JSON.parse(await fs.readFile(h.store.filename(h.file))).pending);
});

test('an interrupted write before replacement retains the original working state', async (t) => {
  const h = await fixture(t);

  await h.store.prepare(h.file, h.model, h.next);
  const resumed = await new BlockHistoryStore(h.directory).get(h.document);

  assert.equal(resumed.forest.text(), 'local work\n');
  await assert.rejects(fs.stat(h.store.filename(h.file)), { code: 'ENOENT' });
});

test('an interrupted final restoration removes the obsolete snapshot on recovery', async (t) => {
  const h = await fixture(t);
  const restored = new ReplacementForest(JSON.parse(JSON.stringify(h.next.roots)));

  restored.right(0);
  await h.store.prepare(h.file, { ...h.model, forest: h.next }, restored);
  const resumed = await new BlockHistoryStore(h.directory).get(h.document);

  assert.equal(resumed.forest.text(), 'local work\n');
  await assert.rejects(fs.stat(h.store.filename(h.file)), { code: 'ENOENT' });
});

test('an incompatible interrupted snapshot is discarded without changing editor or disk contents', async (t) => {
  const h = await fixture(t);

  await h.store.prepare(h.file, h.model, h.next);
  await fs.writeFile(h.file, h.next.disk());
  assert.equal(await new BlockHistoryStore(h.directory).get(h.document), undefined);
  assert.equal(h.document.getText(), 'local work\n');
  assert.equal(await fs.readFile(h.file, 'utf8'), h.next.disk());
  await assert.rejects(fs.stat(h.store.filename(h.file)), { code: 'ENOENT' });
});

test('resetting a repository removes its block sessions and leaves other repositories alone', async (t) => {
  const h = await fixture(t);
  const other = await fixture(t);

  h.store.models.set(h.file, h.model);
  await h.store.prepare(h.file, h.model, h.next);
  await h.store.prepare(other.file, other.model, other.next);
  h.store.invalidate(h.directory);
  await assert.rejects(h.store.current(h.model), { code: 'HISTORY_CHANGED' });
  await h.store.reset(h.directory);
  assert.equal(await h.store.get(h.document), undefined);
  await assert.rejects(fs.stat(h.store.filename(h.file)), { code: 'ENOENT' });
  assert.ok(await fs.stat(h.store.filename(other.file)));
  assert.equal(h.document.getText(), 'local work\n');
  assert.equal(await fs.readFile(h.file, 'utf8'), 'saved work\n');
});

test('a structurally invalid forest is discarded before it can break navigation', async (t) => {
  const h = await fixture(t);
  await h.store.write(h.file, {
    file: h.file, root: h.directory, head: h.model.head,
    roots: [{ text: 'old\n', disk: 'old\n', blame: [null] }],
  });

  assert.equal(await new BlockHistoryStore(h.directory).get(h.document), undefined);
  assert.equal(h.document.getText(), 'local work\n');
  await assert.rejects(fs.stat(h.store.filename(h.file)), { code: 'ENOENT' });
});
