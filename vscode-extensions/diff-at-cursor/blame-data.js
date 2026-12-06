const { spawn } = require('node:child_process');
const path = require('node:path');

function git(cwd, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-c', 'core.quotepath=false', ...args], { cwd });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.stdin.on('error', () => {});
    child.on('close', code => code === 0 ? resolve(stdout) : reject(Object.assign(new Error(stderr.trim()), { code })));
    child.stdin.end(input);
  });
}

function parseBlame(text) {
  const result = [];
  let entry;
  const commits = new Map();
  for (const line of text.split('\n')) {
    const header = /^([0-9a-f]{40,64}) (\d+) (\d+)(?: \d+)?$/.exec(line);
    if (header) {
      entry = { ...commits.get(header[1]), commit: header[1], originalLine: +header[2] - 1, line: +header[3] - 1 };
    } else if (entry && line.startsWith('\t')) {
      result[entry.line] = entry;
      commits.set(entry.commit, entry);
      entry = undefined;
    } else if (entry) {
      const space = line.indexOf(' ');
      const key = line.slice(0, space), value = line.slice(space + 1);
      entry[key] = key === 'filename' && value.startsWith('"')
        ? JSON.parse(value.replace(/\\([0-7]{3})/g, (_, octal) =>
          '\\u00' + parseInt(octal, 8).toString(16).padStart(2, '0')))
        : value;
    }
  }
  return result;
}

const roots = new Map();
async function blame(file, content) {
  const directory = path.dirname(file);
  if (!roots.has(directory)) {
    if (roots.size > 128) roots.clear();
    roots.set(directory, git(directory, ['rev-parse', '--show-toplevel']).then(root => root.trim()));
  }
  let root;
  try { root = await roots.get(directory); }
  catch (error) { roots.delete(directory); throw error; }
  const realFile = await require('node:fs/promises').realpath(file);
  const relative = path.relative(root, realFile);
  try {
    return { root, lines: parseBlame(await git(root,
      ['blame', '--porcelain', '--contents', '-', '--', relative], content)) };
  } catch (error) {
    // Only synthesise blame if the path is absent from HEAD; preserve other Git errors.
    let listed;
    try { listed = await git(root, ['ls-tree', '--name-only', '-z', 'HEAD', '--', relative]); }
    catch {
      try { await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']); }
      catch (headError) { if (headError.code === 1) listed = ''; }
    }
    if (listed !== '') throw error;
    const sourceLines = content.split('\n');
    if (content.endsWith('\n')) sourceLines.pop();
    return { root, lines: sourceLines.map((_, line) => ({
      commit: '0'.repeat(40), originalLine: line, line, filename: relative,
      author: '', summary: 'Uncommitted',
    })) };
  }
}

async function revisionPair(root, entry) {
  const commit = entry.commit;
  const parents = (await git(root, ['rev-list', '--parents', '-n', '1', commit])).trim().split(' ');
  const filename = entry.filename;
  const after = await git(root, ['show', `${commit}:${filename}`]);
  if (!parents[1]) return { before: '', after, parent: undefined, previousFilename: filename };
  const changes = (await git(root, ['diff-tree', '--no-commit-id', '-r', '-M', '--name-status', '-z', parents[1], commit])).split('\0');
  let previous = filename;
  for (let i = 0; i < changes.length - 1;) {
    const status = changes[i++], old = changes[i++];
    const next = /^[RC]/.test(status) ? changes[i++] : old;
    if (next === filename) {
      if (status === 'A') return { before: '', after, parent: parents[1], previousFilename: undefined };
      previous = old;
    }
  }
  return { before: await git(root, ['show', `${parents[1]}:${previous}`]), after,
    parent: parents[1], previousFilename: previous };
}

module.exports = { git, parseBlame, blame, revisionPair };
