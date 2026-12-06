const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  runGit,
  diffText,
  lines,
  parseHunks,
  stagePlan,
  stageChanges,
  indexState,
  stageHunk,
} = require('../../src/git/patches');

const original = Array.from({ length: 35 }, (_, i) => `line ${i + 1}\n`).join('');
const replace = (text, n, value) => text.replace(`line ${n}\n`, `${value}\n`);

async function hunks(a, b) {
  return parseHunks(await diffText(a, b));
}

async function repository(t, name = 'file.txt') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'historical-hunks-test-'));

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const git = (args, input) => runGit(args, { cwd: root, input });
  const uri = { fsPath: path.join(root, name) };

  await git(['init', '-q']);
  await fs.writeFile(uri.fsPath, original);
  await git(['add', '--', name]);
  await git([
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
    'Initial content',
  ]);

  return { root, git, uri, name };
}

test('hunks preserve insertions, deletions, CRLF and missing final newlines on revert', async () => {
  for (const [a, b] of [
    ['', 'new\n'],
    ['old\n', ''],
    ['a\nb\n', 'a\nx\nb\n'],
    ['a\nb\n', 'a\n'],
    ['a', 'b'],
    ['a\n', 'a'],
    ['a', 'a\n'],
    ['a\r\nb\r\n', 'a\r\nc\r\n'],
    ['old\n', 'new'],
  ]) {
    const restored = lines(b);

    for (const h of (await hunks(a, b)).reverse()) {
      restored.splice(
        h.newStart,
        h.newCount,
        ...lines(a).slice(h.oldStart, h.oldStart + h.oldCount),
      );
    }

    assert.equal(restored.join(''), a);
  }
});

test('staging maps through unrelated committed shifts and preserves other staged content', async (t) => {
  const r = await repository(t);
  const head = `committed introduction\n${original}`;

  await fs.writeFile(r.uri.fsPath, head);
  await r.git(['add', '--', r.name]);
  await r.git([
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
    'Unrelated introduction',
  ]);
  const staged = replace(head, 30, 'already staged');

  await fs.writeFile(r.uri.fsPath, staged);
  await r.git(['add', '--', r.name]);
  const working = replace(head, 10, 'wanted change');

  await fs.writeFile(r.uri.fsPath, working);
  const h = (await hunks(original, working)).find((item) => item.oldStart === 9);
  const state = await indexState(r.uri);
  const plan = stagePlan(original, working, state.head, state.index, h);

  assert.equal(plan, replace(staged, 10, 'wanted change'));
  await stageHunk(state, plan);
  assert.equal(await r.git(['show', `:${r.name}`]), plan);
  assert.equal(await fs.readFile(r.uri.fsPath, 'utf8'), working);
});

test('stage plans reject committed, overlapping staged and already staged hunks', async () => {
  const working = replace(original, 10, 'working');
  const h = (await hunks(original, working))[0];

  assert.equal(
    stagePlan(original, working, replace(original, 10, 'committed'), original, h),
    undefined,
  );
  assert.equal(
    stagePlan(original, working, original, replace(original, 10, 'staged'), h),
    undefined,
  );
  assert.equal(stagePlan(original, working, original, working, h), undefined);
  // Even an adjacent change inside the context deliberately hides the button.
  assert.equal(
    stagePlan(original, working, replace(original, 9, 'adjacent'), original, h),
    undefined,
  );
});

test('stage plans reject ambiguous repeated context and unsupported text', async () => {
  const a = 'same\n'.repeat(30);
  const b = a.replace('same', 'different');
  const h = (await hunks(a, b))[0];

  assert.equal(stagePlan(a, b, a, a, h), undefined);

  for (const a of ['a\r\n', 'a\0\n', '\uFFFD\n', '']) {
    const b = 'changed\n';
    const h = (await hunks(a, b))[0];

    assert.equal(stagePlan(a, b, a, a, h), undefined);
  }
});

test('a concurrent index edit rejects staging without altering staged content', async (t) => {
  const r = await repository(t);
  const working = replace(original, 10, 'wanted');
  const h = (await hunks(original, working))[0];
  const state = await indexState(r.uri);
  const plan = stagePlan(original, working, state.head, state.index, h);
  const concurrent = replace(original, 30, 'concurrent staged change');

  await fs.writeFile(r.uri.fsPath, concurrent);
  await r.git(['add', '--', r.name]);
  await assert.rejects(stageHunk(state, plan));
  assert.equal(await r.git(['show', `:${r.name}`]), concurrent);
});

test('stale working-file snapshots reject staging before mutation', async (t) => {
  const r = await repository(t);
  const state = await indexState(r.uri);

  await assert.rejects(
    stageHunk(state, replace(original, 10, 'wanted'), undefined, () => false),
    /file has changed/,
  );
  assert.equal(await r.git(['show', `:${r.name}`]), original);
});

test('staging handles quoted paths and missing final newlines', async (t) => {
  const r = await repository(t, 'quoted "name"\tfile.txt');
  const working = replace(original, 35, 'last line').trimEnd();
  const h = (await hunks(original, working))[0];
  const state = await indexState(r.uri);
  const plan = stagePlan(original, working, state.head, state.index, h);

  assert.equal(plan, working);
  await stageHunk(state, plan);
  assert.equal(await r.git(['show', `:${r.name}`]), working);
});

test('clean filters, encodings, ident expansion and symlinks are excluded from staging', async (t) => {
  const r = await repository(t);

  for (const attribute of ['filter=custom', 'working-tree-encoding=UTF-16', 'ident']) {
    await fs.writeFile(path.join(r.root, '.gitattributes'), `${r.name} ${attribute}\n`);
    assert.equal(await indexState(r.uri), undefined);
  }

  await fs.writeFile(path.join(r.root, '.gitattributes'), '');
  await r.git([
    'update-index',
    '--cacheinfo',
    `120000,${(await r.git(['rev-parse', `HEAD:${r.name}`])).trim()},${r.name}`,
  ]);
  assert.equal(await indexState(r.uri), undefined);
});

test('multiple selected changes preserve other staged content and original offsets', async (t) => {
  const r = await repository(t);
  const staged = replace(original, 30, 'previously staged');

  await fs.writeFile(r.uri.fsPath, staged);
  await r.git(['add', '--', r.name]);
  const selected = original
    .replace('line 10\n', 'inserted\nline 10\n')
    .replace('line 15\n', 'selected\n');
  const state = await indexState(r.uri);
  const plan = stageChanges(
    original,
    selected,
    state.head,
    state.index,
    await hunks(original, selected),
  );

  assert.equal(plan, selected.replace('line 30\n', 'previously staged\n'));
  await stageHunk(state, plan);
  assert.equal(await r.git(['show', `:${r.name}`]), plan);
});
