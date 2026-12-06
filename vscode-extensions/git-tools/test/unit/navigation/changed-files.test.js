const assert = require('node:assert/strict');
const test = require('node:test');
const { comparePaths, register } = require('../../../src/navigation/changed-files');

function harness({ preview = true, paths = ['a.txt', 'b.txt', 'c.txt'] } = {}) {
  const uri = (path) => ({
    scheme: 'file',
    path,
    toString() {
      return `file://${this.path}`;
    },
  });
  const folder = { uri: uri('/repo') };
  const commands = {};
  const calls = [];
  const groups = [];
  const stats = new Map();
  let edit;
  let failOpen = false;
  let focus = 'explorer';
  const group = (column) => {
    const value = { tabs: [], viewColumn: column };

    groups.push(value);

    return value;
  };
  const first = group(1);
  const tab = (path, target = first, options = {}) => {
    const value = {
      input: { uri: uri(path) },
      group: target,
      isDirty: false,
      isPinned: false,
      isPreview: false,
      ...options,
    };

    target.tabs.push(value);
    target.activeTab = value;

    return value;
  };
  const original = tab('/repo/start.txt');
  const changes = paths.map((path) => ({ uri: uri(`/repo/${path}`), status: 5 }));
  const state = {
    indexChanges: [],
    workingTreeChanges: changes,
    mergeChanges: [],
    untrackedChanges: [],
  };
  const git = { state: 'initialized', repositories: [{ state }] };
  const tabs = {
    all: groups,
    activeTabGroup: first,
    async close(value, preserveFocus) {
      calls.push(['close', value.input.uri.path, preserveFocus]);
      const index = value.group.tabs.indexOf(value);

      assert.notEqual(index, -1);
      value.group.tabs.splice(index, 1);
    },
  };
  const vscode = {
    Uri: { file: uri },
    FileType: { File: 1, Directory: 2 },
    extensions: { getExtension: () => ({ activate: async () => ({ getAPI: () => git }) }) },
    window: { tabGroups: tabs },
    workspace: {
      workspaceFolders: [folder],
      getWorkspaceFolder: (value) => (value.path.startsWith('/repo/') ? folder : undefined),
      onDidChangeTextDocument(handler) {
        edit = handler;
        return { dispose() {} };
      },
      fs: {
        async stat(value) {
          const type = stats.get(value.path) ?? 1;

          if (type instanceof Error) {
            throw type;
          }

          return { type };
        },
      },
    },
    commands: {
      registerCommand(name, handler) {
        commands[name] = handler;
        return { dispose() {} };
      },
      async executeCommand(name, value, options) {
        calls.push([name, value.path, options]);
        if (name !== 'vscode.open') {
          focus = 'explorer';
          return;
        }
        await Promise.resolve();
        if (failOpen) {
          throw new Error('Cannot open file');
        }
        const target = groups.find((item) => item.viewColumn === options.viewColumn);
        let opened = target.tabs.find((item) => item.input.uri.path === value.path);

        if (!opened) {
          // Model VS Code replacing a preview only when opening another preview.
          if (preview && options.preview) {
            target.tabs = target.tabs.filter((item) => !item.isPreview || item.isDirty);
          }
          opened = tab(value.path, target, { isPreview: preview && options.preview });
        }
        target.activeTab = opened;
        tabs.activeTabGroup = target;
        if (!options.preserveFocus) {
          focus = 'editor';
        }
      },
    },
  };

  register(vscode, { subscriptions: [] });

  return {
    vscode,
    git,
    state,
    changes,
    calls,
    stats,
    tab,
    group,
    original,
    uri,
    go: (direction = 1) =>
      commands[`gitTools.${direction > 0 ? 'next' : 'previous'}ModifiedFile`](),
    active: () => tabs.activeTabGroup.activeTab,
    paths: () => groups.flatMap((item) => item.tabs.map((value) => value.input.uri.path)),
    focus: () => focus,
    edit: (value) => edit({ document: { uri: value.input.uri }, contentChanges: [{}] }),
    fail: (value) => {
      failOpen = value;
    },
  };
}

test('folder/name order puts folders first and sorts numbers naturally', () => {
  assert.deepEqual(['z.txt', 'a10.txt', 'src/z.js', 'a2.txt', 'src/deep/a.js'].sort(comparePaths), [
    'src/deep/a.js',
    'src/z.js',
    'a2.txt',
    'a10.txt',
    'z.txt',
  ]);
});

for (const preview of [true, false]) {
  test(`repeated navigation replaces only its own tab with previews ${preview ? 'enabled' : 'disabled'}`, async () => {
    const h = harness({ preview });

    await h.go();
    assert.equal(h.active().input.uri.path, '/repo/a.txt');
    await h.go();
    assert.equal(h.active().input.uri.path, '/repo/b.txt');
    await h.go(-1);
    assert.equal(h.active().input.uri.path, '/repo/a.txt');
    assert.deepEqual(h.paths(), ['/repo/start.txt', '/repo/a.txt']);
    assert.equal(h.focus(), 'explorer');
    assert.ok(
      h.calls
        .filter(([name]) => name === 'vscode.open')
        .every(([, , options]) => options.preserveFocus),
    );
    assert.deepEqual(h.calls.at(-1).slice(0, 2), ['revealInExplorer', '/repo/a.txt']);
  });
}

test('pre-existing previews and tabs in other groups are preserved and reused', async () => {
  const h = harness();
  const originalPreview = h.tab('/repo/preview.txt', undefined, { isPreview: true });
  const other = h.group(2);
  const existing = h.tab('/repo/b.txt', other);

  await h.go();
  await h.go();
  assert.equal(h.active(), existing);
  assert.ok(h.paths().includes(originalPreview.input.uri.path));
  assert.ok(!h.paths().includes('/repo/a.txt'));
  await h.go();
  assert.ok(h.paths().includes('/repo/b.txt'));
  assert.equal(h.paths().filter((path) => path === '/repo/b.txt').length, 1);
});

for (const property of ['isDirty', 'isPinned', 'edited and saved']) {
  test(`a navigation tab is kept when ${property}`, async () => {
    const h = harness();

    await h.go();
    const opened = h.active();

    if (property === 'edited and saved') {
      h.edit(opened);
    } else {
      opened[property] = true;
    }
    await h.go();
    await h.go();
    assert.ok(h.paths().includes(opened.input.uri.path));
  });
}

test('staged, unstaged, merge and untracked changes are deduplicated; deleted and missing files are skipped', async () => {
  const h = harness({ paths: [] });
  const change = (path, status) => ({ uri: h.uri(`/repo/${path}`), status });

  h.state.indexChanges = [change('a.txt', 0), change('deleted.txt', 2)];
  h.state.workingTreeChanges = [
    change('a.txt', 5),
    change('missing.txt', 5),
    change('submodule', 5),
  ];
  h.state.mergeChanges = [change('b.txt', 18), change('removed.txt', 17)];
  h.state.untrackedChanges = [change('c.txt', 7)];
  h.stats.set('/repo/missing.txt', new Error('Missing'));
  h.stats.set('/repo/submodule', 2);
  const visited = [];

  for (let i = 0; i < 4; i++) {
    await h.go();
    visited.push(h.active().input.uri.path);
  }

  assert.deepEqual(visited, ['/repo/a.txt', '/repo/b.txt', '/repo/c.txt', '/repo/a.txt']);
});

test('rapid presses are serialised and a failed open does not close tabs or block later navigation', async () => {
  const h = harness();

  h.fail(true);
  await assert.rejects(h.go(), /Cannot open file/);
  assert.deepEqual(h.paths(), ['/repo/start.txt']);
  h.fail(false);
  await Promise.all([h.go(), h.go(), h.go()]);
  assert.equal(h.active().input.uri.path, '/repo/c.txt');
  assert.deepEqual(h.paths(), ['/repo/start.txt', '/repo/c.txt']);
});

test('no changes leaves the editor untouched; navigation also works without an active file', async () => {
  const h = harness({ paths: [] });

  await h.go();
  assert.deepEqual(h.calls, []);
  h.state.untrackedChanges = [{ uri: h.uri('/repo/new.txt'), status: 7 }];
  h.vscode.window.tabGroups.activeTabGroup.activeTab = undefined;
  await h.go(-1);
  assert.equal(h.active().input.uri.path, '/repo/new.txt');
});

test('historical diffs use the working path as their navigation anchor', async () => {
  const h = harness();

  h.vscode.window.tabGroups.activeTabGroup.activeTab = {
    input: {
      modified: { scheme: 'git', query: JSON.stringify({ path: '/repo/b.txt' }) },
    },
  };
  await h.go();
  assert.equal(h.active().input.uri.path, '/repo/c.txt');
});

test('workspace folder order is honoured across repositories and outside files are excluded', async () => {
  const h = harness({ paths: ['z.txt'] });
  const second = { uri: h.uri('/another') };
  const workspace = h.vscode.workspace;

  workspace.workspaceFolders.push(second);
  workspace.getWorkspaceFolder = (uri) =>
    workspace.workspaceFolders.find((folder) => uri.path.startsWith(`${folder.uri.path}/`));
  h.git.repositories.push({
    state: {
      indexChanges: [],
      mergeChanges: [],
      workingTreeChanges: ['/another/a.txt', '/outside.txt'].map((path) => ({
        uri: h.uri(path),
        status: 5,
      })),
    },
  });
  await h.go();
  assert.equal(h.active().input.uri.path, '/repo/z.txt');
  await h.go();
  assert.equal(h.active().input.uri.path, '/another/a.txt');
  await h.go();
  assert.equal(h.active().input.uri.path, '/repo/z.txt');
  await h.go(-1);
  assert.equal(h.active().input.uri.path, '/another/a.txt');
});

test('an unchanged current file anchors navigation, and a single changed file stays open', async () => {
  const h = harness({ paths: ['a.txt', 'z.txt'] });

  await h.go(-1);
  assert.equal(h.active().input.uri.path, '/repo/a.txt');
  h.state.workingTreeChanges = h.changes.slice(0, 1);
  const opened = h.active();

  await h.go();
  await h.go(-1);
  assert.equal(h.active(), opened);
  assert.deepEqual(h.paths(), ['/repo/start.txt', '/repo/a.txt']);
});

test('a missing Git extension leaves existing tabs alone', async () => {
  const h = harness();

  h.vscode.extensions.getExtension = () => undefined;
  await h.go();
  assert.deepEqual(h.calls, []);
});
