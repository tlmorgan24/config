const assert = require("node:assert/strict");
const test = require("node:test");
const { CursorHistory, translate } = require("./history");

const location = (line, character = 0, uri = "file:///a") => ({ uri, position: { line, character } });
const range = (a, b, c, d) => ({ start: { line: a, character: b }, end: { line: c, character: d } });

test("typing and small movements update a stop; jumps and file switches create stops", () => {
  const h = new CursorHistory();
  h.record(location(0)); h.record(location(0, 2)); h.record(location(1, 2));
  assert.equal(h.entries.length, 1);
  h.record(location(20)); h.record(location(21), true);
  h.record(location(21, 2), true); h.record(location(0, 0, "file:///b"));
  assert.deepEqual(h.entries.map((e) => [e.uri, e.position.line, e.position.character]),
    [["file:///a", 1, 2], ["file:///a", 20, 0], ["file:///a", 21, 2], ["file:///b", 0, 0]]);
});

test("new jumps discard forward history and history stays bounded", () => {
  const h = new CursorHistory(3);
  for (const line of [0, 20, 40, 60]) h.record(location(line));
  assert.deepEqual(h.entries.map((e) => e.position.line), [20, 40, 60]);
  h.index--;
  h.record(location(40));
  assert.equal(h.target(1).position.line, 60);
  h.record(location(80));
  assert.deepEqual(h.entries.map((e) => e.position.line), [20, 40, 80]);
  assert.equal(h.target(1), undefined);
});

for (const [name, position, editRange, text, expected] of [
  ["before insertion", [0, 1], [0, 2, 0, 2], "xx", [0, 1]],
  ["at insertion", [0, 2], [0, 2, 0, 2], "😀", [0, 4]],
  ["after insertion", [0, 5], [0, 2, 0, 2], "xx", [0, 7]],
  ["newlines before cursor", [4, 3], [1, 0, 1, 0], "a\nb\n", [6, 3]],
  ["inside replacement", [2, 3], [1, 2, 4, 6], "foo\r\nbar", [2, 3]],
  ["after multiline deletion", [5, 3], [1, 2, 4, 6], "", [2, 3]],
  ["on replacement end line", [4, 8], [1, 2, 4, 6], "x", [1, 5]],
]) {
  test(`saved positions follow edits: ${name}`, () => {
    assert.deepEqual(translate({ line: position[0], character: position[1] },
      { range: range(...editRange), text }), { line: expected[0], character: expected[1] });
  });
}

test("multiple edits use original coordinates and leave other files alone", () => {
  const h = new CursorHistory();
  h.record(location(0, 0, "file:///b")); h.record(location(10));
  h.changed("file:///a", [
    { range: range(2, 0, 2, 0), text: "\n" },
    { range: range(8, 0, 8, 0), text: "\n\n" },
  ]);
  assert.deepEqual(h.entries.map((e) => e.position.line), [0, 13]);
});
