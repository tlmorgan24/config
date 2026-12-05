const test = require('node:test');
const assert = require('node:assert/strict');
const { COLUMN_WIDTH, ageColours, formatLine, relativeDate, ageRange } = require('./blame-format');
const now = Date.UTC(2026, 11, 5);
const entry = (commit = 'abcdef'.repeat(7), summary = 'Fix the editor', days = 21) => ({
  commit, summary, author: 'Hidden Author', 'committer-time': now / 1000 - days * 86400,
});
const plain = value => value.replace(/\u00a0/g, ' ');

test('annotations reserve 40 columns for short, long and continuation labels', () => {
  for (const summary of ['Short', 'x'.repeat(100)]) {
    const line = entry(undefined, summary);
    const first = plain(formatLine(line, undefined, now).label);
    assert.equal(first.length, COLUMN_WIDTH);
    assert.equal(first.slice(0, 3), ' 3w');
    assert.equal(first.slice(4, 9), summary.slice(0, 5));
    assert.ok(!first.includes('Hidden Author'));
    assert.ok(!first.includes('abcdef'));
    if (summary.length > 34) assert.equal(first[37], '…');
    assert.equal(plain(formatLine(line, line, now).label), ' '.repeat(COLUMN_WIDTH));
  }
});

test('only contiguous commits suppress labels, retaining colour and age bars', () => {
  const a = entry(), b = entry('123456'.repeat(7));
  const first = formatLine(a, undefined, now), continuation = formatLine(a, a, now);
  assert.equal(first.colour, continuation.colour);
  assert.equal(first.age, continuation.age);
  assert.equal(formatLine(a, b, now).label, first.label);
  const old = entry(undefined, 'Old', 1000);
  const range = ageRange([a, old], now);
  assert.notEqual(formatLine(old, undefined, now, range).age, formatLine(a, undefined, now, range).age);
});

test('relative dates stay within three characters through 99 years', () => {
  for (const [days, expected] of [[0, 'now'], [3, '3d'], [21, '3w'], [90, '3m'], [1095, '3y']]) {
    assert.equal(relativeDate(days), expected);
  }
  for (let days = 0; days < 36500; days++) assert.ok(relativeDate(days).length <= 3);
});

test('wide messages truncate safely and uncommitted lines show now', () => {
  const wide = plain(formatLine(entry(undefined, '界'.repeat(50)), undefined, now).label);
  assert.ok(wide.includes('…'));
  assert.ok(wide.length < COLUMN_WIDTH);
  const dirty = plain(formatLine(entry('0'.repeat(40)), undefined, now).label);
  assert.ok(dirty.startsWith('now Uncommitted '));
  assert.equal(dirty.slice(0, 3), 'now');
});


test('age colours span the file history rather than absolute dates', () => {
  for (const start of [0, 4000]) {
    const lines = Array.from({ length: 10 }, (_, i) => entry(undefined, 'Change', start + i * 10));
    const range = ageRange(lines, now);
    assert.deepEqual(lines.map(line => formatLine(line, undefined, now, range).age), lines.map((_, i) => i));
    assert.equal(ageColours[formatLine(lines[0], undefined, now, range).age], '#54230d');
    assert.equal(ageColours[formatLine(lines[9], undefined, now, range).age], '#ffe7d1');
    const dirty = entry('0'.repeat(40));
    assert.deepEqual(ageRange([...lines, dirty], now), range);
    assert.equal(formatLine(dirty, undefined, now, range).age, 0);
  }
  const line = entry();
  assert.equal(formatLine(line, undefined, now, ageRange([line], now)).age, 0);
});
