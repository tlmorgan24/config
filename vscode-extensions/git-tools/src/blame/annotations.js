exports.create = (vscode, formatting = require('./formatting')) => {
  const {
    COLUMN_WIDTH,
    commitColours,
    uncommittedColour,
    uncommittedMessage,
    ageColours,
    formatLine,
    ageRange,
  } = formatting;
  const annotationWidth = COLUMN_WIDTH + 1;
  const decorations = new Set();
  const layouts = new Map();
  const applied = new WeakMap();
  const xml = (text) =>
    text.replace(
      /[&<>"']/g,
      (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char],
    );
  const key = (document) => document.uri.toString();

  function clearPaint(editor, state) {
    if (!applied.has(editor)) {
      return;
    }
    state.decorations?.forEach((d) => editor.setDecorations(d, []));
    applied.delete(editor);
  }

  function applyPaint(editor, prepared) {
    if (applied.get(editor) === prepared) {
      return;
    }
    editor.setDecorations(prepared.layout, prepared.ranges);
    prepared.groups.forEach((entries, decoration) => editor.setDecorations(decoration, entries));
    // Publish replacement labels before retiring the previous generation.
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
    const signature = JSON.stringify([
      fontSize,
      family,
      configuredHeight,
      kind,
      Math.floor(Date.now() / 60000),
    ]);

    if (state.prepared?.lines === state.lines && state.prepared.signature === signature) {
      if (apply) {
        applyPaint(editor, state.prepared);
      }
      return;
    }
    const groups = new Map();

    state.decorations ||= new Map();

    for (const decoration of state.decorations.values()) {
      groups.set(decoration, []);
    }

    const now = Date.now();
    const range = ageRange(state.lines, now);
    const dark = kind === vscode.ColorThemeKind.Dark || kind === vscode.ColorThemeKind.HighContrast;
    const colours = dark ? [...ageColours].reverse() : ageColours;
    const fontFamily = xml(family);
    const lineHeight =
      configuredHeight === 0
        ? Math.round(fontSize * 1.5)
        : configuredHeight < 8
          ? Math.round(configuredHeight * fontSize)
          : configuredHeight;
    const baseline = (lineHeight - fontSize) / 2 + fontSize * 0.8;
    // The workbench fixes lineNumbersMinChars at three, so reserve space using
    // lineDecorationsWidth instead. A separate whole-line decoration keeps the
    // layout rules present when annotation glyphs are removed on exit.
    const background =
      'linear-gradient(to right, ' +
      'var(--vscode-sideBar-background, var(--vscode-editor-background)) ' +
      `calc(${annotationWidth}ch - 1px), ` +
      `var(--vscode-panel-border, #808080) calc(${annotationWidth}ch - 1px), ` +
      `var(--vscode-panel-border, #808080) ${annotationWidth}ch, transparent ${annotationWidth}ch)`;
    const iconSize =
      `100% 100%; width: ${annotationWidth}ch !important; ` +
      `font-family: ${family}; font-size: ${fontSize}px; visibility: hidden; ` +
      `@container (min-width: ${annotationWidth}ch) { & { visibility: visible; } }`;
    const layoutStyle = [
      'transparent;',
      // Monaco can update the gutter, content offset and width in separate frames.
      // Derive both content edges from current geometry to avoid jumps and clipping.
      '.monaco-editor:has(&) { anchor-scope: --diff-blame-margin; }',
      '.monaco-editor:has(&) .margin { anchor-name: --diff-blame-margin; }',
      '.monaco-editor:has(&) > .overflow-guard > .monaco-scrollable-element { ' +
        'left: anchor(--diff-blame-margin right) !important; ' +
        'right: 0 !important; width: auto !important; }',
      '.monaco-editor:has(&) .margin, .monaco-editor:has(&) .sticky-widget-line-numbers { ' +
        `container-type: inline-size; font-family: ${family}; font-size: ${fontSize}px; }`,
      `@container (min-width: ${annotationWidth}ch) {`,
      '.monaco-editor:has(&) .line-numbers, .monaco-editor:has(&) .sticky-line-number-inner { ' +
        `transform: translateX(${annotationWidth}ch); }`,
      '.monaco-editor:has(&) .sticky-line-number > .codicon, .monaco-editor:has(&) .cldr { ' +
        'width: 16px !important; left: auto !important; right: 0; }',
      // Paint the full margin height, including wrapped rows and the space below EOF.
      // CSS theme variables follow theme changes without baking colours into SVGs.
      ".monaco-editor:has(&) .margin::before { content: ''; position: absolute; " +
        `inset: 0; pointer-events: none; background-image: ${background}; }`,
      `.monaco-editor:has(&) .sticky-line-number { background-image: ${background}; }`,
      '.monaco-editor:has(&) .glyph-margin { background: transparent; }',
      '}',
    ].join(' ');
    let layout = layouts.get(key(editor.document));

    if (layout?.style !== layoutStyle) {
      layout?.decoration.dispose();
      layout = {
        style: layoutStyle,
        decoration: vscode.window.createTextEditorDecorationType({
          isWholeLine: true,
          backgroundColor: layoutStyle,
        }),
      };
      layouts.set(key(editor.document), layout);
    }
    const ranges = [new vscode.Range(0, 0, editor.document.lineCount - 1, 0)];
    // Whole-line gutter decorations follow Monaco's wrapped view rows.
    const formattedLines = state.lines.map((line, index) =>
      line && index < editor.document.lineCount
        ? formatLine(line, state.lines[index - 1], now, range)
        : undefined,
    );
    // Tint the gutter icons, including wrapped rows, without decorating the code.
    const historicalColour = dark ? '#b4befe' : '#7287fd';
    const historicalBackground =
      `<rect width="100%" height="100%" fill="${historicalColour}" fill-opacity="0.18"/>`;
    const emptyAnchors = new Set(
      state.forest?.leaves()
        .filter((leaf) => !leaf.node.text && leaf.parent)
        .map((leaf) => Math.min(leaf.start, editor.document.lineCount - 1)) || [],
    );
    const barFor = (age, historical) => {
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">' +
        (historical ? historicalBackground : '') +
        (age === null ? '' : `<rect x="0" width="3" height="100%" fill="${colours[age]}"/>`) +
        '</svg>';
      const decorationKey = `bar:${iconSize}${svg}`;
      let decoration = state.decorations.get(decorationKey);

      if (!decoration) {
        decoration = vscode.window.createTextEditorDecorationType({
          isWholeLine: true,
          gutterIconPath: vscode.Uri.parse(`data:image/svg+xml,${encodeURIComponent(svg)}`),
          gutterIconSize: iconSize,
        });
        state.decorations.set(decorationKey, decoration);
        decorations.add(decoration);
        groups.set(decoration, []);
      }

      return decoration;
    };

    state.lines.forEach((line, index) => {
      if (!line || index >= editor.document.lineCount) {
        return;
      }
      const formatted = formattedLines[index];
      const historical = !!line.historicalRevision;
      const removed = emptyAnchors.has(index);

      if (formatted.age !== null || historical || removed) {
        groups.get(barFor(formatted.age, historical || removed)).push({
          range: new vscode.Range(index, 0, index, 0),
        });
      }
      const hover = new vscode.MarkdownString();

      hover.appendText(
        formatted.colour === null
          ? uncommittedMessage
          : `${line.commit.slice(0, 8)}  ${line.author || ''}\n\n${line.summary || ''}`,
      );
      if (line.historicalRevision) {
        hover.appendText(
          `\n\nHistorical blame from ${line.historicalRevision.slice(0, 8)}; Fn+Right restores the containing block.`,
        );
      }
      if (removed) {
        hover.appendText('\n\nRemoved block. Fn+Right restores the containing block.');
      }
      // Keep SVG text at the configured font size rather than stretching glyphs.
      const ageBar =
        formatted.age === null
          ? ''
          : `<rect x="0" width="3" height="100%" fill="${colours[formatted.age]}"/>`;
      const colour =
        formatted.colour === null ? uncommittedColour : commitColours[formatted.colour];
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">' +
        (historical || removed ? historicalBackground : '') +
        ageBar +
        `<text x="1ch" y="${baseline}" font-family="${fontFamily}" ` +
        `font-style="${formatted.colour === null ? 'italic' : 'normal'}" ` +
        `font-size="${fontSize}" fill="${colour}" xml:space="preserve">` +
        // Keep the marker in the label icon so Monaco cannot hide it behind blame.
        `${xml(removed ? `↪ ${formatted.label}` : formatted.label)}</text></svg>`;
      const decorationKey = iconSize + svg;
      let decoration = state.decorations.get(decorationKey);

      if (!decoration) {
        const icon = {
          gutterIconPath: vscode.Uri.parse(`data:image/svg+xml,${encodeURIComponent(svg)}`),
          gutterIconSize: iconSize,
        };
        // Theme-specific label styles take precedence over the plain bar when
        // VS Code combines both decorations on the first visual row.
        decoration = vscode.window.createTextEditorDecorationType({
          ...icon,
          light: icon,
          dark: icon,
        });
        state.decorations.set(decorationKey, decoration);
        decorations.add(decoration);
        groups.set(decoration, []);
      }
      groups.get(decoration).push({
        range: new vscode.Range(index, 0, index, 0),
        hoverMessage: hover,
      });
    });
    const emptyHover = new vscode.MarkdownString();

    emptyHover.appendText('Removed block. Fn+Right restores the containing block.');
    // EOF and an entirely removed file have no blame label to carry the marker.
    const empty = [...emptyAnchors]
      .filter((line) => !state.lines[line])
      .map((line) => ({
        hoverMessage: emptyHover,
        range: new vscode.Range(line, 0, line, 0),
      }));

    if (empty.length) {
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">' +
        historicalBackground +
        `<text x="1ch" y="${baseline}" font-family="${fontFamily}" ` +
        `font-size="${fontSize}" fill="${historicalColour}">↪</text></svg>`;
      const name = `history-empty:${iconSize}${svg}`;
      let decoration = state.decorations.get(name);

      if (!decoration) {
        const icon = {
          gutterIconPath: vscode.Uri.parse(`data:image/svg+xml,${encodeURIComponent(svg)}`),
          gutterIconSize: iconSize,
        };

        decoration = vscode.window.createTextEditorDecorationType({
          isWholeLine: true,
          ...icon,
          light: icon,
          dark: icon,
        });
        state.decorations.set(name, decoration);
        decorations.add(decoration);
      }
      groups.set(decoration, empty);
    }

    const retired = state.prepared?.retired || [];
    for (const [svg, decoration] of state.decorations) {
      if (groups.get(decoration)?.length) {
        continue;
      }
      retired.push(decoration);
      state.decorations.delete(svg);
      groups.delete(decoration);
    }

    state.prepared = { lines: state.lines, signature, layout: layout.decoration, ranges, groups, retired };
    if (apply) {
      applyPaint(editor, state.prepared);
    }
  }

  function disposeState(state) {
    const retained = [...(state.decorations?.values() || []), ...(state.prepared?.retired || [])];
    for (const decoration of retained) {
      decoration.dispose();
      decorations.delete(decoration);
    }
  }

  function close(documentKey) {
    layouts.get(documentKey)?.decoration.dispose();
    layouts.delete(documentKey);
  }

  return {
    paint,
    clear: clearPaint,
    disposeState,
    close,
    dispose() {
      layouts.forEach((layout) => layout.decoration.dispose());
      layouts.clear();
      decorations.forEach((decoration) => decoration.dispose());
      decorations.clear();
    },
  };
};
