// Share sidebar ownership so moving between blame and diff does not reopen it.
exports.create = (vscode) => {
  const owners = new Set();
  let session = false;
  let restore = false;
  let pending = Promise.resolve();

  function enqueue(action) {
    const result = pending.then(action);

    pending = result.catch(() => {});

    return result;
  }

  return {
    enabled: () => vscode.workspace.getConfiguration('gitTools').get('autoHideSidebar', false),
    acquire(owner, wasVisible) {
      if (!this.enabled()) {
        return this.release(owner);
      }
      if (!session) {
        session = true;
        restore = false;
      }
      restore ||= wasVisible;
      owners.add(owner);

      return enqueue(async () => {
        if (owners.size && wasVisible) {
          await vscode.commands.executeCommand('workbench.action.closeSidebar');
        }
      });
    },
    release(owner) {
      owners.delete(owner);
      return enqueue(async () => {
        if (owners.size || !session) {
          return;
        }
        if (restore) {
          await vscode.commands.executeCommand('workbench.action.focusSideBar');
          await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        }
        session = false;
        restore = false;
      });
    },
    settled: () => pending,
    dispose() {
      owners.clear();
      return this.release('');
    },
  };
};
