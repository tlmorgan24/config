const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { ReplacementForest, predecessor } = require('../../src/history/block-history');
const { git, blame } = require('../../src/git/blame');
const { lines } = require('../../src/git/patches');

function attribution(commit, text, start = 0) {
  return lines(text).map((_, i) => ({
    commit: commit.repeat(40),
    filename: 'file.txt',
    originalLine: start + i,
  }));
}

const value = (commit, text, start = 0) => ({
  text,
  disk: text,
  blame: attribution(commit, text, start),
});

async function tree() {
  const a = 'A1\nA2\nA3\n';
  const d = 'D1\nD2\n';
  const forest = await ReplacementForest.create(a + d, a + d, [
    ...attribution('a', a),
    ...attribution('d', d),
  ]);
  const load = async (node) =>
    ({
      a: {
        text: 'B1\nB2\nC\n',
        blame: [...attribution('b', 'B1\nB2\n'), ...attribution('c', 'C\n')],
      },
      b: {
        text: 'b1\nb2\nb3\n',
        blame: [
          ...attribution('1', 'b1\n'),
          ...attribution('2', 'b2\n'),
          ...attribution('3', 'b3\n'),
        ],
      },
      c: value('4', 'old C\n'),
      d: value('5', 'old D\n'),
    })[node.blame[0]?.commit[0]];

  return { forest, load, a, d };
}

test('nested Left divides blocks and Right on any grandchild restores their shared parent', async () => {
  for (const line of [0, 1, 2]) {
    const { forest, load, a, d } = await tree();

    await forest.left(0, load);
    assert.equal(forest.text(), 'B1\nB2\nC\n' + d);
    await forest.left(0, load);
    assert.equal(forest.text(), 'b1\nb2\nb3\nC\n' + d);
    assert.equal(forest.leaves().length, 5);
    forest.right(line);
    assert.equal(forest.text(), 'B1\nB2\nC\n' + d);
    forest.right(0);
    assert.equal(forest.text(), a + d);
  }
});

test('Right on sibling C restores all of A while B is still subdivided', async () => {
  const { forest, load, a, d } = await tree();

  await forest.left(0, load);
  await forest.left(0, load);
  forest.right(3);
  assert.equal(forest.text(), a + d);
  assert.equal(forest.roots[0].children, undefined);
});

test('top-level roots have independent trees and follow earlier line-count changes', async () => {
  const { forest, load, a } = await tree();

  await forest.left(3, load);
  assert.equal(forest.text(), a + 'old D\n');
  await forest.left(0, load);
  await forest.left(0, load);
  assert.equal(forest.text(), 'b1\nb2\nb3\nC\nold D\n');
  forest.right(3);
  assert.equal(forest.text(), a + 'old D\n');
  forest.right(3);
  assert.equal(forest.text(), a + 'D1\nD2\n');
});

test('empty replacements retain an anchor and Right restores the vanished block', async () => {
  const { forest, a, d } = await tree();

  await forest.left(0, async () => ({ text: '', blame: [] }));
  assert.equal(forest.text(), d);
  assert.equal(forest.target(0).node.text, '');
  forest.right(0);
  assert.equal(forest.text(), a + d);
  await forest.left(3, async () => ({ text: '', blame: [] }));
  assert.equal(forest.text(), a);
  forest.right(3);
  assert.equal(forest.text(), a + d);
});

test('returning one dirty block preserves the saved/unsaved distinction in its neighbours', async () => {
  const text = 'local A\nD1\nD2\n';
  const disk = 'saved A\nD1\nD2\n';
  const forest = await ReplacementForest.create(text, disk, [
    ...attribution('0', 'local A\n'),
    ...attribution('d', 'D1\nD2\n'),
  ]);

  await forest.left(1, async () => value('5', 'older D\n'));
  assert.equal(forest.text(), 'local A\nolder D\n');
  assert.equal(forest.disk(), 'saved A\nolder D\n');
  forest.right(1);
  assert.equal(forest.text(), text);
  assert.equal(forest.disk(), disk);
  await forest.left(0, async () => value('a', 'committed A\n'));
  assert.equal(forest.disk(), 'committed A\nD1\nD2\n');
  forest.right(0);
  assert.equal(forest.text(), text);
  assert.equal(forest.disk(), disk);
});

test('a typed edit discards its enclosing forward tree but preserves an independent root', async () => {
  const { forest, load } = await tree();

  await forest.left(3, load);
  await forest.left(0, load);
  await forest.left(0, load);
  const edited = 'typed\nb2\nb3\nC\nold D\n';
  const data = [...attribution('0', 'typed\n'), ...forest.attribution().slice(1)];

  await forest.reconcile(edited, forest.disk(), data);
  assert.equal(forest.text(), edited);
  assert.equal(forest.right(0), undefined);
  assert.ok(!JSON.stringify(forest).includes('A1'));
  assert.ok(!JSON.stringify(forest).includes('B1'));
  // The unrelated root can still return to its original contents.
  forest.right(4);
  assert.equal(forest.text(), 'typed\nb2\nb3\nC\nD1\nD2\n');
  await forest.left(0, (node) => node.localBefore);
  assert.equal(forest.text(), 'b1\nb2\nb3\nC\nD1\nD2\n');
  forest.right(0);
  assert.equal(forest.text(), 'typed\nb2\nb3\nC\nD1\nD2\n');
});

test('editing B prunes its ancestors while an expanded sibling C keeps its own return path', async () => {
  const { forest, load } = await tree();

  await forest.left(0, load);
  await forest.left(2, load);
  await forest.left(0, load);
  assert.equal(forest.text(), 'b1\nb2\nb3\nold C\nD1\nD2\n');
  const text = forest.text().replace('b1', 'typed');

  await forest.reconcile(text, forest.disk(), [
    ...attribution('0', 'typed\n'),
    ...forest.attribution().slice(1),
  ]);
  assert.equal(forest.right(0), undefined);
  forest.right(3);
  assert.equal(forest.text(), 'typed\nb2\nb3\nC\nD1\nD2\n');
  assert.equal(forest.right(3), undefined, 'C can no longer restore its discarded ancestor A');
  assert.ok(!JSON.stringify(forest).includes('A1'));
  assert.ok(!JSON.stringify(forest).includes('B1'));
});

test('serialisation preserves a forest with nested and independent replacements', async () => {
  const { forest, load, a } = await tree();

  await forest.left(3, load);
  await forest.left(0, load);
  await forest.left(0, load);
  const restored = new ReplacementForest(JSON.parse(JSON.stringify(forest.roots)));

  restored.right(3);
  assert.equal(restored.text(), a + 'old D\n');
  restored.right(3);
  assert.equal(restored.text(), a + 'D1\nD2\n');
});

async function repository(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'block-history-')));

  t.after(() => fs.rm(root, { force: true, recursive: true }));
  await git(root, ['init', '-q', '-b', 'main']);
  const file = path.join(root, 'file.txt');
  const commit = async (text, name) => {
    await fs.writeFile(file, text);
    await git(root, ['add', '.']);
    await git(root, [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '-qm',
      name,
    ]);

    return (await git(root, ['rev-parse', 'HEAD'])).trim();
  };

  return { root, file, commit };
}

test('real Git: a predecessor splits into historical blame and can recurse by each line owner', async (t) => {
  const r = await repository(t);
  const first = await r.commit('one\ntwo\nend\n', 'Initial');
  const second = await r.commit('one\nchanged two\nend\n', 'Change two');
  const third = await r.commit('all new one\nall new two\nend\n', 'Replace both');
  const text = await fs.readFile(r.file, 'utf8');
  const data = await blame(r.file, text);
  const forest = await ReplacementForest.create(text, text, data.lines);
  const load = (node) => predecessor(r.root, node);

  await forest.left(0, load);
  assert.equal(forest.text(), 'one\nchanged two\nend\n');
  assert.equal(forest.attribution()[0].commit, first);
  assert.equal(forest.attribution()[1].commit, second);
  assert.equal(forest.attribution()[0].historicalRevision, second);
  await forest.left(1, load);
  assert.equal(forest.text(), 'one\ntwo\nend\n');
  assert.equal(forest.attribution()[1].commit, first);
  forest.right(1);
  assert.equal(forest.text(), 'one\nchanged two\nend\n');
  forest.right(0);
  assert.equal(forest.text(), text);
  assert.equal((await git(r.root, ['rev-parse', 'HEAD'])).trim(), third);
});

test('real Git: inserted blocks disappear and root-commit blocks have an empty predecessor', async (t) => {
  const r = await repository(t);

  await r.commit('top\nbottom\n', 'Initial');
  await r.commit('top\ninserted\nbottom\n', 'Insert');
  const text = await fs.readFile(r.file, 'utf8');
  const data = await blame(r.file, text);
  const forest = await ReplacementForest.create(text, text, data.lines);

  await forest.left(1, (node) => predecessor(r.root, node));
  assert.equal(forest.text(), 'top\nbottom\n');
  forest.right(1);
  assert.equal(forest.text(), text);
  await forest.left(0, (node) => predecessor(r.root, node));
  assert.equal(forest.text(), 'inserted\nbottom\n');
  forest.right(0);
  assert.equal(forest.text(), text);
});

test('real Git: uncommitted blocks revert to HEAD without touching the neighbouring block', async (t) => {
  const r = await repository(t);

  await r.commit('top\nbefore\nbottom\n', 'Initial');
  const text = 'top\nlocal one\nlocal two\nbottom\n';
  const data = await blame(r.file, text);
  const forest = await ReplacementForest.create(
    text,
    await fs.readFile(r.file, 'utf8'),
    data.lines,
  );

  await forest.left(1, (node) => predecessor(r.root, node));
  assert.equal(forest.text(), 'top\nbefore\nbottom\n');
  forest.right(1);
  assert.equal(forest.text(), text);
});

test('real Git: predecessor paths follow renames', async (t) => {
  const r = await repository(t);

  await r.commit('top\nold\nbottom\nmore context\n', 'Initial');
  await git(r.root, ['mv', 'file.txt', 'renamed.txt']);
  const file = path.join(r.root, 'renamed.txt');

  await fs.writeFile(file, 'top\nnew\nbottom\nmore context\n');
  await git(r.root, ['add', '.']);
  await git(r.root, [
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    'commit',
    '-qm',
    'Rename and replace',
  ]);
  const text = await fs.readFile(file, 'utf8');
  const data = await blame(file, text);
  const forest = await ReplacementForest.create(text, text, data.lines);

  await forest.left(1, (node) => predecessor(r.root, node));
  assert.equal(forest.text(), 'top\nold\nbottom\nmore context\n');
  forest.right(1);
  assert.equal(forest.text(), text);
});

test('an ambiguous partial many-to-many replacement leaves the forest unchanged', async (t) => {
  const r = await repository(t);

  await r.commit('old one\nold two\nold three\n', 'Initial');
  await r.commit('new one\nnew two\n', 'Replace');
  await r.commit('later one\nnew two\n', 'Change first');
  const text = await fs.readFile(r.file, 'utf8');
  const data = await blame(r.file, text);
  const forest = await ReplacementForest.create(text, text, data.lines);

  await assert.rejects(
    forest.left(1, (node) => predecessor(r.root, node)),
    /cannot be isolated/,
  );
  assert.equal(forest.text(), text);
  assert.equal(forest.active(), false);
});

for (const [oldText, newText] of [
  ['old', 'new'],
  ['old\r\n', 'new\r\n'],
]) {
  test(`predecessors retain ${oldText.endsWith('\n') ? 'CRLF' : 'a missing final newline'}`, async (t) => {
    const r = await repository(t);

    await r.commit(oldText, 'Initial');
    await r.commit(newText, 'Replace');
    const data = await blame(r.file, newText);
    const forest = await ReplacementForest.create(newText, newText, data.lines);

    await forest.left(0, (node) => predecessor(r.root, node));
    assert.equal(forest.text(), oldText);
    forest.right(0);
    assert.equal(forest.text(), newText);
  });
}
