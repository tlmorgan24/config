const vscode = require("vscode");

// Languages outside the formatter registry retain their previous line-marker behaviour. Registered
// languages always use the scanners, including when those scanners report no comment at a position.
const LEGACY_MARKERS = {
  swift: /\/\/+/, bash: /#+/, ruby: /#+/, yaml: /#+/, toml: /#+/,
  dockerfile: /#+/, makefile: /#+/, lua: /--/, haskell: /--/,
};

function legacyContext(document) {
  const marker = LEGACY_MARKERS[document.languageId];
  const lines = {}, ranges = [];
  let region = -1, previous = -2;
  if (marker) document.getText().split(/\r?\n/).forEach((text, line) => {
    const match = new RegExp(`^[ \\t]*(?:${marker.source})`).exec(text);
    if (!match) return;
    if (line !== previous + 1) region++;
    previous = line;
    const gap = text.slice(match[0].length).match(/^[ \t]*/)[0];
    const prefix = match[0] + gap;
    lines[line] = { region, indentation: match[0].match(/^[ \t]*/)[0], start: match[0].length, end: text.length,
      contentStart: prefix.length, prefix, continuation: prefix,
      marker: match[0].trim() };
    ranges.push({ start: { line, character: 0 }, end: { line, character: text.length } });
  });
  const line = marker ? (document.languageId === "swift" ? "//"
    : ["lua", "haskell"].includes(document.languageId) ? "--" : "#") : null;
  return { lines, ranges, syntaxes: line ? [{ line }] : [] };
}

function stripCommonIndent(text) {
  const lines = text.split(/\r?\n/);
  const gaps = lines.filter((line) => /\S/.test(line)).map((line) => line.match(/^[ \t]*/)[0].length);
  const common = gaps.length ? Math.min(...gaps) : 0;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  return lines.map((line) => /\S/.test(line) ? line.slice(common) : line).join(eol);
}

function addIndentation(text, prefix, blankPrefix = "", trailingPrefix = "") {
  return text.split(/\r?\n/).map((line, i, lines) => {
    if (i === 0) return line;
    if (i === lines.length - 1 && line === "") return trailingPrefix;
    return /\S/.test(line) ? prefix + line : blankPrefix || line;
  }).join(text.includes("\r\n") ? "\r\n" : "\n");
}

function selectionKey(editor) {
  return JSON.stringify(editor.selections.map(({ start, end }) =>
    [start.line, start.character, end.line, end.character]));
}

// Extract only confirmed body spans. Complete delimiters may be selected, but selecting half a
// delimiter or mixing code with comments prevents conversion into a comment body.
function extractBody(source, context, range) {
  const lines = source.split(/\r?\n/);
  const result = [];
  let sawComment = false;
  const delimiters = new Map();
  for (const region of context.ranges) {
    for (const span of [region.opening, region.closing]) {
      if (!span) continue;
      const line = span.start.line;
      if (!delimiters.has(line)) delimiters.set(line, []);
      delimiters.get(line).push(span);
    }
  }
  for (let line = range.start.line; line <= range.end.line; line++) {
    const text = lines[line];
    const start = line === range.start.line ? range.start.character : 0;
    const end = line === range.end.line ? range.end.character : text.length;
    const info = context.lines[line];
    const outside = text.slice(start, end).split("");
    const clear = (a, b) => {
      for (let i = Math.max(start, a); i < Math.min(end, b); i++) outside[i - start] = " ";
    };
    if (info && start <= info.contentStart && end >= info.start) {
      clear(0, info.end);
      sawComment = true;
    } else if (info && start >= info.start && start <= info.end && end <= info.end) {
      clear(start, end);
      sawComment = true;
    }
    let delimiter = false;
    for (const span of delimiters.get(line) || []) {
      if (end > span.start.character && start < span.end.character) {
        if (start > span.start.character || end < span.end.character) return null;
        clear(span.start.character, span.end.character);
        delimiter = true;
      }
    }
    if (/\S/.test(outside.join(""))) return null;
    const bodyStart = info && start <= info.contentStart ? info.start : start;
    const content = info ? text.slice(Math.max(bodyStart, info.start), Math.min(end, info.end)) : "";
    // A mid-prose selection omits the source separator, rather than establishing a zero body
    // margin. Restore it only in the logical body so common spacing is measured consistently.
    const gap = info && start > info.contentStart ? info.prefix.slice(info.start) : "";
    // Empty delimiter lines are source containers, not paragraph breaks.
    const trailing = line === range.end.line && line > range.start.line && start === end;
    if (!delimiter || /\S/.test(content)) result.push({
      indent: info && !trailing ? info.indentation ?? "" : null, body: gap + content, trailing,
    });
  }
  if (!sawComment) return null;
  return result;
}

function normaliseFragment(lines) {
  const indents = lines.filter((line) => line.indent !== null).map((line) => line.indent.length);
  const gaps = lines.filter((line) => /\S/.test(line.body))
    .map((line) => line.body.match(/^[ \t]*/)[0].length);
  const indent = indents.length ? Math.min(...indents) : 0;
  const gap = gaps.length ? Math.min(...gaps) : 0;
  return lines.map((line) => ({ indent: line.indent?.slice(indent) ?? "",
    body: /\S/.test(line.body) ? line.body.slice(gap) : "", trailing: line.trailing }));
}

function offsetPrefix(prefix, offset) {
  const indent = prefix.match(/^[ \t]*/)[0];
  return indent + offset + prefix.slice(indent.length);
}

// Body indentation and marker indentation are independent. The latter can also move the first
// destination marker, when a later copied line establishes the least-indented marker position.
function renderComment(lines, continuation, suffix, eol) {
  return lines.map((line, i) => {
    if (i === 0) return line.body;
    const last = i === lines.length - 1;
    if (last && line.trailing) return suffix ? continuation : "";
    const content = /\S/.test(line.body) ? line.body : "";
    const prefix = content || (last && suffix) ? continuation : continuation.replace(/[ \t]+$/, "");
    return offsetPrefix(prefix, line.indent) + content;
  }).join(eol);
}

function sourceOffset(source, position) {
  return source.split("\n").slice(0, position.line)
    .reduce((offset, line) => offset + line.length + 1, position.character);
}

function renderStandalone(lines, syntax, indentation, eol) {
  const marker = syntax.line || syntax.opening;
  return lines.map((line, i) => {
    const prefix = (i ? indentation : "") + line.indent + marker;
    const closing = syntax.closing ? ` ${syntax.closing}` : "";
    // A final empty entry represents the copied trailing newline.
    if (i === lines.length - 1 && line.trailing) return "";
    return prefix + (line.body ? ` ${line.body}` : "") + closing;
  }).join(eol);
}

function sourcePosition(source, offset) {
  const lines = source.slice(0, offset).split("\n");
  return new vscode.Position(lines.length - 1, lines.at(-1).replace(/\r$/, "").length);
}

// Original spans retain their source offsets through virtual deletion and insertion. Combining
// them afterwards yields small, non-overlapping editor edits, even with several cursors.
class VirtualText {
  constructor(source) {
    this.source = source;
    this.parts = source ? [{ start: 0, text: source }] : [];
  }

  split(offset) {
    let at = 0;
    for (let i = 0; i < this.parts.length; i++) {
      const part = this.parts[i];
      if (offset === at) return i;
      if (offset < at + part.text.length) {
        const cut = offset - at;
        const right = { text: part.text.slice(cut) };
        if (part.start !== undefined) right.start = part.start + cut;
        this.parts.splice(i, 1, { ...part, text: part.text.slice(0, cut) }, right);
        return i + 1;
      }
      at += part.text.length;
    }
    return this.parts.length;
  }

  replace(start, end, text) {
    const first = this.split(start), last = this.split(end);
    this.parts.splice(first, last - first, ...(text ? [{ text }] : []));
  }

  get text() { return this.parts.map((part) => part.text).join(""); }

  edits() {
    const edits = [];
    let at = 0, inserted = "";
    for (const part of this.parts) {
      if (part.start === undefined) { inserted += part.text; continue; }
      if (at !== part.start || inserted) edits.push({ start: at, end: part.start, text: inserted });
      at = part.start + part.text.length;
      inserted = "";
    }
    if (at !== this.source.length || inserted) edits.push({ start: at, end: this.source.length, text: inserted });
    return edits.filter((edit) => this.source.slice(edit.start, edit.end) !== edit.text);
  }
}

function moveOffset(offset, edit) {
  if (offset < edit.start) return offset;
  if (offset > edit.end) return offset + edit.text.length - (edit.end - edit.start);
  return edit.start + edit.text.length;
}

// Replacement uses the same content boundary as copying. The destination contributes the
// common indentation that copying removes, rather than the first line's relative indentation.
function normalisedReplacement(document, source, syntax, { start, end }) {
  const ordinary = { start: sourceOffset(source, start), end: sourceOffset(source, end), text: "" };
  if (ordinary.start === ordinary.end || !/\S/.test(source.slice(ordinary.start, ordinary.end))) return ordinary;
  const last = end.line - (end.character === 0 && end.line > start.line ? 1 : 0);
  const lines = Array.from({ length: last - start.line + 1 }, (_, i) => {
    const line = start.line + i;
    const text = document.lineAt(line).text;
    return { text: line === end.line ? text.slice(0, end.character) : text, info: syntax.lines[line] };
  });
  const first = lines[0], info = first.info;
  const commentsOnly = info && lines.every(({ text, info }) => info || !/\S/.test(text));
  const contentStart = commentsOnly ? info.contentStart : first.text.search(/\S|$/);
  if (start.character > contentStart) return ordinary;

  if (commentsOnly) {
    // A body replacement may retain its container. Selected delimiters must still be deleted
    // normally, so whole comments and partial delimiters keep the existing conversion rules.
    const selectsDelimiter = syntax.ranges.some((region) => [region.opening, region.closing].some((span) =>
      span && ordinary.start < sourceOffset(source, span.end) && ordinary.end > sourceOffset(source, span.start)));
    const bodies = !selectsDelimiter && extractBody(source, syntax, { start, end });
    if (bodies && bodies.some(({ body }) => /\S/.test(body))) {
      const indents = bodies.filter(({ indent }) => indent !== null).map(({ indent }) => indent.length);
      const gaps = bodies.filter(({ body }) => /\S/.test(body)).map(({ body }) => body.match(/^[ \t]*/)[0]);
      const indentation = (info.indentation ?? "").slice(0, Math.min(...indents));
      const gap = gaps[0].slice(0, Math.min(...gaps.map((gap) => gap.length)));
      const head = info.prefix.slice(0, info.start);
      const prefix = (info.opening ? head : indentation + head.slice(head.match(/^[ \t]*/)[0].length)) + gap;
      const continuation = info.opening
        ? indentation + info.continuation.trim() + gap : prefix;
      return { start: ordinary.start - start.character, end: ordinary.end, text: prefix,
        normalised: true, comment: { prefix, continuation } };
    }
  }

  const indentation = document.lineAt(start.line).text.match(/^[ \t]*/)[0];
  if (start.character > indentation.length) return ordinary;
  const indents = lines.filter(({ text }) => /\S/.test(text)).map(({ text }) => text.match(/^[ \t]*/)[0]);
  const common = Math.min(...indents.map((indent) => indent.length));
  return { start: ordinary.start - start.character, end: ordinary.end,
    text: (indentation.length >= common ? indentation : indents[0]).slice(0, common), normalised: true };
}

// Copies keep their visible markers for use outside the editor. Only whitespace after confirmed
// line markers is normalised; block delimiters and relative body indentation are preserved.
function copiedText(document, ranges, context) {
  const parts = ranges.map((range) => document.getText(range));
  const eol = document.getText().includes("\r\n") ? "\r\n" : "\n";
  const records = [];
  ranges.forEach((range, n) => {
    parts[n].split(/\r?\n/).forEach((text, i) => {
      const info = context.lines[range.start.line + i];
      const start = i === 0 ? range.start.character : 0;
      const relative = info && info.start - start;
      const valid = info && !info.opening && relative >= 0
        && relative <= text.length && info.marker;
      records.push({ text, info: valid ? info : null, relative });
    });
  });
  if (records.every(({ text, info }) => !/\S/.test(text) || info)) {
    const gaps = records.filter(({ text, info, relative }) => info && /\S/.test(text.slice(relative)))
      .map(({ text, relative }) => text.slice(relative).match(/^[ \t]*/)[0].length);
    const common = gaps.length ? Math.min(...gaps) : 0;
    return stripCommonIndent(records.map(({ text, info, relative }) => {
      if (!info) return text;
      const rest = text.slice(relative);
      return text.slice(0, relative) + (/\S/.test(rest)
        ? (common ? " " : "") + rest.slice(common) : "");
    }).join(eol));
  }
  return stripCommonIndent(parts.join(eol));
}

function activate(context, { engine, languageFor, reportError = () => {} }) {
  let lastCopy;
  let queue = Promise.resolve();
  const waiting = new Set();
  const snapshot = (editor) => ({
    editor, document: editor.document, version: editor.document.version,
    selections: selectionKey(editor), language: languageFor(editor.document),
  });
  const sameSnapshot = (a, b) => a.editor === b.editor && a.document === b.document
    && a.version === b.version && a.selections === b.selections && a.language === b.language;
  const isCurrent = (state) => !state.document.isClosed
    && sameSnapshot(state, snapshot(state.editor));
  const getContext = async (document) => {
    if (!languageFor(document)) return legacyContext(document);
    try { return await engine.clipboard(document); }
    catch (error) {
      reportError(error);
      return { lines: {}, ranges: [] };
    }
  };

  async function copyOrCut(editor, cut) {
    const state = snapshot(editor);
    const { document, version, language } = state;
    const current = () => isCurrent(state);
    const source = document.getText();
    const syntax = await getContext(document);
    if (!syntax || !current()) return;
    const ranges = editor.selections.map((selection) => {
      if (selection.isEmpty) return document.lineAt(selection.start.line).rangeIncludingLineBreak;
      let start = selection.start;
      const text = document.lineAt(start.line).text;
      const info = syntax.lines[start.line];
      const last = selection.end.line - (selection.end.character === 0 && selection.end.line > start.line ? 1 : 0);
      const commentsOnly = Array.from({ length: last - start.line + 1 }, (_, i) => start.line + i)
        .every((line) => syntax.lines[line] || !/\S/.test(document.lineAt(line).text));
      const contentStart = commentsOnly && info ? info.contentStart : text.search(/\S|$/);
      // The opener and its separator must survive a partial cut of its body.
      if (start.character <= contentStart && !info?.opening) {
        start = start.with({ character: 0 });
      }
      return new vscode.Range(start, selection.end);
    });
    const copied = copiedText(document, ranges, syntax);
    const bodies = ranges.map((range) => extractBody(source, syntax, range));
    await vscode.env.clipboard.writeText(copied);
    lastCopy = { text: copied, fragment: bodies.every((body) => body !== null)
      ? normaliseFragment(bodies.flat()) : null };
    if (!cut || !current()) return;
    const merged = [];
    for (const range of ranges.slice().sort((a, b) => a.start.compareTo(b.start))) {
      const previous = merged.at(-1);
      if (previous && range.start.compareTo(previous.end) <= 0) merged[merged.length - 1] = previous.union(range);
      else merged.push(range);
    }
    const applied = await editor.edit((edit) => {
      for (const range of merged) {
        let deletion = range, prefix = "";
        const last = syntax.lines[range.end.line];
        const first = syntax.lines[range.start.line];
        const lastText = document.lineAt(range.end.line).text;
        const commentOnly = first && last && Array.from(
          { length: range.end.line - range.start.line + 1 }, (_, i) => syntax.lines[range.start.line + i],
        ).every((line) => line && !line.opening);
        if (commentOnly && range.start.character === 0 && range.end.character > 0
          && range.end.character < lastText.length && range.end.character <= last.end
          && !first?.opening && !last.opening) {
          prefix = first.prefix;
          deletion = new vscode.Range(range.start, range.end.with({
            character: Math.max(last.contentStart, range.end.character),
          }));
        } else if (range.start.character === 0 && range.end.character > 0
          && range.end.character < lastText.length && !first?.opening && !last?.opening) {
          const firstText = document.lineAt(range.start.line).text;
          prefix = firstText.match(/^[ \t]*/)[0];
          deletion = new vscode.Range(range.start, range.end.with({
            character: Math.max(lastText.match(/^[ \t]*/)[0].length, range.end.character),
          }));
        }
        edit.replace(deletion, prefix);
      }
    });
    if (applied !== false && editor.document === document && !document.isClosed
      && document.version === version + 1 && languageFor(document) === language) {
      return snapshot(editor);
    }
  }

  async function paste(editor) {
    const state = snapshot(editor);
    const { document, version, language } = state;
    const current = () => isCurrent(state);
    const text = await vscode.env.clipboard.readText();
    if (!current()) return;
    // Untracked clipboard text stays literal. Only copy/cut provenance establishes comment bodies.
    const fragment = lastCopy?.text === text ? lastCopy.fragment : null;
    const original = document.getText(), buffer = new VirtualText(original);
    const eol = document.eol === (vscode.EndOfLine?.CRLF ?? 2) ? "\r\n" : "\n";
    const hasSelection = editor.selections.some(({ start, end }) =>
      start.line !== end.line || start.character !== end.character);
    const originalSyntax = text && hasSelection ? await getContext(document) : null;
    if (!current()) return;
    const deletionRanges = editor.selections.map((selection) => originalSyntax
      ? normalisedReplacement(document, original, originalSyntax, selection) : {
      start: sourceOffset(original, selection.start), end: sourceOffset(original, selection.end), text: "",
    }).sort((a, b) => a.start - b.start || b.end - a.end);
    const deletions = [];
    for (const range of deletionRanges) {
      const previous = deletions.at(-1);
      if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
      else deletions.push({ ...range });
    }
    for (const range of deletions.slice().reverse()) {
      // A copied trailing newline restores the boundary before the unselected next line. Keep
      // that line separate during analysis too, so its code or comment prefix is not absorbed.
      range.separator = range.normalised && text.endsWith("\n")
        && sourcePosition(original, range.end).character === 0 ? eol : "";
      range.text += range.separator;
      buffer.replace(range.start, range.end, range.text);
    }
    const afterDeletion = (offset) => deletions.reduceRight((at, range) =>
      at >= range.start && at <= range.end ? range.start + range.text.length - range.separator.length
        : moveOffset(at, range), offset);
    const destinations = new Map(deletions.filter(({ normalised }) => normalised).map((range) =>
      [afterDeletion(range.start), range]));
    const cursors = [...new Set(editor.selections.map(({ start }) => afterDeletion(sourceOffset(original, start))))];
    const source = buffer.text;
    let syntax;
    if (source === original) syntax = originalSyntax || await getContext(document);
    else {
      try {
        syntax = language ? await engine.clipboardText(source, language.scanner)
          : legacyContext({ languageId: document.languageId, getText: () => source });
      } catch (error) { reportError(error); syntax = { lines: {}, ranges: [] }; }
    }
    if (!syntax || !current()) return;
    const physicalLines = source.split(/\r?\n/);
    const plans = [];
    for (const cursor of cursors) {
      const position = sourcePosition(source, cursor);
      const line = physicalLines[position.line], before = line.slice(0, position.character);
      const destination = destinations.get(cursor);
      const scanned = syntax.lines[position.line];
      const info = scanned && { ...scanned, ...destination?.comment };
      const comment = info && position.character <= info.end ? info : null;
      let plan = { start: cursor, end: cursor, text: text.replace(/\r?\n/g, eol) };
      if (comment) {
        const region = syntax.ranges[info.region];
        const beforeMarker = text.length > 0 && info.marker
          && position.character <= info.start - info.marker.length
          && !region?.opening && !region?.closing;
        const lines = fragment ?? text.split(/\r?\n/).map((body, i, parts) => ({
          indent: "", body, trailing: i === parts.length - 1 && i > 0 && body === "",
        }));
        if (beforeMarker) {
          // Before a marker, raw code stays code. Confirmed comments adopt the existing style.
          const indentation = info.indentation ?? line.match(/^[ \t]*/)[0];
          const inserted = fragment
            ? offsetPrefix(info.prefix, lines[0]?.indent || "")
              + renderComment(lines, info.continuation, false, eol)
            : indentation + addIndentation(plan.text, indentation);
          plan = { start: cursor - position.character, end: cursor - position.character,
            text: inserted.endsWith(eol) ? inserted : inserted + eol };
        } else if (text.length) {
          const end = Math.max(position.character, info.contentStart);
          const suffix = line.slice(end, info.end);
          plan.text = renderComment(lines, info.continuation, /\S/.test(suffix), eol);
          const blankFirst = destination?.comment && lines.length > 1 && !/\S/.test(lines[0].body);
          if (position.character < info.contentStart || lines[0]?.indent || blankFirst) {
            plan.start = cursor - position.character;
            plan.end = plan.start + end;
            const prefix = position.character < info.contentStart ? info.prefix : before;
            plan.text = offsetPrefix(blankFirst ? prefix.replace(/[ \t]+$/, "") : prefix,
              lines[0]?.indent || "") + plan.text;
          }
        }
      } else if (/^[ \t]*$/.test(before)) {
        plan.text = addIndentation(plan.text, before);
        // A candidate must be recognised in the complete post-deletion document. This excludes
        // blank physical lines inside strings and selects embedded HTML languages correctly.
        if (fragment && !/\S/.test(line.slice(position.character))) {
          for (const style of syntax.syntaxes || []) {
            const candidate = renderStandalone(fragment, style, before, eol);
            const proposed = source.slice(0, cursor) + candidate + source.slice(cursor);
            let checked;
            try {
              checked = language ? await engine.clipboardText(proposed, language.scanner)
                : legacyContext({ languageId: document.languageId, getText: () => proposed });
            } catch (error) { reportError(error); }
            if (!current()) return;
            if (checked && extractBody(proposed, checked, {
              start: position, end: sourcePosition(proposed, cursor + candidate.length),
            })) { plan.text = candidate; break; }
          }
        }
        // Copying preserves blank physical lines verbatim, including the first line's spaces.
        if (destination && /^[ \t]*\r?\n/.test(plan.text)) plan.start = cursor - before.length;
      }
      if (destination?.separator) plan.end = Math.max(plan.end, cursor + destination.separator.length);
      plans.push(plan);
    }
    plans.sort((a, b) => b.start - a.start || b.end - a.end);
    const unique = [];
    for (const plan of plans) {
      const previous = unique.at(-1);
      if (previous && plan.start === previous.start && plan.end === previous.end && plan.text === previous.text) continue;
      if (previous && (plan.end > previous.start || plan.start === previous.start)) {
        reportError(new Error("Paste destinations overlap after comment prefix adjustment"));
        return;
      }
      unique.push(plan);
    }
    let finalCursors = cursors;
    for (const plan of unique) {
      buffer.replace(plan.start, plan.end, plan.text);
      finalCursors = finalCursors.map((cursor) => moveOffset(cursor, plan));
    }
    if (!current()) return;
    const finalText = buffer.text, edits = buffer.edits();
    const applied = !edits.length || await editor.edit((edit) => {
      for (const replacement of edits) edit.replace(new vscode.Range(
        sourcePosition(original, replacement.start), sourcePosition(original, replacement.end),
      ), replacement.text);
    }, { undoStopBefore: true, undoStopAfter: true });
    if (applied !== false && editor.document === document && !document.isClosed
      && document.version === version + (edits.length ? 1 : 0)
      && document.getText() === finalText && languageFor(document) === language) {
      editor.selections = finalCursors.map((cursor) => {
        const position = sourcePosition(finalText, cursor);
        return new vscode.Selection(position, position);
      });
      return snapshot(editor);
    }
  }

  for (const [name, action] of [["copy", (editor) => copyOrCut(editor, false)],
    ["cut", (editor) => copyOrCut(editor, true)], ["paste", paste]]) {
    context.subscriptions.push(vscode.commands.registerTextEditorCommand(`commentFormat.${name}`,
      (editor) => {
        const command = { state: snapshot(editor) };
        waiting.add(command);
        const pending = queue.then(async () => {
          waiting.delete(command);
          const before = command.state;
          if (!isCurrent(before)) return;
          const after = await action(editor);
          if (!after || !isCurrent(after)) return;
          // Only our confirmed edits advance waiting commands. User edits, cursor moves and
          // language changes still invalidate the state captured when a command was invoked.
          for (const next of waiting) {
            if (sameSnapshot(next.state, before)) next.state = after;
          }
        });
        queue = pending.catch((error) => reportError(error));
        return pending;
      }));
  }
}

module.exports = { activate };
