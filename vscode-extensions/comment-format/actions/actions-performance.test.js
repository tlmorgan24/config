const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { performance } = require("node:perf_hooks");
const test = require("node:test");
const { binary } = require("../test-support.test.cjs");
const { LiveFormatter } = require("../live/live-formatter");

// Exercise the real IPC boundary and JS edit planner. Diagnostics are timings, not pass/fail
// thresholds: machine load must not make correctness tests flaky.
test("Enter/Backspace latency through the persistent helper and edit planner", async (t) => {
  const vscode = {
    EndOfLine: { CRLF: 2 },
    workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
  };
  const load = (filename) => {
    const context = { module: { exports: {} }, require: () => vscode };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, filename), "utf8"), context);
    return context.module.exports;
  };
  const { CommentEngine } = load("../engine.js");
  const { planEnter, planBackspace } = load("actions.js");
  // Concurrent test files also build helpers; allow startup under that load. Measurements begin
  // only after the capabilities request has warmed it.
  const worker = new LiveFormatter(binary, { timeout: 10000 });
  t.after(() => worker.dispose());
  await worker.run({}, { operation: "capabilities" }); // Extension startup warms the helper.
  const language = { scanner: "go", width: 100, tabWidth: 4, minColWidth: 30, tableGap: 2 };
  const engine = new CommentEngine(worker, () => language);
  const percentile = (samples, q) =>
    [...samples].sort((a, b) => a - b)[Math.floor(samples.length * q)];

  for (const size of [100, 4000, 20000]) {
    const target = Math.floor(size / 2);
    const lines = Array.from({ length: size }, (_, i) => `var value${i} = 1`);
    lines.splice(target, 0, "// 9. first item", "//    continuation", "// 15. later item");
    const base = lines.join("\n");
    const document = {
      version: 1, languageId: "go", lineCount: lines.length, eol: 1,
      text: base, getText() { return this.text; }, lineAt: (line) => ({ text: lines[line] }),
    };
    const misses = [], hits = [];
    for (let i = 0; i < 65; i++) {
      // A changed source forces lexical scanning, as typing before a keypress does.
      document.text = base + `\nvar revision${i} = 1`; document.version++;
      const start = performance.now();
      const analysis = await engine.analyze(document, { tabSize: 4 }, [target]);
      const analyzed = { ...document, analysis };
      const enter = planEnter(analyzed, { line: target, character: lines[target].length });
      const backspace = planBackspace(analyzed, { line: target, character: "// 9. ".length });
      if (i >= 5) misses.push(performance.now() - start);
      assert.ok(enter?.edits.length);
      assert.ok(backspace?.edits.length);
      assert.equal(Object.keys(analysis.lines).length, 3,
        "unrelated source must not be serialized as action context");
      const warmStart = performance.now();
      const cached = await engine.analyze(document, { tabSize: 4 }, [target + 1]);
      assert.equal(cached, analysis);
      planEnter({ ...document, analysis: cached },
        { line: target, character: lines[target].length });
      if (i >= 5) hits.push(performance.now() - warmStart);
    }
    t.diagnostic(`${size} code lines: changed-version analyze + Enter and Backspace plans ` +
      `p50=${percentile(misses, 0.5).toFixed(2)}` +
      ` ms p95=${percentile(misses, 0.95).toFixed(2)}` +
      ` ms; cached Enter p50=${percentile(hits, 0.5).toFixed(3)}` +
      ` ms p95=${percentile(hits, 0.95).toFixed(3)} ms`);
    engine.close(document);
  }
});
