const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

class Position {
  constructor(line, character = 0) { Object.assign(this, { line, character }); }
}
class Selection {
  constructor(anchor, active) { Object.assign(this, { anchor, active }); }
}
function harness() {
  const commands = {}, handlers = {}, editors = new Map(), calls = [];
  const event = (name) => (handler) => { handlers[name] = handler; return { dispose() {} }; };
  const vscode = {
    Position, Selection, Range: class {}, TextEditorSelectionChangeKind: { Mouse: 2, Command: 3 },
    TabInputTextDiff: class { constructor(original) { this.original = original; } },
    window: {
      tabGroups: { activeTabGroup: {} },
      onDidChangeActiveTextEditor: event("editor"),
      onDidChangeTextEditorSelection: event("selection"),
      async showTextDocument(uri) {
        await Promise.resolve();
        if (failOpen) throw new Error("Cannot open file");
        const editor = editors.get(uri.toString());
        vscode.window.activeTextEditor = editor;
        handlers.editor(editor);
        return editor;
      },
    },
    workspace: { onDidChangeTextDocument: event("change") },
    commands: {
      registerCommand: (id, action) => { commands[id] = action; return { dispose() {} }; },
      async executeCommand(id) { calls.push(id); await change(id); },
    },
  };
  function makeEditor(uri) {
    let selection = new Selection(new Position(0), new Position(0));
    const editor = {
      document: { uri, validatePosition: (p) => p }, viewColumn: 1,
      get selection() { return selection; },
      set selection(value) {
        selection = value;
        queueMicrotask(() => handlers.selection?.({ textEditor: editor, kind: 3 }));
      },
      revealRange() {},
    };
    editors.set(uri, editor); return editor;
  }
  let failOpen = false;
  let change = () => {};
  vscode.window.activeTextEditor = makeEditor("file:///a");
  const context = { module: { exports: {} }, setTimeout, clearTimeout,
    require: (id) => id === "vscode" ? vscode : require(id) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "extension.js"), "utf8"), context);
  context.module.exports.activate({ subscriptions: [] });
  return {
    vscode, calls,
    go: (name, args) => commands[`editorNavigation.${name}`](args),
    async clickInto(line, uri) {
      const editor = editors.get(uri) || makeEditor(uri);
      vscode.window.activeTextEditor = editor;
      handlers.editor(editor);
      const p = new Position(line, 2);
      editor.selection = new Selection(p, p);
      handlers.selection({ textEditor: editor, kind: 2 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    async move(line, uri = "file:///a", kind = 2) {
      const editor = editors.get(uri) || makeEditor(uri);
      vscode.window.activeTextEditor = editor;
      const p = new Position(line, 2);
      editor.selection = new Selection(p, p);
      handlers.selection({ textEditor: editor, kind });
      await Promise.resolve();
    },
    at: () => {
      const editor = vscode.window.activeTextEditor;
      return [editor.document.uri, editor.selection.anchor.line, editor.selection.active.line];
    },
    change: (action) => { change = action; },
    failOpen: (value) => { failOpen = value; },
  };
}

test("clicking between editors records the clicked position without an intermediate stop", async () => {
  const h = harness();
  await h.move(20);
  await h.clickInto(40, "file:///b");
  await h.go("back");
  assert.deepEqual(h.at(), ["file:///a", 20, 20]);
  await h.go("forward");
  assert.deepEqual(h.at(), ["file:///b", 40, 40]);
});

test("Shift Back/Forward keeps its anchor and does not destroy the forward route", async () => {
  const h = harness();
  await h.move(20); await h.move(40);
  await h.go("backSelect"); assert.deepEqual(h.at(), ["file:///a", 40, 20]);
  await h.go("backSelect"); assert.deepEqual(h.at(), ["file:///a", 40, 0]);
  await h.go("forwardSelect"); assert.deepEqual(h.at(), ["file:///a", 40, 20]);
  await h.go("forwardSelect"); assert.deepEqual(h.at(), ["file:///a", 40, 40]);
  await h.go("back"); assert.deepEqual(h.at(), ["file:///a", 20, 20]);
  await h.go("forward"); assert.deepEqual(h.at(), ["file:///a", 40, 40]);
});

test("file switches collapse selections; subsequent same-file jumps establish a new anchor", async () => {
  const h = harness();
  await h.move(20); await h.move(40, "file:///b");
  await h.go("backSelect"); assert.deepEqual(h.at(), ["file:///a", 20, 20]);
  await h.go("backSelect"); assert.deepEqual(h.at(), ["file:///a", 20, 0]);
  await h.go("forwardSelect"); assert.deepEqual(h.at(), ["file:///a", 20, 20]);
  await h.go("forwardSelect"); assert.deepEqual(h.at(), ["file:///b", 40, 40]);
});

test("queued history commands wait for file opening; an open failure leaves history usable", async () => {
  const h = harness();
  await h.move(20); await h.move(40, "file:///b");
  h.failOpen(true);
  await assert.rejects(h.go("back"), /Cannot open/);
  h.failOpen(false);
  await Promise.all([h.go("backSelect"), h.go("backSelect")]);
  assert.deepEqual(h.at(), ["file:///a", 20, 0]);
});

for (const command of ["workbench.action.editor.previousChange", "workbench.action.editor.nextChange",
  "workbench.action.compareEditor.previousChange", "workbench.action.compareEditor.nextChange"]) {
  test(`hunk selection retains the anchor and uses ${command}`, async () => {
    const h = harness();
    await h.move(20);
    const editor = h.vscode.window.activeTextEditor;
    h.change(() => { editor.selection = new Selection(new Position(40), new Position(40)); });
    await h.go("changeSelect", { command });
    assert.deepEqual(h.at(), ["file:///a", 20, 40]);
    h.change(() => { editor.selection = new Selection(new Position(10), new Position(10)); });
    await h.go("changeSelect", { command });
    assert.deepEqual(h.at(), ["file:///a", 20, 10]);
    assert.deepEqual(h.calls, [command, command]);
  });
}

test("hunk navigation cannot create a selection across documents or run arbitrary commands", async () => {
  const h = harness();
  h.change(async () => h.move(40, "file:///b"));
  await h.go("changeSelect", { command: "workbench.action.editor.nextChange" });
  assert.deepEqual(h.at(), ["file:///b", 40, 40]);
  await h.go("changeSelect", { command: "deleteAll" });
  assert.equal(h.calls.length, 1);
});

test("original-side diff navigation maps the cursor both ways and preserves the chosen side", async () => {
  const h = harness();
  await h.move(40, "file:///modified");
  const modified = h.vscode.window.activeTextEditor;
  await h.move(20, "file:///a");
  const original = h.vscode.window.activeTextEditor;
  h.vscode.window.tabGroups.activeTabGroup.activeTab = {
    input: new h.vscode.TabInputTextDiff("file:///a"),
  };
  let switches = 0;
  h.change((command) => {
    if (command === "diffEditor.switchSide") {
      switches++;
      const next = switches % 2 ? modified : original;
      h.vscode.window.activeTextEditor = next;
      const position = new Position(switches % 2 ? 25 : 60);
      next.selection = new Selection(position, position);
    } else {
      assert.equal(h.vscode.window.activeTextEditor, modified);
      assert.equal(modified.selection.active.line, 25);
      const position = new Position(65);
      modified.selection = new Selection(position, position);
    }
  });
  await h.go("changeSelect", { command: "workbench.action.compareEditor.nextChange" });
  assert.deepEqual(h.at(), ["file:///a", 20, 60]);
  assert.deepEqual(h.calls, ["diffEditor.switchSide", "workbench.action.compareEditor.nextChange",
    "diffEditor.switchSide"]);
  await h.go("back");
  assert.deepEqual(h.at(), ["file:///a", 20, 20]);
});
