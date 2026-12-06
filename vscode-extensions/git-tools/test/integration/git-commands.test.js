const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { runGit, git, gitBytes, withGitContext } = require('../../src/git/commands');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'git-timeout-'));

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const script = path.join(root, 'hang.cjs');
  await fs.writeFile(script, `
    const fs = require('node:fs');
    const {spawn} = require('node:child_process');
    fs.writeFileSync(${JSON.stringify(path.join(root, 'pid'))}, String(process.pid));
    process.on('SIGTERM', () => {});
    const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM",()=>{}); setInterval(()=>{},1000)'], {stdio:'inherit'});
    fs.writeFileSync(${JSON.stringify(path.join(root, 'child'))}, String(child.pid));
    setInterval(() => {}, 1000);
  `);
  return { root, script };
}

async function ready(file) {
  for (let i = 0; i < 100; i++) {
    const value = await fs.readFile(file, 'utf8').catch(() => '');
    if (value) return Number(value);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('The subprocess did not start');
}

async function stopped(pid) {
  for (let i = 0; i < 100; i++) {
    try { process.kill(pid, 0); } catch (error) {
      assert.equal(error.code, 'ESRCH');
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`Subprocess ${pid} survived cancellation`);
}

test('a timeout terminates a subprocess and its descendants before later work proceeds', async (t) => {
  const h = await fixture(t);
  const operation = runGit([h.script], { gitPath: process.execPath, timeoutMs: 1000 });
  const assertion = assert.rejects(operation, { code: 'GIT_TIMEOUT' });
  const pid = await ready(path.join(h.root, 'pid'));
  const child = await ready(path.join(h.root, 'child'));

  await assertion;
  await stopped(pid);
  await stopped(child);
  assert.match(await git(h.root, ['--version']), /^git version/);
});

test('cancellation kills a lookup silently and preserves original Git bytes', async (t) => {
  const h = await fixture(t);
  const controller = new AbortController();
  const operation = withGitContext({ signal: controller.signal }, () =>
    runGit([h.script], { gitPath: process.execPath }));
  const assertion = assert.rejects(operation, { code: 'GIT_CANCELLED' });
  const pid = await ready(path.join(h.root, 'pid'));
  const child = await ready(path.join(h.root, 'child'));

  controller.abort();
  await assertion;
  await stopped(pid);
  await stopped(child);
  const bytes = await gitBytes(h.root, ['--version']);
  assert.ok(Buffer.isBuffer(bytes));
  assert.match(bytes.toString(), /^git version/);
});

test('spawn errors and an already cancelled lookup finish without poisoning later requests', async () => {
  await assert.rejects(runGit([], { gitPath: '/missing/git-tools-test-git' }), { code: 'ENOENT' });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(withGitContext({ signal: controller.signal }, () => git('.', ['--version'])), {
    code: 'GIT_CANCELLED',
  });
  assert.match(await runGit(['--version']), /^git version/);
});
