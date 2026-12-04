const assert = require('node:assert/strict');
const test = require('node:test');
const { handle } = require('./bridge');
const { findPairs, enclosing } = require('./pairs');

test('UTF-8 bytes, ZLE characters and UTF-16 select the same Unicode text', () => {
  const text = '界([😀hello])';
  for (const [unit, cursor, expected] of [
    ['utf16', 7, [3, 10]], ['characters', 6, [3, 9]], ['bytes', 12, [5, 14]],
  ]) {
    assert.deepEqual(handle({ operation: 'expand', text, language: 'javascript', unit, cursor }), expected);
  }
});

test('Markdown code fences use the standalone language parser, including comment isolation', () => {
  const source = 'fn(/* ([value]) */)';
  const text = `Prose (before)\n\n~~~js\n${source}\n~~~\n\nAfter`;
  const offset = text.indexOf(source);
  const cursor = text.indexOf('value') + 2;
  let direct = enclosing(findPairs(source, 'javascript'), cursor - offset, cursor - offset);
  let result = handle({ operation: 'expand', text, language: 'markdown', cursor });
  assert.deepEqual(result, direct.map(n => n + offset));
  direct = enclosing(findPairs(source, 'javascript'), ...direct);
  result = handle({ operation: 'expand', text, language: 'markdown', anchor: result[0], cursor: result[1] });
  assert.deepEqual(result, direct.map(n => n + offset));
  assert.equal(handle({ operation: 'expand', text, language: 'markdown', anchor: result[0], cursor: result[1] }), null);
});

test('unclosed and unknown fences remain isolated; contractions are prose', () => {
  for (const label of ['', 'unknown', 'markdown']) {
    const text = `Don't (cross\n\n\`\`\`${label}\nDon't lose (this).`;
    const cursor = text.indexOf('this') + 2;
    const r = handle({ operation: 'expand', text, language: 'markdown', cursor });
    assert.equal(text.slice(...r), 'this');
    assert.equal(handle({ operation: 'expand', text, language: 'markdown', anchor: r[0], cursor: r[1] }), null);
  }
});

test('shell adapter uses exactly the VS Code shell scanner, including comments and quotes', () => {
  for (const text of ['echo "([界hello])"', 'echo (before # ([hello])\nafter)', "echo '(hello)'", 'echo ${name:-$(whoami)}']) {
    const cursor = text.indexOf('hello') >= 0 ? text.indexOf('hello') + 2 : text.indexOf('whoami') + 2;
    assert.deepEqual(handle({ operation: 'expand', text, language: 'zsh', cursor }),
      enclosing(findPairs(text, 'shellscript'), cursor, cursor));
  }
});

test('prose paragraph destinations retain the same blank-line semantics', () => {
  const text = '  first\nsecond\n\n  third\n';
  assert.equal(handle({ operation: 'paragraph', language: 'markdown', text, cursor: 2, direction: 1 }), 14);
  assert.equal(handle({ operation: 'paragraph', language: 'markdown', text, cursor: 14, direction: 1 }), 23);
  assert.equal(handle({ operation: 'paragraph', language: 'markdown', text, cursor: 23, direction: -1 }), 18);
});
