const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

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
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'extension.js'), 'utf8'), context);
  context.module.exports.activate({ subscriptions: [] });
  let result = text;
  const editor = {
    selections,
    document: {
      languageId,
      getText: (range) => text.slice(offsetAt(range.start), offsetAt(range.end)),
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
    await assert.rejects(commands[`normalisedCopyPaste.${command}`](editor),
      /clipboard unavailable/);
  } else {
    await commands[`normalisedCopyPaste.${command}`](editor);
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
  ['cut starting in code keeps the final comment prefix',
    '  |code\n    //  nest|ed', 'javascript', '    //  ed'],
  ['Python comment', '  #   |hel|lo', 'python', '  #   lo'],
  ['SQL comment', '\t--  |hel|lo', 'sql', '\t--  lo'],
  ['explicit start of line', '|  // hel|lo', 'javascript', '  // lo'],
  ['end inside marker', '|  /|/  hello', 'javascript', '  //  hello'],
  ['end inside comment spacing', '|  // |  hello', 'javascript', '  //   hello'],
  ['end inside indentation', '| | // hello', 'javascript', '  // hello'],
  ['end at start of next line', '  // |first\n|  // second', 'javascript', '  // second'],
  ['end at end of line', '  // |hello|\nafter', 'javascript', '\nafter'],
  ['selection starts within text', '  // he|llo\n  // wo|rld', 'javascript', '  // herld'],
  ['last line is code', '  // |hello\n  wo|rld', 'javascript', 'rld'],
  ['unrecognized comment language', '  |// hel|lo', 'plaintext', 'lo'],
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
      commands: { registerTextEditorCommand: (name, fn) => { commands[name] = fn; } },
      env: { clipboard: { readText: async () => clipboard } },
    }),
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'extension.js'), 'utf8'), context);
  context.module.exports.activate({ subscriptions: [] });
  let result;
  await commands['normalisedCopyPaste.paste']({
    document: { languageId, lineAt: (i) => ({ text: text.split('\n')[i] }) },
    selections: [selection],
    edit: async (fn) => fn({ replace: (_range, replacement) => {
      result = text.slice(0, offset) + replacement
        + text.slice(endOffset < 0 ? offset : endOffset - 1);
    } }),
  });
  return result;
}

for (const [languageId, marker] of [['javascript', '//'], ['python', '#']]) {
  test(`${languageId}: trailing newline keeps existing text commented`, async () => {
    assert.equal(
      await paste(`  ${marker}   |existing explanation`, `${marker} first paragraph\n`, languageId),
      `  ${marker}   first paragraph\n  ${marker}   existing explanation`,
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
      `${marker} replacement\n${marker} existing explanation`,
    );
  });

  test(`${languageId}: end-of-line paste leaves no trailing marker`, async () => {
    assert.equal(await paste(`${marker} |`, `${marker} first\n`, languageId), `${marker} first\n`);
  });

  test(`${languageId}: paragraph breaks retain bare markers`, async () => {
    assert.equal(
      await paste(`${marker} |existing`, `${marker} first\n\n${marker} second\n`, languageId),
      `${marker} first\n${marker}\n${marker} second\n${marker} existing`,
    );
  });

  test(`${languageId}: paste without trailing newline adds no extra prefix`, async () => {
    assert.equal(
      await paste(`${marker} |existing`, `${marker} first `, languageId),
      `${marker} first existing`
    );
  });
}

test('paste into code preserves indentation without adding comment markers', async () => {
  assert.equal(
    await paste('  |existing', 'first\nsecond\n', 'javascript'),
    '  first\n  second\nexisting'
  );
});
