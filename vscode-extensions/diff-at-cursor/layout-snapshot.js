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
  for (const location of [context.globalStorageUri?.fsPath, context.logUri?.fsPath,
    process.env.VSCODE_PORTABLE && path.join(process.env.VSCODE_PORTABLE, 'user-data')]) {
    if (!location) continue;
    for (let directory = path.resolve(location); !visited.has(directory); directory = path.dirname(directory)) {
      visited.add(directory);
      try {
        const port = portNumber((await fs.readFile(path.join(directory, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0]);
        if (port) return port;
      } catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error; }
      if (path.dirname(directory) === directory) break;
    }
  }
  const argv = process.env.VSCODE_PORTABLE ? path.join(process.env.VSCODE_PORTABLE, 'argv.json') : path.join(os.homedir(), '.vscode/argv.json');
  try {
    const text = (await fs.readFile(argv, 'utf8')).replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
      token => token.startsWith('"') ? token : ' ');
    const match = /"remote-debugging-port"\s*:\s*"(\d+)"/.exec(text);
    const port = match && portNumber(match[1]);
    if (port) return port;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  throw new Error('The blame snapshot needs a full VS Code restart after configuring its local debugging port');
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url), pending = new Map();
    let serial = 0, closed = false;
    const timer = setTimeout(() => { reject(new Error('The renderer connection timed out')); socket.close(); }, 3000);
    timer.unref?.();
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Cannot connect to the VS Code renderer')); });
    socket.addEventListener('close', () => {
      closed = true;
      clearTimeout(timer);
      for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('The VS Code renderer disconnected')); }
      pending.clear();
    });
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data), request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    });
    socket.addEventListener('open', () => {
      clearTimeout(timer);
      resolve({
        get closed() { return closed; },
        send(method, params = {}) {
          return new Promise((accept, fail) => {
            if (closed) return fail(new Error('The VS Code renderer disconnected'));
            const id = ++serial;
            const timeout = setTimeout(() => { pending.delete(id); fail(new Error(`Renderer request timed out: ${method}`)); }, 5000);
            timeout.unref?.();
            pending.set(id, { resolve: accept, reject: fail, timer: timeout });
            socket.send(JSON.stringify({ id, method, params }));
          });
        },
        close() { socket.close(); },
      });
    });
  });
}

exports.debuggingPort = debuggingPort;
exports.create = (vscode, context) => {
  const nonce = randomUUID().replaceAll('-', ''), key = `diffAtCursorSnapshot_${nonce}`;
  let marker, connection, connecting, world, disposed = false, warned = false;
  async function evaluate(client, expression, contextId) {
    const result = await client.send('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  async function renderer() {
    if (disposed) throw new Error('The blame snapshot has been disposed');
    if (connection && !connection.closed) return connection;
    if (connecting) return connecting;
    connecting = (async () => {
      const port = await debuggingPort(context);
      marker ||= vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: `transparent; .monaco-workbench:has(&) { --diff-at-cursor-window-${nonce}: ${nonce}; }`,
      });
      const editor = vscode.window.activeTextEditor;
      if (editor) editor.setDecorations(marker, [new vscode.Range(0, 0, editor.document.lineCount - 1, 0)]);
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
      if (!response.ok) throw new Error('Cannot discover the VS Code renderer');
      const pages = await response.json();
      for (const page of pages.filter(page => page.type === 'page' && page.url.includes('workbench'))) {
        const url = new URL(page.webSocketDebuggerUrl);
        if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || Number(url.port) !== port || url.protocol !== 'ws:') continue;
        const candidate = await connect(url.href);
        try {
          const current = await evaluate(candidate, `(async () => {
            for (let attempt = 0; attempt < 8; attempt++) {
              await new Promise(requestAnimationFrame);
              const root = document.querySelector('.monaco-workbench');
              const value = root && getComputedStyle(root).getPropertyValue('--diff-at-cursor-window-${nonce}').trim();
              if (value === ${JSON.stringify(nonce)}) return true;
            }
            return false;
          })()`);
          if (!current) { candidate.close(); continue; }
          const tree = await candidate.send('Page.getFrameTree');
          const isolated = await candidate.send('Page.createIsolatedWorld', { frameId: tree.frameTree.frame.id, worldName: key });
          world = isolated.executionContextId;
          await evaluate(candidate, `(${installSnapshot.toString()})(${JSON.stringify(nonce)})`, world);
          connection = candidate;
          return connection;
        } catch (error) { candidate.close(); throw error; }
      }
      throw new Error('Cannot identify this VS Code window for the blame snapshot');
    })().finally(() => { connecting = undefined; });
    return connecting;
  }
  return {
    async freeze() {
      let client, token;
      try {
        client = await renderer();
        token = await evaluate(client, `globalThis[${JSON.stringify(key)}].begin()`, world);
      } catch (error) {
        if (disposed) throw error;
        if (!warned) {
          warned = true;
          void vscode.window.showWarningMessage(`Blame snapshots are inactive: ${error.message}. Basic blame remains available.`);
        }
        return async () => {};
      }
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        const ended = await evaluate(client, `globalThis[${JSON.stringify(key)}].end(${token})`, world);
        if (!ended) throw new Error('The blame snapshot expired before layout completed');
      };
    },
    async dispose() {
      disposed = true;
      if (connecting) await connecting.catch(() => {});
      try {
        if (connection && !connection.closed) await evaluate(connection, `globalThis[${JSON.stringify(key)}]?.dispose()`, world);
      } catch {
        // A closing renderer can disconnect before acknowledging disposal.
      } finally { connection?.close(); marker?.dispose(); }
    },
  };
};
