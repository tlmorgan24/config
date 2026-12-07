const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const installSnapshot = require('./snapshot-renderer');

function portNumber(value) {
  const port = Number(value);

  return Number.isInteger(port) && port > 0 && port < 65536 ? port : undefined;
}

async function debuggingPort(context) {
  const visited = new Set();

  for (const location of [
    context.globalStorageUri?.fsPath,
    context.logUri?.fsPath,
    process.env.VSCODE_PORTABLE && path.join(process.env.VSCODE_PORTABLE, 'user-data'),
  ]) {
    if (!location) {
      continue;
    }

    for (
      let directory = path.resolve(location);
      !visited.has(directory);
      directory = path.dirname(directory)
    ) {
      visited.add(directory);

      try {
        const port = portNumber(
          (await fs.readFile(path.join(directory, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0],
        );

        if (port) {
          return port;
        }
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') {
          throw error;
        }
      }

      if (path.dirname(directory) === directory) {
        break;
      }
    }
  }

  const argv = process.env.VSCODE_PORTABLE
    ? path.join(process.env.VSCODE_PORTABLE, 'argv.json')
    : path.join(os.homedir(), '.vscode/argv.json');

  try {
    const text = (await fs.readFile(argv, 'utf8')).replace(
      /"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
      (token) => (token.startsWith('"') ? token : ' '),
    );
    const match = /"remote-debugging-port"\s*:\s*"(\d+)"/.exec(text);
    const port = match && portNumber(match[1]);

    if (port) {
      return port;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }

  throw Object.assign(
    new Error(
      'Layout snapshots need a full VS Code restart after configuring the local debugging port',
    ),
    { code: 'SNAPSHOTS_NOT_CONFIGURED' },
  );
}

function connect(url, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const pending = new Map();
    let serial = 0;
    let closed = false;
    const timer = setTimeout(() => {
      reject(new Error('The renderer connection timed out'));
      socket.close();
    }, timeoutMs);

    timer.unref?.();
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('Cannot connect to the VS Code renderer'));
    });
    socket.addEventListener('close', () => {
      closed = true;
      clearTimeout(timer);
      reject(new Error('The VS Code renderer disconnected'));

      for (const request of pending.values()) {
        clearTimeout(request.timer);
        request.reject(new Error('The VS Code renderer disconnected'));
      }

      pending.clear();
    });
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      const request = pending.get(message.id);

      if (!request) {
        return;
      }
      pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) {
        request.reject(new Error(message.error.message));
      } else {
        request.resolve(message.result);
      }
    });
    socket.addEventListener('open', () => {
      clearTimeout(timer);
      resolve({
        get closed() {
          return closed;
        },
        send(method, params = {}, timeoutMs = 5000) {
          return new Promise((accept, fail) => {
            if (closed) {
              return fail(new Error('The VS Code renderer disconnected'));
            }
            const id = ++serial;
            const timeout = setTimeout(() => {
              pending.delete(id);
              fail(new Error(`Renderer request timed out: ${method}`));
            }, timeoutMs);

            timeout.unref?.();
            pending.set(id, { resolve: accept, reject: fail, timer: timeout });
            socket.send(JSON.stringify({ id, method, params }));
          });
        },
        close() {
          socket.close();
        },
      });
    });
  });
}

exports.debuggingPort = debuggingPort;
exports.create = (vscode, context) => {
  const nonce = randomUUID().replaceAll('-', '');
  const key = `gitToolsSnapshot_${nonce}`;
  const guttersKey = `gitToolsGutters_${nonce}`;
  let marker;
  let connection;
  let connecting;
  let world;
  let disposed = false;
  let warned = false;
  let retryAfter = 0;
  let held;
  let gutters;
  let guttersFailed = false;
  let documentsSignature;

  function unavailable(error) {
    retryAfter = error.code === 'SNAPSHOTS_NOT_CONFIGURED' ? Infinity : Date.now() + 30000;
    connection?.close();
    connection = undefined;
    if (!disposed && !warned) {
      warned = true;
      console.error('Layout snapshots are inactive:', error);
    }
  }

  async function evaluate(client, expression, contextId, timeoutMs) {
    const result = await client.send(
      'Runtime.evaluate',
      { expression, contextId, awaitPromise: true, returnByValue: true },
      timeoutMs,
    );

    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description || result.exceptionDetails.text,
      );
    }

    return result.result.value;
  }

  async function renderer() {
    if (disposed) {
      throw new Error('The layout snapshot has been disposed');
    }
    if (connection && !connection.closed) {
      return connection;
    }
    if (connecting) {
      return connecting;
    }
    connecting = (async () => {
      const port = await debuggingPort(context);

      marker ||= vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: `transparent; .monaco-workbench:has(&) { --git-tools-window-${nonce}: ${nonce}; }`,
      });
      const editor = vscode.window.activeTextEditor;

      if (editor) {
        editor.setDecorations(marker, [new vscode.Range(0, 0, editor.document.lineCount - 1, 0)]);
      }
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(3000),
      });

      if (!response.ok) {
        throw new Error('Cannot discover the VS Code renderer');
      }
      const pages = await response.json();
      const failed = new Set();
      // Decoration delivery is asynchronous. Retry synchronous probes without
      // depending on animation frames in unrelated, possibly suspended windows.
      for (let attempt = 0; attempt < 8; attempt++) {
        for (const page of pages.filter(
          (page) => page.type === 'page' && page.url.includes('workbench'),
        )) {
          if (failed.has(page)) {
            continue;
          }
          let candidate;

          try {
            const url = new URL(page.webSocketDebuggerUrl);

            if (
              !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
              Number(url.port) !== port ||
              url.protocol !== 'ws:'
            ) {
              continue;
            }
            candidate = await connect(url.href, 500);
            const current = await evaluate(
              candidate,
              `(() => {
              const root = document.querySelector('.monaco-workbench');
              return !!root && getComputedStyle(root).getPropertyValue('--git-tools-window-${nonce}').trim() === ${JSON.stringify(nonce)};
            })()`,
              undefined,
              250,
            );

            if (!current) {
              continue;
            }
            const tree = await candidate.send('Page.getFrameTree');
            const isolated = await candidate.send('Page.createIsolatedWorld', {
              frameId: tree.frameTree.frame.id,
              worldName: key,
            });

            world = isolated.executionContextId;
            await evaluate(
              candidate,
              `(${installSnapshot.toString()})(${JSON.stringify(nonce)})`,
              world,
            );
            connection = candidate;

            return connection;
          } catch {
            // One unavailable window must not prevent discovery of this window.
            failed.add(page);
          } finally {
            if (candidate !== connection) {
              candidate?.close();
            }
          }
        }

        await new Promise((resolve) => setTimeout(resolve, 20));
      }

      throw new Error('Cannot identify this VS Code window for the blame snapshot');
    })().finally(() => {
      connecting = undefined;
    });

    return connecting;
  }

  async function capture() {
    if (disposed || Date.now() < retryAfter) {
      return async () => {};
    }
    let client;
    let token;

    try {
      client = await renderer();
      token = await evaluate(client, `globalThis[${JSON.stringify(key)}].begin()`, world);
    } catch (error) {
      unavailable(error);
      return async () => {};
    }

    return async () => {
      try {
        const ended = await evaluate(
          client,
          `globalThis[${JSON.stringify(key)}].end(${token})`,
          world,
        );

        if (!ended) {
          throw new Error('The layout snapshot expired before layout completed');
        }
      } catch (error) {
        // Snapshot failures must never turn a successful blame or diff into an error.
        await evaluate(client, `globalThis[${JSON.stringify(key)}]?.dispose()`, world, 250).catch(
          () => {},
        );
        unavailable(error);
      }
    };
  }

  return {
    async setBlameDocuments(documents) {
      if (disposed || guttersFailed || Date.now() < retryAfter) return false;
      try {
        const client = await renderer();
        gutters ||= require('./editor-service').install(client, vscode, guttersKey);
        await gutters;
        const signature = JSON.stringify(documents);
        if (signature !== documentsSignature) {
          await evaluate(client, `globalThis[${JSON.stringify(guttersKey)}].setDocuments(${signature})`);
          documentsSignature = signature;
        }
        return true;
      } catch (error) {
        guttersFailed = true;
        console.error('Per-editor blame gutters are inactive:', error);
        return false;
      }
    },
    async prepare() {
      if (disposed || Date.now() < retryAfter) {
        return;
      }

      try {
        await renderer();
      } catch (error) {
        unavailable(error);
      }
    },
    async freeze() {
      if (held?.ending) {
        await held.ending;
      }
      if (!held) {
        held = { ready: capture(), users: 0 };
      }
      const session = held;

      session.users++;
      const release = await session.ready;
      let released = false;

      return async () => {
        if (released) {
          return;
        }
        released = true;
        if (--session.users) {
          return;
        }
        session.ending = release();

        try {
          await session.ending;
        } finally {
          if (held === session) {
            held = undefined;
          }
        }
      };
    },
    async dispose() {
      disposed = true;
      if (connecting) {
        await connecting.catch(() => {});
      }

      try {
        if (connection && !connection.closed) {
          await evaluate(connection, `globalThis[${JSON.stringify(guttersKey)}]?.dispose()`);
          await evaluate(connection, `globalThis[${JSON.stringify(key)}]?.dispose()`, world);
        }
      } catch {
        // A closing renderer can disconnect before acknowledging disposal.
      } finally {
        connection?.close();
        marker?.dispose();
      }
    },
  };
};
