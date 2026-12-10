const vscode = require('vscode');

let services;

exports.activate = (context) => {
  const sidebar = require('./layout/sidebar').create(vscode);
  const snapshots = require('./layout/renderer').create(vscode, context);
  const operations = require('./history/operations').create(vscode, context);
  const blame = require('./blame/controller').register(context, sidebar, snapshots, operations);
  const diff = require('./diff/controller').register(context, sidebar, snapshots, blame);

  require('./diff/staging').register(context);
  require('./diff/hunk').register(context);
  require('./history/file-history').register(vscode, context, operations);
  require('./navigation/changed-files').register(vscode, context);

  services = { blame, sidebar };

  return { settled: () => Promise.all([diff.settled(), blame.settled()]) };
};

exports.deactivate = async () => {
  if (!services) {
    return;
  }
  await services.blame.dispose();
  await services.sidebar.dispose();
  services = undefined;
};
