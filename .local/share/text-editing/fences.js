const { languageID } = require('./languages');

// Fence ranges isolate code from surrounding prose. Unknown labels use prose rules, rather than
// guessing a language; recognised labels use the exact same pair scanner as a standalone file.
function fenced(text) {
  const result = [];
  const lines = [...text.matchAll(/^.*(?:\n|$)/gm)].filter(m => m[0]);
  let open;
  for (const line of lines) {
    const match = line[0].match(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)/);
    if (!match) continue;
    if (!open) {
      open = { start: line.index, body: line.index + line[0].length,
        marker: match[1][0], count: match[1].length,
        language: languageID(match[2].trim().split(/\s/)[0].toLowerCase()) };
    } else if (match[1][0] === open.marker && match[1].length >= open.count && !match[2].trim()) {
      result.push({ ...open, end: line.index, after: line.index + line[0].length });
      open = undefined;
    }
  }
  if (open) result.push({ ...open, end: text.length, after: text.length });
  return result;
}

module.exports = { fenced };
