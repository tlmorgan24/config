// Evaluated in an isolated renderer world through the local debugging connection.
// This function must remain self-contained: it also runs outside Node.js.
function installSnapshot(nonce, environment = globalThis) {
  const key = `gitToolsSnapshot_${nonce}`;

  if (environment[key]) {
    return;
  }
  const { document } = environment;
  let active;
  let serial = 0;
  const frame = () => new Promise((resolve) => environment.requestAnimationFrame(resolve));
  const geometry = () =>
    JSON.stringify(
      [
        ...document.querySelectorAll(
          '.part.editor .monaco-editor, .part.editor .margin, .part.editor .monaco-scrollable-element, ' +
            '.part.editor .minimap, .part.editor .minimap canvas, .part.panel, .part.panel .xterm-screen, .part.panel .xterm-screen canvas',
        ),
      ]
        .filter((node) => node.getClientRects().length)
        .map((node) => {
          const rect = node.getBoundingClientRect();

          return [rect.left, rect.top, rect.width, rect.height, node.width, node.height];
        }),
    );

  async function settle(session) {
    let previous = geometry();
    let frames = 0;
    const deadline = environment.performance.now() + 1200;

    while (active === session) {
      await frame();
      const now = environment.performance.now();
      const current = geometry();

      if (current !== previous) {
        previous = current;
        frames = 0;
      } else {
        frames++;
      }
      // Two matching frames let pending layout and canvas work paint without
      // imposing a fixed delay on every toggle, including high-refresh displays.
      if (frames >= 2 || now >= deadline) {
        return;
      }
    }
  }

  function cleanup(session) {
    if (active !== session) {
      return session.cleanup;
    }
    active = undefined;
    environment.clearTimeout(session.timer);
    // The resize indicator belongs to the hidden intermediate layout.
    for (const badge of document.querySelectorAll('.terminal-resize-overlay.visible')) {
      badge.classList.remove('visible');
    }

    session.transition.skipTransition();
    session.cleanup = session.transition.finished
      .catch(() => {})
      .finally(() => {
        session.style.remove();
        if (
          document.documentElement.getAttribute('data-git-tools-snapshot') === String(session.token)
        ) {
          document.documentElement.removeAttribute('data-git-tools-snapshot');
        }
      });

    return session.cleanup;
  }

  async function begin() {
    if (active) {
      await cleanup(active);
    }
    const style = document.createElement('style');

    style.textContent = [
      '::view-transition-group(root) { animation-duration: 86400s !important; animation-play-state: paused !important; }',
      '::view-transition-old(root) { animation: none !important; opacity: 1 !important; mix-blend-mode: normal !important; }',
      '::view-transition-new(root) { animation: none !important; opacity: 0 !important; }',
      '.terminal-resize-overlay { opacity: 0 !important; transition: none !important; }',
    ].join('\n');
    document.head.append(style);
    const session = { token: ++serial, style };

    try {
      session.transition = document.startViewTransition(() => {});
      active = session;
      // A stopped extension host must never leave the workbench covered.
      session.timer = environment.setTimeout(() => cleanup(session), 8000);
      await session.transition.ready;
      if (active !== session) {
        throw new Error('The layout snapshot expired before capture completed');
      }
      document.documentElement.setAttribute('data-git-tools-snapshot', String(session.token));

      return session.token;
    } catch (error) {
      if (active === session) {
        await cleanup(session);
      } else {
        session.transition?.skipTransition();
        style.remove();
      }
      throw error;
    }
  }

  async function end(token) {
    const session = active;

    if (!session || session.token !== token) {
      return false;
    }
    await Promise.race([settle(session), session.transition.finished]);
    if (active !== session) {
      return false;
    }
    await cleanup(session);

    return true;
  }

  environment[key] = {
    begin,
    end,
    async dispose() {
      if (active) {
        await cleanup(active);
      }
      delete environment[key];
    },
  };
}

module.exports = installSnapshot;
