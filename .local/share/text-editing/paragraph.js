// UTF-16 offsets, shared by VS Code and the terminal adapters. Analysis comes from the Go
// comment scanners; without it, paragraphs are runs of non-blank lines.
function paragraphs(text, analysis) {
  const covered = new Set();
  for (const range of analysis?.ranges || []) {
    for (let line = range.start.line; line <= range.end.line; line++) covered.add(line);
  }
  const result = [];
  let previous, offset = 0;
  for (const [line, raw] of text.split('\n').entries()) {
    const value = raw.replace(/\r$/, '');
    const comment = analysis?.lines[line];
    let start = value.search(/\S/);
    const end = comment?.contentEnd ?? value.length;
    if (comment) {
      start = comment.indentation.length + comment.prefix.length + comment.separator.length;
      if (comment.prefix && [...comment.prefix].every(c => c === comment.prefix[0])) {
        while (value[start] === comment.prefix[0]) start++;
      }
      while (start < end && /\s/.test(value[start])) start++;
    }
    if (start < 0 || start >= end || (!comment && covered.has(line))) {
      previous = undefined;
    } else {
      const kind = comment ? `comment:${comment.region}` : 'code';
      if (previous?.kind === kind) previous.end = offset + end;
      else {
        previous = { kind, start: offset + start, end: offset + end };
        result.push(previous);
      }
    }
    offset += raw.length + 1;
  }
  return result;
}

function destination(text, items, cursor, direction) {
  if (direction < 0) {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].start < cursor) return items[i].start;
    }
    return 0;
  }
  return items.find(item => item.end > cursor)?.end ?? text.length;
}

module.exports = { paragraphs, destination };
