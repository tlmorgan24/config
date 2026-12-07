const vscode = require('vscode');
const { report } = require('../history/operations');
const { withGitContext } = require('../git/commands');
const { createController } = require('../history/operations');
const { workingUri: gitWorkingUri } = require('../git/uris');

exports.register = (context, sidebar, snapshots, blame) => {
  let transitioning = false;
  let comparison;
  let pending = Promise.resolve();
  let lookup;
  const workingUri = (uri) => gitWorkingUri(uri) || blame.workingUri?.(uri);
  const isMultiDiff = (input) =>
    vscode.TabInputTextMultiDiff && input instanceof vscode.TabInputTextMultiDiff;
  const isDiff = (input) => input instanceof vscode.TabInputTextDiff || isMultiDiff(input);

  function focusedDiff(input, editor = vscode.window.activeTextEditor) {
    if (input instanceof vscode.TabInputTextDiff) return input;
    if (!isMultiDiff(input)) return;
    const uri = editor?.document.uri.toString();
    // Match either pane of the selected file, including its old path after a rename.
    return input.textDiffs.find((diff) =>
      [diff.original, diff.modified].some((side) => side.toString() === uri),
    );
  }

  function resetOnFileChange() {
    lookup?.abort();
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    if (!transitioning && !isDiff(input)) {
      void sidebar.release('diff');
    }
    const uri = focusedDiff(input)?.modified || input?.uri;

    if (uri && workingUri(uri)?.toString() !== comparison?.working.toString()) {
      comparison = undefined;
    }
  }

  async function toggle() {
    const editor = vscode.window.activeTextEditor;

    if (!editor) {
      return;
    }

    try {
      if (await blame.toggleDiff(editor)) {
        return;
      }
    } catch (error) {
      report(vscode, error, 'Cannot open blame diff');
      return;
    }

    resetOnFileChange();

    const selection = editor.selection;
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    const diff = focusedDiff(input, editor);
    // Supply the selection while opening: a later reveal can be overwritten by
    // the diff's initial layout or a previously saved viewport.
    const options = { viewColumn: editor.viewColumn, preview: true, selection };

    if (diff) {
      const working = workingUri(diff.modified);

      if (!working) {
        return;
      }
      const next = { original: diff.original, working };

      if (diff.modified.scheme !== 'file') {
        // Keep the left-hand revision and compare it with the editable working file.
        await vscode.commands.executeCommand(
          'vscode.diff',
          next.original,
          working,
          undefined,
          options,
        );
      } else {
        await vscode.window.showTextDocument(working, options);
      }
      comparison = next;
    } else if (['git', 'blame-revision'].includes(editor.document.uri.scheme)) {
      const original = editor.document.uri;
      const working = workingUri(original);

      if (!working) {
        return;
      }
      await vscode.commands.executeCommand('vscode.diff', original, working, undefined, options);
      comparison = { original, working };
    } else if (comparison && editor.document.uri.toString() === comparison.working.toString()) {
      await vscode.commands.executeCommand(
        'vscode.diff',
        comparison.original,
        comparison.working,
        undefined,
        options,
      );
    } else {
      await vscode.commands.executeCommand('git.openChange', editor.document.uri);
    }

    const target = vscode.window.activeTextEditor;

    if (target) {
      target.selection = selection;
      target.revealRange(
        new vscode.Range(selection.active, selection.active),
        vscode.TextEditorRevealType.InCenter,
      );
    }
  }

  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(resetOnFileChange),
    vscode.window.tabGroups.onDidChangeTabs(resetOnFileChange),
    vscode.window.tabGroups.onDidChangeTabGroups(resetOnFileChange),
    vscode.commands.registerCommand('gitTools.toggleDiff', () => queueToggle(false)),
    vscode.commands.registerCommand('gitTools.toggleDiffWithSidebar', () => queueToggle(true)),
  );

  function queueToggle(sidebarVisible) {
    lookup?.abort();
    const result = pending.then(async () => {
      lookup = createController();
      transitioning = true;
      const release = require('../layout/mode').resolve(vscode) === 'gutter' && sidebar.enabled()
        ? await snapshots.freeze() : async () => {};

      try {
        const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        // A diff opened from Source Control has not hidden the sidebar. Leaving
        // that diff must preserve its layout without hiding and reopening it.
        const layout = !isDiff(input)
          ? sidebar.acquire('diff', sidebarVisible)
          : Promise.resolve();

        await Promise.all([layout, withGitContext({ signal: lookup.signal }, toggle)]);
      } finally {
        try {
          transitioning = false;
          if (!isDiff(vscode.window.tabGroups.activeTabGroup.activeTab?.input)) {
            await sidebar.release('diff');
          }
          await blame.settled({ navigation: false });
        } finally {
          await release();
        }
      }
    });

    pending = result.catch((error) => report(vscode, error, 'Cannot open diff'));

    return pending;
  }

  return { settled: () => Promise.all([pending, blame.settled()]) };
};
