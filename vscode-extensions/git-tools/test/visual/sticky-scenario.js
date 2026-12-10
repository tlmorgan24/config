const vscode = require('vscode');
const assert = require('node:assert/strict');
const { pause } = require('./support/signals');

exports.run = async ({ editor: previousEditor, controller, signals }) => {
  const editor = await vscode.window.showTextDocument(
    vscode.Uri.file(process.env.BLAME_LAYOUT_CHECK_DIR + '/fixture/sticky.js'), { preview: false });
  const config = vscode.workspace.getConfiguration('editor');
  await config.update('stickyScroll.enabled', true, true);
  await config.update('cursorBlinking', 'solid', true);
  const originalNumbers = editor.options.lineNumbers;
  let sequence = 0;
  for (const wrap of ['off', 'on']) {
    await config.update('wordWrap', wrap, true);
    for (const style of ['On', 'Interval', 'Relative', 'Off']) {
      editor.options = { lineNumbers: vscode.TextEditorLineNumbersStyle[style] };
      editor.selection = new vscode.Selection(30, 0, 30, 0);
      editor.revealRange(new vscode.Range(30, 0, 30, 0), vscode.TextEditorRevealType.AtTop);
      await pause(600);
      const selection = editor.selection;
      const version = editor.document.version;
      const lineNumbers = editor.options.lineNumbers;
      const settings = config.inspect('lineNumbers');
      for (const enabled of [true, false, true, false]) {
        const phase = `sticky-${wrap}-${style}-${enabled}-${++sequence}`;
        signals.send(phase + '-ready');
        await signals.wait(phase + '-start');
        await vscode.commands.executeCommand('gitTools.toggleBlame');
        await controller.settled();
        await pause(250);
        assert.equal(editor.options.lineNumbers, lineNumbers, 'restore the per-editor line-number style');
        assert.deepEqual(config.inspect('lineNumbers'), settings, 'leave persisted line-number settings untouched');
        assert.equal(editor.document.version, version, 'refreshing must not edit the document');
        assert.deepEqual(editor.selection, selection, 'refreshing must preserve the selection');
        signals.send(phase + '-done');
        await signals.wait(phase + '-inspected');
      }
    }
  }
  editor.options = { lineNumbers: originalNumbers };
  await config.update('wordWrap', 'on', true);
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  return vscode.window.showTextDocument(previousEditor.document);
};
