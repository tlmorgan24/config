const fs = require('node:fs/promises');
const path = require('node:path');
const { git } = require('../git/commands');

async function head(root) {
  return (await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch((error) => {
    if (error.code === 1) {
      return '';
    }
    throw error;
  })).trim();
}

const changed = () => Object.assign(new Error('History session discarded'), {
  code: 'HISTORY_CHANGED',
});

async function discardSnapshots(storage, root) {
  if (!storage || !root) {
    return;
  }
  const names = await fs.readdir(storage).catch((error) => {
    if (error.code === 'ENOENT') {
      return [];
    }
    throw error;
  });

  for (const name of names.filter((name) => name.endsWith('.json'))) {
    const file = path.join(storage, name);
    const session = JSON.parse(await fs.readFile(file, 'utf8'));

    if (session.root === root) {
      await fs.rm(file, { force: true });
      await fs.rm(`${file}.tmp`, { force: true });
    }
  }
}

function watchHeads(vscode, context, onChange) {
  const extension = vscode.extensions?.getExtension('vscode.git');

  if (!extension) {
    return;
  }
  void extension.activate().then((extension) => {
    const api = extension.getAPI(1);
    const watch = (repository) => {
      let previous = repository.state.HEAD?.commit;
      const root = repository.rootUri?.fsPath;
      const canonical = root && fs.realpath(root).catch(() => root);

      context.subscriptions.push(repository.state.onDidChange(() => {
        const next = repository.state.HEAD?.commit;

        if (next !== previous) {
          previous = next;
          if (canonical) {
            return canonical.then(onChange).catch((error) => console.error(error));
          } else {
            return onChange(undefined);
          }
        }
      }));
    };

    api.repositories.forEach(watch);
    context.subscriptions.push(api.onDidOpenRepository(watch));
  }).catch(() => {});
}

module.exports = { head, changed, discardSnapshots, watchHeads };
