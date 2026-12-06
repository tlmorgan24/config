const { git, parseBlame, revisionPair } = require('../git/blame');
const { diffText, lines, parseHunks } = require('../git/patches');

const hunks = async (before, after) => parseHunks(await diffText(before, after));
const count = (node) => lines(node.text).length;

// Map boundaries in the newer text back to the older text. A partial many-to-many
// replacement has no unique predecessor; never silently take a neighbour's lines.
function boundary(changes, position, oldLength, newLength) {
  if (position === newLength) {
    return oldLength;
  }
  let delta = 0;

  for (const h of changes) {
    if (position <= h.newStart) {
      return position + delta;
    }
    if (position < h.newStart + h.newCount) {
      if (!h.oldCount) {
        return h.oldStart;
      }
      if (h.oldCount === h.newCount) {
        return h.oldStart + position - h.newStart;
      }
      throw new Error(
        'This block covers only part of a replacement whose predecessor cannot be isolated.',
      );
    }
    delta = h.oldStart + h.oldCount - h.newStart - h.newCount;
  }

  return position + delta;
}

function range(changes, start, end, oldLength, newLength) {
  return [
    boundary(changes, start, oldLength, newLength),
    boundary(changes, end, oldLength, newLength),
  ];
}

function sameBlock(a, b) {
  return (
    a &&
    b &&
    a.commit === b.commit &&
    a.filename === b.filename &&
    a.historicalRevision === b.historicalRevision &&
    b.originalLine === a.originalLine + 1
  );
}

function blocks(text, attribution, disk = text, changes = [], working) {
  const source = lines(text);
  const saved = lines(disk);
  const result = [];

  for (let start = 0; start < source.length;) {
    let end = start + 1;

    while (end < source.length && sameBlock(attribution[end - 1], attribution[end])) {
      end++;
    }

    const [a, b] = range(changes, start, end, saved.length, source.length);

    result.push({
      text: source.slice(start, end).join(''),
      disk: saved.slice(a, b).join(''),
      blame: attribution.slice(start, end),
      working:
        working && /^0+$/.test(attribution[start]?.commit || '')
          ? {
              text: working.text,
              start: start + (working.offset || 0),
              end: end + (working.offset || 0),
            }
          : undefined,
    });
    start = end;
  }

  return result;
}

const sourceCache = new Map();

async function historical(root, revision, filename) {
  const key = JSON.stringify([root, revision, filename]);

  if (!sourceCache.has(key)) {
    if (sourceCache.size >= 128) {
      sourceCache.delete(sourceCache.keys().next().value);
    }
    const request = Promise.all([
      git(root, ['show', `${revision}:${filename}`]),
      git(root, ['blame', '--porcelain', revision, '--', filename]),
    ]).then(([text, blame]) => ({
      text,
      blame: parseBlame(blame).map((line) => ({
        ...line,
        historicalRevision: revision,
        historicalFilename: filename,
      })),
    }));

    sourceCache.set(key, request);
    request.catch(() => sourceCache.delete(key));
  }

  return sourceCache.get(key);
}

async function predecessor(root, node) {
  if (node.localBefore) {
    return node.localBefore;
  }
  const entry = node.blame[0];

  if (!entry || !node.text) {
    return;
  }
  let before;
  let after;
  let start;
  let end;
  let parent;
  let filename;

  if (/^0+$/.test(entry.commit)) {
    const working = node.working;

    if (!working) {
      return;
    }
    parent = (
      await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch((error) => {
        if (error.code === 1) {
          return '';
        }
        throw error;
      })
    ).trim();
    filename = entry.filename;
    if (
      !parent ||
      !(await git(root, ['--literal-pathspecs', 'ls-tree', '-z', parent, '--', filename]))
    ) {
      return { text: '', disk: '', blame: [] };
    }
    before = (await historical(root, parent, filename)).text;
    after = working.text;
    start = working.start;
    end = working.end;
  } else {
    const pair = await revisionPair(root, entry);

    ({ before, after, parent } = pair);
    filename = pair.previousFilename;
    start = entry.originalLine;
    end = start + count(node);
  }
  if (!parent || filename === undefined) {
    return { text: '', disk: '', blame: [] };
  }
  if (/[\0\uFFFD]/.test(before) || /[\0\uFFFD]/.test(after)) {
    throw new Error('This predecessor is not ordinary UTF-8 text.');
  }
  const oldLines = lines(before);
  const newLines = lines(after);

  if (start < 0 || end > newLines.length) {
    throw new Error('The historical block no longer matches its source.');
  }
  const [a, b] = range(await hunks(before, after), start, end, oldLines.length, newLines.length);
  const data = b > a ? await historical(root, parent, filename) : { blame: [] };
  const text = oldLines.slice(a, b).join('');

  return { text, disk: text, blame: data.blame.slice(a, b) };
}

class ReplacementForest {
  constructor(roots) {
    this.roots = roots;
  }

  static async create(text, disk, attribution) {
    return new ReplacementForest(
      blocks(text, attribution, disk, await hunks(disk, text), { text }),
    );
  }

  leaves() {
    const result = [];
    let start = 0;
    let diskStart = 0;
    const visit = (node, parent, path) => {
      if (node.children) {
        node.children.forEach((child, i) => visit(child, node, [...path, i]));
      } else {
        result.push({ node, parent, path, start, diskStart });
        start += count(node);
        diskStart += lines(node.disk).length;
      }
    };

    this.roots.forEach((node, i) => visit(node, undefined, [i]));

    return result;
  }

  text() {
    return this.leaves()
      .map(({ node }) => node.text)
      .join('');
  }
  disk() {
    return this.leaves()
      .map(({ node }) => node.disk)
      .join('');
  }
  attribution() {
    return this.leaves().flatMap(({ node }) => node.blame);
  }
  active() {
    return this.roots.some((node) => !!node.children);
  }

  target(line) {
    const leaves = this.leaves();
    const last = this.text().split('\n').length - 1;
    // Empty replacements retain a selectable anchor, including at EOF.
    return (
      leaves.find(
        (value) => !value.node.text && value.parent && Math.min(value.start, last) === line,
      ) || leaves.find((value) => line >= value.start && line < value.start + count(value.node))
    );
  }

  async left(line, load) {
    const target = this.target(line);

    if (!target) {
      return;
    }
    const before = await load(target.node);

    if (!before) {
      return;
    }
    let text = before.text;
    const ending = /\r\n/.test(this.text()) ? '\r\n' : '\n';

    text = text.replace(/\r?\n/g, ending);
    if (
      text &&
      !text.endsWith('\n') &&
      target.start + count(target.node) < lines(this.text()).length
    ) {
      text += ending;
    }
    const children = blocks(text, before.blame);
    // A vanished block is still a child, so Right knows which parent to restore.
    target.node.children = children.length ? children : [{ text: '', disk: '', blame: [] }];

    return { line: target.start, empty: !text };
  }

  right(line) {
    const target = this.target(line);

    if (!target?.parent) {
      return;
    }
    const parent = target.parent;
    // The start may lie inside the parent's first child when that child is subdivided.
    const parentPath = target.path.slice(0, -1);
    const start = this.leaves().find((value) =>
      parentPath.every((part, i) => value.path[i] === part),
    ).start;

    delete parent.children;

    return { line: start };
  }

  // Text edits discard the enclosing return paths. Unaffected sibling subtrees survive
  // as independent roots, because their own restoration cannot overwrite the edit.
  // Rebuilt blocks retain historical attribution on unchanged lines and get a local
  // predecessor for newly typed lines; the abandoned forward contents are not retained.
  async reconcile(text, disk, liveBlame) {
    const oldText = this.text();

    if (text === oldText) {
      if (disk === this.disk()) {
        return;
      }
      const changes = await hunks(disk, text);
      const saved = lines(disk);
      const total = lines(text).length;

      for (const leaf of this.leaves()) {
        const [a, b] = range(
          changes,
          leaf.start,
          leaf.start + count(leaf.node),
          saved.length,
          total,
        );

        leaf.node.disk = saved.slice(a, b).join('');
      }

      return;
    }
    const changes = await hunks(oldText, text);
    const oldLines = lines(oldText);
    const newLines = lines(text);
    const oldBlame = this.attribution();
    const attribution = [...liveBlame];
    let a = 0;
    let b = 0;

    for (const h of [
      ...changes,
      { oldStart: oldLines.length, newStart: newLines.length, oldCount: 0, newCount: 0 },
    ]) {
      while (a < h.oldStart && b < h.newStart) {
        attribution[b++] = oldBlame[a++];
      }

      a = h.oldStart + h.oldCount;
      b = h.newStart + h.newCount;
    }

    const leaves = this.leaves();
    const touched = new Set();

    for (const h of changes) {
      if (!h.oldCount) {
        const leaf =
          leaves.find((leaf) => !leaf.node.text && leaf.start === h.oldStart) ||
          leaves.find(
            (leaf) => h.oldStart >= leaf.start && h.oldStart < leaf.start + count(leaf.node),
          ) ||
          leaves.at(-1);

        if (leaf) {
          touched.add(leaf.node);
        }
      } else {
        leaves.forEach((leaf) => {
          const end = leaf.start + count(leaf.node);

          if (
            (end > h.oldStart && leaf.start < h.oldStart + h.oldCount) ||
            (leaf.start === end &&
              leaf.start >= h.oldStart &&
              leaf.start <= h.oldStart + h.oldCount)
          ) {
            touched.add(leaf.node);
          }
        });
      }
    }

    const spans = [];
    const affected = new Set();
    const sizes = new Map();
    const edited = new Map();
    const measure = (node) => {
      const size = node.children
        ? node.children.reduce((sum, child) => sum + measure(child), 0)
        : count(node);

      sizes.set(node, size);
      edited.set(node, touched.has(node) || !!node.children?.some((child) => edited.get(child)));

      return size;
    };

    this.roots.forEach(measure);
    let offset = 0;
    const promote = (node) => {
      if (node.children && edited.get(node)) {
        node.children.forEach(promote);
      } else {
        if (touched.has(node)) {
          affected.add(spans.length);
        }
        spans.push({ node, start: offset, end: offset + sizes.get(node) });
        offset += sizes.get(node);
      }
    };

    this.roots.forEach(promote);
    if (!spans.length) {
      this.roots = blocks(text, attribution, disk, await hunks(disk, text), { text });
      return;
    }
    const reverse = changes.map((h) => ({
      oldStart: h.newStart,
      oldCount: h.newCount,
      newStart: h.oldStart,
      newCount: h.oldCount,
    }));
    const savedChanges = await hunks(disk, text);
    const saved = lines(disk);
    const roots = [];

    for (let i = 0; i < spans.length;) {
      if (!affected.has(i)) {
        roots.push(spans[i++].node);
        continue;
      }
      let j = i + 1;

      while (affected.has(j)) {
        j++;
      }

      const start = spans[i].start;
      const end = spans[j - 1].end;
      let [from, to] = range(reverse, start, end, newLines.length, oldLines.length);

      if (start === end) {
        const insertion = changes.find((h) => !h.oldCount && h.oldStart === start);

        if (insertion) {
          from = insertion.newStart;
          to = from + insertion.newCount;
        }
      }
      const segment = newLines.slice(from, to).join('');
      const [savedFrom, savedTo] = range(savedChanges, from, to, saved.length, newLines.length);
      const rebuilt = blocks(
        segment,
        attribution.slice(from, to),
        saved.slice(savedFrom, savedTo).join(''),
        await hunks(saved.slice(savedFrom, savedTo).join(''), segment),
        { text, offset: from },
      );
      let position = from;

      for (const node of rebuilt) {
        if (/^0+$/.test(node.blame[0]?.commit || '')) {
          const [oldFrom, oldTo] = range(
            changes,
            position,
            position + count(node),
            oldLines.length,
            newLines.length,
          );
          const prior = oldLines.slice(oldFrom, oldTo).join('');
          // Prior visible contents, never an ancestor's discarded forward snapshot.
          node.localBefore = {
            text: prior,
            disk: prior,
            blame: oldBlame.slice(oldFrom, oldTo),
            working: { text: oldText, start: oldFrom, end: oldTo },
          };
        }
        position += count(node);
      }

      roots.push(...rebuilt);
      i = j;
    }

    this.roots = roots;
  }
}

module.exports = { ReplacementForest, predecessor, boundary, range, blocks };
