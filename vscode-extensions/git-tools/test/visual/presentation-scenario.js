const vscode = require('vscode');
const assert = require('node:assert/strict');
const { createSignals, pause } = require('./support/signals');

exports.run = async () => {
  const root = process.env.BLAME_LAYOUT_CHECK_DIR;
  const signals = createSignals(root);
  const context = await vscode.extensions.getExtension('tlmorgan24.blame-layout-check').activate();
  const blameLayout = process.env.BLAME_PRESENTATION_LAYOUT || 'gutter';
  await vscode.workspace.getConfiguration('gitTools').update('blameLayout', blameLayout, true);
  const controller = require('../../src/extension').activate(context);
  const config = vscode.workspace.getConfiguration('editor');
  const normalWidth = config.inspect('lineDecorationsWidth').globalValue;
  await config.update('cursorBlinking', 'solid', true);
  await config.update('wordWrap', 'on', true);
  await config.update('minimap.enabled', true, true);
  const terminal = vscode.window.createTerminal({ name: 'Tab layout check', shellPath: '/bin/zsh', shellArgs: ['-f'] });
  terminal.show(true);
  terminal.sendText("printf 'Tab layout check\\n'");
  await vscode.commands.executeCommand('workbench.action.closeSidebar');
  await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
  let editor = await vscode.window.showTextDocument(vscode.Uri.file(root + '/fixture/file.js'), { preview: false });
  await vscode.window.showTextDocument(vscode.Uri.file(root + '/fixture/other.js'), { preview: false });
  editor = await vscode.window.showTextDocument(editor.document);
  if (blameLayout === 'inline') {
    editor = await require('./sticky-scenario').run({ editor, controller, signals });
  }
  if (process.env.BLAME_STICKY_ONLY) {
    signals.send('finished');
    return;
  }
  for (const autoHide of process.env.BLAME_SWITCHES_ONLY ? [] : [true, false]) {
    await vscode.workspace.getConfiguration('gitTools').update('autoHideSidebar', autoHide, true);
    await controller.settled();
    await vscode.commands.executeCommand('workbench.action.focusSideBar');
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    await vscode.commands.executeCommand('gitTools.toggleBlameWithSidebar');
    assert.equal(vscode.workspace.getConfiguration('editor').inspect('lineDecorationsWidth').globalValue, normalWidth, 'native blame must not rewrite the global gutter setting');
    await pause(500);
    await editor.edit(edit => edit.insert(new vscode.Position(2, 0), '  // Save regression\n'));
    await pause(700);
    for (const phase of ['edit', 'save', 'away', 'back', 'click-away', 'click-back', 'key-away', 'key-back']) {
      const name = `${autoHide}-${phase}`;
      signals.send(name + '-ready');
      await signals.wait(name + '-start');
      if (phase === 'edit') await editor.edit(edit => edit.replace(new vscode.Range(0, 0, 0, editor.document.lineAt(0).text.length), `function renamedExample${autoHide}() {`));
      if (phase === 'save') await editor.document.save();
      if (phase === 'away') await vscode.window.showTextDocument(vscode.Uri.file(root + '/fixture/other.js'));
      if (phase === 'back') editor = await vscode.window.showTextDocument(editor.document);
      await pause(1000);
      await controller.settled();
      if (phase.endsWith('back')) editor = vscode.window.activeTextEditor;
      signals.send(name + '-done');
      await signals.wait(name + '-inspected');
    }
    await vscode.commands.executeCommand('gitTools.toggleBlame');
  }
  if (blameLayout === 'inline') {
    await vscode.commands.executeCommand('gitTools.toggleBlameWithSidebar');
    for (const mode of ['gutter', 'inline']) {
      await vscode.workspace.getConfiguration('gitTools').update('blameLayout', mode, true);
      await pause(500);
      await controller.settled();
      // Decorations are dispatched to the renderer after the extension-host work settles.
      await pause(250);
      assert.equal(vscode.workspace.getConfiguration('editor').inspect('lineDecorationsWidth').globalValue,
        normalWidth, 'switching layouts must preserve the global gutter setting');
      signals.send(`mode-${mode}-ready`);
      await signals.wait(`mode-${mode}-inspected`);
    }
    for (const [name, fontSize, fontFamily, lineHeight] of [
      ['jetbrains', 13, "'JetBrainsMono Nerd Font'", 0],
      ['relative', 17, 'monospace', 1.8],
      ['absolute', 13, 'monospace', 31],
    ]) {
      await config.update('fontSize', fontSize, true);
      await config.update('fontFamily', fontFamily, true);
      await config.update('lineHeight', lineHeight, true);
      await controller.settled();
      await pause(500);
      signals.send(`height-${name}-ready`);
      await signals.wait(`height-${name}-inspected`);
    }
    await vscode.commands.executeCommand('gitTools.toggleBlame');
  }
  signals.send('finished');
};
