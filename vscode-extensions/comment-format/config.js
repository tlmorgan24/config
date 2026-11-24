const fs = require("fs");
const os = require("os");
const path = require("path");
const { parse, printParseErrorCode } = require("jsonc-parser");

function configFile() {
  return process.env.COMMENT_FORMAT_CONFIG
    || path.join(os.homedir(), "comment-format", "config.jsonc");
}

function loadConfig(scanners) {
  const errors = [];
  const config = parse(fs.readFileSync(configFile(), "utf8"), errors, { allowTrailingComma: true });
  if (errors.length) {
    const { error, offset } = errors[0];
    throw new Error(`parse ${configFile()}: ${printParseErrorCode(error)} at offset ${offset}`);
  }
  if (!config?.languages || typeof config.languages !== "object"
    || Array.isArray(config.languages) || Object.keys(config.languages).length === 0) {
    throw new Error("no languages configured");
  }
  const languages = Object.create(null);
  for (const [id, overrides] of Object.entries(config.languages)) {
    const language = { tableGap: 2, blockComments: true, ...config.defaults, ...overrides };
    for (const key of ["width", "tabWidth", "minColWidth"]) {
      if (!Number.isInteger(language[key]) || language[key] < 1) {
        throw new Error(`${key} for ${id} must be a positive integer`);
      }
    }
    if (!Number.isInteger(language.tableGap) || language.tableGap < 2) {
      throw new Error(`tableGap for ${id} must be an integer of at least 2`);
    }
    if (typeof language.blockComments !== "boolean") {
      throw new Error(`blockComments for ${id} must be a boolean`);
    }
    if (typeof language.documentCommand !== "string" || !language.documentCommand) {
      throw new Error(`missing documentCommand configuration for ${id}`);
    }
    if (language.args !== undefined && (!Array.isArray(language.args)
      || language.args.some((arg) => typeof arg !== "string"))) {
      throw new Error(`document command args for ${id} must be strings`);
    }
    if (typeof language.scanner !== "string" || !language.scanner) {
      throw new Error(`missing comment scanner for ${id}`);
    }
    if (scanners && !scanners.includes(language.scanner)) {
      throw new Error(`unknown comment scanner ${language.scanner} for ${id}`);
    }
    languages[id] = Object.freeze(language);
  }
  return Object.freeze(languages);
}

module.exports = { configFile, loadConfig };
