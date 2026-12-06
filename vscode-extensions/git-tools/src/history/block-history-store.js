const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { ReplacementForest, predecessor } = require('./block-history');
const { git } = require('../git/blame');

async function head(root) {
  return (
    await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch((error) => {
      if (error.code === 1) {
        return '';
      }
      throw error;
    })
  ).trim();
}

async function readDisk(file) {
  if (!(await fs.lstat(file)).isFile()) {
    throw new Error('Block history requires a regular file.');
  }
  const bytes = await fs.readFile(file);
  const decoded = bytes.toString('utf8');

  if (decoded.includes('\0') || !Buffer.from(decoded).equals(bytes)) {
    throw new Error('Block history supports UTF-8 text files only.');
  }

  return {
    text: decoded.replace(/^\uFEFF/, ''),
    bom: decoded.startsWith('\uFEFF') ? '\uFEFF' : '',
  };
}

class BlockHistoryStore {
  constructor(storage) {
    this.storage = storage && path.join(storage, 'blame-history');
    this.models = new Map();
    this.checked = new Set();
  }

  filename(file) {
    return (
      this.storage &&
      path.join(this.storage, `${createHash('sha256').update(file).digest('hex')}.json`)
    );
  }

  async write(file, value) {
    const target = this.filename(file);

    if (!target) {
      return;
    }
    if (!value) {
      await fs.rm(target, { force: true });
      await fs.rm(`${target}.tmp`, { force: true });

      return;
    }
    await fs.mkdir(this.storage, { mode: 0o700, recursive: true });
    await fs.writeFile(`${target}.tmp`, JSON.stringify(value), { mode: 0o600 });
    await fs.rename(`${target}.tmp`, target);
  }

  async get(document) {
    const file = document.uri.fsPath;

    if (!this.checked.has(file)) {
      const target = this.filename(file);
      let saved;

      if (target) {
        try {
          saved = JSON.parse(await fs.readFile(target, 'utf8'));
        } catch (error) {
          if (error.code !== 'ENOENT') {
            throw error;
          }
        }
      }
      if (saved) {
        if (saved.file !== file) {
          throw new Error('The block history belongs to another file.');
        }
        const disk = (await readDisk(file)).text;
        const text = document.getText();
        let forest = new ReplacementForest(saved.roots);

        if (saved.pending) {
          const next = new ReplacementForest(saved.pending);

          if (next.text() === text && next.disk() === disk) {
            forest = next;
          } else if (forest.text() !== text || forest.disk() !== disk) {
            throw new Error(
              `An interrupted block replacement needs recovery. Its snapshot is saved in ${target}`,
            );
          }
        }
        const model = { root: saved.root, head: saved.head, forest };

        this.models.set(file, model);
        if (saved.pending) {
          await this.commit(file, model, forest);
        }
      }
      this.checked.add(file);
    }

    return this.models.get(file);
  }

  async ensure(document, data) {
    let model = await this.get(document);

    if (!model) {
      const forest = await ReplacementForest.create(
        document.getText(),
        (await readDisk(document.uri.fsPath)).text,
        data.lines,
      );
      // Resolve local blocks once, so snapshots never retain an unrelated full-file
      // working copy merely as context for a future range lookup.
      for (const { node } of forest.leaves()) {
        if (!node.working) {
          continue;
        }
        node.localBefore = await predecessor(data.root, node);
        delete node.working;
      }

      model = { root: data.root, head: await head(data.root), forest };
      this.models.set(document.uri.fsPath, model);
    }

    return model;
  }

  async current(model) {
    if (model.interrupted) {
      throw new Error('Reload VS Code to recover the interrupted block replacement.');
    }
    if ((await head(model.root)) !== model.head) {
      throw new Error(
        'HEAD has changed. Return to the starting commit to continue this block history.',
      );
    }
  }

  async discardEdits(document) {
    const model = this.models.get(document.uri.fsPath);

    if (!model || model.interrupted || model.forest.text() === document.getText()) {
      return;
    }
    const filename = path.relative(model.root, document.uri.fsPath).split(path.sep).join('/');
    const lines = document
      .getText()
      .split('\n')
      .map((_, line) => ({
        commit: '0'.repeat(40),
        filename,
        originalLine: line,
        line,
      }));

    await this.reconcile(document, { lines });
  }

  async reconcile(document, data) {
    const model = await this.get(document);

    if (!model) {
      return;
    }
    const version = document.version;
    const text = document.getText();

    await this.current(model);
    const disk = (await readDisk(document.uri.fsPath)).text;

    if (model.forest.text() === text && model.forest.disk() === disk) {
      return model.forest;
    }
    const forest = new ReplacementForest(JSON.parse(JSON.stringify(model.forest.roots)));

    await forest.reconcile(text, disk, data.lines);

    for (const { node } of forest.leaves()) {
      if (node.localBefore) {
        delete node.working;
      }
    }

    if (document.version !== version) {
      return;
    }
    await this.commit(document.uri.fsPath, model, forest);

    return forest;
  }

  async prepare(file, model, forest) {
    await this.write(file, {
      file,
      root: model.root,
      head: model.head,
      roots: model.forest.roots,
      pending: forest.roots,
    });
  }

  async commit(file, model, forest) {
    await this.write(
      file,
      forest.active()
        ? {
            file,
            root: model.root,
            head: model.head,
            roots: forest.roots,
          }
        : undefined,
    );
    model.forest = forest;
  }
}

module.exports = { BlockHistoryStore, readDisk };
