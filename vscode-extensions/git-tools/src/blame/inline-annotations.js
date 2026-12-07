exports.create = (vscode, formatting = require('./formatting')) => {
  const { COLUMN_WIDTH, commitColours, uncommittedColour, uncommittedMessage,
    ageColours, formatLine, ageRange } = formatting;
  const decorations = new Set();
  const applied = new WeakMap();
  const xml = (text) => text.replace(/[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);

  function clear(editor, state) {
    if (!applied.has(editor)) return;
    state.decorations?.forEach((decoration) => editor.setDecorations(decoration, []));
    applied.delete(editor);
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
    const baseline = fontSize * 0.8;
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
      // A supported image attachment retains the age bar and exact label colours.
      // It occupies text-area space without adding characters to the document.
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="${fontSize}" ` +
        `font-family="${xml(family)}" font-size="${fontSize}">` +
        (historical ? `<rect width="100%" height="100%" fill="${dark ? '#b4befe' : '#7287fd'}" fill-opacity="0.18"/>` : '') +
        (formatted.age === null ? '' : `<rect width="3" height="100%" fill="${colours[formatted.age]}"/>`) +
        `<text x="1ch" y="${baseline}" fill="${colour}" xml:space="preserve">` +
        `${xml(removed ? `↪ ${formatted.label}` : formatted.label)}</text>` +
        '<line x1="100%" x2="100%" y1="0" y2="100%" stroke="#808080" stroke-opacity="0.45" stroke-width="2"/></svg>';
      let decoration = state.decorations.get(svg);
      if (!decoration) {
        decoration = vscode.window.createTextEditorDecorationType({
          before: {
            contentIconPath: vscode.Uri.parse(`data:image/svg+xml,${encodeURIComponent(svg)}`),
            width: `${COLUMN_WIDTH + 2}ch`,
            height: `${fontSize}px`,
            // Align the image's text baseline using the supported attachment margin.
            margin: `0 1ch -${fontSize - baseline}px 0`,
            backgroundColor: new vscode.ThemeColor('sideBar.background'),
          },
        });
        state.decorations.set(svg, decoration);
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
    for (const [svg, decoration] of state.decorations) {
      if (groups.get(decoration)?.length) continue;
      retired.push(decoration);
      state.decorations.delete(svg);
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
