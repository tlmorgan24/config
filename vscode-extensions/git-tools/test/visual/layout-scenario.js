const vscode = require('vscode');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createSignals, pause } = require('./support/signals');
const root = process.env.BLAME_LAYOUT_CHECK_DIR;
const signals = createSignals(root);

exports.run = async () => {
  // Instrument captured frames before activating the extension.
  const runtime = await vscode.extensions.getExtension('tlmorgan24.blame-layout-check').activate();
  const context = {
    globalState: runtime.globalState,
    globalStorageUri: runtime.globalStorageUri,
    subscriptions: [],
  };
  let movementRound;
  const timings = [];
  const snapshotModule = require('../../src/layout/snapshot');
  const createSnapshot = snapshotModule.create;
  const operationsModule = require('../../src/history/operations');
  const createOperations = operationsModule.create;
  let operations;

  operationsModule.create = (...args) => (operations = createOperations(...args));

  snapshotModule.create = (...args) => {
    const snapshots = createSnapshot(...args);

    return {
      ...snapshots,
      async freeze() {
        const started = performance.now();
        const round = movementRound;
        const release = await snapshots.freeze();
        const captured = performance.now();

        return async () => {
          if (round !== undefined) {
            // Keep both comparison screenshots within the same captured frame.
            await signals.wait('movement-release-' + round);
          }
          const updated = performance.now();

          await release();
          timings.push({
            capture: captured - started,
            update: updated - captured,
            reveal: performance.now() - updated,
          });
          fs.writeFileSync(root + '/timings.json', JSON.stringify(timings));
        };
      },
    };
  };

  // Configure a real editor, minimap and terminal.
  await vscode.workspace.getConfiguration('gitTools').update('blameLayout', 'gutter', true);
  await vscode.workspace.getConfiguration('gitTools').update('autoHideSidebar', true, true);
  const controller = await require('../../src/extension').activate(context);
  const config = vscode.workspace.getConfiguration('editor');

  await config.update('fontSize', 13, true);
  await config.update('wordWrap', 'on', true);
  await config.update('showFoldingControls', 'always', true);
  await config.update('stickyScroll.enabled', true, true);
  await config.update('minimap.enabled', true, true);
  await config.update('cursorBlinking', 'solid', true);
  await vscode.workspace
    .getConfiguration('terminal.integrated')
    .update('cursorBlinking', false, true);
  const terminal = vscode.window.createTerminal({
    name: 'Blame layout check',
    shellPath: '/bin/zsh',
    shellArgs: ['-f'],
  });

  terminal.show(true);
  terminal.sendText("printf 'Blame layout check\\n'");
  const git = await vscode.extensions.getExtension('vscode.git').activate();

  const repository = await git.getAPI(1).openRepository(vscode.Uri.file(root + '/fixture'));
  let editor = await vscode.window.showTextDocument(vscode.Uri.file(root + '/fixture/file.js'));

  await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
  await vscode.commands.executeCommand('workbench.action.closeSidebar');
  await vscode.commands.executeCommand('workbench.action.focusSideBar');
  await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');

  // Verify that snapshots hold the entire workbench during layout changes.
  const normalWidth = vscode.workspace
    .getConfiguration('editor')
    .inspect('lineDecorationsWidth').globalValue;
  const probe = require('../../src/layout/snapshot').create(vscode, context);
  const release = await probe.freeze();

  signals.send('snapshot-ready');
  await signals.wait('snapshot-start');
  await Promise.all([
    config.update('lineDecorationsWidth', '43ch', true),
    vscode.commands.executeCommand('workbench.action.closeSidebar'),
  ]);
  signals.send('snapshot-changed');
  await signals.wait('snapshot-finish');
  await release();
  await probe.dispose();
  await config.update('lineDecorationsWidth', normalWidth, true);

  // Exercise blame transitions across ordinary, empty and wrapped files.
  signals.send('movement-ready');

  for (let round = 0; round < Number(process.env.BLAME_LAYOUT_ROUNDS || '18'); round++) {
    if (round === 14) {
      await config.update('wordWrap', 'off', true);
    }
    if (round === 10 || round === 12 || round === 14 || round === 16) {
      await vscode.window.showTextDocument(vscode.Uri.file(root + '/fixture/file.js'));
      await vscode.commands.executeCommand('workbench.action.focusSideBar');
      await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    }
    if (round === 6) {
      await vscode.window.showTextDocument(vscode.Uri.file(root + '/fixture/single.js'));
    }
    if (round === 8) {
      await vscode.window.showTextDocument(vscode.Uri.file(root + '/fixture/empty.js'));
    }
    signals.send('movement-ready-' + round);
    await signals.wait('movement-start-' + round);
    movementRound = round;
    await vscode.commands.executeCommand(
      round === 10 || round === 12 || round === 14 || round === 16
        ? 'gitTools.toggleBlameWithSidebar'
        : 'gitTools.toggleBlame',
    );
    await controller.settled();
    movementRound = undefined;
    signals.send('movement-done-' + round);
    await signals.wait('movement-inspected-' + round);
  }

  await config.update('wordWrap', 'on', true);
  await signals.wait('movement-inspected');
  editor = await vscode.window.showTextDocument(editor.document);

  // Coordinate real keyboard shortcuts with the renderer runner.
  for (const key of ['b', 'd']) {
    await vscode.commands.executeCommand('workbench.files.action.focusFilesExplorer');
    fs.writeFileSync(
      root + '/keyboard-editor-' + key + '.json',
      JSON.stringify({
        uri: vscode.window.activeTextEditor?.document.uri.toString(),
        tab: vscode.window.tabGroups.activeTabGroup.activeTab?.input?.constructor?.name,
      }),
    );
    signals.send('keyboard-ready-' + key);
    await signals.wait('keyboard-done-' + key);
  }

  editor = await vscode.window.showTextDocument(editor.document);
  await vscode.commands.executeCommand('workbench.action.focusSideBar');
  await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  await vscode.commands.executeCommand('gitTools.toggleBlameWithSidebar');

  // Check sticky scrolling and restoration when switching files.
  signals.send('ready');
  await signals.wait('scroll');
  editor.revealRange(new vscode.Range(20, 0, 20, 0), vscode.TextEditorRevealType.AtTop);
  await pause(700);
  signals.send('sticky-ready');
  await signals.wait('switch');
  await vscode.window.showTextDocument(vscode.Uri.file(root + '/fixture/other.js'));
  await pause(500);
  await controller.settled();
  signals.send('switched');
  await signals.wait('return');
  await vscode.window.showTextDocument(editor.document);
  await pause(500);
  await controller.settled();
  signals.send('returned');
  await signals.wait('inspected');
  await vscode.commands.executeCommand('gitTools.toggleBlame');

  // Exercise both directions of diff toggling.
  signals.send('restored');
  await signals.wait('diff');
  await vscode.commands.executeCommand('gitTools.toggleDiffWithSidebar');
  require('node:assert/strict').ok(
    vscode.window.tabGroups.activeTabGroup.activeTab.input instanceof vscode.TabInputTextDiff,
  );
  await pause(500);
  signals.send('diff-ready');
  await signals.wait('diff-return');
  await vscode.commands.executeCommand('gitTools.toggleDiff');
  await pause(500);
  signals.send('diff-restored');
  await signals.wait('diff-done');

  // Verify the default behaviour with automatic sidebar hiding disabled.
  await vscode.workspace.getConfiguration('gitTools').update('autoHideSidebar', undefined, true);

  for (const command of [
    'gitTools.toggleBlameWithSidebar',
    'gitTools.toggleBlameWithSidebar',
    'gitTools.toggleDiffWithSidebar',
    'gitTools.toggleDiffWithSidebar',
  ]) {
    await vscode.commands.executeCommand(command);
    await controller.settled();
  }

  signals.send('simple-done');
  await signals.wait('simple-inspected');

  // Exercise replacements in a real editor, including a wrapped historical line.
  const historyFile = root + '/fixture/history.js';
  const older = `const older = "${'historical code '.repeat(30)}";\nconst second = true;\n`;
  const newer = 'const newer = true;\nconst second = false;\n';
  const tail = 'const stable = true;\n';
  const inserted = 'const inserted = true;\n';
  const commitHistory = (text) => {
    fs.writeFileSync(historyFile, text);
    const options = { cwd: root + '/fixture', stdio: 'ignore' };

    execFileSync('git', ['add', 'history.js'], options);
    execFileSync('git', [
      '-c', 'user.name=Test', '-c', 'user.email=test@example.com',
      '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
      'commit', '-qm', 'History fixture',
    ], options);
  };

  commitHistory(older + tail);
  commitHistory(newer + tail);
  commitHistory(newer + inserted + tail);
  editor = await vscode.window.showTextDocument(vscode.Uri.file(historyFile));
  await config.update('wordWrap', 'on', true);
  await vscode.commands.executeCommand('gitTools.toggleBlame');
  const step = async (direction, line) => {
    editor.selection = new vscode.Selection(line, 0, line, 0);
    const saved = fs.readFileSync(historyFile);
    await vscode.commands.executeCommand(
      direction < 0 ? 'gitTools.previousBlameRevision' : 'gitTools.nextBlameRevision',
    );
    await controller.settled();
    assert.deepEqual(fs.readFileSync(historyFile), saved, 'history navigation must not save');
  };

  for (const line of [0, 1]) {
    await step(-1, line);
    assert.equal(editor.document.getText(), older + inserted + tail);
    assert.equal(editor.document.isDirty, true, 'a historical revision must be an unsaved edit');
    await step(1, line);
    assert.equal(editor.document.getText(), newer + inserted + tail);
  }
  await step(-1, 1);
  await pause(200);
  signals.send('history-ready');
  await signals.wait('history-inspected');
  await step(-1, 2);
  assert.equal(editor.document.getText(), older + tail);
  await pause(200);
  signals.send('history-empty-ready');
  await signals.wait('history-empty-inspected');
  await step(1, 2);
  await step(1, 1);
  assert.equal(editor.document.getText(), newer + inserted + tail);
  assert.equal(fs.readFileSync(historyFile, 'utf8'), newer + inserted + tail);

  // Saving a historical block keeps its return tree and later navigation stays unsaved.
  await step(-1, 1);
  await editor.document.save();
  assert.equal(fs.readFileSync(historyFile, 'utf8'), older + inserted + tail);
  await step(1, 1);
  assert.equal(editor.document.getText(), newer + inserted + tail);
  assert.equal(editor.document.isDirty, true);
  await editor.document.save();

  // Editor undo restores a navigation edit without writing the file.
  await step(-1, 1);
  await vscode.commands.executeCommand('undo');
  await controller.settled();
  assert.equal(editor.document.getText(), newer + inserted + tail);
  assert.equal(fs.readFileSync(historyFile, 'utf8'), newer + inserted + tail);

  // A new HEAD discards redo; it must not require a restart or restore old contents.
  await step(-1, 1);
  const rebased = editor.document.getText();

  commitHistory(rebased);
  await repository.status();
  await controller.settled();
  await step(1, 1);
  assert.equal(editor.document.getText(), rebased);
  await step(-1, 1);
  assert.equal(editor.document.getText(), newer + inserted + tail);
  await step(1, 1);
  assert.equal(editor.document.getText(), rebased);
  await vscode.commands.executeCommand('gitTools.toggleBlame');

  await vscode.commands.executeCommand('gitTools.previousFileRevision');
  assert.equal(editor.document.getText(), newer + inserted + tail);
  commitHistory(editor.document.getText());
  await repository.status();
  await vscode.commands.executeCommand('gitTools.nextFileRevision');
  assert.equal(editor.document.getText(), newer + inserted + tail);
  await vscode.commands.executeCommand('gitTools.previousFileRevision');
  assert.equal(editor.document.getText(), rebased);
  await vscode.commands.executeCommand('gitTools.nextFileRevision');
  assert.equal(editor.document.getText(), newer + inserted + tail);

  // Whole-file navigation also edits the buffer and remains available to editor undo.
  await vscode.commands.executeCommand('gitTools.previousFileRevision');
  assert.equal(editor.document.getText(), rebased);
  assert.equal(editor.document.isDirty, true);
  assert.equal(fs.readFileSync(historyFile, 'utf8'), newer + inserted + tail);
  await vscode.commands.executeCommand('undo');
  await controller.settled();
  assert.equal(editor.document.getText(), newer + inserted + tail);
  assert.equal(fs.readFileSync(historyFile, 'utf8'), newer + inserted + tail);

  // A pending operation on another file must not hold blame or diff commands.
  let releaseOther;
  const pending = operations.run(root + '/fixture/other.js', () =>
    new Promise((resolve) => { releaseOther = resolve; }));
  await new Promise((resolve) => setImmediate(resolve));
  await vscode.commands.executeCommand('gitTools.toggleBlame');
  await vscode.commands.executeCommand('gitTools.toggleDiff');
  assert.ok(vscode.window.tabGroups.activeTabGroup.activeTab.input instanceof vscode.TabInputTextDiff);
  await vscode.commands.executeCommand('gitTools.toggleDiff');
  await vscode.commands.executeCommand('gitTools.toggleBlame');
  releaseOther();
  await pending;
  await controller.settled();
  signals.send('history-done');

  // Follow the same file through blame, its own diff, and a Source Control diff.
  const inspectBlameDiff = async (name) => {
    await controller.settled();
    await pause(150);
    signals.send('blame-diff-' + name);
    await signals.wait('blame-diff-' + name + '-inspected');
  };
  const fileUri = vscode.Uri.file(root + '/fixture/file.js');
  const revision = (ref) => fileUri.with({
    scheme: 'git', path: fileUri.path + '.git',
    query: JSON.stringify({ path: fileUri.fsPath, ref }),
  });
  for (const autoHide of [false, true]) {
    await vscode.workspace.getConfiguration('gitTools').update('autoHideSidebar', autoHide, true);
    editor = await vscode.window.showTextDocument(fileUri, { preview: false });
    editor.selection = new vscode.Selection(0, 0, 0, 0);
    await vscode.commands.executeCommand('gitTools.toggleBlame');
    await inspectBlameDiff(autoHide + '-blame');
    await vscode.commands.executeCommand('gitTools.toggleDiff');
    const blameDiff = vscode.window.tabGroups.activeTabGroup.activeTab.input;
    await inspectBlameDiff(autoHide + '-commit');
    await vscode.commands.executeCommand('gitTools.toggleDiff');
    await inspectBlameDiff(autoHide + '-return');
    await vscode.commands.executeCommand('vscode.diff', blameDiff.original, blameDiff.modified);
    await inspectBlameDiff(autoHide + '-reopened');
    await vscode.commands.executeCommand('gitTools.toggleDiff');
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.input.modified.scheme, 'file');
    await inspectBlameDiff(autoHide + '-reopened-working');
    await vscode.commands.executeCommand('gitTools.toggleDiff');
    await inspectBlameDiff(autoHide + '-reopened-file');
    await vscode.commands.executeCommand('gitTools.toggleDiff');
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.input.original.toString(), blameDiff.original.toString());
    await vscode.commands.executeCommand('gitTools.toggleDiff');
    await vscode.commands.executeCommand('gitTools.toggleBlame');
    const original = revision('HEAD^');
    await vscode.commands.executeCommand('vscode.diff', original, revision('HEAD'));
    await inspectBlameDiff(autoHide + '-historical');
    await vscode.commands.executeCommand('gitTools.toggleDiff');
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.input.original.toString(), original.toString());
    await inspectBlameDiff(autoHide + '-working');
    await vscode.commands.executeCommand('gitTools.toggleDiff');
    await inspectBlameDiff(autoHide + '-file');
    await vscode.commands.executeCommand('gitTools.toggleDiff');
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.input.original.toString(), original.toString());
    await inspectBlameDiff(autoHide + '-last');
    await vscode.commands.executeCommand('gitTools.toggleDiff');
    editor = vscode.window.activeTextEditor;
    editor.selection = new vscode.Selection(2, 0, 2, 0);
    await vscode.commands.executeCommand('gitTools.toggleBlame');
    await vscode.commands.executeCommand('gitTools.toggleDiff');
    await inspectBlameDiff(autoHide + '-uncommitted');
    await vscode.commands.executeCommand('gitTools.toggleDiff');
    await inspectBlameDiff(autoHide + '-uncommitted-return');
    await vscode.commands.executeCommand('gitTools.toggleBlame');
  }
  signals.send('blame-diff-done');
  await pause(500);
  context.subscriptions.forEach((d) => d.dispose());
};
