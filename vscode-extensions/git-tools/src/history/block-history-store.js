const fs = require('node:fs/promises');
const path = require('node:path');
const { ReplacementForest, predecessor } = require('./block-history');
const { blame } = require('../git/blame');
const { head, changed } = require('./repository');
const { SessionCache } = require('./cache');

const validNode = (node) => node && typeof node.text === 'string' &&
  typeof node.disk === 'string' && Array.isArray(node.blame) &&
  node.blame.every((entry) => entry && /^[a-f0-9]{40,64}$/.test(entry.commit) &&
    typeof entry.filename === 'string' && Number.isInteger(entry.originalLine) && entry.originalLine >= 0) &&
  (!node.localBefore || validNode(node.localBefore)) &&
  (!node.children || (Array.isArray(node.children) && node.children.every(validNode)));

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
    this.cache = new SessionCache(this.storage);
    this.models = new Map();
    this.checked = new Set();
  }

  filename(file) {
    return this.cache.filename(file);
  }

  async write(file, value) {
    await this.cache.write(file, value);
  }

  async discard(file) {
    this.models.delete(file);
    this.checked.add(file);
    await this.write(file, undefined);
  }

  async get(document) {
    const file = document.uri.fsPath;
    const existing = this.models.get(file);

    if (existing?.stale) {
      throw changed();
    }
    if (existing && (await head(existing.root)) !== existing.head) {
      existing.stale = true;
      await this.write(file, undefined);
      this.models.delete(file);
      this.checked.add(file);
      return;
    }

    if (!this.checked.has(file)) {
      const saved = await this.cache.read(file, (value) =>
        value.file === file && typeof value.root === 'string' && typeof value.head === 'string' &&
        Array.isArray(value.roots) && value.roots.every(validNode) &&
        (!value.pending || (Array.isArray(value.pending) && value.pending.every(validNode))),
      );
      if (saved) {
        const revision = await head(saved.root).catch((error) => {
          if (['GIT_TIMEOUT', 'GIT_CANCELLED'].includes(error.code)) throw error;
          console.error('History cache:', error);
        });
        if (revision !== saved.head) {
          await this.write(file, undefined);
          this.checked.add(file);
          return;
        }
        const disk = (await readDisk(file)).text;
        const text = document.getText();
        let forest = new ReplacementForest(saved.roots);

        if (saved.pending) {
          const next = new ReplacementForest(saved.pending);

          if (next.text() === text && next.disk() === disk) {
            forest = next;
          } else if (forest.text() !== text || forest.disk() !== disk) {
            await this.discard(file);
            return;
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
      const revision = await head(data.root);
      // A new session always starts from live attribution, never a discarded tree.
      data = await blame(document.uri.fsPath, document.getText());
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

      model = { root: data.root, head: revision, forest };
      this.models.set(document.uri.fsPath, model);
    }

    return model;
  }

  async current(model) {
    const revision = await head(model.root);

    if (model.stale || revision !== model.head) {
      throw changed();
    }
  }

  invalidate(root) {
    for (const model of this.models.values()) {
      if (model.root === root) {
        model.stale = true;
      }
    }
  }

  async reset(root) {
    for (const [file, model] of this.models) {
      if (model.root === root) {
        this.models.delete(file);
        this.checked.add(file);
      }
    }
    await this.cache.reset(root);
  }

  async discardEdits(document) {
    const model = this.models.get(document.uri.fsPath);

    if (!model || model.forest.text() === document.getText()) {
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
    await this.current(model);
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
