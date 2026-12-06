const api = require('vscode');
const fs = require('node:fs');

async function timed(name, action) {
  const start = performance.now();

  try {
    return await action();
  } finally {
    fs.appendFileSync(
      require('node:path').join(process.env.BLAME_LAYOUT_CHECK_DIR, 'commands.jsonl'),
      JSON.stringify({ name, start, ms: performance.now() - start }) + '\n',
    );
  }
}

const commands = Object.create(api.commands);

Object.defineProperty(commands, 'executeCommand', {
  value: (name, ...args) => timed(name, () => api.commands.executeCommand(name, ...args)),
});
const workspace = Object.create(api.workspace);

Object.defineProperty(workspace, 'getConfiguration', {
  value: function (...args) {
    const config = api.workspace.getConfiguration(...args);

    return new Proxy(
      {},
      {
        get(target, name) {
          return name === 'update'
            ? (...values) => timed('configuration.' + values[0], () => config.update(...values))
            : config[name];
        },
      },
    );
  },
});
module.exports = Object.create(api, {
  commands: { value: commands },
  workspace: { value: workspace },
});
