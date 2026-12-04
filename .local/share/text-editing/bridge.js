// One JSON request on stdin, one JSON response on stdout. Never evaluate editor text as code.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { findPairs, enclosing } = require('./pairs');
const { paragraphs, destination } = require('./paragraph');

const { languageID, markup } = require('./languages');
function fromUnit(text, offset, unit) {
  if (unit === 'bytes') return Buffer.from(text).subarray(0, offset).toString().length;
  if (unit === 'characters') return [...text].slice(0, offset).join('').length;
  return offset;
}
function toUnit(text, offset, unit) {
  if (unit === 'bytes') return Buffer.byteLength(text.slice(0, offset));
  if (unit === 'characters') return [...text.slice(0, offset)].length;
  return offset;
}

function expand(text, language, start, end) {
  return enclosing(findPairs(text, language, markup.has(language)), start, end);
}

function handle(request) {
  const { text, unit = 'utf16', operation } = request;
  const language = languageID(request.language);
  const cursor = fromUnit(text, request.cursor, unit);
  if (operation === 'expand') {
    const anchor = fromUnit(text, request.anchor ?? request.cursor, unit);
    const r = expand(text, language, Math.min(cursor, anchor), Math.max(cursor, anchor));
    return r && r.map(n => toUnit(text, n, unit));
  }
  if (operation !== 'paragraph') throw new Error(`Unknown operation: ${operation}`);
  let analysis = null;
  if (language !== 'markdown' && language !== 'plaintext') {
    const command = process.env.TEXT_EDITING_ANALYSER || path.join(os.homedir(), '.local/bin/comment-analysis');
    const r = spawnSync(command, [language], { input: text, encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024, timeout: 5000 });
    if (r.error || r.status !== 0) throw new Error(r.error?.message || r.stderr);
    analysis = JSON.parse(r.stdout);
  }
  return toUnit(text, destination(text, paragraphs(text, analysis), cursor, request.direction), unit);
}

if (require.main === module) {
  try {
    const input = fs.readFileSync(0, 'utf8');
    const request = process.argv[2] === '--shell'
      ? { operation: 'expand', text: input, language: 'shellscript', unit: 'characters',
        cursor: Number(process.argv[3]), anchor: Number(process.argv[4]), output: 'words' }
      : JSON.parse(input);
    const result = handle(request);
    // Zsh only needs a pair of decimal character offsets, avoiding a second JSON subprocess.
    process.stdout.write(request.output === 'words' ? (result ? result.join(' ') : '') : JSON.stringify(result));
  } catch (error) {
    console.error(`text-editing: ${error.message}`);
    process.exitCode = 1;
  }
}
module.exports = { handle, expand, languageID };
