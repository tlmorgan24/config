const fs = require('node:fs/promises');
const { cancelled } = require('../git/commands');

// Only this short write phase is protected from lookup cancellation. Never revert
// whichever document happens to be active after the user switches tabs.
exports.replace = async (vscode, editor, state, expected, job) => {
  const document = editor.document;
  const uri = document.uri;
  const original = await fs.readFile(uri.fsPath);
  const dirty = document.isDirty;
  const saved = state.disk.toString('utf8').replace(/^\uFEFF/, '');

  if (!original.equals(expected.disk) || document.getText() !== expected.text ||
      vscode.window.activeTextEditor?.document !== document) throw cancelled();
  job?.beginWrite();
  try {
    await vscode.workspace.fs.writeFile(uri, state.disk);
    if (![expected.text, saved].includes(document.getText())) throw cancelled();
    if (document.getText() !== saved || document.isDirty) {
      if (vscode.window.activeTextEditor?.document !== document) throw cancelled();
      await vscode.commands.executeCommand('workbench.action.files.revert');
    }
    if (document.getText() !== saved || document.isDirty) {
      throw new Error('Could not reload the saved file contents.');
    }
    if (state.text !== saved) {
      const edit = new vscode.WorkspaceEdit();

      edit.replace(uri, new vscode.Range(document.positionAt(0),
        document.positionAt(document.getText().length)), state.text);
      if (!(await vscode.workspace.applyEdit(edit))) throw new Error('Could not restore unsaved edits.');
    }
    if (document.getText() !== state.text || !(await fs.readFile(uri.fsPath)).equals(state.disk)) {
      throw new Error('The file changed during replacement.');
    }
  } catch (error) {
    let disk = await fs.readFile(uri.fsPath).catch(() => undefined);

    // A tab switch can abandon the reload while leaving the original buffer
    // intact. Undo only our disk write, after verifying it has not been edited.
    if (disk?.equals(state.disk) && document.getText() === expected.text && document.isDirty === dirty) {
      await vscode.workspace.fs.writeFile(uri, original).catch(() => {});
      disk = await fs.readFile(uri.fsPath).catch(() => undefined);
    }
    const unchanged = disk?.equals(original) && document.getText() === expected.text;
    const complete = disk?.equals(state.disk) && document.getText() === state.text &&
      document.isDirty === (state.text !== saved);

    if (complete) return;
    if (!unchanged) {
      throw Object.assign(new Error('The file replacement did not finish. Check the editor and saved file contents.'), {
        code: 'CONTENTS_UNCERTAIN', cause: error,
      });
    }
    throw error;
  } finally {
    job?.endWrite();
  }
};
