const vscode = require("vscode");

// copy.sh includes the shared module in the VSIX; tests use the canonical source.
const fs = require('node:fs');
const core = require(fs.existsSync(`${__dirname}/shared/paragraph.js`)
  ? './shared/paragraph' : '../../.local/share/text-editing/paragraph');

function paragraphs(document, analysis) {
  return core.paragraphs(document.getText(), analysis).map(item => ({
    ...item, start: document.positionAt(item.start), end: document.positionAt(item.end),
  }));
}

function destination(document, items, position, direction) {
  const text = document.getText();
  return document.positionAt(core.destination(text, items.map(item => ({
    start: document.offsetAt(item.start), end: document.offsetAt(item.end),
  })), document.offsetAt(position), direction));
}

function activate(context, analyze) {
  let pending = Promise.resolve();
  for (const [name, direction, select] of [
    ["up", -1, false], ["down", 1, false],
    ["upSelect", -1, true], ["downSelect", 1, true],
  ]) {
    context.subscriptions.push(vscode.commands.registerCommand(`commentFormat.paragraph.${name}`,
      () => {
        const editor = vscode.window.activeTextEditor;
        const next = pending.then(async () => {
          if (!editor || vscode.window.activeTextEditor !== editor) return;
          const { document } = editor;
          const version = document.version;
          const selections = editor.selections;
          const analysis = await analyze(document, editor.options);
          // Discard a stale analysis if typing, mouse movement, or another command intervened.
          if (vscode.window.activeTextEditor !== editor || document.version !== version ||
            editor.selections.length !== selections.length ||
            !editor.selections.every((s, i) => s.isEqual(selections[i]))) return;
          const items = paragraphs(document, analysis);
          editor.selections = selections.map((selection) => {
            const target = destination(document, items, selection.active, direction);
            return new vscode.Selection(select ? selection.anchor : target, target);
          });
          editor.revealRange(new vscode.Range(editor.selection.active, editor.selection.active));
        });
        pending = next.catch(() => {});
        return next;
      }));
  }
}

module.exports = { activate, paragraphs, destination };
