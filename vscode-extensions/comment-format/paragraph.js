const vscode = require("vscode");

// Use scanner-confirmed comments, so strings containing comment markers remain ordinary code.
// A closing delimiter on its own is covered by a comment range but has no editable body line.
function paragraphs(document, analysis) {
  const covered = new Set();
  for (const range of analysis?.ranges || []) {
    for (let line = range.start.line; line <= range.end.line; line++) covered.add(line);
  }
  const result = [];
  let previous;
  for (let line = 0; line < document.lineCount; line++) {
    const text = document.lineAt(line).text;
    const comment = analysis?.lines[line];
    let start = text.search(/\S/);
    const end = comment?.contentEnd ?? text.length;
    if (comment) {
      start = comment.indentation.length + comment.prefix.length + comment.separator.length;
      // Match Smart Home's treatment of repeated documentation markers, such as /// and ###.
      if (comment.prefix && [...comment.prefix].every((c) => c === comment.prefix[0])) {
        while (text[start] === comment.prefix[0]) start++;
      }
      while (start < end && /\s/.test(text[start])) start++;
    }
    if (start < 0 || start >= end || (!comment && covered.has(line))) {
      previous = undefined;
      continue;
    }
    const kind = comment ? `comment:${comment.region}` : "code";
    if (previous?.kind === kind) {
      previous.end = new vscode.Position(line, end);
    } else {
      previous = { kind, start: new vscode.Position(line, start),
        end: new vscode.Position(line, end) };
      result.push(previous);
    }
  }
  return result;
}

function destination(document, items, position, direction) {
  if (direction < 0) {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].start.isBefore(position)) return items[i].start;
    }
    return new vscode.Position(0, 0);
  }
  for (const item of items) {
    if (item.end.isAfter(position)) return item.end;
  }
  const last = document.lineCount - 1;
  return new vscode.Position(last, document.lineAt(last).text.length);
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
