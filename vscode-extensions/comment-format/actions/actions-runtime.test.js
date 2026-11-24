const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const { analyze } = require("../test-support.test.cjs");

function harness() {
  const handlers = {};
  const event = (name) => (handler) => { handlers[name] = handler; return { dispose() {} }; };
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
    offsetAt(p) {
      return this.text.split("\n").slice(0, p.line).reduce((n, s) => n + s.length + 1, p.character);
    },
    positionAt(n) {
      const lines = this.text.slice(0, n).split("\n");
      return new Position(lines.length - 1, lines.at(-1).length);
    },
  };
  const commands = {}, fallbacks = [];
  const editor = {
    document, options: { tabSize: 4 },
    selections: [new Selection(new Position(0, 10), new Position(0, 10))],
    get selection() { return this.selections[0]; },
    set selection(value) { this.selections = [value]; },
    async edit(build) {
      const edits = [];
      build({
        replace: (range, text) => edits.push({
          start: document.offsetAt(range.start), end: document.offsetAt(range.end), text,
        }),
      });
      let cursor = document.offsetAt(this.selection.active);
      for (const edit of edits.sort((a, b) => b.start - a.start)) {
        document.text = document.text.slice(0, edit.start) + edit.text
          + document.text.slice(edit.end);
        if (edit.end <= cursor) cursor += edit.text.length - (edit.end - edit.start);
      }
      document.version++;
      handlers.change?.({ document });
      const at = document.positionAt(cursor); this.selection = new Selection(at, at);
      handlers.selection?.({ textEditor: editor, selections: editor.selections });
      return true;
    },
  };
  const vscode = {
    Position, Selection, Range, EndOfLine: { CRLF: 2 }, window: {
      activeTextEditor: editor,
      onDidChangeTextEditorSelection: event("selection"),
        onDidChangeActiveTextEditor: event("editor"),
    },
    workspace: {
      getConfiguration: () => ({ get: (_key, fallback) => fallback }),
      onDidChangeTextDocument: event("change"), onDidCloseTextDocument: event("close"),
      onDidChangeConfiguration: event("settings"),
    },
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
    document, editor, vscode, fallbacks, handlers,
    enter: () => commands["commentFormat.enter"](),
    backspace: () => commands["commentFormat.backspace"](),
    tab: () => commands["commentFormat.tab"](),
    setText(text) {
      document.text = text; document.version++;
      handlers.change({ document });
      this.move(text.length);
    },
    move(offset) {
      const at = document.positionAt(offset);
      editor.selection = new Selection(at, at);
      handlers.selection({ textEditor: editor, selections: editor.selections });
    },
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

test("queued Enter, Tab, and Enter indent a new bullet and resume its parent", async () => {
  const h = harness();
  h.document.languageId = "javascript";
  h.setText("// * dfg\n// * dfg\n// * gdfg");
  await Promise.all([h.enter(), h.tab()]);
  assert.equal(h.document.text, "// * dfg\n// * dfg\n// * gdfg\n//   * ");
  assert.equal(h.editor.selection.active.character, "//   * ".length);
  await h.enter();
  assert.equal(h.document.text, "// * dfg\n// * dfg\n// * gdfg\n// * ");
});

test("Tab uses commentFormat.indentSize and repeated Tab indents again", async () => {
  const h = harness();
  h.setText("# - ");
  h.vscode.workspace.getConfiguration = (section, scope) => {
    assert.equal(section, "commentFormat");
    assert.equal(scope.languageId, "python");
    return { get: (key, fallback) => key === "indentSize" ? 3 : fallback };
  };
  await Promise.all([h.tab(), h.tab()]);
  assert.equal(h.document.text, "#       - ");
  assert.equal(h.editor.selection.active.character, h.document.text.length);
  await h.backspace();
  assert.equal(h.document.text, "#       ");
});

for (const reason of ["ordinary text", "selection", "multiple cursors",
  "disabled", "stale analysis"]) {
  test(`Tab falls back to the editor for ${reason}`, async () => {
    const h = harness();
    h.setText(reason === "ordinary text" ? "# text" : "# - ");
    if (reason === "selection") h.editor.selections[0].anchor = new h.vscode.Position(0, 0);
    if (reason === "multiple cursors") h.editor.selections.push(h.editor.selection);
    if (reason === "disabled") h.enabled(false);
    if (reason === "stale analysis") {
      let release;
      h.pause(new Promise((resolve) => { release = resolve; }));
      const command = h.tab();
      await new Promise((resolve) => setImmediate(resolve));
      h.setText("# changed"); release(); await command;
    } else await h.tab();
    assert.deepEqual(h.fallbacks, ["tab"]);
    assert.equal(h.document.text,
      reason === "stale analysis" ? "# changed" : reason === "ordinary text" ? "# text" : "# - ");
  });
}

test("Tab's keybinding respects completion, snippets, focus " +
  "navigation, and the actions setting", () => {
  const manifest = require("../package.json");
  assert.ok(manifest.contributes.commands.some(
    (command) => command.command === "commentFormat.tab"));
  const binding = manifest.contributes.keybindings.find(
    (binding) => binding.command === "commentFormat.tab");
  assert.equal(binding.key, "tab");
  for (const condition of ["editorTextFocus", "!editorTabMovesFocus", "!suggestWidgetVisible",
    "!inlineSuggestionVisible", "!inSnippetMode", "commentFormat.actionsEnabled"]) {
    assert.ok(binding.when.split(" && ").includes(condition));
  }
});

for (const marker of ["name: ", "name - ", ""]) {
  for (const action of ["enter", "backspace"]) {
    test(`${action} immediately after Enter handles an untouched ${JSON.stringify(marker)} item`,
      async () => {
      const h = harness();
      const initial = `# intro:\n#   * choices:\n#       ${marker}last item`;
      h.setText(initial);
      // Queue both keys before the first analysis finishes, as fast typing does.
      await Promise.all([h.enter(), h[action]()]);
      assert.equal(h.document.text, initial + (action === "enter" ? "\n#   * " : "\n#   "));
      assert.equal(h.editor.selection.active.character, h.document.text.split("\n").at(-1).length);
      assert.deepEqual(h.fallbacks, []);
    });
  }
}

test("successive Enter presses exit manual and traditional parents " +
  "one level at a time", async () => {
  const h = harness();
  const initial = "# intro:\n#   8. outer:\n#         name: choices:" +
    "\n#                     last item";
  h.setText(initial);
  await h.enter();
  assert.equal(h.document.text, initial + "\n#                     ");
  await h.enter();
  assert.equal(h.document.text, initial + "\n#         ");
  await h.enter();
  assert.equal(h.document.text, initial + "\n#   9. ");
});

test("Backspace can dedent a manual item produced by exiting a traditional list", async () => {
  const h = harness();
  const initial = "# intro:\n#   * choices:\n#       name: options:\n#               - last item";
  h.setText(initial);
  await h.enter(); await h.enter();
  assert.equal(h.document.text, initial + "\n#       ");
  await h.backspace();
  assert.equal(h.document.text, initial + "\n#   ");
  await h.backspace();
  assert.equal(h.document.text, initial + "\n# ");
  await h.backspace();
  assert.deepEqual(h.fallbacks, ["deleteLeft"]);
});

for (const action of ["enter", "backspace"]) {
  for (const invalidate of ["existing blank", "cursor away and back", "typed then deleted",
    "undo redo", "editor switch", "settings", "close"]) {
    test(`${action} uses ordinary behavior after ${invalidate}`, async () => {
      const h = harness();
      const initial = "# intro:\n#   * choices:\n#       name: last item";
      h.setText(initial);
      if (invalidate === "existing blank") h.setText(initial + "\n#       ");
      else {
        await h.enter();
        const blank = h.document.text;
        if (invalidate === "cursor away and back") {
          h.move(blank.length - 1); h.move(blank.length);
        } else if (invalidate === "typed then deleted" || invalidate === "undo redo") {
          h.setText(invalidate === "undo redo" ? initial : blank + "x");
          h.setText(blank);
        } else if (invalidate === "editor switch") {
          h.handlers.editor({}); h.handlers.editor(h.editor);
        } else if (invalidate === "settings") h.handlers.settings({});
        else h.handlers.close(h.document);
      }
      await h[action]();
      assert.equal(h.document.text,
        initial + "\n#       " + (action === "enter" ? "\n#       " : ""));
      assert.deepEqual(h.fallbacks, action === "backspace" ? ["deleteLeft"] : []);
      if (action === "enter") {
        // An ordinary blank-line Enter must not re-arm the temporary behavior.
        await h.backspace();
        assert.deepEqual(h.fallbacks, ["deleteLeft"]);
      }
    });
  }
}

for (const action of ["enter", "backspace"]) {
  test(`traditional markers keep structural ${action} behavior after navigation`, async () => {
    const h = harness();
    const initial = "# 1. outer\n#     - last item";
    h.setText(initial);
    await h.enter();
    const end = h.document.text.length;
    h.move(0); h.move(end);
    await h[action]();
    assert.equal(h.document.text, initial + (action === "enter" ? "\n# 2. " : "\n#     "));
    assert.deepEqual(h.fallbacks, []);
  });
}

test("manual exits work in block comments and retain the closing delimiter", async () => {
  const h = harness();
  h.document.languageId = "javascript";
  const initial = "/**\n * - choices:\n *     name: last item";
  h.setText(initial + "\n */"); h.move(initial.length);
  await h.enter(); await h.backspace();
  assert.equal(h.document.text, initial + "\n * \n */");
});

test("Backspace on an outermost manual item returns to its introducer's indentation", async () => {
  const h = harness();
  const initial = "# intro:\n#       name: last item";
  h.setText(initial);
  await h.enter(); await h.backspace();
  assert.equal(h.document.text, initial + "\n# ");
});

test("Backspace retains the parent's tabs without creating its marker", async () => {
  const h = harness();
  const initial = "#\t8. choices:\n#\t\tlast item";
  h.setText(initial);
  await h.enter(); await h.backspace();
  assert.equal(h.document.text, initial + "\n#\t");
});

test("navigation during analysis cancels the temporary Backspace behavior", async () => {
  const h = harness();
  const initial = "# intro:\n#   * choices:\n#       name: last item";
  h.setText(initial); await h.enter();
  let release;
  h.pause(new Promise((resolve) => { release = resolve; }));
  const command = h.backspace();
  await new Promise((resolve) => setImmediate(resolve));
  const end = h.document.text.length;
  h.move(0); h.move(end);
  release(); await command;
  assert.equal(h.document.text, initial + "\n#       ");
  assert.deepEqual(h.fallbacks, ["deleteLeft"]);
});

for (const command of ["enter", "backspace"]) {
  test(`spaced own-line items retain immediate ${command} behavior after a two-line insertion`,
    async () => {
    const h = harness();
    const initial =
      "# * choices:\n#     item1\n#       description one\n#\n#     item2\n#       description two";
    h.setText(initial);
    await h.enter();
    assert.equal(h.document.text, initial + "\n#\n#     ");
    assert.equal(h.editor.selection.active.line, initial.split("\n").length + 1);
    await h[command]();
    assert.equal(h.document.text, initial + (command === "enter" ? "\n#\n# * " : "\n#\n# "));
    assert.deepEqual(h.fallbacks, []);
  });
}

test("Enter uses the VS Code indentation preference for the document's language", async () => {
  const manifest = require("../package.json");
  assert.equal(manifest.contributes.configuration.properties["commentFormat.indentSize"].scope,
    "language-overridable");
  const indentSizes = { python: 4, shellscript: 6 };
  for (const [languageId, indentSize] of Object.entries(indentSizes)) {
    const h = harness();
    h.document.languageId = languageId;
    h.document.text = "# choices:";
    h.vscode.workspace.getConfiguration = (section, scope) => {
      assert.equal(section, "commentFormat");
      assert.equal(scope.languageId, languageId);
      return { get: (key, fallback) =>
        key === "indentSize" ? indentSizes[scope.languageId] : fallback };
    };
    await h.enter();
    assert.equal(h.document.text, "# choices:\n# " + " ".repeat(indentSize));
    await h.backspace();
    assert.equal(h.document.text, "# choices:\n# ");
  }
});

for (const [language, initial, restored, remaining] of [
  ["javascript", "// This is my list:", "// ", []],
  ["javascript", "// * outer list item\n// * i will introduce another list:", "//   ", ["// "]],
  ["python", "# 1. choices:", "#    ", ["# "]],
  ["python", "# intro:\n#   name: choices:", "#         ", ["#   ", "# "]],
  ["python", "# intro:\n#   name:\n#     description:", "#     ", ["#   ", "# "]],
  ["python", "#\tintro:", "#\t", []],
]) {
  for (const extraEnters of [0, 1, 2]) {
    test(`Backspace cancels colon indentation after ${extraEnters} blank lines: ` +
      `${JSON.stringify(initial)}`,
      async () => {
      const h = harness();
      h.document.languageId = language;
      h.setText(initial);
      await h.enter();
      const indented = h.document.text.split("\n").at(-1);
      assert.ok(indented.length > restored.length);
      for (let i = 0; i < extraEnters; i++) await h.enter();
      assert.equal(h.document.text, initial + ("\n" + indented).repeat(extraEnters + 1));
      await h.backspace();
      assert.equal(h.document.text,
        initial + ("\n" + indented).repeat(extraEnters) + "\n" + restored);
      assert.equal(h.editor.selection.active.character, restored.length);
      assert.deepEqual(h.fallbacks, []);
      for (const column of remaining) {
        await h.backspace();
        assert.equal(h.document.text,
          initial + ("\n" + indented).repeat(extraEnters) + "\n" + column);
        assert.equal(h.editor.selection.active.character, column.length);
        assert.deepEqual(h.fallbacks, []);
      }
      await h.backspace();
      assert.deepEqual(h.fallbacks, ["deleteLeft"]);
    });
  }
}

test("Backspace after a colon cancels reused deeper indentation " +
  "before existing content", async () => {
  const h = harness();
  h.setText("# intro:\n#         existing content");
  h.move("# intro:".length);
  await h.enter();
  assert.equal(h.document.text, "# intro:\n#         \n#         existing content");
  await h.backspace();
  assert.equal(h.document.text, "# intro:\n# \n#         existing content");
});

const listMarkers = ["* ", "- ", "9. ", "9) ", "(9) ", "name: ", "name - ", ""];
for (const parent of listMarkers.filter(Boolean)) {
  for (const child of listMarkers) {
    test(`repeated Backspace exits ${JSON.stringify(child)} inside ${JSON.stringify(parent)}`,
      async () => {
      const h = harness();
      const initial = `# intro:\n#   ${parent}choices:\n#             ${child}last item`;
      h.setText(initial); await h.enter();
      const columns = /^[*\-\d(]/.test(child) ? [13, 3, 1] : [3, 1];
      for (const width of columns) {
        await h.backspace();
        assert.equal(h.document.text, initial + "\n#" + " ".repeat(width));
        assert.equal(h.editor.selection.active.character, 1 + width);
        assert.deepEqual(h.fallbacks, []);
      }
      await h.backspace();
      assert.deepEqual(h.fallbacks, ["deleteLeft"]);
    });
  }
}

for (const label of ["Name", "name:", "name -"]) {
  test(`own-line ${label} traverses every parent column`, async () => {
    const h = harness();
    const initial =
      `# intro:\n#   * outer:\n#         options: choices:` +
        `\n#                     ${label}\n#                       description`;
    h.setText(initial); await h.enter();
    for (const width of [9, 3, 1]) {
      await h.backspace();
      assert.equal(h.document.text, initial + "\n#" + " ".repeat(width));
      assert.deepEqual(h.fallbacks, []);
    }
    await h.backspace();
    assert.deepEqual(h.fallbacks, ["deleteLeft"]);
  });
}

test("own-line content indentation steps back to its marker before the parents", async () => {
  const h = harness();
  const initial = "# intro:\n#   * outer:\n#         Name\n#           existing description";
  h.setText(initial); h.move(initial.indexOf("Name") + 4);
  await h.enter();
  for (const width of [9, 3, 1]) {
    await h.backspace();
    assert.equal(h.document.text, initial.replace("Name\n", "Name\n#" + " ".repeat(width) + "\n"));
    assert.deepEqual(h.fallbacks, []);
  }
});

test("traditional markers can begin successive exits without being created by Enter", async () => {
  const h = harness();
  const initial = "# * outer\n#     9) middle\n#            (3) ";
  h.setText(initial);
  for (const width of [12, 5, 1]) {
    await h.backspace();
    assert.equal(h.document.text,
      initial.slice(0, initial.lastIndexOf("\n") + 1) + "#" + " ".repeat(width));
    assert.deepEqual(h.fallbacks, []);
  }
  await h.backspace();
  assert.deepEqual(h.fallbacks, ["deleteLeft"]);
});

test("successive exits preserve tabs and stop at the introducing paragraph", async () => {
  const h = harness();
  const initial = "# intro:\n#\t* outer:\n#\t\tname: last item";
  h.setText(initial); await h.enter();
  await h.backspace();
  assert.equal(h.document.text, initial + "\n#\t");
  await h.backspace();
  assert.equal(h.document.text, initial + "\n# ");
  assert.deepEqual(h.fallbacks, []);
});

for (const change of ["move", "edit", "editor", "settings"]) {
  test(`successive indentation exits expire after ${change}`, async () => {
    const h = harness();
    h.setText("# * outer\n#     - inner"); await h.enter(); await h.backspace();
    const blank = h.document.text;
    if (change === "move") { h.move(0); h.move(blank.length); }
    if (change === "edit") { h.setText(blank + "x"); h.setText(blank); }
    if (change === "editor") { h.handlers.editor({}); h.handlers.editor(h.editor); }
    if (change === "settings") h.handlers.settings({});
    await h.backspace();
    assert.equal(h.document.text, blank);
    assert.deepEqual(h.fallbacks, ["deleteLeft"]);
  });
}

for (const change of ["move", "edit", "editor", "settings"]) {
  test(`colon indentation cancellation expires after ${change}`, async () => {
    const h = harness();
    h.setText("# intro:"); await h.enter();
    const blank = h.document.text;
    if (change === "move") { h.move(0); h.move(blank.length); }
    if (change === "edit") { h.setText(blank + "x"); h.setText(blank); }
    if (change === "editor") { h.handlers.editor({}); h.handlers.editor(h.editor); }
    if (change === "settings") h.handlers.settings({});
    await h.backspace();
    assert.equal(h.document.text, blank);
    assert.deepEqual(h.fallbacks, ["deleteLeft"]);
  });
}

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
