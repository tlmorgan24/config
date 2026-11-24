const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { loadConfig } = require("./config");

test("one registry supports new language aliases with validated scanner families", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "comment-config-test-"));
  const previous = process.env.COMMENT_FORMAT_CONFIG;
  t.after(() => {
    fs.rmSync(directory, { recursive: true, force: true });
    if (previous === undefined) delete process.env.COMMENT_FORMAT_CONFIG;
    else process.env.COMMENT_FORMAT_CONFIG = previous;
  });
  const filename = path.join(directory, "config.jsonc");
  process.env.COMMENT_FORMAT_CONFIG = filename;
  const language = { scanner: "javascript", documentCommand: "comment-format" };
  const config = { defaults: { width: 100, tabWidth: 4, minColWidth: 30 },
    languages: { custom: language } };
  fs.writeFileSync(filename, JSON.stringify(config));
  const languages = loadConfig(["javascript"]);
  assert.equal(languages.custom.scanner, "javascript");
  assert.equal(languages.custom.documentCommand, "comment-format");
  assert.equal(languages.custom.tableGap, 2);
  assert.ok(Object.isFrozen(languages.custom));
  assert.equal(languages.custom.blockComments, true);
  config.defaults.blockComments = true;
  config.languages.overridden = { ...language, blockComments: false };
  fs.writeFileSync(filename, JSON.stringify(config));
  const inherited = loadConfig(["javascript"]);
  assert.equal(inherited.custom.blockComments, true);
  assert.equal(inherited.overridden.blockComments, false);
  for (const invalid of [{ scanner: "missing" }, { scanner: "" },
    { documentCommand: "" }, { documentCommand: 1 },
    { tableGap: 1 }, { blockComments: "true" }, { args: [1] }]) {
    config.languages.custom = { ...language, ...invalid };
    fs.writeFileSync(filename, JSON.stringify(config));
    assert.throws(() => loadConfig(["javascript"]));
  }
});
