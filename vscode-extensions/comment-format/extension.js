const vscode = require("vscode");
const { execFile } = require("child_process");
const os = require("os");
const path = require("path");
const { LiveReflow } = require("./live/live");
const { LiveFormatter } = require("./live/live-formatter");
const { CommentEngine } = require("./engine");
const { configFile, loadConfig } = require("./config");
const actions = require("./actions/actions");
const clipboard = require("./clipboard");
const paragraph = require("./paragraph");

function runFormatter(document, language, options) {
  const formatter = path.join(os.homedir(), ".local", "bin", language.documentCommand);
  const tabSize = options?.tabSize
    ?? vscode.workspace.getConfiguration("editor", document).get("tabSize");
  return new Promise((resolve, reject) => {
    const command = execFile(formatter, language.args || [], {
      maxBuffer: 10 * 1024 * 1024,
      env: {
        ...process.env,
        COMMENT_FORMAT_CONFIG: configFile(),
        COMMENT_FORMAT_CONFIG_SNAPSHOT:
          JSON.stringify({ languages: { [document.languageId]: language } }),
        COMMENT_FORMAT_LANGUAGE: document.languageId,
        COMMENT_FORMAT_TAB_WIDTH: String(tabSize),
      },
    }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr || error.message));
      } else {
        resolve(stdout);
      }
    });
    // A formatter that exits before consuming stdin reports its useful error via execFile's
    // callback; don't let a subsequent EPIPE crash the extension host.
    command.stdin.on("error", () => {});
    command.stdin.end(document.getText());
  });
}

function editsFor(document, formatted) {
  if (formatted === document.getText()) {
    return [];
  }
  return [vscode.TextEdit.replace(
    new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)),
    formatted,
  )];
}

function activate(context) {
  const output = vscode.window.createOutputChannel("Comment Format");
  const formatter = new LiveFormatter(
    path.join(os.homedir(), ".local", "bin", "live-comment-format"));
  let languages = Object.freeze({});
  let revision = 0;
  const languageFor = (document) => Object.hasOwn(languages, document.languageId)
    ? languages[document.languageId] : undefined;
  const enabled = (document, feature) => Boolean(languageFor(document)) &&
    vscode.workspace.getConfiguration("commentFormat", document).get(feature, false);
  const engine = new CommentEngine(formatter, languageFor);
  const live = new LiveReflow((document, request) => engine.run(document, request), () => languages,
    (error) => output.appendLine(`Live reflow: ${error.message}`));
  actions.configure({
    enabled,
    analyze: (document, options, lines) => engine.analyze(document, options, lines)
      .catch((error) => {
        output.appendLine(`Comment actions: ${error.message}`);
        return null;
      }),
    protectEnter: (document, change) => live.protectEnter(document, change),
  });
  actions.activate(context);
  paragraph.activate(context, (document, options) => engine.analyze(document, options)
    .catch((error) => {
      output.appendLine(`Paragraph navigation: ${error.message}`);
      return null;
    }));
  clipboard.activate(context, {
    engine, languageFor,
    reportError: (error) => output.appendLine(`Clipboard: ${error.message}`),
  });
  let previousEditor = vscode.window.activeTextEditor;
  context.subscriptions.push(
    output, formatter, engine, live,
    vscode.workspace.onDidChangeTextDocument((event) => live.changed(event)),
    vscode.workspace.onDidCloseTextDocument((document) => {
      live.close(document);
      engine.close(document);
    }),
    vscode.window.onDidChangeTextEditorSelection((event) => live.selected(event)),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (previousEditor && previousEditor !== editor) live.leave(previousEditor);
      previousEditor = editor;
      updateActionsContext();
    }),
    vscode.workspace.onDidChangeConfiguration(() => {
      revision++;
      for (const document of live.states.keys()) live.reset(document);
      engine.reset();
      updateActionsContext();
    }),
    vscode.workspace.onDidOpenTextDocument(() => updateActionsContext()),
  );
  let providers = [];
  let lastActionsContext;
  function updateActionsContext() {
    const document = vscode.window.activeTextEditor?.document;
    const value = Boolean(document && enabled(document, "actions"));
    if (value === lastActionsContext) return;
    lastActionsContext = value;
    return vscode.commands.executeCommand("setContext", "commentFormat.actionsEnabled", value);
  }
  let reload = 0;
  const configKey = {};
  const registerProviders = async () => {
    const generation = ++reload;
    try {
      const available = await formatter.run(configKey, { operation: "capabilities" });
      if (generation !== reload || !available) return;
      if (available.error) throw new Error(available.error);
      const next = loadConfig(available.scanners);
      const replacements = Object.keys(next).map((languageId) =>
        vscode.languages.registerDocumentFormattingEditProvider(languageId, {
          provideDocumentFormattingEdits(document, options, token) {
            if (token.isCancellationRequested) {
              return [];
            }
            const language = languageFor(document);
            if (!language) {
              return [];
            }
            live.reset(document);
            const version = document.version;
            const startedAt = revision;
            return runFormatter(document, language, options).then((formatted) =>
              token.isCancellationRequested || document.version !== version
                || revision !== startedAt
                ? [] : editsFor(document, formatted));
          },
        }));
      providers.forEach((provider) => provider.dispose());
      providers = replacements;
      languages = next;
      revision++;
      for (const document of live.states.keys()) live.reset(document);
      engine.reset();
      updateActionsContext();
    } catch (error) {
      vscode.window.showErrorMessage(`Comment Format: ${error.message}`);
    }
  };
  registerProviders();
  updateActionsContext();
  // Adding a language only requires a config entry, even in an open window.
  const watcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(path.dirname(configFile()), path.basename(configFile())));
  context.subscriptions.push(
    watcher,
    watcher.onDidChange(registerProviders),
    watcher.onDidCreate(registerProviders),
    watcher.onDidDelete(registerProviders),
    { dispose: () => {
      reload++;
      providers.forEach((provider) => provider.dispose());
      languages = Object.freeze({});
      updateActionsContext();
    } },
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
