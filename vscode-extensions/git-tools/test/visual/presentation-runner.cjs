const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { prepareFixture } = require('./support/fixture');
const { createSignals, pause } = require('./support/signals');

if (!process.argv.includes('--allow-visible-window')) throw new Error('Use --allow-visible-window to open the isolated VS Code test window.');
const root = fs.mkdtempSync('/tmp/blame-presentation-');
const blameLayout = process.argv.includes('--inline') ? 'inline' : 'gutter';
const switchesOnly = process.argv.includes('--switch-only');
const stickyOnly = process.argv.includes('--sticky-only');
prepareFixture(path.resolve(__dirname, '../..'), root, {});
execFileSync('python3', [root + '/scripts/configure-runtime.py', root + '/portable/argv.json', '--enable-snapshots']);
console.log('Presentation recordings: ' + root);
const signals = createSignals(root);
const log = fs.openSync(root + '/output.log', 'w');
const child = spawn('/Applications/Visual Studio Code.app/Contents/MacOS/Code', [
  '--user-data-dir=' + root + '/portable/user-data', '--extensions-dir=' + root + '/extensions',
  '--extensionDevelopmentPath=' + root, '--extensionTestsPath=' + root + '/test/visual/presentation-scenario.js',
  '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust', root + '/fixture',
], { stdio: ['ignore', log, log], env: { ...process.env, BLAME_LAYOUT_CHECK_DIR: root,
  BLAME_PRESENTATION_LAYOUT: blameLayout, BLAME_SWITCHES_ONLY: switchesOnly ? '1' : '',
  BLAME_STICKY_ONLY: stickyOnly ? '1' : '',
  VSCODE_PORTABLE: root + '/portable' } });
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
  const checkInlineRows = async () => {
    const rows = await evaluate(`(() => {
      const editor = [...document.querySelectorAll('.part.editor .monaco-editor')].find(e => e.getBoundingClientRect().width && e.querySelector('.view-line'));
      return [...editor.querySelectorAll('.view-line')].flatMap(line => {
        const spans = [...line.querySelectorAll('span')];
        const attachment = (e, side) => {
          const style = getComputedStyle(e, side);
          return style.content !== 'none' && style.content !== 'normal' ? style : null;
        };
        const label = spans.find(e => parseFloat(attachment(e, '::before')?.width) > 100);
        if (!label) return [];
        const age = spans.find(e => attachment(e, '::before')?.width === '3px');
        const separator = spans.find(e => attachment(e, '::after')?.width === '1px');
        const code = spans.find(e => !e.children.length && e.textContent.length && !attachment(e, '::before') && !attachment(e, '::after'));
        return [{ lineHeight: line.getBoundingClientRect().height,
          labelHeight: parseFloat(attachment(label, '::before').height),
          ageHeight: parseFloat(age && attachment(age, '::before').height),
          separatorHeight: parseFloat(separator && attachment(separator, '::after').height),
          ageLeft: age?.getBoundingClientRect().left,
          labelLeft: label.getBoundingClientRect().left,
          labelRight: label.getBoundingClientRect().right,
          separatorLeft: separator?.getBoundingClientRect().left,
          labelTop: label.getBoundingClientRect().top,
          codeTop: code?.getBoundingClientRect().top,
          image: attachment(label, '::before').content.startsWith('url('),
        }];
      });
    })()`);
    assert.ok(rows.length > 2, 'measure several visible blame rows');
    for (const row of rows) {
      assert.equal(row.labelHeight, row.lineHeight, 'the background must fill the computed line height');
      assert.equal(row.ageHeight, row.lineHeight, 'the age strip must fill the computed line height');
      assert.equal(row.separatorHeight, row.lineHeight, 'the separator must fill the computed line height');
      assert.ok(row.ageLeft < row.labelLeft, 'the age strip must precede the commit message');
      assert.ok(row.separatorLeft >= row.labelRight - 1, 'the separator must follow the whole commit message');
      if (row.codeTop !== undefined) assert.ok(Math.abs(row.codeTop - row.labelTop) < 1, 'blame and code must share a text baseline');
      assert.equal(row.image, false, 'labels must use native text without an SVG clipping boundary');
    }
    console.log('Inline row geometry:', JSON.stringify(rows[0]));
  };
  if (blameLayout === 'inline') {
    await require('./support/sticky').check({ evaluate, signals, root });
  }
  if (stickyOnly) {
    await signals.wait('finished', 5000);
    return;
  }
  const recordings = {};
  const switches = ['away', 'back', 'click-away', 'click-back', 'key-away', 'key-back'];
  for (const autoHide of switchesOnly ? [] : [true, false]) {
    for (const phase of ['edit', 'save', ...switches]) {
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
            const image = e => ${JSON.stringify(blameLayout)} === 'inline'
              ? getComputedStyle(e, '::before').content : getComputedStyle(e).backgroundImage;
            const labels = [...editor.querySelectorAll(${JSON.stringify(blameLayout === 'inline' ? '.view-line span' : '.cgmr')})].filter(e => getComputedStyle(e).visibility === 'visible' && (${JSON.stringify(blameLayout)} === 'inline' ? parseFloat(getComputedStyle(e, '::before').width) > 100 && image(e) !== 'none' : decodeURIComponent(image(e).replace(/%(?![0-9a-f]{2})/gi, '%25')).includes('<text')));
            window.presentationFrames.push({
              tab: document.querySelector('.tab.active .label-name')?.textContent,
              left: Math.round(code.getBoundingClientRect().left),
              sidebar: document.querySelector('.part.sidebar')?.getBoundingClientRect().width > 0,
              offset: Math.round(code.getBoundingClientRect().left - editor.getBoundingClientRect().left),
              labels: labels.length,
              firstLabel: labels.length ? (${JSON.stringify(blameLayout)} === 'inline' ? image(labels[0]) : decodeURIComponent(image(labels[0]).replace(/%(?![0-9a-f]{2})/gi, '%25')).match(new RegExp('<text[^>]*>(.*?)</text>'))?.[1]) : undefined,
              held: document.documentElement.hasAttribute('data-git-tools-snapshot'),
              geometry: [...document.querySelectorAll('.part.editor, .part.editor .monaco-editor, .part.editor .minimap, .part.editor .minimap canvas, .part.panel, .part.panel .xterm-screen canvas')]
                .filter(node => node.getClientRects().length)
                .map(node => {
                  const rect = node.getBoundingClientRect();
                  return [rect.left, rect.top, rect.width, rect.height, node.width, node.height];
                }),
            });
          }
          requestAnimationFrame(() => setTimeout(sample, 0));
        }
        sample();
      })()`);
      signals.send(name + '-start');
      if (phase.startsWith('click-')) {
        const target = phase.endsWith('away') ? 'other.js' : 'file.js';
        const point = await evaluate(`(() => {
          const label = [...document.querySelectorAll('.tab .label-name')].find(label => label.textContent === ${JSON.stringify(target)});
          const rect = label.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        })()`);
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
      }
      if (phase.startsWith('key-')) {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 2 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 2 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17 });
      }
      await signals.wait(name + '-done', 10000);
      const frames = await evaluate('window.presentationRecording = false; window.presentationFrames');
      recordings[name] = frames;
      if (blameLayout === 'inline') {
        assert.ok(frames.every(frame => !frame.held), 'inline mode must never freeze the workbench');
        assert.deepEqual(await evaluate("Object.keys(globalThis).filter(key => key.startsWith('gitToolsGutters_'))"), [], 'inline mode must not install internal editor overrides');
        if (name === 'false-save') {
          const screenshot = await send('Page.captureScreenshot', { format: 'png' });
          fs.writeFileSync(root + '/inline.png', Buffer.from(screenshot.data, 'base64'));
        }
      }
      console.log(name, JSON.stringify(frames.filter((f, i) => !i || JSON.stringify(f) !== JSON.stringify(frames[i - 1]))));
      signals.send(name + '-inspected');
    }
  }
  if (blameLayout === 'inline') {
    for (const mode of ['gutter', 'inline']) {
      await signals.wait(`mode-${mode}-ready`, 10000);
      const layout = await evaluate(`(() => {
        const editor = [...document.querySelectorAll('.part.editor .monaco-editor')].find(e => e.getBoundingClientRect().width && e.querySelector('.view-line'));
        const decode = value => decodeURIComponent(value.replace(/%(?![0-9a-f]{2})/gi, '%25'));
        return {
          nativeLabels: [...editor.querySelectorAll('.cgmr')].filter(e => decode(getComputedStyle(e).backgroundImage).includes('<text')).length,
          inlineLabels: [...editor.querySelectorAll('.view-line span')].filter(e => parseFloat(getComputedStyle(e, '::before').width) > 100 && getComputedStyle(e, '::before').content !== 'none').length,
          internalServices: Object.keys(globalThis).filter(key => key.startsWith('gitToolsGutters_')).length,
          numberTransform: getComputedStyle(editor.querySelector('.line-numbers')).transform,
        };
      })()`);
      console.log('mode-' + mode, JSON.stringify(layout));
      if (mode === 'inline') await checkInlineRows();
      const screenshot = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(root + `/mode-${mode}.png`, Buffer.from(screenshot.data, 'base64'));
      assert.equal(layout.nativeLabels > 0, mode === 'gutter', 'switching must replace the annotation layout');
      assert.equal(layout.inlineLabels > 0, mode === 'inline', 'switching must retire the previous decorations');
      if (mode === 'inline') {
        assert.equal(layout.internalServices, 0, 'switching to inline must dispose internal editor overrides');
        assert.equal(layout.numberTransform, 'none', 'switching to inline must restore line-number positioning');
      }
      signals.send(`mode-${mode}-inspected`);
    }
  }
  if (blameLayout === 'inline') {
    for (const name of ['jetbrains', 'relative', 'absolute']) {
      await signals.wait(`height-${name}-ready`, 10000);
      await checkInlineRows();
      const screenshot = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(root + `/height-${name}.png`, Buffer.from(screenshot.data, 'base64'));
      signals.send(`height-${name}-inspected`);
    }
  }
  fs.writeFileSync(root + '/frames.json', JSON.stringify(recordings, null, 2));
  await signals.wait('finished', 5000);
  for (const autoHide of switchesOnly ? [] : [true, false]) {
    const edit = recordings[`${autoHide}-edit`];
    assert.ok(edit.every(f => f.labels > 0), `autoHide=${autoHide}: edited blame must be replaced without an empty gutter`);
    if (autoHide) assert.notEqual(edit[0].firstLabel, edit.at(-1).firstLabel, 'the edit must actually replace the first line attribution');
    const save = recordings[`${autoHide}-save`];
    assert.ok(save.length > 5 && save[0].labels > 0, 'saving must be sampled with blame visible');
    assert.ok(save.every(f => f.labels > 0), `autoHide=${autoHide}: saving must never leave an empty blame gutter`);
    for (const phase of switches) {
      const frames = recordings[`${autoHide}-${phase}`];
      const target = frames.at(-1);
      assert.equal(target.tab, phase.endsWith('away') ? 'other.js' : 'file.js', 'the input must switch to the intended tab');
      assert.notEqual(frames[0].tab, target.tab, 'recording must start before the tab changes');
      assert.equal(target.sidebar, !autoHide || phase.endsWith('away'), 'sidebar visibility must follow the selected mode and tab');
      const stable = f => f.offset === target.offset && f.labels === target.labels && f.left === target.left && f.sidebar === target.sidebar && JSON.stringify(f.geometry) === JSON.stringify(target.geometry);
      if (blameLayout === 'gutter') {
        assert.ok(frames.filter(f => f.tab === target.tab && !f.held).every(stable),
          `autoHide=${autoHide}: ${phase} must display the target editor with its final gutter immediately`);
      } else {
        assert.equal(target.offset, frames[0].offset, 'inline blame must not resize the gutter');
        assert.equal(target.labels > 0, phase.endsWith('back'), 'only the blame tab should show annotations');
        assert.ok(frames.slice(-3).every(stable), 'ordinary inline updates must settle into the expected layout');
      }
    }
  }
  console.log(`${blameLayout}: save and tab-switch presentation regressions passed in both sidebar modes.`);
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { socket?.close(); child.kill(); });
