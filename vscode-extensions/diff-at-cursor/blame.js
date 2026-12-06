const vscode = require('vscode');
const { blame, revisionPair } = require('./blame-data');
const { COLUMN_WIDTH, commitColours, uncommittedColour, uncommittedMessage, ageColours, formatLine, ageRange } = require('./blame-format');
const { Forest, predecessor } = require('./blame-history');
const { HistoryStore, readDisk } = require('./blame-history-store');

exports.register = (context, sidebar = require('./sidebar').create(vscode), snapshots = require('./layout-snapshot').create(vscode, context)) => {
  const states = new Map(), documents = new Map(), returns = new Map();
  const history = new HistoryStore(context.globalStorageUri?.fsPath);
  let historyPending = Promise.resolve(), presentationPending = Promise.resolve();
  let presentationEnabled;
  const applied = new WeakMap();
  let serial = 0;
  const cache = new Map();
  let togglePending = Promise.resolve();
  let preloadTimer, disposed = false;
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
  function syncPresentation(clearAnnotations) {
    const operation = presentationPending.then(async () => {
      if (disposed) return;
      // Re-evaluate after queued focus events have settled. A sidebar focus
      // change must not enqueue a stale request to disable the blame layout.
      const enabled = !!activeState();
      const release = sidebar.enabled() && enabled !== gutterActive && !disposed ? await snapshots.freeze() : async () => {};
      try {
        if (disposed) return;
        clearAnnotations?.();
        const context = enabled === presentationEnabled ? undefined
          : vscode.commands.executeCommand('setContext', 'diffAtCursor.blameActive', enabled)
            .then(() => { presentationEnabled = enabled; });
        for (const editor of vscode.window.visibleTextEditors) {
          const state = states.get(key(editor.document));
          if (!state?.lines) continue;
          if (enabled) paint(editor, state);
          else clearPaint(editor, state);
        }
        await Promise.all([setGutter(enabled), context]);
      } finally {
        await release();
      }
    });
    presentationPending = operation.catch(() => {});
    return operation;
  }
  const retainedState = document => states.get(key(document)) || cache.get(key(document));
  function flushEdits(document) {
    const model = history.models.get(document.uri.fsPath);
    if (!model || model.interrupted || model.forest.text() === document.getText()) return;
    // A quick toggle or tab close must not cancel cleanup of abandoned return paths.
    const text = document.getText(), version = document.version;
    historyPending = historyPending.then(() => history.discardEdits({
      uri: document.uri, version, getText: () => text,
    })).catch(error => vscode.window.showWarningMessage(`Block history: ${error.message}`));
  }
  function disposeState(state) {
    clearTimeout(state.timer);
    for (const decoration of state.decorations?.values() || []) {
      decoration.dispose();
      decorations.delete(decoration);
    }
  }
  function retain(document, state) {
    cache.delete(key(document));
    cache.set(key(document), state);
    while (cache.size > 8) {
      const oldest = cache.keys().next().value;
      disposeState(cache.get(oldest));
      cache.delete(oldest);
      layouts.get(oldest)?.decoration.dispose();
      layouts.delete(oldest);
    }
  }
  function clear(document) {
    const state = states.get(key(document));
    if (!state) return;
    flushEdits(document);
    clearTimeout(state.timer);
    state.timer = undefined;
    states.delete(key(document));
    retain(document, state);
    return syncPresentation(() => {
      for (const editor of vscode.window.visibleTextEditors) {
        if (key(editor.document) === key(document)) clearPaint(editor, state);
      }
    });
  }
  function clearPaint(editor, state) {
    if (!applied.has(editor)) return;
    state.decorations?.forEach(d => editor.setDecorations(d, []));
    applied.delete(editor);
  }
  function applyPaint(editor, prepared) {
    if (applied.get(editor) === prepared) return;
    editor.setDecorations(prepared.layout, prepared.ranges);
    prepared.groups.forEach((entries, decoration) => editor.setDecorations(decoration, entries));
    applied.set(editor, prepared);
  }
  function paint(editor, state, apply = true) {
    const config = vscode.workspace.getConfiguration('editor', editor.document.uri);
    const fontSize = config.get('fontSize', 14);
    const family = config.get('fontFamily', 'monospace');
    const configuredHeight = config.get('lineHeight', 0);
    const kind = vscode.window.activeColorTheme.kind;
    const signature = JSON.stringify([fontSize, family, configuredHeight, kind, Math.floor(Date.now() / 60000)]);
    if (state.prepared?.lines === state.lines && state.prepared.signature === signature) {
      if (apply) applyPaint(editor, state.prepared);
      return;
    }
    const groups = new Map();
    state.decorations ||= new Map();
    for (const decoration of state.decorations.values()) groups.set(decoration, []);
    const now = Date.now();
    const range = ageRange(state.lines, now);
    const dark = kind === vscode.ColorThemeKind.Dark || kind === vscode.ColorThemeKind.HighContrast;
    const colours = dark ? [...ageColours].reverse() : ageColours;
    const fontFamily = xml(family);
    const lineHeight = configuredHeight === 0 ? Math.round(fontSize * 1.5)
      : configuredHeight < 8 ? Math.round(configuredHeight * fontSize) : configuredHeight;
    // The workbench fixes lineNumbersMinChars at three, so reserve space using
    // lineDecorationsWidth instead. A separate whole-line decoration keeps the
    // layout rules present when annotation glyphs are removed on exit.
    const background = `linear-gradient(to right, var(--vscode-sideBar-background, var(--vscode-editor-background)) calc(${annotationWidth}ch - 1px), var(--vscode-panel-border, #808080) calc(${annotationWidth}ch - 1px), var(--vscode-panel-border, #808080) ${annotationWidth}ch, transparent ${annotationWidth}ch)`;
    const iconSize = `100% 100%; width: ${annotationWidth}ch !important; font-family: ${family}; font-size: ${fontSize}px; visibility: hidden; @container (min-width: ${annotationWidth}ch) { & { visibility: visible; } }`;
    const layoutStyle = [
      'transparent;',
      // Monaco can update the gutter, content offset and width in separate frames.
      // Derive both content edges from current geometry to avoid jumps and clipping.
      '.monaco-editor:has(&) { anchor-scope: --diff-blame-margin; }',
      '.monaco-editor:has(&) .margin { anchor-name: --diff-blame-margin; }',
      '.monaco-editor:has(&) > .overflow-guard > .monaco-scrollable-element { left: anchor(--diff-blame-margin right) !important; right: 0 !important; width: auto !important; }',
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
    const ranges = [new vscode.Range(0, 0, editor.document.lineCount - 1, 0)];
    // Whole-line gutter decorations follow Monaco's wrapped view rows.
    const formattedLines = state.lines.map((line, index) => line && index < editor.document.lineCount
      ? formatLine(line, state.lines[index - 1], now, range) : undefined);
    const ages = new Set(formattedLines.filter(Boolean).map(line => line.age));
    const bars = colours.map((colour, age) => {
      if (!ages.has(age)) return undefined;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><rect x="0" width="3" height="100%" fill="${colour}"/></svg>`;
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
    });
    state.lines.forEach((line, index) => {
      if (!line || index >= editor.document.lineCount) return;
      const formatted = formattedLines[index];
      if (formatted.age !== null) {
        groups.get(bars[formatted.age]).push({ range: new vscode.Range(index, 0, index, 0) });
      }
      const hover = new vscode.MarkdownString();
      hover.appendText(formatted.colour === null ? uncommittedMessage
        : `${line.commit.slice(0, 8)}  ${line.author || ''}\n\n${line.summary || ''}`);
      if (line.historicalRevision) hover.appendText(`\n\nHistorical blame from ${line.historicalRevision.slice(0, 8)}; Fn+Right restores the containing block.`);
      // Keep SVG text at the configured font size rather than stretching glyphs.
      const ageBar = formatted.age === null ? ''
        : `<rect x="0" width="3" height="100%" fill="${colours[formatted.age]}"/>`;
      const colour = formatted.colour === null ? uncommittedColour : commitColours[formatted.colour];
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">${ageBar}<text x="1ch" y="${(lineHeight - fontSize) / 2 + fontSize * 0.8}" font-family="${fontFamily}" font-size="${fontSize}" fill="${colour}" xml:space="preserve">${xml(formatted.label)}</text></svg>`;
      const decorationKey = iconSize + svg;
      let decoration = state.decorations.get(decorationKey);
      if (!decoration) {
        const icon = {
          gutterIconPath: vscode.Uri.parse(`data:image/svg+xml,${encodeURIComponent(svg)}`),
          gutterIconSize: iconSize,
        };
        // Theme-specific label styles take precedence over the plain bar when
        // VS Code combines both decorations on the first visual row.
        decoration = vscode.window.createTextEditorDecorationType({ ...icon, light: icon, dark: icon });
        state.decorations.set(decorationKey, decoration);
        decorations.add(decoration);
        groups.set(decoration, []);
      }
      groups.get(decoration).push({
        range: new vscode.Range(index, 0, index, 0),
        hoverMessage: hover,
      });
    });
    const historical = state.lines.flatMap((line, index) => line?.historicalRevision
      ? [{ range: new vscode.Range(index, 0, index, 0) }] : []);
    const empty = state.forest?.leaves().filter(leaf => !leaf.node.text && leaf.parent).map(leaf => ({
      range: new vscode.Range(Math.min(leaf.start, editor.document.lineCount - 1), 0,
        Math.min(leaf.start, editor.document.lineCount - 1), 0),
    })) || [];
    for (const [name, entries, options] of [
      ['history-background', historical, { isWholeLine: true, backgroundColor: 'rgba(128, 128, 192, 0.14)' }],
      ['history-empty', empty, { after: { contentText: '  [removed block — Fn+Right to restore]', color: '#9399b2' } }],
    ]) {
      if (!entries.length) continue;
      let decoration = state.decorations.get(name);
      if (!decoration) {
        decoration = vscode.window.createTextEditorDecorationType(options);
        state.decorations.set(name, decoration); decorations.add(decoration);
      }
      groups.set(decoration, entries);
    }
    for (const [svg, decoration] of state.decorations) {
      if (groups.get(decoration)?.length) continue;
      decoration.dispose();
      decorations.delete(decoration);
      state.decorations.delete(svg);
      groups.delete(decoration);
    }
    state.prepared = { lines: state.lines, signature, layout: layout.decoration, ranges, groups };
    if (apply) applyPaint(editor, state.prepared);
  }
  async function refresh(document) {
    const state = retainedState(document);
    if (!state || disposed || state.navigating || state.historyInterrupted) return;
    const version = document.version;
    if (state.pending?.version === version && state.pending.generation === state.generation) return state.pending.promise;
    const request = state.request = (state.request || 0) + 1;
    const pending = { version, generation: state.generation };
    pending.promise = (async () => {
      try {
        const data = await blame(document.uri.fsPath, document.getText());
        if (disposed || retainedState(document) !== state || document.version !== version || state.request !== request) return;
        const forest = await history.reconcile(document, data);
        if (disposed || retainedState(document) !== state || document.version !== version || state.request !== request) return;
        if (forest) data.lines = forest.attribution();
        state.forest = forest;
        Object.assign(state, data, { version });
        const editor = vscode.window.visibleTextEditors.find(editor => key(editor.document) === key(document));
        if (editor) paint(editor, state, false);
        if (states.get(key(document)) === state) await syncPresentation();
      } catch (error) {
        if (!disposed && retainedState(document) === state && state.request === request && document.version === version) {
          const enabled = states.get(key(document)) === state;
          if (enabled) await clear(document);
          cache.delete(key(document));
          disposeState(state);
          if (enabled) vscode.window.showErrorMessage(`Cannot show blame: ${error.message}`);
        }
      } finally {
        if (state.pending === pending) state.pending = undefined;
      }
    })();
    state.pending = pending;
    return pending.promise;
  }
  function schedulePreload() {
    clearTimeout(preloadTimer);
    const editor = vscode.window.activeTextEditor;
    if (disposed || !editor || editor.document.uri.scheme !== 'file') return;
    // Wait for tab switching to settle before doing background Git and SVG work.
    preloadTimer = setTimeout(() => {
      if (disposed || vscode.window.activeTextEditor !== editor) return;
      if (sidebar.enabled()) void snapshots.prepare();
      const document = editor.document;
      let state = retainedState(document);
      if (!state) {
        state = {};
        retain(document, state);
      }
      if (state.timer) return;
      if (state.version !== document.version) void refresh(document);
      else paint(editor, state, false);
    }, 150);
  }
  context.subscriptions.push(
    { dispose() {
      disposed = true;
      clearTimeout(preloadTimer);
      for (const state of [...states.values(), ...cache.values()]) disposeState(state);
      void presentationPending.then(() => setGutter(false)).finally(async () => {
        await snapshots.dispose();
        layouts.forEach(layout => layout.decoration.dispose());
      });
      void vscode.commands.executeCommand('setContext', 'diffAtCursor.blameActive', false);
    } },
    vscode.workspace.registerTextDocumentContentProvider('blame-revision', {
      provideTextDocumentContent: uri => documents.get(uri.toString()) || '',
    }),
    vscode.commands.registerCommand('diffAtCursor.toggleBlame', () => queueToggle(false)),
    vscode.commands.registerCommand('diffAtCursor.toggleBlameWithSidebar', () => queueToggle(true)),
    vscode.commands.registerCommand('diffAtCursor.previousBlameRevision', () => queueHistory(-1)),
    vscode.commands.registerCommand('diffAtCursor.nextBlameRevision', () => queueHistory(1)),
    vscode.window.onDidChangeActiveTextEditor(() => { void syncPresentation(); schedulePreload(); }),
    vscode.window.onDidChangeActiveColorTheme(() => {
      if (activeState()) {
        for (const editor of vscode.window.visibleTextEditors) {
          const state = states.get(key(editor.document));
          if (state?.lines) paint(editor, state);
        }
      }
    }),
    vscode.workspace.onDidChangeTextDocument(event => {
      const state = retainedState(event.document);
      if (!state) return;
      if (state.applying) return;
      state.prepared = undefined;
      if (states.has(key(event.document))) {
        vscode.window.visibleTextEditors.filter(e => e.document === event.document)
          .forEach(e => clearPaint(e, state));
      }
      clearTimeout(state.timer);
      if (states.has(key(event.document)) || vscode.window.activeTextEditor?.document === event.document) {
        state.timer = setTimeout(() => { state.timer = undefined; void refresh(event.document); }, 150);
      }
    }),
    vscode.workspace.onDidCloseTextDocument(document => {
      flushEdits(document);
      if (vscode.window.activeTextEditor?.document === document) clearTimeout(preloadTimer);
      const retained = retainedState(document);
      if (retained) retained.prepared = undefined;
      layouts.get(key(document))?.decoration.dispose();
      layouts.delete(key(document));
      documents.delete(key(document));
      returns.delete(key(document));
      if (![...returns.values()].some(back => back.uri.toString() === key(document))) clear(document);
      const cached = cache.get(key(document));
      if (cached) disposeState(cached);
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
  function queueHistory(direction) {
    const editor = vscode.window.activeTextEditor;
    const operation = historyPending.then(async () => {
      if (!editor || editor.document.uri.scheme !== 'file' || !vscode.workspace.isTrusted) return;
      const document = editor.document, state = states.get(key(document));
      if (!state) return;
      let writing = false, completed = false, model;
      try {
        if (state.historyInterrupted) throw new Error('Reload VS Code to recover the interrupted block replacement.');
        if (state.pending) await state.pending.promise;
        if (state.version !== document.version) await refresh(document);
        if (state.version !== document.version || !states.has(key(document))) return;
        state.navigating = true;
        clearTimeout(state.timer); state.timer = undefined;
        const version = document.version, original = document.getText();
        const disk = await readDisk(document.uri.fsPath);
        model = await history.ensure(document, state);
        await history.reconcile(document, state);
        await history.current(model);
        const forest = new Forest(JSON.parse(JSON.stringify(model.forest.roots)));
        const line = editor.selection.active.line;
        const result = direction < 0 ? await forest.left(line, node => predecessor(model.root, node)) : forest.right(line);
        if (!result) return;
        const unchanged = () => document.version === version && vscode.window.activeTextEditor?.document === document;
        if (!unchanged() || (await readDisk(document.uri.fsPath)).text !== disk.text) {
          throw new Error('The file changed during block history lookup. Try again.');
        }
        await history.prepare(document.uri.fsPath, model, forest);
        await history.current(model);
        if (!unchanged() || (await readDisk(document.uri.fsPath)).text !== disk.text) {
          throw new Error('The file changed before block replacement. Try again.');
        }
        const wanted = forest.text(), saved = forest.disk();
        state.applying = true;
        writing = true;
        await vscode.workspace.fs.writeFile(document.uri, Buffer.from(disk.bom + saved));
        if (vscode.window.activeTextEditor?.document !== document ||
            ![original, saved].includes(document.getText())) throw new Error('The editor changed during block replacement.');
        await vscode.commands.executeCommand('workbench.action.files.revert');
        if (document.getText() !== wanted) {
          const edit = new vscode.WorkspaceEdit();
          edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), wanted);
          if (!await vscode.workspace.applyEdit(edit)) throw new Error('Could not restore the unsaved file contents.');
        }
        if (document.getText() !== wanted || (await readDisk(document.uri.fsPath)).text !== saved) {
          throw new Error('The file changed while completing block replacement.');
        }
        model.forest = forest;
        completed = true;
        await history.commit(document.uri.fsPath, model, forest);
        state.forest = forest; state.lines = forest.attribution();
        state.version = document.version; state.prepared = undefined;
        state.request = (state.request || 0) + 1;
        const position = document.validatePosition(new vscode.Position(result.line, 0));
        editor.selection = new vscode.Selection(position, position);
        editor.revealRange(new vscode.Range(position, position));
        paint(editor, state);
      } catch (error) {
        if (writing && !completed) {
          state.historyInterrupted = true;
          model.interrupted = true;
        }
        const saved = history.filename(document.uri.fsPath);
        await vscode.window.showWarningMessage(`Block history: ${error.message}${saved ? ` Snapshot: ${saved}` : ''}`);
      } finally {
        state.applying = false; state.navigating = false;
        if (!state.historyInterrupted && state.version !== document.version) void refresh(document);
      }
    });
    historyPending = operation.catch(() => {});
    return operation;
  }
  function queueToggle(sidebarVisible) {
    const editor = vscode.window.activeTextEditor;
    const operation = togglePending.then(async () => {
      if (!editor || editor.document.uri.scheme !== 'file') return;
      clearTimeout(preloadTimer);
      if (states.has(key(editor.document))) await clear(editor.document);
      else {
        const previous = cache.get(key(editor.document));
        const state = previous || {};
        state.restoreSidebar = sidebarVisible;
        cache.delete(key(editor.document));
        states.set(key(editor.document), state);
        clearTimeout(state.timer);
        state.timer = undefined;
        try {
          // Keep the existing layout until annotations are ready to paint.
          if (!state.lines || state.version !== editor.document.version) await refresh(editor.document);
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
        for (const state of [...states.values(), ...cache.values()]) {
          state.version = -1;
          state.generation = (state.generation || 0) + 1;
          state.request = (state.request || 0) + 1;
        }
        schedulePreload();
        const editor = vscode.window.activeTextEditor;
        if (editor && activeState()) void refresh(editor.document);
      }));
    };
    api.repositories.forEach(watch);
    context.subscriptions.push(api.onDidOpenRepository(watch));
  }).catch(() => {});

  schedulePreload();

  return {
    dispose: async () => { await presentationPending; await setGutter(false); await snapshots.dispose(); },
    settled: () => Promise.all([presentationPending, gutterPending, historyPending, sidebar.settled()]),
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
