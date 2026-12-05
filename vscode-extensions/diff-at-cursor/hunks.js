const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

function runGit(args, { cwd, input, gitPath = 'git', diff = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(gitPath, args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error && !(diff && error.code === 1)) reject(new Error(stderr || error.message));
        else resolve(stdout);
      });
    child.on('error', reject);
    // A process can reject its input before consuming it.
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function diffText(original, modified, context = 0, gitPath) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'diff-at-cursor-'));
  try {
    const left = path.join(directory, 'original'), right = path.join(directory, 'modified');
    await Promise.all([fs.writeFile(left, original), fs.writeFile(right, modified)]);
    return await runGit(['diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--text',
      '--diff-algorithm=myers', '--no-indent-heuristic', `--unified=${context}`, '--', left, right],
    { diff: true, gitPath });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

// Keep line endings and the absence of a final newline intact.
function lines(text) { return text.match(/[^\n]*\n|[^\n]+$/g) || []; }

function parseHunks(patch) {
  return [...patch.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@.*$/gm)].map((match) => {
    const oldCount = Number(match[2] ?? 1), newCount = Number(match[4] ?? 1);
    return {
      oldStart: Number(match[1]) - (oldCount ? 1 : 0), oldCount,
      newStart: Number(match[3]) - (newCount ? 1 : 0), newCount,
    };
  });
}

function uniquePosition(haystack, needle) {
  if (!needle.length) return;
  let found;
  for (let i = 0; i <= haystack.length - needle.length; i++) {
    if (!needle.every((line, j) => haystack[i + j] === line)) continue;
    if (found !== undefined) return;
    found = i;
  }
  return found;
}

function stagePlan(original, working, head, index, hunk) {
  return stageChanges(original, working, head, index, [hunk]);
}

function stageChanges(original, working, head, index, hunks) {
  // Raw patches bypass Git's clean filters. Restrict staging to ordinary UTF-8/LF text.
  if ([original, working, head, index].some((text) => /[\r\0\uFFFD]/.test(text))) return;
  const oldLines = lines(original), newLines = lines(working), indexLines = lines(index);
  const edits = [];
  for (const hunk of hunks) {
    const start = Math.max(0, hunk.oldStart - 3);
    const end = Math.min(oldLines.length, hunk.oldStart + hunk.oldCount + 3);
    const context = oldLines.slice(start, end);
    if (uniquePosition(oldLines, context) !== start) return;
    const inHead = uniquePosition(lines(head), context), inIndex = uniquePosition(indexLines, context);
    if (inHead === undefined || inIndex === undefined) return;
    edits.push({ start: inIndex + hunk.oldStart - start, count: hunk.oldCount,
      replacement: newLines.slice(hunk.newStart, hunk.newStart + hunk.newCount) });
  }
  edits.sort((a, b) => b.start - a.start);
  for (let i = 0; i < edits.length; i++) {
    const edit = edits[i], previous = edits[i - 1];
    if (previous && (edit.start === previous.start || edit.start + edit.count > previous.start)) return;
    indexLines.splice(edit.start, edit.count, ...edit.replacement);
  }
  const result = indexLines.join('');
  if (result === index) return;
  return result;
}

async function indexState(uri, gitPath) {
  const cwd = await fs.realpath(path.dirname(uri.fsPath));
  const root = (await runGit(['rev-parse', '--show-toplevel'], { cwd, gitPath })).replace(/\r?\n$/, '');
  const relative = path.relative(root, path.join(cwd, path.basename(uri.fsPath))).split(path.sep).join('/');
  if (relative.startsWith('../') || path.isAbsolute(relative)) return;
  const options = { cwd: root, gitPath };
  const entries = await runGit(['ls-files', '--stage', '-z', '--', relative], options);
  if (!/^100(?:644|755) [a-f0-9]+ 0\t[^\0]+\0$/.test(entries)) return;
  const attributes = await runGit(['check-attr', '-z', 'filter', 'working-tree-encoding', 'ident', '--', relative], options);
  const fields = attributes.split('\0');
  for (let i = 2; i < fields.length - 1; i += 3) {
    if (!['unspecified', 'unset'].includes(fields[i])) return;
  }
  const [head, index] = await Promise.all([
    runGit(['show', `HEAD:${relative}`], options),
    runGit(['show', `:${relative}`], options),
  ]);
  return { root, relative, head, index };
}

async function stageHunk(state, content, gitPath, stillCurrent = () => true) {
  // Full-file context prevents Git relocating a patch to repeated text, and detects
  // concurrent changes to this index entry. Git locks the index while applying it.
  const patch = await diffText(state.index, content, 2147483647, gitPath);
  const body = patch.slice(patch.indexOf('\n@@') + 1);
  if (!body.startsWith('@@')) throw new Error('The staging patch is no longer available.');
  const input = `--- ${JSON.stringify(`a/${state.relative}`)}\n+++ ${JSON.stringify(`b/${state.relative}`)}\n${body}`;
  if (!stillCurrent()) throw new Error('The file has changed. Try staging again.');
  await runGit(['apply', '--cached', '--whitespace=nowarn', '-'], { cwd: state.root, input, gitPath });
}

module.exports = { runGit, diffText, lines, parseHunks, stagePlan, stageChanges, indexState, stageHunk };
