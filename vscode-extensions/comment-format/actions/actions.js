const vscode = require("vscode");

let services;
function configure(value) { services = value; }

// Untouched markerless items and indentation after a colon get temporary Enter/Backspace behavior.
// Document versions also invalidate edits undone back to the same text; selection events invalidate
// moving away and returning.
let emptyItem;
function clearEmptyItem() { emptyItem = null; }
function freshEmptyItem(editor, position) {
  return emptyItem?.editor === editor && emptyItem.version === editor.document.version &&
    position.line === emptyItem.line && position.character === emptyItem.character;
}

function emptyManualItem(document, position) {
  const comment = parseCommentLine(document, position.line);
  const context = comment?.context;
  return comment?.content === "" && context && !context.standard &&
    position.character === comment.indentation.length + comment.prefix.length
      + comment.separator.length &&
    separatorLevel(document, comment) === separatorLevel(document, comment, context.separator)
    ? context : null;
}

function parseCommentLine(document, lineNumber) {
  const line = document.analysis?.lines[lineNumber];
  return line && (document.region === undefined || line.region === document.region) ? line : null;
}

async function prepare(editor) {
  if (!services?.enabled(editor.document, "actions")) return null;
  const version = editor.document.version;
  const analysis = await services.analyze(editor.document, editor.options,
    editor.selections.map((selection) => selection.active.line));
  if (!analysis || editor.document.version !== version
    || !services.enabled(editor.document, "actions")) {
    return null;
  }
  return {
    languageId: editor.document.languageId, uri: editor.document.uri,
    eol: editor.document.eol, lineCount: editor.document.lineCount,
    lineAt: (line) => editor.document.lineAt(line), analysis,
  };
}

// Recognises `-`, `*`, `(1)`, `1)` and `1.`, followed by whitespace and text or by nothing (a bare
// marker). `marker` includes all whitespace after the marker, so its length gives the source offset
// to the text, not its display width when tabs are present. `empty` is true if there is no text
// after the marker.
function bulletMarker(content) {
  const trimmed = content.trimStart();
  let match = trimmed.match(/^([-*])(\s+|$)/);
  let core;
  let gap;
  let number = null;
  if (match) {
    [, core, gap] = match;
  } else if ((match = trimmed.match(/^(\(\d+\))(\s+|$)/))) {
    [, core, gap] = match;
    number = Number(core.slice(1, -1));
  } else if ((match = trimmed.match(/^(\d+[.)])(\s+|$)/))) {
    [, core, gap] = match;
    number = Number(core.slice(0, -1));
  } else {
    return null;
  }
  return {
    marker: core + gap,
    core,
    gap,
    number,
    empty: trimmed.slice(core.length + gap.length) === "",
  };
}

function numericShape(core) {
  if (core.startsWith("(")) {
    return "parenthesized";
  }
  return core.endsWith(")") ? ")" : ".";
}

function renumberedCore(bullet, number) {
  if (bullet.core.startsWith("(")) {
    return `(${number})`;
  }
  return `${number}${bullet.core.slice(-1)}`;
}

function nextNumericMarker(marker, number) {
  const core = marker.trimEnd();
  const gap = marker.slice(core.length) || " ";
  return `${renumberedCore({ core }, number + 1)}${gap}`;
}

function sameNumericList(marker, candidate) {
  if (!marker || marker.number === null || !candidate || candidate.number === null) {
    return false;
  }
  return numericShape(marker.core) === numericShape(candidate.core);
}

function bulletContext(document, lineNumber) {
  return parseCommentLine(document, lineNumber)?.context || null;
}

// Only whitespace, comment prefixes, and numeric markers are measured here. Source edit positions
// still use UTF-16 offsets; alignment uses visual columns.
function columnAfter(document, text, column = 0) {
  const tabWidth = document.analysis.tabWidth || 4;
  for (const character of text) {
    column += character === "\t" ? tabWidth - column % tabWidth : 1;
  }
  return column;
}

function separatorLevel(document, comment, separator = comment.separator) {
  const start = columnAfter(document, comment.continuation ?? comment.indentation + comment.prefix);
  return columnAfter(document, separator, start) - start;
}

// Captures the enclosing columns before edits remove the marker or its context. Keeps source
// whitespace (including tabs) while comparing visual columns.
function indentationStops(document, comment, context, initial = []) {
  const candidates = [...initial];
  let root;
  for (let item = context; item; item = item.parent) {
    candidates.push(item.separator);
    root = item;
  }
  if (root) {
    for (let i = root.line - 1; i >= 0; i--) {
      const previous = parseCommentLine(document, i);
      if (!previous) break;
      if (previous.content !== "" && separatorLevel(document, previous) <
        separatorLevel(document, comment, root.separator)) {
        candidates.push(previous.separator);
        break;
      }
    }
  }
  let level = Infinity;
  return candidates.filter((separator) => {
    const next = separatorLevel(document, comment, separator);
    if (next >= level) return false;
    level = next;
    return true;
  });
}

function resizedSeparator(document, comment, targetLevel) {
  const start = columnAfter(document, comment.continuation ?? comment.indentation + comment.prefix);
  let column = start;
  let separator = "";
  for (const character of comment.separator) {
    const next = columnAfter(document, character, column);
    if (next > start + targetLevel) break;
    separator += character;
    column = next;
  }
  return separator + " ".repeat(start + targetLevel - column);
}

// Whether the given line is a (non-bullet) continuation line of a bullet whose text starts at
// textLevel
function continuesBullet(document, lineNumber, prefix, indentation, textLevel) {
  if (lineNumber >= document.lineCount) {
    return false;
  }
  const comment = parseCommentLine(document, lineNumber);
  return Boolean(
    comment &&
      (comment.continuation !== undefined || comment.indentation === indentation) &&
      comment.content !== "" &&
      !bulletMarker(comment.content) &&
      separatorLevel(document, comment) === textLevel,
  );
}

// When a bullet's marker changes width (e.g. 9. -> 10.), the text moves, and the continuation lines
// below it must move too or they stop being part of it.
function shiftEdits(document, prefix, startLine, indentation, oldTextLevel, delta,
  alternateLevel = null) {
  const edits = [];
  for (let lineNumber = startLine; lineNumber < document.lineCount; lineNumber++) {
    if (!continuesBullet(document, lineNumber, prefix, indentation, oldTextLevel) &&
      !(alternateLevel !== null && continuesBullet(document, lineNumber, prefix,
        indentation, alternateLevel))) {
      break;
    }
    const comment = parseCommentLine(document, lineNumber);
    const start = comment.indentation.length + comment.prefix.length;
    const targetLevel = Math.max(0, oldTextLevel + delta);
    const separator = resizedSeparator(document, comment, targetLevel);
    edits.push({ start: [lineNumber, start],
      end: [lineNumber, start + comment.separator.length], text: separator });
  }
  return edits;
}

// Numbers the later siblings of a numeric list consecutively, starting from firstNumber. Nested
// (more indented) items and continuation lines are skipped, blank comments do not end the list, and
// it stops at anything else at the list's own indentation or less.
function renumberEdits(document, prefix, startLine, list, firstNumber) {
  const edits = [];
  let number = firstNumber;
  for (let lineNumber = startLine; lineNumber < document.lineCount; lineNumber++) {
    const comment = parseCommentLine(document, lineNumber);
    if (!comment || (comment.continuation === undefined &&
      comment.indentation !== list.indentation)) {
      break;
    }
    if (comment.content === "") {
      continue;
    }
    const level = separatorLevel(document, comment);
    if (level > list.markerLevel) {
      continue;
    }
    if (level < list.markerLevel) {
      break;
    }
    const bullet = bulletMarker(comment.content);
    if (!bullet || !sameNumericList(list.bullet, bullet)) {
      break;
    }
    const core = renumberedCore(bullet, number);
    if (core !== bullet.core) {
      const markerStart = comment.indentation.length + comment.prefix.length
        + comment.separator.length;
      edits.push({
        start: [lineNumber, markerStart],
        end: [lineNumber, markerStart + bullet.core.length],
        text: core,
      });
      const oldTextLevel = separatorLevel(document, comment, comment.separator + bullet.marker);
      const delta = separatorLevel(document, comment, comment.separator + core + bullet.gap)
        - oldTextLevel;
      if (delta !== 0) {
        edits.push(
          ...shiftEdits(document, prefix, lineNumber + 1, comment.indentation, oldTextLevel, delta),
        );
      }
    }
    number++;
  }
  return edits;
}

// Reuses the first following paragraph's indentation if it is deeper than the intro's text. Blank
// comments separate paragraphs without ending an intro.
function colonSeparator(document, lineNumber, prefix, comment, textSeparator) {
  for (let nextLine = lineNumber + 1; nextLine < document.lineCount; nextLine++) {
    const next = parseCommentLine(document, nextLine);
    if (!next || (next.continuation === undefined && next.indentation !== comment.indentation)) {
      break;
    }
    if (next.content === "") {
      continue;
    }
    if (separatorLevel(document, next) > separatorLevel(document, comment, textSeparator)) {
      return next.separator;
    }
    break;
  }
  const indentSize = vscode.workspace.getConfiguration("commentFormat", document)
    .get("indentSize", 2);
  return textSeparator + " ".repeat(indentSize);
}

// Infers item spacing from the nearest preceding sibling, or the following sibling for the first
// item. A gap after the intro alone is not evidence of spacing between items; neither are blank
// paragraphs inside an item's body.
function ownLineSpacing(document, context) {
  const marker = parseCommentLine(document, context.line);
  const style = (item) => !item.bullet ? "word" : item.bullet.core.endsWith(":") ? ":" : "-";
  const sibling = (comment) => {
    const other = comment.context;
    return other && !other.standard && other.ownLine &&
      other.parent?.line === context.parent?.line && style(other) === style(context) &&
      separatorLevel(document, comment, other.separator)
        === separatorLevel(document, marker, context.separator);
  };
  for (const direction of [-1, 1]) {
    let blanks = 0;
    for (let i = context.line + direction; i >= 0 && i < document.lineCount; i += direction) {
      const comment = parseCommentLine(document, i);
      if (!comment) break;
      if (comment.content === "") {
        blanks++;
        continue;
      }
      if (comment.context?.line === context.line) {
        blanks = 0;
        continue;
      }
      if (sibling(comment)) return blanks;
      break;
    }
  }
  return 0;
}

function continuationFor(document, position) {
  const prefix = parseCommentLine(document, position.line)?.prefix;
  if (prefix === undefined) {
    return null;
  }

  const line = document.lineAt(position.line).text;
  const comment = parseCommentLine(document, position.line);
  if (!comment || position.character < comment.indentation.length + prefix.length
    || position.character > (comment.contentEnd ?? line.length)) {
    return null;
  }

  const context = bulletContext(document, position.line, prefix);
  const manual = context && !context.standard ? context : null;
  const start = comment.continuation ?? `${comment.indentation}${prefix}`;
  const sourceStart = comment.indentation.length + prefix.length;
  if (
    context?.bullet && context.direct &&
    position.character < sourceStart + context.separator.length + context.bullet.marker.length
  ) {
    return null;
  }
  const atEnd = line.slice(position.character, comment.contentEnd).trim() === "";
  if (atEnd && comment.content.trimEnd().endsWith(":")) {
    let textSeparator = comment.separator;
    if (manual && !(manual.ownLine && manual.separator === comment.separator)) {
      textSeparator = manual.textSeparator || comment.separator;
    } else if (context?.standard && context.direct) {
      textSeparator = context.textSeparator;
    }
    return {
      continuation: start + colonSeparator(document, position.line, prefix, comment, textSeparator),
      numericBullet: null,
      backspaceSeparator: textSeparator,
    };
  }
  if (manual) {
    const continueText = atEnd && manual.direct && manual.ownLine;
    return {
      continuation: start + (continueText
        ? manual.textSeparator
          || colonSeparator(document, position.line, prefix, comment, comment.separator)
        : manual.separator),
      numericBullet: null,
      manualItem: !continueText,
      blankLines: !continueText && manual.ownLine && atEnd && comment.content !== ""
        ? ownLineSpacing(document, manual) : 0,
    };
  }
  if (!context) {
    return { continuation: `${start}${comment.separator}`, numericBullet: null };
  }

  const { bullet } = context;
  const numeric = bullet.number !== null ? bullet : null;

  // Enter on an empty bullet exits one list level. planEnter resumes its enclosing list if there is
  // one; the first Backspace removes the marker.
  if (context.direct && bullet.empty && !context.hasContent && atEnd) {
    return { continuation: null, emptyBullet: true, numericBullet: numeric, context };
  }

  // Enter directly after a bare marker starts its content. After text, Enter starts a sibling
  // instead, which takes ownership of remaining content below.
  if (atEnd && context.direct && bullet.empty && context.followedByContent) {
    // A bare marker remembers its first content line's original indentation. Inserting new first
    // content at another level would replace that accepted alternative and could orphan the
    // existing lines at the original level.
    return {
      continuation: start + context.altSeparator,
      numericBullet: null,
      context,
    };
  }

  if (numeric) {
    return {
      continuation:
        `${start}${context.separator}${nextNumericMarker(bullet.marker, bullet.number)}`,
      numericBullet: numeric,
      context,
    };
  }
  return {
    continuation: `${start}${context.separator}${bullet.core}${bullet.gap || " "}`,
    numericBullet: null,
    context,
  };
}

// Plans the edits for Enter. Positions are `[line, character]` pairs.
function planEnter(document, position, freshItem = false) {
  document = { ...document, region: parseCommentLine(document, position.line)?.region };
  const manual = freshItem && emptyManualItem(document, position);
  const result = manual?.parent
    ? { emptyBullet: true, numericBullet: null, context: manual }
    : continuationFor(document, position);
  if (!result) {
    return null;
  }

  const prefix = parseCommentLine(document, position.line)?.prefix;
  const line = document.lineAt(position.line).text;
  const comment = parseCommentLine(document, position.line);
  const list = result.context && {
    indentation: comment.indentation,
    markerLevel: separatorLevel(document, comment, result.context.separator),
    bullet: result.context.bullet,
  };

  if (result.emptyBullet) {
    const markerStart = comment.indentation.length + prefix.length + comment.separator.length;
    const edits = [{ start: [position.line, markerStart],
      end: [position.line, comment.contentEnd ?? line.length], text: "" }];
    if (result.numericBullet) {
      edits.push(...renumberEdits(document, prefix, position.line + 1, list,
        result.numericBullet.number));
    }
    const parent = result.context.parent;
    if (parent) {
      const marker = !parent.standard ? "" : parent.bullet.number !== null
        ? nextNumericMarker(parent.bullet.marker, parent.bullet.number)
        : parent.bullet.core + (parent.bullet.gap || " ");
      const replacement = parent.separator + marker;
      const start = comment.indentation.length + prefix.length;
      edits[0] = { start: [position.line, start],
        end: [position.line, comment.contentEnd ?? line.length], text: replacement };
      if (parent.standard && parent.bullet.number !== null) {
        edits.push(...renumberEdits(document, prefix, position.line + 1, {
          indentation: comment.indentation,
          markerLevel: separatorLevel(document, comment, parent.separator), bullet: parent.bullet,
        }, parent.bullet.number + 2));
      }
      return { edits, cursor: [position.line, start + replacement.length],
        emptyItem: !parent.standard };
    }
    return { edits, cursor: [position.line, markerStart] };
  }

  const eol = document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
  const at = [position.line, position.character];
  const blankPrefix = (comment.continuation ?? comment.indentation + prefix).trimEnd();
  const spacing = `${eol}${blankPrefix}`.repeat(result.blankLines || 0);
  const edits = [{ start: at, end: at, text: `${spacing}${eol}${result.continuation}` }];
  if (result.numericBullet) {
    const bullet = result.numericBullet;
    // Remaining content belongs to the new sibling, whether the cursor splits a line or sits at its
    // end. Keep it aligned with the new marker's width.
    const oldTextLevel = separatorLevel(document, comment, result.context.textSeparator);
    const delta = separatorLevel(document, comment, result.context.separator
      + nextNumericMarker(bullet.marker, bullet.number))
      - oldTextLevel;
    if (delta !== 0 || result.context.altSeparator) {
      edits.push(
        ...shiftEdits(
          document,
          prefix,
          position.line + 1,
          comment.indentation,
          oldTextLevel,
          delta,
          result.context.altSeparator == null ? null
            : separatorLevel(document, comment, result.context.altSeparator),
        ),
      );
    }
    edits.push(...renumberEdits(document, prefix, position.line + 1, list, bullet.number + 2));
  }
  const atEnd = line.slice(position.character, comment.contentEnd).trim() === ""
    && comment.content !== "";
  const context = bulletContext(document, position.line);
  return { edits, cursor: null,
    backspaceStops: atEnd ? indentationStops(document, comment, context,
      result.backspaceSeparator === undefined ? [] : [result.backspaceSeparator]) : undefined,
    spacingAfterIntro: result.backspaceSeparator !== undefined,
    emptyItem: Boolean(result.manualItem && atEnd) };
}

// Backspace removes an explicit marker, then follows the captured enclosing columns while the blank
// line is untouched. Returns null for normal deletion.
function planBackspace(document, position, freshItem = false, backspaceStops) {
  document = { ...document, region: parseCommentLine(document, position.line)?.region };
  const manual = freshItem && emptyManualItem(document, position);
  const stops = backspaceStops || (manual && indentationStops(document,
    parseCommentLine(document, position.line), manual));
  if (stops) {
    const comment = parseCommentLine(document, position.line);
    const start = comment && comment.indentation.length + comment.prefix.length;
    if (comment?.content === "" && position.character === start + comment.separator.length) {
      const remaining = stops.filter((separator) => separatorLevel(document, comment, separator)
        < separatorLevel(document, comment));
      if (remaining.length) {
        const [separator, ...rest] = remaining;
        return {
          edits: [{ start: [position.line, start],
            end: [position.line, position.character], text: separator }],
          cursor: [position.line, start + separator.length], backspaceStops: rest,
        };
      }
    }
  }
  const prefix = parseCommentLine(document, position.line)?.prefix;
  if (prefix === undefined) {
    return null;
  }

  const line = document.lineAt(position.line).text;
  const comment = parseCommentLine(document, position.line);
  if (comment?.contentEnd !== undefined && position.character > comment.contentEnd) return null;
  const bullet = comment && bulletMarker(comment.content);
  if (!comment || !bullet) {
    return null;
  }

  const markerStart = comment.indentation.length + prefix.length + comment.separator.length;
  const markerEnd = markerStart + bullet.marker.length;
  if (position.character < markerEnd || /\S/.test(line.slice(markerEnd, position.character))) {
    return null;
  }

  const edits = [{ start: [position.line, markerStart],
    end: [position.line, markerEnd], text: "" }];
  if (bullet.number !== null) {
    const list = { indentation: comment.indentation,
      markerLevel: separatorLevel(document, comment), bullet };
    edits.push(...renumberEdits(document, prefix, position.line + 1, list, bullet.number));
  }
  return { edits, cursor: [position.line, markerStart],
    backspaceStops: bullet.empty ? indentationStops(document, comment, comment.context)
      .filter((separator) => separatorLevel(document, comment, separator)
        < separatorLevel(document, comment)) : undefined };
}

// Tab at the content start moves the marker, preserving the comment prefix, existing whitespace,
// marker style, and any text following the cursor.
function planTab(document, position) {
  const comment = parseCommentLine(document, position.line);
  const bullet = comment && bulletMarker(comment.content);
  if (!bullet || (comment.contentEnd !== undefined && position.character > comment.contentEnd)) {
    return null;
  }
  const markerStart = comment.indentation.length + comment.prefix.length + comment.separator.length;
  const markerEnd = markerStart + bullet.marker.length;
  if (position.character < markerEnd ||
    /\S/.test(document.lineAt(position.line).text.slice(markerEnd, position.character))) {
    return null;
  }
  const indentSize = vscode.workspace.getConfiguration("commentFormat", document)
    .get("indentSize", 2);
  return {
    edits: [{ start: [position.line, markerStart],
      end: [position.line, markerStart], text: " ".repeat(indentSize) }],
    cursor: [position.line, position.character + indentSize],
  };
}

function toRange(edit) {
  return new vscode.Range(edit.start[0], edit.start[1], edit.end[0], edit.end[1]);
}

async function applyPlan(editor, plan) {
  const applied = await editor.edit((builder) => {
    for (const edit of plan.edits) {
      builder.replace(toRange(edit), edit.text);
    }
  });
  if (!applied) {
    throw new Error("Comment Actions could not apply the edit");
  }
  if (plan.cursor) {
    editor.selection = new vscode.Selection(plan.cursor[0], plan.cursor[1],
      plan.cursor[0], plan.cursor[1]);
  }
}

async function applyActionPlan(editor, plan) {
  clearEmptyItem();
  const version = editor.document.version;
  const newline = plan.edits.find((edit) => /[\r\n]/.test(edit.text));
  const insertedLines = newline?.text.split("\n");
  const expected = plan.cursor
    || (newline && [newline.start[0] + insertedLines.length - 1, insertedLines.at(-1).length]);
  await applyPlan(editor, plan);
  if ((plan.emptyItem || plan.backspaceStops?.length)
    && vscode.window.activeTextEditor === editor &&
      editor.document.version === version + 1 &&
      editor.selections.length === 1 && editor.selection.isEmpty && expected &&
      editor.selection.active.line === expected[0] &&
      editor.selection.active.character === expected[1]) {
    const position = editor.selection.active;
    emptyItem = {
      editor, version: editor.document.version, line: position.line, character: position.character,
      backspaceStops: plan.backspaceStops, resumeList: Boolean(plan.emptyItem),
      spacingAfterIntro: plan.spacingAfterIntro,
    };
  }
}

async function continueComment() {
  // Identify Enter explicitly: a paste can contain exactly the same newline and prefix, but should
  // reflow immediately rather than protect a boundary.
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.selections.length !== 1 || editor.selection.isEmpty === false) {
    clearEmptyItem();
    return vscode.commands.executeCommand("default:type", { text: "\n" });
  }

  const position = editor.selection.active;
  const document = await prepare(editor);
  if (vscode.window.activeTextEditor !== editor) return;
  if (!document || editor.selections.length !== 1 || !editor.selection.isEmpty
    || !editor.selection.active.isEqual(position)) {
    clearEmptyItem();
    return vscode.commands.executeCommand("default:type", { text: "\n" });
  }
  const fresh = freshEmptyItem(editor, position);
  const previous = fresh ? emptyItem : null;
  const plan = planEnter(document, position, Boolean(previous?.resumeList));
  if (!plan) {
    clearEmptyItem();
    return vscode.commands.executeCommand("default:type", { text: "\n" });
  }
  const newline = plan.edits.find((edit) => /[\r\n]/.test(edit.text));
  // Adding blank lines after an intro keeps its automatic indentation cancellable with Backspace,
  // without treating the blank as a list item.
  if (newline && previous?.spacingAfterIntro) {
    plan.backspaceStops = previous.backspaceStops;
    plan.spacingAfterIntro = true;
  }
  const range = newline && toRange(newline);
  const protection = newline && services?.protectEnter?.(editor.document, {
    rangeOffset: editor.document.offsetAt(range.start),
    rangeLength: editor.document.offsetAt(range.end) - editor.document.offsetAt(range.start),
    text: newline.text,
  });
  try { return await applyActionPlan(editor, plan); } finally { protection?.dispose(); }
}

async function removeBullet() {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.selections.length !== 1 || editor.selection.isEmpty === false) {
    clearEmptyItem();
    return vscode.commands.executeCommand("deleteLeft");
  }

  const position = editor.selection.active;
  const document = await prepare(editor);
  if (vscode.window.activeTextEditor !== editor) return;
  if (!document || editor.selections.length !== 1 || !editor.selection.isEmpty
    || !editor.selection.active.isEqual(position)) {
    clearEmptyItem();
    return vscode.commands.executeCommand("deleteLeft");
  }
  const fresh = freshEmptyItem(editor, position);
  const plan = planBackspace(document, position, fresh,
    fresh ? emptyItem.backspaceStops : undefined);
  if (!plan) {
    clearEmptyItem();
    return vscode.commands.executeCommand("deleteLeft");
  }
  return applyActionPlan(editor, plan);
}

async function indentBullet() {
  clearEmptyItem();
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.selections.length !== 1 || !editor.selection.isEmpty) {
    return vscode.commands.executeCommand("tab");
  }
  const position = editor.selection.active;
  const document = await prepare(editor);
  if (vscode.window.activeTextEditor !== editor) return;
  if (!document || editor.selections.length !== 1 || !editor.selection.isEmpty
    || !editor.selection.active.isEqual(position)) {
    return vscode.commands.executeCommand("tab");
  }
  const plan = planTab(document, position);
  return plan ? applyActionPlan(editor, plan) : vscode.commands.executeCommand("tab");
}

// Makes cmd+left/cmd+backspace move/delete to the start of the line's comment text if such text is
// present, else start of the line's entire text (VS Code's "Smart Home" position), and only
// otherwise go to the start of line itself. Lets VS Code choose its normal Home position first,
// preserving wrapped-line navigation and the existing indentation/column-zero toggle. Adds a stop
// only when that movement would pass the start of a line comment's text.
async function commentHome(deleteText = false) {
  clearEmptyItem();
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;
  if (deleteText && editor.selections.some((selection) => !selection.isEmpty)) {
    return vscode.commands.executeCommand("deleteLeft");
  }
  const document = await prepare(editor);
  if (vscode.window.activeTextEditor !== editor) return;
  const original = editor.selections.map((selection) => selection.active);
  await vscode.commands.executeCommand(deleteText ? "cursorHomeSelect" : "cursorHome");
  if (vscode.window.activeTextEditor !== editor) return;
  if (document && editor.selections.length === original.length) {
    editor.selections = editor.selections.map((selection, index) => {
      const before = original[index];
      const target = selection.active;
      const comment = parseCommentLine(document, before.line);
      const line = editor.document.lineAt(before.line).text;
      let textStart = comment && comment.indentation.length + comment.prefix.length
        + comment.separator.length;
      // Repeated line markers are a decorative prefix for navigation.
      if (comment?.prefix.length && [...comment.prefix].every((c) => c === comment.prefix[0])) {
        while (line[textStart] === comment.prefix[0]) textStart++;
        while (/\s/.test(line[textStart] || "") && textStart < line.length) textStart++;
      }
      if (!comment || textStart === line.length || target.line !== before.line ||
          before.character <= textStart || target.character >= textStart) {
        return selection;
      }
      const position = new vscode.Position(before.line, textStart);
      return new vscode.Selection(deleteText ? selection.anchor : position, position);
    });
  }
  if (deleteText) await vscode.commands.executeCommand("deleteLeft");
  else editor.revealRange(new vscode.Range(editor.selection.active, editor.selection.active));
}

function activate(context) {
  clearEmptyItem();
  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document === emptyItem?.editor.document) clearEmptyItem();
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      if (document === emptyItem?.editor.document) clearEmptyItem();
    }),
    vscode.window.onDidChangeTextEditorSelection((event) => {
      if (event.textEditor === emptyItem?.editor &&
          (event.selections.length !== 1 || !event.selections[0].isEmpty ||
           !freshEmptyItem(event.textEditor, event.selections[0].active))) clearEmptyItem();
    }),
    vscode.window.onDidChangeActiveTextEditor(clearEmptyItem),
    vscode.workspace.onDidChangeConfiguration(clearEmptyItem),
    { dispose: clearEmptyItem },
  );
  // Key events may arrive while analysis is in flight. Plan each command only after the preceding
  // one has applied, preserving repeated Enter/Backspace.
  let pending = Promise.resolve();
  const serial = (action) => () => {
    const editor = vscode.window.activeTextEditor;
    const next = pending.then(() => vscode.window.activeTextEditor === editor
      ? action() : undefined);
    pending = next.catch(() => {});
    return next;
  };
  context.subscriptions.push(
    vscode.commands.registerCommand("commentFormat.enter", serial(continueComment))
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("commentFormat.backspace", serial(removeBullet))
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("commentFormat.tab", serial(indentBullet))
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("commentFormat.home", serial(() => commentHome()))
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("commentFormat.deleteToHome", serial(() => commentHome(true)))
  );
}

function deactivate() {}

module.exports = {
  configure,
  activate,
  deactivate,
  bulletMarker,
  continuationFor,
  planEnter,
  planBackspace,
  planTab,
  removeBullet,
  commentHome,
};
