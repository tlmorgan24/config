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
    const run = () => execFileSync('python3', [path.join(__dirname, 'configure-runtime.py'), target]);
    run();
    const updated = await fs.readFile(target, 'utf8');
    assert.match(updated, /"tlmorgan24.diff-at-cursor"/);
    if (text.includes('machine-id')) assert.match(updated, /"machine-id": "preserved"/);
    if (text.includes('other.extension')) assert.match(updated, /"other.extension"/);
    if (text.startsWith('//')) assert.ok(updated.startsWith('// Comment\n'));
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
  assert.throws(() => execFileSync('python3', [path.join(__dirname, 'configure-runtime.py'), target], { stdio: 'pipe' }));
  assert.equal(await fs.readFile(target, 'utf8'), text);
});
