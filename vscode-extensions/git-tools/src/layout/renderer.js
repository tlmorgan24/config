const { resolve } = require('./mode');

// Inline presentation must not even load the debugging implementation.
exports.create = (vscode, context, factory = () => require('./snapshot').create(vscode, context)) => {
  let snapshots;
  const current = () => resolve(vscode) === 'gutter' ? (snapshots ||= factory()) : undefined;
  return {
    prepare: async () => current()?.prepare(),
    freeze: async () => current()?.freeze() || (async () => {}),
    setBlameDocuments: async (documents) => current()?.setBlameDocuments(documents) || false,
    async dispose() {
      const previous = snapshots;
      snapshots = undefined;
      await previous?.dispose();
    },
  };
};
