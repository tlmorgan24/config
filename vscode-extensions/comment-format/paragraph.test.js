const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const { analyze } = require("./test-support.test.cjs");

class Position {
  constructor(line, character) { Object.assign(this, { line, character }); }
  isBefore(p) { return this.line < p.line || this.line === p.line && this.character < p.character; }
  isAfter(p) { return p.isBefore(this); }
  isEqual(p) { return this.line === p.line && this.character === p.character; }
}
class Selection {
  constructor(anchor, active) { Object.assign(this, { anchor, active }); }
  isEqual(s) { return this.anchor.isEqual(s.anchor) && this.active.isEqual(s.active); }
}

function harness(text, languageId = "python") {
  const commands = {};
  const document = {
    languageId, version: 1, getText: () => text,
    get lineCount() { return text.split("\n").length; },
    lineAt: (line) => ({ text: text.split("\n")[line] }),
    offsetAt(p) { return text.split('\n').slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.character; },
    positionAt(offset) {
      const lines = text.slice(0, offset).split('\n');
      return new Position(lines.length - 1, lines.at(-1).length);
    },
  };
  const editor = {
    document, options: { tabSize: 4 },
    selections: [new Selection(new Position(0, 0), new Position(0, 0))],
    get selection() { return this.selections[0]; },
    revealRange() {},
  };
  const vscode = { Position, Selection, Range: class {}, window: { activeTextEditor: editor },
    commands: { registerCommand: (name, action) => { commands[name] = action; } } };
  const context = { module: { exports: {} }, __dirname,
    require: name => name === 'vscode' ? vscode : require(name) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "paragraph.js"), "utf8"), context);
  let pause;
  context.module.exports.activate({ subscriptions: [] }, async (doc) => {
    const result = analyze(doc);
    if (pause) { const wait = pause; pause = undefined; await wait; }
    return result;
  });
  return {
    editor, document, vscode,
    move(line, character = 0) {
      const p = new Position(line, character); editor.selections = [new Selection(p, p)];
    },
    go: (name) => commands[`commentFormat.paragraph.${name}`](),
    at: () => [editor.selection.active.line, editor.selection.active.character],
    anchor: () => [editor.selection.anchor.line, editor.selection.anchor.character],
    pause: (promise) => { pause = promise; },
  };
}

test("code paragraphs, empty comment separators, and code/comment transitions", async () => {
  const h = harness("  first()\n  second()  \n# one\n# two  \n#\n# next\ncode()\n\n last()");
  h.move(0, 2);
  for (const at of [[1, 12], [3, 7], [5, 6], [6, 6], [8, 7]]) {
    await h.go("down"); assert.deepEqual(h.at(), at);
  }
  for (const at of [[8, 1], [6, 0], [5, 2], [2, 2], [0, 2], [0, 0], [0, 0]]) {
    await h.go("up"); assert.deepEqual(h.at(), at);
  }
});

test("up from indentation or a marker never moves forwards to the current text", async () => {
  const h = harness("# above\n\n  # text\n  # continuation");
  for (const column of [0, 2, 3, 4]) {
    h.move(2, column); await h.go("up"); assert.deepEqual(h.at(), [0, 2]);
  }
});

for (const [language, marker] of [["python", "###"], ["go", "///"],
  ["javascript", "//"], ["shellscript", "#"], ["sql", "--"]]) {
  test(`${language}: skip comment markers and retain trailing whitespace`, async () => {
    const h = harness(`\t${marker}\tfirst\n\t${marker}\tsecond  `, language);
    h.move(1, 8); await h.go("up"); assert.deepEqual(h.at(), [0, marker.length + 2]);
    await h.go("down"); assert.deepEqual(h.at(), [1, marker.length + 10]);
  });
}

for (const [language, text, start, end] of [
  ["go", "/*\n * hello\n * world  */\ncode()", [1, 3], [2, 10]],
  ["go", "/*\nhello  \n*/\ncode()", [1, 0], [1, 7]],
  ["html", "<!-- hello  -->\ncode", [0, 5], [0, 12]],
]) {
  test(`${language}: block delimiters are excluded from paragraph targets: ${text}`, async () => {
    const h = harness(text, language);
    h.move(...start); await h.go("down"); assert.deepEqual(h.at(), end);
    await h.go("up"); assert.deepEqual(h.at(), start);
    await h.go("down"); await h.go("down");
    assert.equal(h.at()[0], text.split("\n").length - 1);
  });
}

test("strings containing markers remain code; unknown languages use blank lines", async () => {
  for (const language of ["python", "plaintext"]) {
    const h = harness('  x = "# literal"\n  y = 2\n\n  last', language);
    await h.go("down"); assert.deepEqual(h.at(), [1, 7]);
    await h.go("down"); assert.deepEqual(h.at(), [3, 6]);
    await h.go("up"); assert.deepEqual(h.at(), [3, 2]);
  }
});

test("Python triple-quoted strings remain part of a code paragraph", async () => {
  const h = harness('\"\"\"\ntext\n\"\"\"\ncode()');
  await h.go("down"); assert.deepEqual(h.at(), [3, 6]);
});

test("blank documents and end-of-file whitespace are reachable", async () => {
  for (const text of ["", "   ", "\n\n"]) {
    const h = harness(text, "plaintext");
    await h.go("down");
    assert.deepEqual(h.at(), [text.split("\n").length - 1, text.split("\n").at(-1).length]);
    await h.go("up"); assert.deepEqual(h.at(), [0, 0]);
  }
});

test("Shift retains the anchor while expanding and shrinking across paragraphs", async () => {
  const h = harness("# first\n\n# second\n\n# third");
  h.move(2, 4);
  await h.go("upSelect"); assert.deepEqual(h.at(), [2, 2]);
  await h.go("upSelect"); assert.deepEqual(h.at(), [0, 2]);
  await h.go("downSelect"); assert.deepEqual(h.at(), [0, 7]);
  await h.go("downSelect"); assert.deepEqual(h.at(), [2, 8]);
  assert.deepEqual(h.anchor(), [2, 4]);
});

test("each cursor moves independently, including UTF-16 text offsets", async () => {
  const h = harness("# 😀 first\n\n  code");
  h.editor.selections = [0, 2].map((line) => {
    const at = new Position(line, 4); return new Selection(at, at);
  });
  await h.go("downSelect");
  assert.deepEqual(Array.from(h.editor.selections, (s) =>
    [s.anchor.line, s.anchor.character, s.active.line, s.active.character]),
  [[0, 4, 0, 10], [2, 4, 2, 6]]);
});

test("queued keypresses use preceding results; mouse movement invalidates analysis", async () => {
  const h = harness("# one\n\n# two\n\n# three");
  let release;
  h.pause(new Promise((resolve) => { release = resolve; }));
  const first = h.go("down"), second = h.go("down");
  await new Promise(setImmediate); release(); await Promise.all([first, second]);
  assert.deepEqual(h.at(), [2, 5]);
  h.pause(new Promise((resolve) => { release = resolve; }));
  const stale = h.go("down"); await new Promise(setImmediate);
  h.move(0, 1); release(); await stale;
  assert.deepEqual(h.at(), [0, 1]);
});
