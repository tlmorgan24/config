const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { prepareFixture } = require('./support/fixture');
const { createSignals, pause } = require('./support/signals');

if (!process.argv.includes('--allow-visible-window')) throw new Error('Use --allow-visible-window to open the isolated VS Code test window.');
const root = fs.mkdtempSync('/tmp/blame-presentation-');
prepareFixture(path.resolve(__dirname, '../..'), root, {});
execFileSync('python3', [root + '/scripts/configure-runtime.py', root + '/portable/argv.json', '--enable-snapshots']);
console.log('Presentation recordings: ' + root);
const signals = createSignals(root);
const log = fs.openSync(root + '/output.log', 'w');
const child = spawn('/Applications/Visual Studio Code.app/Contents/MacOS/Code', [
  '--user-data-dir=' + root + '/portable/user-data', '--extensions-dir=' + root + '/extensions',
  '--extensionDevelopmentPath=' + root, '--extensionTestsPath=' + root + '/test/visual/presentation-scenario.js',
  '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust', root + '/fixture',
], { stdio: ['ignore', log, log], env: { ...process.env, BLAME_LAYOUT_CHECK_DIR: root, VSCODE_PORTABLE: root + '/portable' } });
let socket;
(async () => {
  let page;
  for (let i = 0; i < 200 && !page; i++) {
    try {
      const port = Number(fs.readFileSync(root + '/portable/user-data/DevToolsActivePort', 'utf8').split('\n')[0]);
      page = (await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json())).find(p => p.url.includes('workbench'));
    } catch {}
    if (!page) await pause(100);
  }
  assert.ok(page, 'the test renderer must start');
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(resolve => socket.onopen = resolve);
  let serial = 0;
  const pending = new Map();
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    pending.get(message.id)?.(message);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Timed out: ' + method)); }, 5000);
    pending.set(id, message => {
      clearTimeout(timer);
      pending.delete(id);
      message.error ? reject(new Error(message.error.message)) : resolve(message.result);
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const recordings = {};
  for (const autoHide of [true, false]) {
    for (const phase of ['edit', 'save', 'away', 'back']) {
      const name = `${autoHide}-${phase}`;
      await signals.wait(name + '-ready', 15000);
      await evaluate(`(() => {
        window.presentationFrames = [];
        window.presentationRecording = true;
        function sample() {
          if (!window.presentationRecording) return;
          const editor = [...document.querySelectorAll('.part.editor .monaco-editor')].find(e => e.getBoundingClientRect().width && e.querySelector('.view-line'));
          if (editor) {
            const code = editor.querySelector('.view-line');
            const labels = [...editor.querySelectorAll('.cgmr')].filter(e => getComputedStyle(e).visibility === 'visible' && decodeURIComponent(getComputedStyle(e).backgroundImage.replace(/%(?![0-9a-f]{2})/gi, '%25')).includes('<text'));
            window.presentationFrames.push({
              tab: document.querySelector('.tab.active .label-name')?.textContent,
              offset: Math.round(code.getBoundingClientRect().left - editor.getBoundingClientRect().left),
              labels: labels.length,
              firstLabel: labels.length ? decodeURIComponent(getComputedStyle(labels[0]).backgroundImage.replace(/%(?![0-9a-f]{2})/gi, '%25')).match(new RegExp('<text[^>]*>(.*?)</text>'))?.[1] : undefined,
              held: document.documentElement.hasAttribute('data-git-tools-snapshot'),
            });
          }
          requestAnimationFrame(() => setTimeout(sample, 0));
        }
        sample();
      })()`);
      signals.send(name + '-start');
      await signals.wait(name + '-done', 10000);
      const frames = await evaluate('window.presentationRecording = false; window.presentationFrames');
      recordings[name] = frames;
      console.log(name, JSON.stringify(frames.filter((f, i) => !i || JSON.stringify(f) !== JSON.stringify(frames[i - 1]))));
      signals.send(name + '-inspected');
    }
  }
  fs.writeFileSync(root + '/frames.json', JSON.stringify(recordings, null, 2));
  await signals.wait('finished', 5000);
  for (const autoHide of [true, false]) {
    const edit = recordings[`${autoHide}-edit`];
    assert.ok(edit.every(f => f.labels > 0), `autoHide=${autoHide}: edited blame must be replaced without an empty gutter`);
    if (autoHide) assert.notEqual(edit[0].firstLabel, edit.at(-1).firstLabel, 'the edit must actually replace the first line attribution');
    const save = recordings[`${autoHide}-save`];
    assert.ok(save.length > 5 && save[0].labels > 0, 'saving must be sampled with blame visible');
    assert.ok(save.every(f => f.labels > 0), `autoHide=${autoHide}: saving must never leave an empty blame gutter`);
    for (const phase of ['away', 'back']) {
      const frames = recordings[`${autoHide}-${phase}`];
      const target = frames.at(-1);
      assert.ok(frames.filter(f => f.tab === target.tab && !f.held).every(f => f.offset === target.offset && f.labels === target.labels),
        `autoHide=${autoHide}: ${phase} must display the target editor with its final gutter immediately`);
    }
  }
  console.log('Save and tab-switch presentation regressions passed in both sidebar modes.');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { socket?.close(); child.kill(); });
