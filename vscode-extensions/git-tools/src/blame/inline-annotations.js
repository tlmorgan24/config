exports.create = (vscode, formatting = require('./formatting')) => {
  const { COLUMN_WIDTH, commitColours, uncommittedColour, uncommittedMessage,
    ageColours, formatLine, ageRange } = formatting;
  const decorations = new Set();
  const applied = new WeakMap();

  function refreshStickyLines(editor) {
    if (!vscode.workspace.getConfiguration('editor', editor.document.uri)
      .get('stickyScroll.enabled', true)) return;
    const { On, Interval } = vscode.TextEditorLineNumbersStyle;
    const lineNumbers = editor.options.lineNumbers;
    // Sticky scroll caches attachments until an editor option changes. Use the
    // public, per-editor option and restore it immediately, without a timer or
    // settings writes. Normal and interval numbers reserve the same gutter width.
    editor.options = { lineNumbers: lineNumbers === Interval ? On : Interval };
    editor.options = { lineNumbers };
  }

  function clear(editor, state) {
    if (!applied.has(editor)) return;
    state.decorations?.forEach((decoration) => editor.setDecorations(decoration, []));
    applied.delete(editor);
    refreshStickyLines(editor);
  }

  function applyPaint(editor, prepared) {
    if (applied.get(editor) === prepared) return;
    prepared.groups.forEach((entries, decoration) => editor.setDecorations(decoration, entries));
    for (const decoration of prepared.retired) {
      decoration.dispose();
      decorations.delete(decoration);
    }
    prepared.retired.length = 0;
    applied.set(editor, prepared);
    refreshStickyLines(editor);
  }

  function paint(editor, state, apply = true) {
    const config = vscode.workspace.getConfiguration('editor', editor.document.uri);
    const fontSize = config.get('fontSize', 14);
    const family = config.get('fontFamily', 'monospace');
    const configuredHeight = config.get('lineHeight', 0);
    const kind = vscode.window.activeColorTheme.kind;
    const signature = JSON.stringify([fontSize, family, configuredHeight, kind,
      editor.document.lineCount, Math.floor(Date.now() / 60000)]);
    if (state.prepared?.lines === state.lines && state.prepared.signature === signature) {
      if (apply) applyPaint(editor, state.prepared);
      return;
    }
    const dark = kind === vscode.ColorThemeKind.Dark || kind === vscode.ColorThemeKind.HighContrast;
    const colours = dark ? [...ageColours].reverse() : ageColours;
    const now = Date.now();
    const range = ageRange(state.lines, now);
    const emptyAnchors = new Set(state.forest?.leaves()
      .filter((leaf) => !leaf.node.text && leaf.parent)
      .map((leaf) => Math.min(leaf.start, editor.document.lineCount - 1)) || []);
    state.decorations ||= new Map();
    const groups = new Map([...state.decorations.values()].map((decoration) => [decoration, []]));

    for (let index = 0; index < editor.document.lineCount; index++) {
      const line = state.lines[index];
      const removed = emptyAnchors.has(index);
      const formatted = line ? formatLine(line, state.lines[index - 1], now, range)
        : { label: '\u00a0'.repeat(COLUMN_WIDTH), colour: null, age: null };
      const historical = !!line?.historicalRevision || removed;
      const colour = formatted.colour === null ? uncommittedColour : commitColours[formatted.colour];
      const background = new vscode.ThemeColor('sideBar.background');
      // Native text keeps the editor's baseline; 1lh fills its computed line height.
      // Create the age attachment first so it precedes the label at the same anchor.
      const ageColour = formatted.age === null ? null : colours[formatted.age];
      const ageKey = `age:${ageColour}`;
      let ageDecoration = state.decorations.get(ageKey);
      if (!ageDecoration) {
        ageDecoration = vscode.window.createTextEditorDecorationType({
          before: {
            contentText: '\u00a0',
            width: '3px',
            height: '1lh',
            backgroundColor: ageColour || background,
          },
        });
        state.decorations.set(ageKey, ageDecoration);
        decorations.add(ageDecoration);
        groups.set(ageDecoration, []);
      }
      groups.get(ageDecoration).push({ range: new vscode.Range(index, 0, index, 0) });
      const label = `\u00a0${removed ? `↪ ${formatted.label}` : formatted.label}`;
      const key = JSON.stringify([label, colour, ageColour, historical, dark]);
      let decoration = state.decorations.get(key);
      if (!decoration) {
        decoration = vscode.window.createTextEditorDecorationType({
          before: {
            contentText: label,
            // Attachments otherwise inherit the syntax token's font style.
            fontStyle: formatted.colour === null ? 'italic' : 'normal',
            color: colour,
            width: `${COLUMN_WIDTH + 2}ch`,
            height: '1lh',
            backgroundColor: historical ? (dark ? '#b4befe2e' : '#7287fd2e') : background,
          },
          after: {
            contentText: '\u00a0',
            width: '1px',
            height: '1lh',
            margin: '0 1ch 0 0',
            backgroundColor: '#80808073',
          },
        });
        state.decorations.set(key, decoration);
        decorations.add(decoration);
        groups.set(decoration, []);
      }
      const hover = new vscode.MarkdownString();
      if (line) {
        hover.appendText(formatted.colour === null ? uncommittedMessage
          : `${line.commit.slice(0, 8)}  ${line.author || ''}\n\n${line.summary || ''}`);
        if (line.historicalRevision) {
          hover.appendText(`\n\nHistorical blame from ${line.historicalRevision.slice(0, 8)}; Fn+Right restores the containing block.`);
        }
      }
      if (removed) hover.appendText('\n\nRemoved block. Fn+Right restores the containing block.');
      groups.get(decoration).push({ range: new vscode.Range(index, 0, index, 0), hoverMessage: hover });
    }
    const retired = state.prepared?.retired || [];
    for (const [key, decoration] of state.decorations) {
      if (groups.get(decoration)?.length) continue;
      retired.push(decoration);
      state.decorations.delete(key);
      groups.delete(decoration);
    }
    state.prepared = { lines: state.lines, signature, groups, retired };
    if (apply) applyPaint(editor, state.prepared);
  }

  return {
    paint,
    clear,
    close() {},
    disposeState(state) {
      for (const decoration of [...(state.decorations?.values() || []), ...(state.prepared?.retired || [])]) {
        decoration.dispose();
        decorations.delete(decoration);
      }
    },
    dispose() {
      decorations.forEach((decoration) => decoration.dispose());
      decorations.clear();
    },
  };
};
