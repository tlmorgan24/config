const vscode = require('vscode');
const { blame, revisionPair } = require('../git/blame');
const { BlockHistoryStore } = require('../history/block-history-store');
const { withGitContext } = require('../git/commands');
const { report, createController } = require('../history/operations');
const { workingUri } = require('../git/uris');

exports.register = (
  context,
  sidebar = require('../layout/sidebar').create(vscode),
  snapshots = require('../layout/renderer').create(vscode, context),
  operations = require('../history/operations').create(vscode, context),
) => {
  const states = new Map();
  const history = new BlockHistoryStore(context.globalStorageUri?.fsPath);
  let presentationPending = Promise.resolve();
  let presentationEnabled;
  const cache = new Map();
  let preloadTimer;
  let disposed = false;
  const { resolve } = require('../layout/mode');
  let mode = resolve(vscode);
  const createAnnotations = () =>
    require(mode === 'gutter' ? './annotations' : './inline-annotations').create(vscode);
  const createPresentation = () => require('./presentation').create(
    mode, vscode, context, sidebar, () => activeState(), snapshots,
  );
  let annotations = createAnnotations();
  let presentation = createPresentation();
  const paint = (editor, state, apply = true) =>
    annotations.paint(editor, state, apply && !isDiffEditor(editor));
  const clearPaint = (...args) => annotations.clear(...args);
  const key = (document) => document.uri.toString();
  const visibleTabs = () => vscode.window.tabGroups.all.map((group) => group.activeTab);
  const isDiffEditor = (editor) => vscode.window.tabGroups.all.some((group) => {
    const input = group.activeTab?.input;
    return (
      input instanceof vscode.TabInputTextDiff &&
      (editor.viewColumn === undefined || editor.viewColumn === group.viewColumn) &&
      [input.original, input.modified].some((uri) => uri.toString() === key(editor.document))
    );
  });
  const activeState = () => {
    const editor = vscode.window.activeTextEditor;
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    const state = editor && !(input instanceof vscode.TabInputTextDiff)
      ? states.get(key(editor.document)) : undefined;

    return state?.lines ? state : undefined;
  };

  function syncPresentation(clearAnnotations) {
    const operation = presentationPending.then(async () => {
      if (disposed) {
        return;
      }
      const nextMode = resolve(vscode);
      if (nextMode !== mode) {
        for (const editor of vscode.window.visibleTextEditors) {
          const state = retainedState(editor.document);
          if (state) clearPaint(editor, state);
        }
        await presentation.setEnabled(false);
        await snapshots.dispose();
        for (const state of new Set([...states.values(), ...cache.values()])) {
          annotations.disposeState(state);
          delete state.decorations;
          delete state.prepared;
        }
        annotations.dispose();
        mode = nextMode;
        annotations = createAnnotations();
        presentation = createPresentation();
      }
      // A hidden blamed tab may still need decorations rebuilt after a mode change.
      // Prepare its keys before publishing the per-editor gutter documents.
      for (const editor of vscode.window.visibleTextEditors) {
        const state = retainedState(editor.document);
        if (state?.lines && !state.prepared) paint(editor, state, false);
      }
      // Re-evaluate after queued focus events have settled. A sidebar focus
      // change must not enqueue a stale request to disable the blame layout.
      const enabled = !!activeState();
      const release =
        mode === 'gutter' && sidebar.enabled() && enabled !== presentation.isActive() && !disposed
          ? await snapshots.freeze()
          : async () => {};

      try {
        if (disposed) {
          return;
        }
        await presentation.prepare(
          [...states]
            .filter(([, state]) => state.prepared)
            .map(([uri, state]) => ({
              uri,
              ...(sidebar.enabled()
                ? { autoHideSidebar: true, restoreSidebar: !!state.restoreSidebar }
                : {}),
              keys: [
                ...(state.prepared.layout ? [state.prepared.layout.key] : []),
                ...[...state.prepared.groups.keys()].map((type) => type.key),
              ],
            })),
        );
        clearAnnotations?.();
        const context =
          enabled === presentationEnabled
            ? undefined
            : vscode.commands
                .executeCommand('setContext', 'gitTools.blameActive', enabled)
                .then(() => {
                  presentationEnabled = enabled;
                });

        for (const editor of vscode.window.visibleTextEditors) {
          const state = retainedState(editor.document);

          if (!state?.lines) {
            continue;
          }
          if (
            states.has(key(editor.document)) &&
            !isDiffEditor(editor) &&
            (enabled || presentation.isPerEditor())
          ) {
            paint(editor, state);
          } else {
            clearPaint(editor, state);
          }
        }

        await Promise.all([presentation.setEnabled(enabled), context]);
      } finally {
        await release();
      }
    });

    presentationPending = operation.catch(() => {});

    return operation;
  }

  const blockNavigation = require('../history/block-navigation').create(vscode, history, {
    stateFor: (document) => states.get(key(document)),
    refresh,
    paint,
    operations,
  });

  const revisionDiff = require('./revision-diff').create(vscode, context, {
    stateFor: (document) => states.get(key(document)),
    refresh,
    revisionPair,
  });

  const retainedState = (document) => states.get(key(document)) || cache.get(key(document));

  function syncDiffs() {
    const tabs = visibleTabs();
    revisionDiff.syncTabs(tabs);
    for (const tab of tabs) {
      const input = tab?.input;
      if (!(input instanceof vscode.TabInputTextDiff) || revisionDiff.owns(tab)) continue;
      for (const uri of [input.original, input.modified]) {
        const working = workingUri(uri) || revisionDiff.workingUri(uri);
        const state = working && states.get(working.toString());
        if (state) void clear(state.document);
      }
    }
  }

  function editorsChanged() {
    syncDiffs();
    void syncPresentation();
    schedulePreload();
  }

  function disposeState(state) {
    state.lookup?.abort();
    clearTimeout(state.timer);
    annotations.disposeState(state);
  }

  function retain(document, state) {
    cache.delete(key(document));
    cache.set(key(document), state);

    while (cache.size > 8) {
      const oldest = cache.keys().next().value;

      disposeState(cache.get(oldest));
      cache.delete(oldest);
      annotations.close(oldest);
    }
  }

  function clear(document) {
    const state = states.get(key(document));

    if (!state) {
      return;
    }
    state.lookup?.abort();
    operations.cancel(document.uri.fsPath);
    state.generation = (state.generation || 0) + 1;
    state.request = (state.request || 0) + 1;
    blockNavigation.flushEdits(document);
    clearTimeout(state.timer);
    state.timer = undefined;
    states.delete(key(document));
    revisionDiff.forget(document);
    retain(document, state);

    return syncPresentation(() => {
      for (const editor of vscode.window.visibleTextEditors) {
        if (key(editor.document) === key(document)) {
          clearPaint(editor, state);
        }
      }
    });
  }

  async function refresh(document) {
    const state = retainedState(document);

    if (!state || disposed || state.navigating) {
      return;
    }
    const version = document.version;

    if (state.pending?.version === version && state.pending.generation === state.generation) {
      return state.pending.promise;
    }
    state.lookup?.abort();
    const lookup = state.lookup = createController();
    const request = (state.request = (state.request || 0) + 1);
    const pending = { version, generation: state.generation };

    pending.promise = withGitContext({ signal: lookup.signal }, async () => {
      try {
        const data = await blame(document.uri.fsPath, document.getText());

        if (
          disposed ||
          retainedState(document) !== state ||
          document.version !== version ||
          state.request !== request
        ) {
          return;
        }
        let forest;
        const reconciling = state.reconciling = history.reconcile(document, data);

        try {
          forest = await reconciling;
        } finally {
          if (state.reconciling === reconciling) {
            state.reconciling = undefined;
          }
        }

        if (
          disposed ||
          retainedState(document) !== state ||
          document.version !== version ||
          state.request !== request
        ) {
          return;
        }
        if (forest) {
          data.lines = forest.attribution();
        }
        state.forest = forest;
        Object.assign(state, data, { version });
        const editor = vscode.window.visibleTextEditors.find(
          (editor) => key(editor.document) === key(document),
        );

        if (editor) {
          paint(editor, state, false);
        }
        if (states.get(key(document)) === state) {
          await syncPresentation();
        }
      } catch (error) {
        if (['HISTORY_CHANGED', 'GIT_CANCELLED'].includes(error.code)) {
          return;
        }
        if (
          !disposed &&
          retainedState(document) === state &&
          state.request === request &&
          document.version === version
        ) {
          const enabled = states.get(key(document)) === state;

          if (enabled) {
            await clear(document);
          }
          cache.delete(key(document));
          disposeState(state);
          if (enabled) {
            report(vscode, error, 'Cannot show blame');
          }
        }
      } finally {
        if (state.pending === pending) {
          state.pending = undefined;
        }
      }
    });
    state.pending = pending;

    return pending.promise;
  }

  function schedulePreload() {
    clearTimeout(preloadTimer);
    const editor = vscode.window.activeTextEditor;

    if (disposed || !editor || editor.document.uri.scheme !== 'file' || isDiffEditor(editor)) {
      return;
    }
    // Wait for tab switching to settle before doing background Git and SVG work.
    preloadTimer = setTimeout(() => {
      if (disposed || vscode.window.activeTextEditor !== editor) {
        return;
      }
      if (mode === 'gutter' && sidebar.enabled()) {
        void snapshots.prepare();
      }
      const document = editor.document;
      let state = retainedState(document);

      if (!state) {
        state = {};
        retain(document, state);
      }
      if (state.timer) {
        return;
      }
      if (state.version !== document.version) {
        void refresh(document);
      } else {
        paint(editor, state, false);
      }
    }, 150);
  }

  context.subscriptions.push(
    {
      dispose() {
        disposed = true;
        clearTimeout(preloadTimer);

        for (const state of [...states.values(), ...cache.values()]) {
          disposeState(state);
        }

        void presentationPending
          .then(() => presentation.setEnabled(false))
          .finally(async () => {
            await snapshots.dispose();
            annotations.dispose();
          });
        void vscode.commands.executeCommand('setContext', 'gitTools.blameActive', false);
      },
    },
    vscode.commands.registerCommand('gitTools.toggleBlame', () => queueToggle(false)),
    vscode.commands.registerCommand('gitTools.toggleBlameWithSidebar', () => queueToggle(true)),
    vscode.commands.registerCommand('gitTools.previousBlameRevision', () =>
      blockNavigation.step(-1),
    ),
    vscode.commands.registerCommand('gitTools.nextBlameRevision', () => blockNavigation.step(1)),
    vscode.window.onDidChangeActiveTextEditor(() => {
      const active = vscode.window.activeTextEditor?.document;
      for (const [uri, state] of [...states, ...cache]) {
        if (!active || uri !== key(active)) state.lookup?.abort();
      }
      editorsChanged();
    }),
    vscode.window.tabGroups.onDidChangeTabs(editorsChanged),
    vscode.window.tabGroups.onDidChangeTabGroups(editorsChanged),
    vscode.window.onDidChangeActiveColorTheme(() => {
      if (activeState()) {
        for (const editor of vscode.window.visibleTextEditors) {
          const state = states.get(key(editor.document));

          if (state?.lines) {
            paint(editor, state);
          }
        }
      }
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      // Saving changes dirty state without changing attribution. Keep the current
      // decorations while actual edits are attributed in the background as well.
      if (event.contentChanges?.length === 0) return;
      const state = retainedState(event.document);

      if (!state) {
        return;
      }
      if (state.applying) {
        return;
      }
      state.lookup?.abort();
      state.prepared = undefined;
      clearTimeout(state.timer);
      if (
        states.has(key(event.document)) ||
        vscode.window.activeTextEditor?.document === event.document
      ) {
        state.timer = setTimeout(() => {
          state.timer = undefined;
          void refresh(event.document);
        }, 150);
      }
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      blockNavigation.flushEdits(document);
      if (vscode.window.activeTextEditor?.document === document) {
        clearTimeout(preloadTimer);
      }
      const retained = retainedState(document);

      if (retained) {
        retained.prepared = undefined;
      }
      annotations.close(key(document));
      revisionDiff.close(document);
      if (!revisionDiff.retains(document)) {
        clear(document);
      }
      const cached = cache.get(key(document));

      if (cached) {
        disposeState(cached);
      }
      cache.delete(key(document));
    }),
    vscode.window.onDidChangeVisibleTextEditors((editors) => {
      editorsChanged();
      editors.forEach((editor) => {
        const state = states.get(key(editor.document));

        if (state && state.version !== editor.document.version) {
          void refresh(editor.document);
        }
      });
    }),
  );

  const configurationChanged = vscode.workspace.onDidChangeConfiguration?.((event) => {
    if (event.affectsConfiguration('gitTools') || event.affectsConfiguration('editor')) {
      void syncPresentation();
      schedulePreload();
    }
  });
  if (configurationChanged) context.subscriptions.push(configurationChanged);

  async function queueToggle(sidebarVisible) {
    const editor = vscode.window.activeTextEditor;

    if (!editor || editor.document.uri.scheme !== 'file' || isDiffEditor(editor)) return;
    clearTimeout(preloadTimer);
    if (states.has(key(editor.document))) return clear(editor.document);
    const state = cache.get(key(editor.document)) || {};

    state.document = editor.document;
    state.restoreSidebar = sidebarVisible;
    cache.delete(key(editor.document));
    states.set(key(editor.document), state);
    clearTimeout(state.timer);
    state.timer = undefined;
    if (!state.lines || state.version !== editor.document.version) {
      await refresh(editor.document);
    } else {
      await syncPresentation();
    }
  }
  // Invalidate cached attribution when repository history changes, without rerunning
  // Git merely because an editor becomes visible or its sidebar layout changes.
  require('../history/repository').watchHeads(vscode, context, (root) => {
    const reconciliations = [...states.values(), ...cache.values()]
      .filter((state) => !root || state.root === root)
      .map((state) => state.reconciling);
    const reset = blockNavigation.reset(root, reconciliations);

    for (const state of [...states.values(), ...cache.values()]) {
      if (root && state.root !== root) {
        continue;
      }
      state.version = -1;
      state.generation = (state.generation || 0) + 1;
      state.request = (state.request || 0) + 1;
      state.lookup?.abort();
      state.forest = undefined;
      state.prepared = undefined;
    }

    return reset.then(() => {
      schedulePreload();
      const editor = vscode.window.activeTextEditor;

      if (editor && activeState()) {
        void refresh(editor.document);
      }
    });
  });

  schedulePreload();

  return {
    dispose: async () => {
      await presentationPending;
      await presentation.setEnabled(false);
      await snapshots.dispose();
    },
    settled: ({ navigation = true } = {}) =>
      Promise.all([
        presentationPending,
        presentation.settled(),
        navigation ? blockNavigation.settled() : undefined,
        sidebar.settled(),
      ]),
    toggleDiff: (editor) => {
      syncDiffs();
      return revisionDiff.toggle(editor);
    },
    workingUri: (uri) => revisionDiff.workingUri(uri),
  };
};
