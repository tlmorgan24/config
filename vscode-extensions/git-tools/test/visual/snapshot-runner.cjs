const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { inflateSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const install = require('../../src/layout/snapshot-renderer');

// Compare decoded pixels, independently of PNG compression and metadata.
function pixels(png) {
  let width;
  let height;
  let channels;
  const chunks = [];

  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);

    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 8);
      assert.equal(data[12], 0);
      assert.ok(data[9] === 2 || data[9] === 6);
      channels = data[9] === 2 ? 3 : 4;
    }
    if (type === 'IDAT') {
      chunks.push(data);
    }
    offset += length + 12;
  }

  const source = inflateSync(Buffer.concat(chunks));
  const stride = width * channels;
  const raw = Buffer.alloc(height * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const x = Math.abs(p - a);
    const y = Math.abs(p - b);
    const z = Math.abs(p - c);

    return x <= y && x <= z ? a : y <= z ? b : c;
  };

  for (let row = 0; row < height; row++) {
    const filter = source[row * (stride + 1)];

    assert.ok(filter <= 4);

    for (let column = 0; column < stride; column++) {
      const index = row * stride + column;
      const a = column >= channels ? raw[index - channels] : 0;
      const b = row ? raw[index - stride] : 0;
      const c = row && column >= channels ? raw[index - stride - channels] : 0;

      raw[index] =
        source[row * (stride + 1) + column + 1] +
        (filter === 1
          ? a
          : filter === 2
            ? b
            : filter === 3
              ? Math.floor((a + b) / 2)
              : filter === 4
                ? paeth(a, b, c)
                : 0);
    }
  }

  const rgb = channels === 3 ? raw : Buffer.alloc(width * height * 3);

  if (channels === 4) {
    for (let pixel = 0; pixel < width * height; pixel++) {
      raw.copy(rgb, pixel * 3, pixel * 4, pixel * 4 + 3);
    }
  }

  return `${width}x${height}:` + createHash('sha256').update(rgb).digest('hex');
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blame-snapshot-headless-'));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

fs.copyFileSync(
  path.join(__dirname, 'support/snapshot-fixture.html'),
  path.join(root, 'fixture.html'),
);

let child;
let socket;
let recording;
let serial = 0;
const pending = new Map();

(async () => {
  const log = fs.openSync(path.join(root, 'chrome.log'), 'w');

  child = spawn(
    process.env.CHROME_EXECUTABLE || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    [
      '--headless=new',
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--window-size=1280,800',
      '--remote-debugging-port=0',
      '--user-data-dir=' + path.join(root, 'profile'),
      pathToFileURL(path.join(root, 'fixture.html')).href,
    ],
    { stdio: ['ignore', log, log] },
  );
  child.on('error', (error) => {
    throw error;
  });
  let page;

  for (let attempt = 0; attempt < 100 && !page; attempt++) {
    try {
      const port = Number(
        fs.readFileSync(path.join(root, 'profile/DevToolsActivePort'), 'utf8').split('\n')[0],
      );

      page = (
        await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json())
      ).find((item) => item.type === 'page');
    } catch {}

    if (!page) {
      await pause(100);
    }
  }

  assert.ok(page, 'headless Chrome must start');
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++serial;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Timed out: ' + method));
      }, 5000);

      pending.set(id, (result) => {
        clearTimeout(timer);
        if (result.error) {
          reject(new Error(result.error.message));
        } else {
          resolve(result.result);
        }
      });
      socket.send(JSON.stringify({ id, method, params }));
    });

  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);

    if (message.method === 'Page.screencastFrame') {
      if (recording) {
        recording.push(Buffer.from(message.params.data, 'base64'));
      }
      socket.send(
        JSON.stringify({
          id: ++serial,
          method: 'Page.screencastFrameAck',
          params: { sessionId: message.params.sessionId },
        }),
      );
    }
    if (pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  };
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });

    assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));

    return result.result.value;
  };

  for (let attempt = 0; attempt < 100; attempt++) {
    if (await evaluate('typeof window.applyLayout === "function"')) {
      break;
    }
    await pause(20);
  }

  await evaluate(`(${install.toString()})('headless')`);
  await evaluate('document.fonts.ready');
  const shot = async () =>
    Buffer.from(
      (
        await send('Page.captureScreenshot', {
          format: 'png',
          fromSurface: true,
          captureBeyondViewport: false,
        })
      ).data,
      'base64',
    );
  let total = 0;

  for (let round = 0; round < 8; round++) {
    const before = await shot();

    recording = [];
    await send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
    const token = await evaluate('gitToolsSnapshot_headless.begin()');

    await evaluate(`applyLayout(${round % 2 === 0})`);
    const held = await shot();

    assert.equal(pixels(held), pixels(before), `toggle ${round}: the old frame must remain intact`);
    await evaluate(`gitToolsSnapshot_headless.end(${token})`);
    await pause(150);
    const after = await shot();

    await send('Page.stopScreencast');
    const expected = new Set([pixels(before), pixels(after)]);

    for (let index = 0; index < recording.length; index++) {
      if (!expected.has(pixels(recording[index]))) {
        fs.writeFileSync(path.join(root, `unexpected-${round}-${index}.png`), recording[index]);
        throw new Error(
          `toggle ${round}: capture/reveal exposed an intermediate frame; inspect ${root}`,
        );
      }
    }

    total += recording.length;
    fs.writeFileSync(path.join(root, `before-${round}.png`), before);
    fs.writeFileSync(path.join(root, `after-${round}.png`), after);
  }

  console.log(
    `Passed 8 headless capture/reveal cycles: ${total} compositor frames contain only the old or completed layout.`,
  );
  console.log('Captured evidence: ' + root);
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    socket?.close();
    child?.kill();
  });
