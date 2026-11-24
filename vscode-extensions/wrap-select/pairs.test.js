const assert = require('node:assert/strict');
const test = require('node:test');
const { findPairs, enclosing } = require('./pairs');

function expand(input, language = 'javascript', markup = false) {
  const a = input.indexOf('|');
  const b = input.indexOf('|', a + 1);
  const text = input.replaceAll('|', '');
  const pair = enclosing(findPairs(text, language, markup), a, b < 0 ? a : b - 1);
  return pair ? text.slice(...pair) : null;
}

test('nested contents expand without a delimiter-only step', () => {
  assert.equal(expand('fn({value: [a|bc]})'), 'abc');
  assert.equal(expand('fn({value: [|abc|]})'), 'value: [abc]');
  assert.equal(expand('fn(|{value: [abc]}|)'), null);
});

test('strings and backticks isolate unbalanced brackets from enclosing code', () => {
  assert.equal(expand('fn(`)|`)'), ')');
  assert.equal(expand('fn(`|)|`)'), '`)`');
  assert.equal(expand('fn(|"("|, value)'), '"(", value');
  assert.equal(expand('fn(`first\n[va|lue]\nlast`)'), 'value');
  assert.equal(expand('fn(`first\n|[value]|\nlast`)'), 'first\n[value]\nlast');
});

test('quotes, backticks and comment markers inside strings stay literal', () => {
  assert.equal(expand('fn("`a|bc`")'), '`abc`');
  assert.equal(expand('fn(`"a|bc"`)'), '"abc"');
  assert.equal(expand('fn("// a|bc")'), '// abc');
  assert.equal(expand('fn("/* a|bc */")'), '/* abc */');
  assert.equal(expand('fn("a\\"b|c")'), 'a\\"bc');
});

for (const [language, marker] of [['go', '//'], ['javascript', '//'], ['python', '#'],
  ['shellscript', '#'], ['sql', '--']]) {
  test(`${language}: bracket and quote contents span consecutive comment lines`, () => {
    assert.equal(expand(`${marker} (first\n  ${marker} mid|dle\n${marker}\n${marker} last)`,
      language),
      `first\n  ${marker} middle\n${marker}\n${marker} last`);
    assert.equal(expand(`${marker} "first\n${marker} mid|dle\n${marker} last"`, language),
      `first\n${marker} middle\n${marker} last`);
  });

  test(`${language}: unmarked lines and code separate comment regions`, () => {
    for (const separator of ['', '   ', 'run()', 'other text']) {
      assert.equal(expand(`${marker} (fi|rst\n${separator}\n${marker} last)`, language), null);
    }
    assert.equal(expand(`(code\n${marker} co|mment\nend)`, language), null);
    assert.equal(
      expand(`(co|de\n${marker} comment\nend)`, language),
      `code\n${marker} comment\nend`
    );
    assert.equal(expand(`${marker} (fi|rst\nlast)`, language), null);
    assert.equal(expand(`(first\n${marker} la|st)`, language), null);
  });
}

test('comment prefixes preserve offsets across LF and CRLF lines', () => {
  assert.equal(expand('// "first\n// middle|\r\n// last"'), 'first\n// middle\r\n// last');
  assert.equal(expand('// (first\r\n// mid|dle\r\n// last)'), 'first\r\n// middle\r\n// last');
});

test('block comments are separate regions, even on the same line', () => {
  assert.equal(expand('/* (first\n\nmid|dle\nlast) */'), 'first\n\nmiddle\nlast');
  assert.equal(expand('/* (fir|st */ /* last) */'), null);
  assert.equal(expand('(/* mid|dle */)'), null);
  assert.equal(expand('/* (fir|st */ last)'), null);
  assert.equal(expand('/* (first "a|bc") */'), 'abc');
  assert.equal(expand('/* // (fi|rst\nlast) */'), 'first\nlast');
});

test('code brackets skip comment punctuation without losing enclosing pairs', () => {
  assert.equal(expand('(be|fore /* ) ] } " */ after)'), 'before /* ) ] } " */ after');
  assert.equal(expand('(before /* ( [ { " */ af|ter)'), 'before /* ( [ { " */ after');
  assert.equal(expand('(before\n// ) ] } "\naf|ter)'), 'before\n// ) ] } "\nafter');
  assert.equal(expand('(/* comment */|value)'), '/* comment */value');
});

test('repeated comment expansion stops within the same comment region', () => {
  for (const text of ['fn(/* ([value]) */)', 'fn(\n// ([value])\n)']) {
    const pairs = findPairs(text, 'javascript');
    const cursor = text.indexOf('value') + 2;
    const inner = enclosing(pairs, cursor, cursor);
    assert.equal(text.slice(...inner), 'value');
    const outer = enclosing(pairs, ...inner);
    assert.equal(text.slice(...outer), '[value]');
    assert.equal(enclosing(pairs, ...outer), null);
  }
  assert.equal(expand('(/* co|mment */ value)'), null);
  assert.equal(expand('(value // co|mment\n)'), null);
});

test('markup tags skip comment contents when expanding from markup text', () => {
  assert.equal(expand('<div><!-- </div><fake> -->va|lue</div>', 'html', true),
    '<!-- </div><fake> -->value');
  assert.equal(expand('<div>va|lue<!-- </div> --></div>', 'html', true),
    'value<!-- </div> -->');
});

test('apostrophes and unmatched quotes in comment prose do not hide brackets', () => {
  assert.equal(expand("// (don't do th|is)"), "don't do this");
  assert.equal(expand('// (an unmatched "quote he|re)'), 'an unmatched "quote here');
  assert.equal(expand("// (don't do\n// th|is)"), "don't do\n// this");
});

for (const language of ['markdown', 'plaintext']) {
  test(`${language}: prose apostrophes do not hide backtick contents`, () => {
    assert.equal(expand("* Go back to Claude Code's version - `claude| install <version>`.",
      language),
      'claude install <version>');
    assert.equal(
      expand("Code's `claude| install` command isn't missing.", language),
      'claude install'
    );
    assert.equal(expand("Don't lose (th|is selection).", language), 'this selection');
  });

  test(`${language}: an unmatched prose quote does not consume later inline code`, () => {
    assert.equal(
      expand('An unmatched "quote before `claude| install`.', language),
      'claude install'
    );
    assert.equal(expand("A stray ' before `claude| install`.", language), 'claude install');
  });
}

test('unterminated strings and comments cannot leak brackets into code', () => {
  assert.equal(expand('fn(|`unfinished )'), null);
  assert.equal(expand('fn(/* unfinished )|'), null);
  assert.equal(expand('fn("unfinished )\nva|lue)'), '"unfinished )\nvalue');
});

test('language syntax prevents false comments in other languages', () => {
  assert.equal(expand('(https://exa|mple.org)', 'plaintext'), 'https://example.org');
  assert.equal(expand('(https://exa|mple.org)', 'python'), 'https://example.org');
  assert.equal(expand('(word#va|lue)', 'shellscript'), 'word#value');
  assert.equal(expand(String.raw`fn(/[/][/]\)/, va|lue)`), String.raw`/[/][/]\)/, value`);
});

test('HTML pairs names without case sensitivity and skips void elements', () => {
  assert.equal(expand('<DIV>fi|rst<br>last</div>', 'html', true), 'first<br>last');
  assert.equal(expand('<div><input>va|lue</div>', 'html', true), '<input>value');
  assert.equal(expand('<INPUT>va|lue</INPUT>', 'html', true), null);
  assert.equal(expand("<p>don't lose th|is</p>", 'html', true), "don't lose this");
  assert.equal(expand('<div><span>va|lue</span></div>', 'html', true), 'value');
  assert.equal(expand('<div>|<span>value</span>|</div>', 'html', true), null);
});

test('XML and JSX preserve case and do not use HTML void rules', () => {
  for (const language of ['xml', 'svg', 'javascriptreact', 'typescriptreact']) {
    assert.equal(expand('<input>va|lue</input>', language, true), 'value');
    assert.equal(expand('<Input>va|lue</Input>', language, true), 'value');
    assert.equal(expand('<DIV>va|lue</div>', language, true), null);
  }
  assert.equal(expand('<Input>va|lue</Input>', 'vue', true), 'value');
});

test('markup isolates comments, attributes and self-closing elements', () => {
  assert.equal(expand('<div><!-- co|mment --></div>', 'html', true), null);
  assert.equal(expand('<!-- (fi|rst --> <!-- last) -->', 'html', true), null);
  assert.equal(expand('<div title="<fake>">va|lue<br/></div>', 'html', true), 'value<br/>');
  assert.equal(
    expand('<div title="<fake>va|lue</fake>">text</div>', 'html', true),
    '<fake>value</fake>'
  );
  assert.equal(expand('<div title="(va|lue)">text</div>', 'html', true), 'value');
  assert.equal(expand('<div><!-- first -->va|lue</div>', 'html', true), '<!-- first -->value');
  assert.equal(expand('<div>va|lue</div>', 'plaintext', false), null);
});

test('nested JSX expressions and fragments work in opening tags', () => {
  assert.equal(
    expand('<Box value={{ nested: { a: ">" } }}>va|lue</Box>', 'typescriptreact', true),
    'value'
  );
  assert.equal(expand('<><Input/>va|lue</>', 'typescriptreact', true), '<Input/>value');
  assert.equal(expand('<Box>{/* (fi|rst */}{/* last) */}</Box>', 'typescriptreact', true), null);
  assert.equal(expand('<Box value={(code /* co|mment */ more)} />', 'typescriptreact', true), null);
});

test('script and style text cannot create fake HTML elements', () => {
  assert.equal(expand('<script>const text = "<div>va|lue</div>";</script>', 'html', true),
    '<div>value</div>');
  assert.equal(expand('<script>if (a < b) { va|lue(); }</script>', 'html', true), ' value(); ');
  assert.equal(expand('<script>(code\n// co|mment\n)</script>', 'html', true), null);
  assert.equal(expand('<style>/* (va|lue) */</style>', 'html', true), 'value');
});

test('Python triple quotes and Go raw strings keep their own brackets', () => {
  assert.equal(expand('fn("""first\n[va|lue]\nlast""")', 'python'), 'value');
  assert.equal(expand('fn(`a\\`|, value)', 'go'), '`a\\`, value');
});
