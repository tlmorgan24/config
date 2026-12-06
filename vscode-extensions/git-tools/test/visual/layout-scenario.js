const vscode = require('vscode');
const fs = require('node:fs');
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

  await git.getAPI(1).openRepository(vscode.Uri.file(root + '/fixture'));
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
  await pause(500);
  context.subscriptions.forEach((d) => d.dispose());
};
