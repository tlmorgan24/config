// Installed once in the workbench renderer. Keep this function self-contained.
function installEditorGutters(key, service, environment = globalThis) {
  if (environment[key]) return;
  let documents = new Map();
  const editors = new Map();
  const cached = new Map();
  let replaying = false;
  const uri = (editor) => editor.getModel()?.uri.toString();

  function attach(editor) {
    if (editors.has(editor)) return;
    const original = {
      updateOptions: editor.updateOptions,
      setDecorationsByType: editor.setDecorationsByType,
      setDecorationsByTypeFast: editor.setDecorationsByTypeFast,
    };
    const state = { original, width: editor.getRawOptions().lineDecorationsWidth };
    editors.set(editor, state);
    editor.updateOptions = function (options = {}) {
      if (Object.hasOwn(options, 'lineDecorationsWidth')) {
        state.width = options.lineDecorationsWidth;
      }
      const blame = documents.get(uri(editor));
      return original.updateOptions.call(
        this,
        blame ? { ...options, lineDecorationsWidth: blame.width } : options,
      );
    };
    for (const name of ['setDecorationsByType', 'setDecorationsByTypeFast']) {
      editor[name] = function (...args) {
        const document = uri(editor);
        const type = args[name === 'setDecorationsByType' ? 1 : 0];
        // MainThreadTextEditors prefixes extension keys with its host instance ID.
        const decorationKey = documents.get(document)?.keys.find(
          (key) => type === key || type.endsWith('-' + key),
        );
        if (!replaying && decorationKey) {
          let entries = cached.get(document);
          if (!entries) {
            entries = new Map();
            cached.set(document, entries);
          }
          entries.set(decorationKey, { name, args });
        }
        return original[name].apply(this, args);
      };
    }
    state.model = editor.onDidChangeModel(() => apply(editor));
    apply(editor);
  }

  function apply(editor) {
    const state = editors.get(editor);
    const document = uri(editor);
    const blame = documents.get(document);
    state.original.updateOptions.call(editor, {
      lineDecorationsWidth: blame ? blame.width : state.width,
    });
    if (!blame) return;
    replaying = true;
    try {
      for (const type of blame.keys) {
        const entry = cached.get(document)?.get(type);
        if (entry) state.original[entry.name].apply(editor, entry.args);
      }
    } finally {
      replaying = false;
    }
  }

  const added = service.onCodeEditorAdd(attach);
  const removed = service.onCodeEditorRemove((editor) => {
    editors.get(editor)?.model.dispose();
    editors.delete(editor);
  });
  service.listCodeEditors().forEach(attach);
  environment[key] = {
    setDocuments(entries) {
      documents = new Map(entries.map((entry) => [entry.uri, entry]));
      for (const [document, decorations] of cached) {
        const blame = documents.get(document);
        if (!blame) {
          cached.delete(document);
        } else {
          for (const type of decorations.keys()) {
            if (!blame.keys.includes(type)) decorations.delete(type);
          }
        }
      }
      editors.forEach((_, editor) => apply(editor));
    },
    dispose() {
      added.dispose();
      removed.dispose();
      documents.clear();
      for (const [editor, state] of editors) {
        state.model.dispose();
        Object.assign(editor, state.original);
        editor.updateOptions({ lineDecorationsWidth: state.width });
      }
      editors.clear();
      cached.clear();
      delete environment[key];
    },
  };
}

module.exports = installEditorGutters;
