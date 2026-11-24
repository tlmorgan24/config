const vscode = require('vscode');
const { findPairs, enclosing } = require('./pairs');

const same = (x, y) => x.length === y.length && x.every((s, i) => s.isEqual(y[i]));
const history = new WeakMap();

function expand(editor) {
  const doc = editor.document;
  const markupLangs = vscode.workspace.getConfiguration('wrapSelect', doc.uri)
    .get('markupLanguages', []);
  const pairs = findPairs(doc.getText(), doc.languageId, markupLangs.includes(doc.languageId));
  let stack = history.get(editor) || [];
  if (!stack.length || !same(stack[stack.length - 1], editor.selections)) {
    stack = [editor.selections.slice()];
  }
  const next = editor.selections.map(sel => {
    const r = enclosing(pairs, doc.offsetAt(sel.start), doc.offsetAt(sel.end));
    if (!r) return sel;
    const start = doc.positionAt(r[0]);
    const end = doc.positionAt(r[1]);
    return sel.isReversed ? new vscode.Selection(end, start) : new vscode.Selection(start, end);
  });
  if (same(next, editor.selections)) return;
  stack.push(next);
  history.set(editor, stack);
  editor.selections = next;
  editor.revealRange(next[0], vscode.TextEditorRevealType.Default);
}

function shrink(editor) {
  const stack = history.get(editor);
  if (!stack || stack.length < 2 || !same(stack[stack.length - 1], editor.selections)) return;
  stack.pop();
  editor.selections = stack[stack.length - 1];
  editor.revealRange(editor.selections[0], vscode.TextEditorRevealType.Default);
}

function activate(context) {
  context.subscriptions.push(
    vscode.commands.registerTextEditorCommand('wrapSelect.expand', expand),
    vscode.commands.registerTextEditorCommand('wrapSelect.shrink', shrink),
    vscode.window.onDidChangeTextEditorSelection(({ textEditor, selections }) => {
      // Retain the initial cursor so Shrink can restore it, but discard the whole history as soon
      // as a later selection collapses or is moved.
      const stack = history.get(textEditor);
      if (selections.every(s => s.isEmpty) ||
        (stack && !same(stack[stack.length - 1], selections))) {
        history.delete(textEditor);
      }
    }),
  );
}

module.exports = { activate, deactivate() {} };
