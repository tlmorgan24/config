const test = require('node:test');
const assert = require('node:assert/strict');
const install = require('./snapshot-renderer');

function harness({ failure, suspended = false, deferredFinish = false, frameInterval = 17, beforeFrame } = {}) {
  const styles = new Set(), timers = new Map(), sessions = [], attributes = new Map(), events = [];
  let now = 0, frames = 0, left = 0;
  const node = { getClientRects: () => [{}], getBoundingClientRect: () => ({left, top: 0, width: 800, height: 600}) };
  const badge = { classList: { remove(name) { events.push(`badge:${name}`); } } };
  const environment = {
    document: {
      head: { append(style) { styles.add(style); } },
      documentElement: { setAttribute: (name, value) => attributes.set(name, value), getAttribute: name => attributes.get(name), removeAttribute: name => attributes.delete(name) },
      querySelectorAll: selector => selector.includes('terminal-resize-overlay.visible') ? [badge] : [node],
      createElement: () => ({ remove() { events.push('style:remove'); styles.delete(this); } }),
      startViewTransition() {
        let done;
        const session = { ready: failure ? Promise.reject(failure) : Promise.resolve(),
          finished: new Promise(resolve => { done = resolve; }), skipped: false,
          complete: () => done(),
          skipTransition() { this.skipped = true; events.push('snapshot:release'); if (!deferredFinish) done(); } };
        sessions.push(session);
        return session;
      },
    },
    performance: { now: () => now },
    requestAnimationFrame(callback) {
      if (suspended) return;
      setImmediate(() => { now += frameInterval; frames++; beforeFrame?.(frames); callback(); });
    },
    setTimeout(callback) { const token = {}; timers.set(token, callback); return token; },
    clearTimeout(token) { timers.delete(token); },
  };
  install('test', environment);
  return { api: environment.diffAtCursorSnapshot_test, styles, timers, sessions, attributes, events,
    frames: () => frames, move: value => { left = value; } };
}

test('the old frame is held until layout is quiet, then resize indicators are cleared before reveal', async () => {
  const h = harness(), token = await h.api.begin();
  assert.equal(h.sessions[0].skipped, false);
  assert.equal(h.attributes.get('data-diff-at-cursor-snapshot'), String(token));
  h.move(300);
  const ending = h.api.end(token);
  assert.equal(h.sessions[0].skipped, false);
  assert.equal(await ending, true);
  assert.equal(h.frames(), 2, 'two matching frames should reveal an already settled layout without a fixed wait');
  assert.ok(h.events.indexOf('badge:visible') < h.events.indexOf('snapshot:release'));
  assert.equal(h.styles.size, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(h.attributes.size, 0);
});

test('a late geometry change restarts the two-frame check', async () => {
  const h = harness({ beforeFrame: frame => { if (frame === 2) h.move(300); } });
  const token = await h.api.begin();
  await h.api.end(token);
  assert.equal(h.frames(), 4);
});

test('high-refresh displays do not wait for a wall-clock quiet period', async () => {
  const h = harness({ frameInterval: 8 });
  const token = await h.api.begin();
  await h.api.end(token);
  assert.equal(h.frames(), 2);
});

test('a stale release cannot uncover a newer snapshot', async () => {
  const h = harness(), first = await h.api.begin(), second = await h.api.begin();
  assert.equal(await h.api.end(first), false);
  assert.equal(h.sessions[0].skipped, true);
  assert.equal(h.sessions[1].skipped, false);
  await h.api.end(second);
});

test('a failed capture leaves no covering style or watchdog', async () => {
  const h = harness({ failure: new Error('Capture failed') });
  await assert.rejects(h.api.begin(), /Capture failed/);
  assert.equal(h.styles.size, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(h.sessions[0].skipped, true);
});

test('the watchdog uncovers the workbench even if animation frames stop', async () => {
  const h = harness({ suspended: true }), token = await h.api.begin();
  const ending = h.api.end(token);
  h.timers.values().next().value();
  assert.equal(await ending, false);
  assert.equal(h.sessions[0].skipped, true);
  assert.equal(h.styles.size, 0);
});

test('disposal immediately removes the held frame', async () => {
  const h = harness();
  await h.api.begin();
  await h.api.dispose();
  assert.equal(h.sessions[0].skipped, true);
  assert.equal(h.styles.size, 0);
});


test('capture styling remains installed until the browser finishes removing the snapshot', async () => {
  const h = harness({deferredFinish:true}), token = await h.api.begin();
  const ending = h.api.end(token);
  for (let i=0;i<20 && !h.sessions[0].skipped;i++) await new Promise(setImmediate);
  assert.equal(h.sessions[0].skipped, true);
  assert.equal(h.styles.size, 1, 'removing this style early could expose the default fade');
  assert.equal(h.attributes.has('data-diff-at-cursor-snapshot'), true);
  h.sessions[0].complete();
  await ending;
  assert.equal(h.styles.size, 0);
  assert.equal(h.attributes.size, 0);
});
