const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const test = require('node:test');
const { FileHistory, register } = require('../../src/history/file-history');
const execute = promisify(execFile);

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'file-history-'));

  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'repo');
  const storage = path.join(directory, 'snapshots');

  await fs.mkdir(root);
  const git = async (...args) =>
    (
      await execute('git', ['-C', root, ...args], {
        env: {
          ...process.env,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: os.devNull,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        },
      })
    ).stdout.trimEnd();

  await git('init', '-b', 'main');
  const file = path.join(root, 'a.txt');
  const commit = async (contents, message = contents) => {
    await fs.writeFile(file, contents);
    await git('add', '--', file);
    await git('commit', '-m', message);

    return git('rev-parse', 'HEAD');
  };
  const first = await commit('first\n');
  const second = await commit('second\n');
  const third = await commit('third\n');
  let buffer = await fs.readFile(file, 'utf8');
  let dirty = false;
  const editor = {
    read: () => ({ text: buffer, dirty }),
    async replace(state) {
      buffer = state.text;
      dirty = buffer !== (await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '');
    },
  };
  let history = new FileHistory(storage);

  return {
    root,
    storage,
    file,
    git,
    commit,
    first,
    second,
    third,
    editor,
    history: () => history,
    reload: () => {
      history = new FileHistory(storage);
    },
    edit: (value) => {
      buffer = value;
      dirty = true;
    },
    sync: async () => {
      buffer = (await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '');
      dirty = false;
    },
    async go(direction = -1) {
      const saved = await fs.readFile(file).catch(() => undefined);
      try {
        return await history.step(file, direction, editor);
      } finally {
        assert.deepEqual(await fs.readFile(file).catch(() => undefined), saved, 'navigation must leave disk contents untouched');
      }
    },
    contents: () => fs.readFile(file, 'utf8'),
  };
}

test('clean files step backwards and forwards, stop at both ends, and never move HEAD', async (t) => {
  const h = await fixture(t);

  assert.equal(await h.go(1), undefined);
  await h.go();
  assert.equal(h.editor.read().text, 'second\n');
  await h.go();
  assert.equal(h.editor.read().text, 'first\n');
  assert.match(await h.go(), /oldest/);
  await h.go(1);
  assert.equal(h.editor.read().text, 'second\n');
  await h.go(1);
  assert.equal(h.editor.read().text, 'third\n');
  assert.equal(await h.git('rev-parse', 'HEAD'), h.third);
  assert.equal(await h.git('status', '--porcelain'), '');
  assert.deepEqual(await fs.readdir(h.storage), []);
});

test('saved, staged and unsaved changes are preserved independently, including after reload', async (t) => {
  const h = await fixture(t);

  await fs.writeFile(h.file, 'staged\n');
  await h.git('add', 'a.txt');
  await fs.writeFile(h.file, 'saved\n');
  await h.sync();
  h.edit('unsaved\n');
  await fs.writeFile(path.join(h.root, 'unrelated.txt'), 'unrelated\n');
  await h.git('stash', 'push', '-u', '-m', 'unrelated stash', '--', 'unrelated.txt');
  const index = await h.git('show', ':a.txt');
  const stashes = await h.git('stash', 'list');

  await h.go();
  assert.equal(h.editor.read().text, 'third\n');
  assert.deepEqual(h.editor.read(), { text: 'third\n', dirty: true });
  h.reload();
  await h.go();
  assert.equal(h.editor.read().text, 'second\n');
  await h.go(1);
  assert.equal(h.editor.read().text, 'third\n');
  await h.go(1);
  assert.equal(await h.contents(), 'saved\n');
  assert.deepEqual(h.editor.read(), { text: 'unsaved\n', dirty: true });
  assert.equal(await h.git('show', ':a.txt'), index);
  assert.equal(await h.git('stash', 'list'), stashes);
});

test('detached HEAD anchors the route and never visits newer descendants', async (t) => {
  const h = await fixture(t);

  await h.git('checkout', '--detach', h.second);
  await h.sync();
  h.edit('local\n');
  await h.go();
  assert.equal(h.editor.read().text, 'second\n');
  await h.go();
  assert.equal(h.editor.read().text, 'first\n');
  await h.go(1);
  assert.equal(h.editor.read().text, 'second\n');
  await h.go(1);
  assert.deepEqual(h.editor.read(), { text: 'local\n', dirty: true });
  assert.equal(await h.git('rev-parse', 'HEAD'), h.second);
});

test('commits touching other files do not add duplicate revision positions', async (t) => {
  const h = await fixture(t);

  await fs.writeFile(path.join(h.root, 'other.txt'), 'other');
  await h.git('add', 'other.txt');
  await h.git('commit', '-m', 'Other file');
  await h.go();
  assert.equal(h.editor.read().text, 'second\n');
  await h.go(1);
  assert.equal(h.editor.read().text, 'third\n');
});

test('merge history follows the first parent and restores the merged version on return', async (t) => {
  const h = await fixture(t);

  await h.git('checkout', '-b', 'feature');
  await h.commit('feature\n');
  await h.git('checkout', 'main');
  await fs.writeFile(path.join(h.root, 'other.txt'), 'main');
  await h.git('add', '.');
  await h.git('commit', '-m', 'Main change');
  await h.git('merge', '--no-ff', 'feature', '-m', 'Merge feature');
  await h.sync();
  const head = await h.git('rev-parse', 'HEAD');

  await h.go();
  assert.equal(h.editor.read().text, 'third\n');
  await h.go();
  assert.equal(h.editor.read().text, 'second\n');
  await h.go(1);
  await h.go(1);
  assert.equal(h.editor.read().text, 'feature\n');
  assert.equal(await h.git('rev-parse', 'HEAD'), head);
});

test('UTF-8 BOM and CRLF bytes are restored exactly', async (t) => {
  const h = await fixture(t);

  await h.commit('\uFEFFnew\r\ntext\r\n', 'BOM and CRLF');
  await h.sync();
  h.edit('new\r\ntext\r\nunsaved\r\n');
  const disk = await fs.readFile(h.file);

  await h.go();
  await h.go();
  await h.go(1);
  await h.go(1);
  assert.deepEqual(await fs.readFile(h.file), disk);
  assert.equal(h.editor.read().text, 'new\r\ntext\r\nunsaved\r\n');
});

test('typing during a revision lookup is detected before the file is replaced', async (t) => {
  const h = await fixture(t);
  const content = h.history().content.bind(h.history());

  h.history().content = async (...args) => {
    const result = await content(...args);

    h.edit('typed during lookup\n');

    return result;
  };
  await assert.rejects(h.go(), /changed during history lookup/);
  assert.equal(await h.contents(), 'third\n');
  assert.equal(h.editor.read().text, 'typed during lookup\n');
});

test('renames and unusual path characters are followed without renaming the working file', async (t) => {
  const h = await fixture(t);
  const renamed = path.join(h.root, 'renamed :\t\n file.txt');

  await h.git('mv', 'a.txt', renamed);
  await h.git('commit', '-m', 'Rename');
  await fs.writeFile(renamed, 'fourth\n');
  await h.git('add', '.');
  await h.git('commit', '-m', 'After rename');
  const editor = {
    read: () => ({ text: editor.buffer, dirty: false }),
    buffer: 'fourth\n',
    async replace(state) {
      editor.buffer = state.text;
    },
  };
  const go = (direction = -1) => h.history().step(renamed, direction, editor);

  await go();
  assert.equal(editor.buffer, 'third\n');
  await go();
  assert.equal(editor.buffer, 'third\n'); // The rename itself is a file change.
  await go();
  assert.equal(editor.buffer, 'second\n');
  await assert.rejects(fs.stat(h.file), { code: 'ENOENT' });
  await go(1);
  await go(1);
  await go(1);
  assert.equal(editor.buffer, 'fourth\n');
});

for (const saved of [false, true]) {
  test(`edits discard the redo path and retain older revisions (${saved ? 'saved' : 'unsaved'})`, async (t) => {
    const h = await fixture(t);

    h.edit('original local edits\n');
    await h.go();
    await h.go();
    h.edit('new historical edits\n');
    if (saved) {
      await fs.writeFile(h.file, 'new historical edits\n');
      await h.sync();
    }
    await h.history().edited(h.file);
    assert.deepEqual(await fs.readdir(h.storage), []);
    await h.go(1);
    assert.equal(h.editor.read().text, 'new historical edits\n');
    await h.go();
    assert.equal(h.editor.read().text, 'second\n');
    const snapshot = JSON.parse(await fs.readFile(h.history().backup(h.file), 'utf8'));

    assert.equal(snapshot.original.text, 'new historical edits\n');
    assert.ok(!JSON.stringify(snapshot).includes('original local edits'));
    await h.go();
    assert.equal(h.editor.read().text, 'first\n');
    await h.go(1);
    await h.go(1);
    assert.equal(h.editor.read().text, 'new historical edits\n');
    assert.deepEqual(await fs.readdir(h.storage), []);
    await h.go(1);
    assert.equal(h.editor.read().text, 'new historical edits\n');
  });
}

test('external edits detected on the next press also discard the redo path', async (t) => {
  const h = await fixture(t);

  h.edit('original edits\n');
  await h.go();
  await h.go();
  await fs.writeFile(h.file, 'external edits\n');
  await h.sync();
  await h.go(1);
  assert.equal(h.editor.read().text, 'external edits\n');
  assert.deepEqual(await fs.readdir(h.storage), []);
  await h.go();
  assert.equal(h.editor.read().text, 'second\n');
  await h.go(1);
  assert.equal(h.editor.read().text, 'external edits\n');
});

test('an edit at the oldest revision deletes its backup without needing another press', async (t) => {
  const h = await fixture(t);

  h.edit('abandoned working changes\n');
  await h.go();
  await h.go();
  await h.go();
  h.edit('new work\n');
  await h.history().edited(h.file);
  assert.deepEqual(await fs.readdir(h.storage), []);
  await h.go();
  assert.equal(h.editor.read().text, 'first\n');
  assert.match(await h.go(), /oldest/);
  await h.go(1);
  assert.equal(h.editor.read().text, 'new work\n');
  assert.deepEqual(await fs.readdir(h.storage), []);
});

test('changing HEAD discards the old return path and starts from the current contents', async (t) => {
  const h = await fixture(t);

  await h.go();
  await h.git('commit', '--allow-empty', '-m', 'New HEAD');
  assert.equal(await h.go(1), undefined);
  assert.equal(h.editor.read().text, 'second\n');
  assert.deepEqual(await fs.readdir(h.storage), []);
  await h.go();
  assert.equal(h.editor.read().text, 'third\n');
  await h.go(1);
  assert.equal(h.editor.read().text, 'second\n');
});

test('a new branch discards persisted file history and preserves current unsaved edits', async (t) => {
  const h = await fixture(t);

  await h.go();
  await h.git('checkout', '-b', 'other');
  await h.commit('branch contents\n');
  await h.sync();
  h.edit('unsaved branch edits\n');
  h.reload();
  await h.go(1);
  assert.deepEqual(h.editor.read(), { text: 'unsaved branch edits\n', dirty: true });
  assert.equal(await h.contents(), 'branch contents\n');
  assert.deepEqual(await fs.readdir(h.storage), []);
  await h.go();
  assert.equal(h.editor.read().text, 'branch contents\n');
  await h.go(1);
  assert.deepEqual(h.editor.read(), { text: 'unsaved branch edits\n', dirty: true });
});

test('HEAD changing during a file lookup cancels the stale replacement silently', async (t) => {
  const h = await fixture(t);

  await h.go();
  const history = h.history();
  const content = history.content.bind(history);

  history.content = async (...args) => {
    const value = await content(...args);

    await h.git('commit', '--allow-empty', '-m', 'Changed during lookup');
    history.content = content;
    return value;
  };
  assert.equal(await h.go(), undefined);
  assert.equal(h.editor.read().text, 'second\n');
  assert.deepEqual(await fs.readdir(h.storage), []);
  await h.go();
  assert.equal(h.editor.read().text, 'third\n');
  await h.go(1);
  assert.equal(h.editor.read().text, 'second\n');
});

test('a failed replacement discards its return path and starts afresh after reloading', async (t) => {
  const h = await fixture(t);
  const replace = h.editor.replace;

  h.editor.replace = async (state) => {
    await replace(state);
    throw new Error('Interrupted');
  };
  await assert.rejects(h.go(), /Interrupted/);
  h.editor.replace = replace;
  h.reload();
  await h.go();
  assert.equal(h.editor.read().text, 'third\n');
  await h.go(1);
  assert.equal(h.editor.read().text, 'second\n');
});

test('a replacement failing before the edit can be retried', async (t) => {
  const h = await fixture(t);
  const replace = h.editor.replace;

  h.editor.replace = async () => {
    throw new Error('Edit failed');
  };
  await assert.rejects(h.go(), /Edit failed/);
  h.editor.replace = replace;
  h.reload();
  await h.go();
  assert.equal(h.editor.read().text, 'second\n');
  await h.go(1);
  assert.equal(h.editor.read().text, 'third\n');
});

test('whole-file undo and redo remain available when cached history cannot be written', async (t) => {
  const h = await fixture(t);
  await fs.writeFile(h.storage, 'This path cannot be a directory.');
  h.edit('unsaved text\n');

  await h.go();
  await h.go();
  assert.equal(h.editor.read().text, 'second\n');
  await h.go(1);
  await h.go(1);
  assert.deepEqual(h.editor.read(), { text: 'unsaved text\n', dirty: true });
  assert.equal(await h.contents(), 'third\n');
});

test('malformed whole-file history is discarded without requiring manual recovery', async (t) => {
  const h = await fixture(t);
  await h.go();
  await fs.writeFile(h.history().backup(h.file), '{ broken JSON');
  h.reload();

  await h.go(1);
  assert.equal(h.editor.read().text, 'second\n');
  await h.go();
  assert.equal(h.editor.read().text, 'third\n');
  await h.go(1);
  assert.equal(h.editor.read().text, 'second\n');
});

test('an interrupted restoration is finalised without overwriting the restored local edits', async (t) => {
  const h = await fixture(t);

  h.edit('original edits\n');
  await h.go();
  const replace = h.editor.replace;

  h.editor.replace = async (state) => {
    await replace(state);
    throw new Error('Interrupted');
  };
  await assert.rejects(h.go(1), /Interrupted/);
  h.editor.replace = replace;
  h.reload();
  await h.go(1);
  assert.deepEqual(h.editor.read(), { text: 'original edits\n', dirty: true });
  assert.deepEqual(await fs.readdir(h.storage), []);
});

test('binary files, untracked files and symbolic links are left untouched', async (t) => {
  const h = await fixture(t);

  await fs.writeFile(h.file, Buffer.from([0, 1, 2]));
  await h.sync();
  await assert.rejects(h.go(), /UTF-8/);
  await fs.unlink(h.file);
  await fs.symlink('missing', h.file);
  await assert.rejects(h.go(), /regular file/);
  await fs.unlink(h.file);
  await fs.writeFile(h.file, 'untracked');
  await h.git('rm', '--cached', 'a.txt');
  await h.git('commit', '-m', 'Remove');
  await h.sync();
  await assert.rejects(h.go(), /regular text file/);
  assert.equal(h.editor.read().text, 'untracked');
});

test("independent file sessions preserve each file's original state", async (t) => {
  const h = await fixture(t);
  const second = path.join(h.root, 'b.txt');

  await fs.writeFile(second, 'b1\n');
  await h.git('add', '.');
  await h.git('commit', '-m', 'b1');
  await fs.writeFile(second, 'b2\n');
  await h.git('add', '.');
  await h.git('commit', '-m', 'b2');
  const editor = {
    buffer: 'b2\n',
    read: () => ({ text: editor.buffer, dirty: false }),
    async replace(state) {
      editor.buffer = state.text;
    },
  };

  await h.go();
  await h.history().step(second, -1, editor);
  assert.equal(h.editor.read().text, 'second\n');
  assert.equal(editor.buffer, 'b1\n');
  await h.go(1);
  await h.history().step(second, 1, editor);
  assert.equal(h.editor.read().text, 'third\n');
  assert.equal(editor.buffer, 'b2\n');
});

test('VS Code commands serialise rapid presses and restore unsaved text without saving it', async (t) => {
  const h = await fixture(t);
  const commands = {};
  const warnings = [];
  const statuses = [];
  const calls = [];
  let buffer = 'unsaved text\n';
  let dirty = true;
  let changed;
  const document = {
    uri: { scheme: 'file', fsPath: h.file },
    getText: () => buffer,
    get isDirty() {
      return dirty;
    },
    positionAt: (n) => n,
    validatePosition: (p) => p,
  };
  const editor = { document, viewColumn: 1, selection: { active: 0 }, revealRange() {} };
  const vscode = {
    EndOfLine: { LF: 1, CRLF: 2 },
    Range: class {},
    Selection: class {
      constructor(anchor, active) {
        Object.assign(this, { anchor, active });
      }
    },
    WorkspaceEdit: class {
      replace(uri, range, value) {
        this.text = value;
      }
    },
    workspace: {
      isTrusted: true,
      onDidChangeTextDocument(handler) {
        changed = handler;
        return { dispose() {} };
      },
      fs: { writeFile() { assert.fail('navigation must not write to disk'); } },
      async applyEdit(edit) {
        buffer = edit.text;
        dirty = true;
        changed({ document, contentChanges: [{}] });

        return true;
      },
    },
    window: {
      activeTextEditor: editor,
      async showTextDocument() {},
      setStatusBarMessage: (message) => statuses.push(message),
      showWarningMessage: (message) => warnings.push(message),
    },
    commands: {
      registerCommand: (name, callback) => {
        commands[name] = callback;
        return { dispose() {} };
      },
      async executeCommand(name) {
        calls.push(name);
        assert.equal(name, 'workbench.action.files.revert');
        buffer = await fs.readFile(h.file, 'utf8');
        dirty = false;
        changed({ document, contentChanges: [{}] });
      },
    },
  };

  register(vscode, { subscriptions: [], globalStorageUri: { fsPath: h.storage } });
  const left = commands['gitTools.previousFileRevision'];
  const right = commands['gitTools.nextFileRevision'];

  await Promise.all([left(), left(), left()]);
  assert.equal(buffer, 'first\n');
  assert.equal(await fs.readFile(h.file, 'utf8'), 'third\n');
  assert.equal(dirty, true);
  await Promise.all([right(), right(), right()]);
  assert.equal(buffer, 'unsaved text\n');
  assert.equal(dirty, true);
  assert.equal(h.editor.read().text, 'third\n');
  assert.deepEqual(warnings, []);
  assert.equal(calls.length, 0);
  assert.match(statuses.at(-1), /Working copy restored/);
  await left();
  await left();
  buffer = 'new work\n';
  dirty = true;
  changed({ document, contentChanges: [{}] });
  // The document event starts cleanup without requiring a navigation command.
  for (let i = 0; i < 100; i++) {
    if (!(await fs.readdir(path.join(h.storage, 'file-history'))).length) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  assert.deepEqual(await fs.readdir(path.join(h.storage, 'file-history')), []);
  await right();
  assert.equal(buffer, 'new work\n');
  await left();
  assert.equal(buffer, 'second\n');
  await right();
  assert.equal(buffer, 'new work\n');
  assert.deepEqual(warnings, []);
  const before = calls.length;

  vscode.workspace.isTrusted = false;
  await left();
  assert.equal(calls.length, before);
});

for (const original of ['third\n', 'original unsaved edits\n']) {
  test(`saving while browsing retains the original buffer (${original.trim()})`, async (t) => {
    const h = await fixture(t);
    h.edit(original);
    await h.go();
    const saved = h.editor.read().text;

    await fs.writeFile(h.file, saved);
    await h.sync();
    h.reload();
    await h.go();
    await h.go(1);
    await h.go(1);
    assert.equal(h.editor.read().text, original);
    assert.equal(await h.contents(), saved);
    assert.equal(await h.git('show', ':a.txt'), 'third');
    assert.deepEqual(await fs.readdir(h.storage), []);
  });
}

test('an unsaved buffer already showing HEAD skips directly to the previous revision', async (t) => {
  const h = await fixture(t);
  await fs.writeFile(h.file, 'different saved contents\n');

  await h.go();
  assert.equal(h.editor.read().text, 'second\n');
  await h.go(1);
  assert.equal(h.editor.read().text, 'third\n');
  assert.equal(await h.contents(), 'different saved contents\n');
});

test('a save completing during replacement preserves navigation and leaves that save intact', async (t) => {
  const h = await fixture(t);
  const replace = h.editor.replace;
  let once = true;

  h.editor.replace = async (state) => {
    await replace(state);
    if (once) {
      once = false;
      await fs.writeFile(h.file, state.text);
      await h.sync();
    }
  };
  // Bypass the fixture's no-disk-change assertion for this simulated user save.
  await h.history().step(h.file, -1, h.editor);
  await h.go();
  await h.go(1);
  await h.go(1);
  assert.equal(h.editor.read().text, 'third\n');
  assert.equal(await h.contents(), 'second\n');
});

test('historical text follows the editor line endings without changing the saved bytes', async (t) => {
  const h = await fixture(t);
  await h.commit('third\r\n', 'CRLF');
  await h.sync();
  h.editor.normalise = (value) => value.replace(/\r?\n/g, '\r\n');

  await h.go();
  assert.equal(h.editor.read().text, 'third\r\n');
  await h.go();
  assert.equal(h.editor.read().text, 'second\r\n');
  await h.go(1);
  await h.go(1);
  assert.equal(h.editor.read().text, 'third\r\n');
  assert.equal(await h.contents(), 'third\r\n');
});
