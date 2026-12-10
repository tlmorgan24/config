const { createRequire } = require('node:module');
const sourceRequire = createRequire(
  require('node:path').resolve(__dirname, '../../src/blame/controller.js'),
);
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { git } = require('../../src/git/blame');

async function repository(t) {
  const directory = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), 'blame-navigation-')),
  );

  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'repo');
  const storage = path.join(directory, 'storage');

  await fs.mkdir(root);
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

  await commit('b1\nb2\nb3\nC0\nseparator\nD0\n', 'Initial');
  await commit('b1\nb2-edit\nb3\nC0\nseparator\nD0\n', 'Edit b2');
  await commit('B1\nB2\nC0\nseparator\nD0\n', 'Replace B');
  await commit('B1\nB2\nC\nseparator\nD0\n', 'Replace C');
  const a = await commit('A1\nA2\nA3\nseparator\nD0\n', 'Replace A');
  const head = await commit('A1\nA2\nA3\nseparator\nD1\n', 'Replace D');

  return { root, storage, file, a, head, commit };
}

async function harness(t, r, buffer, { holdWarnings = false, watchHead = false, applyEdit } = {}) {
  buffer ??= (await fs.readFile(r.file, 'utf8')).replace(/^\uFEFF/, '');
  let dirty = buffer !== (await fs.readFile(r.file, 'utf8')).replace(/^\uFEFF/, '');
  const listeners = new Map();
  const commands = new Map();
  const subscriptions = [];
  const types = [];
  const warnings = [];
  const contexts = new Map();
  const repository = {
    rootUri: { fsPath: r.root },
    state: { HEAD: { commit: (await git(r.root, ['rev-parse', 'HEAD'])).trim() } },
  };
  const event = (name) => (callback) => {
    const values = listeners.get(name) || new Set();

    values.add(callback);
    listeners.set(name, values);

    return { dispose: () => values.delete(callback) };
  };
  const emit = (name) => {
    const results = [];

    for (const callback of listeners.get(name) || []) {
      results.push(callback(name === 'close' ? document : { document, contentChanges: [{}] }));
    }
    return Promise.all(results);
  };

  class Position {
    constructor(line, character) {
      Object.assign(this, { line, character });
    }
  }

  class Range {
    constructor(a, b, c, d) {
      this.start = typeof a === 'number' ? new Position(a, b) : a;
      this.end = typeof a === 'number' ? new Position(c, d) : b;
    }
  }

  class Selection {
    constructor(anchor, active) {
      Object.assign(this, { anchor, active });
    }
  }

  const uri = { scheme: 'file', fsPath: r.file, toString: () => `file:${r.file}` };
  const positionAt = (offset) => {
    const prefix = buffer.slice(0, offset).split('\n');

    return new Position(prefix.length - 1, prefix.at(-1).length);
  };
  const document = {
    uri,
    version: 1,
    getText: () => buffer,
    get isDirty() {
      return dirty;
    },
    get lineCount() {
      return buffer.split('\n').length;
    },
    positionAt,
    validatePosition(p) {
      const values = buffer.split('\n');
      const line = Math.min(p.line, values.length - 1);

      return new Position(line, Math.min(p.character, values[line].length));
    },
  };
  const editor = {
    document,
    viewColumn: 1,
    options: { lineNumbers: 1 },
    selection: new Selection(new Position(0, 0), new Position(0, 0)),
    setDecorations() {},
    revealRange() {},
  };
  const replace = (value) => {
    buffer = value;
    document.version++;
    dirty = true;
    emit('change');
  };
  let controller;
  const vscode = {
    extensions: watchHead ? {
      getExtension: () => ({
        activate: async () => ({
          getAPI: () => ({
            repositories: [repository],
            onDidOpenRepository: event('openRepository'),
          }),
        }),
      }),
    } : undefined,
    Position,
    Range,
    Selection,
    TextEditorLineNumbersStyle: { Off: 0, On: 1, Relative: 2, Interval: 3 },
    TabInputTextDiff: class {},
    ConfigurationTarget: { Global: 1 },
    DecorationRangeBehavior: { ClosedClosed: 1 },
    ThemeColor: class { constructor(id) { this.id = id; } },
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3 },
    Uri: { parse: (value) => ({ toString: () => value }), from: () => uri },
    MarkdownString: class {
      appendText(text) {
        this.text = (this.text || '') + text;
      }
    },
    WorkspaceEdit: class {
      replace(uri, range, text) {
        this.text = text;
      }
    },
    window: {
      activeTextEditor: editor,
      visibleTextEditors: [editor],
      activeColorTheme: { kind: 2 },
      tabGroups: {
        activeTabGroup: { viewColumn: 1, activeTab: { input: { uri } } },
        get all() { return [this.activeTabGroup]; },
        onDidChangeTabs: event('tabs'),
        onDidChangeTabGroups: event('groups'),
      },
      createTextEditorDecorationType(options) {
        types.push(options);
        return { dispose() {} };
      },
      onDidChangeActiveTextEditor: event('active'),
      onDidChangeVisibleTextEditors: event('visible'),
      onDidChangeActiveColorTheme: event('theme'),
      showErrorMessage: (message) => {
        warnings.push(message);
        return holdWarnings ? new Promise(() => {}) : Promise.resolve();
      },
      showWarningMessage: (message) => {
        warnings.push(message);
        // VS Code keeps the promise pending after a toast fades from view.
        return holdWarnings ? new Promise(() => {}) : Promise.resolve();
      },
    },
    workspace: {
      isTrusted: true,
      getConfiguration: () => ({
        get: (key, fallback) => fallback,
        inspect: () => ({}),
        async update() {},
      }),
      registerTextDocumentContentProvider: () => ({ dispose() {} }),
      onDidChangeTextDocument: event('change'),
      onDidCloseTextDocument: event('close'),
      fs: { writeFile() { assert.fail('navigation must not write to disk'); } },
      async applyEdit(edit) {
        if (applyEdit) return applyEdit(edit, { vscode, document, editor, edit: replace, focus });
        replace(edit.text);
        return true;
      },
    },
    commands: {
      registerCommand(name, callback) {
        commands.set(name, callback);
        return { dispose: () => commands.delete(name) };
      },
      async executeCommand(name, ...args) {
        if (name === 'setContext') {
          contexts.set(args[0], args[1]);
          return;
        }
        assert.equal(name, 'workbench.action.files.revert');
        buffer = (await fs.readFile(r.file, 'utf8')).replace(/^\uFEFF/, '');
        dirty = false;
        document.version++;
        emit('change');
      },
    },
  };
  const focus = (target = editor) => {
    vscode.window.activeTextEditor = target;
    return emit('active');
  };
  repository.state.onDidChange = event('head');
  const sandbox = {
    exports: {},
    setTimeout,
    clearTimeout,
    Buffer,
    require: (id) =>
      id === 'vscode'
        ? vscode
        : id === '../layout/renderer'
          ? {
              create: (api, context) => sourceRequire(id).create(api, context,
                () => assert.fail('inline navigation must not initialise the renderer')),
            }
          : sourceRequire(id),
  };

  vm.runInNewContext(
    syncFs.readFileSync(path.join(__dirname, '../../src/blame/controller.js'), 'utf8'),
    sandbox,
  );
  controller = sandbox.exports.register(
    { subscriptions, globalStorageUri: { fsPath: r.storage } },
    {
      enabled: () => false,
      async acquire() {},
      async release() {},
      async settled() {},
    },
  );
  let disposed = false;
  const dispose = () => {
    if (!disposed) {
      subscriptions.forEach((value) => value.dispose());
    }
    disposed = true;
  };

  t.after(dispose);
  await commands.get('gitTools.toggleBlame')();
  const go = async (direction, line) => {
    if (line !== undefined) {
      editor.selection = new Selection(new Position(line, 0), new Position(line, 0));
    }
    const saved = await fs.readFile(r.file);
    await commands.get(
      direction < 0 ? 'gitTools.previousBlameRevision' : 'gitTools.nextBlameRevision',
    )();
    assert.deepEqual(warnings, []);
    assert.deepEqual(await fs.readFile(r.file), saved, 'navigation must leave disk contents untouched');
  };

  return {
    left: (line) => go(-1, line),
    right: (line) => go(1, line),
    replace,
    document,
    editor,
    focus,
    text: () => buffer,
    contexts,
    types,
    warnings,
    command: (name) => commands.get(name)(),
    async headChanged() {
      repository.state.HEAD = { commit: (await git(r.root, ['rev-parse', 'HEAD'])).trim() };
      await emit('head');
      await controller.settled();
    },
    dispose,
    close: () => emit('close'),
    settled: () => controller.settled(),
    toggle: () => commands.get('gitTools.toggleBlame')(),
    async snapshots() {
      const names = await fs.readdir(path.join(r.storage, 'blame-history')).catch(() => []);

      return Promise.all(
        names.map((name) => fs.readFile(path.join(r.storage, 'blame-history', name), 'utf8')),
      );
    },
  };
}

test('editor commands implement the replacement forest, historical styling and independent roots', async (t) => {
  const r = await repository(t);
  const h = await harness(t, r);
  const original = h.text();
  const index = await git(r.root, ['show', ':file.txt']);

  assert.equal(h.contexts.get('gitTools.blameActive'), true);
  await h.left(4);
  assert.equal(h.text(), 'A1\nA2\nA3\nseparator\nD0\n');
  await h.left(0);
  assert.equal(h.text(), 'B1\nB2\nC\nseparator\nD0\n');
  await h.left(0);
  assert.equal(h.text(), 'b1\nb2-edit\nb3\nC\nseparator\nD0\n');
  assert.ok(h.types.some((type) =>
    type.before?.backgroundColor === '#b4befe2e',
  ));
  assert.ok(!h.types.some((type) => type.backgroundColor === 'rgba(128, 128, 192, 0.14)'));
  await h.right(1);
  assert.equal(h.text(), 'B1\nB2\nC\nseparator\nD0\n');
  await h.left(0);
  await h.right(3);
  assert.equal(h.text(), 'A1\nA2\nA3\nseparator\nD0\n');
  await h.right(4);
  assert.equal(h.text(), original);
  assert.equal(await fs.readFile(r.file, 'utf8'), original);
  assert.equal(await git(r.root, ['show', ':file.txt']), index);
  assert.equal((await git(r.root, ['rev-parse', 'HEAD'])).trim(), r.head);
  assert.deepEqual(await h.snapshots(), []);
  await h.toggle();
  assert.equal(h.contexts.get('gitTools.blameActive'), false);
});

test('nested empty blocks get an inline marker without inserting annotation text', async (t) => {
  const r = await repository(t);
  const h = await harness(t, r);

  await h.left(0);
  await h.left(0);
  await h.left(0);
  assert.equal(h.text(), 'b2-edit\nb3\nC\nseparator\nD1\n');
  assert.ok(h.types.some((type) =>
    type.before?.contentText?.includes('↪'),
  ));
  assert.ok(h.types.every((type) => (!type.after || type.after.width === '1px') && !type.gutterIconPath && type.before));
  await h.right(0);
  assert.equal(h.text(), 'b1\nb2-edit\nb3\nC\nseparator\nD1\n');
  await h.right(0);
  assert.equal(h.text(), 'B1\nB2\nC\nseparator\nD1\n');
  await h.right(0);
  assert.equal(h.text(), 'A1\nA2\nA3\nseparator\nD1\n');
});

test('an unavailable step is silent and releases navigation, refresh and subsequent commands', async (t) => {
  const r = await repository(t);

  await r.commit('old one\nold two\nold three\n', 'Old block');
  await r.commit('new one\nnew two\n', 'Replace block');
  await r.commit('later one\nnew two\n', 'Split block');
  const h = await harness(t, r, undefined, { holdWarnings: true });

  h.editor.selection.active.line = 1;
  let timer;
  await Promise.race([
    h.command('gitTools.previousBlameRevision'),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('A warning blocked navigation')), 1000);
    }),
  ]).finally(() => clearTimeout(timer));
  assert.deepEqual(h.warnings, []);
  await h.settled();
  await h.toggle();
  assert.equal(h.contexts.get('gitTools.blameActive'), false);
  h.replace('typed one\nnew two\n');
  await h.toggle();
  assert.equal(h.contexts.get('gitTools.blameActive'), true);
  h.warnings.length = 0;
  await h.left(0);
  assert.equal(h.text(), 'later one\nnew two\n');
  await h.right(0);
  assert.equal(h.text(), 'typed one\nnew two\n');
});

test('a failed editor edit releases the file and permits the very next navigation command', async (t) => {
  const r = await repository(t);
  let fail = true;
  const h = await harness(t, r, undefined, {
    async applyEdit(edit, env) {
      if (fail) { fail = false; return false; }
      env.edit(edit.text);
      return true;
    },
  });
  const original = h.text();

  await h.left(0);
  assert.equal(h.text(), original);
  assert.equal(await fs.readFile(r.file, 'utf8'), original);
  await h.left(0);
  assert.notEqual(h.text(), original);
  await h.right(1);
  assert.equal(h.text(), original);
});

test('switching tabs during an editor edit leaves the newly active editor untouched', async (t) => {
  const r = await repository(t);
  let once = true;
  const h = await harness(t, r, undefined, {
    async applyEdit(edit, env) {
      const uri = env.document.uri;
      env.edit(edit.text);
      if (once) {
        once = false;
        await env.focus({ ...env.editor, document: { ...env.document,
          uri: { ...uri, fsPath: uri.fsPath + '.other', toString: () => uri.toString() + '.other' },
        } });
      }
      return true;
    },
  });
  const original = h.text();

  await h.left(0);
  assert.notEqual(h.text(), original);
  assert.equal(await fs.readFile(r.file, 'utf8'), original);
  await h.focus();
  await h.right(1);
  assert.equal(h.text(), original);
});

test('an uncertain replacement reports once without waiting for dismissal or locking navigation', async (t) => {
  const r = await repository(t);
  let once = true;
  const h = await harness(t, r, undefined, {
    holdWarnings: true,
    async applyEdit(edit, env) {
      env.edit(edit.text);
      if (once) { once = false; env.edit('typing during the edit\n'); }
      return true;
    },
  });

  await h.command('gitTools.previousBlameRevision');
  assert.equal(h.warnings.length, 1);
  assert.match(h.warnings[0], /Check the editor contents/);
  assert.deepEqual(await h.snapshots(), []);
  h.warnings.length = 0;
  await h.left(0);
  await h.right(0);
  assert.equal(h.text(), 'typing during the edit\n');
});

test('block navigation keeps working with an unwritable history cache', async (t) => {
  const r = await repository(t);
  await fs.writeFile(r.storage, 'This path cannot be a directory.');
  const h = await harness(t, r);
  const original = h.text();

  await h.left(0);
  await h.left(0);
  await h.right(1);
  await h.right(2);
  assert.equal(h.text(), original);
});

test('a malformed saved block session is discarded and fresh navigation works', async (t) => {
  const r = await repository(t);
  const h = await harness(t, r);

  await h.left(0);
  const visible = h.text();
  h.dispose();
  const directory = path.join(r.storage, 'blame-history');
  const [file] = await fs.readdir(directory);
  await fs.writeFile(path.join(directory, file), '{ broken JSON');
  const resumed = await harness(t, r, visible);

  await resumed.right(0);
  assert.equal(resumed.text(), visible);
  await resumed.left(0);
  await resumed.right(1);
  assert.equal(resumed.text(), visible);
});

for (const depth of [1, 2]) {
  for (let line = 0; line < (depth === 1 ? 3 : 4); line++) {
    test(`Fn+Right restores from line ${line + 1} at depth ${depth}`, async (t) => {
      const r = await repository(t);
      const h = await harness(t, r);
      const original = h.text();

      await h.left(0);
      const first = h.text();
      if (depth === 2) {
        await h.left(0);
      }
      await h.right(line);
      const expected = depth === 1 || line === 3 ? original : first;

      assert.equal(h.text(), expected);
      assert.equal(await fs.readFile(r.file, 'utf8'), original);
    });
  }
}

test('unsaved neighbouring contents, staged changes and nested history survive controller reload', async (t) => {
  const r = await repository(t);
  const original = await fs.readFile(r.file, 'utf8');

  await fs.writeFile(r.file, original.replace('separator', 'staged separator'));
  await git(r.root, ['add', 'file.txt']);
  await fs.writeFile(r.file, original);
  const local = original.replace('D1', 'unsaved D');
  const h = await harness(t, r, local);

  await h.left(0);
  await h.left(0);
  assert.equal(h.text(), 'b1\nb2-edit\nb3\nC\nseparator\nunsaved D\n');
  assert.equal(await fs.readFile(r.file, 'utf8'), original);
  h.dispose();
  const resumed = await harness(t, r, h.text());

  await resumed.right(3);
  assert.equal(resumed.text(), local);
  assert.equal(resumed.document.isDirty, true);
  assert.equal(await fs.readFile(r.file, 'utf8'), original);
  assert.equal(
    await git(r.root, ['show', ':file.txt']),
    original.replace('separator', 'staged separator'),
  );
  assert.deepEqual(await resumed.snapshots(), []);
});

test('a changed HEAD discards block redo without changing saved, staged or unsaved contents', async (t) => {
  const r = await repository(t);
  const original = await fs.readFile(r.file, 'utf8');
  const h = await harness(t, r, original.replace('D1', 'unsaved D'));

  await h.left(0);
  const visible = h.text();
  const disk = await fs.readFile(r.file, 'utf8');

  await git(r.root, [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
    'commit', '--allow-empty', '-qm', 'New HEAD',
  ]);
  await h.right(1);
  assert.equal(h.text(), visible);
  assert.equal(await fs.readFile(r.file, 'utf8'), disk);
  assert.equal(await git(r.root, ['show', ':file.txt']), original);
  assert.deepEqual(await h.snapshots(), []);
  await h.left(1);
  assert.equal(h.text(), original.replace('D1', 'unsaved D'));
  await h.right(2);
  assert.equal(h.text(), visible);
  await h.right(0);
  assert.equal(h.text(), visible, 'the old return path must remain discarded');
});

test('repository events clear block history even if HEAD returns to its starting commit', async (t) => {
  const r = await repository(t);
  const h = await harness(t, r, undefined, { watchHead: true });

  await h.left(0);
  const visible = h.text();

  await git(r.root, ['update-ref', 'HEAD', r.a]);
  await h.headChanged();
  assert.deepEqual(await h.snapshots(), []);
  await git(r.root, ['update-ref', 'HEAD', r.head]);
  await h.headChanged();
  await h.right(1);
  assert.equal(h.text(), visible);
  await h.left(1);
  await h.right(2);
  assert.equal(h.text(), visible);
});

test('reopening after a branch change discards stale block snapshots before recovery checks', async (t) => {
  const r = await repository(t);
  const h = await harness(t, r);

  await h.left(0);
  h.dispose();
  await r.commit('branch contents\n', 'Branch change');
  const resumed = await harness(t, r, 'unsaved branch edits\n');

  assert.deepEqual(await resumed.snapshots(), []);
  await resumed.right(0);
  assert.equal(resumed.text(), 'unsaved branch edits\n');
  await resumed.left(0);
  assert.equal(resumed.text(), 'branch contents\n');
  await resumed.right(0);
  assert.equal(resumed.text(), 'unsaved branch edits\n');
});

test('typing discards only its enclosing forward tree and removes its abandoned snapshots', async (t) => {
  const r = await repository(t);
  const h = await harness(t, r);

  await h.left(4);
  await h.left(0);
  await h.left(0);
  h.replace(h.text().replace('b1\n', 'typed\n'));

  for (let i = 0; i < 100; i++) {
    if (!(await h.snapshots()).join('').includes('A1')) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.ok(!(await h.snapshots()).join('').includes('A1'));
  await h.right(0);
  assert.equal(h.text(), 'typed\nb2-edit\nb3\nC\nseparator\nD0\n');
  await h.right(5);
  assert.equal(h.text(), 'typed\nb2-edit\nb3\nC\nseparator\nD1\n');
  assert.deepEqual(await h.snapshots(), []);
  await h.left(0);
  assert.equal(h.text(), 'b1\nb2-edit\nb3\nC\nseparator\nD1\n');
  await h.right(0);
  assert.equal(h.text(), 'typed\nb2-edit\nb3\nC\nseparator\nD1\n');
});

for (const action of ['toggle', 'close']) {
  test(`editing then immediately ${action === 'close' ? 'closing' : 'hiding blame'} does not leave abandoned snapshots`, async (t) => {
    const r = await repository(t);
    const h = await harness(t, r);

    await h.left(0);
    await h.left(0);
    h.replace(h.text().replace('b1', 'new work'));
    await h[action]();
    await h.settled();
    assert.deepEqual(await h.snapshots(), []);
    assert.deepEqual(h.warnings, []);
  });
}

for (const depth of [1, 2]) {
  test(`saving a historical block at depth ${depth} preserves its return tree after reload`, async (t) => {
    const r = await repository(t);
    const original = await fs.readFile(r.file, 'utf8');
    const h = await harness(t, r, original.replace('D1', 'unsaved neighbour'));

    await h.left(0);
    if (depth === 2) await h.left(0);
    const saved = h.text();

    // A save changes the file, without changing the visible editor text.
    await fs.writeFile(r.file, saved);
    h.dispose();
    const resumed = await harness(t, r, saved);

    await resumed.right(0);
    if (depth === 2) await resumed.right(0);
    assert.equal(resumed.text(), original.replace('D1', 'unsaved neighbour'));
    assert.equal(await fs.readFile(r.file, 'utf8'), saved);
    assert.equal(resumed.document.isDirty, true);
    assert.equal(await git(r.root, ['show', ':file.txt']), original);
    assert.deepEqual(await resumed.snapshots(), []);
  });
}
