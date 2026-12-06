const { COLUMN_WIDTH } = require('./formatting');

exports.create = (vscode, context, sidebar, activeState) => {
  // Reserve actual gutter space so every visual row starts at the code margin.
  const gutter = () => vscode.workspace.getConfiguration('editor');
  const annotationWidth = COLUMN_WIDTH + 1; // Leave one cell between the bar and text.
  const gutterWidth = `${annotationWidth + 2}ch`; // Retain room for native gutter controls.
  const recoveryKey = 'blame.gutterWidth';
  let savedWidth;
  let gutterActive = false;
  let gutterPending = Promise.resolve();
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
      if (enabled) {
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

    gutterPending = operation.catch((error) =>
      vscode.window.showErrorMessage(`Cannot resize blame gutter: ${error.message}`),
    );

    return operation;
  }

  return { setEnabled: setGutter, settled: () => gutterPending, isActive: () => gutterActive };
};
