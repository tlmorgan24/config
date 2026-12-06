const { withGitContext, cancelled } = require('../git/commands');

exports.createController = () => new AbortController();

exports.report = (vscode, error, prefix = 'Git Tools') => {
  if (error.code === 'GIT_TIMEOUT' || error.code === 'CONTENTS_UNCERTAIN') {
    void vscode.window.showErrorMessage(`${prefix}: ${error.message}`);
  } else if (!['GIT_CANCELLED', 'HISTORY_CHANGED'].includes(error.code)) {
    console.error(prefix, error);
  }
};

exports.create = (vscode, context) => {
  const queues = new Map();
  const jobs = new Set();
  const cancel = (file) => {
    for (const job of jobs) {
      if (job.file === file && job.document && !job.writing) job.controller.abort();
    }
  };
  const active = vscode.window.onDidChangeActiveTextEditor?.(() => {
    for (const job of jobs) {
      if (job.document && job.document !== vscode.window.activeTextEditor?.document) cancel(job.file);
    }
  });
  const changed = vscode.workspace.onDidChangeTextDocument?.((event) => {
    if (event.contentChanges.length) cancel(event.document.uri.fsPath);
  });

  context.subscriptions.push(...[active, changed].filter(Boolean), {
    dispose: () => { for (const job of jobs) { if (!job.writing) job.controller.abort(); } },
  });

  return {
    cancel,
    run(file, action, document) {
      const controller = new AbortController();
      const job = {
        file, document, controller, writing: false, wrote: false,
        check() { if (controller.signal.aborted) throw cancelled(); },
        beginWrite() { this.check(); this.writing = true; this.wrote = true; },
        endWrite() { this.writing = false; },
      };
      jobs.add(job);
      const operation = (queues.get(file) || Promise.resolve()).then(() => {
        job.check();
        return withGitContext({ signal: controller.signal }, () => action(job));
      });
      const settled = operation.catch(() => {}).finally(() => {
        jobs.delete(job);
        if (queues.get(file) === settled) queues.delete(file);
      });

      queues.set(file, settled);
      return operation;
    },
    settled: (file) => file ? queues.get(file) || Promise.resolve() : Promise.all([...queues.values()]),
  };
};
