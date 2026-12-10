const assert = require('node:assert/strict');
const fs = require('node:fs');
const vscode = require('vscode');
const { execFileSync } = require('node:child_process');
const { pause } = require('./signals');

exports.run = async (root, repository) => {
  const cwd = root + '/fixture';
  const git = (args, input) => execFileSync('git', args, { cwd, input, encoding: 'utf8' });
  const original = Array.from({ length: 12 }, (_, i) => `row ${i + 1}\n`).join('');
  const index = original.replace('row 9\n', 'already staged\n');
  const indexBlob = git(['hash-object', '-w', '--stdin'], index).trim();
  const cases = [
    { name: 'insertion at start', text: 'inserted\n' + index, line: 0 },
    { name: 'insertion in middle', text: index.replace('row 3\n', 'inserted\nrow 3\n'), line: 2 },
    { name: 'insertion at end', text: index + 'inserted\n', line: 12 },
    { name: 'deletion at start', text: index.replace('row 1\n', ''), line: 0 },
    { name: 'deletion in middle', text: index.replace('row 3\n', ''), line: 1 },
    { name: 'deletion from below', text: index.replace('row 3\n', ''), line: 2 },
    { name: 'deletion at end', text: index.replace('row 12\n', ''), line: 10 },
    { name: 'deletion from final empty line', text: index.replace('row 12\n', ''), line: 11 },
    { name: 'final newline', text: index.slice(0, -1), line: 11 },
    { name: 'unsaved replacement', text: index.replace('row 3\n', 'unsaved\n'), line: 2, dirty: true },
    { name: 'outside any hunk', text: index.replace('row 3\n', 'changed\n'), line: 5, noop: true },
  ];
  const files = Array.from({ length: cases.length * 4 }, (_, i) => `edges-${i}.txt`);
  for (const file of files) fs.writeFileSync(cwd + '/' + file, original);
  git(['add', '--', ...files]);
  git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--only', '-m', 'Hunk edges', '--', ...files]);
  let count = 0;
  for (const comparison of [false, true]) {
    for (const action of ['stage', 'revert']) {
      for (const fixture of cases) {
        const file = files[count];
        const uri = vscode.Uri.file(cwd + '/' + file);
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        git(['update-index', '--cacheinfo', `100644,${indexBlob},${file}`]);
        fs.writeFileSync(uri.fsPath, fixture.dirty ? index : fixture.text);
        await repository.status();
        const indexUri = uri.with({ scheme: 'git', query: JSON.stringify({ path: uri.fsPath, ref: '~' }) });
        const indexDocument = await vscode.workspace.openTextDocument(indexUri);
        for (let i = 0; i < 100 && indexDocument.getText() !== index; i++) await pause(50);
        assert.equal(indexDocument.getText(), index);
        if (comparison) {
          await vscode.commands.executeCommand('vscode.diff', uri.with({
            scheme: 'git', query: JSON.stringify({ path: uri.fsPath, ref: 'HEAD' }),
          }), uri);
          await vscode.commands.executeCommand('workbench.action.compareEditor.focusPrimarySide');
        } else {
          await vscode.window.showTextDocument(uri);
        }
        const editor = vscode.window.activeTextEditor;
        const document = editor.document;
        if (fixture.dirty) {
          await editor.edit((edit) => edit.replace(
            new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), fixture.text,
          ));
        }
        editor.selection = new vscode.Selection(fixture.line, 0, fixture.line, 0);
        await pause(150);
        const label = `${comparison ? 'diff' : 'normal'} ${action}: ${fixture.name}`;
        await vscode.commands.executeCommand(`gitTools.${action}`);
        const expectedIndex = action === 'stage' && !fixture.noop ? fixture.text : index;
        const expectedText = action === 'revert' && !fixture.noop ? index : fixture.text;
        assert.equal(git(['show', ':' + file]), expectedIndex, label + ': index');
        assert.equal(document.getText(), expectedText, label + ': document');
        if (comparison || action === 'stage' || fixture.noop) {
          assert.equal(fs.readFileSync(uri.fsPath, 'utf8'), fixture.dirty ? index : fixture.text, label + ': disk');
        }
        if (action === 'revert' && comparison && !fixture.noop) {
          await vscode.commands.executeCommand('undo');
          assert.equal(document.getText(), fixture.text, label + ': undo');
        }
        if (document.isDirty) await document.save();
        count++;
      }
    }
  }
  return count + await require('./whitespace-checks').run(root, repository);
};
