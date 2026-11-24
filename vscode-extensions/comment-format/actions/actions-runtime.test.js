const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const { analyze } = require("../test-support.test.cjs");

function harness() {
  class Position {
    constructor(line, character) { Object.assign(this, { line, character }); }
    isEqual(other) { return this.line === other.line && this.character === other.character; }
  }
  class Selection {
    constructor(a, b, c, d) {
      this.anchor = typeof a === "number" ? new Position(a, b) : a;
      this.active = typeof a === "number" ? new Position(c, d) : b;
    }
    get isEmpty() { return this.anchor.isEqual(this.active); }
  }
  class Range {
    constructor(a, b, c, d) { this.start = new Position(a, b); this.end = new Position(c, d); }
  }
  const document = {
    text: "# 1. hello", languageId: "python", version: 1, eol: 1,
    getText() { return this.text; },
    get lineCount() { return this.text.split("\n").length; },
    lineAt(i) { return { text: this.text.split("\n")[i] }; },
    offsetAt(p) { return this.text.split("\n").slice(0, p.line).reduce((n, s) => n + s.length + 1, p.character); },
    positionAt(n) { const lines = this.text.slice(0, n).split("\n"); return new Position(lines.length - 1, lines.at(-1).length); },
  };
  const commands = {}, fallbacks = [];
  const editor = {
    document, options: { tabSize: 4 }, selections: [new Selection(new Position(0, 10), new Position(0, 10))],
    get selection() { return this.selections[0]; },
    set selection(value) { this.selections = [value]; },
    async edit(build) {
      const edits = [];
      build({ replace: (range, text) => edits.push({ start: document.offsetAt(range.start), end: document.offsetAt(range.end), text }) });
      let cursor = document.offsetAt(this.selection.active);
      for (const edit of edits.sort((a, b) => b.start - a.start)) {
        document.text = document.text.slice(0, edit.start) + edit.text + document.text.slice(edit.end);
        if (edit.end <= cursor) cursor += edit.text.length - (edit.end - edit.start);
      }
      document.version++;
      const at = document.positionAt(cursor); this.selection = new Selection(at, at);
      return true;
    },
  };
  const vscode = {
    Position, Selection, Range, EndOfLine: { CRLF: 2 }, window: { activeTextEditor: editor },
    workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
    commands: {
      registerCommand: (name, action) => { commands[name] = action; return { dispose() {} }; },
      executeCommand: (name) => { fallbacks.push(name); },
    },
  };
  const context = { module: { exports: {} }, require: () => vscode };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "actions.js"), "utf8"), context);
  let enabled = true, pause;
  context.module.exports.configure({
    enabled: () => enabled,
    analyze: async (doc) => {
      const result = analyze(doc);
      if (pause) { const wait = pause; pause = null; await wait; }
      return result;
    },
  });
  context.module.exports.activate({ subscriptions: [] });
  return {
    document, editor, vscode, fallbacks,
    enter: () => commands["commentFormat.enter"](),
    pause: (promise) => { pause = promise; }, enabled: (value) => { enabled = value; },
  };
}

test("repeated Enter waits for preceding edits before planning the next keypress", async () => {
  const h = harness();
  let release;
  h.pause(new Promise((resolve) => { release = resolve; }));
  const first = h.enter(), second = h.enter();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.document.text, "# 1. hello");
  release(); await Promise.all([first, second]);
  assert.equal(h.document.text, "# 1. hello\n# ");
  assert.deepEqual(h.fallbacks, []);
});

test("Enter uses the VS Code indentation preference for the document's language", async () => {
  const manifest = require("../package.json");
  assert.equal(manifest.contributes.configuration.properties["commentFormat.indentSize"].scope, "language-overridable");
  const indentSizes = { python: 4, shellscript: 6 };
  for (const [languageId, indentSize] of Object.entries(indentSizes)) {
    const h = harness();
    h.document.languageId = languageId;
    h.document.text = "# choices:";
    h.vscode.workspace.getConfiguration = (section, scope) => {
      assert.equal(section, "commentFormat");
      assert.equal(scope.languageId, languageId);
      return { get: (key, fallback) => key === "indentSize" ? indentSizes[scope.languageId] : fallback };
    };
    await h.enter();
    assert.equal(h.document.text, "# choices:\n# " + " ".repeat(indentSize));
  }
});

test("a stale analysis falls back to the native command without applying an old plan", async () => {
  const h = harness(); let release;
  h.pause(new Promise((resolve) => { release = resolve; }));
  const command = h.enter();
  await new Promise((resolve) => setImmediate(resolve));
  h.document.text = "changed"; h.document.version++;
  release(); await command;
  assert.equal(h.document.text, "changed");
  assert.deepEqual(h.fallbacks, ["default:type"]);
});

test("switching editors during analysis does not type into the newly active editor", async () => {
  const h = harness(); let release;
  h.pause(new Promise((resolve) => { release = resolve; }));
  const command = h.enter();
  await new Promise((resolve) => setImmediate(resolve));
  h.vscode.window.activeTextEditor = {};
  release(); await command;
  assert.equal(h.document.text, "# 1. hello");
  assert.deepEqual(h.fallbacks, []);
});

test("disabling actions while a request is pending prevents custom edits", async () => {
  const h = harness(); let release;
  h.pause(new Promise((resolve) => { release = resolve; }));
  const command = h.enter();
  await new Promise((resolve) => setImmediate(resolve));
  h.enabled(false); release(); await command;
  assert.equal(h.document.text, "# 1. hello");
  assert.deepEqual(h.fallbacks, ["default:type"]);
});
