// A location is the active cursor position, independent of its selection anchor. This lets Shift
// navigation extend a selection without recording that extension as a new visit.
class CursorHistory {
  constructor(limit = 200) {
    this.entries = [];
    this.index = -1;
    this.limit = limit;
  }

  record(location, explicit = false) {
    const current = this.entries[this.index];
    const sameDocument = current?.uri.toString() === location.uri.toString();
    const distance = sameDocument ? Math.abs(current.position.line - location.position.line) : Infinity;
    if (sameDocument && distance === 0 &&
      current.position.character === location.position.character) return;
    // Ordinary typing and small arrow movements update the current stop. Mouse/command jumps to
    // another line, large movements, and file switches create stops of their own.
    if (sameDocument && distance < 10 && (!explicit || distance === 0)) {
      this.entries[this.index] = location;
      return;
    }
    this.entries.splice(this.index + 1);
    this.entries.push(location);
    if (this.entries.length > this.limit) this.entries.shift();
    this.index = this.entries.length - 1;
  }

  target(direction) { return this.entries[this.index + direction]; }

  changed(uri, changes) {
    // All ranges refer to the document before the event; apply them from the bottom upwards.
    const ordered = [...changes].sort((a, b) =>
      b.range.start.line - a.range.start.line || b.range.start.character - a.range.start.character);
    for (const entry of this.entries) {
      if (entry.uri.toString() !== uri.toString()) continue;
      for (const change of ordered) entry.position = translate(entry.position, change);
    }
  }
}

function translate(position, { range, text }) {
  const before = (a, b) => a.line < b.line || a.line === b.line && a.character < b.character;
  if (before(position, range.start)) return position;
  const lines = text.split(/\r\n|\r|\n/);
  const end = {
    line: range.start.line + lines.length - 1,
    character: lines.length === 1 ? range.start.character + text.length : lines.at(-1).length,
  };
  if (before(position, range.end)) return end;
  return {
    line: position.line + end.line - range.end.line,
    character: position.line === range.end.line
      ? end.character + position.character - range.end.character : position.character,
  };
}

module.exports = { CursorHistory, translate };
