const vscode = require('vscode');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createSignals } = require('./support/signals');
const root = process.env.DIFF_SCROLL_CHECK_DIR;
const signals = createSignals(root);
const pause = () => new Promise((resolve) => setTimeout(resolve, 350));

exports.run = async () => {
  const results = [];
  const runtime = await vscode.extensions.getExtension('tlmorgan24.blame-layout-check').activate();
  const context = {
    globalState: runtime.globalState,
    globalStorageUri: runtime.globalStorageUri,
    subscriptions: [],
  };
  const git = (args) => execFileSync('git', args, { cwd: root + '/fixture', stdio: 'ignore' });
  const commit = () => {
    git(['add', '.']);
    git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'Scroll check']);
  };
  const uri = vscode.Uri.file(root + '/fixture/scroll.js');
  const lines = Array.from({ length: 1600 }, (_, i) => `const line${i} = ${i};`);
  fs.writeFileSync(uri.fsPath, lines.join('\n'));
  commit();
  lines[20] = 'const committed = true;';
  lines[1200] = 'const anotherCommit = true;';
  fs.writeFileSync(uri.fsPath, lines.join('\n'));
  fs.appendFileSync(root + '/fixture/file.js', '// A second file in the commit.\n');
  commit();
  lines.splice(500, 0, ...Array.from({ length: 100 }, (_, i) => `const inserted${i} = ${i};`));
  fs.writeFileSync(uri.fsPath, lines.join('\n'));
  const revision = (ref) => uri.with({
    scheme: 'git', path: uri.path + '.git', query: JSON.stringify({ path: uri.fsPath, ref }),
  });
  const nativeGit = await vscode.extensions.getExtension('vscode.git').activate();
  await nativeGit.getAPI(1).openRepository(vscode.Uri.file(root + '/fixture'));
  const controller = require('../../src/extension').activate(context);
  await vscode.workspace.getConfiguration('editor').update('smoothScrolling', true, true);
  await vscode.workspace.getConfiguration('diffEditor').update('hideUnchangedRegions.enabled', true, true);

  try {
    await vscode.workspace.getConfiguration('diffEditor').update('useInlineViewWhenSpaceIsLimited', false, true);
    const hash = (ref) => execFileSync('git', ['rev-parse', ref], {
      cwd: root + '/fixture', encoding: 'utf8',
    }).trim();
    const parent = hash('HEAD^');
    const commit = hash('HEAD');
    for (const mode of ['modified', 'original', 'inline']) {
      const originalSide = mode === 'original';
      const inline = mode === 'inline';
      await vscode.workspace.getConfiguration('diffEditor').update('renderSideBySide', !inline, true);
      for (const autoHide of [false, true]) {
        await vscode.workspace.getConfiguration('gitTools').update('autoHideSidebar', autoHide, true);
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        await vscode.commands.executeCommand('git.viewCommit', uri, commit, uri);
        await pause();
        const overview = vscode.window.tabGroups.activeTabGroup.activeTab.input;
        assert.ok(overview instanceof vscode.TabInputTextMultiDiff);
        assert.equal(overview.textDiffs.length, 2);
        for (let attempt = 0; attempt < 5; attempt++) {
          if (JSON.parse(vscode.window.activeTextEditor.document.uri.query).path === uri.fsPath) break;
          await vscode.commands.executeCommand('multiDiffEditor.goToNextChange');
          await pause();
        }
        const name = `${mode}-${autoHide}`;
        signals.send(name + '-focus-ready');
        await signals.wait(name + '-focused', 15000);
        await pause();
        const expectedRef = originalSide ? parent : commit;
        const source = vscode.window.activeTextEditor;
        assert.equal(JSON.parse(source.document.uri.query).ref, expectedRef);
        assert.equal(JSON.parse(source.document.uri.query).path, uri.fsPath);
        const selection = new vscode.Selection(20, 3, 20, 3);
        source.selection = selection;

        for (const phase of ['overview diff', 'overview file', 'overview reopened diff']) {
          await vscode.commands.executeCommand('gitTools.toggleDiff');
          await controller.settled();
          await pause();
          const input = vscode.window.tabGroups.activeTabGroup.activeTab.input;
          if (phase === 'overview file') {
            assert.equal(input.uri.toString(), uri.toString());
          } else {
            assert.ok(input instanceof vscode.TabInputTextDiff);
            assert.equal(JSON.parse(input.original.query).ref, parent);
            assert.equal(input.modified.toString(), uri.toString());
          }
          const target = vscode.window.activeTextEditor;
          results.push({
            originalSide, inline, autoHide, phase, cursor: target.selection.active.line,
            ranges: target.visibleRanges.map((range) => [range.start.line, range.end.line]),
          });
          assert.ok(target.selection.isEqual(selection));
          assert.ok(target.visibleRanges.some((range) => range.contains(target.selection.active)));
        }
      }
    }
    for (const inline of [false, true]) {
      await vscode.workspace.getConfiguration('diffEditor').update('renderSideBySide', !inline, true);
      for (const autoHide of [false, true]) {
        await vscode.workspace.getConfiguration('gitTools').update('autoHideSidebar', autoHide, true);
        for (const reused of [false, true]) {
          await vscode.commands.executeCommand('workbench.action.closeAllEditors');
          if (reused) {
            // Retain a competing viewport for the destination comparison.
            await vscode.commands.executeCommand('vscode.diff', revision('HEAD^'), uri);
            const stale = vscode.window.activeTextEditor;
            stale.selection = new vscode.Selection(60, 0, 60, 0);
            stale.revealRange(stale.selection, vscode.TextEditorRevealType.InCenter);
            await pause();
          }
          await vscode.commands.executeCommand('vscode.diff', revision('HEAD^'), revision('HEAD'));
          if (!inline) await vscode.commands.executeCommand('workbench.action.compareEditor.focusSecondarySide');
          const source = vscode.window.activeTextEditor;
          const selection = reused
            ? new vscode.Selection(980, 8, 910, 3)
            : new vscode.Selection(910, 3, 910, 3);
          source.selection = selection;
          source.revealRange(
            new vscode.Range(selection.active, selection.active),
            vscode.TextEditorRevealType.InCenter,
          );
          await pause();

          for (const phase of ['working diff', 'working file', 'reopened diff']) {
            await vscode.commands.executeCommand('gitTools.toggleDiff');
            await controller.settled();
            await pause();
            const target = vscode.window.activeTextEditor;
            const sample = {
              inline, autoHide, reused, phase,
              cursor: target.selection.active.line,
              ranges: target.visibleRanges.map((range) => [range.start.line, range.end.line]),
            };
            results.push(sample);
            assert.ok(target.selection.isEqual(selection), 'the selection and its direction must survive');
            assert.ok(
              target.visibleRanges.some((range) => range.contains(target.selection.active)),
              'the preserved cursor must be visible: ' + JSON.stringify(sample),
            );
          }
        }
      }
    }
  } catch (error) {
    results.push({ error: error.stack });
    throw error;
  } finally {
    fs.writeFileSync(root + '/results.json', JSON.stringify(results, null, 2));
    await require('../../src/extension').deactivate();
    context.subscriptions.forEach((item) => item.dispose());
  }
};
