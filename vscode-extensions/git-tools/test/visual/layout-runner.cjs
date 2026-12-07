const {
  assertMovements,
  assertGutterGeometry,
  assertWrappedBars,
} = require('./support/assertions');
const { prepareFixture } = require('./support/fixture');
const { createSignals, pause } = require('./support/signals');
const {
  measureLayout,
  startBlameRecording,
  measureWrappedBars,
  observeDiffSnapshots,
  keyboardDebug,
} = require('./support/renderer');

if (!process.argv.includes('--allow-visible-window')) {
  console.error(
    'This check opens a visible VS Code window. Use --allow-visible-window explicitly, or run test:snapshot for the headless boundary check.',
  );
  process.exit(1);
}
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blame-layout-'));
const source = path.resolve(__dirname, '../..');
const rounds = process.argv.includes('--keyboard-only') ? 0 : 18;

prepareFixture(source, root, { profile: process.argv.includes('--profile') });

console.log('Layout screenshots and measurements: ' + root);
const signals = createSignals(root);
let child;
let ws;

(async () => {
  execFileSync('python3', [
    path.join(source, 'scripts/configure-runtime.py'),
    root + '/portable/argv.json',
    '--enable-snapshots',
  ]);
  let port;
  const log = fs.openSync(root + '/output.log', 'w');

  child = spawn(
    process.env.VSCODE_EXECUTABLE || '/Applications/Visual Studio Code.app/Contents/MacOS/Code',
    [
      '--user-data-dir=' + root + '/portable/user-data',
      '--extensions-dir=' + root + '/extensions',
      '--extensionDevelopmentPath=' + root,
      '--extensionTestsPath=' + root + '/test/visual/layout-scenario.js',
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-workspace-trust',
      root + '/fixture',
    ],
    {
      stdio: ['ignore', log, log],
      env: {
        ...process.env,
        BLAME_LAYOUT_CHECK_DIR: root,
        VSCODE_PORTABLE: root + '/portable',
        BLAME_LAYOUT_ROUNDS: String(rounds),
      },
    },
  );
  let page;

  for (let i = 0; i < 200; i++) {
    try {
      port = Number(
        fs.readFileSync(root + '/portable/user-data/DevToolsActivePort', 'utf8').split('\n')[0],
      );
      page = (await fetch('http://127.0.0.1:' + port + '/json').then((r) => r.json())).find(
        (p) => p.type === 'page' && p.url.includes('workbench'),
      );
    } catch {}

    if (page && fs.existsSync(root + '/snapshot-ready')) {
      break;
    }
    await pause(200);
  }

  assert.ok(
    page && fs.existsSync(root + '/snapshot-ready'),
    'test window must capture its first snapshot',
  );
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let serial = 0;
  let recordedFrames = 0;
  const pending = new Map();

  ws.onmessage = (e) => {
    const r = JSON.parse(e.data);

    if (r.method === 'Page.screencastFrame') {
      fs.writeFileSync(
        root + '/layout-frame-' + String(recordedFrames++).padStart(4, '0') + '.jpg',
        Buffer.from(r.params.data, 'base64'),
      );
      ws.send(
        JSON.stringify({
          id: ++serial,
          method: 'Page.screencastFrameAck',
          params: { sessionId: r.params.sessionId },
        }),
      );
    }
    if (pending.has(r.id)) {
      pending.get(r.id)(r);
      pending.delete(r.id);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++serial;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Timed out: ' + method));
      }, 5000);

      pending.set(id, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const frozenBefore = await send('Page.captureScreenshot', { format: 'png' });

  signals.send('snapshot-start');

  await signals.wait('snapshot-changed', 4000);

  assert.ok(
    fs.existsSync(root + '/snapshot-changed'),
    'the native layout must change behind the captured frame',
  );
  const frozenAfter = await send('Page.captureScreenshot', { format: 'png' });

  fs.writeFileSync(root + '/snapshot-before.png', Buffer.from(frozenBefore.result.data, 'base64'));
  fs.writeFileSync(root + '/snapshot-after.png', Buffer.from(frozenAfter.result.data, 'base64'));
  assert.ok(
    frozenBefore.result.data === frozenAfter.result.data,
    'the complete rendered frame must stay pixel-identical while sidebar, gutter, minimap and terminal update',
  );
  signals.send('snapshot-finish');

  await signals.wait('movement-ready', 4000);

  console.log(
    'Complete rendered frames remain pixel-identical during native layout and canvas updates.',
  );
  const expression = `(${measureLayout.toString()})()`;
  const measure = async () =>
    (await send('Runtime.evaluate', { expression, returnByValue: true })).result.result.value;
  // Let native Git and folding decorations settle before measuring toggles.
  for (let i = 0; i < 100; i++) {
    if ((await measure())?.controls.some((control) => control.classes.includes('folding'))) {
      break;
    }
    await pause(20);
  }

  for (let i = 0; i < 200; i++) {
    const ready = await send('Runtime.evaluate', {
      expression:
        "!!document.querySelector('.part.panel .xterm-screen canvas') && !!document.querySelector('.part.editor .minimap canvas')",
      returnByValue: true,
    });

    if (ready.result.result.value) {
      break;
    }
    await pause(20);
  }

  assert.equal(
    (
      await send('Runtime.evaluate', {
        expression:
          "!!document.querySelector('.part.panel .xterm-screen canvas') && !!document.querySelector('.part.editor .minimap canvas')",
        returnByValue: true,
      })
    ).result.result.value,
    true,
    'the fixture must have a visible terminal and minimap',
  );
  await pause(200);
  const movements = [];

  for (let round = 0; round < rounds; round++) {
    await signals.wait('movement-ready-' + round, 4000);

    await pause(100);

    for (let i = 0; i < 100; i++) {
      const quiet = await send('Runtime.evaluate', {
        expression:
          "[...document.querySelectorAll('.terminal-resize-overlay')].every(badge => !badge.classList.contains('visible') && Number(getComputedStyle(badge).opacity) < 0.01)",
        returnByValue: true,
      });

      if (quiet.result.result.value) {
        break;
      }
      await pause(10);
    }

    if (round === 10 || round === 14) {
      for (
        let i = 0;
        i < 100 &&
        !(await measure())?.controls.some((control) => control.classes.includes('folding'));
        i++
      ) {
        await pause(20);
      }

      await send('Page.startScreencast', {
        format: 'jpeg',
        quality: 85,
        maxWidth: 1440,
        maxHeight: 1000,
        everyNthFrame: 1,
      });
    }
    await send('Runtime.evaluate', { expression: `(${startBlameRecording.toString()})()` });
    await pause(100);
    const beforeToggle = await send('Page.captureScreenshot', { format: 'png' });

    signals.send('movement-start-' + round);
    let heldToggle;
    let heldAgain;

    for (let i = 0; i < 200 && !fs.existsSync(root + '/movement-done-' + round); i++) {
      if (!heldToggle) {
        const holding = await send('Runtime.evaluate', {
          expression: "document.documentElement.hasAttribute('data-git-tools-snapshot')",
          returnByValue: true,
        });

        if (holding.result.result.value) {
          heldToggle = await send('Page.captureScreenshot', { format: 'png' });
          heldAgain = await send('Page.captureScreenshot', { format: 'png' });
          signals.send('movement-release-' + round);
        }
      }
      await pause(10);
    }

    assert.ok(heldToggle, `toggle ${round}: the rendered frame must actually be held`);
    fs.writeFileSync(
      root + '/toggle-before-' + round + '.png',
      Buffer.from(beforeToggle.result.data, 'base64'),
    );
    fs.writeFileSync(
      root + '/toggle-held-' + round + '.png',
      Buffer.from(heldToggle.result.data, 'base64'),
    );
    assert.ok(
      heldAgain.result.data === heldToggle.result.data,
      `toggle ${round}: no sidebar gap, empty blame gutter, clipping or canvas repaint may leak through the held frame`,
    );
    assert.ok(fs.existsSync(root + '/movement-done-' + round), 'blame toggle must finish');
    await pause(400);
    if (round === 11 || round === 15) {
      await send('Page.stopScreencast');
    }
    const result = await send('Runtime.evaluate', {
      expression: 'window.blameRecording = false; window.blameFrames',
      returnByValue: true,
    });
    const frames = result.result.result.value;
    const changes = frames.filter(
      (frame, i) => !i || JSON.stringify(frame) !== JSON.stringify(frames[i - 1]),
    );

    movements.push({ round, changes });
    signals.send('movement-inspected-' + round);
  }

  fs.writeFileSync(root + '/movements.json', JSON.stringify(movements, null, 2));
  console.log('Blame transitions: ' + JSON.stringify(movements));

  assertMovements(movements);

  signals.send('movement-inspected');
  const evaluate = async (expression) =>
    (await send('Runtime.evaluate', { expression, returnByValue: true })).result.result.value;
  const press = async (key) => {
    const params = {
      key,
      code: 'Key' + key.toUpperCase(),
      modifiers: 4,
      windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0),
    };

    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...params });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
  };

  for (const key of ['b', 'd']) {
    await signals.wait('keyboard-ready-' + key, 4000);

    assert.equal(
      await evaluate("document.querySelector('.part.sidebar')?.contains(document.activeElement)"),
      true,
      'the sidebar must have keyboard focus',
    );
    const active =
      key === 'b'
        ? "[...document.querySelectorAll('.cgmr')].some(icon => getComputedStyle(icon).visibility === 'visible' && getComputedStyle(icon).backgroundImage !== 'none')"
        : "[...document.querySelectorAll('.monaco-diff-editor')].some(editor => editor.getBoundingClientRect().width > 0)";

    for (const enabled of [true, false]) {
      await press(key);
      let matched = false;

      for (let i = 0; i < 100; i++) {
        if (
          (await evaluate(active)) === enabled &&
          (await measure())?.sidebarVisible === !enabled
        ) {
          matched = true;
          break;
        }
        await pause(30);
      }

      if (!matched) {
        const debug = await send('Runtime.evaluate', {
          expression: `(${keyboardDebug.toString()})()`,
          returnByValue: true,
        });

        fs.writeFileSync(root + '/keyboard-failure.json', JSON.stringify(debug, null, 2));
      }
      assert.ok(
        matched,
        `Cmd+${key.toUpperCase()} must ${enabled ? 'open the requested view' : 'restore the editor and sidebar'}`,
      );
    }

    signals.send('keyboard-done-' + key);
  }

  console.log('Cmd+B and Cmd+D work from the focused Explorer and restore the sidebar.');

  await signals.wait('ready', 4000);

  let geometry;

  for (let i = 0; i < 100; i++) {
    geometry = await measure();
    if (
      geometry?.icons.length &&
      geometry.icons[0].right <= geometry.numbers[0]?.left &&
      geometry.numbers[0].right < geometry.code[0].left &&
      geometry.controls.some((c) => c.classes.includes('folding')) &&
      geometry.controls.some((c) => c.classes.includes('dirty-diff'))
    ) {
      break;
    }
    await pause(100);
  }

  fs.writeFileSync(root + '/geometry.json', JSON.stringify(geometry, null, 2));
  const shot = await send('Page.captureScreenshot', { format: 'png' });

  fs.writeFileSync(root + '/screenshot.png', Buffer.from(shot.result.data, 'base64'));
  console.log(JSON.stringify(geometry));
  assertGutterGeometry(geometry);

  const wrappedBars = async () => {
    const result = await send('Runtime.evaluate', {
      expression: `(${measureWrappedBars.toString()})()`,
      returnByValue: true,
    });

    assert.ok(!result.result.exceptionDetails, JSON.stringify(result.result.exceptionDetails));

    return result.result.result.value;
  };
  const coverage = await wrappedBars();

  fs.writeFileSync(root + '/wrapped-bars.json', JSON.stringify(coverage, null, 2));
  assertWrappedBars(coverage);

  console.log(
    'Age bars cover all ' + coverage.rows.length + ' wrapped rows without repeating labels.',
  );
  signals.send('scroll');

  await signals.wait('sticky-ready', 5000);

  let sticky;

  for (let i = 0; i < 100; i++) {
    sticky = await measure();
    if (sticky?.sticky.length) {
      break;
    }
    await pause(50);
  }

  assert.equal(
    sticky.stickyBackground,
    sticky.background,
    'sticky headers must share the blame background and divider',
  );
  assert.ok(sticky.sticky.length, 'fixture must exercise sticky-scroll line numbers');
  assert.ok(
    Math.abs(sticky.sticky[0].right - sticky.numbers[0].right) < 1,
    'sticky and ordinary line numbers must align',
  );
  const stickyShot = await send('Page.captureScreenshot', { format: 'png' });

  fs.writeFileSync(root + '/sticky-screenshot.png', Buffer.from(stickyShot.result.data, 'base64'));
  console.log('Sticky line numbers align at ' + sticky.sticky[0].right);
  signals.send('switch');

  await signals.wait('switched', 5000);

  const ordinary = await measure();

  assert.equal(ordinary.background, 'none', 'ordinary files must not retain the blame background');
  assert.ok(
    ordinary.code[0].left - ordinary.marginLeft < sticky.code[0].left - sticky.marginLeft - 200,
    'ordinary files must restore the normal gutter',
  );
  assert.equal(ordinary.sidebarVisible, true, 'leaving blame must restore the sidebar');
  signals.send('return');

  await signals.wait('returned', 5000);

  const returned = await measure();

  assert.equal(returned.sidebarVisible, false, 'returning to blame must hide the sidebar again');
  assert.match(
    returned.background,
    /linear-gradient/,
    'returning to blame must restore its gutter',
  );
  signals.send('inspected');

  await signals.wait('restored', 5000);

  let restored;

  for (let i = 0; i < 100; i++) {
    restored = await measure();
    if (
      restored &&
      !restored.icons.length &&
      restored.code[0].left - restored.marginLeft <
        geometry.code[0].left - geometry.marginLeft - 200
    ) {
      break;
    }
    await pause(50);
  }

  assert.equal(restored.sidebarVisible, true, 'disabling blame must restore the sidebar');
  assert.equal(
    restored.background,
    'none',
    'disabling blame must restore the normal gutter background',
  );
  assert.equal(restored.icons.length, 0, 'blame icons must be removed');
  assert.ok(
    restored.code[0].left - restored.marginLeft < geometry.code[0].left - geometry.marginLeft - 200,
    'gutter width must be restored',
  );
  await send('Runtime.evaluate', { expression: `(${observeDiffSnapshots.toString()})()` });
  signals.send('diff');

  await signals.wait('diff-ready', 5000);

  const diff = await measure();

  assert.equal(diff.sidebarVisible, false, 'entering diff must hide a visible sidebar');
  signals.send('diff-return');

  await signals.wait('diff-restored', 5000);

  const diffRestored = await measure();

  assert.equal(diffRestored.sidebarVisible, true, 'leaving diff must restore the sidebar');
  const diffSnapshots = await evaluate('diffSnapshotObserver.disconnect(); diffSnapshots');

  assert.deepEqual(
    diffSnapshots.map((event) => event.held),
    [true, false, true, false],
    'both diff directions must capture and release the rendered frame',
  );
  console.log(
    'Diff capture durations (ms): ' +
      [diffSnapshots[1].time - diffSnapshots[0].time, diffSnapshots[3].time - diffSnapshots[2].time]
        .map((ms) => Math.round(ms))
        .join(', '),
  );
  await evaluate(
    "window.diffSnapshots = []; diffSnapshotObserver.observe(document.documentElement, {attributes: true, attributeFilter: ['data-git-tools-snapshot']})",
  );
  signals.send('diff-done');

  await signals.wait('simple-done', 10000);

  assert.ok(
    fs.existsSync(root + '/simple-done'),
    'both commands must complete with automatic hiding disabled',
  );
  assert.equal(
    (await measure()).sidebarVisible,
    true,
    'both commands must leave the sidebar open without opting in',
  );
  assert.deepEqual(
    await evaluate('diffSnapshotObserver.disconnect(); diffSnapshots'),
    [],
    'both commands must bypass snapshots without opting in',
  );
  signals.send('simple-inspected');
  await signals.wait('history-ready', 10000);
  const history = await evaluate(`(() => {
    const editor = document.querySelector('.part.editor .monaco-editor');
    return {
      code: editor.querySelector('.view-lines').textContent,
      icons: [...editor.querySelectorAll('.cgmr')].map(e => ({
        svg: decodeURIComponent(getComputedStyle(e).backgroundImage.replace(/%(?![0-9a-f]{2})/gi, '%25')),
        height: e.getBoundingClientRect().height,
      })),
    };
  })()`);
  const tinted = history.icons.filter(icon => icon.svg.includes('fill-opacity='));

  fs.writeFileSync(root + '/history-measurements.json', JSON.stringify(history));
  assert.ok(tinted.length >= 3, 'historical gutter shading must cover wrapped rows and both lines');
  assert.ok(tinted.some(icon => !icon.svg.includes('<text')), 'wrapped continuation rows must retain historical shading');
  assert.ok(history.icons.some(icon => !icon.svg.includes('fill-opacity=')), 'current-file blame must retain its usual gutter background');
  assert.ok(!history.code.includes('[removed block'), 'history must not add text to the code');
  const historicalShot = await send('Page.captureScreenshot', {format: 'png'});

  fs.writeFileSync(root + '/history-gutter.png', Buffer.from(historicalShot.result.data, 'base64'));
  signals.send('history-inspected');
  await signals.wait('history-empty-ready', 5000);
  const empty = await evaluate(`(() => {
    const editor = document.querySelector('.part.editor .monaco-editor');
    return {
      code: editor.querySelector('.view-lines').textContent,
      icons: [...editor.querySelectorAll('.cgmr')].map(e => decodeURIComponent(getComputedStyle(e).backgroundImage.replace(/%(?![0-9a-f]{2})/gi, '%25'))),
    };
  })()`);

  fs.writeFileSync(root + '/history-empty-measurements.json', JSON.stringify(empty));
  assert.ok(empty.icons.some(svg => svg.includes('↪')), 'removed blocks must have a return marker in the gutter');
  assert.ok(!empty.code.includes('removed block') && !empty.code.includes('↪'), 'removed-block markers must stay out of the code');
  signals.send('history-empty-inspected');
  await signals.wait('history-done', 15000);
  console.log('Historical gutters, block restoration and automatic history resets on HEAD changes passed.');
  for (const autoHide of [false, true]) {
    for (const phase of ['blame', 'commit', 'return', 'reopened', 'reopened-working', 'reopened-file', 'historical', 'working', 'file', 'last', 'uncommitted', 'uncommitted-return']) {
      const name = autoHide + '-' + phase;
      await signals.wait('blame-diff-' + name, 10000);
      const labels = await evaluate(`(() => [...document.querySelectorAll('.part.editor .monaco-editor .cgmr')]
        .filter(icon => icon.getBoundingClientRect().width && getComputedStyle(icon).visibility === 'visible' &&
          decodeURIComponent(getComputedStyle(icon).backgroundImage.replace(/%(?![0-9a-f]{2})/gi, '%25')).includes('<text')).length)()`);
      assert.equal(labels > 0, ['blame', 'return', 'uncommitted-return'].includes(phase), name + ': only the retained blame editor may show labels');
      signals.send('blame-diff-' + name + '-inspected');
    }
  }
  await signals.wait('blame-diff-done', 5000);
  console.log('Commit, uncommitted and external historical diffs hide blame; only the blame toggle restores it.');
  console.log('Live layout, file switching, blame/diff sidebar and restoration checks passed.');
  ws.close();
})().catch((e) => {
  console.error(e);
  fs.writeFileSync(root + '/inspected', 'failed');
  ws?.close();
  child?.kill();
  process.exitCode = 1;
});
