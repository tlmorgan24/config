exports.create = (mode, vscode, context, sidebar, activeState, snapshots) => {
  if (mode === 'gutter') {
    return require('./gutter').create(vscode, context, sidebar, activeState, snapshots);
  }
  let active = false;
  return {
    prepare: async () => {},
    isPerEditor: () => true,
    isActive: () => active,
    async setEnabled(enabled) {
      await (enabled
        ? sidebar.acquire('blame', !!activeState()?.restoreSidebar)
        : sidebar.release('blame'));
      active = enabled;
    },
    settled: async () => {},
  };
};
