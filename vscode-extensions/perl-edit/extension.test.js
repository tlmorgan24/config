const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function selection(start = 0, end = start, character = 0, isEmpty = true) {
  return { start: { line: start, character: 0 }, end: { line: end, character }, isEmpty };
}

function harness() {
  const calls = [];
  const terminal = {
    show: (preserveFocus) => calls.push(["show", preserveFocus]),
    sendText: (text, enter) => calls.push(["send", text, enter]),
  };
  const editor = {
    selection: selection(),
    document: {
      uri: { scheme: "file", fsPath: "/tmp/file" }, isDirty: false, isUntitled: false,
      async save() { calls.push(["save"]); return true; },
    },
  };
  let command;
  const events = {};
  const vscode = {
    window: {
      onDidOpenTerminal: (handler) => { events.open = handler; return { dispose() {} }; },
      onDidStartTerminalShellExecution: (handler) => { events.start = handler; return { dispose() {} }; },
      onDidEndTerminalShellExecution: (handler) => { events.end = handler; return { dispose() {} }; },
      activeTextEditor: editor,
      createTerminal: (options) => { calls.push(["create", options]); return terminal; },
      showErrorMessage: async (text) => calls.push(["error", text]),
    },
    commands: {
      registerCommand: (_id, action) => { command = action; return { dispose() {} }; },
      executeCommand: async () => {},
    },
  };
  const context = { module: { exports: {} }, require: (id) => id === "vscode" ? vscode : require(id) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "extension.js"), "utf8"), context);
  context.module.exports.activate({ subscriptions: [] });
  return { ...context.module.exports, calls, editor, vscode, events, run: () => command() };
}

function decode(input) {
  const match = /^\x1b\[200~(.*?)\x1b\[201~\x01((?:\x1b\[C)*)$/u.exec(input);
  assert.ok(match, "uses bracketed paste followed by cursor movement");
  assert.ok(!/[\r\n]/u.test(input), "does not execute the command");
  const cursor = match[2].length / 3;
  return match[1].slice(0, cursor) + "|" + match[1].slice(cursor);
}

test("empty selection places the cursor between Perl quotes and quotes the absolute path", () => {
  const h = harness();
  assert.equal(decode(h.prepareCommand(selection(), "/tmp/it's $(echo bad) £😀")),
    "p -i '|' '/tmp/it'\\''s $(echo bad) £😀'");
});

test("selected lines use one-based inclusive bounds, excluding an unselected final line", () => {
  const h = harness();
  for (const [range, expected] of [
    [selection(2, 5, 4, false), "3..6"],
    [selection(2, 5, 0, false), "3..5"],
    [selection(2, 2, 4, false), "3..3"],
  ]) {
    assert.equal(decode(h.prepareCommand(range, "/tmp/file")),
      `p -i 'if (${expected}) { | } else { print }' '/tmp/file'`);
  }
});

test("saves before creating, showing and focusing the terminal, and never sends Enter", async () => {
  const h = harness();
  h.editor.document.isDirty = true;
  await h.run();
  assert.deepEqual(h.calls.map((call) => call[0]), ["save", "create", "show", "send"]);
  assert.equal(h.calls[2][1], false);
  assert.equal(h.calls[3][2], false);
  assert.equal(decode(h.calls[3][1]), "p -i '|' '/tmp/file'");
});

test("save cancellation and cancelled Save As leave the terminal alone", async () => {
  const h = harness();
  h.editor.document.isDirty = true;
  h.editor.document.save = async () => false;
  await h.run();
  assert.equal(h.calls.length, 0);
  h.editor.document.isUntitled = true;
  await h.run();
  assert.equal(h.calls.length, 0);
});

test("reuses the active terminal and gives it focus", async () => {
  const h = harness();
  h.vscode.window.activeTerminal = {
    shellIntegration: {},
    show: (preserveFocus) => h.calls.push(["show", preserveFocus]),
    sendText: (text, enter) => h.calls.push(["send", text, enter]),
  };
  h.events.end({ terminal: h.vscode.window.activeTerminal });
  await h.run();
  assert.deepEqual(h.calls.map((call) => call[0]), ["show", "send"]);
  assert.equal(h.calls[0][1], false);
  assert.equal(h.calls[1][2], false);
});

test("a busy terminal gets a new terminal; after completion it can be reused", async () => {
  const h = harness();
  const terminal = { shellIntegration: {}, show() {}, sendText() {} };
  h.vscode.window.activeTerminal = terminal;
  h.events.open(terminal);
  h.events.start({ terminal });
  await h.run();
  assert.equal(h.calls[0][0], "create");
  h.calls.length = 0;
  h.events.end({ terminal });
  await h.run();
  assert.equal(h.calls.length, 0, "reuses the existing terminal after its command ends");
});

test("unknown terminal state or absent shell integration gets a new terminal", async () => {
  for (const shellIntegration of [undefined, {}]) {
    const h = harness();
    h.vscode.window.activeTerminal = { shellIntegration };
    await h.run();
    assert.equal(h.calls[0][0], "create");
  }
});

test("Save As uses the saved document's path and selection", async () => {
  const h = harness();
  h.editor.document.isUntitled = true;
  h.vscode.commands.executeCommand = async () => {
    h.vscode.window.activeTextEditor = {
      document: { uri: { scheme: "file", fsPath: "/tmp/saved" } },
      selection: selection(0, 1, 1, false),
    };
  };
  await h.run();
  assert.equal(decode(h.calls.at(-1)[1]), "p -i 'if (1..2) { | } else { print }' '/tmp/saved'");
});

test("control characters in paths and non-file documents cannot inject terminal input", async () => {
  const h = harness();
  h.editor.document.uri.fsPath = "/tmp/a\nb";
  await h.run();
  assert.equal(h.calls[0][0], "error");
  assert.equal(h.calls.length, 1);
  h.calls.length = 0;
  h.editor.document.uri.scheme = "git";
  await h.run();
  assert.equal(h.calls[0][0], "error");
  assert.equal(h.calls.length, 1);
});
