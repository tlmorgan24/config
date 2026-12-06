exports.create = (vscode, context, { stateFor, refresh, revisionPair }) => {
  const documents = new Map();
  const returns = new Map();
  let serial = 0;
  const key = (document) => document.uri.toString();

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider('blame-revision', {
      provideTextDocumentContent: (uri) => documents.get(uri.toString()) || '',
    }),
  );

  async function toggle(editor) {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    const back = input instanceof vscode.TabInputTextDiff && returns.get(input.modified.toString());

    if (back) {
      // Reopen the retained tab using VS Code's saved view state. Reconstructing the
      // viewport with AtTop reapplies sticky-scroll/cursor padding on every trip.
      await vscode.window.showTextDocument(back.uri, {
        viewColumn: editor.viewColumn,
        preview: false,
      });
      return true;
    }
    const state = stateFor(editor.document);

    if (!state) {
      return false;
    }
    // A write in progress makes this comparison temporarily inapplicable.
    if (state.navigating || state.applying || state.pending) return true;
    if (state.version !== editor.document.version) {
      await refresh(editor.document);
    }
    if (state.version !== editor.document.version) {
      return true;
    }
    const entry = state.lines[editor.selection.active.line];

    if (!entry) {
      return true;
    }
    const backToFile = { uri: editor.document.uri };
    // Keep preview files open so VS Code retains their exact scroll and cursor state.
    await vscode.commands.executeCommand('workbench.action.keepEditor');
    if (/^0+$/.test(entry.commit)) {
      await vscode.commands.executeCommand('git.openChange', editor.document.uri);
      const diff = vscode.window.tabGroups.activeTabGroup.activeTab?.input;

      if (diff instanceof vscode.TabInputTextDiff) {
        returns.set(diff.modified.toString(), backToFile);
      }

      return true;
    }
    const pair = await revisionPair(state.root, entry);
    if (vscode.window.activeTextEditor !== editor) return true;
    const id = ++serial;
    const uri = (side) =>
      vscode.Uri.from({ scheme: 'blame-revision', path: `/${id}/${side}/${entry.filename}` });
    const original = uri('before');
    const modified = uri('after');

    documents.set(original.toString(), pair.before);
    documents.set(modified.toString(), pair.after);
    returns.set(modified.toString(), backToFile);
    await vscode.commands.executeCommand(
      'vscode.diff',
      original,
      modified,
      `${entry.filename} (${entry.commit.slice(0, 8)})`,
      {
        viewColumn: editor.viewColumn,
        preview: true,
        selection: new vscode.Range(entry.originalLine, 0, entry.originalLine, 0),
      },
    );

    return true;
  }

  return {
    toggle,
    close(document) {
      documents.delete(key(document));
      returns.delete(key(document));
    },
    retains(document) {
      return [...returns.values()].some((back) => back.uri.toString() === key(document));
    },
  };
};
