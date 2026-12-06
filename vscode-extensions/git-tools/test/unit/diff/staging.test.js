const { createRequire } = require('node:module');
const sourceRequire = createRequire(
  require('node:path').resolve(__dirname, '../../../src/diff/staging.js'),
);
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

function harness(t) {
  const original = Array.from({ length: 20 }, (_, i) => `line ${i + 1}\n`).join('');
  let text = original.replace('line 10\n', 'working\n');
  let state = { head: original, index: original };
  const commands = {};
  const warnings = [];
  const staged = [];
  const events = {};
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
      async showWarningMessage(message) {
        warnings.push(message);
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
        assert.equal(id, 'setContext');
        assert.equal(key, 'gitTools.historicalUris');
        stageable = Array.from(value);
      },
    },
  };
  const sandbox = {
    exports: {},
    require(id) {
      if (id === '../history/operations') return sourceRequire(id);
      if (id === 'vscode') {
        return vscode;
      }
      if (id === '../git/patches') {
        return {
          ...actual,
          indexState: async () => state,
          stageHunk: async (value, content, gitPath, unchanged) => {
            assert.equal(unchanged(), true);
            staged.push(content);
          },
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
    warnings,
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

test('native staging is enabled for an unambiguous comparison and stages only the clicked block', async (t) => {
  const h = harness(t);

  await h.refresh();
  assert.deepEqual(h.stageable(), ['git:/repo/file?parent', 'file:/repo/file']);
  const desired = h.original.replace('line 10\n', 'working\n');

  await h.click(h.payload(desired));
  assert.equal(h.staged[0], desired);
  assert.equal(h.warnings.length, 0);
});

test('Stage Selection applies only the selected change, even within a larger changed block', async (t) => {
  const h = harness(t);

  h.text(h.original.replace('line 10\nline 11\n', 'working\nalso working\n'));
  const desired = h.original.replace('line 10\n', 'working\n');

  await h.click(h.payload(desired), true);
  assert.equal(h.staged[0], desired);
  assert.equal(h.warnings.length, 0);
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

test('a safe block stages even when another displayed block is uncertain', async (t) => {
  const h = harness(t);
  const committed = h.original.replace('line 18\n', 'committed change\n');

  h.state({ head: committed, index: committed });
  h.text(committed.replace('line 10\n', 'working\n'));
  await h.refresh();
  assert.deepEqual(h.stageable(), ['git:/repo/file?parent', 'file:/repo/file']);
  const desired = h.original.replace('line 10\n', 'working\n');

  await h.click(h.payload(desired));
  assert.equal(h.staged[0], committed.replace('line 10\n', 'working\n'));
  assert.equal(h.warnings.length, 0);
  const uncertain = h.payload(committed, [
    {
      originalRange: range(18, 1, 19, 1),
      modifiedRange: range(18, 1, 19, 1),
    },
  ]);

  await h.click(uncertain);
  assert.equal(h.staged.length, 1);
  assert.deepEqual(h.warnings, []);
});

test('native block and selection clicks recheck index state and stale context', async (t) => {
  const h = harness(t);
  const desired = h.original.replace('line 10\n', 'working\n');
  const payload = h.payload(desired);

  h.state({ head: h.original, index: h.original.replace('line 10\n', 'concurrent\n') });
  await h.click(payload);
  assert.equal(h.staged.length, 0);
  assert.deepEqual(h.warnings, []);
  h.text(h.original.replace('line 10\n', 'newer edit\n'));
  await h.click(payload, true);
  assert.equal(h.staged.length, 0);
  assert.deepEqual(h.warnings, []);
  h.normal();
  await h.click(payload);
  assert.equal(h.staged.length, 0);
});

test('menu labels and icons match VS Code and custom revert controls are absent', () => {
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
    commands.some((item) => /revert/i.test(item.command)),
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
