const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

// Disk storage is an optional cache. Memory remains authoritative after a failure.
class SessionCache {
  constructor(storage) {
    this.storage = storage;
    this.values = new Map();
    this.revisions = new Map();
  }

  filename(file) {
    return this.storage && path.join(this.storage, `${createHash('sha256').update(file).digest('hex')}.json`);
  }

  async read(file, valid) {
    let value;
    try {
      const raw = this.values.has(file)
        ? this.values.get(file)
        : this.storage && await fs.readFile(this.filename(file), 'utf8');

      value = raw && JSON.parse(raw);
      if (value && !valid(value)) throw new Error('Discarding incompatible history cache');
      this.values.set(file, raw || undefined);
    } catch (error) {
      value = undefined;
      if (error.code !== 'ENOENT') console.error('History cache:', error);
      await this.write(file, undefined);
    }
    return value;
  }

  async write(file, value) {
    const raw = value && JSON.stringify(value);

    this.values.set(file, raw);
    this.revisions.set(file, (this.revisions.get(file) || 0) + 1);
    if (!this.storage) return;
    const target = this.filename(file);
    try {
      if (raw) {
        await fs.mkdir(this.storage, { mode: 0o700, recursive: true });
        await fs.writeFile(`${target}.tmp`, raw, { mode: 0o600 });
        await fs.rename(`${target}.tmp`, target);
      } else {
        await fs.rm(target, { force: true });
        await fs.rm(`${target}.tmp`, { force: true });
      }
    } catch (error) {
      console.error('History cache:', error);
    }
  }

  async reset(root) {
    const sessions = new Map(this.values);
    const revisions = new Map(this.revisions);
    if (this.storage) {
      const names = await fs.readdir(this.storage).catch(() => []);
      for (const name of names.filter((name) => name.endsWith('.json'))) {
        try {
          const raw = await fs.readFile(path.join(this.storage, name), 'utf8');
          const saved = JSON.parse(raw);

          if (typeof saved.file === 'string' && !sessions.has(saved.file)) sessions.set(saved.file, raw);
        } catch (error) {
          console.error('History cache:', error);
        }
      }
    }
    for (const [file, raw] of sessions) {
      if ((revisions.get(file) || 0) !== (this.revisions.get(file) || 0)) continue;
      if (raw && JSON.parse(raw).root === root) await this.write(file, undefined);
    }
  }
}

module.exports = { SessionCache };
