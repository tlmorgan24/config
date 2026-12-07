const vscode = require('vscode');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createSignals, pause } = require('./support/signals');
const cases = require('./support/staging-cases');

exports.run = async () => {
  const root = process.env.STAGING_CHECK_DIR;
  const signals = createSignals(root);
  const runtime = await vscode.extensions.getExtension('tlmorgan24.blame-layout-check').activate();
  const context = {
    globalState: runtime.globalState,
    globalStorageUri: runtime.globalStorageUri,
    subscriptions: [],
  };
  const git = (args) => execFileSync('git', args, { cwd: root + '/fixture', encoding: 'utf8' });
  const uri = vscode.Uri.file(root + '/fixture/staging.txt');
  const original = Array.from({ length: 32 }, (_, i) => `line ${i + 1}\n`).join('');
  fs.writeFileSync(uri.fsPath, original);
  git(['add', '.']);
  git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'Staging baseline']);
  const historical = git(['rev-parse', 'HEAD']).trim();
  const head = original.replace('line 30\n', 'committed\n')
    .replace('line 10\nline 11\n', 'line 10 committed\nline 11 committed\n');
  fs.writeFileSync(uri.fsPath, head);
  git(['add', '.']);
  git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'Later change']);
  const latest = git(['rev-parse', 'HEAD']).trim();
  const index = head.replace('line 25\n', 'already staged\n')
    .replace('line 10 committed\nline 11 committed\n', 'line 10 staged\nline 11 staged\n');
  fs.writeFileSync(uri.fsPath, index);
  git(['add', 'staging.txt']);
  const working = index.replace('line 10 staged\nline 11 staged\n', 'line 10 edited\nline 11 edited\n');
  fs.writeFileSync(uri.fsPath, working);
  const nativeGit = await vscode.extensions.getExtension('vscode.git').activate();
  const repository = await nativeGit.getAPI(1).openRepository(vscode.Uri.file(root + '/fixture'));
  const controller = require('../../src/extension').activate(context);
  const revision = (ref) => uri.with({
    scheme: 'git', path: uri.path + '.git', query: JSON.stringify({ path: uri.fsPath, ref }),
  });

  try {
    await vscode.workspace.getConfiguration('diffEditor').update('useInlineViewWhenSpaceIsLimited', false, true);
    const results = [];
    for (const { baseline, inline, action, selection, name } of cases) {
      await vscode.workspace.getConfiguration('diffEditor').update('renderSideBySide', !inline, true);
      const document = await vscode.workspace.openTextDocument(uri);
      const reset = new vscode.WorkspaceEdit();
      reset.replace(uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), working);
      assert.ok(await vscode.workspace.applyEdit(reset));
      assert.ok(await document.save());
      // Reset only the fixture's index; retain a separate previously staged edit.
      const indexBlob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
        cwd: root + '/fixture', encoding: 'utf8', input: index,
      }).trim();
      git(['update-index', '--cacheinfo', `100644,${indexBlob},staging.txt`]);
      await repository.status();
      const refs = {
        index: '~', 'empty-index': '', head: 'HEAD', 'latest-commit': latest,
        'historical-commit': historical, 'historical-ref': 'HEAD^',
      };
      if (baseline === 'index') {
        await vscode.window.showTextDocument(uri);
        await vscode.commands.executeCommand('gitTools.toggleDiff');
        await controller.settled();
      } else if (baseline === 'historical-commit') {
        await vscode.commands.executeCommand('vscode.diff', revision(historical), revision('HEAD'));
        await vscode.commands.executeCommand('gitTools.toggleDiff');
        await controller.settled();
      } else {
        await vscode.commands.executeCommand('vscode.diff', revision(refs[baseline]), uri);
      }
      const input = vscode.window.tabGroups.activeTabGroup.activeTab.input;
      assert.equal(input.modified.toString(), uri.toString());
      assert.equal(JSON.parse(input.original.query).ref, refs[baseline]);
      await vscode.commands.executeCommand('workbench.action.compareEditor.focusPrimarySide');
      for (let i = 0; i < 100 && vscode.window.activeTextEditor?.document.uri.toString() !== uri.toString(); i++) await pause(20);
      const editor = vscode.window.activeTextEditor;
      assert.equal(editor.document.uri.toString(), uri.toString());
      // Historical reverts must restore the displayed old revision, even when
      // that undoes a change already present in HEAD. Other cases target an edit.
      const historicalRevert = baseline.startsWith('historical-') && action === 'Revert';
      const targetLine = historicalRevert ? 29 : 9;
      const targetText = historicalRevert ? 'committed' : 'line 10 edited';
      editor.selection = selection
        ? new vscode.Selection(targetLine, 0, targetLine, targetText.length)
        : new vscode.Selection(targetLine, 0, targetLine, 0);
      editor.revealRange(editor.selection, vscode.TextEditorRevealType.InCenter);
      await pause(500);
      signals.send(name + '-ready');
      await signals.wait(name + '-clicked', 15000);
      const staged = selection
        ? index.replace('line 10 staged\n', 'line 10 edited\n')
        : index.replace('line 10 staged\nline 11 staged\n', 'line 10 edited\nline 11 edited\n');
      const leftVersion = ['index', 'empty-index'].includes(baseline) ? 'staged' : 'committed';
      const reverted = historicalRevert
        ? working.replace('committed\n', 'line 30\n')
        : selection
          ? working.replace('line 10 edited\n', `line 10 ${leftVersion}\n`)
          : working.replace('line 10 edited\nline 11 edited\n', `line 10 ${leftVersion}\nline 11 ${leftVersion}\n`);
      const expectedIndex = action === 'Stage' ? staged : index;
      const expectedDocument = action === 'Revert' ? reverted : working;
      for (let i = 0; i < 100; i++) {
        if (git(['show', ':staging.txt']) === expectedIndex && document.getText() === expectedDocument) break;
        await pause(50);
      }
      assert.equal(git(['show', ':staging.txt']), expectedIndex, name + ': index contents');
      assert.equal(document.getText(), expectedDocument, name + ': editor contents');
      assert.equal(fs.readFileSync(uri.fsPath, 'utf8'), working, name + ': disk contents');
      results.push({ name, passed: true });
      fs.writeFileSync(root + '/results.json', JSON.stringify(results, null, 2));
      // Revert is a native, undoable editor edit. Save before closing the fixture.
      if (document.isDirty) assert.ok(await document.save());
      signals.send(name + '-passed');
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    }
    fs.writeFileSync(root + '/passed', `${cases.length} real block and selection clicks passed across index, HEAD and historical comparisons, in split and inline views.`);
  } finally {
    await require('../../src/extension').deactivate();
    context.subscriptions.forEach((item) => item.dispose());
  }
};
