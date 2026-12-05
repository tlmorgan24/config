const vscode = require("vscode");
const { CursorHistory } = require("./history");

function activate(context) {
  require("./modified-files").register(vscode, context);
  require("./file-history").register(vscode, context);
  const history = new CursorHistory();
  let navigating = false;
  let pending = Promise.resolve();
  const serial = (action) => (...args) => {
    const next = pending.then(() => action(...args));
    pending = next.catch(() => {});
    return next;
  };
  const remember = (editor, kind) => {
    if (!editor || navigating) return;
    history.record({ uri: editor.document.uri, position: editor.selection.active,
      viewColumn: editor.viewColumn }, kind === vscode.TextEditorSelectionChangeKind.Mouse ||
        kind === vscode.TextEditorSelectionChangeKind.Command);
  };
  remember(vscode.window.activeTextEditor);
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => remember(editor)),
    vscode.window.onDidChangeTextEditorSelection((event) => {
      if (event.textEditor === vscode.window.activeTextEditor) remember(event.textEditor, event.kind);
    }),
    vscode.workspace.onDidChangeTextDocument((event) =>
      history.changed(event.document.uri, event.contentChanges)),
  );

  async function navigate(direction, select) {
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
