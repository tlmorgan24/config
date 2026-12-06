const vscode = require('vscode');
const fs = require('fs');
const { execFileSync } = require('child_process');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = process.env.BLAME_SCROLL_CHECK_DIR || '/tmp/blame-scroll-check';
const pause = () => new Promise((resolve) => setTimeout(resolve, 350));

exports.run = async () => {
  const result = {};

  try {
    const cwd = root + '/fixture';
    const git = (args) => execFileSync('git', args, { cwd });

    git(['init']);
    git(['config', 'user.name', 'Test']);
    git(['config', 'user.email', 'test@example.com']);
    git(['add', '.']);
    git(['commit', '--allow-empty', '-m', 'Scroll fixture']);

    for (const [mode, sticky, limit] of [
      ['baseline', true, 5],
      ['baseline-no-sticky', false, 5],
      ['baseline-two', true, 2],
      ['blame', true, 5],
    ]) {
      await vscode.workspace
        .getConfiguration('editor')
        .update('stickyScroll.enabled', sticky, vscode.ConfigurationTarget.Global);
      await vscode.workspace
        .getConfiguration('editor')
        .update('stickyScroll.maxLineCount', limit, vscode.ConfigurationTarget.Global);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      const context = { subscriptions: [] };
      const controller = require('../../src/blame/controller').register(context);
      const file = vscode.Uri.file(cwd + '/file.js');
      let editor = await vscode.window.showTextDocument(file, { preview: true });

      editor.selection = new vscode.Selection(110, 0, 110, 0);
      editor.revealRange(new vscode.Range(100, 0, 100, 0), vscode.TextEditorRevealType.AtTop);
      await pause();
      await vscode.commands.executeCommand('gitTools.toggleBlame');
      await pause();
      const samples = [];
      const measure = () => {
        const current = vscode.window.activeTextEditor;

        return {
          top: current.visibleRanges[0].start.line,
          bottom: current.visibleRanges[0].end.line,
          cursor: current.selection.active.line,
          uri: current.document.uri.toString(),
        };
      };

      samples.push(measure());

      for (let i = 0; i < 6; i++) {
        const source = vscode.window.activeTextEditor;
        const selection = source.selection;
        const visible = source.visibleRanges[0];

        await controller.toggleDiff(source);
        await pause();
        await controller.toggleDiff(vscode.window.activeTextEditor);
        await pause();
        if (mode.startsWith('baseline')) {
          // Reintroduce the former return operation alone to isolate its scroll effect.
          const target = vscode.window.activeTextEditor;

          target.selection = selection;
          target.revealRange(visible, vscode.TextEditorRevealType.AtTop);
          await pause();
        }
        samples.push(measure());
      }

      result[mode] = samples;
      const expectedShift = mode === 'baseline' ? 5 : mode === 'baseline-two' ? 2 : 0;

      samples.forEach((sample, index) => {
        assert.equal(sample.top, samples[0].top - expectedShift * index);
        assert.equal(sample.cursor, samples[0].cursor);
      });
      context.subscriptions.forEach((item) => item.dispose());
    }
  } catch (error) {
    result.error = error.stack;
  }

  fs.writeFileSync(root + '/results.json', JSON.stringify(result, null, 2));
  if (result.error) {
    throw new Error(result.error);
  }
};
