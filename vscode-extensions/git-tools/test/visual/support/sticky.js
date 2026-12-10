const assert = require('node:assert/strict');
const fs = require('node:fs');

// Read-only probes in the isolated renderer; the extension uses public APIs only.
function measure() {
  const editor = [...document.querySelectorAll('.part.editor .monaco-editor')]
    .find(e => e.getBoundingClientRect().width && e.querySelector('.view-line'));
  if (!editor) return null;
  const labels = node => [...node.querySelectorAll('span')].filter(span => {
    const before = getComputedStyle(span, '::before');
    return parseFloat(before.width) > 100 && before.content !== 'none';
  }).map(span => getComputedStyle(span, '::before').content);
  return {
    sticky: [...editor.querySelectorAll('.sticky-line-content')].map(line => ({
      text: line.textContent, labels: labels(line),
    })),
    labels: labels(editor.querySelector('.view-lines')).length,
    marginWidth: editor.querySelector('.margin').getBoundingClientRect().width,
    numbers: [...editor.querySelectorAll('.line-numbers')].map(e => e.textContent),
    stickyNumbers: [...editor.querySelectorAll('.sticky-line-number-inner')].map(e => e.textContent),
    firstLine: {
      top: editor.querySelector('.view-line').getBoundingClientRect().top,
      text: editor.querySelector('.view-line').textContent,
    },
    contentLeft: editor.querySelector('.view-lines').getBoundingClientRect().left,
  };
}

exports.check = async ({ evaluate, signals, root }) => {
  let sequence = 0;
  const recordings = {};
  for (const wrap of ['off', 'on']) {
    for (const style of ['On', 'Interval', 'Relative', 'Off']) {
      for (const enabled of [true, false, true, false]) {
        const phase = `sticky-${wrap}-${style}-${enabled}-${++sequence}`;
        await signals.wait(phase + '-ready', 20000);
        const before = await evaluate(`(${measure})()`);
        assert.equal(before.sticky.length, 3, 'fixture must already have three nested sticky lines before toggling');
        await evaluate(`(() => {
          window.stickyFrames = [];
          window.stickyRecording = true;
          const sample = () => {
            if (!window.stickyRecording) return;
            window.stickyFrames.push((${measure})());
            requestAnimationFrame(() => setTimeout(sample, 0));
          };
          sample();
        })()`);
        signals.send(phase + '-start');
        await signals.wait(phase + '-done', 10000);
        const result = await evaluate(`(() => {
          window.stickyRecording = false;
          return { after: (${measure})(), frames: window.stickyFrames };
        })()`);
        recordings[phase] = { before, ...result };
        fs.writeFileSync(root + '/sticky-frames.json', JSON.stringify(recordings, null, 2));
        const { after, frames } = result;
        assert.ok(after.sticky.length, 'sticky lines must remain visible');
        assert.ok(after.sticky.every(line => (line.labels.length > 0) === enabled),
          `${phase}: sticky blame must match the toggle`);
        assert.equal(after.labels > 0, enabled, 'ordinary blame must match the toggle');
        for (const frame of frames) {
          assert.equal(frame.sticky.length, before.sticky.length, `${phase}: sticky lines must not disappear`);
          assert.ok(frame.sticky.every(line => (line.labels.length > 0) === (frame.labels > 0)),
            `${phase}: sticky and ordinary blame must update in the same frame`);
          assert.equal(frame.marginWidth, before.marginWidth, `${phase}: no frame may resize the gutter`);
          assert.deepEqual(frame.numbers, before.numbers, `${phase}: no frame may display an intermediate number style`);
          assert.deepEqual(frame.stickyNumbers, before.stickyNumbers, `${phase}: sticky numbers must not flicker`);
          assert.deepEqual(frame.firstLine, before.firstLine, `${phase}: preserve the rendered viewport`);
          assert.equal(frame.contentLeft, before.contentLeft, `${phase}: preserve horizontal scrolling`);
        }
        signals.send(phase + '-inspected');
      }
    }
  }
  console.log('Sticky blame: 32 toggles passed across four line-number styles and both wrapping modes, without gutter, number or viewport flicker.');
};
