const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { binary, languages } = require('./test-support.test.cjs');
const { CommentEngine } = require('./engine');
const engine = new CommentEngine({ run: async (_key, request) => JSON.parse(execFileSync(binary, [], {
  input: JSON.stringify(request), encoding: 'utf8',
})) }, (document) => languages[document.languageId]);
const services = { engine, languageFor: (document) => languages[document.languageId] };

async function copyOrCut(input, languageId, command, failClipboard = false) {
  const text = input.replaceAll('|', '');
  class Position {
    constructor(line, character) { Object.assign(this, { line, character }); }
    with({ character }) { return new Position(this.line, character); }
    compareTo(other) { return this.line - other.line || this.character - other.character; }
  }
  class Range {
    constructor(start, end) { Object.assign(this, { start, end }); }
    union(other) {
      return new Range(this.start, this.end.compareTo(other.end) >= 0 ? this.end : other.end);
    }
  }
  const positionAt = (offset) => {
    const lines = text.slice(0, offset).split('\n');
    return new Position(lines.length - 1, lines.at(-1).length);
  };
  const offsetAt = (position) => text.split('\n').slice(0, position.line)
    .reduce((n, line) => n + line.length + 1, 0) + position.character;
  const marks = [...input.matchAll(/\|/g)].map((match, i) => match.index - i);
  const selections = [];
  for (let i = 0; i < marks.length; i += 2) {
    const start = positionAt(marks[i]);
    const end = positionAt(marks[i + 1] ?? marks[i]);
    selections.push({ start, end, isEmpty: start.compareTo(end) === 0 });
  }
  const commands = {};
  let clipboard;
  const context = {
    module: { exports: {} },
    require: () => ({
      Range,
      commands: { registerTextEditorCommand: (name, fn) => { commands[name] = fn; } },
      env: { clipboard: { writeText: async (value) => {
        if (failClipboard) throw new Error('clipboard unavailable');
        clipboard = value;
      } } },
    }),
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'clipboard.js'), 'utf8'), context);
  context.module.exports.activate({ subscriptions: [] }, services);
  let result = text;
  const editor = {
    selections,
    document: {
      languageId,
      getText: (range) => range ? text.slice(offsetAt(range.start), offsetAt(range.end)) : text,
      lineAt: (i) => ({
        text: text.split('\n')[i],
        rangeIncludingLineBreak: new Range(new Position(i, 0), i < text.split('\n').length - 1
          ? new Position(i + 1, 0) : new Position(i, text.split('\n')[i].length)),
      }),
    },
    edit: async (fn) => {
      const edits = [];
      fn({ replace: (range, replacement) => edits.push({ range, replacement }) });
      for (const { range, replacement } of edits.sort((a, b) =>
        b.range.start.compareTo(a.range.start))) {
        result = result.slice(0, offsetAt(range.start)) + replacement
          + result.slice(offsetAt(range.end));
      }
      return true;
    },
  };
  if (failClipboard) {
    await assert.rejects(commands[`commentFormat.${command}`](editor),
      /clipboard unavailable/);
  } else {
    await commands[`commentFormat.${command}`](editor);
  }
  return { clipboard, text: result };
}

for (const [input, languageId, expected, remaining] of [
  ['  |first\n    second|\ntail', 'javascript', 'first\n  second', '\ntail'],
  ['  //    |first\n  //      second|\ntail', 'javascript', '// first\n//   second', '\ntail'],
  ['  #    |first\n  #      second|\ntail', 'python', '# first\n#   second', '\ntail'],
  ['  prefix |selected| suffix', 'javascript', 'selected', '  prefix  suffix'],
  ['  |one|\n    |two|', 'javascript', 'one\n  two', '\n'],
]) {
  test(`cut shares copy normalization: ${JSON.stringify(input)}`, async () => {
    const copied = await copyOrCut(input, languageId, 'copy');
    const cut = await copyOrCut(input, languageId, 'cut');
    assert.equal(copied.clipboard, expected);
    assert.equal(copied.text, input.replaceAll('|', ''));
    assert.equal(cut.clipboard, copied.clipboard);
    assert.equal(cut.text, remaining);
  });
}

test('cut with an empty selection normalizes and removes the current line', async () => {
  assert.deepEqual(await copyOrCut('before\n  //    fi|rst\nafter', 'javascript', 'cut'), {
    clipboard: '// first\n', text: 'before\nafter',
  });
  assert.deepEqual(await copyOrCut('before\n  la|st', 'javascript', 'cut'), {
    clipboard: 'last', text: 'before\n',
  });
});

test('overlapping normalized cut ranges are deleted once', async () => {
  assert.deepEqual(await copyOrCut('  |//|  |first|', 'javascript', 'cut'), {
    clipboard: '//\n// first', text: '',
  });
});

test('cut preserves the document if writing the clipboard fails', async () => {
  assert.equal((await copyOrCut('  |first|', 'javascript', 'cut', true)).text, '  first');
});

for (const [name, input, languageId, remaining] of [
  ['single line', '    //  |hel|lo world', 'javascript', '    //  lo world'],
  ['multiline with a different final prefix',
    '  // |first\n\t///\t  sec|ond\nafter', 'javascript', '  // ond\nafter'],
  ['nested comment returns to the first level',
    '  //   |outer\n  //     inner\n  //       deep|est', 'javascript', '  //   est'],
  ['first prefix keeps tabs and a different marker',
    '\t///\t |outer\n    //    nest|ed', 'javascript', '\t///\t ed'],
  ['multiline end inside marker',
    '  // |outer\n    /|//   nested', 'javascript', '  // nested'],
  ['multiline end inside spacing',
    '  // |outer\n    /// |  nested', 'javascript', '  // nested'],
  ['mixed cut preserves the first code indentation',
    '  |code\n    //  nest|ed', 'javascript', '  ed'],
  ['Python comment', '  #   |hel|lo', 'python', '  #   lo'],
  ['SQL comment', '\t--  |hel|lo', 'sql', '\t--  lo'],
  ['explicit start of line', '|  // hel|lo', 'javascript', '  // lo'],
  ['end inside marker', '|  /|/  hello', 'javascript', '  //  hello'],
  ['end inside comment spacing', '|  // |  hello', 'javascript', '  //   hello'],
  ['end inside indentation', '| | // hello', 'javascript', '  // hello'],
  ['end at start of next line', '  // |first\n|  // second', 'javascript', '  // second'],
  ['end at end of line', '  // |hello|\nafter', 'javascript', '\nafter'],
  ['selection starts within text', '  // he|llo\n  // wo|rld', 'javascript', '  // herld'],
  ['last line is code', '  // |hello\n  wo|rld', 'javascript', '  // rld'],
  ['unrecognized comment language', '  |// hel|lo', 'plaintext', '  lo'],
  ['overlapping normalized ranges', '  |//|  |hel|lo', 'javascript', '  //  lo'],
  ['multiple separate selections', '  // |hel|lo\n\t///  |wor|ld', 'javascript',
    '  // lo\n\t///  ld'],
]) {
  test(`partial comment cut: ${name}`, async () => {
    const copied = await copyOrCut(input, languageId, 'copy');
    const cut = await copyOrCut(input, languageId, 'cut');
    assert.equal(cut.clipboard, copied.clipboard);
    assert.equal(cut.text, remaining);
  });
}

async function paste(input, clipboard, languageId) {
  const offset = input.indexOf('|');
  const endOffset = input.indexOf('|', offset + 1);
  const text = input.replaceAll('|', '');
  const positionAt = (offset) => {
    const lines = text.slice(0, offset).split('\n');
    return { line: lines.length - 1, character: lines.at(-1).length };
  };
  const selection = {
    start: positionAt(offset),
    end: positionAt(endOffset < 0 ? offset : endOffset - 1),
  };
  const commands = {};
  const context = {
    module: { exports: {} },
    require: () => ({
      Selection: class { constructor(start, end) { Object.assign(this, { start, end }); } },
      Position: class { constructor(line, character) { Object.assign(this, { line, character }); } },
      Range: class { constructor(start, end) { Object.assign(this, { start, end }); } },
      commands: { registerTextEditorCommand: (name, fn) => { commands[name] = fn; } },
      env: { clipboard: { readText: async () => clipboard } },
    }),
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'clipboard.js'), 'utf8'), context);
  context.module.exports.activate({ subscriptions: [] }, services);
  let result = text;
  await commands['commentFormat.paste']({
    document: { languageId, getText: () => text, lineAt: (i) => ({ text: text.split('\n')[i] }) },
    selections: [selection],
    edit: async (fn) => {
      const edits = [];
      const offsetAt = (position) => text.split('\n').slice(0, position.line)
        .reduce((n, line) => n + line.length + 1, position.character);
      fn({ replace: (range, replacement) => edits.push({
        start: offsetAt(range.start), end: offsetAt(range.end), text: replacement,
      }) });
      for (const edit of edits.sort((a, b) => b.start - a.start)) {
        result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
      }
      return true;
    },
  });
  return result;
}

for (const [languageId, marker] of [['javascript', '//'], ['python', '#']]) {
  test(`${languageId}: trailing newline keeps existing text commented`, async () => {
    assert.equal(
      await paste(`  ${marker}   |existing explanation`, `${marker} first paragraph\n`, languageId),
      `  ${marker}   ${marker} first paragraph\n  ${marker}   existing explanation`,
    );
  });

  test(`${languageId}: plain clipboard text keeps existing text commented`, async () => {
    assert.equal(
      await paste(`${marker} |existing explanation`, 'first paragraph\n', languageId),
      `${marker} first paragraph\n${marker} existing explanation`,
    );
  });

  test(`${languageId}: multiline selection uses text after the selection end`, async () => {
    assert.equal(
      await paste(`${marker} |remove\n${marker} remove|existing explanation`,
        `${marker} replacement\n`, languageId),
      `${marker} ${marker} replacement\n${marker} existing explanation`,
    );
  });

  test(`${languageId}: end-of-line paste leaves no trailing marker`, async () => {
    assert.equal(await paste(`${marker} |`, `${marker} first\n`, languageId), `${marker} ${marker} first\n`);
  });

  test(`${languageId}: paragraph breaks retain bare markers`, async () => {
    assert.equal(
      await paste(`${marker} |existing`, `${marker} first\n\n${marker} second\n`, languageId),
      `${marker} ${marker} first\n${marker}\n${marker} ${marker} second\n${marker} existing`,
    );
  });

  test(`${languageId}: paste without trailing newline adds no extra prefix`, async () => {
    assert.equal(
      await paste(`${marker} |existing`, `${marker} first `, languageId),
      `${marker} ${marker} first existing`
    );
  });
}

test('paste into code preserves indentation without adding comment markers', async () => {
  assert.equal(
    await paste('  |existing', 'first\nsecond\n', 'javascript'),
    '  first\n  second\nexisting'
  );
});

for (const [name, input, clipboard, language, expected] of [
  ['JSDoc continuation', '/**\n * |\n */', 'first\nsecond', 'javascript', '/**\n * first\n * second\n */'],
  ['unverified star fragment preserved', '/**\n * |\n */', '* first\n* second', 'javascript', '/**\n * * first\n * * second\n */'],
  ['JSDoc paragraphs', '/**\n * |\n */', 'first\n\nsecond', 'javascript', '/**\n * first\n *\n * second\n */'],
  ['JavaDoc continuation', '/**\n * |\n */', 'first\nsecond', 'java', '/**\n * first\n * second\n */'],
  ['CSS body', '/*\n   |\n*/', 'first\nsecond', 'css', '/*\n   first\n   second\n*/'],
  ['HTML body', '<!-- | -->', 'first\nsecond', 'html', '<!-- first\n     second -->'],
  ['HTML script', '<script>\n// |\n</script>', 'first\nsecond', 'html', '<script>\n// first\n// second\n</script>'],
  ['HTML style', '<style>\n/*\n * |\n */\n</style>', 'first\nsecond', 'html', '<style>\n/*\n * first\n * second\n */\n</style>'],
  ['JSX block', '{/*\n * |\n */}', 'first\nsecond', 'javascriptreact', '{/*\n * first\n * second\n */}'],
  ['Rust inner documentation', '//! |', 'first\nsecond', 'rust', '//! first\n//! second'],
  ['within prose', '// before |after', 'first\nsecond', 'javascript', '// before first\n// secondafter'],
  ['block opener', '/** | */', 'first\nsecond', 'javascript', '/** first\n * second */'],
  ['untracked block clipboard stays literal', '/**\n * |\n */', '/**\n * first\n * second\n */', 'javascript', '/**\n * /**\n *  * first\n *  * second\n *  */\n */'],
  ['Python string', 's = """\n# |\n"""', 'first\nsecond', 'python', 's = """\n# first\nsecond\n"""'],
  ['JavaScript string', 'const s = `\n// |\n`;', 'first\nsecond', 'javascript', 'const s = `\n// first\nsecond\n`;'],
  ['unknown language', '// |', 'first\nsecond', 'plaintext', '// first\nsecond'],
  ['legacy YAML', '# |', 'first\nsecond', 'yaml', '# first\n# second'],
  ['CRLF clipboard to LF document', '// |', 'first\r\nsecond', 'javascript', '// first\n// second'],
  ['fenced example', '/**\n * ```js\n * |\n * ```\n */', 'first\nsecond', 'javascript', '/**\n * ```js\n * first\n * second\n * ```\n */'],
]) {
  test(`scanner-aware paste: ${name}`, async () => {
    assert.equal(await paste(input, clipboard, language), expected);
  });
}

for (const [name, input, language, clipboard, remaining] of [
  ['JSDoc body', '/**\n * |first\n * second|\n */', 'javascript', '* first\n* second', '/**\n\n */'],
  ['JSDoc partial cut', '/**\n * |first\n * sec|ond\n */', 'javascript', '* first\n* sec', '/**\n * ond\n */'],
  ['opener preserved', '/** |first\n * sec|ond\n */', 'javascript', 'first\n * sec', '/** ond\n */'],
  ['Rust body', '//!    |first\n//!      second|', 'rust', '//! first\n//!   second', ''],
  ['string copy', 'const s = `\n//    |first\n//      second|\n`;', 'javascript', 'first\n//      second', 'const s = `\n//    \n`;'],
]) {
  test(`scanner-aware copy and cut: ${name}`, async () => {
    const copied = await copyOrCut(input, language, 'copy');
    const cut = await copyOrCut(input, language, 'cut');
    assert.equal(copied.clipboard, clipboard);
    assert.equal(cut.clipboard, clipboard);
    assert.equal(cut.text, remaining);
  });
}

// Uses the same activated module for multiple commands so clipboard provenance, asynchronous
// guards and actual editor edits are exercised together.
function session(serviceOverrides = {}) {
  class Position {
    constructor(line, character) { Object.assign(this, { line, character }); }
    with({ character }) { return new Position(this.line, character); }
    compareTo(other) { return this.line - other.line || this.character - other.character; }
  }
  class Range {
    constructor(start, end) { Object.assign(this, { start, end }); }
    union(other) { return new Range(this.start, this.end.compareTo(other.end) >= 0 ? this.end : other.end); }
  }
  const document = {
    text: '', version: 0, languageId: 'javascript', eol: 1,
    getText(range) { return range ? this.text.slice(this.offsetAt(range.start), this.offsetAt(range.end)) : this.text; },
    offsetAt(p) {
      const eol = this.eol === 2 ? '\r\n' : '\n';
      return this.text.split(eol).slice(0, p.line).reduce((n, line) => n + line.length + eol.length, p.character);
    },
    positionAt(offset) {
      const lines = this.text.slice(0, offset).split(/\r?\n/);
      return new Position(lines.length - 1, lines.at(-1).length);
    },
    lineAt(n) {
      const lines = this.text.split(/\r?\n/);
      return { text: lines[n], rangeIncludingLineBreak: new Range(new Position(n, 0),
        n < lines.length - 1 ? new Position(n + 1, 0) : new Position(n, lines[n].length)) };
    },
  };
  class Selection {
    constructor(start, end) { Object.assign(this, { start, end, anchor: start, active: end,
      isEmpty: start.compareTo(end) === 0 }); }
  }
  const commands = {}, errors = [];
  let editCount = 0;
  const editOptions = [];
  let clipboard = '', failWrite = false, rejectEdit = false;
  const editor = { document, selections: [], async edit(fn, options) {
    if (rejectEdit) return false;
    editCount++;
    editOptions.push(options);
    const edits = [];
    fn({ replace: (range, text) => edits.push({ start: document.offsetAt(range.start), end: document.offsetAt(range.end), text }) });
    for (const edit of edits.sort((a, b) => b.start - a.start)) {
      document.text = document.text.slice(0, edit.start) + edit.text + document.text.slice(edit.end);
    }
    document.version++;
    return true;
  } };
  const context = { module: { exports: {} }, require: () => ({
    Position, Range, Selection, EndOfLine: { CRLF: 2 },
    commands: { registerTextEditorCommand: (name, fn) => { commands[name] = fn; return { dispose() {} }; } },
    env: { clipboard: {
      readText: async () => clipboard,
      writeText: async (text) => { if (failWrite) throw new Error('clipboard unavailable'); clipboard = text; },
    } },
  }) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'clipboard.js'), 'utf8'), context);
  context.module.exports.activate({ subscriptions: [] }, { ...services, ...serviceOverrides,
    reportError: (error) => errors.push(error.message) });
  return {
    document, editor, errors, editCount: () => editCount, editOptions: () => editOptions,
    set(input, languageId = 'javascript') {
      document.text = input.replaceAll('|', ''); document.languageId = languageId;
      document.eol = input.includes('\r\n') ? 2 : 1; document.version++;
      const marks = [...input.matchAll(/\|/g)].map((m, i) => m.index - i);
      editor.selections = [];
      for (let i = 0; i < marks.length; i += 2) {
        const start = document.positionAt(marks[i]), end = document.positionAt(marks[i + 1] ?? marks[i]);
        editor.selections.push({ start, end, isEmpty: start.compareTo(end) === 0 });
      }
    },
    run: (name) => commands[`commentFormat.${name}`](editor),
    clipboard: () => clipboard,
    external: (text) => { clipboard = text; },
    failWrite: () => { failWrite = true; }, rejectEdit: () => { rejectEdit = true; },
  };
}

for (const [source, sourceLanguage, destination, destinationLanguage, expected] of [
  ['/**\n * |first\n *   second|\n */', 'javascript', '# |', 'python', '# first\n#   second'],
  ['|// first\n// second|', 'javascript', '/**\n * |\n */', 'typescript', '/**\n * first\n * second\n */'],
  ['|/**\n * first\n * second\n */|', 'javascript', '<!-- | -->', 'html', '<!-- first\n     second -->'],
  ['|//! first\n//! second|', 'rust', '// |', 'javascript', '// first\n// second'],
  ['/** |first\n * second|\n */', 'javascript', '# |', 'python', '# first\n# second'],
]) test(`copy provenance translates ${sourceLanguage} to ${destinationLanguage}`, async () => {
  const h = session();
  h.set(source, sourceLanguage); await h.run('copy');
  h.set(destination, destinationLanguage); await h.run('paste');
  assert.equal(h.document.text, expected);
});

test('clipboard changes invalidate source provenance', async () => {
  const h = session(); h.set('|// first|'); await h.run('copy');
  h.external('# replacement'); h.set('// |'); await h.run('paste');
  assert.equal(h.document.text, '// # replacement');
});

test('copy without a selection copies the complete current line', async () => {
  const h = session(); h.set('before\n  // hel|lo\nafter'); await h.run('copy');
  assert.equal(h.clipboard(), '// hello\n');
  assert.equal(h.document.text, 'before\n  // hello\nafter');
});

test('CRLF documents retain their line endings', async () => {
  const h = session(); h.external('first\n\nsecond'); h.set('/**\r\n * |\r\n */');
  await h.run('paste');
  assert.equal(h.document.text, '/**\r\n * first\r\n *\r\n * second\r\n */');
});

test('a stale context cannot cut or overwrite the clipboard', async () => {
  let release;
  const h = session({ engine: { clipboard: () => new Promise((resolve) => { release = resolve; }) } });
  h.set('// |first|'); h.external('keep');
  const pending = h.run('cut'); await new Promise(setImmediate);
  h.set('// |changed|'); release({ lines: {}, ranges: [] }); await pending;
  assert.equal(h.document.text, '// changed'); assert.equal(h.clipboard(), 'keep');
});

test('moving the selection during a paste cancels the edit', async () => {
  let release;
  const h = session({ engine: { clipboard: () => new Promise((resolve) => { release = resolve; }) } });
  h.set('// |first'); h.external('replacement');
  const pending = h.run('paste'); await new Promise(setImmediate);
  h.editor.selections = []; release({ lines: {}, ranges: [] }); await pending;
  assert.equal(h.document.text, '// first');
});

test('helper failure preserves indentation-aware clipboard operations', async () => {
  const h = session({ engine: {
    clipboard: async () => { throw new Error('helper unavailable'); },
    clipboardText: async () => { throw new Error('helper unavailable'); },
  } });
  h.set('  |'); h.external('first\nsecond'); await h.run('paste');
  assert.equal(h.document.text, '  first\n  second'); assert.ok(h.errors.length);
});

test('a failed clipboard write never deletes source text', async () => {
  const h = session(); h.set('/**\n * |first|\n */'); h.failWrite();
  await assert.rejects(h.run('cut'), /clipboard unavailable/);
  assert.equal(h.document.text, '/**\n * first\n */');
});

test('a single external star bullet is preserved inside JSDoc', async () => {
  assert.equal(await paste('/**\n * |\n */', '* a bullet', 'javascript'), '/**\n * * a bullet\n */');
});

test('source provenance preserves markers copied from a string', async () => {
  const h = session(); h.set('const value = `\n|// first\n// second|\n`;'); await h.run('copy');
  h.set('// |'); await h.run('paste');
  assert.equal(h.document.text, '// // first\n// // second');
});

test('multiple copied selections preserve their relative comment indentation', async () => {
  const h = session(); h.set('//   |first|\n//     |second|'); await h.run('copy');
  assert.equal(h.clipboard(), '// first\n//   second');
  h.set('# |', 'python'); await h.run('paste');
  assert.equal(h.document.text, '# first\n#   second');
});

test('copying a CRLF comment retains its line endings', async () => {
  const h = session(); h.set('// |first\r\n// second|'); await h.run('copy');
  assert.equal(h.clipboard(), '// first\r\n// second');
});

test('legacy comment selection pastes keep the established line markers', async () => {
  assert.equal(await paste('# |remove\n# remove|existing', 'first\nsecond', 'yaml'), '# first\n# secondexisting');
});

test('language configuration changes cancel pending clipboard operations', async () => {
  let release;
  let language = { scanner: 'javascript' };
  const h = session({ languageFor: () => language, engine: {
    clipboard: () => new Promise((resolve) => { release = resolve; }),
  } });
  h.set('// |first|'); h.external('keep');
  const pending = h.run('cut'); await new Promise(setImmediate);
  language = { scanner: 'python' }; release({ lines: {}, ranges: [] }); await pending;
  assert.equal(h.document.text, '// first'); assert.equal(h.clipboard(), 'keep');
});

test('clipboard commands work through the persistent shared engine with block formatting disabled', async () => {
  const { LiveFormatter } = require('./live/live-formatter');
  const formatter = new LiveFormatter(binary);
  const configured = Object.fromEntries(Object.entries(languages).map(([id, language]) =>
    [id, { ...language, blockComments: false }]));
  configured.custom = { ...configured.sql, scanner: 'mysql' };
  const languageFor = (document) => configured[document.languageId];
  const shared = new CommentEngine(formatter, languageFor);
  try {
    const h = session({ engine: shared, languageFor });
    h.set('/**\n * |🙂 first\n *   second|\n */'); await h.run('copy');
    h.set('# |', 'custom'); await h.run('paste');
    assert.equal(h.document.text, '# 🙂 first\n#   second');
    h.external('first\nsecond'); h.set('/**\n * |\n */'); await h.run('paste');
    assert.equal(h.document.text, '/**\n * first\n * second\n */');
  } finally { formatter.dispose(); shared.dispose(); }
});

test('a queued cut cannot act on a later selection', async () => {
  let release;
  const h = session({ engine: { clipboard: () => new Promise((resolve) => { release = resolve; }) } });
  h.set('// |first|'); h.external('keep');
  const copying = h.run('copy'); await new Promise(setImmediate);
  const cutting = h.run('cut');
  h.set('// |later|'); release({ lines: {}, ranges: [] });
  await copying; await cutting;
  assert.equal(h.document.text, '// later'); assert.equal(h.clipboard(), 'keep');
});

test('rapid pastes run in order at the cursor left by the preceding paste', async () => {
  let release;
  let calls = 0;
  const h = session({ engine: { clipboard: async (document) => {
    if (calls++ === 0) await new Promise((resolve) => { release = resolve; });
    return engine.clipboard(document);
  } } });
  h.external('first\nsecond'); h.set('// |');
  const first = h.run('paste'); await new Promise(setImmediate);
  const second = h.run('paste'), third = h.run('paste');
  release(); await Promise.all([first, second, third]);
  assert.equal(h.document.text, '// first\n// secondfirst\n// secondfirst\n// second');
  assert.equal(h.editCount(), 3);
  assert.deepEqual(Array.from(h.editor.selections, ({ start }) => [start.line, start.character]), [[3, 9]]);
  assert.deepEqual(h.errors, []);
});

test('rapid pastes advance every cursor after replacing selections', async () => {
  const h = session(); h.external('x'); h.set('a |old| b\nc |old| d', 'plaintext');
  await Promise.all([h.run('paste'), h.run('paste'), h.run('paste')]);
  assert.equal(h.document.text, 'a xxx b\nc xxx d');
  assert.equal(h.editCount(), 3);
  assert.deepEqual(Array.from(h.editor.selections, ({ start }) => [start.line, start.character]),
    [[0, 5], [1, 5]]);
});

test('pastes queued behind a cut use its clipboard and resulting document', async () => {
  let release;
  let calls = 0;
  const h = session({ engine: { clipboard: async (document) => {
    if (calls++ === 0) await new Promise((resolve) => { release = resolve; });
    return engine.clipboard(document);
  } } });
  h.external('previous clipboard'); h.set('|first\nsecond');
  const cut = h.run('cut'); await new Promise(setImmediate);
  const first = h.run('paste'), second = h.run('paste');
  release(); await Promise.all([cut, first, second]);
  assert.equal(h.clipboard(), 'first\n');
  assert.equal(h.document.text, 'first\nfirst\nsecond');
  assert.equal(h.editCount(), 3);
  assert.deepEqual(h.errors, []);
});

test('a queued paste is cancelled when the user changes the selection', async () => {
  let release;
  const h = session({ engine: { clipboard: () => new Promise((resolve) => { release = resolve; }) } });
  h.external('replacement'); h.set('// |first');
  const first = h.run('paste'); await new Promise(setImmediate);
  const second = h.run('paste');
  h.editor.selections = []; release({ lines: {}, ranges: [] });
  await Promise.all([first, second]);
  assert.equal(h.document.text, '// first'); assert.equal(h.editCount(), 0);
});

test('a queued paste is cancelled when the user edits the document', async () => {
  let release;
  const h = session({ engine: { clipboard: () => new Promise((resolve) => { release = resolve; }) } });
  h.external('replacement'); h.set('// |first');
  const first = h.run('paste'); await new Promise(setImmediate);
  const second = h.run('paste');
  h.document.text = '// changed'; h.document.version++;
  release({ lines: {}, ranges: [] }); await Promise.all([first, second]);
  assert.equal(h.document.text, '// changed'); assert.equal(h.editCount(), 0);
});

for (const [name, input, clipboard, language, expected] of [
  ['two differently indented regions', '// |first\n  // second|tail', 'first\nsecond', 'javascript', '// first\n// secondtail'],
  ['three differently indented regions', '  // before |first\n// middle\n    // second|tail', 'first\nsecond\n', 'javascript', '  // before first\n  // second\n  // tail'],
  ['Python regions', '# |first\n  # second|tail', '# replacement\n# next', 'python', '# # replacement\n# # nexttail'],
  ['Rust documentation regions', '//! |first\n  //! second|tail', '//! replacement\n//! next', 'rust', '//! //! replacement\n//! //! nexttail'],
  ['intervening code', '// |first\nconst value = 1;\n// second|tail', 'first\nsecond', 'javascript', '// first\n// secondtail'],
  ['intervening blank physical line', '// |first\n\n// second|tail', 'first\nsecond', 'javascript', '// first\n// secondtail'],
  ['different markers', '// |first\n/// second|tail', 'first\nsecond', 'javascript', '// first\n// secondtail'],
  ['different block containers', '/**\n * |first\n */\n/**\n * second|tail\n */', 'first\nsecond', 'javascript', '/**\n * first\n * secondtail\n */'],
  ['external Markdown bullets', '/**\n * |\n */', '* first bullet\n* second bullet', 'javascript', '/**\n * * first bullet\n * * second bullet\n */'],
  ['complete external JSDoc stays literal', '/**\n * |\n */', '/**\n * * first bullet\n * * second bullet\n */', 'javascript', '/**\n * /**\n *  * * first bullet\n *  * * second bullet\n *  */\n */'],
]) test(`compatible comment replacements and star preservation: ${name}`, async () => {
  assert.equal(await paste(input, clipboard, language), expected);
});

test('known JSDoc body decoration is removed while its Markdown bullets survive', async () => {
  const h = session();
  h.set('/**\n * |* first bullet\n * * second bullet|\n */'); await h.run('copy');
  assert.equal(h.clipboard(), '* * first bullet\n* * second bullet');
  h.set('/**\n * |\n */'); await h.run('paste');
  assert.equal(h.document.text, '/**\n * * first bullet\n * * second bullet\n */');
});

test('copied comment text replaces compatible regions without losing the final suffix', async () => {
  const h = session();
  h.set('# |new first\n# new second|', 'python'); await h.run('copy');
  h.set('// before |old first\n  // old second| after'); await h.run('paste');
  assert.equal(h.document.text, '// before new first\n// new second after');
});

for (const [name, input, expected] of [
  ['tabs and a deeper final indent', '|\txxx\n\tyyy\n\t\t|zzz', '\tzzz'],
  ['spaces and an end within indentation', '|  first\n |   last', '  last'],
  ['single line', '  |fir|st', '  st'],
  ['explicit column zero', '|    fir|st', '    st'],
  ['end at next line start', '  |first\n|    last', '    last'],
  ['end at line end', '  |first|\nafter', '\nafter'],
  ['mid-prose selection', '  first |part\n    sec|ond', '  first ond'],
  ['mixed comments and code', '  |first\n// middle\n    las|t', '  t'],
]) test(`partial code cut preserves the first indentation: ${name}`, async () => {
  const h = session(); h.set(input); await h.run('cut');
  assert.equal(h.document.text, expected);
});

for (const [name, source, from, destination, to, expected] of [
  ['Python to JavaScript', '# |First.\n# Second.|', 'python', '    |', 'javascript', '    // First.\n    // Second.'],
  ['JavaScript to Python', '// |First.\n// Second.|', 'javascript', '  |', 'python', '  # First.\n  # Second.'],
  ['Python to SQL', '# |First.\n# Second.|', 'python', '|', 'sql', '-- First.\n-- Second.'],
  ['Python to CSS', '# |First.\n# Second.|', 'python', '  |', 'css', '  /* First. */\n  /* Second. */'],
  ['Python to HTML', '# |First.\n# Second.|', 'python', '  |', 'html', '  <!-- First. -->\n  <!-- Second. -->'],
  ['Python to XML', '# |First.\n# Second.|', 'python', '  |', 'xml', '  <!-- First. -->\n  <!-- Second. -->'],
  ['JavaScript to TOML', '// |First.\n// Second.|', 'javascript', '  |', 'toml', '  # First.\n  # Second.'],
  ['JavaScript to YAML', '// |First.\n// Second.|', 'javascript', '  |', 'yaml', '  # First.\n  # Second.'],
  ['embedded JavaScript', '# |First.\n# Second.|', 'python', '<script>\n  |\n</script>', 'html', '<script>\n  // First.\n  // Second.\n</script>'],
  ['embedded CSS', '# |First.\n# Second.|', 'python', '<style>\n  |\n</style>', 'html', '<style>\n  /* First. */\n  /* Second. */\n</style>'],
  ['paragraphs and body indentation', '# |First.\n#\n#   Nested.|', 'python', '|', 'javascript', '// First.\n//\n//   Nested.'],
  ['Markdown retains the copied markers', '# |First.\n# Second.|', 'python', '|', 'markdown', '# First.\n# Second.'],
  ['template literal is not code', '# |First.\n# Second.|', 'python', 'const value = `\n  |\n`;', 'javascript', 'const value = `\n  # First.\n  # Second.\n`;'],
  ['Python multiline string is not code', '// |First.\n// Second.|', 'javascript', 'value = """\n  |\n"""', 'python', 'value = """\n  // First.\n  // Second.\n"""'],
  ['HTML literal text is not code', '# |First.\n# Second.|', 'python', '<textarea>\n  |\n</textarea>', 'html', '<textarea>\n  # First.\n  # Second.\n</textarea>'],
  ['code-looking markers remain code', 'const value = `\n|# First.\n# Second.|\n`;', 'javascript', '|', 'javascript', '# First.\n# Second.'],
  ['mid-line insertion retains ordinary handling', '# |First.\n# Second.|', 'python', 'const value = |', 'javascript', 'const value = # First.\n# Second.'],
  ['unselected code suffix is not commented out', '# |First.\n# Second.|', 'python', '  |run();', 'javascript', '  # First.\n  # Second.run();'],
]) test(`remembered comments on blank destination lines: ${name}`, async () => {
  const h = session(); h.set(source, from); await h.run('copy');
  h.set(destination, to); await h.run('paste');
  assert.equal(h.document.text, expected);
});

for (const [name, source, destination, to, expected] of [
  ['before-marker indentation', '  # |first\n    # second|', '    // |', 'javascript', '    // first\n      // second'],
  ['both indentation layers', '  #   |first\n    #     second|', '// |', 'javascript', '// first\n  //   second'],
  ['least indentation is on the second line', '    # |first\n  # second|', '    // |existing', 'javascript', '      // first\n    // secondexisting'],
  ['cursor within prose', '    # |first\n  # second|', '// before |after', 'javascript', '  // before first\n// secondafter'],
  ['marker-only paragraph', '  # |first\n    #\n  # second|', '// |', 'javascript', '// first\n  //\n// second'],
  ['blank target maps the least marker indentation', '    # |first\n  # second|', '    |', 'javascript', '      // first\n    // second'],
  ['block body marker indentation', '  # |first\n    # second|', '/**\n * |\n */', 'javascript', '/**\n * first\n   * second\n */'],
  ['raw tabs', '\t# |first\n\t\t# second|', '\t// |', 'javascript', '\t// first\n\t\t// second'],
]) test(`comment marker and body indentation remain independent: ${name}`, async () => {
  const h = session(); h.set(source, 'python'); await h.run('copy');
  h.set(destination, to); await h.run('paste');
  assert.equal(h.document.text, expected);
});

test('untracked marker-looking text retains its literal indentation inside a comment', async () => {
  assert.equal(await paste('    // |existing', '  // first\n    // second', 'javascript'),
    '    //   // first\n    //     // secondexisting');
});

test('cut remembers comment provenance for a blank line in another language', async () => {
  const h = session(); h.set('  # |First.\n  # Second.|', 'python'); await h.run('cut');
  assert.equal(h.document.text, ''); assert.equal(h.clipboard(), '# First.\n# Second.');
  h.set('    |', 'javascript'); await h.run('paste');
  assert.equal(h.document.text, '    // First.\n    // Second.');
});

test('ordinary code cut and paste preserve their respective indentation contexts', async () => {
  const h = session(); h.set('|\txxx\n\tyy|y'); await h.run('cut');
  assert.equal(h.document.text, '\ty'); assert.equal(h.clipboard(), 'xxx\nyy');
  h.set('\t\t|'); await h.run('paste');
  assert.equal(h.document.text, '\t\txxx\n\t\tyy');
});

test('CRLF and tabs survive default marker conversion', async () => {
  const h = session(); h.set('\t# |First.\r\n\t\t#   Second.|', 'python'); await h.run('copy');
  h.set('\t|\r\n', 'javascript'); await h.run('paste');
  assert.equal(h.document.text, '\t// First.\r\n\t\t//   Second.\r\n');
});

test('an unsuccessful syntax probe falls back to literal indentation-aware paste', async () => {
  const h = session({ engine: {
    clipboard: (document) => engine.clipboard(document),
    clipboardText: async () => { throw new Error('probe unavailable'); },
  } });
  h.set('# |First.|', 'python'); await h.run('copy');
  h.set('  |', 'javascript'); await h.run('paste');
  assert.equal(h.document.text, '  # First.'); assert.ok(h.errors.includes('probe unavailable'));
});

test('a final bare comment marker remains distinct from a trailing newline', async () => {
  const h = session(); h.set('# |First.\n#|', 'python'); await h.run('copy');
  h.set('|', 'javascript'); await h.run('paste');
  assert.equal(h.document.text, '// First.\n//');
  h.set('# |First.\n#\n|', 'python'); await h.run('copy');
  h.set('|', 'javascript'); await h.run('paste');
  assert.equal(h.document.text, '// First.\n//\n');
});

test('comment-only copied lines retain spacing before an existing suffix', async () => {
  const h = session(); h.set('# |First.\n#|', 'python'); await h.run('copy');
  h.set('// |existing'); await h.run('paste');
  assert.equal(h.document.text, '// First.\n// existing');
});

for (const [name, destination, expected] of [
  ['column zero', '|    // existing', '    // first\n    // second\n    // existing'],
  ['inside indentation', '  |  // existing', '    // first\n    // second\n    // existing'],
  ['inside the marker', '    /|/ existing', '    // first\n    // secondexisting'],
  ['before the gap', '    //| existing', '    // first\n    // secondexisting'],
  ['inside the gap', '    // |  existing', '    //   first\n    //   secondexisting'],
  ['inside prose', '    // before |after', '    // before first\n    // secondafter'],
  ['selection ending inside a marker', '// |old\n  /|/ existing', '// first\n// second/ existing'],
  ['block opening marker', '/|** existing */', '/** first\n * secondexisting */'],
  ['block body indentation', '/**\n| * existing\n */', '/**\n * first\n * secondexisting\n */'],
]) test(`comment paste preserves destination syntax around the cursor: ${name}`, async () => {
  const h = session(); h.set('# |first\n# second|', 'python'); await h.run('copy');
  h.set(destination, 'javascript'); await h.run('paste');
  assert.equal(h.document.text, expected);
});

test('mixed selections use ordinary code normalisation rather than expanding through a comment marker', async () => {
  const h = session(); h.set('  // |hello\n  wo|rld'); await h.run('cut');
  assert.equal(h.clipboard(), 'hello\n  wo');
  assert.equal(h.document.text, '  // rld');
  h.set('    |'); await h.run('paste');
  assert.equal(h.document.text, '    hello\n      wo');
});

for (const [name, source, from, destination, to, expected] of [
  ['at the first slash', '# |first\n# second|', 'python', '    |// existing', 'javascript', '    // first\n    // second\n    // existing'],
  ['after the last slash', '# |first\n# second|', 'python', '    //| existing', 'javascript', '    // first\n    // secondexisting'],
  ['within the slash marker', '# |first\n# second|', 'python', '    /|/ existing', 'javascript', '    // first\n    // secondexisting'],
  ['one pasted line', '# |first|', 'python', '|// existing', 'javascript', '// first\n// existing'],
  ['copied trailing newline', '# |first\n# second\n|', 'python', '|// existing', 'javascript', '// first\n// second\n// existing'],
  ['final marker-only line', '# |first\n#|', 'python', '|// existing', 'javascript', '// first\n//\n// existing'],
  ['relative marker and body indentation', '  #   |first\n    #     second|', 'python', '  |  // existing', 'javascript', '    // first\n      //   second\n    // existing'],
  ['first source marker is deeper', '    # |first\n  # second|', 'python', '|    // existing', 'javascript', '      // first\n    // second\n    // existing'],
  ['Python marker', '// |first\n// second|', 'javascript', '  |# existing', 'python', '  # first\n  # second\n  # existing'],
  ['Rust documentation marker', '# |first\n# second|', 'python', '|//! existing', 'rust', '//! first\n//! second\n//! existing'],
  ['selection preserves the destination comment context', '# |first\n# second|', 'python', '|    // old|existing', 'javascript', '    // first\n    // secondexisting'],
  ['CRLF and tabs', '# |first\r\n# second|', 'python', '\t|// existing\r\nnext();', 'javascript', '\t// first\r\n\t// second\r\n\t// existing\r\nnext();'],
]) test(`pasting before a line-comment marker inserts above: ${name}`, async () => {
  const h = session(); h.set(source, from); await h.run('copy');
  h.set(destination, to); await h.run('paste');
  assert.equal(h.document.text, expected);
});

test('an empty clipboard does not create an extra comment line before a marker', async () => {
  const h = session(); h.external(''); h.set('|    // existing'); await h.run('paste');
  assert.equal(h.document.text, '    // existing');
});

test('external text pasted before a marker leaves the existing comment on its own line', async () => {
  assert.equal(await paste('|  // existing', 'first\nsecond', 'javascript'),
    '  first\n  second\n  // existing');
});

const replacementSources = [
  { name: 'comments', source: '  # |first\n  # second|', language: 'python' },
  { name: 'code', source: '  |first();\n    second();|', language: 'javascript' },
  { name: 'mixed code and comments', source: '  |run();\n  // source note|', language: 'javascript' },
  { name: 'untracked clipboard', external: '// first\n// second' },
];
const replacementDestinations = [
  ['mixed selection leaves a comment body', '// before |old\nrun();|after'],
  ['whole comment retains its prefix', '|// old comment|', '// |'],
  ['removing a marker leaves code', '|// |run();'],
  ['code remains on both sides', 'before |old\n// old comment| after'],
  ['deleting a string opener exposes a comment', '|const value = `\n|// existing'],
  ['deleting a quote leaves a string context', 'const value = `before|`;\n|// existing'],
  ['whole block becomes a blank code line', '|/** old comment */|'],
  ['partial delimiters join into a line comment', '/|** old *|/existing'],
  ['replacing a preceding comment retains its prefix', '|// remove\n|  // existing', '// |// existing'],
  ['selection ends at the next line start', '// |old\n|// existing'],
  ['Unicode before the selection', '// 🙂 before |old\nrun();|after'],
  ['CRLF before and inside selection', '// header\r\n// |old\r\nrun();|after'],
  ['cursor is before a marker after deletion', '  |old text|// existing'],
  ['later lines establish the common indentation', '    |old\n// old|', '|'],
  ['closing delimiter remains selected in part', '/**\n * before |old\n * next*|/after'],
];

for (const source of replacementSources) for (const [name, target, normalised] of replacementDestinations) {
  test(`selection replacement uses the destination context: ${source.name}; ${name}`, async () => {
    const direct = session(), reference = session();
    for (const h of [direct, reference]) {
      if (source.source) {
        h.set(source.source, source.language); await h.run('copy');
      } else h.external(source.external);
    }
    direct.set(target);
    const first = target.indexOf('|'), last = target.indexOf('|', first + 1);
    reference.set(normalised ?? target.slice(0, first + 1) + target.slice(last + 1));
    const editsBefore = direct.editCount();
    await direct.run('paste'); await reference.run('paste');
    assert.equal(direct.document.text, reference.document.text);
    assert.deepEqual(Array.from(direct.editor.selections, ({ start }) => [start.line, start.character]),
      Array.from(reference.editor.selections, ({ start }) => [start.line, start.character]));
    assert.ok(direct.editCount() - editsBefore <= 1, 'replacement must be a single atomic edit');
    assert.deepEqual(direct.errors, []);
  });
}

for (const [name, source, expected] of [
  ['code', '  |first();\n    second();|', '    first();\n      second();\n    // existing'],
  ['mixed', '  |run();\n  // source note|', '    run();\n    // source note\n    // existing'],
  ['comments', '  # |first\n  # second|', '    // first\n    // second\n    // existing'],
]) test(`before a marker respects source classification: ${name}`, async () => {
  const h = session(); h.set(source, name === 'comments' ? 'python' : 'javascript'); await h.run('copy');
  h.set('  |  // existing'); await h.run('paste');
  assert.equal(h.document.text, expected);
});

test('untracked complete comments remain raw rather than being inferred from their appearance', async () => {
  const h = session(); h.external('// first\n// second'); h.set('# |', 'python'); await h.run('paste');
  assert.equal(h.document.text, '# // first\n# // second');
});

test('an empty clipboard deletes a selection without applying cut indentation rules', async () => {
  const h = session(); h.external(''); h.set('|\txxx\n\tyyy\n\t\t|zzz'); await h.run('paste');
  assert.equal(h.document.text, 'zzz'); assert.equal(h.editCount(), 1);
  assert.deepEqual(Array.from(h.editor.selections, ({ start }) => [start.line, start.character]), [[0, 0]]);
});

test('multiple selections use one shared post-deletion snapshot and one undo step', async () => {
  const direct = session(), reference = session();
  for (const h of [direct, reference]) h.external('new\nnext');
  direct.set('// |old\nrun();|after\nconst x = |oldValue|;');
  reference.set('// ||after\nconst x = ||;');
  await direct.run('paste'); await reference.run('paste');
  assert.equal(direct.document.text, '// new\n// nextafter\nconst x = new\nnext;');
  assert.equal(direct.document.text, reference.document.text);
  assert.deepEqual(Array.from(direct.editor.selections, ({ start }) => [start.line, start.character]),
    Array.from(reference.editor.selections, ({ start }) => [start.line, start.character]));
  assert.equal(direct.editCount(), 1);
  assert.equal(direct.editOptions()[0].undoStopBefore, true);
  assert.equal(direct.editOptions()[0].undoStopAfter, true);
});

test('adjacent selections collapse to one paste cursor after ordinary deletion', async () => {
  const h = session(); h.external('replacement'); h.set('|first||second|'); await h.run('paste');
  assert.equal(h.document.text, 'replacement'); assert.equal(h.editor.selections.length, 1);
});

test('multiple insertions before markers keep intervening source lines intact', async () => {
  const h = session(); h.external('run();'); h.set('  ||// first\nkeep();\n    ||// second'); await h.run('paste');
  assert.equal(h.document.text, '  run();\n  // first\nkeep();\n    run();\n    // second');
  assert.equal(h.editCount(), 1);
});

test('stale post-deletion analysis cannot delete the real selection', async () => {
  let release;
  const h = session({ engine: { clipboardText: () => new Promise((resolve) => { release = resolve; }) } });
  h.external('replacement'); h.set('before |selected| after');
  const pending = h.run('paste'); await new Promise(setImmediate);
  assert.equal(h.document.text, 'before selected after'); assert.equal(h.editCount(), 0);
  h.set('keep |this'); release({ lines: {}, ranges: [] }); await pending;
  assert.equal(h.document.text, 'keep this'); assert.equal(h.editCount(), 0);
});

test('a rejected combined edit leaves the selected text intact', async () => {
  const h = session(); h.external('replacement'); h.set('before |selected| after'); h.rejectEdit();
  await h.run('paste');
  assert.equal(h.document.text, 'before selected after');
});

for (const [name, input, language = 'javascript'] of [
  ['JSON settings', '|  "dropdown.border": "#6c7086",  // Default: "#cba6f7"\n  "inputOption.activeBackground":"#585b70",  // Default: "#585b70"\n  "inputOption.activeBorder": "#cba6f7", // Default: "#cba6f7"\n  "focusBorder": "#9399b2",  // Default: "#cba6f7"|', 'jsonc'],
  ['code from column zero', '|  first();\n    second();|'],
  ['code from within indentation', ' | first();\n    second();|'],
  ['code from the first text character', '  |first();\n    second();|'],
  ['code with the least indentation on a later line', '|    nested();\n  outer();|'],
  ['code whose baseline precedes the selection start', '   | nested();\n  outer();|'],
  ['code starting at text deeper than its baseline', '    |nested();\n  outer();|'],
  ['code with blank lines', '|  first();\n\n    second();|'],
  ['code starting with a blank line', '|\n  first();\n    second();|'],
  ['code starting with a whitespace-only line', '|   \n  first();\n    second();|'],
  ['code with a trailing newline', '|  first();\n    second();\n|following();'],
  ['code before an unselected indented line', '|  first();\n    second();\n|    following();'],
  ['code before an unselected comment', '|  first();\n    second();\n|    // following'],
  ['tabs and CRLF', '\t|\tfirst();\r\n\tsecond();|\r\nfollowing();'],
  ['mixed code and comments', '|  first();\n    // second|'],
  ['comment-looking text in a string', 'const value = `\n|  // first\n    // second|\n`;'],
  ['line comments from column zero', '|  //   first\n    //     second|'],
  ['line comments from inside a marker', '  /|/   first\n    //     second|'],
  ['line comments from inside separator whitespace', '  // |  first\n    //     second|'],
  ['line comments from the body boundary', '  //   |first\n    //     second|'],
  ['independent comment indentation baselines', '|    //     first\n  //   second|'],
  ['comment baselines preceding the selection start', '    //    | first\n  //   second|'],
  ['marker-only comment line', '|  //   first\n  //\n    //     second|'],
  ['initial marker-only comment line', '|  //\n  //   first\n    //     second|'],
  ['initial marker-only line with deeper indentation', '|    //\n  //   first\n    //     second|'],
  ['comment before unselected code', '|  // first\n  // second\n|run();'],
  ['comment before an unselected comment', '|  // first\n  // second\n|    // following'],
  ['CRLF comment before unselected code', '|\t// first\r\n\t// second\r\n|run();'],
  ['Python comments', '|  #   first\n    #     second|', 'python'],
  ['Rust documentation comments', '|  //!   first\n    //!     second|', 'rust'],
  ['legacy comment syntax', '|  #   first\n    #     second|', 'yaml'],
  ['comments with tabs and CRLF', '\t|\t//\t\tfirst\r\n\t//\tsecond|'],
  ['block body from column zero', '  /**\n|   *   first\n     *     second|\n   */'],
  ['block body from its text boundary', '  /**\n   *   |first\n     *     second|\n   */'],
  ['block body with independent baselines', '  /**\n|     *    first\n   *  second|\n   */'],
  ['unselected block opener and closer', '  /** |first\n   * second|\n   */'],
  ['inline block body', '  /* |first| */'],
  ['HTML comment body', '  <!--\n|    first\n      second|\n  -->', 'html'],
]) test(`copying and replacing preserves destination indentation: ${name}`, async () => {
  const h = session(); h.set(input, language);
  const original = h.document.text;
  await h.run('copy'); await h.run('paste');
  assert.equal(h.document.text, original);
  assert.deepEqual(h.errors, []);
});

for (const [name, destination, clipboard, expected, language = 'javascript'] of [
  ['untracked text keeps its own indentation', '|  old\n  text|', '  new\n  text', '    new\n    text'],
  ['external text replaces a comment body', '|  //   old\n    //     text|', 'new\ntext', '  //   new\n  //   text'],
  ['external marker-looking text stays literal', '|  //   old\n  //   text|', '# new\n# text', '  //   # new\n  //   # text'],
  ['partial comment suffix survives', '|    //     old\n  //   te|xt', 'new\ntext', '  //   new\n  //   textxt'],
  ['mid-code selection keeps ordinary replacement', '  before |old\n    text| after', 'new\ntext', '  before new\ntext after'],
  ['mid-comment selection keeps ordinary replacement', '    // before |old\n  // text| after', 'new\ntext', '    // before new\n    // text after'],
  ['whitespace selection stays literal', '|  |existing', 'new', 'newexisting'],
  ['whitespace-only multi-line selection stays literal', '|  \n  |existing', 'new', 'newexisting'],
  ['prefix-only comment selection still removes its marker', '|  // |existing', 'new', '  newexisting'],
  ['a whole block keeps normal comment conversion', '|  /** first\n   * second\n   */|', 'new\ntext', '  new\n  text'],
  ['an empty clipboard removes indentation', '|  // old\n  // text|', '', ''],
]) test(`replacement normalisation boundaries: ${name}`, async () => {
  const h = session(); h.external(clipboard); h.set(destination, language); await h.run('paste');
  assert.equal(h.document.text, expected);
  assert.deepEqual(h.errors, []);
});

test('normalised comment replacement adopts the destination syntax and both indentation baselines', async () => {
  const h = session(); h.set('    #     |first\n  #   second|', 'python'); await h.run('copy');
  h.set('|      //!      old\n    //!    text|', 'rust'); await h.run('paste');
  assert.equal(h.document.text, '      //!      first\n    //!    second');
  assert.deepEqual(h.errors, []);
});

test('normalised code and comment replacements share one edit and preserve every cursor', async () => {
  const h = session(); h.external('new\nnext');
  h.set('|    old\n  text|\nkeep();\n|    //     old\n  //   text|');
  await h.run('paste');
  assert.equal(h.document.text, '  new\n  next\nkeep();\n  //   new\n  //   next');
  assert.deepEqual(Array.from(h.editor.selections, ({ start }) => [start.line, start.character]), [[1, 6], [4, 11]]);
  assert.equal(h.editCount(), 1);
  assert.equal(h.editOptions()[0].undoStopBefore, true);
  assert.equal(h.editOptions()[0].undoStopAfter, true);
  assert.deepEqual(h.errors, []);
});

test('stale original syntax analysis cannot replace the real selection', async () => {
  let release;
  const h = session({ engine: { clipboard: () => new Promise((resolve) => { release = resolve; }) } });
  h.external('new'); h.set('|  old|');
  const pending = h.run('paste'); await new Promise(setImmediate);
  h.set('  |keep'); release({ lines: {}, ranges: [] }); await pending;
  assert.equal(h.document.text, '  keep'); assert.equal(h.editCount(), 0);
});

const partialCommentParagraph = [
  'Open with cmd+shift+v.',
  'The shortcut is a Carbon key code (9 = V) plus modifiers summed (cmd = 256, shift = 512, alt =',
  '2048, ctrl = 4096).',
];
for (const language of ['bash', 'python']) for (const [name, destination, target, prefix, suffix = ''] of [
  ['blank line', '|', language, '# '],
  ['indented blank line', '    |', language, '    # '],
  ['existing comment', '# before |after', language, '# ', 'after'],
  ['another language', '|', 'javascript', '// '],
  ['block-comment body', '/**\n * |\n */', 'javascript', ' * ', '\n */'],
  ['selected comment body', '|  # old\n  # text|', language, '  # '],
]) test(`mid-prose comment copy preserves the paragraph margin: ${language}; ${name}`, async () => {
  const h = session();
  h.set("  # Writing Maccy's preferences requires Full Disk Access, as with Safari. |"
    + partialCommentParagraph.join('\n  # ') + '|', language);
  await h.run('copy');
  assert.equal(h.clipboard(), partialCommentParagraph.join('\n  # '));
  h.set(destination, target); await h.run('paste');
  let expected = partialCommentParagraph.map((line) => prefix + line).join('\n') + suffix;
  if (name === 'existing comment') expected = expected.replace('# Open', '# before Open');
  if (name === 'block-comment body') expected = '/**\n' + expected;
  assert.equal(h.document.text, expected);
  assert.deepEqual(h.errors, []);
});

for (const [name, source, language, destination, target, expected] of [
  ['relative body indentation', '  #   before |first\n  #     second\n  #   third|', 'python', '|', 'python', '# first\n#   second\n# third'],
  ['first body has deeper indentation', '  #     before |first\n  #   second|', 'python', '|', 'python', '#   first\n# second'],
  ['relative marker indentation', '    # before |first\n  # second|', 'python', '|', 'python', '  # first\n# second'],
  ['block decoration and Markdown bullets', '/**\n * before |first\n * * second\n * third|\n */', 'javascript', '|', 'python', '# first\n# * second\n# third'],
  ['block opening line', '/** before |first\n * second|\n */', 'javascript', '|', 'python', '# first\n# second'],
  ['single-line selection', '# before |first| after', 'python', '|', 'python', '# first'],
  ['zero source separator', '#before |first\n#second|', 'python', '|', 'python', '# first\n# second'],
  ['selected whitespace inside prose', '# before| first\n# second|', 'python', '|', 'python', '#  first\n# second'],
  ['tabs and CRLF', '\t#\tbefore |first\r\n\t#\t\tsecond|', 'python', '\t|\r\n', 'javascript', '\t// first\r\n\t// \tsecond\r\n'],
]) test(`mid-prose comment copy retains relative indentation: ${name}`, async () => {
  const h = session(); h.set(source, language); await h.run('copy');
  h.set(destination, target); await h.run('paste');
  assert.equal(h.document.text, expected);
  assert.deepEqual(h.errors, []);
});

test('mid-prose comment cut keeps its literal range and supplies a normalised paste margin', async () => {
  const h = session(); h.set('  # Before |first\n  # second| after', 'python'); await h.run('cut');
  assert.equal(h.document.text, '  # Before  after');
  assert.equal(h.clipboard(), 'first\n  # second');
  h.set('|', 'python'); await h.run('paste');
  assert.equal(h.document.text, '# first\n# second');
  assert.deepEqual(h.errors, []);
});
