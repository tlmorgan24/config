const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

class Selection {
  constructor(anchor, active) {
    this.anchor = anchor;
    this.active = active;
    this.start = Math.min(anchor, active);
    this.end = Math.max(anchor, active);
    this.isEmpty = anchor === active;
    this.isReversed = anchor > active;
  }
  isEqual(other) { return this.anchor === other.anchor && this.active === other.active; }
}

function setup(text, selections = [new Selection(3, 3)], languageId = 'javascript') {
  const commands = {};
  let onSelection;
  const vscode = {
    Selection,
    TextEditorRevealType: { Default: 0 },
    workspace: { getConfiguration: () => ({ get: () => ['html', 'xml', 'typescriptreact'] }) },
    commands: { registerTextEditorCommand: (name, callback) => {
      commands[name] = callback;
      return {};
    } },
    window: { onDidChangeTextEditorSelection: (callback) => {
      onSelection = callback;
      return {};
    } },
  };
  const context = {
    module: { exports: {} },
    require: (name) => name === 'vscode' ? vscode : require(name),
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'extension.js'), 'utf8'), context);
  const subscriptions = [];
  context.module.exports.activate({ subscriptions });
  const editor = {
    document: { languageId, uri: {}, getText: () => text, offsetAt: n => n, positionAt: n => n },
    get selections() { return selections; },
    set selections(next) {
      selections = next;
      onSelection({ textEditor: editor, selections });
    },
    revealRange() {},
  };
  return {
    editor,
    subscriptions,
    expand: () => commands['wrapSelect.expand'](editor),
    shrink: () => commands['wrapSelect.shrink'](editor),
    ranges: () => Array.from(editor.selections, s => [s.anchor, s.active]),
  };
}

test('expand and shrink restore each prior selection, including the initial cursor', () => {
  const app = setup('fn([abc])', [new Selection(5, 5)]);
  app.expand();
  assert.deepEqual(app.ranges(), [[4, 7]]);
  app.expand();
  assert.deepEqual(app.ranges(), [[3, 8]]);
  app.expand(); // No enclosing pair: must not push a duplicate history entry.
  app.shrink();
  assert.deepEqual(app.ranges(), [[4, 7]]);
  app.shrink();
  assert.deepEqual(app.ranges(), [[5, 5]]);
  app.shrink();
  assert.deepEqual(app.ranges(), [[5, 5]]);
});

test('collapsing the selection immediately wipes history, even if it is reselected', () => {
  const app = setup('fn([abc])', [new Selection(5, 5)]);
  app.expand();
  app.expand();
  const previous = app.editor.selections;
  app.editor.selections = [new Selection(5, 5)];
  app.editor.selections = previous;
  app.shrink();
  assert.deepEqual(app.ranges(), [[3, 8]]);
});

test('moving a nonempty selection starts a fresh expansion sequence', () => {
  const app = setup('fn([abc])', [new Selection(5, 5)]);
  app.expand();
  app.editor.selections = [new Selection(5, 6)];
  app.shrink();
  assert.deepEqual(app.ranges(), [[5, 6]]);
  app.expand();
  app.shrink();
  assert.deepEqual(app.ranges(), [[5, 6]]);
});

test('expansion and shrink preserve reversed selections', () => {
  const app = setup('fn([abc])', [new Selection(6, 5)]);
  app.expand();
  assert.deepEqual(app.ranges(), [[7, 4]]);
  app.expand();
  assert.deepEqual(app.ranges(), [[8, 3]]);
  app.shrink();
  app.shrink();
  assert.deepEqual(app.ranges(), [[6, 5]]);
});

test('multiple selections expand and shrink together, including an unmatched cursor', () => {
  const app = setup('(abc) [def] end',
    [new Selection(2, 2), new Selection(8, 8), new Selection(14, 14)]);
  app.expand();
  assert.deepEqual(app.ranges(), [[1, 4], [7, 10], [14, 14]]);
  app.shrink();
  assert.deepEqual(app.ranges(), [[2, 2], [8, 8], [14, 14]]);
});

test('configured markup language is passed through to the pair scanner', () => {
  const app = setup('<input>value</input>', [new Selection(9, 9)], 'xml');
  app.expand();
  assert.deepEqual(app.ranges(), [[7, 12]]);
});

test('JSONC expands from string to object to document array across comments', () => {
  const text =
    '// Keybindings\n[\n  // Shortcut\n  { "command": "wrapSelect.expand" },' +
      '\n  // Other shortcuts\n]\n';
  const cursor = text.indexOf('wrapSelect.expand') + 4;
  const app = setup(text, [new Selection(cursor, cursor)], 'jsonc');
  const selected = () => text.slice(app.editor.selections[0].start, app.editor.selections[0].end);
  app.expand();
  assert.equal(selected(), 'wrapSelect.expand');
  app.expand();
  assert.equal(selected(), ' "command": "wrapSelect.expand" ');
  app.expand();
  assert.equal(selected(), text.slice(text.indexOf('[') + 1, text.lastIndexOf(']')));
  app.expand();
  app.shrink();
  assert.equal(selected(), ' "command": "wrapSelect.expand" ');
});

