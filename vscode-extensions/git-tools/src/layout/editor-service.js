const fs = require('node:fs/promises');
const path = require('node:path');
const installEditorGutters = require('./editor-gutters');

// The workbench does not export its editor service. A temporary conditional
// breakpoint captures it from a native editor option update without pausing.
exports.install = async (client, vscode, key) => {
  const source = await fs.readFile(
    path.join(vscode.env.appRoot, 'out/vs/workbench/workbench.desktop.main.js'),
    'utf8',
  );
  const match = /updateOptions\((\w+)\)\{this\._configuration\.updateOptions\(\1\|\|\{\}\)/.exec(source);
  if (!match) throw new Error('Cannot locate the native editor options method');
  const offset = match.index + match[0].indexOf('this.');
  const prefix = source.slice(0, offset);
  const lineNumber = prefix.split('\n').length - 1;
  const columnNumber = offset - prefix.lastIndexOf('\n') - 1;
  const layout = /run\((\w+)\)\{\1.get\((\w+)\).setPartHidden\(!0,"workbench.parts.sidebar"\)/.exec(source);
  const layoutService = layout
    ? `editor => editor._instantiationService.invokeFunction(accessor => accessor.get(${layout[2]}))`
    : 'undefined';
  await client.send('Debugger.enable');
  let breakpointId;
  try {
    ({ breakpointId } = await client.send('Debugger.setBreakpointByUrl', {
      urlRegex: '[/]workbench\\.desktop\\.main\\.js$',
      lineNumber,
      columnNumber,
      condition: `(${installEditorGutters.toString()})(${JSON.stringify(key)}, this._codeEditorService, globalThis, ${layoutService}), false`,
    }));
    const editor = vscode.window.activeTextEditor;
    if (!editor) throw new Error('No active editor is available for renderer setup');
    const cursorStyle = editor.options.cursorStyle;
    editor.options = { cursorStyle: cursorStyle === 1 ? 2 : 1 };
    editor.options = { cursorStyle };
    for (let attempt = 0; attempt < 50; attempt++) {
      const result = await client.send('Runtime.evaluate', {
        expression: `!!globalThis[${JSON.stringify(key)}]`,
        returnByValue: true,
      });
      if (result.result.value) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('The native editor service was not captured');
  } finally {
    if (breakpointId) await client.send('Debugger.removeBreakpoint', { breakpointId });
    await client.send('Debugger.disable');
  }
};
