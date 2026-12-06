const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execute = promisify(execFile);

// History restoration needs original bytes, including line endings and a UTF-8 BOM.
async function gitBytes(root, args) {
  const { stdout } = await execute('git', ['--literal-pathspecs', '-C', root, ...args], {
    encoding: 'buffer',
    maxBuffer: 32 * 1024 * 1024,
  });

  return stdout;
}

function git(cwd, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-c', 'core.quotepath=false', ...args], { cwd });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.stdin.on('error', () => {});
    child.on('close', (code) =>
      code === 0 ? resolve(stdout) : reject(Object.assign(new Error(stderr.trim()), { code })),
    );
    child.stdin.end(input);
  });
}

function runGit(args, { cwd, input, gitPath = 'git', diff = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      gitPath,
      args,
      { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error && !(diff && error.code === 1)) {
          reject(new Error(stderr || error.message));
        } else {
          resolve(stdout);
        }
      },
    );

    child.on('error', reject);
    // A process can reject its input before consuming it.
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

module.exports = { git, gitBytes, runGit };
