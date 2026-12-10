const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { prepareFixture } = require('./support/fixture');
const { createSignals, pause } = require('./support/signals');
const keyboard = process.argv.includes('--keyboard-only');
if (keyboard) process.env.HUNK_COMMAND_CHECK = '1';
const cases = require('./support/staging-cases');

if (!process.argv.includes('--allow-visible-window')) {
  throw new Error('Use --allow-visible-window to open the isolated VS Code test window.');
}
// macOS's default temporary directory can exceed the Unix socket path limit.
const root = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'git-tools-staging-'));
const source = path.resolve(__dirname, '../..');
prepareFixture(source, root, {});
const manifest = JSON.parse(fs.readFileSync(source + '/package.json', 'utf8'));
// Keep the real menus: the regression occurs while VS Code marshals their arguments.
manifest.name = 'blame-layout-check';
manifest.main = './empty.js';
fs.writeFileSync(root + '/package.json', JSON.stringify(manifest));
execFileSync('python3', [root + '/scripts/configure-runtime.py', root + '/portable/argv.json', '--enable-snapshots']);
console.log('Native staging results: ' + root);
const log = fs.openSync(root + '/output.log', 'w');
const child = spawn(
  process.env.VSCODE_EXECUTABLE || '/Applications/Visual Studio Code.app/Contents/MacOS/Code',
  [
    '--user-data-dir=' + root + '/portable/user-data', '--extensions-dir=' + root + '/extensions',
    '--extensionDevelopmentPath=' + root,
    '--extensionTestsPath=' + root + '/test/visual/staging-scenario.js',
    '--enable-proposed-api', 'tlmorgan24.blame-layout-check',
    '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust', root + '/fixture',
  ],
  { stdio: ['ignore', log, log], env: { ...process.env, STAGING_CHECK_DIR: root, VSCODE_PORTABLE: root + '/portable' } },
);
const timer = setTimeout(() => { child.kill(); process.exitCode = 1; }, keyboard ? 360000 : 180000);
child.on('error', (error) => { clearTimeout(timer); throw error; });
child.on('exit', (code) => {
  clearTimeout(timer);
  const passed = code === 0 && fs.existsSync(root + '/passed');
  console.log(passed ? fs.readFileSync(root + '/passed', 'utf8') : 'Staging check failed: ' + root + '/output.log');
  process.exitCode = passed ? 0 : 1;
});

(async () => {
  const signals = createSignals(root);
  await signals.wait(cases[0].name + '-ready', 30000);
  const port = Number(fs.readFileSync(root + '/portable/user-data/DevToolsActivePort', 'utf8').split('\n')[0]);
  const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
  const socket = new WebSocket(pages.find((page) => page.type === 'page' && page.url.includes('workbench')).webSocketDebuggerUrl);
  await new Promise((resolve) => { socket.onopen = resolve; });
  let serial = 0;
  const pending = new Map();
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error('Timed out: ' + method)); }, 5000);
    pending.set(id, (message) => {
      clearTimeout(timeout);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message);
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
  try {
    if (keyboard) await send('Page.bringToFront');
    for (const { name, label, action } of cases) {
      await signals.wait(name + '-ready', 15000);
      if (keyboard) {
        const key = action === 'Stage' ? 's' : 'r';
        await send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 2,
          key, code: 'Key' + key.toUpperCase(), windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2,
          key, code: 'Key' + key.toUpperCase(), windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) });
        await pause(250);
        signals.send(name + '-clicked');
        await signals.wait(name + '-passed', 15000);
        continue;
      }
      let point;
      for (let i = 0; i < 100 && !point; i++) {
        const result = await send('Runtime.evaluate', {
          expression: `(() => {
            const label = ${JSON.stringify(label)};
            const button = [...document.querySelectorAll('.monaco-diff-editor .gutterItem.showAlways .action-label')]
              .find((node) => (node.getAttribute('aria-label') || node.title).includes(label));
            if (!button) return;
            const rect = button.getBoundingClientRect();
            if (rect.width && rect.height) return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
          })()`, returnByValue: true,
        });
        point = result.result.result.value;
        if (!point) await pause(50);
      }
      if (!point) {
        const diagnostic = await send('Runtime.evaluate', {
          expression: `document.querySelector('.monaco-diff-editor')?.outerHTML`, returnByValue: true,
        });
        fs.writeFileSync(root + '/toolbar.json', JSON.stringify(diagnostic));
        throw new Error('Native ' + name + ' button did not appear');
      }
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
      await pause(250);
      const clicked = await send('Runtime.evaluate', {
        expression: `({ notifications: document.querySelector('.notifications-toasts')?.textContent,
          toolbars: [...document.querySelectorAll('.monaco-diff-editor .gutter')].map(node => node.outerHTML) })`,
        returnByValue: true,
      });
      fs.writeFileSync(root + '/' + name + '-click.json', JSON.stringify(clicked));
      signals.send(name + '-clicked');
      await signals.wait(name + '-passed', 15000);
    }
  } finally {
    socket.close();
  }
})().catch((error) => { console.error(error); child.kill(); process.exitCode = 1; });
