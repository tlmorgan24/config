exports.create = (vscode, context, { stateFor, refresh, revisionPair }) => {
  const documents = new Map();
  const sources = new Map();
  const recent = new Map();
  const returns = new Map();
  let opening;
  let serial = 0;
  const key = (document) => document.uri.toString();

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider('blame-revision', {
      provideTextDocumentContent: (uri) =>
        documents.get(uri.toString()) ?? recent.get(uri.toString())?.content ?? '',
    }),
  );

  function returnFor(tab) {
    const input = tab?.input;
    if (!(input instanceof vscode.TabInputTextDiff)) return;
    return [returns.get(tab), opening].find((back) =>
      back &&
      input.modified.toString() === back.modified &&
      (!back.original || input.original.toString() === back.original) &&
      stateFor({ uri: back.uri }),
    );
  }

  async function open(back, command, ...args) {
    opening = back;
    try {
      await vscode.commands.executeCommand(command, ...args);
      const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
      if (returnFor(tab) === back) {
        back.original = tab.input.original.toString();
        returns.set(tab, back);
      }
    } finally {
      opening = undefined;
    }
  }

  async function toggle(editor) {
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    const input = tab?.input;
    const back = returnFor(tab);

    if (back) {
      // Reopen the retained tab using VS Code's saved view state. Reconstructing the
      // viewport with AtTop reapplies sticky-scroll/cursor padding on every trip.
      await vscode.window.showTextDocument(back.uri, {
        viewColumn: editor.viewColumn,
        preview: false,
      });
      returns.delete(tab);
      return true;
    }
    // Only a diff opened by this toggle may return to blame.
    if (input instanceof vscode.TabInputTextDiff) return false;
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
    const backToFile = { uri: editor.document.uri, modified: key(editor.document) };
    // Keep preview files open so VS Code retains their exact scroll and cursor state.
    await vscode.commands.executeCommand('workbench.action.keepEditor');
    if (/^0+$/.test(entry.commit)) {
      await open(backToFile, 'git.openChange', editor.document.uri);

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
    sources.set(original.toString(), editor.document.uri);
    sources.set(modified.toString(), editor.document.uri);
    Object.assign(backToFile, { original: original.toString(), modified: modified.toString() });
    await open(
      backToFile,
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
    workingUri: (uri) => sources.get(uri.toString()) || recent.get(uri.toString())?.source,
    owns: (tab) => !!returnFor(tab),
    syncTabs(tabs) {
      for (const tab of returns.keys()) {
        if (!tabs.includes(tab)) returns.delete(tab);
      }
    },
    forget(document) {
      for (const [tab, back] of returns) {
        if (back.uri.toString() === key(document)) returns.delete(tab);
      }
    },
    close(document) {
      const uri = key(document);
      if (documents.has(uri)) {
        // The ordinary diff toggle may reopen the comparison after its preview
        // tab closes. Retain a bounded set of those virtual revision contents.
        recent.set(uri, { content: documents.get(uri), source: sources.get(uri) });
        documents.delete(uri);
        sources.delete(uri);
        while (recent.size > 16) recent.delete(recent.keys().next().value);
      }
      for (const [tab, back] of returns) {
        if ([back.original, back.modified].includes(key(document))) returns.delete(tab);
      }
    },
    retains(document) {
      return [...returns.values()].some((back) => back.uri.toString() === key(document));
    },
  };
};
