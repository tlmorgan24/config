const vscode = require('vscode');
const { stageWorkingRanges, indexState } = require('../git/patches');

function offset(text, line, column) {
  const lines = text.split('\n');

  if (
    !Number.isInteger(line) ||
    !Number.isInteger(column) ||
    line < 1 ||
    line > lines.length ||
    column < 1
  ) {
    throw new Error('The comparison has changed. Try staging again.');
  }

  // Native block ranges use Number.MAX_SAFE_INTEGER for the end of a line.
  // Match Monaco's range validation by clamping columns to the actual text.
  return (
    lines.slice(0, line - 1).reduce((total, value) => total + value.length + 1, 0) +
    Math.min(column - 1, lines[line - 1].length)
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

function stagingRange(text, value) {
  const selected = range(text, value);
  // Whole-line toolbar ranges end before the final line break. Include it when
  // staging the line so an intermediate index version cannot retain another EOL.
  if (value.endColumn === Number.MAX_SAFE_INTEGER && text[selected.end] === '\n') selected.end++;
  return selected;
}

// The native toolbar supplies character ranges for precisely the block or selection clicked.
function selectedContent(original, working, mapping) {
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

async function stageRanges(document, working, ranges, gitPath, unchanged) {
  const state = await indexState(document.uri, gitPath);
  const content = state && await stageWorkingRanges(state.index, working, ranges, gitPath);

  if (!unchanged()) throw new Error('The file has changed. Try staging again.');
  if (content === undefined) {
    throw new Error(
      'This file cannot be staged from this comparison. Staging requires an ordinary tracked UTF-8 file with LF line endings and no Git content filters. Use Source Control to stage it.',
    );
  }
  if (content === state.index) return;
  const current = await indexState(document.uri, gitPath);
  if (!unchanged() || current?.index !== state.index) {
    throw new Error('The file or index has changed. Try staging again.');
  }
  // Native staging invalidates the index document immediately. A raw Git write
  // followed by status() still waits for the Git provider's file-watcher debounce.
  await vscode.commands.executeCommand('git.diff.stageHunk', {
    modifiedUri: document.uri,
    originalWithModifiedChanges: content,
  });
  // This native command starts the write without returning its promise.
  // Keep our command busy until the resulting index contents are observable.
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if ((await indexState(document.uri, gitPath))?.index === content) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Could not confirm staging completed. Check Source Control before trying again.');
}

exports.stageRanges = stageRanges;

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
      // VS Code contributes native staging buttons only for its '~' index URI.
      // Explicit HEAD, commit refs and the older empty index ref need our controls.
      if (typeof data.ref !== 'string' || data.ref === '~') {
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
      const ranges = nativeContext.mapping.innerChanges.map((change) => {
        const selected = stagingRange(working, change.modifiedRange);
        const before = stagingRange(original, change.originalRange);
        return { ...selected, originalText: original.slice(before.start, before.end) };
      });
      await stageRanges(document, working, ranges, gitPath(), unchanged);
    } catch (error) {
      void vscode.window.showErrorMessage(`Cannot stage changes: ${error.message}`);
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
