const vscode = require('vscode');
const { diffText, parseHunks, lines, indexState, characterChanges, equivalentRange } = require('../git/patches');
const { stageRanges } = require('./staging');

function offsets(text) {
  const result = [0];
  for (const line of lines(text)) result.push(result.at(-1) + line.length);
  return result;
}

// The upper edge of a deletion gap, clamped to an existing line.
function anchor(hunk, lineCount) {
  return Math.min(Math.max(0, hunk.newStart - 1), lineCount - 1);
}

function selectedHunks(hunks, selections, lineCount) {
  const hasSelection = selections.some((selection) => !selection.isEmpty);
  if (!hasSelection) {
    const line = selections[0].active.line;
    // Prefer a change on this line before considering either neighbouring gap.
    const hunk = hunks.find((hunk) => hunk.newCount &&
      hunk.newStart <= line && line < hunk.newStart + hunk.newCount) ??
      hunks.find((hunk) => !hunk.newCount &&
        (line === anchor(hunk, lineCount) || line === hunk.newStart));
    return hunk ? [hunk] : [];
  }

  const result = [];
  for (const hunk of hunks) {
    // Union selected lines before clipping so overlapping selections cannot
    // produce duplicate edits. Like Stage Selected Ranges, include the end line.
    const selected = new Set();
    for (const selection of selections) {
      if (!hunk.newCount) {
        const line = anchor(hunk, lineCount);
        if (selection.start.line <= line && line <= selection.end.line) selected.add(line);
      } else {
        const start = Math.max(hunk.newStart, selection.start.line);
        const end = Math.min(hunk.newStart + hunk.newCount - 1, selection.end.line);
        for (let line = start; line <= end; line++) selected.add(line);
      }
    }
    if (!hunk.newCount) {
      if (selected.size) result.push(hunk);
      continue;
    }
    const ordered = [...selected].sort((a, b) => a - b);
    for (let i = 0; i < ordered.length;) {
      const start = ordered[i++];
      let end = start + 1;
      while (ordered[i] === end) { end++; i++; }
      const equal = hunk.oldCount === hunk.newCount;
      result.push({
        oldStart: equal ? hunk.oldStart + start - hunk.newStart : hunk.oldStart,
        oldCount: equal ? end - start : hunk.oldCount,
        newStart: start,
        newCount: end - start,
      });
      // Unequal replacements cannot safely be split across disjoint selections.
      if (!equal && hunk.oldCount) {
        result[result.length - 1] = hunk;
        break;
      }
    }
  }
  return result;
}

exports.selectedHunks = selectedHunks;

async function changedRanges(original, working, hunks, selections, gitPath) {
  const oldOffsets = offsets(original);
  const newOffsets = offsets(working);
  const ranges = [];
  const overlaps = (selection, change) => change.start === change.end
    ? selection.start <= change.start && change.start <= selection.end
    : selection.start < change.end && change.start < selection.end;

  for (const hunk of hunks) {
    const before = original.slice(oldOffsets[hunk.oldStart], oldOffsets[hunk.oldStart + hunk.oldCount]);
    const start = newOffsets[hunk.newStart];
    const after = working.slice(start, newOffsets[hunk.newStart + hunk.newCount]);
    const changes = await characterChanges(before, after, gitPath);
    for (const [position, change] of changes.entries()) {
      const selected = { start: start + change.newStart, end: start + change.newStart + change.newCount };
      const equivalent = equivalentRange(before, after, changes, position);
      equivalent.start += start;
      equivalent.end += start;
      if (selections && !selections.some((selection) => overlaps(selection, selected) || overlaps(selection, equivalent))) continue;
      ranges.push({
        ...selected,
        originalText: before.slice(change.oldStart, change.oldStart + change.oldCount),
      });
    }
  }
  return ranges;
}

exports.changedRanges = changedRanges;

function displayedHunks(editor, original, working, originalUri) {
  const information = editor.diffInformation?.find((info) => {
    if (info.isStale || info.documentVersion !== editor.document.version) return false;
    if (originalUri) return info.original?.toString() === originalUri.toString();
    if (info.original?.scheme !== 'git') return false;
    try {
      const data = JSON.parse(info.original.query);
      return data.path === editor.document.uri.fsPath && ['~', ''].includes(data.ref);
    } catch { return false; }
  });
  if (!information) return;
  const hunks = information.changes.map(({ original: old, modified }) => ({
    oldStart: old.startLineNumber - 1,
    oldCount: old.endLineNumberExclusive - old.startLineNumber,
    newStart: modified.startLineNumber - 1,
    newCount: modified.endLineNumberExclusive - modified.startLineNumber,
  }));
  // A current editor version does not guarantee the index has refreshed. Only
  // trust displayed boundaries when they reproduce the actual working contents.
  const before = lines(original);
  const after = lines(working);
  const result = [...before];
  for (const hunk of [...hunks].reverse()) {
    result.splice(hunk.oldStart, hunk.oldCount, ...after.slice(hunk.newStart, hunk.newStart + hunk.newCount));
  }
  if (result.join('') === working) return hunks;
}

exports.displayedHunks = displayedHunks;

exports.register = (context) => {
  let busy = false;
  async function run(action) {
    if (busy) return;
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== 'file') return;
    busy = true;
    try {
      const document = editor.document;
      const selections = editor.selections;
      const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      const comparison = input instanceof vscode.TabInputTextDiff &&
        input.modified.toString() === document.uri.toString() ? input : undefined;
      if (!comparison && action === 'stage' && selections.some((selection) => !selection.isEmpty)) {
        await vscode.commands.executeCommand('git.stageSelectedRanges');
        return;
      }

      const version = document.version;
      const working = document.getText();
      const git = vscode.extensions.getExtension('vscode.git');
      if (git && !git.isActive) await git.activate();
      const gitPath = git?.exports?.getAPI(1).git.path;
      const originalUri = comparison?.original;
      const originalDocument = originalUri && await vscode.workspace.openTextDocument(originalUri);
      const originalVersion = originalDocument?.version;
      const state = !comparison && await indexState(document.uri, gitPath);
      if (!comparison && !state) {
        throw new Error('This file requires an ordinary tracked UTF-8 index entry without Git content filters. Use Source Control for this file.');
      }
      const original = originalDocument ? originalDocument.getText() : state.index;
      const hunks = displayedHunks(editor, original, working, originalUri) ??
        parseHunks(await diffText(original, working, 0, gitPath));
      const chosen = selectedHunks(hunks, selections, document.lineCount);
      const unchanged = () => document.version === version &&
        originalDocument?.version === originalVersion &&
        vscode.window.activeTextEditor === editor &&
        editor.selections.length === selections.length &&
        editor.selections.every((selection, i) => selection.isEqual(selections[i])) &&
        vscode.window.tabGroups.activeTabGroup.activeTab?.input === input;
      if (!unchanged() || !chosen.length) return;

      // Refine the displayed change before applying it to the index. Whole-line
      // ranges would also overwrite unrelated staged changes on the same line.
      const ranges = await changedRanges(original, working, chosen,
        comparison && selections.some((selection) => !selection.isEmpty)
          ? selections.map((selection) => ({ start: document.offsetAt(selection.start), end: document.offsetAt(selection.end) }))
          : undefined,
        gitPath);
      if (!unchanged() || !ranges.length) return;
      if (action === 'stage') {
        if (originalUri?.scheme === 'git' &&
            JSON.parse(originalUri.query).path !== document.uri.fsPath) {
          throw new Error('Staging a renamed file from this comparison is not supported. Use Source Control to stage it.');
        }
        await stageRanges(document, working, ranges, gitPath, unchanged);
      } else {
        const applied = await editor.edit((edit) => {
          for (const range of ranges) {
            edit.replace(new vscode.Range(
              document.positionAt(range.start), document.positionAt(range.end),
            ), range.originalText);
          }
        });
        if (!applied) throw new Error('The file has changed. Try reverting again.');
      }
    } catch (error) {
      void vscode.window.showErrorMessage(`Cannot ${action} changes: ${error.message}`);
    } finally {
      busy = false;
    }
  }
  for (const action of ['stage', 'revert']) {
    context.subscriptions.push(vscode.commands.registerCommand(`gitTools.${action}`, () => run(action)));
  }
};
