const vscode = require('vscode');
const fs = require('node:fs');
const root = process.env.BLAME_LAYOUT_CHECK_DIR;
exports.run = async () => {
 const runtime = await vscode.extensions.getExtension('tlmorgan24.blame-layout-check').activate();
 const context = { globalState: runtime.globalState, globalStorageUri: runtime.globalStorageUri, subscriptions: [] };
 let movementRound;
 const timings = [];
 const snapshotModule = require('../layout-snapshot');
 const createSnapshot = snapshotModule.create;
 snapshotModule.create = (...args) => {
  const snapshots = createSnapshot(...args);
  return { ...snapshots, async freeze() {
   const started = performance.now();
   const round = movementRound, release = await snapshots.freeze();
   const captured = performance.now();
   return async () => {
    if (round !== undefined) {
     // Keep both comparison screenshots within the same captured frame.
     while (!fs.existsSync(root + '/movement-release-' + round) && Date.now() < until) await new Promise(r => setTimeout(r, 10));
    }
    const updated = performance.now();
    await release();
    timings.push({capture: captured - started, update: updated - captured, reveal: performance.now() - updated});
    fs.writeFileSync(root + '/timings.json', JSON.stringify(timings));
   };
  } };
 };
 await vscode.workspace.getConfiguration('diffAtCursor').update('autoHideSidebar', true, true);
 const controller = require('../extension').activate(context);
 const config = vscode.workspace.getConfiguration('editor');
 await config.update('fontSize', 13, true);
 await config.update('wordWrap', 'on', true);
 await config.update('showFoldingControls', 'always', true);
 await config.update('stickyScroll.enabled', true, true);
 await config.update('minimap.enabled', true, true);
 await config.update('cursorBlinking', 'solid', true);
 await vscode.workspace.getConfiguration('terminal.integrated').update('cursorBlinking', false, true);
 const terminal = vscode.window.createTerminal({ name: 'Blame layout check', shellPath: '/bin/zsh', shellArgs: ['-f'] });
 terminal.show(true);
 terminal.sendText("printf 'Blame layout check\\n'");
 const git = await vscode.extensions.getExtension('vscode.git').activate();
 await git.getAPI(1).openRepository(vscode.Uri.file(root + '/fixture')); 
 let editor = await vscode.window.showTextDocument(vscode.Uri.file(root + '/fixture/file.js'));
 const until = Date.now() + 90000;
 await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
 await vscode.commands.executeCommand('workbench.action.closeSidebar');
 await vscode.commands.executeCommand('workbench.action.focusSideBar');
 await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
 const normalWidth = vscode.workspace.getConfiguration('editor').inspect('lineDecorationsWidth').globalValue;
 const probe = require('../layout-snapshot').create(vscode, context);
 const release = await probe.freeze();
 fs.writeFileSync(root + '/snapshot-ready', 'ready');
 while (!fs.existsSync(root + '/snapshot-start') && Date.now() < until) await new Promise(r => setTimeout(r, 20));
 await Promise.all([config.update('lineDecorationsWidth', '43ch', true), vscode.commands.executeCommand('workbench.action.closeSidebar')]);
 fs.writeFileSync(root + '/snapshot-changed', 'ready');
 while (!fs.existsSync(root + '/snapshot-finish') && Date.now() < until) await new Promise(r => setTimeout(r, 20));
 await release();
 await probe.dispose();
 await config.update('lineDecorationsWidth', normalWidth, true);
 fs.writeFileSync(root + '/movement-ready', 'ready');
 for (let round = 0; round < Number(process.env.BLAME_LAYOUT_ROUNDS || '18'); round++) {
  if (round === 14) await config.update('wordWrap', 'off', true);
  if (round === 10 || round === 12 || round === 14 || round === 16) {
   await vscode.window.showTextDocument(vscode.Uri.file(root + '/fixture/file.js'));
   await vscode.commands.executeCommand('workbench.action.focusSideBar');
   await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  }
  if (round === 6) await vscode.window.showTextDocument(vscode.Uri.file(root + '/fixture/single.js'));
  if (round === 8) await vscode.window.showTextDocument(vscode.Uri.file(root + '/fixture/empty.js'));
  fs.writeFileSync(root + '/movement-ready-' + round, 'ready');
  while (!fs.existsSync(root + '/movement-start-' + round) && Date.now() < until) await new Promise(r => setTimeout(r, 20));
  movementRound = round;
  await vscode.commands.executeCommand(round === 10 || round === 12 || round === 14 || round === 16 ? 'diffAtCursor.toggleBlameWithSidebar' : 'diffAtCursor.toggleBlame');
  await controller.settled();
  movementRound = undefined;
  fs.writeFileSync(root + '/movement-done-' + round, 'ready');
  while (!fs.existsSync(root + '/movement-inspected-' + round) && Date.now() < until) await new Promise(r => setTimeout(r, 20));
 }
 await config.update('wordWrap', 'on', true);
 while (!fs.existsSync(root + '/movement-inspected') && Date.now() < until) await new Promise(r => setTimeout(r, 20));
 editor = await vscode.window.showTextDocument(editor.document);
 for (const key of ['b', 'd']) {
  await vscode.commands.executeCommand('workbench.files.action.focusFilesExplorer');
  fs.writeFileSync(root + '/keyboard-editor-' + key + '.json', JSON.stringify({uri:vscode.window.activeTextEditor?.document.uri.toString(),tab:vscode.window.tabGroups.activeTabGroup.activeTab?.input?.constructor?.name}));
  fs.writeFileSync(root + '/keyboard-ready-' + key, 'ready');
  while (!fs.existsSync(root + '/keyboard-done-' + key) && Date.now() < until) await new Promise(r => setTimeout(r, 20));
 }
 editor = await vscode.window.showTextDocument(editor.document);
 await vscode.commands.executeCommand('workbench.action.focusSideBar');
 await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
 await vscode.commands.executeCommand('diffAtCursor.toggleBlameWithSidebar');
 fs.writeFileSync(root + '/ready', 'ready');
 while (!fs.existsSync(root + '/scroll') && Date.now() < until) await new Promise(r => setTimeout(r, 100));
 editor.revealRange(new vscode.Range(20, 0, 20, 0), vscode.TextEditorRevealType.AtTop);
 await new Promise(r => setTimeout(r, 700));
 fs.writeFileSync(root + '/sticky-ready', 'ready');
 while (!fs.existsSync(root + '/switch') && Date.now() < until) await new Promise(r => setTimeout(r, 100));
 await vscode.window.showTextDocument(vscode.Uri.file(root + '/fixture/other.js'));
 await new Promise(r => setTimeout(r, 500));
 await controller.settled();
 fs.writeFileSync(root + '/switched', 'ready');
 while (!fs.existsSync(root + '/return') && Date.now() < until) await new Promise(r => setTimeout(r, 100));
 await vscode.window.showTextDocument(editor.document);
 await new Promise(r => setTimeout(r, 500));
 await controller.settled();
 fs.writeFileSync(root + '/returned', 'ready');
 while (!fs.existsSync(root + '/inspected') && Date.now() < until) await new Promise(r => setTimeout(r, 100));
 await vscode.commands.executeCommand('diffAtCursor.toggleBlame');
 fs.writeFileSync(root + '/restored', 'restored');
 while (!fs.existsSync(root + '/diff') && Date.now() < until) await new Promise(r => setTimeout(r, 100));
 await vscode.commands.executeCommand('diffAtCursor.toggleWithSidebar');
 require('node:assert/strict').ok(vscode.window.tabGroups.activeTabGroup.activeTab.input instanceof vscode.TabInputTextDiff);
 await new Promise(r => setTimeout(r, 500));
 fs.writeFileSync(root + '/diff-ready', 'ready');
 while (!fs.existsSync(root + '/diff-return') && Date.now() < until) await new Promise(r => setTimeout(r, 100));
 await vscode.commands.executeCommand('diffAtCursor.toggle');
 await new Promise(r => setTimeout(r, 500));
 fs.writeFileSync(root + '/diff-restored', 'ready');
 while (!fs.existsSync(root + '/diff-done') && Date.now() < until) await new Promise(r => setTimeout(r, 100));
 await vscode.workspace.getConfiguration('diffAtCursor').update('autoHideSidebar', undefined, true);
 for (const command of ['diffAtCursor.toggleBlameWithSidebar', 'diffAtCursor.toggleBlameWithSidebar', 'diffAtCursor.toggleWithSidebar', 'diffAtCursor.toggleWithSidebar']) {
  await vscode.commands.executeCommand(command);
  await controller.settled();
 }
 fs.writeFileSync(root + '/simple-done', 'ready');
 while (!fs.existsSync(root + '/simple-inspected') && Date.now() < until) await new Promise(r => setTimeout(r, 20));
 await new Promise(r => setTimeout(r, 500));
 context.subscriptions.forEach(d => d.dispose());
};
