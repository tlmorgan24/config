const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const actual = require('../../../src/git/patches');

const range = (startLineNumber, startColumn, endLineNumber, endColumn) => ({
  startLineNumber,
  startColumn,
  endLineNumber,
  endColumn,
});

function harness(t, original = Array.from({ length: 20 }, (_, i) => `line ${i + 1}\n`).join('')) {
  let text = original.replace('line 10\n', 'working\n');
  let state = { head: original, index: original };
  const commands = {};
  const errors = [];
  const staged = [];
  const events = {};
  let nativeDelay = 0;
  let stageable = [];
  const subscribe = (name) => (callback) => {
    events[name] = callback;
    return { dispose() {} };
  };
  const uri = { scheme: 'file', fsPath: '/repo/file', toString: () => 'file:/repo/file' };
  const originalUri = {
    scheme: 'git',
    query: JSON.stringify({ ref: 'parent', path: uri.fsPath }),
    toString: () => 'git:/repo/file?parent',
  };
  const document = { uri, version: 1, getText: () => text };
  const originalDocument = { version: 1, getText: () => original };

  class TabInputTextDiff {
    constructor() {
      Object.assign(this, { original: originalUri, modified: uri });
    }
  }

  const input = new TabInputTextDiff();
  const vscode = {
    TabInputTextDiff,
    window: {
      tabGroups: {
        activeTabGroup: { activeTab: { input }, viewColumn: 1 },
        onDidChangeTabs: subscribe('tabs'),
        onDidChangeTabGroups: subscribe('groups'),
      },
      onDidChangeActiveTextEditor: subscribe('editor'),
      async showErrorMessage(message) {
        errors.push(message);
      },
    },
    workspace: {
      onDidChangeTextDocument: subscribe('document'),
      async openTextDocument(value) {
        return value === uri ? document : originalDocument;
      },
    },
    extensions: { getExtension() {} },
    commands: {
      registerCommand(id, callback) {
        commands[id] = callback;
        return { dispose() {} };
      },
      async executeCommand(id, key, value) {
        if (id === 'git.diff.stageHunk') {
          assert.equal(key.modifiedUri, uri);
          staged.push(key.originalWithModifiedChanges);
          const update = () => { state = { ...state, index: key.originalWithModifiedChanges }; };
          if (nativeDelay) setTimeout(update, nativeDelay);
          else update();
          return;
        }
        assert.equal(id, 'setContext');
        assert.equal(key, 'gitTools.historicalUris');
        stageable = Array.from(value);
      },
    },
  };
  const sandbox = {
    exports: {},
    setTimeout,
    require(id) {
      if (id === 'vscode') {
        return vscode;
      }
      if (id === '../git/patches') {
        return {
          ...actual,
          indexState: async () => state,
        };
      }
      throw new Error(id);
    },
  };

  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '../../../src/diff/staging.js'), 'utf8'),
    sandbox,
  );
  const context = { subscriptions: [] };

  sandbox.exports.register(context);
  t.after(() => context.subscriptions.forEach((item) => item.dispose()));

  return {
    original,
    document,
    input,
    staged,
    errors,
    nativeDelay: (value) => { nativeDelay = value; },
    index: () => state.index,
    selectedContent: sandbox.exports.selectedContent,
    refresh: () => events.editor(),
    stageable: () => stageable,
    text: (value) => {
      text = value;
      document.version++;
    },
    click: (payload, selection = false) =>
      commands[selection ? 'gitTools.stageSelection' : 'gitTools.stageBlock'](payload),
    payload: (
      desired,
      innerChanges = [{ originalRange: range(10, 1, 11, 1), modifiedRange: range(10, 1, 11, 1) }],
    ) => ({
      originalUri,
      modifiedUri: uri,
      originalWithModifiedChanges: desired,
      mapping: { innerChanges },
    }),
    state: (value) => {
      state = value;
    },
    normal: () => {
      vscode.window.tabGroups.activeTabGroup.activeTab = { input: { uri } };
      events.tabs();
    },
  };
}

test('waits for native staging even when its command returns before the index write', async (t) => {
  const h = harness(t);
  h.nativeDelay(60);
  const desired = h.original.replace('line 10\n', 'working\n');
  await h.click(h.payload(desired));
  assert.equal(h.index(), desired);
  assert.deepEqual(h.errors, []);
});

test('native staging is enabled for an unambiguous comparison and stages only the clicked block', async (t) => {
  const h = harness(t);

  await h.refresh();
  assert.deepEqual(h.stageable(), ['git:/repo/file?parent', 'file:/repo/file']);
  const desired = h.original.replace('line 10\n', 'working\n');

  await h.click(h.payload(desired));
  assert.equal(h.staged[0], desired);
  assert.equal(h.errors.length, 0);
});

test('Stage Selection applies only the selected change, even within a larger changed block', async (t) => {
  const h = harness(t);

  h.text(h.original.replace('line 10\nline 11\n', 'working\nalso working\n'));
  const desired = h.original.replace('line 10\n', 'working\n');

  await h.click(h.payload(desired), true);
  assert.equal(h.staged[0], desired);
  assert.equal(h.errors.length, 0);
});

test('Stage Selection includes native indentation ranges in HEAD and historical comparisons', async (t) => {
  for (const ref of ['HEAD', 'parent']) {
    const h = harness(t, '  value=old\nother=old\n');
    const desired = '    value=old\nother=old\n';
    h.input.original.query = JSON.stringify({ ref, path: h.document.uri.fsPath });
    h.state({ index: '  value=staged\nother=staged\n' });
    h.text('    value=working\nother=working\n');

    // VS Code places the inserted spaces before the existing indentation;
    // Git places the equivalent insertion after it.
    await h.click(h.payload(desired, [{
      originalRange: range(1, 1, 1, 1),
      modifiedRange: range(1, 1, 1, 3),
    }]), true);

    assert.equal(h.staged[0], '    value=staged\nother=staged\n');
    assert.deepEqual(h.errors, []);
  }
});

test('explicit HEAD, commit refs and the empty index ref get custom staging; native index staging is left to VS Code', async (t) => {
  const h = harness(t);

  for (const ref of ['HEAD', 'HEAD^', 'abc123', '']) {
    h.state({ index: h.original });
    h.input.original.query = JSON.stringify({ ref, path: h.document.uri.fsPath });
    await h.refresh();
    assert.equal(h.stageable().length, 2, ref);
    await h.click(h.payload(h.original.replace('line 10\n', 'working\n')));
  }
  assert.equal(h.staged.length, 4);
  assert.deepEqual(h.errors, []);
  h.input.original.query = JSON.stringify({ ref: '~', path: h.document.uri.fsPath });
  await h.refresh();
  assert.deepEqual(h.stageable(), []);
});

test('native end-of-line sentinel columns stage a block with lines of different lengths', async (t) => {
  const h = harness(t);
  const desired = h.original.replace('line 10\nline 11\n', 'first working\nsecond working\n');

  h.text(desired);
  // Captured from a real diffEditor/gutter/hunk click, after command marshalling.
  await h.click(h.payload(desired, [{
    originalRange: range(10, 1, 11, Number.MAX_SAFE_INTEGER),
    modifiedRange: range(10, 1, 11, Number.MAX_SAFE_INTEGER),
  }]));
  assert.equal(h.staged[0], desired);
  assert.deepEqual(h.errors, []);
});

test('character selections, insertions, deletions and disjoint selections use native ranges', (t) => {
  const h = harness(t);
  const select = (a, b, changes) => h.selectedContent(a, b, { innerChanges: changes });

  assert.equal(
    select('old text\n', 'new text\n', [
      { originalRange: range(1, 1, 1, 4), modifiedRange: range(1, 1, 1, 4) },
    ]),
    'new text\n',
  );
  assert.equal(
    select('a\nb\n', 'a\nnew\nb\n', [
      { originalRange: range(2, 1, 2, 1), modifiedRange: range(2, 1, 3, 1) },
    ]),
    'a\nnew\nb\n',
  );
  assert.equal(
    select('a\nold\nb\n', 'a\nb\n', [
      { originalRange: range(2, 1, 3, 1), modifiedRange: range(2, 1, 2, 1) },
    ]),
    'a\nb\n',
  );
  assert.equal(
    select('a\nb\nc\n', 'A\nb\nC\n', [
      { originalRange: range(1, 1, 1, 2), modifiedRange: range(1, 1, 1, 2) },
      { originalRange: range(3, 1, 3, 2), modifiedRange: range(3, 1, 3, 2) },
    ]),
    'A\nb\nC\n',
  );
});

test('uncertain blocks keep staging controls visible; ordinary editors hide them', async (t) => {
  const h = harness(t);

  h.state({ head: h.original, index: h.original.replace('line 10\n', 'already staged\n') });
  await h.refresh();
  assert.deepEqual(h.stageable(), ['git:/repo/file?parent', 'file:/repo/file']);
  h.normal();
  await h.refresh();
  assert.deepEqual(h.stageable(), []);
});

test('an unstaged block stages independently; an already committed block is a no-op', async (t) => {
  const h = harness(t);
  const committed = h.original.replace('line 18\n', 'committed change\n');

  h.state({ head: committed, index: committed });
  h.text(committed.replace('line 10\n', 'working\n'));
  await h.refresh();
  assert.deepEqual(h.stageable(), ['git:/repo/file?parent', 'file:/repo/file']);
  const desired = h.original.replace('line 10\n', 'working\n');

  await h.click(h.payload(desired));
  assert.equal(h.staged[0], committed.replace('line 10\n', 'working\n'));
  assert.equal(h.errors.length, 0);
  const uncertain = h.payload(committed, [
    {
      originalRange: range(18, 1, 19, 1),
      modifiedRange: range(18, 1, 19, 1),
    },
  ]);

  await h.click(uncertain);
  assert.equal(h.staged.length, 1);
  assert.deepEqual(h.errors, []);
});

test('native clicks use the current index, overwrite the selected staged version and reject stale context', async (t) => {
  const h = harness(t);
  const desired = h.original.replace('line 10\n', 'working\n');
  const payload = h.payload(desired);

  h.state({ head: h.original, index: h.original.replace('line 10\n', 'concurrent\n') });
  await h.click(payload);
  assert.equal(h.staged.length, 1);
  assert.equal(h.staged[0], desired);
  assert.deepEqual(h.errors, []);
  h.text(h.original.replace('line 10\n', 'newer edit\n'));
  await h.click(payload, true);
  assert.equal(h.staged.length, 1);
  assert.match(h.errors[0], /block or selection has changed/);
  h.normal();
  await h.click(payload);
  assert.equal(h.staged.length, 1);
  assert.match(h.errors[1], /comparison has changed/);
});

test('already staged blocks succeed without another index write', async (t) => {
  const h = harness(t);
  const desired = h.original.replace('line 10\n', 'working\n');

  h.state({ index: desired });
  await h.click(h.payload(desired));
  assert.equal(h.staged.length, 0);
  assert.deepEqual(h.errors, []);
});

test('menu labels and icons match VS Code and custom revert toolbar controls are absent', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(__dirname, '../../../package.json'), 'utf8'),
  );
  const commands = manifest.contributes.commands;

  for (const [suffix, title] of [
    ['Block', 'Stage Block'],
    ['Selection', 'Stage Selection'],
  ]) {
    const command = commands.find((item) => item.command === `gitTools.stage${suffix}`);

    assert.equal(command.title, title);
    assert.equal(command.icon, '$(plus)');
    assert.equal(command.category, 'Git');
  }

  assert.equal(
    Object.entries(manifest.contributes.menus)
      .filter(([menu]) => menu.startsWith('diffEditor/gutter/'))
      .flatMap(([, items]) => items)
      .some((item) => /revert/i.test(item.command)),
    false,
  );
  assert.equal(
    manifest.contributes.menus['diffEditor/gutter/hunk'][0].command,
    'gitTools.stageBlock',
  );
  assert.equal(
    manifest.contributes.menus['diffEditor/gutter/selection'][0].command,
    'gitTools.stageSelection',
  );
});
