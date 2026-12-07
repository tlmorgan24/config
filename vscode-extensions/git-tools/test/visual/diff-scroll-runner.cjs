const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { prepareFixture } = require('./support/fixture');

if (!process.argv.includes('--allow-visible-window')) {
  throw new Error('Use --allow-visible-window to open the isolated VS Code test window.');
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'diff-scroll-'));
prepareFixture(path.resolve(__dirname, '../..'), root, {});
execFileSync('python3', [
  root + '/scripts/configure-runtime.py', root + '/portable/argv.json', '--enable-snapshots',
]);
console.log('Diff scroll results: ' + root);
const log = fs.openSync(root + '/output.log', 'w');
const child = spawn(
  process.env.VSCODE_EXECUTABLE || '/Applications/Visual Studio Code.app/Contents/MacOS/Code',
  [
    '--user-data-dir=' + root + '/portable/user-data',
    '--extensions-dir=' + root + '/extensions',
    '--extensionDevelopmentPath=' + root,
    '--extensionTestsPath=' + root + '/test/visual/diff-scroll-scenario.js',
    '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust',
    root + '/fixture',
  ],
  {
    stdio: ['ignore', log, log],
    env: { ...process.env, DIFF_SCROLL_CHECK_DIR: root, VSCODE_PORTABLE: root + '/portable' },
  },
);
const timer = setTimeout(() => {
  child.kill();
  console.error('Diff scroll check timed out. See ' + root + '/output.log');
  process.exitCode = 1;
}, 90000);
child.on('error', (error) => {
  clearTimeout(timer);
  throw error;
});
child.on('exit', (code) => {
  clearTimeout(timer);
  const results = root + '/results.json';
  if (fs.existsSync(results)) {
    const samples = JSON.parse(fs.readFileSync(results, 'utf8'));
    const error = samples.find((sample) => sample.error);
    console.log(error ? error.error : `${samples.length} diff transitions kept the cursor visible.`);
  }
  process.exitCode = code === 0 && fs.existsSync(results) ? 0 : 1;
});
