const fs = require('node:fs/promises');
const { cancelled } = require('../git/commands');

// Apply one undoable editor edit. Disk contents are checked for concurrent changes,
// but navigation never saves or reverts the document.
exports.replace = async (vscode, editor, state, expected, job) => {
  const document = editor.document;
  const uri = document.uri;
  const version = document.version;
  const disk = await fs.readFile(uri.fsPath);

  if (!disk.equals(expected.disk) || document.getText() !== expected.text ||
      document.version !== version ||
      vscode.window.activeTextEditor?.document !== document) throw cancelled();
  job?.beginWrite();
  try {
    if (document.getText() !== state.text) {
      const edit = new vscode.WorkspaceEdit();

      edit.replace(uri, new vscode.Range(document.positionAt(0),
        document.positionAt(document.getText().length)), state.text);
      if (!(await vscode.workspace.applyEdit(edit))) throw new Error('Could not replace the editor contents.');
    }
    if (document.getText() !== state.text) {
      throw Object.assign(new Error('The editor replacement did not finish. Check the editor contents.'), {
        code: 'CONTENTS_UNCERTAIN',
      });
    }
  } finally {
    job?.endWrite();
  }
};
