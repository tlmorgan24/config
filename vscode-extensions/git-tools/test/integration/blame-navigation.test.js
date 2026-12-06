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

  return { root, storage, file, a, head };
}

async function harness(t, r, buffer) {
  buffer ??= (await fs.readFile(r.file, 'utf8')).replace(/^\uFEFF/, '');
  let dirty = buffer !== (await fs.readFile(r.file, 'utf8')).replace(/^\uFEFF/, '');
  const listeners = new Map();
  const commands = new Map();
  const subscriptions = [];
  const types = [];
  const warnings = [];
  const contexts = new Map();
  const event = (name) => (callback) => {
    const values = listeners.get(name) || new Set();

    values.add(callback);
    listeners.set(name, values);

    return { dispose: () => values.delete(callback) };
  };
  const emit = (name) => {
    for (const callback of listeners.get(name) || []) {
      callback(name === 'close' ? document : { document, contentChanges: [{}] });
    }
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
    Position,
    Range,
    Selection,
    TabInputTextDiff: class {},
    ConfigurationTarget: { Global: 1 },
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
      tabGroups: { activeTabGroup: { activeTab: { input: { uri } } } },
      createTextEditorDecorationType(options) {
        types.push(options);
        return { dispose() {} };
      },
      onDidChangeActiveTextEditor: event('active'),
      onDidChangeVisibleTextEditors: event('visible'),
      onDidChangeActiveColorTheme: event('theme'),
      showErrorMessage: (message) => warnings.push(message),
      showWarningMessage: (message) => warnings.push(message),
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
      fs: { writeFile: (uri, bytes) => fs.writeFile(uri.fsPath, bytes) },
      async applyEdit(edit) {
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
  const sandbox = {
    exports: {},
    setTimeout,
    clearTimeout,
    Buffer,
    require: (id) =>
      id === 'vscode'
        ? vscode
        : id === '../layout/snapshot'
          ? {
              create: () => ({
                async freeze() {
                  return async () => {};
                },
                async dispose() {},
              }),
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
    await commands.get(
      direction < 0 ? 'gitTools.previousBlameRevision' : 'gitTools.nextBlameRevision',
    )();
    assert.deepEqual(warnings, []);
  };

  return {
    left: (line) => go(-1, line),
    right: (line) => go(1, line),
    replace,
    document,
    editor,
    text: () => buffer,
    contexts,
    types,
    warnings,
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
  assert.ok(h.types.some((type) => type.backgroundColor === 'rgba(128, 128, 192, 0.14)'));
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

test('nested empty blocks get a marker and can return through both containing replacements', async (t) => {
  const r = await repository(t);
  const h = await harness(t, r);

  await h.left(0);
  await h.left(0);
  await h.left(0);
  assert.equal(h.text(), 'b2-edit\nb3\nC\nseparator\nD1\n');
  assert.ok(h.types.some((type) => type.after?.contentText.includes('removed block')));
  await h.right(0);
  assert.equal(h.text(), 'b1\nb2-edit\nb3\nC\nseparator\nD1\n');
  await h.right(0);
  assert.equal(h.text(), 'B1\nB2\nC\nseparator\nD1\n');
  await h.right(0);
  assert.equal(h.text(), 'A1\nA2\nA3\nseparator\nD1\n');
});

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
  assert.equal(await fs.readFile(r.file, 'utf8'), 'b1\nb2-edit\nb3\nC\nseparator\nD1\n');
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
