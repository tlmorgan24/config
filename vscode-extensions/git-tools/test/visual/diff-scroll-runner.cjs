const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { prepareFixture } = require('./support/fixture');
const { createSignals } = require('./support/signals');

if (!process.argv.includes('--allow-visible-window')) {
  throw new Error('Use --allow-visible-window to open the isolated VS Code test window.');
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'diff-scroll-'));
prepareFixture(path.resolve(__dirname, '../..'), root, {});
execFileSync('python3', [
  root + '/scripts/configure-runtime.py', root + '/portable/argv.json', '--enable-snapshots',
]);
console.log('Diff scroll results: ' + root);
const log = fs.openSync(root + '/output.log', 'w');
const child = spawn(
  process.env.VSCODE_EXECUTABLE || '/Applications/Visual Studio Code.app/Contents/MacOS/Code',
  [
    '--user-data-dir=' + root + '/portable/user-data',
    '--extensions-dir=' + root + '/extensions',
    '--extensionDevelopmentPath=' + root,
    '--extensionTestsPath=' + root + '/test/visual/diff-scroll-scenario.js',
    '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust',
    root + '/fixture',
  ],
  {
    stdio: ['ignore', log, log],
    env: { ...process.env, DIFF_SCROLL_CHECK_DIR: root, VSCODE_PORTABLE: root + '/portable' },
  },
);
const timer = setTimeout(() => {
  child.kill();
  console.error('Diff scroll check timed out. See ' + root + '/output.log');
  process.exitCode = 1;
}, 90000);
child.on('error', (error) => {
  clearTimeout(timer);
  throw error;
});
child.on('exit', (code) => {
  clearTimeout(timer);
  const results = root + '/results.json';
  if (fs.existsSync(results)) {
    const samples = JSON.parse(fs.readFileSync(results, 'utf8'));
    const error = samples.find((sample) => sample.error);
    console.log(error ? error.error : `${samples.length} diff transitions kept the cursor visible.`);
  }
  process.exitCode = code === 0 && fs.existsSync(results) ? 0 : 1;
});

// Focus the real embedded panes; editor-switch commands may target a retained
// standalone diff instead of the selected file in an overview.
(async () => {
  const signals = createSignals(root);
  await signals.wait('modified-false-focus-ready', 30000);
  const port = Number(
    fs.readFileSync(root + '/portable/user-data/DevToolsActivePort', 'utf8').split('\n')[0],
  );
  const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
  const page = pages.find((page) => page.type === 'page' && page.url.includes('workbench'));
  const socket = new WebSocket(page.webSocketDebuggerUrl);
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
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error('Timed out: ' + method));
    }, 5000);
    pending.set(id, (message) => {
      clearTimeout(timeout);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message);
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
  try {
    for (const mode of ['modified', 'original', 'inline']) {
      for (const autoHide of [false, true]) {
        const name = `${mode}-${autoHide}`;
        await signals.wait(name + '-focus-ready', 15000);
        const result = await send('Runtime.evaluate', {
          expression: `(() => {
            const entry = [...document.querySelectorAll('.multiDiffEntry')]
              .find((entry) => entry.querySelector('.header')?.textContent.includes('scroll.js'));
            const pane = entry.querySelector('.editor.${mode === 'original' ? 'original' : 'modified'}');
            const area = document.querySelector('.part.editor').getBoundingClientRect();
            const line = [...pane.querySelectorAll('.view-line')].find((line) => {
              const rect = line.getBoundingClientRect();
              return rect.top > area.top + 100 && rect.bottom < area.bottom && rect.width > 0;
            });
            const rect = line.getBoundingClientRect();
            return { x: rect.left + 10, y: rect.top + rect.height / 2 };
          })()`,
          returnByValue: true,
        });
        if (result.result.exceptionDetails) {
          throw new Error(JSON.stringify(result.result.exceptionDetails));
        }
        const point = result.result.result.value;
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
        signals.send(name + '-focused');
      }
    }
  } finally {
    socket.close();
  }
})().catch((error) => {
  console.error(error);
  child.kill();
  process.exitCode = 1;
});
