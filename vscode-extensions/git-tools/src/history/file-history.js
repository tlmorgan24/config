const fs = require('node:fs/promises');
const path = require('node:path');
const { gitBytes } = require('../git/commands');
const { head, watchHeads } = require('./repository');
const { SessionCache } = require('./cache');

const git = (root, ...args) => gitBytes(root, args);

function text(bytes) {
  const value = bytes.toString('utf8');

  if (value.includes('\0') || !Buffer.from(value).equals(bytes)) {
    throw new Error('File history supports UTF-8 text files only.');
  }

  return value.replace(/^\uFEFF/, '');
}

// NUL-separated names preserve spaces, tabs and newlines. Follow renames backwards while
// retaining the current working path: historical names are used only to read Git objects.
function revisions(log, head, file) {
  const tokens = log.toString('utf8').split('\0');
  const result = [{ commit: head, path: file }];
  let historicalPath = file;
  let first = true;

  for (let i = 0; i < tokens.length;) {
    const commit = tokens[i++].trim();

    if (!/^[a-f0-9]{40,64}$/.test(commit)) {
      continue;
    }
    if (!first) {
      result.push({ commit, path: historicalPath });
    }
    first = false;

    while (i < tokens.length && !/^[a-f0-9]{40,64}$/.test(tokens[i].trim())) {
      const status = tokens[i++].trim();

      if (!status) {
        continue;
      }
      const oldPath = tokens[i++];

      if (/^[RC]/.test(status)) {
        const newPath = tokens[i++];

        if (status.startsWith('R') && newPath === historicalPath) {
          historicalPath = oldPath;
        }
      }
    }
  }

  return result;
}

function equal(a, b) {
  return a.disk === b.disk && a.text === b.text;
}

class FileHistory {
  constructor(storage) {
    this.storage = storage;
    this.cache = new SessionCache(storage);
    this.routes = new Map();
  }

  backup(file) {
    return this.cache.filename(file);
  }

  async persist(file, session) {
    await this.cache.write(file, session);
  }

  async load(file) {
    const valid = (state) => state && typeof state.text === 'string' &&
      typeof state.disk === 'string' &&
      Buffer.from(state.disk, 'base64').toString('base64') === state.disk;

    return this.cache.read(file, (value) => value.mode === 'buffer' && value.file === file &&
      typeof value.root === 'string' && typeof value.head === 'string' &&
      Array.isArray(value.entries) && value.entries.every((entry) =>
        /^[a-f0-9]{40,64}$/.test(entry.commit) && typeof entry.path === 'string') &&
      Number.isInteger(value.index) && value.index >= -1 && value.index < value.entries.length &&
      valid(value.original) && valid(value.expected) &&
      (!value.pending || (Number.isInteger(value.pending.index) && value.pending.index >= -1 &&
        value.pending.index < value.entries.length && valid(value.pending.state))),
    );
  }

  async discard(file) {
    this.routes.delete(file);
    await this.cache.write(file, undefined);
  }

  async reset(root) {
    for (const [file, route] of this.routes) {
      if (route.root === root) {
        this.routes.delete(file);
      }
    }
    await this.cache.reset(root);
  }

  async edited(file) {
    const session = await this.load(file);

    if (!session) {
      return;
    }
    // A pending replacement may have reached the buffer before journalling finished.
    const index = session.pending?.index ?? session.index;

    this.routes.set(file, {
      file,
      root: session.root,
      head: session.head,
      entries: session.entries.slice(Math.max(0, index)),
      index: -1,
      branched: true,
    });
    // An edit discards the redo path immediately. Keep only older commit references in
    // memory; do not retain abandoned working contents in a backup or temporary file.
    await this.cache.write(file, undefined);
  }

  async capture(file, editor) {
    if (!(await fs.lstat(file)).isFile()) {
      throw new Error('File history requires a regular file.');
    }
    const disk = await fs.readFile(file);

    text(disk);

    return { disk: disk.toString('base64'), text: editor.read().text };
  }

  async content(root, revision) {
    const entry = await git(root, 'ls-tree', '-z', revision.commit, '--', revision.path);

    if (!/^100(644|755) blob /.test(entry.toString())) {
      throw new Error('This revision does not contain a regular text file.');
    }
    const bytes = await git(root, 'cat-file', '--filters', `${revision.commit}:${revision.path}`);

    return { text: text(bytes) };
  }

  async step(file, direction, editor) {
    let session = await this.load(file);
    const current = await this.capture(file, editor);
    const normalise = editor.normalise || ((value) => value);

    if (session && session.file !== file) {
      throw new Error('The file history snapshot belongs to another file.');
    }
    // Saving the visible revision changes disk contents and dirty state, but keeps
    // its navigation position. Returning later must leave that explicit save intact.
    if (session) {
      for (const state of [session.expected, session.pending?.state].filter(Boolean)) {
        if (current.text === state.text && text(Buffer.from(current.disk, 'base64')) === current.text) {
          state.disk = current.disk;
        }
      }
    }
    if (session?.pending && !equal(current, session.expected) && !equal(current, session.pending.state)) {
      await this.discard(file);
      session = undefined;
    }
    if (session && (await head(session.root)) !== session.head) {
      await this.discard(file);
      session = undefined;
    }
    if (!session) {
      if (direction > 0) {
        return;
      }
      const route = this.routes.get(file);

      if (route && (await git(route.root, 'rev-parse', 'HEAD')).toString().trim() === route.head) {
        session = { mode: 'buffer', ...route, original: current, expected: current };
      } else {
        this.routes.delete(file);
      }
    }
    if (!session) {
      const root = (await git(path.dirname(file), 'rev-parse', '--show-toplevel'))
        .toString()
        .replace(/\n$/, '');
      const relative = path
        .relative(await fs.realpath(root), await fs.realpath(file))
        .split(path.sep)
        .join('/');
      const head = (await git(root, 'rev-parse', 'HEAD')).toString().trim();
      const log = await git(
        root,
        'log',
        '--first-parent',
        '--follow',
        '--format=%H',
        '-z',
        '--name-status',
        head,
        '--',
        relative,
      );
      const entries = revisions(log, head, relative);
      const tip = await this.content(root, entries[0]);
      // Skip HEAD when it is already visible, regardless of the saved contents.
      if (current.text === normalise(tip.text)) {
        entries.shift();
      }
      session = { mode: 'buffer', file, root, head, entries, index: -1, original: current, expected: current };
    }
    if (session.file !== file) {
      throw new Error('The file history snapshot belongs to another file.');
    }
    if ((await head(session.root)) !== session.head) {
      await this.discard(file);
      return;
    }
    // A journal written before each replacement also permits recovery after a reload or failure.
    if (session.pending && equal(current, session.pending.state)) {
      session.index = session.pending.index;
      session.expected = session.pending.state;
      delete session.pending;
      if (session.index === -1) {
        await this.cache.write(file, undefined);
        if (session.branched) {
          this.routes.set(file, {
            file,
            root: session.root,
            head: session.head,
            entries: session.entries,
            index: -1,
            branched: true,
          });
        } else {
          this.routes.delete(file);
        }

        return 'Working copy restored';
      }
    }
    if (!equal(current, session.expected)) {
      await this.edited(file);
      return this.step(file, direction, editor);
    }
    const index = session.index - direction;

    if (index < -1 || index >= session.entries.length) {
      return index < -1 ? 'Already at the working copy' : 'Already at the oldest file revision';
    }
    const target =
      index === -1 ? session.original : await this.content(session.root, session.entries[index]);
    const state = { text: normalise(target.text), disk: current.disk };
    // Check again after asynchronous Git reads, so typing during a lookup cannot be overwritten.
    if (!equal(current, await this.capture(file, editor))) {
      throw new Error('The file changed during history lookup. Try again.');
    }
    if ((await head(session.root)) !== session.head) {
      await this.discard(file);
      return;
    }
    session.pending = { index, state };
    await this.persist(file, session);
    if (!equal(current, await this.capture(file, editor))) {
      throw new Error('The file changed while saving its history snapshot. Try again.');
    }
    if ((await head(session.root)) !== session.head) {
      await this.discard(file);
      return;
    }
    try {
      await editor.replace(state, current);
    } catch (error) {
      await this.discard(file);
      const actual = await this.capture(file, editor).catch(() => undefined);

      if (!actual || (!equal(actual, current) && !equal(actual, state))) {
        error.code = 'CONTENTS_UNCERTAIN';
        error.message = 'The editor replacement did not finish. Check the editor contents.';
      }
      throw error;
    }
    const actual = await this.capture(file, editor);
    // Auto Save or an explicit save may have run after the editor edit completed.
    if (actual.text === state.text && text(Buffer.from(actual.disk, 'base64')) === actual.text) {
      state.disk = actual.disk;
    }
    if (!equal(state, actual)) {
      await this.discard(file);
      throw Object.assign(new Error('The editor replacement did not finish. Check the editor contents.'), {
        code: 'CONTENTS_UNCERTAIN',
      });
    }
    if ((await head(session.root)) !== session.head) {
      await this.discard(file);
      return;
    }
    session.index = index;
    session.expected = state;
    delete session.pending;
    if (index === -1) {
      await this.cache.write(file, undefined);
      if (session.branched) {
        this.routes.set(file, {
          file,
          root: session.root,
          head: session.head,
          entries: session.entries,
          index: -1,
          branched: true,
        });
      } else {
        this.routes.delete(file);
      }
    } else {
      await this.persist(file, session);
    }

    return index === -1
      ? 'Working copy restored'
      : `File history: ${session.entries[index].commit.slice(0, 8)} (${index + 1}/${session.entries.length})`;
  }
}

function register(vscode, context, operations = require('./operations').create(vscode, context)) {
  const { replace } = require('./replace');
  const { report } = require('./operations');
  const history = new FileHistory(context.globalStorageUri?.fsPath &&
    path.join(context.globalStorageUri.fsPath, 'file-history'));
  const replacing = new Set();

  watchHeads(vscode, context, async (root) => {
    const files = [...new Set([
      ...[...history.cache.values].filter(([, raw]) => raw && JSON.parse(raw).root === root).map(([file]) => file),
      ...[...history.routes].filter(([, route]) => route.root === root).map(([file]) => file),
    ])];

    files.forEach((file) => operations.cancel(file));
    let release;
    const ready = new Promise((resolve) => { release = resolve; });
    const barriers = files.map((file) => operations.run(file, async () => {
      await ready;
      await history.discard(file);
    }));

    try {
      await history.reset(root);
    } finally {
      release();
    }
    await Promise.all(barriers);
  });

  context.subscriptions.push(vscode.workspace.onDidChangeTextDocument((event) => {
    const uri = event.document.uri;

    if (uri.scheme !== 'file' || !event.contentChanges.length || replacing.has(uri.fsPath)) return;
    void operations.run(uri.fsPath, () => history.edited(uri.fsPath))
      .catch((error) => report(vscode, error, 'File history'));
  }));

  for (const [name, direction] of [['previousFileRevision', -1], ['nextFileRevision', 1]]) {
    context.subscriptions.push(vscode.commands.registerCommand(`gitTools.${name}`, () => {
      const editor = vscode.window.activeTextEditor;

      if (!editor || editor.document.uri.scheme !== 'file' || !vscode.workspace.isTrusted) return;
      const document = editor.document;
      const file = document.uri.fsPath;

      return operations.run(file, async (job) => {
        try {
          const message = await history.step(file, direction, {
            read: () => ({ text: document.getText() }),
            normalise: (value) => value.replace(/\r?\n/g,
              document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n'),
            async replace(state, expected) {
              replacing.add(file);
              const cursor = editor.selection.active;

              try {
                await replace(vscode, editor, {
                  text: state.text,
                }, { disk: Buffer.from(expected.disk, 'base64'), text: expected.text }, job);
                if (vscode.window.activeTextEditor?.document === document) {
                  const position = document.validatePosition(cursor);

                  editor.selection = new vscode.Selection(position, position);
                  editor.revealRange(new vscode.Range(position, position));
                }
              } finally {
                replacing.delete(file);
              }
            },
          });

          if (message) vscode.window.setStatusBarMessage(message, 5000);
        } catch (error) {
          if (job.wrote) await history.discard(file);
          report(vscode, error, 'File history');
        }
      }, document).catch((error) => report(vscode, error, 'File history'));
    }));
  }
}

module.exports = { FileHistory, revisions, register };
