const { ReplacementForest, predecessor } = require('./block-history');
const { readDisk } = require('./block-history-store');

exports.create = (vscode, history, { stateFor, refresh, paint }) => {
  let pending = Promise.resolve();

  function flushEdits(document) {
    const model = history.models.get(document.uri.fsPath);

    if (!model || model.interrupted || model.forest.text() === document.getText()) {
      return;
    }
    // A quick toggle or tab close must not cancel cleanup of abandoned return paths.
    const text = document.getText();
    const version = document.version;

    pending = pending
      .then(() =>
        history.discardEdits({
          uri: document.uri,
          version,
          getText: () => text,
        }),
      )
      .catch((error) => vscode.window.showWarningMessage(`Block history: ${error.message}`));
  }

  function step(direction) {
    const editor = vscode.window.activeTextEditor;
    const operation = pending.then(async () => {
      if (!editor || editor.document.uri.scheme !== 'file' || !vscode.workspace.isTrusted) {
        return;
      }
      const document = editor.document;
      const state = stateFor(document);

      if (!state) {
        return;
      }
      let writing = false;
      let completed = false;
      let model;

      try {
        if (state.historyInterrupted) {
          throw new Error('Reload VS Code to recover the interrupted block replacement.');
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

        state.applying = true;
        writing = true;
        await vscode.workspace.fs.writeFile(document.uri, Buffer.from(disk.bom + saved));
        if (
          vscode.window.activeTextEditor?.document !== document ||
          ![original, saved].includes(document.getText())
        ) {
          throw new Error('The editor changed during block replacement.');
        }
        await vscode.commands.executeCommand('workbench.action.files.revert');
        if (document.getText() !== wanted) {
          const edit = new vscode.WorkspaceEdit();

          edit.replace(
            document.uri,
            new vscode.Range(
              document.positionAt(0),
              document.positionAt(document.getText().length),
            ),
            wanted,
          );
          if (!(await vscode.workspace.applyEdit(edit))) {
            throw new Error('Could not restore the unsaved file contents.');
          }
        }
        if (document.getText() !== wanted || (await readDisk(document.uri.fsPath)).text !== saved) {
          throw new Error('The file changed while completing block replacement.');
        }
        model.forest = forest;
        completed = true;
        await history.commit(document.uri.fsPath, model, forest);
        state.forest = forest;
        state.lines = forest.attribution();
        state.version = document.version;
        state.prepared = undefined;
        state.request = (state.request || 0) + 1;
        const position = document.validatePosition(new vscode.Position(result.line, 0));

        editor.selection = new vscode.Selection(position, position);
        editor.revealRange(new vscode.Range(position, position));
        paint(editor, state);
      } catch (error) {
        if (writing && !completed) {
          state.historyInterrupted = true;
          model.interrupted = true;
        }
        const saved = history.filename(document.uri.fsPath);

        await vscode.window.showWarningMessage(
          `Block history: ${error.message}${saved ? ` Snapshot: ${saved}` : ''}`,
        );
      } finally {
        state.applying = false;
        state.navigating = false;
        if (!state.historyInterrupted && state.version !== document.version) {
          void refresh(document);
        }
      }
    });

    pending = operation.catch(() => {});

    return operation;
  }

  return { step, flushEdits, settled: () => pending };
};
