const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { gitBytes } = require('../git/commands');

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
  return a.disk === b.disk && a.text === b.text && a.dirty === b.dirty;
}

class FileHistory {
  constructor(storage) {
    this.storage = storage;
    this.routes = new Map();
  }

  backup(file) {
    return path.join(this.storage, `${createHash('sha256').update(file).digest('hex')}.json`);
  }

  async persist(file, session) {
    await fs.mkdir(this.storage, { recursive: true, mode: 0o700 });
    const target = this.backup(file);

    await fs.writeFile(`${target}.tmp`, JSON.stringify(session), { mode: 0o600 });
    await fs.rename(`${target}.tmp`, target);
  }

  async load(file) {
    try {
      return JSON.parse(await fs.readFile(this.backup(file), 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    }
  }

  async edited(file) {
    const session = await this.load(file);

    if (!session) {
      return;
    }
    let index = session.index;

    if (session.pending) {
      // A replacement may have reached disk before an interrupted editor reload.
      const disk = await fs.readFile(file);

      if (disk.toString('base64') === session.pending.state.disk) {
        index = session.pending.index;
      }
    }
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
    await fs.rm(this.backup(file), { force: true });
    await fs.rm(`${this.backup(file)}.tmp`, { force: true });
  }

  async capture(file, editor) {
    if (!(await fs.lstat(file)).isFile()) {
      throw new Error('File history requires a regular file.');
    }
    const disk = await fs.readFile(file);

    text(disk);

    return { disk: disk.toString('base64'), ...editor.read() };
  }

  async content(root, revision) {
    const entry = await git(root, 'ls-tree', '-z', revision.commit, '--', revision.path);

    if (!/^100(644|755) blob /.test(entry.toString())) {
      throw new Error('This revision does not contain a regular text file.');
    }
    const bytes = await git(root, 'cat-file', '--filters', `${revision.commit}:${revision.path}`);

    return { disk: bytes.toString('base64'), text: text(bytes), dirty: false };
  }

  async step(file, direction, editor) {
    let session = await this.load(file);
    const current = await this.capture(file, editor);

    if (!session) {
      if (direction > 0) {
        return;
      }
      const route = this.routes.get(file);

      if (route && (await git(route.root, 'rev-parse', 'HEAD')).toString().trim() === route.head) {
        session = { ...route, original: current, expected: current };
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
      // A clean file already shows HEAD, so the first Left should reach an older revision.
      if (equal(current, tip)) {
        entries.shift();
      }
      session = { file, root, head, entries, index: -1, original: current, expected: current };
    }
    if (session.file !== file) {
      throw new Error('The file history snapshot belongs to another file.');
    }
    if ((await git(session.root, 'rev-parse', 'HEAD')).toString().trim() !== session.head) {
      throw new Error(
        `HEAD has changed. File history is paused; your original contents are saved in ${this.backup(file)}`,
      );
    }
    // A journal written before each replacement also permits recovery after a reload or failure.
    if (session.pending && equal(current, session.pending.state)) {
      session.index = session.pending.index;
      session.expected = session.pending.state;
      delete session.pending;
      if (session.index === -1) {
        await fs.unlink(this.backup(file));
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
    const state =
      index === -1 ? session.original : await this.content(session.root, session.entries[index]);
    // Check again after asynchronous Git reads, so typing during a lookup cannot be overwritten.
    if (!equal(current, await this.capture(file, editor))) {
      throw new Error('The file changed during history lookup. Try again.');
    }
    session.pending = { index, state };
    await this.persist(file, session);
    if (!equal(current, await this.capture(file, editor))) {
      throw new Error('The file changed while saving its history snapshot. Try again.');
    }
    await editor.replace(state, current);
    if (!equal(state, await this.capture(file, editor))) {
      throw new Error(
        `Could not finish replacing the file. Your original contents are saved in ${this.backup(file)}`,
      );
    }
    session.index = index;
    session.expected = state;
    delete session.pending;
    if (index === -1) {
      await fs.unlink(this.backup(file));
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

function register(vscode, context) {
  const history = new FileHistory(
    path.join(context.globalStorageUri?.fsPath || '', 'file-history'),
  );
  const replacing = new Set();
  let pending = Promise.resolve();

  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument((event) => {
      const uri = event.document.uri;

      if (uri.scheme !== 'file' || !event.contentChanges.length || replacing.has(uri.fsPath)) {
        return;
      }
      pending = pending
        .then(() => history.edited(uri.fsPath))
        .catch((error) => {
          vscode.window.showWarningMessage(`File history: ${error.message}`);
        });
    }),
  );

  for (const [name, direction] of [
    ['previousFileRevision', -1],
    ['nextFileRevision', 1],
  ]) {
    context.subscriptions.push(
      vscode.commands.registerCommand(`gitTools.${name}`, () => {
        // Capture the intended editor before queuing rapid presses or switching files.
        const editor = vscode.window.activeTextEditor;
        const next = pending.then(async () => {
          if (!editor || editor.document.uri.scheme !== 'file' || !vscode.workspace.isTrusted) {
            return;
          }
          const document = editor.document;

          try {
            const message = await history.step(document.uri.fsPath, direction, {
              read: () => ({ text: document.getText(), dirty: document.isDirty }),
              async replace(state, expected) {
                replacing.add(document.uri.fsPath);

                try {
                  // Write through the VS Code file service, then reload without save participants.
                  // Focusing this exact document makes the built-in Revert File command unambiguous.
                  const cursor = editor.selection.active;

                  await vscode.window.showTextDocument(document, {
                    viewColumn: editor.viewColumn,
                    preview: false,
                  });
                  if (vscode.window.activeTextEditor?.document !== document) {
                    throw new Error('The active editor changed. Try again.');
                  }
                  if (
                    !equal(
                      expected,
                      await history.capture(document.uri.fsPath, {
                        read: () => ({ text: document.getText(), dirty: document.isDirty }),
                      }),
                    )
                  ) {
                    throw new Error('The file changed before replacement. Try again.');
                  }
                  await vscode.workspace.fs.writeFile(
                    document.uri,
                    Buffer.from(state.disk, 'base64'),
                  );
                  if (vscode.window.activeTextEditor?.document !== document) {
                    throw new Error('The active editor changed. Your snapshot is preserved.');
                  }
                  await vscode.commands.executeCommand('workbench.action.files.revert');
                  if (state.dirty) {
                    const edit = new vscode.WorkspaceEdit();

                    edit.replace(
                      document.uri,
                      new vscode.Range(
                        document.positionAt(0),
                        document.positionAt(document.getText().length),
                      ),
                      state.text,
                    );
                    if (!(await vscode.workspace.applyEdit(edit))) {
                      throw new Error('Could not restore unsaved edits.');
                    }
                  }
                  const position = document.validatePosition(cursor);

                  editor.selection = new vscode.Selection(position, position);
                  editor.revealRange(new vscode.Range(position, position));
                } finally {
                  replacing.delete(document.uri.fsPath);
                }
              },
            });

            if (message) {
              vscode.window.setStatusBarMessage(message, 5000);
            }
          } catch (error) {
            vscode.window.showWarningMessage(`File history: ${error.message}`);
          }
        });

        pending = next.catch(() => {});

        return next;
      }),
    );
  }
}

module.exports = { FileHistory, revisions, register };
