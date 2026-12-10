const vscode = require("vscode");
const path = require("node:path");

function prepareCommand(selection, file) {
  // Terminal control characters must never become input from a filename.
  if (/[\x00-\x1f\x7f-\x9f]/u.test(file)) {
    throw new Error("Cannot prepare a terminal command for a filename containing control characters.");
  }
  let prefix = "p -i '";
  let suffix = "'";
  if (!selection.isEmpty) {
    const first = selection.start.line + 1;
    // A selection ending at column zero excludes that final line.
    const last = selection.end.line +
      (selection.end.character === 0 && selection.end.line > selection.start.line ? 0 : 1);
    prefix += `if (${first}..${last}) { `;
    suffix = " } else { print }'";
  }
  const quotedFile = "'" + file.replaceAll("'", "'\\''") + "'";
  const text = prefix + suffix + " " + quotedFile;
  // Paste as one unit so Zsh's automatic quote/bracket pairing does not alter the command.
  // Move from the start using only the ASCII prefix, regardless of Unicode in the path.
  return "\x1b[200~" + text + "\x1b[201~\x01" + "\x1b[C".repeat(prefix.length);
}

async function prepare(terminalStates) {
  let editor = vscode.window.activeTextEditor;
  if (!editor) return;
  if (editor.document.isUntitled) {
    await vscode.commands.executeCommand("workbench.action.files.save", editor.document.uri);
    editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.isUntitled) return;
  } else if (editor.document.isDirty && !await editor.document.save()) {
    return;
  }
  if (editor.document.uri.scheme !== "file") {
    throw new Error("Save the document to a local file before preparing a Perl edit.");
  }
  const file = editor.document.uri.fsPath;
  const text = prepareCommand(editor.selection, file);
  const active = vscode.window.activeTerminal;
  const terminal = (active?.shellIntegration && terminalStates.get(active) === "idle" && active) ||
    vscode.window.createTerminal({ name: "Perl edit", cwd: path.dirname(file) });
  terminal.show(false);
  terminal.sendText(text, false);
}

function activate(context) {
  const terminalStates = new WeakMap();
  context.subscriptions.push(
    vscode.window.onDidOpenTerminal((terminal) => terminalStates.set(terminal, "idle")),
    vscode.window.onDidStartTerminalShellExecution(({ terminal }) => terminalStates.set(terminal, "busy")),
    vscode.window.onDidEndTerminalShellExecution(({ terminal }) => terminalStates.set(terminal, "idle")),
  );
  // An existing terminal's current execution is not exposed by VS Code. Until an execution
  // ends, leave its state unknown rather than assuming it is sitting at a prompt.
  context.subscriptions.push(vscode.commands.registerCommand("perlEdit.prepare", async () => {
    try {
      await prepare(terminalStates);
    } catch (error) {
      await vscode.window.showErrorMessage(`Perl edit: ${error.message}`);
    }
  }));
}

module.exports = { activate, prepareCommand };
