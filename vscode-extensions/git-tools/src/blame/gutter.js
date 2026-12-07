const { COLUMN_WIDTH } = require('./formatting');

exports.create = (vscode, context, sidebar, activeState, snapshots) => {
  // Prefer native editor options. Keep the global setting as a fallback when
  // the local renderer connection is unavailable.
  const gutter = () => vscode.workspace.getConfiguration('editor');
  const annotationWidth = COLUMN_WIDTH + 1; // Leave one cell between the bar and text.
  const gutterWidth = `${annotationWidth + 2}ch`; // Retain room for native gutter controls.
  const recoveryKey = 'blame.gutterWidth';
  let savedWidth;
  let gutterActive = false;
  let gutterPending = Promise.resolve();
  let native = false;
  const saveRecovery = (value) => context.globalState?.update(recoveryKey, value);
  const interrupted = context.globalState?.get(recoveryKey);

  if (interrupted) {
    gutterPending = gutterPending.then(async () => {
      if (gutter().get('lineDecorationsWidth') === gutterWidth) {
        await gutter().update(
          'lineDecorationsWidth',
          interrupted.value,
          vscode.ConfigurationTarget.Global,
        );
      }
      await saveRecovery(undefined);
    });
  }

  function setGutter(enabled) {
    const operation = gutterPending.then(async () => {
      if (enabled === gutterActive) {
        if (!enabled) {
          await sidebar.release('blame');
        }
        return;
      }
      if (native) {
        await (enabled
          ? sidebar.acquire('blame', !!activeState()?.restoreSidebar)
          : sidebar.release('blame'));
      } else if (enabled) {
        savedWidth = gutter().inspect('lineDecorationsWidth').globalValue;
        await saveRecovery({ value: savedWidth });
        await Promise.all([
          gutter().update('lineDecorationsWidth', gutterWidth, vscode.ConfigurationTarget.Global),
          sidebar.acquire('blame', !!activeState()?.restoreSidebar),
        ]);
      } else {
        await Promise.all([
          gutter().get('lineDecorationsWidth') === gutterWidth
            ? gutter().update('lineDecorationsWidth', savedWidth, vscode.ConfigurationTarget.Global)
            : undefined,
          sidebar.release('blame'),
        ]);
        await saveRecovery(undefined);
      }
      gutterActive = enabled;
    });

    gutterPending = operation.catch((error) => {
      console.error('Cannot resize blame gutter:', error);
    });

    return operation;
  }

  return {
    async prepare(documents) {
      await gutterPending;
      if (!documents.length && !native) return;
      if (snapshots?.setBlameDocuments) {
        native = await snapshots.setBlameDocuments(
          documents.map((document) => ({ ...document, width: gutterWidth })),
        );
      }
    },
    isPerEditor: () => native,
    setEnabled: setGutter,
    settled: () => gutterPending,
    isActive: () => gutterActive,
  };
};
