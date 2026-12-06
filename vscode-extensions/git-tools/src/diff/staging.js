const vscode = require('vscode');
const { report } = require('../history/operations');
const { diffText, parseHunks, stageChanges, indexState, stageHunk } = require('../git/patches');

// The native toolbar supplies character ranges for precisely the block or selection clicked.
function selectedContent(original, working, mapping) {
  function offset(text, line, column) {
    const lines = text.split('\n');

    if (
      !Number.isInteger(line) ||
      !Number.isInteger(column) ||
      line < 1 ||
      line > lines.length ||
      column < 1 ||
      column > lines[line - 1].length + 1
    ) {
      throw new Error('The comparison has changed. Try staging again.');
    }

    return (
      lines.slice(0, line - 1).reduce((total, value) => total + value.length + 1, 0) + column - 1
    );
  }

  function range(text, value) {
    const start = offset(text, value.startLineNumber, value.startColumn);
    const end = offset(text, value.endLineNumber, value.endColumn);

    if (end < start) {
      throw new Error('Invalid comparison range.');
    }

    return { start, end };
  }

  if (!Array.isArray(mapping?.innerChanges) || !mapping.innerChanges.length) {
    throw new Error('The comparison does not contain a stageable selection.');
  }
  const edits = mapping.innerChanges
    .map((change) => {
      const oldRange = range(original, change.originalRange);
      const newRange = range(working, change.modifiedRange);

      return { ...oldRange, content: working.slice(newRange.start, newRange.end) };
    })
    .sort((a, b) => b.start - a.start);
  let result = original;
  let previous;

  for (const edit of edits) {
    if (previous && edit.end > previous.start) {
      throw new Error('Overlapping comparison ranges.');
    }
    result = result.slice(0, edit.start) + edit.content + result.slice(edit.end);
    previous = edit;
  }

  return result;
}

exports.selectedContent = selectedContent;

exports.register = (context) => {
  const gitPath = () => vscode.extensions.getExtension('vscode.git')?.exports?.getAPI(1).git.path;
  const setComparison = (uris) =>
    vscode.commands.executeCommand('setContext', 'gitTools.historicalUris', uris);

  function comparison() {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;

    if (
      !(input instanceof vscode.TabInputTextDiff) ||
      input.original.scheme !== 'git' ||
      input.modified.scheme !== 'file'
    ) {
      return;
    }

    try {
      const data = JSON.parse(input.original.query);
      // Leave the ordinary index/working-tree comparison to VS Code's own controls.
      if (!data.ref || ['~', 'HEAD'].includes(data.ref)) {
        return;
      }

      return { input, path: data.path };
    } catch {
      return;
    }
  }

  function refresh() {
    const current = comparison();
    // Visibility identifies the comparison only. Safety is checked for the exact
    // block or selection when clicked, independently of other displayed changes.
    return setComparison(
      current ? [current.input.original.toString(), current.input.modified.toString()] : [],
    );
  }

  async function stage(nativeContext) {
    if (!nativeContext) {
      return;
    }

    try {
      const current = comparison();

      if (
        !current ||
        current.input.original.toString() !== nativeContext.originalUri?.toString() ||
        current.input.modified.toString() !== nativeContext.modifiedUri?.toString()
      ) {
        throw new Error('The comparison has changed. Try staging again.');
      }
      if (current.path !== current.input.modified.fsPath) {
        throw new Error(
          'Staging a renamed file from this comparison is not supported. Use Source Control to stage it.',
        );
      }
      const [document, originalDocument] = await Promise.all([
        vscode.workspace.openTextDocument(current.input.modified),
        vscode.workspace.openTextDocument(current.input.original),
      ]);
      const version = document.version;
      const originalVersion = originalDocument.version;
      const unchanged = () =>
        document.version === version && originalDocument.version === originalVersion;
      const original = originalDocument.getText();
      const working = document.getText();
      const desired = selectedContent(original, working, nativeContext.mapping);

      if (desired !== nativeContext.originalWithModifiedChanges) {
        throw new Error('The block or selection has changed. Try staging again.');
      }
      const [patch, state] = await Promise.all([
        diffText(original, desired, 0, gitPath()),
        indexState(document.uri, gitPath()),
      ]);

      if (!unchanged()) {
        throw new Error('The file has changed. Try staging again.');
      }
      const content =
        state && stageChanges(original, desired, state.head, state.index, parseHunks(patch));

      if (content === undefined) {
        throw new Error(
          'This block or selection cannot be staged unambiguously against HEAD and the staging area. Use Source Control to stage the changes.',
        );
      }
      await stageHunk(state, content, gitPath(), unchanged);
    } catch (error) {
      report(vscode, error, 'Cannot stage changes');
    }
  }

  context.subscriptions.push(
    {
      dispose() {
        void setComparison([]);
      },
    },
    vscode.window.onDidChangeActiveTextEditor(refresh),
    vscode.window.tabGroups.onDidChangeTabs(refresh),
    vscode.window.tabGroups.onDidChangeTabGroups(refresh),
    vscode.commands.registerCommand('gitTools.stageBlock', stage),
    vscode.commands.registerCommand('gitTools.stageSelection', stage),
  );
  refresh();
};
