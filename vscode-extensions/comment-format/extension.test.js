const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

function harness() {
  const handlers = {}, registered = [], contexts = [], errors = [], processes = [];
  let languages = { go: { scanner: "go", documentCommand: "go-format", blockComments: true } };
  let configError;
  const preferences = {};
  const event = (name) => (callback) => { handlers[name] = callback; return { dispose() {} }; };
  const document = { languageId: "go", version: 1, getText: () => "// hello",
    positionAt: (n) => n };
  const editor = { document };
  const vscode = {
    window: {
      activeTextEditor: editor,
      createOutputChannel: () => ({ appendLine() {}, dispose() {} }),
      showErrorMessage: (message) => errors.push(message),
      onDidChangeTextEditorSelection: event("selection"),
      onDidChangeActiveTextEditor: event("editor"),
    },
    workspace: {
      getConfiguration: () => ({ get: (key, fallback) => preferences[key] ?? fallback }),
      onDidChangeTextDocument: event("change"), onDidCloseTextDocument: event("close"),
      onDidOpenTextDocument: event("open"), onDidChangeConfiguration: event("settings"),
      createFileSystemWatcher: () => ({
        onDidChange: event("reload"), onDidCreate: event("create"),
          onDidDelete: event("delete"), dispose() {},
      }),
    },
    languages: { registerDocumentFormattingEditProvider: (id, provider) => {
      const item = { id, provider, disposed: false, dispose() { this.disposed = true; } };
      registered.push(item); return item;
    } },
    commands: { executeCommand: (...args) => contexts.push(args) },
    RelativePattern: class {}, Range: class {}, TextEdit: { replace: (_range, text) => ({ text }) },
  };
  let actionServices, liveLanguages, clipboardServices;
  const modules = {
    vscode,
    child_process: { execFile: (...args) => {
      const callback = args.at(-1);
      processes.push({ args, finish: (text) => callback(null, text, "") });
      return { stdin: { on() {}, end() {} } };
    } },
    "./live/live-formatter": { LiveFormatter: class {
      run() { return Promise.resolve({ scanners: ["go", "python"] }); } } },
    "./engine": { CommentEngine: class {
      constructor(_formatter, languageFor) { this.languageFor = languageFor; }
      reset() {} close() {} analyze() {} run() {}
    } },
    "./live/live": { LiveReflow: class {
      constructor(_run, getLanguages) { liveLanguages = getLanguages; this.states = new Map(); }
      reset() {} close() {} leave() {} selected() {} changed() {} protectEnter() {}
    } },
    "./config": { configFile: () => "/tmp/comments.jsonc", loadConfig: (scanners) => {
      assert.ok(scanners.includes("go"));
      if (configError) throw new Error(configError);
      return languages;
    } },
    "./clipboard": { activate(_context, services) { clipboardServices = services; } },
    "./paragraph": { activate() {} },
    "./actions/actions": { configure: (services) => { actionServices = services; }, activate() {} },
  };
  const context = { process: { env: {} }, module: { exports: {} },
    require: (id) => modules[id] || require(id) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "extension.js"), "utf8"), context);
  const subscriptions = [];
  context.module.exports.activate({ subscriptions });
  return {
    document, editor, handlers, preferences, registered, contexts, errors, processes, subscriptions,
    clipboard: () => clipboardServices, actions: () => actionServices, liveLanguages: () => liveLanguages(),
    config: (value) => { languages = value; }, fail: (message) => { configError = message; },
    ready: () => new Promise((resolve) => setImmediate(resolve)),
    providers: () => registered.filter((item) => !item.disposed),
  };
}

test("registry reload updates all features and preserves the last good " +
  "configuration on errors", async () => {
  const h = harness();
  h.preferences.actions = true;
  await h.ready();
  assert.deepEqual(h.providers().map((p) => p.id), ["go"]);
  assert.equal(h.actions().enabled(h.document, "actions"), true);
  assert.equal(h.clipboard().languageFor(h.document).scanner, "go");
  h.config({ custom: { scanner: "python", documentCommand: "comment-format" } });
  await h.handlers.reload();
  assert.deepEqual(h.providers().map((p) => p.id), ["custom"]);
  assert.deepEqual(Object.keys(h.liveLanguages()), ["custom"]);
  assert.equal(h.actions().enabled(h.document, "actions"), false);
  h.document.languageId = "custom"; h.handlers.open();
  assert.equal(h.clipboard().languageFor(h.document).scanner, "python");
  assert.equal(h.actions().enabled(h.document, "actions"), true);
  assert.equal(h.contexts.at(-1)[2], true);
  h.fail("invalid scanner"); await h.handlers.reload();
  assert.equal(h.errors.length, 1);
  assert.deepEqual(h.providers().map((p) => p.id), ["custom"]);
  assert.equal(h.actions().enabled(h.document, "actions"), true);
});

test("document formatting remains available when interactive features are disabled", async () => {
  const h = harness(); await h.ready();
  assert.equal(h.actions().enabled(h.document, "actions"), false);
  assert.equal(h.actions().enabled(h.document, "liveReflow"), false);
  h.preferences.actions = true;
  h.preferences.liveReflow = true;
  h.handlers.settings();
  assert.equal(h.actions().enabled(h.document, "actions"), true);
  assert.equal(h.actions().enabled(h.document, "liveReflow"), true);
  delete h.preferences.actions;
  delete h.preferences.liveReflow;
  h.preferences.defaultFormatter = "another.formatter";
  h.handlers.settings();
  assert.equal(h.actions().enabled(h.document, "actions"), false);
  assert.equal(h.actions().enabled(h.document, "liveReflow"), false);
  const provider = h.providers()[0].provider;
  const result = provider.provideDocumentFormattingEdits(h.document, { tabSize: 4 }, {});
  const snapshot = JSON.parse(h.processes[0].args[2].env.COMMENT_FORMAT_CONFIG_SNAPSHOT)
    .languages.go;
  assert.equal(snapshot.blockComments, true);
  assert.equal(JSON.parse(h.processes[0].args[2].env.COMMENT_FORMAT_CONFIG_SNAPSHOT)
    .languages.go.scanner,
    "go");
  h.processes[0].finish("// changed");
  assert.equal((await result)[0].text, "// changed");

  const stale = provider.provideDocumentFormattingEdits(h.document, { tabSize: 4 }, {});
  h.handlers.settings(); // Discard results made obsolete by a settings change.
  h.processes[1].finish("// changed");
  assert.equal((await stale).length, 0);
});

test("disposing during a registry reload cannot register providers afterwards", async () => {
  const h = harness();
  h.subscriptions.at(-1).dispose();
  await h.ready();
  assert.equal(h.providers().length, 0);
});
