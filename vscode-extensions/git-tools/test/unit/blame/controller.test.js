const { createRequire } = require('node:module');
const sourceRequire = createRequire(
  require('node:path').resolve(__dirname, '../../../src/blame/controller.js'),
);
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function harness(
  uncommitted = false,
  load,
  sidebarVisible = false,
  layoutUpdate,
  autoHideSidebar = true,
  blameLayout = 'gutter',
) {
  const events = {};
  const rendered = [];
  const visualChanges = [];
  const rendererDocuments = [];
  const widths = [];
  const types = [];
  const disposedTypes = new Set();
  let width = 12;
  let formats = 0;
  let frozen = false;
  let captures = 0;
  let rendererStarts = 0;
  const subscriptions = [];
  const commands = new Map();
  const calls = [];
  const disposable = { dispose() {} };
  const subscribe = (name, handler) => {
    const previous = events[name];
    events[name] = (...args) => {
      previous?.(...args);
      handler(...args);
    };
    return disposable;
  };
  const uri = (value) => ({
    scheme: value.split(':')[0],
    fsPath: '/repo/file.js',
    query: value.startsWith('git:') ? JSON.stringify({ path: '/repo/file.js', ref: value.slice(4) }) : '',
    with: ({ scheme, path }) => uri(`${scheme}:${path}`),
    toString: () => value,
  });

  class Range {
    constructor(...args) {
      this.args = args;
    }
  }

  class TabInputTextDiff {
    constructor(original, modified) {
      Object.assign(this, { original, modified });
    }
  }

  const source = {
    document: { uri: uri('file:/repo/file.js'), version: 1, lineCount: 200, getText: () => 'code' },
    selection: { active: { line: 100 }, anchor: { line: 99 } },
    visibleRanges: [{ start: { line: 80 }, end: { line: 120 } }],
    scrollTop: 1607,
    scrollLeft: 35,
    viewColumn: 2,
    preview: true,
    options: { lineNumbers: 1 },
    setDecorations(type, entries) {
      assert.ok(!type.disposed, 'disposed decorations must never be reapplied');
      rendered.push(entries);
      visualChanges.push({
        frozen, entries,
        diff: window.tabGroups.activeTabGroup.activeTab?.input instanceof TabInputTextDiff,
      });
    },
    revealRange() {
      throw new Error('Returning must preserve native view state without revealing a range');
    },
  };
  const window = {
    activeTextEditor: source,
    visibleTextEditors: [source],
    activeColorTheme: { kind: 2 },
    tabGroups: {
      activeTabGroup: { viewColumn: 2, activeTab: { input: { uri: source.document.uri } } },
      get all() { return [this.activeTabGroup]; },
      onDidChangeTabs: (handler) => subscribe('tabs', handler),
      onDidChangeTabGroups: (handler) => subscribe('groups', handler),
    },
    createTextEditorDecorationType: (options) => {
      types.push(options);
      return {
        dispose() {
          this.disposed = true;
          disposedTypes.add(options);
        },
      };
    },
    onDidChangeVisibleTextEditors: (handler) => {
      events.visible = handler;
      return disposable;
    },
    onDidChangeActiveTextEditor: (handler) => subscribe('active', handler),
    onDidChangeActiveColorTheme: (handler) => {
      events.theme = handler;
      return disposable;
    },
    showErrorMessage: (message) => {
      throw new Error(message);
    },
    async showTextDocument(target, options) {
      assert.equal(target.toString(), source.document.uri.toString());
      assert.equal(options.viewColumn, 2);
      if (options.preview === false) {
        assert.ok(!('selection' in options), 'returning to blame must retain the saved view state');
      } else {
        assert.equal(options.selection, window.activeTextEditor.selection);
      }
      window.activeTextEditor = source;
      window.visibleTextEditors = [source];
      window.tabGroups.activeTabGroup.activeTab = { input: { uri: target } };
      events.active();
      events.visible(window.visibleTextEditors);
      events.tabs();

      return source;
    },
  };
  const repository = {
    state: {
      HEAD: { commit: 'initial' },
      onDidChange: (handler) => {
        events.head = handler;
        return disposable;
      },
    },
  };
  const vscode = {
    extensions: {
      getExtension: () => ({
        activate: async () => ({
          getAPI: () => ({
            repositories: [repository],
            onDidOpenRepository: () => disposable,
          }),
        }),
      }),
    },
    window,
    Range,
    TabInputTextDiff,
    TextEditorRevealType: { InCenter: 0 },
    TextEditorLineNumbersStyle: { Off: 0, On: 1, Relative: 2, Interval: 3 },
    ConfigurationTarget: { Global: 1 },
    DecorationRangeBehavior: { ClosedClosed: 1 },
    ThemeColor: class { constructor(id) { this.id = id; } },
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    Uri: { parse: uri, from: ({ scheme, path }) => uri(`${scheme}:${path}`) },
    MarkdownString: class {
      appendText() {}
    },
    workspace: {
      getConfiguration: () => {
        // VS Code returns a snapshot; updates require a fresh configuration object.
        const snapshot = width;

        return {
          inspect: (name) => ({ globalValue: name === 'blameLayout' ? blameLayout
            : name === 'autoHideSidebar' ? autoHideSidebar : snapshot }),
          get: (name, fallback) =>
            name === 'lineDecorationsWidth'
              ? snapshot
              : name === 'autoHideSidebar'
                ? autoHideSidebar
                : name === 'blameLayout' ? blameLayout ?? fallback : fallback,
          update: async (name, value) => {
            widths.push(value);
            await layoutUpdate?.();
            width = value;
          },
        };
      },
      registerTextDocumentContentProvider: (scheme, provider) => {
        events.content = provider.provideTextDocumentContent;
        return disposable;
      },
      onDidChangeTextDocument: (handler) => {
        events.change = handler;
        return disposable;
      },
      onDidCloseTextDocument: (handler) => {
        events.close = handler;
        return disposable;
      },
      onDidChangeConfiguration: (handler) => subscribe('configuration', handler),
    },
    commands: {
      registerCommand(name, handler) {
        commands.set(name, handler);
        return disposable;
      },
      async executeCommand(name, ...args) {
        calls.push(name);
        if (name === 'setContext') {
          return;
        }
        if (name === 'workbench.action.closeSidebar') {
          sidebarVisible = false;
          return;
        }
        if (name === 'workbench.action.focusSideBar') {
          sidebarVisible = true;
          return;
        }
        if (name === 'workbench.action.focusActiveEditorGroup') {
          return;
        }
        if (name === 'workbench.action.keepEditor') {
          source.preview = false;
          return;
        }
        assert.equal(
          source.preview,
          false,
          'source preview must be retained before opening the diff',
        );
        assert.ok(name === 'vscode.diff' || name === 'git.openChange');
        const original = name === 'vscode.diff' ? args[0] : uri('git:HEAD');
        const modified = name === 'vscode.diff' ? args[1] : source.document.uri;

        activateDiff(original, modified);
      },
    },
  };
  const lines = Array.from({ length: 200 }, (_, line) => ({
    commit: (uncommitted ? '0' : 'a').repeat(40),
    summary: 'Change',
    filename: 'file.js',
    'author-time': '1700000000',
    originalLine: line - 10,
  }));
  const sandbox = {
    exports: {},
    setTimeout,
    clearTimeout,
    require: (id) => {
      if (id === 'vscode') {
        return vscode;
      }
      if (id === '../layout/renderer') {
        return {
          create: (api, context) => sourceRequire('../layout/renderer').create(api, context, () => {
            rendererStarts++;
            return {
            async prepare() {},
            async setBlameDocuments(documents) {
              rendererDocuments.push(documents);
              return false;
            },
            async freeze() {
              assert.equal(frozen, false);
              frozen = true;
              captures++;

              return async () => {
                frozen = false;
              };
            },
            async dispose() {
              frozen = false;
            },
            };
          }),
        };
      }
      if (id === '../git/blame') {
        return {
          blame: load || (async () => ({ root: '/repo', lines })),
          revisionPair: async () => ({ before: 'old', after: 'new' }),
        };
      }
      if (id === './annotations') {
        const format = sourceRequire('./formatting');

        return {
          create: (api) =>
            sourceRequire('./annotations').create(api, {
              ...format,
              formatLine(...args) {
                formats++;
                return format.formatLine(...args);
              },
            }),
        };
      }
      if (id === './formatting') {
        const format = sourceRequire(id);

        return {
          ...format,
          formatLine(...args) {
            formats++;
            return format.formatLine(...args);
          },
        };
      }

      return sourceRequire(id);
    },
  };

  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '../../../src/blame/controller.js'), 'utf8'),
    sandbox,
  );
  const controller = sandbox.exports.register({ subscriptions });
  const diffSandbox = { ...sandbox, exports: {} };
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '../../../src/diff/controller.js'), 'utf8'),
    diffSandbox,
  );
  const diff = diffSandbox.exports.register(
    { subscriptions },
    { enabled: () => false, acquire: async () => {}, release: async () => {} },
    {},
    controller,
  );

  function activateDiff(original, modified, event = 'active') {
    const editor = modified.scheme === 'file'
      ? { ...source, document: modified.toString() === source.document.uri.toString()
        ? source.document : { ...source.document, uri: modified } }
      : { document: { uri: modified }, viewColumn: 2, selection: source.selection };
    window.tabGroups.activeTabGroup.activeTab = { input: new TabInputTextDiff(original, modified) };
    window.activeTextEditor = editor;
    window.visibleTextEditors = [editor];
    if (event) events[event](window.visibleTextEditors);
    return editor;
  }

  return {
    source,
    window,
    calls,
    events,
    rendered,
    visualChanges,
    rendererDocuments,
    widths,
    types,
    disposedTypes,
    controller,
    uri,
    activateDiff,
    normalToggle: () => commands.get('gitTools.toggleDiff')(),
    diff,
    frozen: () => frozen,
    captures: () => captures,
    rendererStarts: () => rendererStarts,
    formats: () => formats,
    dispose: () => subscriptions.forEach((subscription) => subscription.dispose()),
    head: (commit) => {
      repository.state.HEAD = { commit };
      events.head();
    },
    enable: () =>
      commands.get(sidebarVisible ? 'gitTools.toggleBlameWithSidebar' : 'gitTools.toggleBlame')(),
    sidebarVisible: () => sidebarVisible,
    openSidebar: () => {
      sidebarVisible = true;
    },
    configure: async (layout, autoHide = autoHideSidebar) => {
      blameLayout = layout;
      autoHideSidebar = autoHide;
      events.configuration({ affectsConfiguration: (name) => name === 'gitTools' });
      await controller.settled();
    },
    toggle: () => controller.toggleDiff(window.activeTextEditor),
  };
}

for (const autoHide of [false, true]) {
  for (const layout of ['inline', null]) {
    test(`${layout || 'default'} blame keeps the renderer disabled with autoHideSidebar=${autoHide}`, async () => {
      const h = harness(false, undefined, true, undefined, autoHide, layout);
      await pause(200);
      await h.enable();
      assert.ok(h.types.length > 0);
      assert.ok(h.types.every((type) => typeof type.before?.contentText === 'string' && !type.before.contentIconPath && !type.gutterIconPath && !type.backgroundColor));
      assert.deepEqual(h.widths, []);
      assert.equal(h.rendererStarts(), 0);
      assert.equal(h.captures(), 0);
      assert.equal(h.sidebarVisible(), !autoHide);
      assert.ok(h.rendered.some((entries) => entries.length));
      await h.enable();
      assert.equal(h.sidebarVisible(), true);
      assert.equal(h.rendererStarts(), 0);
      h.dispose();
    });
  }
}

for (const uncommitted of [false, true]) {
  test(`inline ${uncommitted ? 'uncommitted' : 'committed'} labels set their own font style`, async () => {
    const h = harness(uncommitted, undefined, false, undefined, false, 'inline');
    await h.enable();
    const labels = h.types.filter((type) => type.before?.width?.endsWith('ch'));

    assert.ok(labels.length > 0);
    for (const { before } of labels) {
      assert.equal(before.fontStyle, uncommitted ? 'italic' : 'normal');
      if (uncommitted && before.contentText.trim()) {
        assert.equal(before.contentText.trim(), 'uncommitted');
      }
    }
    h.dispose();
  });
}

test('changing layouts restores the gutter and replaces annotations without restarting', async () => {
  const h = harness(false, undefined, true);
  await h.enable();
  const oldTypes = [...h.types];
  assert.deepEqual(h.widths, ['43ch']);
  await h.configure('inline');
  assert.deepEqual(h.widths, ['43ch', 12]);
  assert.ok(oldTypes.every((type) => h.disposedTypes.has(type)));
  assert.ok(h.types.at(-1).before?.contentText);
  const starts = h.rendererStarts();
  await h.enable();
  await h.enable();
  assert.equal(h.rendererStarts(), starts);
  await h.configure('gutter', false);
  assert.equal(h.widths.at(-1), '43ch');
  assert.ok(h.types.at(-1).gutterIconPath);
  assert.equal(h.sidebarVisible(), true);
  await h.enable();
  assert.equal(h.widths.at(-1), 12);
  h.dispose();
});

test('blamed tabs hidden during a layout change publish their new decoration keys on return', async () => {
  const h = harness();
  await h.enable();
  const other = { ...h.source, document: { ...h.source.document, uri: h.uri('file:/repo/other.js') } };
  const activate = (editor) => {
    h.window.activeTextEditor = editor;
    h.window.visibleTextEditors = [editor];
    h.window.tabGroups.activeTabGroup.activeTab = { input: { uri: editor.document.uri } };
    h.events.active();
  };
  activate(other);
  await h.enable();
  await h.configure('inline');
  await h.configure('gutter');
  activate(h.source);
  await h.controller.settled();
  assert.ok(h.rendererDocuments.at(-1).some((document) => document.uri === h.source.document.uri.toString()),
    'the returning tab must be registered with the gutter service before painting');
  h.dispose();
});

test('bursts of focus and visibility events do not resend unchanged context or annotations', async () => {
  const h = harness();

  await h.enable();
  const calls = h.calls.length;
  const rendered = h.rendered.length;

  for (let event = 0; event < 20; event++) {
    h.events.active();
    h.events.visible([h.source]);
  }

  await h.controller.settled();
  assert.equal(h.calls.length, calls);
  assert.equal(h.rendered.length, rendered);
  await h.enable();
  await h.enable();
  assert.ok(
    h.rendered.length > rendered,
    'showing blame again must reapply annotations cleared on exit',
  );
  h.dispose();
});

for (const visible of [false, true]) {
  test(`without opting in, blame leaves an initially ${visible ? 'visible' : 'hidden'} sidebar alone and skips snapshots`, async () => {
    const h = harness(false, undefined, visible, undefined, false, null);

    await h.enable();
    assert.ok(h.rendered.some((entries) => entries.length));
    await h.enable();
    assert.deepEqual(h.widths, []);
    assert.equal(h.rendererStarts(), 0);
    assert.equal(h.sidebarVisible(), visible);
    assert.equal(h.captures(), 0);
    assert.equal(
      h.calls.some((id) => id.startsWith('workbench.action.')),
      false,
    );
    h.dispose();
  });
}

for (const uncommitted of [false, true]) {
  test(`repeated ${uncommitted ? 'uncommitted' : 'commit'} diff trips preserve the native viewport`, async () => {
    const h = harness(uncommitted);

    await h.enable();
    const selection = h.source.selection;

    for (let round = 0; round < 10; round++) {
      assert.equal(await h.toggle(), true);
      assert.equal(await h.toggle(), true);
      assert.equal(h.window.activeTextEditor, h.source);
      assert.equal(h.source.selection, selection);
      assert.equal(h.source.scrollTop, 1607);
      assert.equal(h.source.scrollLeft, 35);
    }

    assert.equal(h.calls.filter((name) => name === 'workbench.action.keepEditor').length, 10);
  });
}

for (const uncommitted of [false, true]) {
  test(`Cmd+D preserves blame only for its own ${uncommitted ? 'working tree' : 'commit'} diff`, async () => {
    const h = harness(uncommitted);
    await h.enable();

    for (let trip = 0; trip < 3; trip++) {
      await h.normalToggle();
      await h.diff.settled();
      assert.ok(h.window.tabGroups.activeTabGroup.activeTab.input.modified);
      assert.equal(h.widths.at(-1), 12, 'the diff must release the blame layout');
      await h.normalToggle();
      await h.diff.settled();
      assert.equal(h.window.activeTextEditor, h.source);
      assert.equal(h.widths.at(-1), '43ch', 'the retained file must return to blame');
    }

    assert.ok(h.visualChanges.filter(change => change.diff).every(change => !change.entries.length));
    h.dispose();
  });
}

for (const event of ['active', 'visible', 'tabs', 'groups']) {
  test(`a historical diff disables file blame on a ${event} event and Cmd+D keeps the chosen comparison`, async () => {
    const h = harness();
    h.source.revealRange = () => {};
    await h.enable();
    h.source.preview = false;
    const original = h.uri('git:parent');
    h.activateDiff(original, h.uri('git:commit'), event);
    await h.controller.settled();
    await h.normalToggle();
    await h.diff.settled();
    assert.equal(h.window.tabGroups.activeTabGroup.activeTab.input.original, original);
    assert.equal(h.window.tabGroups.activeTabGroup.activeTab.input.modified.scheme, 'file');
    assert.equal(h.widths.at(-1), 12);
    assert.equal(await h.toggle(), false, 'a working tree diff must not start a blame comparison');
    await h.enable();
    assert.equal(await h.toggle(), false, 'Cmd+B inside a diff must leave blame disabled');
    for (let trip = 0; trip < 3; trip++) {
      await h.normalToggle();
      assert.equal(h.window.activeTextEditor, h.source);
      assert.equal(await h.toggle(), false, 'returning to the file must leave blame disabled');
      await h.normalToggle();
      assert.equal(h.window.tabGroups.activeTabGroup.activeTab.input.original, original);
    }
    h.events.theme();
    await pause(200);
    assert.ok(h.visualChanges.filter(change => change.diff).every(change => !change.entries.length));
    assert.equal(h.calls.filter(name => name === 'workbench.action.keepEditor').length, 0);
    h.dispose();
  });
}

for (const reuseTab of [false, true]) {
  test(`a ${reuseTab ? 'revisited' : 'separately opened'} diff of the same working file cannot inherit a blame return path`, async () => {
    const h = harness(true);
    await h.enable();
    await h.toggle();
    const tab = h.window.tabGroups.activeTabGroup.activeTab;
    const { original, modified } = tab.input;
    await h.toggle();
    h.activateDiff(original, modified, null);
    if (reuseTab) h.window.tabGroups.activeTabGroup.activeTab = tab;
    h.events.tabs();
    await h.controller.settled();
    assert.equal(await h.toggle(), false);
    assert.equal(h.widths.at(-1), 12);
    h.dispose();
  });
}

test('reopening an old commit diff uses the ordinary file/diff toggle with blame disabled', async () => {
  const h = harness();
  h.source.revealRange = () => {};
  await h.enable();
  await h.toggle();
  const tab = h.window.tabGroups.activeTabGroup.activeTab;
  const editor = h.window.activeTextEditor;
  editor.revealRange = () => {};
  await h.toggle();
  h.window.tabGroups.activeTabGroup.activeTab = tab;
  h.window.activeTextEditor = editor;
  h.window.visibleTextEditors = [editor];
  h.events.tabs();
  await h.normalToggle();
  assert.equal(h.window.tabGroups.activeTabGroup.activeTab.input.original, tab.input.original);
  assert.equal(h.window.tabGroups.activeTabGroup.activeTab.input.modified.scheme, 'file');
  h.events.close({ uri: tab.input.original });
  h.events.close({ uri: tab.input.modified });
  assert.equal(h.events.content(tab.input.original), 'old');
  assert.equal(h.events.content(tab.input.modified), 'new');
  await h.normalToggle();
  assert.equal(h.window.activeTextEditor, h.source);
  assert.equal(await h.toggle(), false);
  await h.normalToggle();
  assert.equal(h.window.tabGroups.activeTabGroup.activeTab.input.original, tab.input.original);
  assert.ok(h.visualChanges.filter(change => change.diff).every(change => !change.entries.length));
  h.dispose();
});

test('leaving a blame diff for another tab ends its special return path', async () => {
  const h = harness(true);
  await h.enable();
  await h.toggle();
  const tab = h.window.tabGroups.activeTabGroup.activeTab;
  const editor = h.window.activeTextEditor;
  const other = { uri: h.uri('file:/repo/other.js') };
  h.window.tabGroups.activeTabGroup.activeTab = { input: other };
  h.window.activeTextEditor = { ...h.source, document: other };
  h.events.tabs();
  h.window.tabGroups.activeTabGroup.activeTab = tab;
  h.window.activeTextEditor = editor;
  h.events.tabs();
  await h.controller.settled();
  assert.equal(await h.toggle(), false);
  h.dispose();
});

for (const side of ['original', 'modified']) {
  test(`a working file in the ${side} diff pane loses blame without affecting other files`, async () => {
    const h = harness();
    await h.enable();
    const file = h.source.document.uri;
    const other = h.uri('file:/repo/other.js');
    h.activateDiff(side === 'original' ? other : h.uri('other:revision'), other, 'tabs');
    await h.controller.settled();
    h.window.activeTextEditor = h.source;
    h.window.visibleTextEditors = [h.source];
    h.window.tabGroups.activeTabGroup.activeTab = { input: { uri: file } };
    h.events.tabs();
    await h.controller.settled();
    assert.equal(h.widths.at(-1), '43ch', 'an unrelated diff must preserve file blame');
    h.activateDiff(side === 'original' ? file : other, side === 'modified' ? file : other, 'tabs');
    await h.controller.settled();
    assert.equal(await h.toggle(), false);
    assert.equal(h.widths.at(-1), 12);
    h.dispose();
  });
}

test('opening an external diff during attribution prevents a late result from restoring blame', async () => {
  let finish;
  const h = harness(false, () => new Promise(resolve => { finish = resolve; }));
  const enabling = h.enable();
  await new Promise(resolve => setImmediate(resolve));
  h.activateDiff(h.uri('git:parent'), h.source.document.uri, 'visible');
  finish(attribution('Too late'));
  await enabling;
  await h.controller.settled();
  assert.equal(await h.toggle(), false);
  assert.equal(h.rendered.length, 0);
  assert.equal(h.widths.length, 0);
  h.dispose();
});

test('blame reserves the gutter, renders the age bar first and restores the width', async () => {
  const h = harness();

  await h.enable();
  assert.deepEqual(h.widths, ['43ch']);
  const rendering = h.types.find((type) => type.gutterIconPath && !type.isWholeLine);
  const layout = h.types.find((type) => type.backgroundColor).backgroundColor;

  assert.equal(rendering.before, undefined, 'blame must not occupy inline code space');
  assert.match(
    layout,
    /:has\(&\) \.line-numbers.*translateX\(41ch\)/,
    'native numbers move into the reserved gutter after annotations',
  );
  const svg = decodeURIComponent(rendering.gutterIconPath.toString().split(',')[1]);

  assert.match(svg, /Change/);
  assert.ok(svg.indexOf('<rect') < svg.indexOf('<text'));
  assert.match(svg, /<rect x="0" width="3"/);
  assert.match(svg, /<text x="1ch"/);
  assert.match(svg, /font-style="normal"/);
  assert.match(rendering.gutterIconSize, /width: 41ch/);
  assert.match(layout, /\.sticky-line-number-inner/);
  assert.match(layout, /\.sticky-line-number > \.codicon/);
  assert.match(layout, /@container \(min-width: 41ch\)/);
  assert.match(rendering.gutterIconSize, /visibility: hidden; @container/);
  assert.match(layout, /\.cldr \{ width: 16px !important/);
  assert.match(layout, /var\(--vscode-sideBar-background/);
  assert.match(layout, /var\(--vscode-panel-border/);
  assert.match(layout, /background-image: linear-gradient/);
  assert.match(layout, /\.sticky-widget-line-numbers/);
  await h.enable();
  assert.deepEqual(h.widths, ['43ch', 12]);
});

test('blame can be switched off without waiting for an unfinished lookup', async () => {
  let finish;
  const h = harness(false, () => new Promise((resolve) => { finish = resolve; }));
  const enabling = h.enable();

  await new Promise((resolve) => setImmediate(resolve));
  let timer;
  await Promise.race([
    h.enable(),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Blame off waited for Git')), 500); }),
  ]).finally(() => clearTimeout(timer));
  finish(attribution('Too late'));
  await enabling;
  assert.equal(h.widths.length, 0);
  h.dispose();
});

test('rapid edits coalesce into one Git refresh and disabling cancels pending work', async () => {
  let count = 0;
  const h = harness(false, async () => {
    count++;
    return { root: '/repo', lines: [] };
  });

  await h.enable();

  for (let i = 0; i < 10; i++) {
    h.source.document.version++;
    h.events.change({ document: h.source.document });
  }

  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(count, 2);
  h.events.change({ document: h.source.document });
  await h.enable();
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(count, 2);
});

test('saving without content changes neither clears annotations nor repeats Git attribution', async () => {
  let loads = 0;
  const h = harness(false, async () => {
    loads++;
    return attribution('Saved');
  });
  await h.enable();
  const rendered = h.rendered.length;
  h.events.change({ document: h.source.document, contentChanges: [] });
  await pause(200);
  assert.equal(loads, 1);
  assert.equal(h.rendered.length, rendered);
  h.dispose();
});

test('pending attribution retains existing labels and publishes replacements before disposing them', async () => {
  let finish;
  let loads = 0;
  const h = harness(false, () => ++loads === 1 ? attribution('Before') : new Promise(resolve => { finish = resolve; }));
  await h.enable();
  const previous = [...h.types.filter(type => type.gutterIconPath)];
  const rendered = h.rendered.length;
  h.source.document.version++;
  h.events.change({ document: h.source.document, contentChanges: [{}] });
  await pause(200);
  assert.equal(h.rendered.length, rendered, 'the pending lookup must retain the previous decorations');
  assert.ok(previous.every(type => !h.disposedTypes.has(type)));
  const render = h.source.setDecorations;
  h.source.setDecorations = function (type, entries) {
    assert.ok(previous.every(type => !h.disposedTypes.has(type)), 'old labels must survive until all replacement decorations are published');
    return render.call(this, type, entries);
  };
  finish(attribution('After'));
  await new Promise(resolve => setImmediate(resolve));
  await h.controller.settled();
  assert.ok(h.rendered.length > rendered);
  assert.ok(h.rendered.slice(rendered).every(entries => entries.length), 'replacement must not clear the gutter');
  assert.ok(previous.some(type => h.disposedTypes.has(type)));
  h.dispose();
});

test('closing an unrelated document during activation leaves the blame gutter enabled', async () => {
  const h = harness();
  const enabling = h.enable();

  h.events.close({ uri: { toString: () => 'untitled:unrelated' } });
  await enabling;
  assert.deepEqual(h.widths, ['43ch']);
  await h.enable();
  assert.deepEqual(h.widths, ['43ch', 12]);
});

for (const visible of [true, false]) {
  test(`sidebar initially ${visible ? 'visible' : 'hidden'} is restored on leaving blame`, async () => {
    const h = harness(false, undefined, visible);

    await h.enable();
    assert.equal(h.sidebarVisible(), false);
    const other = { document: { uri: { toString: () => 'file:/repo/other.js' } } };

    h.window.activeTextEditor = other;
    h.window.visibleTextEditors = [other];
    h.events.active(other);
    await h.controller.settled();
    assert.equal(h.widths.at(-1), 12);
    assert.equal(h.sidebarVisible(), visible);
    h.window.activeTextEditor = h.source;
    h.window.visibleTextEditors = [h.source];
    h.events.active(h.source);
    await h.controller.settled();
    assert.equal(h.widths.at(-1), '43ch');
    assert.equal(h.sidebarVisible(), false);
    await h.enable();
    assert.equal(h.sidebarVisible(), visible);
  });
}

test('unchanged visibility changes and repeated toggles reuse blame data', async () => {
  let loads = 0;
  const h = harness(false, async () => {
    loads++;
    return { root: '/repo', lines: [] };
  });

  await h.enable();
  h.events.visible([h.source]);
  h.events.visible([h.source]);
  await h.enable();
  await h.enable();
  assert.equal(loads, 1);
  h.source.document.version++;
  h.events.change({ document: h.source.document });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(loads, 2);
});

test('restoring the sidebar leaves it open if it was manually reopened during blame', async () => {
  const h = harness(false, undefined, true);

  await h.enable();
  h.openSidebar();
  await h.enable();
  assert.equal(h.sidebarVisible(), true);
});

test('age bars follow light, dark and high-contrast theme changes without resizing', async () => {
  const h = harness();

  await h.enable();
  const colour = () =>
    decodeURIComponent(
      h.types
        .filter((type) => type.gutterIconPath)
        .at(-1)
        .gutterIconPath.toString()
        .split(',')[1],
    ).match(/<rect[^>]*fill="([^"]+)"/)[1];

  assert.equal(colour(), '#ffe7d1');

  for (const [kind, expected] of [
    [1, '#54230d'],
    [3, '#ffe7d1'],
    [4, '#54230d'],
    [2, '#ffe7d1'],
  ]) {
    h.window.activeColorTheme = { kind };
    h.events.theme();
    assert.equal(colour(), expected);
  }

  assert.deepEqual(h.widths, ['43ch']);
});

test('slow Git leaves the sidebar and gutter untouched until annotations are ready', async () => {
  let finish;
  const loading = new Promise((resolve) => {
    finish = resolve;
  });
  const h = harness(false, () => loading, true);
  const enabling = h.enable();

  await new Promise((resolve) => setImmediate(resolve));
  // Layout events while Git is pending must also leave the existing layout alone.
  h.events.visible([h.source]);
  await h.controller.settled();
  assert.equal(h.sidebarVisible(), true);
  assert.deepEqual(h.widths, []);
  assert.equal(h.rendered.length, 0);
  finish({ root: '/repo', lines: [{ commit: 'a'.repeat(40), summary: 'Ready' }] });
  await enabling;
  assert.equal(h.sidebarVisible(), false);
  assert.deepEqual(h.widths, ['43ch']);
  assert.ok(h.rendered.some((entries) => entries.length));
});

test('layout stays frozen through pending gutter updates and is released in both directions', async () => {
  let finish;
  const h = harness(
    false,
    undefined,
    true,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const enabling = h.enable();

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.widths, ['43ch']);
  assert.equal(h.sidebarVisible(), false);
  assert.ok(h.rendered.some((entries) => entries.length));
  assert.equal(h.frozen(), true);
  finish();
  await enabling;
  assert.equal(h.frozen(), false);
  const disabling = h.enable();

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.widths, ['43ch', 12]);
  assert.equal(h.sidebarVisible(), true);
  assert.equal(h.frozen(), true);
  finish();
  await disabling;
  assert.equal(h.frozen(), false);
  assert.equal(h.captures(), 2);
});

test('annotations are added and removed only behind the captured frame', async () => {
  const h = harness(false, undefined, true);

  await h.enable();
  assert.ok(h.visualChanges.length);
  assert.ok(h.visualChanges.every((change) => change.frozen));
  h.visualChanges.length = 0;
  await h.enable();
  assert.ok(h.visualChanges.length);
  assert.ok(h.visualChanges.every((change) => change.frozen));
});

test('a failed gutter update releases the snapshot and restores the sidebar', async () => {
  const errors = [];
  const h = harness(false, undefined, true, async () => {
    throw new Error('Settings write failed');
  });

  h.window.showErrorMessage = (message) => errors.push(message);
  await h.enable();
  await h.controller.settled();
  assert.equal(h.frozen(), false);
  assert.equal(h.sidebarVisible(), true);
  assert.deepEqual(errors, []);
});

test('an edit during the initial Git request delays layout until fresh attribution arrives', async () => {
  const loads = [];
  const h = harness(
    false,
    () =>
      new Promise((resolve) => {
        loads.push(resolve);
      }),
    true,
  );
  const enabling = h.enable();

  await new Promise((resolve) => setImmediate(resolve));
  h.source.document.version++;
  h.events.change({ document: h.source.document });
  const data = { root: '/repo', lines: [{ commit: 'a'.repeat(40), summary: 'Fresh' }] };

  loads[0](data);
  await enabling;
  assert.equal(h.sidebarVisible(), true);
  assert.deepEqual(h.widths, []);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(loads.length, 2);
  loads[1](data);
  await new Promise((resolve) => setImmediate(resolve));
  await h.controller.settled();
  assert.equal(h.sidebarVisible(), false);
  assert.deepEqual(h.widths, ['43ch']);
});

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const attribution = (summary) => ({ root: '/repo', lines: [{ commit: 'a'.repeat(40), summary }] });

test('background preload prepares the first toggle without changing the visible editor', async () => {
  const h = harness();

  await pause(200);
  assert.equal(h.formats(), 200);
  assert.ok(h.types.some((type) => type.gutterIconPath));
  assert.equal(h.rendered.length, 0);
  assert.equal(h.widths.length, 0);
  assert.equal(h.calls.length, 0);
  assert.equal(await h.toggle(), false, 'preloading must not enable historical diff behaviour');
  const annotationTypes = () =>
    h.types.filter((type) => !type.backgroundColor?.includes('transition:')).length;
  const types = annotationTypes();

  await h.enable();
  assert.equal(
    h.formats(),
    200,
    'the first toggle must reuse prepared labels and hover information',
  );
  assert.equal(annotationTypes(), types);
  const entries = h.rendered.filter((entries) => entries.length);

  await h.enable();
  assert.ok(h.rendered.at(-1).length === 0);
  const before = h.rendered.length;

  await h.enable();
  assert.equal(annotationTypes(), types, 'showing blame again must reuse decoration types');
  assert.equal(h.formats(), 200);
  assert.deepEqual(h.rendered.slice(before), entries, 'showing blame again reuses prepared ranges');
});

test('a toggle during background loading shares the request and waits before changing layout', async () => {
  let loads = 0;
  let finish;
  const h = harness(
    false,
    () => {
      loads++;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
    true,
  );

  await pause(200);
  assert.equal(loads, 1);
  const enabling = h.enable();

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(loads, 1);
  assert.equal(h.rendered.length, 0);
  assert.equal(h.widths.length, 0);
  assert.equal(h.sidebarVisible(), true);
  finish(attribution('Preloaded'));
  await enabling;
  assert.equal(loads, 1);
  assert.equal(h.formats(), 1);
  assert.deepEqual(h.widths, ['43ch']);
});

test('hidden edits refresh prepared blame and never display stale annotations on the next toggle', async () => {
  let loads = 0;
  const h = harness(false, async () => attribution(`Revision ${++loads}`));

  await pause(200);
  h.source.document.version++;
  h.events.change({ document: h.source.document });
  await pause(200);
  assert.equal(loads, 2);
  assert.equal(h.widths.length, 0);
  assert.equal(h.rendered.length, 0);
  const formats = h.formats();

  await h.enable();
  assert.equal(h.formats(), formats);
  assert.equal(loads, 2);
  assert.match(
    decodeURIComponent(
      h.types
        .filter((type) => type.gutterIconPath)
        .at(-1)
        .gutterIconPath.toString(),
    ),
    /Revision\s2/,
  );
  await h.enable();
  await h.enable();
});

test('background Git errors stay silent and explicit toggles retry', async () => {
  let loads = 0;
  const h = harness(false, async () => {
    if (++loads === 1) {
      throw new Error('Not a repository');
    }
    return attribution('Retry');
  });

  await pause(200);
  assert.equal(loads, 1);
  assert.equal(h.widths.length, 0);
  await h.enable();
  assert.equal(loads, 2);
  assert.deepEqual(h.widths, ['43ch']);
});

for (const action of ['close', 'dispose']) {
  test(`${action} during preload prevents late results from preparing or displaying decorations`, async () => {
    let finish;
    const h = harness(
      false,
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );

    await pause(200);
    if (action === 'close') {
      h.events.close(h.source.document);
    } else {
      h.dispose();
    }
    finish(attribution('Too late'));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(h.types.length, 0);
    assert.equal(h.rendered.length, 0);
    assert.equal(h.widths.length, 0);
  });
}

test('switching tabs before the preload delay avoids loading the abandoned file', async () => {
  let loads = 0;
  const h = harness(false, async () => {
    loads++;
    return attribution('Current');
  });
  const other = {
    ...h.source,
    document: {
      ...h.source.document,
      uri: { scheme: 'file', fsPath: '/repo/other.js', toString: () => 'file:/repo/other.js' },
    },
  };

  h.window.activeTextEditor = other;
  h.window.visibleTextEditors = [other];
  h.events.active(other);
  await pause(200);
  assert.equal(loads, 1);
  assert.equal(h.widths.length, 0);
  await h.enable();
  assert.equal(loads, 1);
});

test('repository changes invalidate a pending preload even when the document version is unchanged', async () => {
  const loads = [];
  const h = harness(
    false,
    () =>
      new Promise((resolve) => {
        loads.push(resolve);
      }),
  );

  await pause(200);
  h.head('next');
  await pause(200);
  assert.equal(loads.length, 2);
  loads[0](attribution('Obsolete'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.types.length, 0);
  loads[1](attribution('Current'));
  await new Promise((resolve) => setImmediate(resolve));
  const formats = h.formats();

  await h.enable();
  assert.equal(loads.length, 2);
  assert.equal(h.formats(), formats);
  assert.match(
    decodeURIComponent(
      h.types
        .filter((type) => type.gutterIconPath)
        .at(-1)
        .gutterIconPath.toString(),
    ),
    /Current/,
  );
});

test('uncommitted decorations use a dedicated colour and omit age bars in every theme', async () => {
  const { uncommittedColour } = require('../../../src/blame/formatting');
  const h = harness(true);

  await h.enable();

  for (const kind of [1, 2, 3, 4]) {
    h.window.activeColorTheme = { kind };
    h.events.theme();
    const icons = h.types
      .filter((type) => type.gutterIconPath)
      .map((type) => decodeURIComponent(type.gutterIconPath.toString()).replace(/\u00a0/g, ' '));

    assert.ok(icons.some((svg) => svg.includes('uncommitted')));

    for (const svg of icons) {
      assert.doesNotMatch(svg, /<rect|>now/);
      assert.ok(svg.includes(`fill="${uncommittedColour}"`));
      assert.ok(svg.includes('font-style="italic"'));
    }
  }
});
