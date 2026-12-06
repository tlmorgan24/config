const { createRequire } = require('node:module');
const sourceRequire = createRequire(
  require('node:path').resolve(__dirname, '../../../src/layout/snapshot.js'),
);
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { debuggingPort } = require('../../../src/layout/snapshot');
const vm = require('node:vm');

async function harness({ configured = true, failRelease = false, otherWindows = false } = {}) {
  const requests = [];
  const warnings = [];
  const sockets = [];
  let reads = 0;
  let now = 0;

  class Socket {
    constructor(url) {
      this.url = url;
      this.listeners = {};
      sockets.push(this);
      queueMicrotask(() => this.emit('open'));
    }
    addEventListener(name, handler) {
      this.listeners[name] = handler;
    }
    emit(name, event) {
      this.listeners[name]?.(event);
    }
    close() {
      this.emit('close');
    }
    send(text) {
      const request = JSON.parse(text);

      requests.push(request);
      const expression = request.params.expression || '';
      let result = {};

      if (request.method === 'Runtime.evaluate') {
        if (expression.includes('getComputedStyle')) {
          assert.ok(
            !expression.includes('requestAnimationFrame'),
            'other windows must not need animation frames',
          );
          if (this.url.endsWith('/broken')) {
            queueMicrotask(() => this.emit('close'));
            return;
          }
          result = { result: { value: !this.url.endsWith('/background') } };
        } else if (expression.endsWith('.begin()')) {
          result = { result: { value: 1 } };
        } else if (expression.includes('.end(')) {
          result = failRelease
            ? { exceptionDetails: { text: 'Renderer release failed' } }
            : { result: { value: true } };
        } else {
          result = { result: {} };
        }
      } else if (request.method === 'Page.getFrameTree') {
        result = { frameTree: { frame: { id: 'main' } } };
      } else if (request.method === 'Page.createIsolatedWorld') {
        result = { executionContextId: 1 };
      }
      queueMicrotask(() =>
        this.emit('message', { data: JSON.stringify({ id: request.id, result }) }),
      );
    }
  }

  const sandbox = {
    exports: {},
    process: { env: {} },
    Date: { now: () => now },
    setTimeout,
    clearTimeout,
    URL,
    AbortSignal,
    WebSocket: Socket,
    fetch: async () => ({
      ok: true,
      json: async () =>
        (otherWindows ? ['broken', 'background', 'current'] : ['current']).map((name) => ({
          type: 'page',
          url: 'vscode-file://workbench',
          webSocketDebuggerUrl: `ws://127.0.0.1:54321/${name}`,
        })),
    }),
    require: (id) =>
      id === 'node:fs/promises'
        ? {
            async readFile() {
              reads++;
              if (configured) {
                return '54321\n';
              }
              throw Object.assign(new Error('Missing'), { code: 'ENOENT' });
            },
          }
        : sourceRequire(id),
  };

  vm.runInNewContext(
    await fs.readFile(path.join(__dirname, '../../../src/layout/snapshot.js'), 'utf8'),
    sandbox,
  );
  const api = sandbox.exports.create(
    {
      Range: class {},
      window: {
        activeTextEditor: { document: { lineCount: 1 }, setDecorations() {} },
        createTextEditorDecorationType: () => ({ dispose() {} }),
        showWarningMessage: (message) => warnings.push(message),
      },
    },
    { globalStorageUri: { fsPath: '/test/profile/globalStorage/extension' } },
  );

  return {
    api,
    requests,
    warnings,
    sockets,
    reads: () => reads,
    advance: (ms) => {
      now += ms;
    },
  };
}

test('unconfigured snapshots are remembered for the session', async (t) => {
  const h = await harness({ configured: false });

  t.after(() => h.api.dispose());
  await (
    await h.api.freeze()
  )();
  const reads = h.reads();

  await (
    await h.api.freeze()
  )();
  assert.equal(h.reads(), reads);
  assert.equal(h.warnings.length, 1);
});

test('idle preparation connects without covering the window and the first toggle reuses it', async (t) => {
  const h = await harness();

  t.after(() => h.api.dispose());
  await h.api.prepare();
  assert.equal(
    h.requests.some((request) => request.params.expression?.endsWith('.begin()')),
    false,
  );
  assert.equal(h.sockets.length, 1);
  await (
    await h.api.freeze()
  )();
  assert.equal(h.sockets.length, 1);
});

test('release errors preserve the caller and apply a retry delay', async (t) => {
  const h = await harness({ failRelease: true });

  t.after(() => h.api.dispose());
  await assert.doesNotReject(async () => (await h.api.freeze())());
  assert.match(h.warnings[0], /Renderer release failed/);
  const reads = h.reads();

  await (
    await h.api.freeze()
  )();
  assert.equal(h.reads(), reads);
  h.advance(30001);
  await (
    await h.api.freeze()
  )();
  assert.ok(h.reads() > reads);
});

test('overlapping blame and diff transitions share one capture until both release', async (t) => {
  const h = await harness();

  t.after(() => h.api.dispose());
  const [blame, diff] = await Promise.all([h.api.freeze(), h.api.freeze()]);
  const count = (name) =>
    h.requests.filter((request) => request.params.expression?.includes(name)).length;

  assert.equal(count('.begin()'), 1);
  await blame();
  await blame();
  assert.equal(count('.end('), 0);
  await diff();
  assert.equal(count('.end('), 1);
});

test('window discovery skips disconnected and background windows', async (t) => {
  const h = await harness({ otherWindows: true });

  t.after(() => h.api.dispose());
  await (
    await h.api.freeze()
  )();
  assert.equal(h.warnings.length, 0);
  assert.equal(h.sockets.length, 3);
  assert.ok(h.requests.some((request) => request.params.expression?.endsWith('.begin()')));
});

test('endpoint discovery follows the active profile back to its random port', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'blame-port-'));

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'DevToolsActivePort'), '54321\n/devtools/browser/test\n');
  const context = {
    globalStorageUri: { fsPath: path.join(root, 'User/profiles/custom/globalStorage/extension') },
  };

  assert.equal(await debuggingPort(context), 54321);
});

test('an invalid stale port cannot be used as a debugging endpoint', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'blame-port-'));

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'DevToolsActivePort'), '-1\n');
  // A valid ancestor takes precedence over a malformed nested discovery file.
  await fs.mkdir(path.join(root, 'User'));
  await fs.writeFile(path.join(root, 'User/DevToolsActivePort'), '70000\n');
  await fs.writeFile(path.join(root, 'DevToolsActivePort'), '54322\n');
  assert.equal(
    await debuggingPort({
      globalStorageUri: { fsPath: path.join(root, 'User/globalStorage/extension') },
    }),
    54322,
  );
});
