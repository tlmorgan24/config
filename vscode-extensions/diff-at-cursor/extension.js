const vscode = require('vscode');

exports.activate = (context) => {
  require('./hunk-actions').register(context);
  const sidebar = require('./sidebar').create(vscode);
  const snapshots = require('./layout-snapshot').create(vscode, context);
  const blame = require('./blame').register(context, sidebar, snapshots);
  exports.deactivate = async () => { await blame.dispose(); await sidebar.dispose(); };
  let transitioning = false;
  let comparison;
  let pending = Promise.resolve();

  function workingUri(uri) {
    if (uri.scheme === 'file') return uri;
    if (uri.scheme !== 'git') return;
    try {
      // Git URIs can have a display suffix; the query holds the actual path.
      const { path } = JSON.parse(uri.query);
      if (typeof path === 'string' && path.startsWith('/')) {
        return uri.with({ scheme: 'file', path, query: '', fragment: '' });
      }
    } catch {
      // An unfamiliar URI must not open an unrelated working file.
    }
  }

  function resetOnFileChange() {
    if (!transitioning && !(vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff)) {
      void sidebar.release('diff');
    }
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    const uri = input instanceof vscode.TabInputTextDiff ? input.modified : input?.uri;
    if (uri && workingUri(uri)?.toString() !== comparison?.working.toString()) {
      comparison = undefined;
    }
  }

  async function toggle() {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    try {
      if (await blame.toggleDiff(editor)) return;
    } catch (error) {
      vscode.window.showErrorMessage(`Cannot open blame diff: ${error.message}`);
      return;
    }
    resetOnFileChange();

    const selection = editor.selection;
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    const options = { viewColumn: editor.viewColumn, preview: true };

    if (input instanceof vscode.TabInputTextDiff) {
      const working = workingUri(input.modified);
      if (!working) return;
      const next = { original: input.original, working };
      if (input.modified.scheme === 'git') {
        // Keep the left-hand revision and compare it with the editable working file.
        await vscode.commands.executeCommand('vscode.diff', next.original, working,
          undefined, options);
      } else {
        await vscode.window.showTextDocument(working, options);
      }
      comparison = next;
    } else if (editor.document.uri.scheme === 'git') {
      const original = editor.document.uri;
      const working = workingUri(original);
      if (!working) return;
      await vscode.commands.executeCommand('vscode.diff', original, working, undefined, options);
      comparison = { original, working };
    } else if (comparison && editor.document.uri.toString() === comparison.working.toString()) {
      await vscode.commands.executeCommand('vscode.diff', comparison.original, comparison.working,
        undefined, options);
    } else {
      await vscode.commands.executeCommand('git.openChange', editor.document.uri);
    }

    const target = vscode.window.activeTextEditor;
    if (target) {
      target.selection = selection;
      target.revealRange(selection, vscode.TextEditorRevealType.InCenter);
    }
  }

  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(resetOnFileChange),
    vscode.window.tabGroups.onDidChangeTabs(resetOnFileChange),
    vscode.window.tabGroups.onDidChangeTabGroups(resetOnFileChange),
    vscode.commands.registerCommand('diffAtCursor.toggle', () => queueToggle(false)),
    vscode.commands.registerCommand('diffAtCursor.toggleWithSidebar', () => queueToggle(true))
  );
  function queueToggle(sidebarVisible) {
    const result = pending.then(async () => {
      transitioning = true;
      const release = sidebar.enabled() ? await snapshots.freeze() : async () => {};
      try {
        const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        // A diff opened from Source Control has not hidden the sidebar. Leaving
        // that diff must preserve its layout without hiding and reopening it.
        const layout = !(input instanceof vscode.TabInputTextDiff)
          ? sidebar.acquire('diff', sidebarVisible) : Promise.resolve();
        await Promise.all([layout, toggle()]);
      } finally {
        try {
          transitioning = false;
          if (!(vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff)) {
            await sidebar.release('diff');
          }
          await blame.settled();
        } finally {
          await release();
        }
      }
    });
    pending = result.catch(() => {});
    return result;
  }
  return { settled: () => Promise.all([pending, blame.settled()]) };
};
