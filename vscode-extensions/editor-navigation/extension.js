const vscode = require("vscode");
const { CursorHistory } = require("./history");

function activate(context) {
  const history = new CursorHistory();
  let navigating = false;
  let activatedEditor;
  let activationTimer;
  let newlyActivatedEditor;
  let pending = Promise.resolve();
  const serial = (action) => (...args) => {
    const next = pending.then(() => action(...args));
    pending = next.catch(() => {});
    return next;
  };
  const remember = (editor, kind) => {
    if (!editor || navigating || editor === activatedEditor) return;
    history.record({ uri: editor.document.uri, position: editor.selection.active,
      viewColumn: editor.viewColumn }, kind === vscode.TextEditorSelectionChangeKind.Mouse ||
        kind === vscode.TextEditorSelectionChangeKind.Command);
  };
  const flushActivation = () => {
    clearTimeout(activationTimer);
    const editor = activatedEditor;
    activatedEditor = undefined;
    remember(editor);
  };
  remember(vscode.window.activeTextEditor);
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      flushActivation();
      newlyActivatedEditor = navigating ? undefined : editor;
      if (!editor || navigating) return;
      // Focusing an editor by clicking first activates it at its old cursor position, then
      // moves the selection. Record the final position once both events have been handled.
      activatedEditor = editor;
      activationTimer = setTimeout(flushActivation, 0);
    }),
    { dispose: () => clearTimeout(activationTimer) },
    vscode.window.onDidChangeTextEditorSelection((event) => {
      if (event.textEditor !== vscode.window.activeTextEditor) return;
      if (event.textEditor === newlyActivatedEditor) {
        newlyActivatedEditor = undefined;
        if (event.kind === vscode.TextEditorSelectionChangeKind.Mouse) {
          if (activatedEditor === event.textEditor) {
            flushActivation();
          } else if (history.index >= 0 && history.entries[history.index].uri.toString() ===
              event.textEditor.document.uri.toString()) {
            history.entries[history.index] = { uri: event.textEditor.document.uri,
              position: event.textEditor.selection.active, viewColumn: event.textEditor.viewColumn };
          }
          return;
        }
      }
      remember(event.textEditor, event.kind);
    }),
    vscode.workspace.onDidChangeTextDocument((event) =>
      history.changed(event.document.uri, event.contentChanges)),
  );

  async function navigate(direction, select) {
    flushActivation();
    newlyActivatedEditor = undefined;
    const origin = vscode.window.activeTextEditor;
    remember(origin);
    const target = history.target(direction);
    if (!target) return;
    const anchor = origin?.selection.anchor;
    navigating = true;
    try {
      const editor = origin?.document.uri.toString() === target.uri.toString() ? origin
        : await vscode.window.showTextDocument(target.uri, { viewColumn: target.viewColumn });
      const position = editor.document.validatePosition(
        new vscode.Position(target.position.line, target.position.character));
      const sameDocument = origin?.document.uri.toString() === editor.document.uri.toString();
      editor.selection = new vscode.Selection(select && sameDocument ? anchor : position, position);
      editor.revealRange(new vscode.Range(position, position));
      history.index += direction;
    } finally {
      navigating = false;
    }
  }

  for (const [name, direction, select] of [
    ["back", -1, false], ["forward", 1, false],
    ["backSelect", -1, true], ["forwardSelect", 1, true],
  ]) {
    context.subscriptions.push(vscode.commands.registerCommand(`editorNavigation.${name}`,
      serial(() => navigate(direction, select))));
  }

  // The keybinding supplies the command for the focused editor's context. This also works in
  // arbitrary comparisons, rather than guessing a Git revision from the current file's URI.
  const changeCommands = new Set([
    "workbench.action.editor.previousChange", "workbench.action.editor.nextChange",
    "workbench.action.compareEditor.previousChange", "workbench.action.compareEditor.nextChange",
  ]);
  for (const [name, select] of [["change", false], ["changeSelect", true]]) {
    context.subscriptions.push(vscode.commands.registerCommand(`editorNavigation.${name}`,
      serial(async ({ command } = {}) => {
        const origin = vscode.window.activeTextEditor;
        if (!origin || !changeCommands.has(command)) return;
        flushActivation();
        const anchor = origin.selection.anchor;
        const tab = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        const originalSide = command.startsWith("workbench.action.compareEditor.") &&
          tab instanceof vscode.TabInputTextDiff &&
          origin.document.uri.toString() === tab.original.toString();
        remember(origin);
        navigating = true;
        try {
          // VS Code's comparison commands always navigate the modified pane. Map from/to the
          // original pane when it has focus, keeping navigation and selection on the chosen side.
          if (originalSide) {
            const position = origin.selection.active;
            origin.selection = new vscode.Selection(position, position);
            await vscode.commands.executeCommand("diffEditor.switchSide");
          }
          try {
            await vscode.commands.executeCommand(command);
          } finally {
            if (originalSide) await vscode.commands.executeCommand("diffEditor.switchSide");
          }
          const editor = vscode.window.activeTextEditor;
          if (!editor || editor.document.uri.toString() !== origin.document.uri.toString()) return;
          const position = editor.selection.active;
          editor.selection = new vscode.Selection(select ? anchor : position, position);
          editor.revealRange(new vscode.Range(position, position));
        } finally {
          navigating = false;
          remember(vscode.window.activeTextEditor, vscode.TextEditorSelectionChangeKind.Command);
        }
      })));
  }
}

module.exports = { activate };
