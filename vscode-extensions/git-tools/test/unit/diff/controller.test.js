const { createRequire } = require('node:module');
const sourceRequire = createRequire(
  require('node:path').resolve(__dirname, '../../../src/diff/controller.js'),
);
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

class Uri {
  constructor(scheme, path, query = '') {
    Object.assign(this, { scheme, path, query });
  }
  with(changes) {
    return Object.assign(new Uri(this.scheme, this.path, this.query), changes);
  }
  toString() {
    return `${this.scheme}:${this.path}?${this.query}`;
  }
}

class TabInputTextDiff {
  constructor(original, modified) {
    Object.assign(this, { original, modified });
  }
}

class TabInputTextMultiDiff {
  constructor(textDiffs) {
    this.textDiffs = textDiffs;
  }
}

class Range {
  constructor(start, end) {
    Object.assign(this, { start, end });
  }
}

const file = (name = 'a') => new Uri('file', `/repo/${name}`);
const revision = (ref, name = 'a') =>
  new Uri('git', `/repo/${name}.git`, JSON.stringify({ path: `/repo/${name}`, ref }));

function harness(sidebarVisible = false, autoHideSidebar = true, settled = async () => {}, blameLayout = 'gutter') {
  const listeners = [];
  const calls = [];
  const snapshots = [];
  let frozen = false;
  const commands = new Map();
  let fail = false;
  const subscribe = (handler) => {
    listeners.push(handler);
    return { dispose() {} };
  };
  const window = {
    tabGroups: {
      activeTabGroup: {},
      onDidChangeTabs: subscribe,
      onDidChangeTabGroups: subscribe,
    },
    onDidChangeActiveTextEditor: subscribe,
    async showTextDocument(uri) {
      calls.push(['open', uri]);
      if (fail) {
        throw new Error('Cannot open file');
      }
      activate({ uri });

      return window.activeTextEditor;
    },
  };

  function activate(input, originalSide = false, entry = 0) {
    const diff = input.textDiffs?.[entry] || input;
    window.tabGroups.activeTabGroup.activeTab = { input };
    window.activeTextEditor = {
      document: { uri: input.uri || (originalSide ? diff.original : diff.modified) },
      selection: { active: { line: 12, character: 0 } },
      viewColumn: 2,
      revealRange(selection) {
        this.revealed = selection;
      },
    };
    listeners.forEach((listener) => listener(window.activeTextEditor));
  }

  const vscode = {
    workspace: { getConfiguration: () => ({
      get: (name, fallback) => name === 'autoHideSidebar' ? autoHideSidebar
        : name === 'blameLayout' ? blameLayout ?? fallback : fallback,
      inspect: (name) => ({ globalValue: name === 'autoHideSidebar' ? autoHideSidebar : blameLayout }),
    }) },
    window,
    TabInputTextDiff,
    TabInputTextMultiDiff,
    Range,
    TextEditorRevealType: { InCenter: 0 },
    commands: {
      registerCommand(id, handler) {
        commands.set(id, handler);
        return { dispose() {} };
      },
      async executeCommand(id, ...args) {
        if (autoHideSidebar && blameLayout === 'gutter') {
          assert.equal(frozen, true, 'command layout changes must be covered');
        }
        calls.push([id, ...args]);
        if (id === 'workbench.action.closeSidebar') {
          sidebarVisible = false;
          return;
        }
        if (id === 'workbench.action.focusSideBar') {
          sidebarVisible = true;
          return;
        }
        if (id === 'workbench.action.focusActiveEditorGroup') {
          return;
        }
        await Promise.resolve();
        if (fail) {
          throw new Error('Cannot open file');
        }
        if (id === 'vscode.diff') {
          activate(new TabInputTextDiff(args[0], args[1]));
        } else if (id === 'git.openChange') {
          activate(new TabInputTextDiff(revision('HEAD'), args[0]));
        }
      },
    },
  };
  const sandbox = {
    exports: {},
    require: (id) => {
      if (id === '../history/operations') return require('../../../src/history/operations');
      if (id === '../git/commands') return require('../../../src/git/commands');
      if (id === '../git/uris') return require('../../../src/git/uris');
      if (id === '../layout/snapshot') {
        return {
          create: () => ({
            async freeze() {
              snapshots.push('capture');
              frozen = true;

              return async () => {
                snapshots.push('release');
                frozen = false;
              };
            },
          }),
        };
      }
      if (id === '../layout/sidebar') {
        return require('../../../src/layout/sidebar');
      }
      if (id === '../layout/mode') return sourceRequire(id);
      if (id === '../blame/controller') {
        return { register: () => ({ toggleDiff: async () => false, settled }) };
      }
      if (id === './staging') {
        return { register() {} };
      }
      assert.equal(id, 'vscode');

      return vscode;
    },
  };

  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '../../../src/diff/controller.js'), 'utf8'),
    sandbox,
  );
  sandbox.exports.register(
    { subscriptions: [] },
    sourceRequire('../layout/sidebar').create(vscode),
    sandbox.require('../layout/snapshot').create(),
    sandbox.require('../blame/controller').register(),
  );
  activate({ uri: file() });

  return {
    window,
    calls,
    snapshots,
    frozen: () => frozen,
    activate,
    toggle: () =>
      commands.get(sidebarVisible ? 'gitTools.toggleDiffWithSidebar' : 'gitTools.toggleDiff')(),
    sidebarVisible: () => sidebarVisible,
    input: () => window.tabGroups.activeTabGroup.activeTab.input,
    fail: (value) => {
      fail = value;
    },
  };
}

test('explicit inline mode supports automatic sidebar changes without snapshots during diff toggles', async () => {
  const h = harness(true, true, undefined, 'inline');
  await h.toggle();
  assert.equal(h.sidebarVisible(), false);
  await h.toggle();
  assert.equal(h.sidebarVisible(), true);
  assert.deepEqual(h.snapshots, []);
});

test('historical diff becomes editable, then toggles while retaining v1 and the cursor', async () => {
  const h = harness();
  const v1 = revision('parent');
  const v2 = revision('commit');

  h.activate(new TabInputTextDiff(v1, v2));
  const selection = h.window.activeTextEditor.selection;

  await h.toggle();
  assert.equal(h.calls[0][0], 'vscode.diff');
  assert.equal(h.input().original, v1);
  assert.equal(h.input().modified.toString(), file().toString());
  assert.equal(h.window.activeTextEditor.selection, selection);
  assert.equal(h.window.activeTextEditor.revealed.start, selection.active);
  assert.equal(h.window.activeTextEditor.revealed.end, selection.active);
  assert.equal(h.calls[0][4].viewColumn, 2);
  assert.equal(h.calls[0][4].selection, selection);
  await h.toggle();
  assert.equal(h.input().uri.toString(), file().toString());
  await h.toggle();
  assert.equal(h.input().original, v1);
  assert.equal(h.input().modified.scheme, 'file');
});

test('the original pane and renamed files use the modified revision’s working path', async () => {
  const h = harness();
  const v1 = revision('parent', 'old');
  const v2 = revision('commit', 'new');

  h.activate(new TabInputTextDiff(v1, v2), true);
  await h.toggle();
  assert.equal(h.input().original, v1);
  assert.equal(h.input().modified.toString(), file('new').toString());
});

for (const originalSide of [false, true]) {
  test(`a commit overview uses the selected file's parent from the ${originalSide ? 'original' : 'modified'} pane`, async () => {
    const h = harness(true);
    const parent = revision('parent', 'old');
    const commit = revision('commit', 'new');
    const selected = new TabInputTextDiff(parent, commit);
    const unrelated = new TabInputTextDiff(revision('other-parent'), revision('other-commit'));
    h.activate(new TabInputTextMultiDiff([unrelated, selected]), originalSide, 1);
    const selection = h.window.activeTextEditor.selection;

    await h.toggle();
    assert.equal(h.input().original, parent);
    assert.equal(h.input().modified.toString(), file('new').toString());
    assert.equal(h.window.activeTextEditor.selection, selection);
    assert.equal(h.window.activeTextEditor.revealed.start, selection.active);
    assert.equal(h.sidebarVisible(), true, 'an overview must retain the Source Control layout');
    assert.equal(h.calls.some(([id]) => id === 'workbench.action.closeSidebar'), false);

    await h.toggle();
    assert.equal(h.input().uri.toString(), file('new').toString());
    await h.toggle();
    assert.equal(h.input().original, parent);
    assert.equal(h.input().modified.toString(), file('new').toString());
  });
}

test('opening a standalone file from an overview compares the displayed commit with the working tree', async () => {
  const h = harness();
  const commit = revision('commit');
  h.activate(new TabInputTextMultiDiff([new TabInputTextDiff(revision('parent'), commit)]));
  h.activate({ uri: commit });
  await h.toggle();
  assert.equal(h.input().original, commit);
});

test('an overview never borrows a different file’s parent when the active revision has no pair', async () => {
  const h = harness();
  const commit = revision('unpaired', 'new');
  h.activate(new TabInputTextMultiDiff([new TabInputTextDiff(revision('parent'), revision('commit'))]));
  h.window.activeTextEditor.document.uri = commit;
  await h.toggle();
  assert.equal(h.input().original, commit);
  assert.equal(h.input().modified.toString(), file('new').toString());
});

test('switching files clears the remembered revision, even when returning before toggling', async () => {
  const h = harness();

  h.activate(new TabInputTextDiff(revision('parent'), revision('commit')));
  await h.toggle();
  await h.toggle();
  h.activate({ uri: file('b') });
  h.activate({ uri: file() });
  await h.toggle();
  assert.equal(h.calls.at(-1)[0], 'git.openChange');
});

test('ordinary diffs retain their base and a newly chosen historical diff replaces it', async () => {
  const h = harness();

  await h.toggle();
  assert.equal(h.calls[0][0], 'git.openChange');
  const base = h.input().original;

  await h.toggle();
  await h.toggle();
  assert.equal(h.input().original, base);
  const chosen = revision('other-parent');

  h.activate(new TabInputTextDiff(chosen, revision('other-commit')));
  await h.toggle();
  await h.toggle();
  await h.toggle();
  assert.equal(h.input().original, chosen);
});

test('queued presses follow the completed transition and recover after an opening failure', async () => {
  const h = harness();
  const v1 = revision('parent');

  h.activate(new TabInputTextDiff(v1, revision('commit')));
  h.fail(true);
  await h.toggle();
  h.fail(false);
  await Promise.all([h.toggle(), h.toggle(), h.toggle()]);
  assert.equal(h.input().original, v1);
  assert.equal(h.input().modified.scheme, 'file');
});

test('diff completes while unrelated navigation remains pending', async () => {
  const h = harness(false, true, ({ navigation = true } = {}) => {
    assert.equal(navigation, false);
    return navigation ? new Promise(() => {}) : Promise.resolve();
  });

  await h.toggle();
  await h.toggle();
  assert.equal(h.input().uri.scheme, 'file');
});

test('unfamiliar or malformed historical URIs do not open a guessed file', async () => {
  const h = harness();

  for (const uri of [new Uri('git', '/a', 'invalid'), new Uri('other', '/a')]) {
    h.activate(new TabInputTextDiff(revision('parent'), uri));
    await h.toggle();
  }

  assert.equal(h.calls.length, 0);
});

test('a standalone historical file opens an editable comparison and retains its revision and cursor', async () => {
  const h = harness();
  const original = revision('old-commit');

  h.activate({ uri: original });
  const selection = h.window.activeTextEditor.selection;

  await h.toggle();
  assert.equal(h.calls[0][0], 'vscode.diff');
  assert.equal(h.input().original, original);
  assert.equal(h.input().modified.toString(), file().toString());
  assert.equal(h.calls[0][4].viewColumn, 2);
  assert.equal(h.calls[0][4].selection, selection);
  assert.equal(h.window.activeTextEditor.selection, selection);
  await h.toggle();
  assert.equal(h.input().uri.toString(), file().toString());
  await h.toggle();
  assert.equal(h.input().original, original);
  assert.equal(h.window.activeTextEditor.selection, selection);
  assert.equal(
    h.calls.some(([id]) => id === 'git.openChange'),
    false,
  );
});

test('a newly opened standalone revision replaces the remembered comparison for the same file', async () => {
  const h = harness();

  h.activate(new TabInputTextDiff(revision('parent'), revision('commit')));
  await h.toggle();
  await h.toggle();
  const chosen = revision('chosen-commit');

  h.activate({ uri: chosen });
  await h.toggle();
  await h.toggle();
  await h.toggle();
  assert.equal(h.input().original, chosen);
  h.activate({ uri: file('b') });
  h.activate({ uri: file() });
  await h.toggle();
  assert.equal(h.calls.at(-1)[0], 'git.openChange');
});

test('standalone historical opening failures recover and queued presses follow the completed transition', async () => {
  const h = harness();
  const original = revision('old-commit');

  h.activate({ uri: original });
  h.fail(true);
  await h.toggle();
  h.fail(false);
  await Promise.all([h.toggle(), h.toggle(), h.toggle()]);
  assert.equal(h.input().original, original);
  assert.equal(h.input().modified.scheme, 'file');
});

test('a malformed standalone Git URI does not open a guessed file or the usual Git diff', async () => {
  const h = harness();

  h.activate({ uri: new Uri('git', '/display-name.git', 'invalid') });
  await h.toggle();
  assert.equal(h.calls.length, 0);
});

for (const visible of [false, true]) {
  test(`diff restores an initially ${visible ? 'visible' : 'hidden'} sidebar`, async () => {
    const h = harness(visible);

    await h.toggle();
    assert.equal(h.sidebarVisible(), false);
    await h.toggle();
    assert.equal(h.sidebarVisible(), visible);
  });
}

test('leaving a Source Control diff keeps the sidebar open and returning hides it', async () => {
  const h = harness(true);
  const original = revision('HEAD');

  h.activate(new TabInputTextDiff(original, file()));
  assert.equal(h.sidebarVisible(), true);
  await h.toggle();
  assert.equal(h.input().uri.toString(), file().toString());
  assert.equal(h.sidebarVisible(), true);
  assert.equal(
    h.calls.some(([id]) => id === 'workbench.action.closeSidebar'),
    false,
    'leaving a Source Control diff must not briefly hide the sidebar',
  );
  assert.equal(
    h.calls.some(([id]) => id === 'workbench.action.focusSideBar'),
    false,
    'an untouched sidebar must not be reopened',
  );
  await h.toggle();
  assert.equal(h.input().original, original);
  assert.equal(h.sidebarVisible(), false);
  assert.equal(h.calls.filter(([id]) => id === 'workbench.action.closeSidebar').length, 1);
  await h.toggle();
  assert.equal(h.sidebarVisible(), true);
});

test('diff captures and releases the layout on entry, exit and opening failure', async () => {
  const h = harness(true);

  await h.toggle();
  await h.toggle();
  assert.deepEqual(h.snapshots, ['capture', 'release', 'capture', 'release']);
  h.fail(true);
  await h.toggle();
  assert.equal(h.sidebarVisible(), true);
  assert.equal(h.frozen(), false);
});

for (const visible of [false, true]) {
  test(`without opting in, diff leaves an initially ${visible ? 'visible' : 'hidden'} sidebar alone and skips snapshots`, async () => {
    const h = harness(visible, false);

    await h.toggle();
    await h.toggle();
    assert.equal(h.sidebarVisible(), visible);
    assert.deepEqual(h.snapshots, []);
    assert.equal(
      h.calls.some(([id]) => id.startsWith('workbench.action.')),
      false,
    );
  });
}
