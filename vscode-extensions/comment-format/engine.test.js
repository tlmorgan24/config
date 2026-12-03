const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

function harness() {
  const context = { module: { exports: {} } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "engine.js"), "utf8"), context);
  const calls = [];
  const language = { scanner: "python", blockComments: false, width: 100, tabWidth: 4,
    minColWidth: 30, tableGap: 2 };
  const languages = { python: language };
  const worker = { run: (key, request) =>
    new Promise((resolve, reject) => calls.push({ key, request, resolve, reject })) };
  const engine = new context.module.exports.CommentEngine(worker,
    (doc) => languages[doc.languageId]);
  const document = { languageId: "python", version: 1, getText: () => "# hello" };
  return { engine, document, language, languages, calls,
    blocks: (value) => { languages.python = { ...languages.python, blockComments: value }; } };
}

test("actions reuse analysis for one document version; " +
  "live uses a separate queue slot", async () => {
  const h = harness();
  const a = h.engine.analyze(h.document, { tabSize: 2 });
  const b = h.engine.analyze(h.document, { tabSize: 2 });
  assert.equal(a, b);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].request.scanner, "python");
  assert.equal(h.calls[0].request.tabWidth, 2);
  const live = h.engine.run(h.document, { source: "# hello", operation: "reflow" });
  assert.notEqual(h.calls[0].key, h.calls[1].key);
  h.calls[0].resolve({ lines: {} }); h.calls[1].resolve(null);
  assert.deepEqual(await a, { lines: {} }); await live;
  assert.equal(h.engine.analyze(h.document, { tabSize: 2 }), a);
});

test("document changes invalidate in-flight analysis and coalesce later snapshots", async () => {
  const h = harness();
  const old = h.engine.analyze(h.document);
  h.document.version++;
  const current = h.engine.analyze(h.document);
  assert.equal(h.calls[0].key, h.calls[1].key);
  h.calls[0].resolve({ lines: { old: true } }); h.calls[1].resolve({ lines: {} });
  assert.equal(await old, null);
  assert.deepEqual(await current, { lines: {} });
});

for (const change of [
  (h) => h.engine.reset(),
  (h) => h.engine.close(h.document),
  (h) => { h.document.isClosed = true; },
  (h) => { h.languages.python = { ...h.language }; },
  (h) => h.blocks(true),
]) test("closed documents and changed configuration reject in-flight results", async () => {
  const h = harness();
  const request = h.engine.analyze(h.document);
  change(h); h.calls[0].resolve({ lines: {} });
  assert.equal(await request, null);
});

test("block preference and tab width participate in the analysis cache", async () => {
  const h = harness();
  const a = h.engine.analyze(h.document);
  h.calls[0].resolve({ lines: {} }); await a;
  h.blocks(true);
  const b = h.engine.analyze(h.document);
  assert.equal(h.calls[1].request.blockComments, true);
  h.calls[1].resolve({ lines: {} }); await b;
  const c = h.engine.analyze(h.document, { tabSize: 8 });
  assert.equal(h.calls[2].request.tabWidth, 8);
  h.calls[2].resolve({ lines: {} }); await c;

});

test("helper errors can be retried and unsupported languages " +
  "never serialize a document", async () => {
  const h = harness();
  const a = h.engine.analyze(h.document);
  h.calls[0].resolve({ error: "failed" });
  await assert.rejects(a, /failed/);
  const b = h.engine.analyze(h.document);
  h.calls[1].resolve({ lines: {} }); await b;
  h.document.languageId = "unknown";
  h.document.getText = () => { throw new Error("unexpected document read"); };
  assert.equal(await h.engine.analyze(h.document), null);
  assert.equal(await h.engine.run(h.document, {}), null);
  assert.equal(h.calls.length, 2);
});

test("actions analyze only selected regions and reuse the result " +
  "while moving inside them", async () => {
  const h = harness();
  const first = h.engine.analyze(h.document, {}, [2]);
  assert.deepEqual(Array.from(h.calls[0].request.lines), [2]);
  h.calls[0].resolve({ lines: {}, ranges: [{ start: { line: 1 }, end: { line: 5 } }] });
  await first;
  assert.equal(h.engine.analyze(h.document, {}, [4]), first);
  const next = h.engine.analyze(h.document, {}, [8]);
  assert.equal(h.calls.length, 2);
  h.calls[1].resolve({ lines: {}, ranges: [] }); await next;
});

test("clipboard shares the scanner configuration and has independent request slots", async () => {
  const h = harness();
  const first = h.engine.clipboard(h.document);
  const second = h.engine.clipboard(h.document);
  assert.equal(h.calls[0].request.operation, "clipboard");
  assert.equal(h.calls[0].request.scanner, "python");
  assert.equal(h.calls[0].request.source, "# hello");
  assert.notEqual(h.calls[0].key, h.calls[1].key);
  h.calls[0].resolve({ lines: {} }); h.calls[1].resolve({ lines: {} });
  await first; await second;
  h.document.languageId = "unknown";
  assert.equal(await h.engine.clipboard(h.document), null);
});
