const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function harness(uncommitted = false, load, sidebarVisible = false) {
  const events = {}, rendered = [], widths = [], types = [];
  let width = 12;
  const commands = new Map(), calls = [];
  const disposable = { dispose() {} };
  const uri = value => ({ scheme: value.startsWith('file:') ? 'file' : 'blame-revision',
    fsPath: '/repo/file.js', toString: () => value });
  class Range { constructor(...args) { this.args = args; } }
  class TabInputTextDiff {
    constructor(original, modified) { Object.assign(this, { original, modified }); }
  }
  const source = {
    document: { uri: uri('file:/repo/file.js'), version: 1, lineCount: 200, getText: () => 'code' },
    selection: { active: { line: 100 }, anchor: { line: 99 } },
    visibleRanges: [{ start: { line: 80 }, end: { line: 120 } }],
    scrollTop: 1607, scrollLeft: 35, viewColumn: 2, preview: true,
    setDecorations(type, entries) { rendered.push(entries); },
    revealRange() { throw new Error('Returning must preserve native view state without revealing a range'); },
  };
  const window = {
    activeTextEditor: source, visibleTextEditors: [source],
    tabGroups: { activeTabGroup: { activeTab: { input: { uri: source.document.uri } } } },
    createTextEditorDecorationType: options => { types.push(options); return { dispose() {} }; },
    onDidChangeVisibleTextEditors: handler => { events.visible = handler; return disposable; },
    onDidChangeActiveTextEditor: handler => { events.active = handler; return disposable; },
    showErrorMessage: message => { throw new Error(message); },
    async showTextDocument(target, options) {
      assert.equal(target, source.document.uri);
      assert.equal(options.viewColumn, 2);
      assert.ok(!('selection' in options));
      window.activeTextEditor = source;
      window.tabGroups.activeTabGroup.activeTab.input = { uri: target };
      return source;
    },
  };
  const vscode = {
    window, Range, TabInputTextDiff, ConfigurationTarget: { Global: 1 },
    Uri: { parse: uri, from: ({ scheme, path }) => uri(`${scheme}:${path}`) },
    MarkdownString: class { appendText() {} },
    workspace: {
      getConfiguration: () => {
        // VS Code returns a snapshot; updates require a fresh configuration object.
        const snapshot = width;
        return { inspect: () => ({ globalValue: snapshot }),
          get: (name, fallback) => name === 'lineDecorationsWidth' ? snapshot : fallback,
          update: async (name, value) => { width = value; widths.push(value); } };
      },
      registerTextDocumentContentProvider: () => disposable,
      onDidChangeTextDocument: handler => { events.change = handler; return disposable; },
      onDidCloseTextDocument: handler => { events.close = handler; return disposable; },
    },
    commands: {
      registerCommand(name, handler) { commands.set(name, handler); return disposable; },
      async executeCommand(name, ...args) {
        calls.push(name);
        if (name === 'workbench.action.closeSidebar') { sidebarVisible = false; return; }
        if (name === 'workbench.action.focusSideBar') { sidebarVisible = true; return; }
        if (name === 'workbench.action.focusActiveEditorGroup') return;
        if (name === 'workbench.action.keepEditor') { source.preview = false; return; }
        assert.equal(source.preview, false, 'source preview must be retained before opening the diff');
        assert.ok(name === 'vscode.diff' || name === 'git.openChange');
        const original = name === 'vscode.diff' ? args[0] : uri('git:HEAD');
        const modified = name === 'vscode.diff' ? args[1] : source.document.uri;
        window.tabGroups.activeTabGroup.activeTab.input = new TabInputTextDiff(original, modified);
        window.activeTextEditor = { document: { uri: modified }, viewColumn: 2 };
      },
    },
  };
  const lines = Array.from({ length: 200 }, (_, line) => ({
    commit: (uncommitted ? '0' : 'a').repeat(40), summary: 'Change', filename: 'file.js',
    'author-time': '1700000000', originalLine: line - 10,
  }));
  const sandbox = { exports: {}, setTimeout, clearTimeout, require: id => {
    if (id === 'vscode') return vscode;
    if (id === './blame-data') return {
      blame: load || (async () => ({ root: '/repo', lines })),
      revisionPair: async () => ({ before: 'old', after: 'new' }),
    };
    return require(id);
  } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'blame.js'), 'utf8'), sandbox);
  const controller = sandbox.exports.register({ subscriptions: [] });
  return { source, window, calls, events, rendered, widths, types, controller, enable: () => commands.get(sidebarVisible ? 'diffAtCursor.toggleBlameWithSidebar' : 'diffAtCursor.toggleBlame')(),
    sidebarVisible: () => sidebarVisible, openSidebar: () => { sidebarVisible = true; },
    toggle: () => controller.toggleDiff(window.activeTextEditor) };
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
    assert.equal(h.calls.filter(name => name === 'workbench.action.keepEditor').length, 10);
  });
}


test('blame reserves the gutter, renders the age bar first and restores the width', async () => {
  const h = harness(true);
  await h.enable();
  assert.deepEqual(h.widths, ['43ch']);
  const rendering = h.types[0];
  assert.equal(rendering.before, undefined, 'blame must not occupy inline code space');
  assert.match(rendering.gutterIconSize, /:has\(&\) \.line-numbers.*translateX\(41ch\)/, 'native numbers move into the reserved gutter after annotations');
  const svg = decodeURIComponent(rendering.gutterIconPath.toString().split(',')[1]);
  assert.match(svg, /Uncommitted/);
  assert.doesNotMatch(svg, /Uncommitted changes/);
  assert.ok(svg.indexOf('<rect') < svg.indexOf('<text'));
  assert.match(svg, /<rect x="0" width="3"/);
  assert.match(svg, /<text x="1ch"/);
  assert.match(rendering.gutterIconSize, /width: 41ch/);
  assert.match(rendering.gutterIconSize, /\.sticky-line-number-inner/);
  assert.match(rendering.gutterIconSize, /\.sticky-line-number > \.codicon/);
  assert.match(rendering.gutterIconSize, /\.cldr \{ transform: translateX\(41ch\)/);
  assert.match(rendering.gutterIconSize, /\.cldr \{ width: 16px !important/);
  assert.match(rendering.gutterIconSize, /var\(--vscode-sideBar-background/);
  assert.match(rendering.gutterIconSize, /var\(--vscode-panel-border/);
  assert.match(rendering.gutterIconSize, /background-image: linear-gradient/);
  assert.match(rendering.gutterIconSize, /\.sticky-widget-line-numbers/);
  await h.enable();
  assert.deepEqual(h.widths, ['43ch', 12]);

});

test('rapid edits coalesce into one Git refresh and disabling cancels pending work', async () => {
  let count = 0;
  const h = harness(false, async () => { count++; return { root: '/repo', lines: [] }; });
  await h.enable();
  for (let i = 0; i < 10; i++) {
    h.source.document.version++;
    h.events.change({ document: h.source.document });
  }
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(count, 2);
  h.events.change({ document: h.source.document });
  await h.enable();
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(count, 2);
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
  const h = harness(false, async () => { loads++; return { root: '/repo', lines: [] }; });
  await h.enable();
  h.events.visible([h.source]);
  h.events.visible([h.source]);
  await h.enable();
  await h.enable();
  assert.equal(loads, 1);
  h.source.document.version++;
  h.events.change({ document: h.source.document });
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(loads, 2);
});


test('restoring the sidebar leaves it open if it was manually reopened during blame', async () => {
  const h = harness(false, undefined, true);
  await h.enable();
  h.openSidebar();
  await h.enable();
  assert.equal(h.sidebarVisible(), true);
});
