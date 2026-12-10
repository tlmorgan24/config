const assert = require('node:assert/strict');
const fs = require('node:fs');
const vscode = require('vscode');
const { execFileSync } = require('node:child_process');

exports.run = async (root, repository) => {
  const cwd = root + '/fixture';
  const git = (args, input) => execFileSync('git', args, { cwd, input, encoding: 'utf8' });
  const cases = [
    { original: '  value=old\n', index: '   value=staged\n', working: '    value=old\n', staged: '    value=staged\n' },
    { original: '    value=old\n', index: '     value=staged\n', working: '  value=old\n', staged: '  value=staged\n' },
    { original: 'value=old  \n', index: 'value=staged   \n', working: 'value=old    \n', staged: 'value=staged    \n' },
    { original: '\tvalue=old\n', index: '\tvalue=staged\n', working: '\t\tvalue=old\n', staged: '\t\tvalue=staged\n' },
    { original: '  value=old\n', index: '   value=staged\n', working: '    value=working\n', staged: '    value=staged\n',
      selection: [0, 2], reverted: '  value=working\n' },
    { original: 'aa value=old\n', index: 'aa value=staged\n', working: 'aaaa value=working\n', staged: 'aaaa value=staged\n',
      selection: [0, 2], reverted: 'aa value=working\n' },
  ];
  const tasks = ['HEAD', 'HEAD^'].flatMap((ref) => ['stage', 'revert'].flatMap((action) =>
    cases.map((fixture) => ({ ...fixture, ref, action }))));
  const files = tasks.map((fixture, i) => {
    const file = `whitespace-${i}.txt`;
    fs.writeFileSync(cwd + '/' + file, fixture.original);
    return file;
  });
  git(['add', '--', ...files]);
  git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--only', '-m', 'Whitespace baseline', '--', ...files]);
  git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '--only', '-m', 'Later revision']);
  await vscode.workspace.getConfiguration('diffEditor').update('ignoreTrimWhitespace', false, true);
  for (const [i, fixture] of tasks.entries()) {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const file = files[i];
    const uri = vscode.Uri.file(cwd + '/' + file);
    fs.writeFileSync(uri.fsPath, fixture.working);
    const blob = git(['hash-object', '-w', '--stdin'], fixture.index).trim();
    git(['update-index', '--cacheinfo', `100644,${blob},${file}`]);
    await repository.status();
    await vscode.commands.executeCommand('vscode.diff', uri.with({
      scheme: 'git', query: JSON.stringify({ path: uri.fsPath, ref: fixture.ref }),
    }), uri);
    await vscode.commands.executeCommand('workbench.action.compareEditor.focusPrimarySide');
    const editor = vscode.window.activeTextEditor;
    const [start, end] = fixture.selection || [0, 0];
    editor.selection = new vscode.Selection(0, start, 0, end);
    await vscode.commands.executeCommand(`gitTools.${fixture.action}`);
    const label = `${fixture.ref} ${fixture.action} whitespace case ${i}`;
    assert.equal(git(['show', ':' + file]), fixture.action === 'stage' ? fixture.staged : fixture.index, label + ': index');
    assert.equal(editor.document.getText(), fixture.action === 'revert'
      ? fixture.reverted || fixture.original : fixture.working, label + ': document');
    assert.equal(fs.readFileSync(uri.fsPath, 'utf8'), fixture.working, label + ': disk');
    if (editor.document.isDirty) await editor.document.save();
  }
  return tasks.length;
};
