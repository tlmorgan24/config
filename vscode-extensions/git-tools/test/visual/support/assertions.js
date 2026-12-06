const assert = require('node:assert/strict');

function assertMovements(movements) {
  for (const { round, changes } of movements) {
    const visible = changes.filter((frame) => !frame.snapshot);
    const final = visible.at(-1);

    assert.ok(
      Math.abs(final.part.width - final.editor.width) < 16,
      `toggle ${round}: the editor must fill its workbench pane after layout settles`,
    );
    const positions = visible.map(
      ({
        code,
        numbers,
        control,
        minimap,
        terminal,
        terminalScreen,
        minimapCanvases,
        terminalCanvases,
      }) => ({
        code,
        numbers,
        control,
        minimap,
        terminal,
        terminalScreen,
        minimapOrigins: minimapCanvases.map(({ left, top }) => ({ left, top })),
        terminalOrigins: terminalCanvases.map(({ left, top }) => ({ left, top })),
      }),
    );

    for (const frame of visible) {
      assert.equal(
        frame.resizeBadge,
        false,
        `toggle ${round}: no intermediate terminal resize badge may be revealed`,
      );
      assert.ok(
        Math.abs(frame.guard.left + frame.guard.width - (frame.editor.left + frame.editor.width)) <
          2,
        `toggle ${round}: the clipping guard must reach the editor's right edge`,
      );
      assert.ok(
        Math.abs(
          frame.scrollable.left + frame.scrollable.width - (frame.editor.left + frame.editor.width),
        ) < 2,
        `toggle ${round}: the code viewport must reach the editor's right edge without a blank strip`,
      );

      for (const canvas of [...frame.minimapCanvases, ...frame.terminalCanvases]) {
        assert.ok(
          Math.abs(canvas.pixelsWide / canvas.width - frame.pixelRatio) < 0.03 &&
            Math.abs(canvas.pixelsHigh / canvas.height - frame.pixelRatio) < 0.03,
          `toggle ${round}: canvases must retain their native pixel scale throughout the layout change`,
        );
      }
    }

    const steps = positions.filter(
      (position, i) => !i || JSON.stringify(position) !== JSON.stringify(positions[i - 1]),
    );

    assert.equal(
      steps.length,
      2,
      `toggle ${round}: code, gutter, minimap and terminal must move together exactly once`,
    );
    if (round % 2 === 0) {
      assert.ok(
        visible
          .filter((frame) => frame.code === visible[0].code)
          .every((frame) => frame.icons === 0),
        'annotations must stay hidden until the gutter opens',
      );
    }
  }
}

function assertGutterGeometry(geometry) {
  assert.equal(geometry.sidebarVisible, false, 'enabling blame must hide a visible sidebar');
  assert.match(
    geometry.background,
    /linear-gradient/,
    'blame background and divider cover the full gutter height',
  );
  assert.ok(
    geometry.icons[0].right <= geometry.numbers[0].left,
    'blame text must end before native line numbers',
  );
  assert.ok(
    geometry.numbers[0].right < geometry.code[0].left,
    'native line numbers must end before code',
  );
  assert.ok(
    geometry.controls.some((c) => c.classes.includes('folding')),
    'fixture must exercise folding controls',
  );
  assert.ok(
    geometry.controls.some((c) => c.classes.includes('dirty-diff')),
    'fixture must exercise native change markers',
  );

  for (const control of geometry.controls) {
    assert.ok(
      control.left >= geometry.icons[0].right,
      'native gutter controls must follow blame text',
    );
    assert.ok(
      control.right <= geometry.code[0].left,
      'native gutter controls must end before code',
    );
  }

  assert.equal(geometry.code[0].left, geometry.code[1].left, 'wrapped code must keep its margin');
}

function assertWrappedBars(coverage) {
  assert.ok(coverage.rows.length > 2, 'the committed fixture line must wrap over several rows');
  assert.ok(
    coverage.rows[0].some((svg) => svg.includes('<text')),
    'the first visual row must retain its label icon',
  );

  for (const [index, icons] of coverage.rows.entries()) {
    assert.ok(
      icons.some((svg) => svg.includes('<rect')),
      `wrapped row ${index} must retain its age bar`,
    );
    if (index > 0) {
      assert.ok(
        icons.every((svg) => !svg.includes('<text')),
        'wrapped continuation rows must not repeat the label',
      );
    }
  }

  assert.ok(coverage.uncommitted.length, 'the fixture must exercise an uncommitted line');
  assert.ok(
    coverage.uncommitted.every((svg) => !svg.includes('<rect')),
    'uncommitted lines must have no age bar',
  );
}

module.exports = { assertMovements, assertGutterGeometry, assertWrappedBars };
