const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after } = require("node:test");
const { loadConfig } = require("./config");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "comment-engine-test-"));
const binary = path.join(temp, "live-comment-format");
execFileSync("go", ["build", "-o", binary, "./cmd/live-comment-format"], {
  cwd: path.resolve(__dirname, "../../comment-format"),
});
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const previous = process.env.COMMENT_FORMAT_CONFIG;
process.env.COMMENT_FORMAT_CONFIG = path.resolve(__dirname, "../../comment-format/config.jsonc");
const languages = { ...loadConfig() };
if (previous === undefined) delete process.env.COMMENT_FORMAT_CONFIG;
else process.env.COMMENT_FORMAT_CONFIG = previous;

function analyze(document, tabWidth = 4) {
  const language = languages[document.languageId];
  if (!language) return { lines: {} };
  const source = document.getText ? document.getText()
    : Array.from({ length: document.lineCount }, (_, i) => document.lineAt(i).text).join("\n");
  return JSON.parse(execFileSync(binary, [], {
    input: JSON.stringify({ ...language, source, operation: "analyze", tabWidth }),
      encoding: "utf8",
  }));
}
function analyzed(document, tabWidth = 4) {
  document.analysis = analyze(document, tabWidth);
  return document;
}
module.exports = { analyze, analyzed, binary, languages };
