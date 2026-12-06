// Compare paths as a tree: folders before files, then natural name order.
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function comparePaths(a, b) {
  const left = a.split('/');
  const right = b.split('/');

  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] === right[i]) {
      continue;
    }
    const folders = Number(i < right.length - 1) - Number(i < left.length - 1);

    return folders || names.compare(left[i], right[i]) || left[i].localeCompare(right[i]);
  }

  return left.length - right.length;
}

function workingUri(vscode, uri) {
  if (uri?.scheme !== 'git') {
    return uri;
  }

  try {
    const { path } = JSON.parse(uri.query);

    if (typeof path === 'string' && path.startsWith('/')) {
      return vscode.Uri.file(path);
    }
  } catch {
    /* An unfamiliar Git URI cannot identify a working file. */
  }
}

function register(vscode, context) {
  let pending = Promise.resolve();
  let temporary;
  const allTabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs);

  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (
        event.contentChanges.length &&
        temporary?.input?.uri?.toString() === event.document.uri.toString()
      ) {
        temporary = undefined;
      }
    }),
  );

  async function navigate(direction) {
    const extension = vscode.extensions.getExtension('vscode.git');

    if (!extension) {
      return;
    }
    const git = (await extension.activate()).getAPI(1);

    if (git.state === 'uninitialized') {
      await new Promise((resolve) => {
        const listener = git.onDidChangeState(() => {
          if (git.state !== 'uninitialized') {
            listener.dispose();
            resolve();
          }
        });
      });
    }

    const files = new Map();

    for (const repository of git.repositories) {
      const state = repository.state;

      for (const change of [
        ...state.indexChanges,
        ...state.workingTreeChanges,
        ...state.mergeChanges,
        ...(state.untrackedChanges || []),
      ]) {
        // Git API Status: INDEX_DELETED, DELETED, IGNORED and BOTH_DELETED.
        if ([2, 6, 8, 17].includes(change.status)) {
          continue;
        }
        if (vscode.workspace.getWorkspaceFolder(change.uri)) {
          files.set(change.uri.toString(), change.uri);
        }
      }
    }

    const folders = vscode.workspace.workspaceFolders || [];
    const key = (uri) => {
      const folder = vscode.workspace.getWorkspaceFolder(uri);

      return {
        root: folders.indexOf(folder),
        path: uri.path.slice(folder.uri.path.replace(/\/$/, '').length + 1),
      };
    };
    const compare = (a, b) => {
      const left = key(a);
      const right = key(b);

      return left.root - right.root || comparePaths(left.path, right.path);
    };
    const candidates = [...files.values()].sort(compare);

    if (!candidates.length) {
      return;
    }
    const group = vscode.window.tabGroups.activeTabGroup;
    const input = group.activeTab?.input;
    const current = workingUri(
      vscode,
      input?.modified || input?.uri || vscode.window.activeTextEditor?.document.uri,
    );
    const inWorkspace = current && vscode.workspace.getWorkspaceFolder(current);
    const ordered = direction > 0 ? candidates : [...candidates].reverse();
    const start = inWorkspace
      ? ordered.findIndex((uri) => direction * compare(uri, current) > 0)
      : 0;
    const offset = start < 0 ? 0 : start;

    for (let i = 0; i < ordered.length; i++) {
      const uri = ordered[(offset + i) % ordered.length];
      // A deletion in another change group, a submodule or a stale Git status must not
      // open a missing file or directory. Resolve symbolic links through the provider.
      try {
        const stat = await vscode.workspace.fs.stat(uri);

        if (!(stat.type & vscode.FileType.File)) {
          continue;
        }
      } catch {
        continue;
      }

      const existing = allTabs().find((tab) => tab.input?.uri?.toString() === uri.toString());
      const previous = temporary;
      // Explicitly manage just our own tab. Opening a normal tab preserves pre-existing
      // previews and also works when workbench.editor.enablePreview is disabled.
      await vscode.commands.executeCommand('vscode.open', uri, {
        preserveFocus: true,
        preview: existing ? existing.isPreview : false,
        viewColumn: existing?.group.viewColumn || group.viewColumn,
      });
      const opened = allTabs().find((tab) => tab.input?.uri?.toString() === uri.toString());

      if (!opened) {
        return;
      }
      temporary = existing ? (existing === previous ? previous : undefined) : opened;
      if (
        previous &&
        previous !== opened &&
        allTabs().includes(previous) &&
        !previous.isDirty &&
        !previous.isPinned
      ) {
        await vscode.window.tabGroups.close(previous, true);
      }
      await vscode.commands.executeCommand('revealInExplorer', uri);

      return;
    }
  }

  for (const [name, direction] of [
    ['previousModifiedFile', -1],
    ['nextModifiedFile', 1],
  ]) {
    context.subscriptions.push(
      vscode.commands.registerCommand(`gitTools.${name}`, () => {
        const next = pending.then(() => navigate(direction));

        pending = next.catch(() => {});

        return next;
      }),
    );
  }
}

module.exports = { comparePaths, register };
