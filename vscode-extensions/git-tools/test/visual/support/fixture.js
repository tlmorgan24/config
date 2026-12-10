const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function prepareFixture(source, root, { profile }) {
  fs.mkdirSync(root + '/portable/user-data/User', { recursive: true });
  fs.copyFileSync(
    path.resolve(source, '../../Library/Application Support/Code/User/keybindings.json'),
    root + '/portable/user-data/User/keybindings.json',
  );
  fs.cpSync(path.join(source, 'src'), path.join(root, 'src'), { recursive: true });
  fs.cpSync(path.join(source, 'scripts'), path.join(root, 'scripts'), { recursive: true });
  fs.cpSync(path.join(source, 'test/visual'), path.join(root, 'test/visual'), { recursive: true });
  if (profile) {
    for (const name of [
      'src/extension.js',
      'src/diff/controller.js',
      'src/diff/staging.js',
      'src/blame/controller.js',
    ]) {
      const target = path.join(root, name);

      fs.writeFileSync(
        target,
        fs
          .readFileSync(target, 'utf8')
          .replace(
            "require('vscode')",
            `require(${JSON.stringify(path.relative(path.dirname(target), path.join(root, 'test/visual/support/profile-vscode.cjs')))})`,
          ),
      );
    }
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));

  manifest.name = 'blame-layout-check';
  manifest.main = './empty.js';
  manifest.contributes = { configuration: manifest.contributes.configuration };
  delete manifest.enabledApiProposals;
  fs.writeFileSync(root + '/package.json', JSON.stringify(manifest));
  fs.writeFileSync(root + '/empty.js', 'exports.activate = context => context;');

  fs.mkdirSync(root + '/fixture');
  fs.writeFileSync(
    root + '/fixture/file.js',
    'function example() {\n  const text = "' +
      'some long code with words '.repeat(25) +
      '";\n  return text;\n' +
      '  text.toString();\n'.repeat(60) +
      '}\n',
  );
  fs.writeFileSync(root + '/fixture/sticky.js',
    'function outer() {\n  function middle() {\n    function inner() {\n' +
    '      console.log("Sticky scroll regression");\n'.repeat(160) +
    '    }\n    inner();\n  }\n  middle();\n}\n');
  const git = (args) => execFileSync('git', args, { cwd: root + '/fixture', stdio: 'ignore' });

  git(['init']);
  git(['add', '.']);
  git([
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    'commit',
    '-m',
    'Check blame wrapping and annotations',
  ]);
  fs.writeFileSync(
    root + '/fixture/file.js',
    fs
      .readFileSync(root + '/fixture/file.js', 'utf8')
      .replace('return text;', 'return text.trim();'),
  );
  fs.writeFileSync(root + '/fixture/other.js', 'const other = true;\n');
  fs.writeFileSync(root + '/fixture/single.js', 'const single = true;');
  fs.writeFileSync(root + '/fixture/empty.js', '');
}

module.exports = { prepareFixture };
