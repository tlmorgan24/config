const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('runtime configuration preserves unrelated settings and is repeatable', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'diff-runtime-test-'));

  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const target = path.join(directory, 'argv.json');

  for (const text of [
    '// Comment\n{\n  "machine-id": "preserved",\n}\n',
    '{\n  "machine-id": "preserved",\n  "enable-proposed-api": ["other.extension", /* existing */],\n}\n',
    '{}\n',
  ]) {
    await fs.writeFile(target, text);
    const run = () =>
      execFileSync('python3', [
        path.join(__dirname, '../../scripts/configure-runtime.py'),
        target,
        '--enable-snapshots',
      ]);

    run();
    const updated = await fs.readFile(target, 'utf8');

    assert.match(updated, /"tlmorgan24.git-tools"/);
    assert.match(updated, /"remote-debugging-port": "0"/);
    if (text.includes('machine-id')) {
      assert.match(updated, /"machine-id": "preserved"/);
    }
    if (text.includes('other.extension')) {
      assert.match(updated, /"other.extension"/);
    }
    if (text.startsWith('//')) {
      assert.ok(updated.startsWith('// Comment\n'));
    }
    run();
    assert.equal(await fs.readFile(target, 'utf8'), updated);
  }
});

test('invalid runtime settings are left untouched', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'diff-runtime-test-'));

  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const target = path.join(directory, 'argv.json');
  const text = '{"enable-proposed-api": "not a list"}\n';

  await fs.writeFile(target, text);
  assert.throws(() =>
    execFileSync(
      'python3',
      [path.join(__dirname, '../../scripts/configure-runtime.py'), target, '--enable-snapshots'],
      { stdio: 'pipe' },
    ),
  );
  assert.equal(await fs.readFile(target, 'utf8'), text);
});

test('existing debugging ports are preserved and numeric ports are normalised', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'diff-runtime-port-'));

  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const target = path.join(directory, 'argv.json');

  for (const value of ['"9223"', '0']) {
    await fs.writeFile(
      target,
      '{"enable-proposed-api":["tlmorgan24.git-tools"],"remote-debugging-port":' + value + '}',
    );
    execFileSync('python3', [
      path.join(__dirname, '../../scripts/configure-runtime.py'),
      target,
      '--enable-snapshots',
    ]);
    const updated = JSON.parse(await fs.readFile(target, 'utf8'));

    assert.equal(updated['remote-debugging-port'], value === '0' ? '0' : '9223');
  }
});

test('the runtime helper leaves debugging disabled when the snapshot flag is omitted', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'diff-runtime-default-'));

  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const target = path.join(directory, 'argv.json');

  execFileSync('python3', [path.join(__dirname, '../../scripts/configure-runtime.py'), target]);
  assert.equal('remote-debugging-port' in JSON.parse(await fs.readFile(target, 'utf8')), false);
});
