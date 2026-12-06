const vscode = require('vscode');
const { blame, revisionPair } = require('../git/blame');
const { BlockHistoryStore } = require('../history/block-history-store');

exports.register = (
  context,
  sidebar = require('../layout/sidebar').create(vscode),
  snapshots = require('../layout/snapshot').create(vscode, context),
) => {
  const states = new Map();
  const history = new BlockHistoryStore(context.globalStorageUri?.fsPath);
  let presentationPending = Promise.resolve();
  let presentationEnabled;
  const cache = new Map();
  let togglePending = Promise.resolve();
  let preloadTimer;
  let disposed = false;
  const annotations = require('./annotations').create(vscode);
  const gutter = require('./gutter').create(vscode, context, sidebar, () => activeState());
  const paint = (...args) => annotations.paint(...args);
  const clearPaint = (...args) => annotations.clear(...args);
  const key = (document) => document.uri.toString();
  const activeState = () => {
    const editor = vscode.window.activeTextEditor;
    const state = editor && states.get(key(editor.document));

    return state?.lines ? state : undefined;
  };

  function syncPresentation(clearAnnotations) {
    const operation = presentationPending.then(async () => {
      if (disposed) {
        return;
      }
      // Re-evaluate after queued focus events have settled. A sidebar focus
      // change must not enqueue a stale request to disable the blame layout.
      const enabled = !!activeState();
      const release =
        sidebar.enabled() && enabled !== gutter.isActive() && !disposed
          ? await snapshots.freeze()
          : async () => {};

      try {
        if (disposed) {
          return;
        }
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
          const state = states.get(key(editor.document));

          if (!state?.lines) {
            continue;
          }
          if (enabled) {
            paint(editor, state);
          } else {
            clearPaint(editor, state);
          }
        }

        await Promise.all([gutter.setEnabled(enabled), context]);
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
  });

  const revisionDiff = require('./revision-diff').create(vscode, context, {
    stateFor: (document) => states.get(key(document)),
    refresh,
    revisionPair,
  });

  const retainedState = (document) => states.get(key(document)) || cache.get(key(document));

  function disposeState(state) {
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
    blockNavigation.flushEdits(document);
    clearTimeout(state.timer);
    state.timer = undefined;
    states.delete(key(document));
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

    if (!state || disposed || state.navigating || state.historyInterrupted) {
      return;
    }
    const version = document.version;

    if (state.pending?.version === version && state.pending.generation === state.generation) {
      return state.pending.promise;
    }
    const request = (state.request = (state.request || 0) + 1);
    const pending = { version, generation: state.generation };

    pending.promise = (async () => {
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
        const forest = await history.reconcile(document, data);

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
            vscode.window.showErrorMessage(`Cannot show blame: ${error.message}`);
          }
        }
      } finally {
        if (state.pending === pending) {
          state.pending = undefined;
        }
      }
    })();
    state.pending = pending;

    return pending.promise;
  }

  function schedulePreload() {
    clearTimeout(preloadTimer);
    const editor = vscode.window.activeTextEditor;

    if (disposed || !editor || editor.document.uri.scheme !== 'file') {
      return;
    }
    // Wait for tab switching to settle before doing background Git and SVG work.
    preloadTimer = setTimeout(() => {
      if (disposed || vscode.window.activeTextEditor !== editor) {
        return;
      }
      if (sidebar.enabled()) {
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
          .then(() => gutter.setEnabled(false))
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
      void syncPresentation();
      schedulePreload();
    }),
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
      const state = retainedState(event.document);

      if (!state) {
        return;
      }
      if (state.applying) {
        return;
      }
      state.prepared = undefined;
      if (states.has(key(event.document))) {
        vscode.window.visibleTextEditors
          .filter((e) => e.document === event.document)
          .forEach((e) => clearPaint(e, state));
      }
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
      void syncPresentation();
      editors.forEach((editor) => {
        const state = states.get(key(editor.document));

        if (state && state.version !== editor.document.version) {
          void refresh(editor.document);
        }
      });
    }),
  );

  function queueToggle(sidebarVisible) {
    const editor = vscode.window.activeTextEditor;
    const operation = togglePending.then(async () => {
      if (!editor || editor.document.uri.scheme !== 'file') {
        return;
      }
      clearTimeout(preloadTimer);
      if (states.has(key(editor.document))) {
        await clear(editor.document);
      } else {
        const previous = cache.get(key(editor.document));
        const state = previous || {};

        state.restoreSidebar = sidebarVisible;
        cache.delete(key(editor.document));
        states.set(key(editor.document), state);
        clearTimeout(state.timer);
        state.timer = undefined;

        try {
          // Keep the existing layout until annotations are ready to paint.
          if (!state.lines || state.version !== editor.document.version) {
            await refresh(editor.document);
          } else {
            await syncPresentation();
          }
        } catch (error) {
          await clear(editor.document);
          throw error;
        }
      }
    });

    togglePending = operation.catch(() => {});

    return operation;
  }
  // Invalidate cached attribution when repository history changes, without rerunning
  // Git merely because an editor becomes visible or its sidebar layout changes.
  const gitExtension = vscode.extensions?.getExtension('vscode.git');

  if (gitExtension) {
    void gitExtension
      .activate()
      .then((extension) => {
        const api = extension.getAPI(1);
        const watch = (repository) => {
          let head = repository.state.HEAD?.commit;

          context.subscriptions.push(
            repository.state.onDidChange(() => {
              const next = repository.state.HEAD?.commit;

              if (next === head) {
                return;
              }
              head = next;

              for (const state of [...states.values(), ...cache.values()]) {
                state.version = -1;
                state.generation = (state.generation || 0) + 1;
                state.request = (state.request || 0) + 1;
              }

              schedulePreload();
              const editor = vscode.window.activeTextEditor;

              if (editor && activeState()) {
                void refresh(editor.document);
              }
            }),
          );
        };

        api.repositories.forEach(watch);
        context.subscriptions.push(api.onDidOpenRepository(watch));
      })
      .catch(() => {});
  }

  schedulePreload();

  return {
    dispose: async () => {
      await presentationPending;
      await gutter.setEnabled(false);
      await snapshots.dispose();
    },
    settled: () =>
      Promise.all([
        presentationPending,
        gutter.settled(),
        blockNavigation.settled(),
        sidebar.settled(),
      ]),
    toggleDiff: (editor) => revisionDiff.toggle(editor),
  };
};
