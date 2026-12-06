// These probes run in the VS Code renderer and must remain self-contained.
function measureLayout() {
  const editor = [...document.querySelectorAll('.monaco-editor')].find((editor) =>
    editor.querySelector('.line-numbers'),
  );

  if (!editor) {
    return null;
  }
  const bounds = (line) => ({
    left: line.getBoundingClientRect().left,
    right: line.getBoundingClientRect().right,
  });
  const sidebar = document.querySelector('.part.sidebar');

  return {
    sidebarVisible:
      !!sidebar &&
      sidebar.getBoundingClientRect().width > 0 &&
      getComputedStyle(sidebar).display !== 'none',
    background: getComputedStyle(editor.querySelector('.margin'), '::before').backgroundImage,
    stickyBackground: editor.querySelector('.sticky-line-number')
      ? getComputedStyle(editor.querySelector('.sticky-line-number')).backgroundImage
      : '',
    sticky: [...editor.querySelectorAll('.sticky-line-number-inner')]
      .filter((line) => line.textContent.trim())
      .map(bounds),
    controls: [...editor.querySelectorAll('.cldr')].map((line) => ({
      ...bounds(line),
      classes: line.className,
    })),
    marginLeft: editor.getBoundingClientRect().left,
    code: [...editor.querySelectorAll('.view-line')].slice(0, 3).map(bounds),
    numbers: [...editor.querySelectorAll('.line-numbers')].slice(0, 2).map(bounds),
    icons: [...editor.querySelectorAll('.cgmr')]
      .filter((line) => getComputedStyle(line).backgroundImage !== 'none')
      .map(bounds),
  };
}

function startBlameRecording() {
  window.blameFrames = [];
  window.blameRecording = true;
  const sample = () => {
    if (!window.blameRecording) {
      return;
    }
    const editor = [...document.querySelectorAll('.monaco-editor')].find((editor) =>
      editor.querySelector('.line-numbers'),
    );
    const left = (selector) => {
      const node = editor?.querySelector(selector);

      return node ? Math.round(node.getBoundingClientRect().left * 100) / 100 : null;
    };
    const box = (node) => {
      if (!node) {
        return null;
      }
      const rect = node.getBoundingClientRect();

      return Object.fromEntries(
        ['left', 'top', 'width', 'height'].map((key) => [key, Math.round(rect[key] * 100) / 100]),
      );
    };
    const canvases = (selector) =>
      [...document.querySelectorAll(selector)].map((canvas) => ({
        ...box(canvas),
        pixelsWide: canvas.width,
        pixelsHigh: canvas.height,
      }));

    window.blameFrames.push({
      snapshot: document.documentElement.hasAttribute('data-git-tools-snapshot'),
      resizeBadge: !!document.querySelector('.terminal-resize-overlay.visible'),
      part: box(document.querySelector('.part.editor')),
      editor: box(editor),
      guard: box(editor?.querySelector(':scope > .overflow-guard')),
      scrollable: box(
        editor?.querySelector(':scope > .overflow-guard > .monaco-scrollable-element'),
      ),
      pixelRatio: devicePixelRatio,
      minimap: box(editor?.querySelector('.minimap')),
      terminal: box(document.querySelector('.part.panel')),
      terminalScreen: box(document.querySelector('.part.panel .xterm-screen')),
      minimapCanvases: canvases('.part.editor .minimap canvas'),
      terminalCanvases: canvases('.part.panel .xterm-screen canvas'),
      code: left('.view-line'),
      numbers: left('.line-numbers'),
      control: left('.cldr.codicon-folding-expanded'),
      marginWidth: editor?.querySelector('.margin').getBoundingClientRect().width,
      icons: [...editor.querySelectorAll('.cgmr')].filter(
        (icon) => getComputedStyle(icon).visibility === 'visible',
      ).length,
    });
    // Read after painting; reads inside rAF can observe unfinished container layout.
    requestAnimationFrame(() => setTimeout(sample, 0));
  };

  sample();
}

function measureWrappedBars() {
  const editor = [...document.querySelectorAll('.monaco-editor')].find((editor) =>
    editor.querySelector('.line-numbers'),
  );
  const number = (n) =>
    [...editor.querySelectorAll('.line-numbers')].find(
      (node) => node.textContent.trim() === String(n),
    );
  const second = number(2);
  const third = number(3);
  const height = second.getBoundingClientRect().height;
  const icons = [...editor.querySelectorAll('.cgmr')].map((node) => ({
    top: node.getBoundingClientRect().top,
    svg: decodeURIComponent(
      getComputedStyle(node).backgroundImage.replace(/%(?![0-9a-f]{2})/gi, '%25'),
    ),
  }));
  const rows = [];

  for (
    let top = second.getBoundingClientRect().top;
    top < third.getBoundingClientRect().top - 1;
    top += height
  ) {
    rows.push(icons.filter((icon) => Math.abs(icon.top - top) < 1).map((icon) => icon.svg));
  }

  return {
    rows,
    uncommitted: icons
      .filter((icon) => Math.abs(icon.top - third.getBoundingClientRect().top) < 1)
      .map((icon) => icon.svg),
  };
}

function observeDiffSnapshots() {
  window.diffSnapshots = [];
  window.diffSnapshotObserver = new MutationObserver(() => {
    window.diffSnapshots.push({
      held: document.documentElement.hasAttribute('data-git-tools-snapshot'),
      time: performance.now(),
    });
  });
  window.diffSnapshotObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-git-tools-snapshot'],
  });
}

function keyboardDebug() {
  return {
    focus: document.activeElement?.outerHTML,
    hasFocus: document.hasFocus(),
    classes: document.querySelector('.monaco-workbench')?.className,
    snapshots: document.documentElement.getAttribute('data-git-tools-snapshot'),
    titles: [...document.querySelectorAll('.tab.active')].map((t) => t.textContent),
    animations: document
      .getAnimations()
      .map((a) => ({ state: a.playState, pseudo: a.effect?.pseudoElement })),
  };
}

module.exports = {
  measureLayout,
  startBlameRecording,
  measureWrappedBars,
  observeDiffSnapshots,
  keyboardDebug,
};
