const { spawn } = require('node:child_process');
const { AsyncLocalStorage } = require('node:async_hooks');

const context = new AsyncLocalStorage();
const cancelled = () => Object.assign(new Error('Git lookup cancelled'), { code: 'GIT_CANCELLED' });
const withGitContext = (options, action) => {
  const scope = { ...context.getStore(), ...options, children: new Set() };

  return context.run(scope, async () => {
    try {
      return await action();
    } finally {
      const children = [...scope.children];

      children.forEach((child) => child.cancel());
      await Promise.all(children.map((child) => child.finished));
    }
  });
};

function execute(args, options = {}) {
  const { signal, timeoutMs = 30000 } = { ...context.getStore(), ...options };

  if (signal?.aborted) {
    return Promise.reject(cancelled());
  }
  return new Promise((resolve, reject) => {
    const child = spawn(options.gitPath || 'git', args, {
      cwd: options.cwd, detached: process.platform !== 'win32', windowsHide: true,
    });
    const stdout = [];
    const stderr = [];
    let bytes = 0;
    let errors = 0;
    let failure;
    let force;
    const kill = (signal) => {
      try {
        if (process.platform !== 'win32') process.kill(-child.pid, signal);
        else spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true, stdio: 'ignore',
        }).on('error', () => child.kill(signal));
      } catch (error) {
        if (error.code !== 'ESRCH' && child.pid) console.error(error);
      }
    };
    const stop = (error) => {
      if (failure) return;
      failure = error;
      kill('SIGTERM');
      force = setTimeout(() => kill('SIGKILL'), 250);
    };
    const abort = () => stop(cancelled());
    let finished;
    const entry = { cancel: abort, finished: new Promise((resolve) => { finished = resolve; }) };
    const scope = context.getStore();

    scope?.children.add(entry);
    const timer = setTimeout(() => stop(Object.assign(
      new Error(`Git timed out after ${timeoutMs / 1000} seconds.`), { code: 'GIT_TIMEOUT' },
    )), timeoutMs);

    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > (options.maxBuffer || 32 * 1024 * 1024)) {
        stop(new Error('Git output exceeded the supported size.'));
      } else stdout.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      errors += chunk.length;
      if (errors < 1024 * 1024) stderr.push(chunk);
    });
    child.on('error', (error) => { failure ||= error; });
    child.stdin.on('error', () => {});
    child.on('close', (code) => {
      clearTimeout(timer);
      clearTimeout(force);
      if (failure && child.pid) kill('SIGKILL');
      signal?.removeEventListener('abort', abort);
      scope?.children.delete(entry);
      finished();
      if (failure) reject(failure);
      else if (code === 0 || (options.diff && code === 1)) resolve(Buffer.concat(stdout));
      else reject(Object.assign(new Error(Buffer.concat(stderr).toString('utf8').trim()), { code }));
    });
    child.stdin.end(options.input);
  });
}

const gitBytes = (root, args) => execute(['--literal-pathspecs', '-C', root, ...args]);
const git = async (cwd, args, input) =>
  (await execute(['-c', 'core.quotepath=false', ...args], { cwd, input })).toString('utf8');
const runGit = async (args, options = {}) => (await execute(args, options)).toString('utf8');

module.exports = { git, gitBytes, runGit, withGitContext, cancelled };
