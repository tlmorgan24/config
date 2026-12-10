const { runGit } = require('./commands');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function diffText(original, modified, context = 0, gitPath) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'git-tools-'));

  try {
    const left = path.join(directory, 'original');
    const right = path.join(directory, 'modified');

    await Promise.all([fs.writeFile(left, original), fs.writeFile(right, modified)]);

    return await runGit(
      [
        'diff',
        '--no-index',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--text',
        '--diff-algorithm=myers',
        '--no-indent-heuristic',
        `--unified=${context}`,
        '--',
        left,
        right,
      ],
      { diff: true, gitPath },
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

// Keep line endings and the absence of a final newline intact.
function lines(text) {
  return text.match(/[^\n]*\n|[^\n]+$/g) || [];
}

function parseHunks(patch) {
  return [...patch.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@.*$/gm)].map((match) => {
    const oldCount = Number(match[2] ?? 1);
    const newCount = Number(match[4] ?? 1);

    return {
      oldStart: Number(match[1]) - (oldCount ? 1 : 0),
      oldCount,
      newStart: Number(match[3]) - (newCount ? 1 : 0),
      newCount,
    };
  });
}

function intersects(a, b) {
  if (a.start === a.end && b.start === b.end) return a.start === b.start;
  if (a.start === a.end) return b.start < a.start && a.start < b.end;
  if (b.start === b.end) return a.start < b.start && b.start < a.end;
  return a.start < b.end && b.start < a.end;
}

function equivalentRange(before, after, changes, position) {
  const change = changes[position];
  const start = change.newStart;
  const end = start + change.newCount;

  if (change.oldCount && change.newCount) return { start, end };
  // Diff algorithms can put the same insertion or deletion at either end of
  // repeated text. Include equivalent positions, without crossing another edit.
  const previous = changes[position - 1];
  const next = changes[position + 1];
  const oldLower = previous ? previous.oldStart + previous.oldCount : 0;
  const newLower = previous ? previous.newStart + previous.newCount : 0;
  const oldUpper = next ? next.oldStart : before.length;
  const newUpper = next ? next.newStart : after.length;
  const text = change.oldCount ? before : after;
  const from = change.oldCount ? change.oldStart : change.newStart;
  const to = from + (change.oldCount || change.newCount);
  let left = 0;
  let right = 0;

  while (
    change.oldStart - left > oldLower && start - left > newLower &&
    text[from - left - 1] === text[to - left - 1]
  ) left++;
  while (
    change.oldStart + change.oldCount + right < oldUpper && end + right < newUpper &&
    text[from + right] === text[to + right]
  ) right++;

  return { start: start - left, end: end + right };
}

async function characterChanges(before, after, gitPath) {
  // One encoded UTF-16 code unit per line lets Git supply character offsets
  // without a second diff implementation or dependencies.
  const encode = (text) => {
    const tokens = [];
    for (let i = 0; i < text.length; i++) tokens.push(text.charCodeAt(i).toString(16) + '\n');
    return tokens.join('');
  };
  return parseHunks(await diffText(encode(before), encode(after), 0, gitPath));
}

async function stageWorkingRanges(index, working, ranges, gitPath) {
  // Raw patches bypass Git's clean filters. Restrict staging to ordinary UTF-8/LF text.
  if ([working, index].some((text) => /[\r\0\uFFFD]/.test(text))) {
    return;
  }
  if (index === working) return index;
  const selections = [...ranges];

  for (const range of ranges) {
    if (typeof range.originalText !== 'string') continue;
    // A deletion on a block boundary belongs to that block only when the
    // displayed change includes it. Otherwise retain staged insertions just
    // before or after the selected working text.
    const changes = await characterChanges(range.originalText, working.slice(range.start, range.end), gitPath);
    for (const change of changes) {
      const position = range.start + change.newStart;
      if (!change.newCount && [range.start, range.end].includes(position)) {
        selections.push({ start: position, end: position });
      }
    }
  }
  const offsets = (text) => {
    const result = [0];
    for (const line of lines(text)) result.push(result.at(-1) + line.length);
    return result;
  };
  const oldOffsets = offsets(index);
  const newOffsets = offsets(working);
  const hunks = parseHunks(await diffText(index, working, 0, gitPath));
  const edits = [];

  for (const hunk of hunks) {
    const oldStart = oldOffsets[hunk.oldStart];
    const oldEnd = oldOffsets[hunk.oldStart + hunk.oldCount];
    const start = newOffsets[hunk.newStart];
    const end = newOffsets[hunk.newStart + hunk.newCount];
    // Include touching line hunks for refinement; the character check below
    // distinguishes an actual selected deletion from an adjacent staged edit.
    const selected = selections.filter((range) => range.start <= end && start <= range.end);

    if (!selected.length) continue;
    // Refine only intersecting line hunks, preserving other edits on the same line.
    const before = index.slice(oldStart, oldEnd);
    const after = working.slice(start, end);
    const changes = await characterChanges(before, after, gitPath);

    for (const [position, change] of changes.entries()) {
      const modified = { start: start + change.newStart, end: start + change.newStart + change.newCount };
      const equivalent = equivalentRange(before, after, changes, position);
      equivalent.start += start;
      equivalent.end += start;
      if (selected.some((range) => intersects(range, modified) || intersects(range, equivalent) ||
        (!change.newCount && range.start === range.end &&
          equivalent.start <= range.start && range.start <= equivalent.end))) {
        // As with VS Code's selection toolbar, include the whole intersecting
        // change when a replacement cannot be divided into smaller edits.
        edits.push({
          start: oldStart + change.oldStart,
          end: oldStart + change.oldStart + change.oldCount,
          content: working.slice(modified.start, modified.end),
        });
      }
    }
  }

  let result = index;

  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, edit.start) + edit.content + result.slice(edit.end);
  }

  return result;
}

async function indexState(uri, gitPath) {
  const cwd = await fs.realpath(path.dirname(uri.fsPath));
  const root = (await runGit(['rev-parse', '--show-toplevel'], { cwd, gitPath })).replace(
    /\r?\n$/,
    '',
  );
  const relative = path
    .relative(root, path.join(cwd, path.basename(uri.fsPath)))
    .split(path.sep)
    .join('/');

  if (relative.startsWith('../') || path.isAbsolute(relative)) {
    return;
  }
  const options = { cwd: root, gitPath };
  const entries = await runGit(['ls-files', '--stage', '-z', '--', relative], options);

  if (!/^100(?:644|755) [a-f0-9]+ 0\t[^\0]+\0$/.test(entries)) {
    return;
  }
  const attributes = await runGit(
    ['check-attr', '-z', 'filter', 'working-tree-encoding', 'ident', '--', relative],
    options,
  );
  const fields = attributes.split('\0');

  for (let i = 2; i < fields.length - 1; i += 3) {
    if (!['unspecified', 'unset'].includes(fields[i])) {
      return;
    }
  }

  const index = await runGit(['show', `:${relative}`], options);

  return { root, relative, index };
}

async function stageHunk(state, content, gitPath, stillCurrent = () => true) {
  // Full-file context prevents Git relocating a patch to repeated text, and detects
  // concurrent changes to this index entry. Git locks the index while applying it.
  const patch = await diffText(state.index, content, 2147483647, gitPath);
  const body = patch.slice(patch.indexOf('\n@@') + 1);

  if (!body.startsWith('@@')) {
    throw new Error('The staging patch is no longer available.');
  }
  const input = `--- ${JSON.stringify(`a/${state.relative}`)}\n+++ ${JSON.stringify(`b/${state.relative}`)}\n${body}`;

  if (!stillCurrent()) {
    throw new Error('The file has changed. Try staging again.');
  }
  await runGit(['apply', '--cached', '--whitespace=nowarn', '-'], {
    cwd: state.root,
    input,
    gitPath,
  });
}

module.exports = {
  runGit,
  diffText,
  lines,
  parseHunks,
  characterChanges,
  equivalentRange,
  stageWorkingRanges,
  indexState,
  stageHunk,
};
