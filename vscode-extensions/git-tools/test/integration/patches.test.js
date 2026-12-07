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
  stageWorkingRanges,
  indexState,
  stageHunk,
} = require('../../src/git/patches');

const original = Array.from({ length: 35 }, (_, i) => `line ${i + 1}\n`).join('');
const replace = (text, n, value) => text.replace(`line ${n}\n`, `${value}\n`);
const span = (text, value) => ({ start: text.indexOf(value), end: text.indexOf(value) + value.length });

async function hunks(a, b) {
  return parseHunks(await diffText(a, b));
}

async function repository(t, name = 'file.txt', initial = original) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'historical-hunks-test-'));

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const git = (args, input) => runGit(args, { cwd: root, input });
  const uri = { fsPath: path.join(root, name) };

  await git(['init', '-q']);
  await fs.writeFile(uri.fsPath, initial);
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
  const state = await indexState(r.uri);
  const plan = await stageWorkingRanges(state.index, working, [span(working, 'wanted change\n')]);

  assert.equal(plan, replace(staged, 10, 'wanted change'));
  await stageHunk(state, plan);
  assert.equal(await r.git(['show', `:${r.name}`]), plan);
  assert.equal(await fs.readFile(r.uri.fsPath, 'utf8'), working);
});

test('staging takes the working value after intermediate committed and staged changes', async (t) => {
  const initial = 'before\nvalue=10\nafter\nother=old\n';
  const r = await repository(t, 'file.txt', initial);
  const head = initial.replace('value=10', 'value=20');
  await fs.writeFile(r.uri.fsPath, head);
  await r.git(['add', '--', r.name]);
  await r.git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
    'commit', '-qm', 'Intermediate version']);
  const index = head.replace('value=20', 'value=25').replace('other=old', 'other=staged');
  await fs.writeFile(r.uri.fsPath, index);
  await r.git(['add', '--', r.name]);
  const working = head.replace('value=20', 'value=30').replace('other=old', 'other=working');
  await fs.writeFile(r.uri.fsPath, working);
  const state = await indexState(r.uri);
  const plan = await stageWorkingRanges(state.index, working, [span(working, 'value=30\n')]);

  assert.equal(plan, index.replace('value=25', 'value=30'));
  await stageHunk(state, plan);
  assert.equal(await r.git(['show', `:${r.name}`]), plan);
  assert.equal(await r.git(['show', `HEAD:${r.name}`]), head);
  assert.equal(await fs.readFile(r.uri.fsPath, 'utf8'), working);
});

test('selections preserve staged changes on the same line and neighbouring lines', async () => {
  const index = 'nearby=staged\nfirst=20 second=25\n';
  const working = 'nearby=working\nfirst=30 second=10\n';

  assert.equal(
    await stageWorkingRanges(index, working, [span(working, '30')]),
    'nearby=staged\nfirst=30 second=25\n',
  );
});

test('selected indentation insertions stage even when Git aligns them after the existing spaces', async () => {
  const working = '    # Description\n    value=new\n';
  const ranges = [
    { start: 0, end: 2, originalText: '' },
    { start: 18, end: 20, originalText: '' },
  ];

  for (const indentation of ['  ', '   ', '     ']) {
    const index = `${indentation}# Description\n${indentation}value=staged\n`;
    assert.equal(await stageWorkingRanges(index, working, ranges),
      '    # Description\n    value=staged\n');
  }
});

test('selected indentation deletions stage even when Git aligns them at the other end', async () => {
  assert.equal(await stageWorkingRanges('    value=staged\n', '  value=working\n', [
    { start: 0, end: 0, originalText: '  ' },
  ]), '  value=staged\n');
});

test('equivalent insertions in repeated text preserve adjacent staged edits', async () => {
  assert.equal(await stageWorkingRanges('aa value=staged\n', 'aaaa value=working\n', [
    { start: 0, end: 2, originalText: '' },
  ]), 'aaaa value=staged\n');
});

test('staged insertions immediately outside a selected working line are preserved', async () => {
  const working = 'chosen=30\n';

  assert.equal(
    await stageWorkingRanges('staged before\nchosen=20\nstaged after\n', working, [span(working, 'chosen=30')]),
    'staged before\nchosen=30\nstaged after\n',
  );
});

test('displayed boundary deletions stage intermediate versions while preserving the next staged edit', async () => {
  const index = 'old intermediate\nchosen=20\nnext=staged\n';
  const working = 'chosen=30\nnext=working\n';
  const selected = { ...span(working, 'chosen=30\n'), originalText: 'old historical\nchosen=10\n' };

  assert.equal(await stageWorkingRanges(index, working, [selected]), 'chosen=30\nnext=staged\n');
});

test('an intersecting indivisible replacement takes its complete working value', async () => {
  const index = 'value=25\n';
  const working = 'value=30\n';

  assert.equal(await stageWorkingRanges(index, working, [span(working, '3')]), working);
});

test('repeated context and empty files do not prevent staging', async () => {
  const index = 'same\n'.repeat(30);
  const working = index.replace('same', 'different');

  assert.equal(await stageWorkingRanges(index, working, [span(working, 'different')]), working);
  assert.equal(await stageWorkingRanges('', 'new\n', [{ start: 0, end: 4 }]), 'new\n');
  assert.equal(await stageWorkingRanges('old\n', '', [{ start: 0, end: 0 }]), '');
});

test('already staged selections are harmless no-ops', async () => {
  const index = replace(original, 10, 'already staged');
  const working = replace(index, 30, 'another unstaged edit');

  assert.equal(await stageWorkingRanges(index, working, [span(working, 'already staged')]), index);
  assert.equal(await stageWorkingRanges(index, index, [{ start: 0, end: index.length }]), index);
});

test('insertions, deletions, EOF and missing final newlines use working positions', async () => {
  for (const [index, working, range] of [
    ['a\nb\n', 'a\nnew\nb\n', { start: 2, end: 6 }],
    ['a\nold\nb\n', 'a\nb\n', { start: 2, end: 2 }],
    ['a', 'a\n', { start: 1, end: 2 }],
    ['a\n', 'a', { start: 1, end: 1 }],
    ['old', 'new', { start: 0, end: 3 }],
    ['a\nold', 'a\nnew', { start: 2, end: 5 }],
  ]) {
    assert.equal(await stageWorkingRanges(index, working, [range]), working);
  }
});

test('unsupported text is still rejected', async () => {
  for (const index of ['a\r\n', 'a\0\n', '\uFFFD\n']) {
    assert.equal(await stageWorkingRanges(index, 'changed\n', [{ start: 0, end: 8 }]), undefined);
  }
});

test('a concurrent index edit rejects staging without altering staged content', async (t) => {
  const r = await repository(t);
  const working = replace(original, 10, 'wanted');
  const state = await indexState(r.uri);
  const plan = await stageWorkingRanges(state.index, working, [{ start: 0, end: working.length }]);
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
  const state = await indexState(r.uri);
  const plan = await stageWorkingRanges(state.index, working, [{
    start: 0, end: working.length, originalText: original,
  }]);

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
  const plan = await stageWorkingRanges(state.index, selected, [
    span(selected, 'inserted\n'), span(selected, 'selected\n'),
  ]);

  assert.equal(plan, selected.replace('line 30\n', 'previously staged\n'));
  await stageHunk(state, plan);
  assert.equal(await r.git(['show', `:${r.name}`]), plan);
});
