const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const patches = require('../../../src/git/patches');

const selection = (start, end = start) => ({
  start: { line: start }, end: { line: end }, active: { line: end },
  isEmpty: start === end,
  isEqual(other) { return this === other; },
});
const hunk = (oldStart, oldCount, newStart, newCount) => ({ oldStart, oldCount, newStart, newCount });

function harness() {
  const handlers = {};
  const calls = [];
  const errors = [];
  const uri = {
    scheme: 'file', path: '/repo/file', fsPath: '/repo/file',
    toString: () => 'file:/repo/file', with: (data) => ({ ...uri, ...data }),
  };
  let working = 'a\nB\nC\nd\n';
  const original = 'a\nb\nc\nd\n';
  let lookup = async () => ({ index: original });
  const document = { uri, version: 1, getText: () => working, lineCount: 5, positionAt: (offset) => offset };
  const editor = { document, selections: [selection(1)], edit: async (callback) => {
    callback({ replace: (range, text) => calls.push(['replace', range, text]) });
    return true;
  } };
  const vscode = {
    TabInputTextDiff: class {},
    Range: class { constructor(start, end) { Object.assign(this, { start, end }); } },
    window: {
      activeTextEditor: editor,
      tabGroups: { activeTabGroup: { activeTab: { input: { uri } } } },
      showErrorMessage: (message) => errors.push(message),
    },
    workspace: { openTextDocument: async () => ({ version: 1, getText: () => original }) },
    extensions: { getExtension() {} },
    commands: {
      registerCommand: (id, handler) => { handlers[id] = handler; return { dispose() {} }; },
      executeCommand: async (...args) => calls.push(args),
    },
  };
  const sandbox = { exports: {}, require: (id) => {
    if (id === 'vscode') return vscode;
    if (id === '../git/patches') return { ...patches, indexState: (...args) => lookup(...args) };
    if (id === './staging') return { stageRanges: async (...args) => calls.push(['stageRanges', ...args]) };
    throw new Error(id);
  } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../../src/diff/hunk.js'), 'utf8'), sandbox);
  sandbox.exports.register({ subscriptions: [] });
  return { ...sandbox.exports, editor, calls, errors, vscode,
    run: (action) => handlers[`gitTools.${action}`](),
    lookup: (callback) => { lookup = callback; },
    text: (value) => { working = value; document.version++; },
  };
}

test('cursor hunks follow the displayed side of an ambiguous blank-line insertion', () => {
  const h = harness();
  const original = 'cursor_shape beam\n\nmacos_option_as_alt yes\n';
  const working = 'cursor_shape beam\n\n# click\nmouse_map left\n\nmacos_option_as_alt yes\n';
  h.editor.diffInformation = [{
    documentVersion: h.editor.document.version,
    original: { scheme: 'git', query: JSON.stringify({ path: '/repo/file', ref: '~' }) },
    changes: [{ original: { startLineNumber: 2, endLineNumberExclusive: 2 },
      modified: { startLineNumber: 2, endLineNumberExclusive: 5 } }],
  }];
  const hunks = h.displayedHunks(h.editor, original, working);
  for (const line of [1, 2, 3]) assert.equal(h.selectedHunks(hunks, [selection(line)], 7).length, 1);
  assert.equal(h.selectedHunks(hunks, [selection(4)], 7).length, 0);
  assert.equal(h.displayedHunks(h.editor, original.replace('beam', 'block'), working), undefined);
  h.editor.diffInformation[0].isStale = true;
  assert.equal(h.displayedHunks(h.editor, original, working), undefined);
});

test('cursor hunks exclude context lines and anchor deletions at the visible gap', () => {
  const { selectedHunks } = harness();
  const changes = [hunk(0, 1, 0, 0), hunk(3, 2, 2, 2), hunk(8, 1, 6, 0)];
  assert.equal(selectedHunks(changes, [selection(0)], 7)[0], changes[0]);
  assert.equal(selectedHunks(changes, [selection(1)], 7).length, 0);
  for (const line of [2, 3]) assert.equal(selectedHunks(changes, [selection(line)], 7)[0], changes[1]);
  assert.equal(selectedHunks(changes, [selection(4)], 7).length, 0);
  assert.equal(selectedHunks(changes, [selection(5)], 7)[0], changes[2]);
  assert.equal(selectedHunks(changes, [selection(6)], 7)[0], changes[2]);
  assert.equal(selectedHunks([hunk(1, 1, 1, 0)], [selection(0)], 1).length, 1);
});

test('stage and revert accept the first displayed blank line of an insertion', async () => {
  for (const action of ['stage', 'revert']) {
    const h = harness();
    const original = 'before\n\nafter\n';
    const working = 'before\n\ninserted\n\nafter\n';
    h.text(working);
    h.lookup(async () => ({ index: original }));
    h.editor.selections = [selection(1)];
    h.editor.diffInformation = [{
      documentVersion: h.editor.document.version,
      original: { scheme: 'git', query: JSON.stringify({ path: '/repo/file', ref: '~' }) },
      changes: [{ original: { startLineNumber: 2, endLineNumberExclusive: 2 },
        modified: { startLineNumber: 2, endLineNumberExclusive: 4 } }],
    }];
    await h.run(action);
    assert.deepEqual(h.errors, []);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0][0], action === 'stage' ? 'stageRanges' : 'replace');
  }
});

test('cursor deletion gaps accept either adjacent line and stop at the document edges', () => {
  const { selectedHunks } = harness();
  for (const [change, lineCount, adjacent] of [
    [hunk(0, 2, 0, 0), 4, [0]],
    [hunk(2, 1, 2, 0), 5, [1, 2]],
    [hunk(3, 1, 3, 0), 4, [2, 3]], // The final empty line after a newline.
    [hunk(3, 1, 3, 0), 3, [2]], // No lower line without a final newline.
    [hunk(0, 4, 0, 0), 1, [0]], // An entirely deleted file.
  ]) {
    for (let line = 0; line < lineCount; line++) {
      assert.equal(selectedHunks([change], [selection(line)], lineCount)[0],
        adjacent.includes(line) ? change : undefined);
    }
  }
});

test('a changed line takes priority over either adjacent deletion gap', () => {
  const { selectedHunks } = harness();
  const changed = hunk(3, 1, 2, 1);
  for (const deleted of [hunk(1, 1, 2, 0), hunk(4, 1, 3, 0)]) {
    for (const changes of [[deleted, changed], [changed, deleted]]) {
      assert.equal(selectedHunks(changes, [selection(2)], 5)[0], changed);
    }
  }
});

test('overlapping selections are united and equal replacements are clipped line by line', () => {
  const { selectedHunks } = harness();
  const chosen = selectedHunks([hunk(2, 8, 3, 8)], [selection(3, 4), selection(4, 5), selection(8, 9)], 12);
  assert.deepEqual(JSON.parse(JSON.stringify(chosen)), [hunk(2, 3, 3, 3), hunk(7, 2, 8, 2)]);
});

test('indivisible replacements are included only once', () => {
  const { selectedHunks } = harness();
  const change = hunk(1, 2, 1, 8);
  assert.deepEqual([...selectedHunks([change], [selection(1, 2), selection(5, 6)], 10)], [change]);
});

test('insertions can be split into disjoint selected line ranges', () => {
  const { selectedHunks } = harness();
  const chosen = selectedHunks([hunk(1, 0, 1, 8)], [selection(1, 2), selection(5, 6)], 10);
  assert.deepEqual(JSON.parse(JSON.stringify(chosen)), [hunk(1, 0, 1, 2), hunk(1, 0, 5, 2)]);
});

test('normal editor staging selections delegate to the native command unchanged', async () => {
  const h = harness();
  const selected = [selection(1, 2), selection(3)];
  h.editor.selections = selected;
  await h.run('stage');
  assert.deepEqual(h.calls.map((call) => call[0]), ['git.stageSelectedRanges']);
  assert.equal(h.editor.selections, selected);
});

test('normal cursor commands stage exact ranges and revert with an unsaved editor edit', async () => {
  const h = harness();
  const selections = h.editor.selections;
  await h.run('stage');
  await h.run('revert');
  assert.deepEqual(h.calls.map((call) => call[0]), ['stageRanges', 'replace', 'replace']);
  const [, document, working, ranges, , unchanged] = h.calls[0];
  assert.equal(document, h.editor.document);
  assert.equal(working, 'a\nB\nC\nd\n');
  assert.deepEqual(JSON.parse(JSON.stringify(ranges)), [
    { start: 2, end: 3, originalText: 'b' },
    { start: 4, end: 5, originalText: 'c' },
  ]);
  assert.equal(unchanged(), true);
  assert.equal(h.calls[1][2], 'b');
  assert.equal(h.calls[2][2], 'c');
  assert.equal(h.editor.selections, selections);
  assert.deepEqual(h.errors, []);
});

test('displayed whitespace hunks preserve unrelated staged values on the same line', async () => {
  const { changedRanges } = harness();
  const fixtures = [
    ['  value=old\n', '   value=staged\n', '    value=old\n', '    value=staged\n'],
    ['    value=old\n', '     value=staged\n', '  value=old\n', '  value=staged\n'],
    ['value=old  \n', 'value=staged   \n', 'value=old    \n', 'value=staged    \n'],
    ['\tvalue=old\n', '\tvalue=staged\n', '\t\tvalue=old\n', '\t\tvalue=staged\n'],
  ];
  for (const [original, index, working, expected] of fixtures) {
    const hunks = patches.parseHunks(await patches.diffText(original, working));
    const ranges = await changedRanges(original, working, hunks);
    assert.equal(await patches.stageWorkingRanges(index, working, ranges), expected);
    let reverted = working;
    for (const range of [...ranges].reverse()) {
      reverted = reverted.slice(0, range.start) + range.originalText + reverted.slice(range.end);
    }
    assert.equal(reverted, original);
  }
});

test('character selections match equivalent indentation positions without including code edits', async () => {
  const { changedRanges } = harness();
  const original = '  value=old\nother=old\n';
  const working = '    value=working\nother=working\n';
  const index = '   value=staged\nother=staged\n';
  const hunks = patches.parseHunks(await patches.diffText(original, working));
  const ranges = await changedRanges(original, working, hunks, [{ start: 0, end: 2 }]);
  assert.equal((await changedRanges(original, working, hunks, [{ start: 4, end: 9 }])).length, 0);
  assert.equal(await patches.stageWorkingRanges(index, working, ranges), '    value=staged\nother=staged\n');
  let reverted = working;
  for (const range of [...ranges].reverse()) {
    reverted = reverted.slice(0, range.start) + range.originalText + reverted.slice(range.end);
  }
  assert.equal(reverted, '  value=working\nother=working\n');
});

test('unchanged lines, non-file editors and edits during lookup silently do nothing', async () => {
  const h = harness();
  h.editor.selections = [selection(0)];
  await h.run('stage');
  await h.run('revert');
  h.editor.document.uri.scheme = 'git';
  await h.run('stage');
  h.editor.document.uri.scheme = 'file';
  h.editor.selections = [selection(1)];
  h.lookup(async () => {
    h.text('newer edit\n');
    return { index: 'old text\n' };
  });
  await h.run('revert');
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.errors, []);
});
