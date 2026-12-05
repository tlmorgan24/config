const vscode = require('vscode');
const { blame, revisionPair } = require('./blame-data');
const { COLUMN_WIDTH, commitColours, ageColours, formatLine, ageRange } = require('./blame-format');

exports.register = (context, sidebar = require('./sidebar').create(vscode)) => {
  const states = new Map(), documents = new Map(), returns = new Map();
  let serial = 0;
  const cache = new Map();
  let togglePending = Promise.resolve();
  // Reserve actual gutter space so every visual row starts at the code margin.
  const gutter = () => vscode.workspace.getConfiguration('editor');
  const annotationWidth = COLUMN_WIDTH + 1; // Leave one cell between the bar and text.
  const gutterWidth = `${annotationWidth + 2}ch`; // Retain room for native gutter controls.
  const recoveryKey = 'blame.gutterWidth';
  let savedWidth, gutterActive = false;
  let gutterPending = (async () => {
    // Earlier builds tried widening lineNumbersMinChars, which the workbench
    // overrides to three. Restore any setting left behind by those builds.
    const legacy = context.globalState?.get('blame.lineNumberWidth');
    if (legacy) {
      await gutter().update('lineNumbersMinChars', legacy.value, vscode.ConfigurationTarget.Global);
      await context.globalState.update('blame.lineNumberWidth', undefined);
    }
  })();
  const saveRecovery = value => context.globalState?.update(recoveryKey, value);
  const interrupted = context.globalState?.get(recoveryKey);
  if (interrupted) {
    gutterPending = gutterPending.then(async () => {
      if (gutter().get('lineDecorationsWidth') === gutterWidth) {
        await gutter().update('lineDecorationsWidth', interrupted.value, vscode.ConfigurationTarget.Global);
      }
      await saveRecovery(undefined);
    });
  }
  function setGutter(enabled) {
    const operation = gutterPending.then(async () => {
      if (enabled === gutterActive) {
        if (!enabled) await sidebar.release('blame');
        return;
      }
      if (enabled) {
        savedWidth = gutter().inspect('lineDecorationsWidth').globalValue;
        await saveRecovery({ value: savedWidth });
        // Send both layout requests together, without waiting for a sidebar-only
        // layout in which code temporarily fills the annotation space.
        await Promise.all([
          gutter().update('lineDecorationsWidth', gutterWidth, vscode.ConfigurationTarget.Global),
          sidebar.acquire('blame', !!activeState()?.restoreSidebar),
        ]);
      } else {
        await Promise.all([
          gutter().get('lineDecorationsWidth') === gutterWidth
            ? gutter().update('lineDecorationsWidth', savedWidth, vscode.ConfigurationTarget.Global) : undefined,
          sidebar.release('blame'),
        ]);
        await saveRecovery(undefined);
      }
      gutterActive = enabled;
    });
    gutterPending = operation.catch(error => vscode.window.showErrorMessage(`Cannot resize blame gutter: ${error.message}`));
    return operation;
  }
  const decorations = new Set();
  // Keep the layout rules attached after annotations are cleared. Container
  // queries switch them off when Monaco actually restores the narrow gutter.
  const layouts = new Map();
  const xml = text => text.replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);
  const key = document => document.uri.toString();
  const activeState = () => {
    const editor = vscode.window.activeTextEditor;
    const state = editor && states.get(key(editor.document));
    return state?.lines ? state : undefined;
  };
  function syncPresentation() {
    const enabled = !!activeState();
    for (const editor of vscode.window.visibleTextEditors) {
      const state = states.get(key(editor.document));
      if (!state?.lines) continue;
      if (enabled) paint(editor, state);
      else state.decorations?.forEach(d => editor.setDecorations(d, []));
    }
    return setGutter(enabled);
  }
  function clear(document) {
    const state = states.get(key(document));
    if (!state) return;
    clearTimeout(state.timer);
    if (state.lines) {
      cache.set(key(document), { lines: state.lines, root: state.root, version: state.version });
      if (cache.size > 8) cache.delete(cache.keys().next().value);
    }
    for (const decoration of state?.decorations?.values() || []) {
      decoration.dispose();
      decorations.delete(decoration);
    }
    states.delete(key(document));
    for (const editor of vscode.window.visibleTextEditors) {
      if (key(editor.document) === key(document)) decorations.forEach(d => editor.setDecorations(d, []));
    }
    return syncPresentation();
  }
  function paint(editor, state) {
    const groups = new Map();
    state.decorations ||= new Map();
    for (const decoration of state.decorations.values()) groups.set(decoration, []);
    const now = Date.now();
    const range = ageRange(state.lines, now);
    const kind = vscode.window.activeColorTheme.kind;
    const dark = kind === vscode.ColorThemeKind.Dark || kind === vscode.ColorThemeKind.HighContrast;
    const colours = dark ? [...ageColours].reverse() : ageColours;
    const config = vscode.workspace.getConfiguration('editor', editor.document.uri);
    const fontSize = config.get('fontSize', 14);
    const family = config.get('fontFamily', 'monospace');
    const fontFamily = xml(family);
    const configuredHeight = config.get('lineHeight', 0);
    const lineHeight = configuredHeight === 0 ? Math.round(fontSize * 1.5)
      : configuredHeight < 8 ? Math.round(configuredHeight * fontSize) : configuredHeight;
    // The workbench fixes lineNumbersMinChars at three, so reserve space using
    // lineDecorationsWidth instead. A separate whole-line decoration keeps the
    // layout rules present when annotation glyphs are removed on exit.
    const background = `linear-gradient(to right, var(--vscode-sideBar-background, var(--vscode-editor-background)) calc(${annotationWidth}ch - 1px), var(--vscode-panel-border, #808080) calc(${annotationWidth}ch - 1px), var(--vscode-panel-border, #808080) ${annotationWidth}ch, transparent ${annotationWidth}ch)`;
    const iconSize = `100% 100%; width: ${annotationWidth}ch !important; font-family: ${family}; font-size: ${fontSize}px; visibility: hidden; @container (min-width: ${annotationWidth}ch) { & { visibility: visible; } }`;
    const layoutStyle = [
      'transparent;',
      // Monaco can render the content offset and margin width in separate frames.
      // Anchor the content to the margin so both share one source of geometry.
      '.monaco-editor:has(&) { anchor-scope: --diff-blame-margin; }',
      '.monaco-editor:has(&) .margin { anchor-name: --diff-blame-margin; }',
      '.monaco-editor:has(&) > .overflow-guard > .monaco-scrollable-element { left: anchor(--diff-blame-margin right) !important; }',
      `.monaco-editor:has(&) .margin, .monaco-editor:has(&) .sticky-widget-line-numbers { container-type: inline-size; font-family: ${family}; font-size: ${fontSize}px; }`,
      `@container (min-width: ${annotationWidth}ch) {`,
      `.monaco-editor:has(&) .line-numbers, .monaco-editor:has(&) .sticky-line-number-inner { transform: translateX(${annotationWidth}ch); }`,
      '.monaco-editor:has(&) .sticky-line-number > .codicon, .monaco-editor:has(&) .cldr { width: 16px !important; left: auto !important; right: 0; }',
      // Paint the full margin height, including wrapped rows and the space below EOF.
      // CSS theme variables follow theme changes without baking colours into SVGs.
      `.monaco-editor:has(&) .margin::before { content: ''; position: absolute; inset: 0; pointer-events: none; background-image: ${background}; }`,
      `.monaco-editor:has(&) .sticky-line-number { background-image: ${background}; }`,
      '.monaco-editor:has(&) .glyph-margin { background: transparent; }',
      '}',
    ].join(' ');
    let layout = layouts.get(key(editor.document));
    if (layout?.style !== layoutStyle) {
      layout?.decoration.dispose();
      layout = { style: layoutStyle, decoration: vscode.window.createTextEditorDecorationType({ isWholeLine: true, backgroundColor: layoutStyle }) };
      layouts.set(key(editor.document), layout);
    }
    editor.setDecorations(layout.decoration, [new vscode.Range(0, 0, editor.document.lineCount - 1, 0)]);
    state.lines.forEach((line, index) => {
      if (!line || index >= editor.document.lineCount) return;
      const formatted = formatLine(line, state.lines[index - 1], now, range);
      const hover = new vscode.MarkdownString();
      hover.appendText(`${line.commit.slice(0, 8)}  ${line.author || ''}\n\n${/^0+$/.test(line.commit) ? 'Uncommitted' : line.summary || ''}`);
      // Keep SVG text at the configured font size rather than stretching glyphs.
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><rect x="0" width="3" height="100%" fill="${colours[formatted.age]}"/><text x="1ch" y="${(lineHeight - fontSize) / 2 + fontSize * 0.8}" font-family="${fontFamily}" font-size="${fontSize}" fill="${commitColours[formatted.colour]}" xml:space="preserve">${xml(formatted.label)}</text></svg>`;
      const decorationKey = iconSize + svg;
      let decoration = state.decorations.get(decorationKey);
      if (!decoration) {
        decoration = vscode.window.createTextEditorDecorationType({
          gutterIconPath: vscode.Uri.parse(`data:image/svg+xml,${encodeURIComponent(svg)}`),
          gutterIconSize: iconSize,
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
    groups.forEach((entries, decoration) => editor.setDecorations(decoration, entries));
    for (const [svg, decoration] of state.decorations) {
      if (groups.get(decoration)?.length) continue;
      decoration.dispose();
      decorations.delete(decoration);
      state.decorations.delete(svg);
    }
  }
  async function refresh(document) {
    const state = states.get(key(document));
    if (!state) return;
    const version = document.version;
    const request = state.request = (state.request || 0) + 1;
    try {
      const data = await blame(document.uri.fsPath, document.getText());
      if (states.get(key(document)) !== state || document.version !== version || state.request !== request) return;
      Object.assign(state, data, { version });
      await syncPresentation();
    } catch (error) {
      if (states.get(key(document)) === state && state.request === request && document.version === version) {
        clear(document);
        vscode.window.showErrorMessage(`Cannot show blame: ${error.message}`);
      }
    }
  }
  context.subscriptions.push(
    { dispose() { for (const state of states.values()) clearTimeout(state.timer); decorations.forEach(d => d.dispose()); void setGutter(false).finally(() => layouts.forEach(layout => layout.decoration.dispose())); } },
    vscode.workspace.registerTextDocumentContentProvider('blame-revision', {
      provideTextDocumentContent: uri => documents.get(uri.toString()) || '',
    }),
    vscode.commands.registerCommand('diffAtCursor.toggleBlame', () => queueToggle(false)),
    vscode.commands.registerCommand('diffAtCursor.toggleBlameWithSidebar', () => queueToggle(true)),
    vscode.window.onDidChangeActiveTextEditor(() => { void syncPresentation(); }),
    vscode.window.onDidChangeActiveColorTheme(() => {
      if (activeState()) {
        for (const editor of vscode.window.visibleTextEditors) {
          const state = states.get(key(editor.document));
          if (state?.lines) paint(editor, state);
        }
      }
    }),
    vscode.workspace.onDidChangeTextDocument(event => {
      if (!states.has(key(event.document))) return;
      decorations.forEach(d => vscode.window.visibleTextEditors.filter(e => e.document === event.document)
        .forEach(e => e.setDecorations(d, [])));
      const state = states.get(key(event.document));
      clearTimeout(state.timer);
      state.timer = setTimeout(() => void refresh(event.document), 150);
    }),
    vscode.workspace.onDidCloseTextDocument(document => {
      layouts.get(key(document))?.decoration.dispose();
      layouts.delete(key(document));
      documents.delete(key(document));
      returns.delete(key(document));
      if (![...returns.values()].some(back => back.uri.toString() === key(document))) clear(document);
      cache.delete(key(document));
    }),
    vscode.window.onDidChangeVisibleTextEditors(editors => {
      void syncPresentation();
      editors.forEach(editor => {
        const state = states.get(key(editor.document));
        if (state && state.version !== editor.document.version) void refresh(editor.document);
      });
    })
  );
  function queueToggle(sidebarVisible) {
    const editor = vscode.window.activeTextEditor;
    const operation = togglePending.then(async () => {
      if (!editor || editor.document.uri.scheme !== 'file') return;
      if (states.has(key(editor.document))) await clear(editor.document);
      else {
        const previous = cache.get(key(editor.document));
        const state = { ...(previous?.version === editor.document.version ? previous : {}), restoreSidebar: sidebarVisible };
        states.set(key(editor.document), state);
        try {
          // Keep the existing layout until annotations are ready to paint.
          if (!state.lines) await refresh(editor.document);
          else await syncPresentation();
        } catch (error) { await clear(editor.document); throw error; }
      }
    });
    togglePending = operation.catch(() => {});
    return operation;
  }
  // Invalidate cached attribution when repository history changes, without rerunning
  // Git merely because an editor becomes visible or its sidebar layout changes.
  const gitExtension = vscode.extensions?.getExtension('vscode.git');
  if (gitExtension) void gitExtension.activate().then(extension => {
    const api = extension.getAPI(1);
    const watch = repository => {
      let head = repository.state.HEAD?.commit;
      context.subscriptions.push(repository.state.onDidChange(() => {
        const next = repository.state.HEAD?.commit;
        if (next === head) return;
        head = next;
        cache.clear();
        states.forEach(state => { state.version = -1; });
        const editor = vscode.window.activeTextEditor;
        if (editor && activeState()) void refresh(editor.document);
      }));
    };
    api.repositories.forEach(watch);
    context.subscriptions.push(api.onDidOpenRepository(watch));
  }).catch(() => {});

  return {
    dispose: () => setGutter(false),
    settled: () => Promise.all([gutterPending, sidebar.settled()]),
    async toggleDiff(editor) {
      const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      const back = input instanceof vscode.TabInputTextDiff && returns.get(input.modified.toString());
      if (back) {
        // Reopen the retained tab using VS Code's saved view state. Reconstructing the
        // viewport with AtTop reapplies sticky-scroll/cursor padding on every trip.
        await vscode.window.showTextDocument(back.uri, { viewColumn: editor.viewColumn, preview: false });
        return true;
      }
      const state = states.get(key(editor.document));
      if (!state) return false;
      if (state.version !== editor.document.version) await refresh(editor.document);
      if (state.version !== editor.document.version) return true;
      const entry = state.lines[editor.selection.active.line];
      if (!entry) return true;
      const backToFile = { uri: editor.document.uri };
      // Keep preview files open so VS Code retains their exact scroll and cursor state.
      await vscode.commands.executeCommand('workbench.action.keepEditor');
      if (/^0+$/.test(entry.commit)) {
        await vscode.commands.executeCommand('git.openChange', editor.document.uri);
        const diff = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        if (diff instanceof vscode.TabInputTextDiff) returns.set(diff.modified.toString(), backToFile);
        return true;
      }
      const pair = await revisionPair(state.root, entry);
      const id = ++serial;
      const uri = side => vscode.Uri.from({ scheme: 'blame-revision', path: `/${id}/${side}/${entry.filename}` });
      const original = uri('before'), modified = uri('after');
      documents.set(original.toString(), pair.before);
      documents.set(modified.toString(), pair.after);
      returns.set(modified.toString(), backToFile);
      await vscode.commands.executeCommand('vscode.diff', original, modified,
        `${entry.filename} (${entry.commit.slice(0, 8)})`, { viewColumn: editor.viewColumn, preview: true,
          selection: new vscode.Range(entry.originalLine, 0, entry.originalLine, 0) });
      return true;
    },
  };
};
