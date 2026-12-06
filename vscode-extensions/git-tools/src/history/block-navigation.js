const { ReplacementForest, predecessor } = require('./block-history');
const { readDisk } = require('./block-history-store');
const { replace } = require('./replace');
const { report } = require('./operations');

exports.create = (vscode, history, { stateFor, refresh, paint, operations }) => {

  function flushEdits(document) {
    const model = history.models.get(document.uri.fsPath);

    if (!model || model.forest.text() === document.getText()) {
      return;
    }
    // A quick toggle or tab close must not cancel cleanup of abandoned return paths.
    const text = document.getText();
    const version = document.version;

    void operations.run(document.uri.fsPath, () => history.discardEdits({
      uri: document.uri, version, getText: () => text,
    })).catch((error) => report(vscode, error, 'Block history'));
  }

  function step(direction) {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return Promise.resolve();
    const operation = operations.run(editor.document.uri.fsPath, async (job) => {
      if (!editor || editor.document.uri.scheme !== 'file' || !vscode.workspace.isTrusted) {
        return;
      }
      const document = editor.document;
      const state = stateFor(document);

      if (!state) {
        return;
      }
      let model;

      try {
        const previous = history.models.get(document.uri.fsPath);
        const existing = await history.get(document);

        if ((previous || state.forest) && !existing) {
          state.forest = undefined;
          state.version = -1;
        }
        if (state.pending) {
          await state.pending.promise;
        }
        if (state.version !== document.version) {
          await refresh(document);
        }
        if (state.version !== document.version || stateFor(document) !== state) {
          return;
        }
        state.navigating = true;
        clearTimeout(state.timer);
        state.timer = undefined;
        const version = document.version;
        const original = document.getText();
        const disk = await readDisk(document.uri.fsPath);

        model = await history.ensure(document, state);
        await history.reconcile(document, state);
        await history.current(model);
        const forest = new ReplacementForest(JSON.parse(JSON.stringify(model.forest.roots)));
        const line = editor.selection.active.line;
        const result =
          direction < 0
            ? await forest.left(line, (node) => predecessor(model.root, node))
            : forest.right(line);

        if (!result) {
          return;
        }
        const unchanged = () =>
          document.version === version && vscode.window.activeTextEditor?.document === document;

        if (!unchanged() || (await readDisk(document.uri.fsPath)).text !== disk.text) {
          throw new Error('The file changed during block history lookup. Try again.');
        }
        await history.prepare(document.uri.fsPath, model, forest);
        await history.current(model);
        if (!unchanged() || (await readDisk(document.uri.fsPath)).text !== disk.text) {
          throw new Error('The file changed before block replacement. Try again.');
        }
        const wanted = forest.text();
        const saved = forest.disk();

        job.check();
        state.applying = true;
        await replace(vscode, editor, {
          disk: Buffer.from(disk.bom + saved), text: wanted,
        }, { disk: Buffer.from(disk.bom + disk.text), text: original }, job);
        await history.current(model);
        model.forest = forest;
        await history.commit(document.uri.fsPath, model, forest);
        state.forest = forest;
        state.lines = forest.attribution();
        state.version = document.version;
        state.prepared = undefined;
        state.request = (state.request || 0) + 1;
        const position = document.validatePosition(new vscode.Position(result.line, 0));

        editor.selection = new vscode.Selection(position, position);
        editor.revealRange(new vscode.Range(position, position));
        if (stateFor(document) === state) paint(editor, state);
      } catch (error) {
        if (job.wrote || error.code === 'HISTORY_CHANGED') {
          await history.discard(document.uri.fsPath);
          state.forest = undefined;
          state.version = -1;
        }
        report(vscode, error, 'Block history');
      } finally {
        state.applying = false;
        state.navigating = false;
        if (state.version !== document.version) {
          void refresh(document);
        }
      }
    }, editor.document);

    return operation.catch((error) => report(vscode, error, 'Block history'));
  }

  async function reset(root, reconciliations = []) {
    history.invalidate(root);
    const files = [...history.models].filter(([, model]) => model.root === root).map(([file]) => file);

    files.forEach((file) => operations.cancel(file));
    let release;
    const ready = new Promise((resolve) => { release = resolve; });
    const barriers = files.map((file) => operations.run(file, async () => {
      await ready;
      await history.discard(file);
    }));

    try {
      await Promise.allSettled(reconciliations);
      await history.reset(root);
    } finally {
      release();
    }
    await Promise.all(barriers);
  }

  return { step, flushEdits, reset, settled: () => operations.settled() };
};
