const test = require('node:test');
const assert = require('node:assert/strict');
const { create, report } = require('../../../src/history/operations');

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

function harness(t) {
  const events = {};
  const messages = [];
  const context = { subscriptions: [] };
  const vscode = {
    window: {
      onDidChangeActiveTextEditor: (callback) => { events.active = callback; return { dispose() {} }; },
      showErrorMessage: (message) => { messages.push(message); return new Promise(() => {}); },
    },
    workspace: {
      onDidChangeTextDocument: (callback) => { events.change = callback; return { dispose() {} }; },
    },
  };
  const operations = create(vscode, context);
  t.after(() => context.subscriptions.forEach((value) => value.dispose()));
  return { operations, vscode, events, messages };
}

test('files run independently while both navigation modes share the same file queue', async (t) => {
  const h = harness(t);
  const waiting = deferred();
  const started = deferred();
  const order = [];
  const a = h.operations.run('/a', async () => {
    order.push('a'); started.resolve(); await waiting.promise; order.push('a done');
  });
  const next = h.operations.run('/a', () => order.push('a next'));

  await started.promise;
  await h.operations.run('/b', () => order.push('b'));
  assert.deepEqual(order, ['a', 'b']);
  waiting.resolve();
  await Promise.all([a, next]);
  assert.deepEqual(order, ['a', 'b', 'a done', 'a next']);
});

test('a tab switch cancels a lookup and queued presses without cancelling an active write', async (t) => {
  const h = harness(t);
  const document = { uri: { fsPath: '/a' } };
  const started = deferred();
  const waiting = deferred();
  const a = h.operations.run('/a', async (job) => {
    started.resolve(); await waiting.promise; job.check();
  }, document);
  const later = h.operations.run('/a', () => assert.fail('Cancelled presses must not run'), document);
  const assertions = [assert.rejects(a, { code: 'GIT_CANCELLED' }), assert.rejects(later, { code: 'GIT_CANCELLED' })];

  await started.promise;
  h.events.active();
  waiting.resolve();
  await Promise.all(assertions);
  await h.operations.run('/a', (job) => {
    job.beginWrite(); h.events.active(); job.check();
    job.endWrite(); h.events.active();
    assert.throws(() => job.check(), { code: 'GIT_CANCELLED' });
  }, document);
});

test('timeout messages do not await dismissal and ordinary cancellation stays silent', async (t) => {
  const h = harness(t);
  report(h.vscode, { code: 'GIT_CANCELLED', message: 'Cancelled' });
  assert.deepEqual(h.messages, []);
  assert.equal(report(h.vscode, { code: 'GIT_TIMEOUT', message: 'Git timed out.' }), undefined);
  await h.operations.run('/a', () => {});
  assert.equal(h.messages.length, 1);
});
