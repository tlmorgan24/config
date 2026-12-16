const { analyzed } = require("../test-support.test.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "actions.js"), "utf8");
const context = {
  module: { exports: {} },
  require: () => ({
    EndOfLine: { CRLF: 2 },
    workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
  }),
};
vm.runInNewContext(source, context);
const { planEnter, planBackspace, planTab } = context.module.exports;

function enter(input, languageId = "python", tabWidth = 4, planner = planEnter, freshItem = false) {
  const offset = input.indexOf("|");
  assert.ok(offset >= 0);
  const before = input.slice(0, offset).split("\n");
  const position = { line: before.length - 1, character: before.at(-1).length };
  const text = input.replace("|", "");
  const lines = text.split("\n");
  const doc = { languageId, eol: 1, lineCount: lines.length, lineAt: (i) => ({ text: lines[i] }) };
  const plan = planner(analyzed(doc, tabWidth), position, freshItem);
  if (!plan) return null;
  const edits = plan.edits.map((edit) => {
    const offsetAt = ([line, column]) =>
      lines.slice(0, line).reduce((n, text) => n + text.length + 1, column);
    return { start: offsetAt(edit.start), end: offsetAt(edit.end), text: edit.text };
  }).sort((a, b) => b.start - a.start);
  return edits.reduce((result, edit) =>
    result.slice(0, edit.start) + edit.text + result.slice(edit.end), text);
}

function freshEnter(input, languageId = "python") {
  return enter(input, languageId, 4, planEnter, true);
}

for (const language of ["go", "javascript", "typescript", "javascriptreact", "typescriptreact",
  "jsonc", "c", "cpp", "csharp", "java", "rust", "kotlin", "css", "sql"]) {
  test(`${language} block Enter and Backspace preserve delimiters and region boundaries`, () => {
    assert.equal(enter("/**|\n */", language), "/**\n * \n */");
    assert.equal(enter("/*|\n */", language), "/*\n   \n */");
    assert.equal(enter("/**\n * 1. first|\n * 2. second\n */\n/**\n * 1. separate\n */", language),
      "/**\n * 1. first\n * 2. \n * 3. second\n */\n/**\n * 1. separate\n */");
    assert.equal(enter("/**\n * - | */", language), "/**\n * */");
    assert.equal(enter("/**\n * - | */", language, 4, planBackspace), "/**\n *   */");
    assert.equal(enter("/*\ntext|\n*/", language), "/*\ntext\n\n*/");
    assert.equal(
      enter("/** - first|\n * - second\n */", language),
      "/** - first\n * - \n * - second\n */"
    );
    assert.equal(enter("/**\n * text */|", language), null);
    assert.equal(enter("/**\n * @param value unchanged|\n */", language), null);
  });
}

test("plain block bullets work without a repeated comment marker", () => {
  assert.equal(enter("/*\n- first|\n- second\n*/", "go"), "/*\n- first\n- \n- second\n*/");
  assert.equal(enter("/*\n- |\n*/", "go", 4, planBackspace), "/*\n\n*/");
});

test("block opener renumbering edits each body's physical prefix", () => {
  assert.equal(
    enter("/** 1. first|\n * 2. second\n */", "go"),
    "/** 1. first\n * 2. \n * 3. second\n */"
  );
});

for (const [name, input, expected] of [
  ["numeric continuation stays at its tab stop",
    "# 9.\tone|\n#       wrapped", "# 9.\tone\n# 10.\t\n#       wrapped"],
  ["renumbering retains tabbed sibling alignment",
    "# 8.\tone|\n# 9.\ttwo\n#       wrapped", "# 8.\tone\n# 9.\t\n# 10.\ttwo\n#       wrapped"],
  ["tabbed bullet colon indents from its text column", "# -\tchoices:|", "# -\tchoices:\n#     "],
  ["colon reuses visually deeper indentation",
    "#\tintro:|\n#    content", "#\tintro:\n#    \n#    content"],
  ["mixed indentation preserves the parent list",
    "#   1. outer\n#\t  - inner\n#\t  - |", "#   1. outer\n#\t  - inner\n#   2. "],
  ["tabbed continuation survives a growing marker",
    "# 9.\tone|\n#\t\twrapped", "# 9.\tone\n# 10.\t\n#\t\twrapped"],
  ["growing marker shifts a tabbed continuation",
    "# 9. one|\n#\t wrapped", "# 9. one\n# 10. \n#\t  wrapped"],
  ["colon ignores indentation at the same visual column",
    "# \tintro:|\n#   content", "# \tintro:\n# \t  \n#   content"],
  ["mixed indentation renumbers visually aligned siblings",
    "#   1. one|\n#\t2. two", "#   1. one\n#   2. \n#\t3. two"],
]) test(name, () => assert.equal(enter(input), expected));

test("tabbed slash bullet colon uses its visual text column", () => {
  assert.equal(enter("// -\tchoices:|", "go"), "// -\tchoices:\n//        ");
});

for (const [tabWidth, marker, padding] of [[2, "9.", "     "], [8, "99999.", "               "]]) {
  test(`numeric actions use the editor's tab size ${tabWidth}`, () => {
    const next = tabWidth === 2 ? "10." : "100000.";
    assert.equal(enter(`# ${marker}\tone|\n#${padding}wrapped`, "python", tabWidth),
      `# ${marker}\tone\n# ${next}\t\n#${padding}wrapped`);
  });
}

test("Backspace renumbering shrinks a tabbed continuation to its visual column", () => {
  assert.equal(enter("# 1. one\n# 2. |\n# 100. three\n#\t   wrapped", "python", 4, planBackspace),
    "# 1. one\n# \n# 2. three\n#\t wrapped");
});

for (const [name, input, expected] of [
  ["word-colon continuation", "# intro:\n#   word1: text\n#          wrapped|", "#   "],
  ["word-dash continuation", "# intro:\n#   word1 - text\n#           wrapped|", "#   "],
  ["renamed word marker", "# intro:\n#   longerName: text\n#          wrapped|", "#   "],
  ["whitespace continuation", "# intro:\n#   whitespace bullet text\n#     wrapped|", "#   "],
  ["deeper whitespace continuation",
    "# intro:\n#   whitespace bullet text\n#         wrapped|", "#   "],
  ["word bullet first line", "# intro:\n#   word: text|", "#   "],
  ["whitespace bullet first line", "# intro:\n#   some text|", "#   "],
  ["second word sibling", "# intro:\n#   first: text\n#   second: text\n#      wrapped|", "#   "],
  ["blank before first item", "# intro:\n#\n#   word: text\n#      wrapped|", "#   "],
  ["blank between siblings",
    "# intro:\n#   first: text\n#\n#   second: text\n#      wrapped|", "#   "],
  ["blank ends bullet ownership", "# intro:\n#   word: text\n#\n#      paragraph|", "#      "],
  ["word marker outside list", "# word: text\n#       wrapped|", "#       "],
  ["indented prose outside list", "# some text\n#   other text\n#     wrapped|", "#     "],
  ["shallower line ends list", "# intro:\n#   word: text\n# end\n#       paragraph|", "#       "],
  ["changed style ends list",
    "# intro:\n#   word: text\n#   ordinary text\n#       paragraph|", "#       "],
  ["word-dash is a different style",
    "# intro:\n#   word: text\n#   other - text\n#       paragraph|", "#       "],
  ["code ends list", "# intro:\n#   word: text\ncode()\n#       paragraph|", "#       "],
  ["comment block indentation boundary",
    "# intro:\n#   word: text\n  #       paragraph|", "  #       "],
  ["nested word list",
    "# intro:\n#   outer: choices:\n#            inner: text\n#                   wrapped|",
      "#            "],
  ["return to outer list",
    "# intro:\n#   outer: choices:\n#            inner: text" +
      "\n#   sibling: text\n#            wrapped|",
      "#   "],
  ["standard nested item",
    "# intro:\n#   outer: choices:\n#            - text\n#              wrapped|",
      "#            - "],
  ["whitespace bullets absorb marker-looking content",
    "# intro:\n#   some text\n#     - wrapped|", "#   "],
  ["whitespace bullets do not introduce nested lists",
    "# intro:\n#   some text\n#     details:\n#       word: wrapped|", "#   "],
  ["word own-line content", "# intro:\n#   word:\n#     content\n#     wrapped|", "#   "],
  ["dash own-line content", "# intro:\n#   word -\n#     content\n#     wrapped|", "#   "],
  ["single-word own-line content", "# intro:\n#   word\n#     content\n#     wrapped|", "#   "],
  ["table rows are not whitespace bullets",
    "# intro:\n#   key  value\n#   foo  bar\n#        wrapped|", "#        "],
  ["standard bullet still repeats", "# - text\n#   wrapped|", "# - "],
  ["colon indentation still works", "# intro:|", "#   "],
  ["colon on word bullet indents beyond its text", "# intro:\n#   word: options:|", "#           "],
]) {
  test(name, () => assert.equal(enter(input), input.replace("|", "") + "\n" + expected));
}

for (const [name, input, inserted] of [
  ["word bullet with continuation below", "# intro:\n#   word: text|\n#         wrapped", "#   "],
  ["word continuation with more below",
    "# intro:\n#   word: text\n#         first|\n#         last", "#   "],
  ["whitespace bullet with continuation below", "# intro:\n#   some text|\n#     wrapped", "#   "],
  ["bare word marker above content", "# intro:\n#   word:|\n#     content", "#     "],
  ["bare dash marker above content", "# intro:\n#   word -|\n#     content", "#     "],
  ["single-word marker above content", "# intro:\n#   Name|\n#     content", "#     "],
  ["own-line word content with more below",
    "# intro:\n#   word:\n#     first|\n#     last", "#   "],
  ["own-line dash content with more below",
    "# intro:\n#   word -\n#     first|\n#     last", "#   "],
  ["own-line single-word content with more below",
    "# intro:\n#   Name\n#     first|\n#     last", "#   "],
  ["next sibling is not a continuation", "# intro:\n#   word: text|\n#   other: text", "#   "],
  ["mid-text split returns to marker column", "# intro:\n#   word: first| second", "#   "],
]) {
  test(name, () => assert.equal(enter(input), input.replace("|", "\n" + inserted)));
}

test("numeric renumbering still fills gaps", () => {
  assert.equal(enter("# 1. one\n# 2. two|\n# 4. four"), "# 1. one\n# 2. two\n# 3. \n# 4. four");
});

// Exercise the general sibling rule across every language and bullet form, rather than relying on
// the two originally reported examples.
const languages = {
  go: "//", shellscript: "#", python: "#", javascript: "//", javascriptreact: "//",
  typescript: "//", typescriptreact: "//", json: "//", jsonc: "//",
};
const bulletForms = [
  { marker: "- ", next: "- ", standard: true },
  { marker: "* ", next: "* ", standard: true },
  { marker: "9. ", next: "10. ", standard: true },
  { marker: "9) ", next: "10) ", standard: true },
  { marker: "(9) ", next: "(10) ", standard: true },
  { marker: "name: ", next: "" },
  { marker: "name - ", next: "" },
  { marker: "", next: "" },
];
for (const [language, prefix] of Object.entries(languages)) {
  for (const suffix of ["", ":", " -"]) {
    for (const blankLines of [0, 1, 2]) {
      test(`${language}: own-line ${JSON.stringify(suffix)} items preserve ` +
        `${blankLines} blank separator lines`,
        () => {
        const gap = `\n${prefix}`.repeat(blankLines);
        const first =
          `${prefix} This is my list:\n${prefix}\n${prefix}   item1${suffix}` +
            `\n${prefix}     description for item1`;
        const last = `${prefix}   item2${suffix}\n${prefix}     description for item2`;
        const initial = first + gap + "\n" + last;
        assert.equal(enter(initial + "|", language), initial + gap + `\n${prefix}   `);
        // The first item can infer spacing from a following sibling, too.
        assert.equal(
          enter(first + "|" + gap + "\n" + last, language),
          first + gap + `\n${prefix}   ` + gap + "\n" + last
        );
      });
    }
  }
}

test("the reported spaced own-line list continues with a blank comment", () => {
  const initial =
    "// This is my list:\n//\n//   item1\n//     description for item1\n//" +
      "\n//   item2\n//     description for item2\n//" +
      "\n//   item3\n//     description for item3";
  assert.equal(enter(initial + "|", "javascript"), initial + "\n//\n//   ");
});

test("own-line spacing follows the nearest sibling gap in a mixed list", () => {
  const spaced = "# intro:\n#   item1\n#     description one\n#\n#   item2\n#     description two";
  const compact = spaced + "\n#   item3\n#     description three";
  assert.equal(enter(compact + "|"), compact + "\n#   ");
});

for (const [input, continuation] of [
  ["# intro:\n#\n#   item1\n#     description one|", "#   "],
  ["# intro:\n#   item1\n#     description one\n#\n#     another paragraph|", "#     "],
  ["# intro:\n#   name: inline description\n#\n#   other: inline description|", "#   "],
  ["# intro:\n#   item1\n#     description one\n#\n#   item2|\n#     description two", "#     "],
]) test("own-line continuation does not copy intro or body paragraph spacing", () => {
  assert.equal(enter(input), input.replace("|", "\n" + continuation));
});

test("own-line spacing preserves tabs and block comment decoration", () => {
  const tabbed = "# intro:\n#\titem1\n#\t\tdescription one\n#\n#\titem2\n#\t\tdescription two";
  assert.equal(enter(tabbed + "|"), tabbed + "\n#\n#\t");
  const block =
    "/**\n * intro:\n *   item1\n *     description one\n *\n *   item2\n *     description two";
  assert.equal(enter(block + "|\n */", "javascript"), block + "\n *\n *   \n */");
});

for (const [language, prefix] of Object.entries(languages)) {
  for (const { marker, standard } of bulletForms) {
    if (!standard) continue;
    test(`${language}: Tab indents ${JSON.stringify(marker)} at the marker's end`, () => {
      assert.equal(enter(`${prefix} ${marker}|`, language, 4, planTab), `${prefix}   ${marker}`);
      assert.equal(
        enter(`${prefix} ${marker}|text`, language, 4, planTab),
        `${prefix}   ${marker}text`
      );
    });
  }
}

for (const [language, input, expected] of [
  ["javascript", "// * dfg\n// * dfg\n// * gdfg\n// * |", "// * dfg\n// * dfg\n// * gdfg\n//   * "],
  ["python", "\t#\t-\t|", "\t#\t  -\t"],
  ["javascript", "/**\n * - |\n */", "/**\n *   - \n */"],
  ["go", "/*\n- |\n*/", "/*\n  - \n*/"],
  ["javascript", "/** - | */", "/**   -  */"],
  ["python", "# *|", "#   *"],
]) test("Tab preserves prefixes and surrounding comment content", () => {
  assert.equal(enter(input, language, 4, planTab), expected);
});

for (const input of [
  "# * te|xt", "# |* text", "# 1|. text", "# *| text", "# ordinary|",
  "# intro:\n#   name: |", "# intro:\n#   name - |", "# intro:\n#   item|",
  "value = 1 # * |", "value = '''\n# * |\n'''",
]) test("Tab outside a traditional marker's end delegates to the editor", () => {
  assert.equal(enter(input, "python", 4, planTab), null);
});

for (const [language, prefix] of Object.entries(languages)) {
  for (const { marker, next, standard } of bulletForms) {
    test(`${language}: sibling position after ${marker || "whitespace"} bullet`, () => {
      const intro = `${prefix} intro:\n`;
      const head = `${prefix}   ${marker}some content`;
      const padding = " ".repeat(standard || marker ? marker.length : 2);
      const continuation = `${prefix}   ${padding}wrapped`;
      const input = `${intro}${head}\n${continuation}|`;
      assert.equal(enter(input, language), input.replace("|", `\n${prefix}   ${next}`));
      // Text below the split now belongs to the new sibling. Numeric markers can grow, which shifts
      // that text to the new sibling's text alignment.
      const remaining = standard ? `${prefix}   ${" ".repeat(next.length)}wrapped` : continuation;
      assert.equal(enter(`${intro}${head}|\n${continuation}`, language),
        `${intro}${head}\n${prefix}   ${next}\n${remaining}`);
    });
  }
}

for (const marker of ["-", "*", "9.", "9)", "(9)"]) {
  test(`standard own-line ${marker} owns deeper content`, () => {
    const next = marker === "9." ? "10."
      : marker === "9)" ? "10)" : marker === "(9)" ? "(10)" : marker;
    const head = `# ${marker}`;
    assert.equal(
      enter(`${head}\n#  content\n#  wrapped|`),
      `${head}\n#  content\n#  wrapped\n# ${next} `
    );
    assert.equal(enter(`${head}|\n#  content`), `${head}\n#  \n#  content`);
    // Truly empty standard bullets still leave the list.
    assert.equal(enter(`${head}|`), "# ");
  });
}

for (const marker of ["-", "*", "9.", "9)", "(9)"]) {
  test(`Enter below bare ${marker} preserves both accepted continuation alignments`, () => {
    const canonical = " ".repeat(marker.length + 2);
    const next = marker === "9." ? "10."
      : marker === "9)" ? "10)" : marker === "(9)" ? "(10)" : marker;
    for (const width of [2, 4, 7]) {
      const original = " ".repeat(width);
      const input = `# ${marker}|\n#${original}first\n#${canonical}second\n#${original}last`;
      assert.equal(enter(input), input.replace("|", `\n#${original}`));
      // Once new content is typed, both original and normal alignments still belong to this item,
      // so Enter after the last line creates its sibling.
      const typed = input.replace("|", `\n#${original}new content`);
      assert.equal(enter(typed + "|"), typed + `\n# ${next} `);
    }
  });
}

test("splitting own-line numeric content moves later continuation text with it", () => {
  assert.equal(enter("# 9.\n#  partial| rest\n#  wrapped\n# 15. later"),
    "# 9.\n#  partial\n# 10.  rest\n#     wrapped\n# 11. later");
});

for (const [current, next, later] of
  [["9.", "10.", "11."], ["9)", "10)", "11)"], ["(9)", "(10)", "(11)"]]) {
  test(`Enter after ${current} continuation splits the item and renumbers siblings`, () => {
    const oldPad = " ".repeat(current.length + 2);
    const newPad = " ".repeat(next.length + 2);
    const input =
      `# ${current} first\n#${oldPad}current|\n#${oldPad}remainder` +
        `\n# ${next} later\n#${newPad}later wrap`;
    const expected =
      `# ${current} first\n#${oldPad}current\n# ${next} ` +
        `\n#${newPad}remainder\n# ${later} later\n#${newPad}later wrap`;
    assert.equal(enter(input), expected);
  });
}

test("a single-word own-line marker can start content before it exists", () => {
  assert.equal(enter("# intro:\n#   Name|"), "# intro:\n#   Name\n#     ");
  assert.equal(enter("# intro:\n#   name -|"), "# intro:\n#   name -\n#     ");
});

test("own-line word intro recognizes nested word markers at any deeper level", () => {
  assert.equal(enter("# intro:\n#   outer:\n#         inner: text\n#                wrapped|"),
    "# intro:\n#   outer:\n#         inner: text\n#                wrapped\n#         ");
});

test("the last table row inside a list retains table ownership", () => {
  for (const input of [
    "# intro:\n#   some text\n#   key  value\n#   foo  bar\n#        wrapped|",
    "# intro:\n#   word: text\n#     key  value\n#     foo  bar\n#        wrapped|",
    "# intro:\n#   word: text\n#     key:  value\n#     foo:  bar\n#        wrapped|",
  ]) assert.equal(enter(input), input.replace("|", "\n#        "));
});

test("Enter inside word and standard markers delegates to normal editing", () => {
  assert.equal(enter("# intro:\n#   na|me: text"), null);
  assert.equal(enter("# 1|. text"), null);
});

test("Enter exits the reported nested list; Backspace preserves its indentation", () => {
  const state0 = "# 1. hi\n# 2. bye\n#      1. hi\n#      2. bye";
  const state1 = state0 + "\n#      3. ";
  assert.equal(enter(state0 + "|"), state1);
  assert.equal(enter(state1 + "|"), state0 + "\n# 3. ");

  const lines = state1.split("\n");
  const plan = context.module.exports.planBackspace(analyzed({
    languageId: "python", lineCount: lines.length, lineAt: (i) => ({ text: lines[i] }),
  }), { line: 4, character: lines[4].length });
  assert.equal(plan.edits.length, 1);
  const edit = plan.edits[0];
  const state2 = lines.slice(0, -1).join("\n") + "\n" +
    lines[4].slice(0, edit.start[1]) + edit.text + lines[4].slice(edit.end[1]);
  assert.equal(state2, state0 + "\n#      ");
  assert.equal(enter(state2 + "|"), state2 + "\n#      ");
});

for (const [name, input, expected] of [
  ["exit one level at a time", "# 1. outer\n#    - middle\n#         1. inner\n#         2. |",
    "# 1. outer\n#    - middle\n#         1. inner\n#    - "],
  ["unordered parent", "# * outer\n#     1. inner\n#     2. |", "# * outer\n#     1. inner\n# * "],
  ["parenthesized parent",
    "# (9) outer\n#       - inner\n#       - |", "# (9) outer\n#       - inner\n# (10) "],
  ["closing-parenthesis parent",
    "# 9) outer\n#       - inner\n#       - |", "# 9) outer\n#       - inner\n# 10) "],
  ["nonempty nested bullet still continues",
    "# 1. outer\n#     - inner|", "# 1. outer\n#     - inner\n#     - "],
  ["top-level empty bullet still removes marker", "# 1. outer\n# 2. |", "# 1. outer\n# "],
  ["standalone indented list has no parent", "#     - inner\n#     - |", "#     - inner\n#     "],
  ["prose closes a previous outer list", "# 1. old\n# prose\n#     - inner\n#     - |",
    "# 1. old\n# prose\n#     - inner\n#     "],
  ["code separates lists",
    "# 1. old\ncode()\n#     - inner\n#     - |", "# 1. old\ncode()\n#     - inner\n#     "],
  ["comment indentation separates lists", "# 1. old\n  #     - inner\n  #     - |",
    "# 1. old\n  #     - inner\n  #     "],
  ["empty marker with child content starts content", "# 1. outer\n#     - |\n#         child",
    "# 1. outer\n#     - \n#         \n#         child"],
  ["resume enclosing word list", "# intro:\n#   name: outer\n#           - inner\n#           - |",
    "# intro:\n#   name: outer\n#           - inner\n#   "],
  ["renumber outer siblings and align their wrapped text",
    "# 8. outer\n#      - inner\n#      - |\n# 9. later\n#    wrapped",
    "# 8. outer\n#      - inner\n# 9. \n# 10. later\n#     wrapped"],
  ["renumber remaining inner siblings too",
    "# 1. outer\n#     1. inner\n#     2. |\n#     3. later\n# 2. outer later",
    "# 1. outer\n#     1. inner\n# 2. \n#     2. later\n# 3. outer later"],
]) {
  test(name, () => assert.equal(enter(input), expected));
}

test("repeated Enter exits each enclosing list before removing the outermost marker", () => {
  const initial = "# 1. outer\n#    - middle\n#         1. inner\n";
  const middle = enter(initial + "#         2. |");
  assert.equal(middle, initial + "#    - ");
  const outer = enter(middle + "|");
  assert.equal(outer, initial + "# 2. ");
  assert.equal(enter(outer + "|"), initial + "# ");
});

test("repeated Enter exits the reported whitespace list into its unordered parent", () => {
  const initial =
    "// sdfkjhsdkf: \n//   * dg\n//   * dfgfdg\n//   * dsfkhfd:" +
      "\n//       point1 ...\n//       point2 ...";
  const next = enter(initial + "|", "javascript");
  assert.equal(next, initial + "\n//       ");
  assert.equal(freshEnter(next + "|", "javascript"), initial + "\n//   * ");
});

test("repeated Enter exits mixed manual and standard levels one at a time", () => {
  const initial =
    "# intro:\n#   1. outer:\n#         name: choices:\n#                     last item";
  const child = enter(initial + "|");
  assert.equal(child, initial + "\n#                     ");
  const middle = freshEnter(child + "|");
  assert.equal(middle, initial + "\n#         ");
  assert.equal(freshEnter(middle + "|"), initial + "\n#   2. ");
});

for (const [name, input, expected] of [
  ["own-line word content",
    "# intro:\n#   - choices:\n#         name:\n#           last item|", "#         "],
  ["single-word own-line content",
    "# intro:\n#   - choices:\n#         Name\n#           last item|", "#         "],
]) {
  test(`repeated Enter exits ${name}`, () => {
    const initial = input.replace("|", "");
    const next = enter(input);
    assert.equal(next, initial + "\n" + expected);
    assert.equal(freshEnter(next + "|"), initial + "\n#   - ");
  });
}

test("manual list exits preserve tabbed parent indentation and renumber later siblings", () => {
  const initial = "#\t8. choices:\n#\t\tlast item";
  const next = enter(initial + "|\n#\t9. later");
  assert.equal(next, initial + "\n#\t\t\n#\t9. later");
  assert.equal(freshEnter(next.replace("#\t\t\n", "#\t\t|\n")), initial + "\n#\t9. \n#\t10. later");
});

test("manual blank exits preserve block comment delimiters", () => {
  const initial = "/**\n * - choices:\n *     name: last item";
  const next = enter(initial + "|\n */", "javascript");
  assert.equal(next, initial + "\n *     \n */");
  assert.equal(
    freshEnter(next.replace(" *     \n", " *     |\n"), "javascript"),
    initial + "\n * - \n */"
  );
});

for (const input of [
  "# intro:\n#   - choices:\n#         name: text\n#               |",
  "# intro:\n#   - choices:\n#         name: text\n# prose\n#         |",
  "# intro:\n#   - choices:\n#         name: text\ncode()\n#         |",
  "# intro:\n#   - choices:\n#         name: text\n  #         |",
]) test("blank outside an active manual item's marker column keeps normal Enter behavior", () => {
  const initial = input.replace("|", "");
  assert.equal(enter(input), initial + "\n" + initial.split("\n").at(-1));
});

for (const [language, prefix] of Object.entries(languages)) {
  for (const parent of bulletForms) {
    // Whitespace items cannot introduce child lists.
    if (!parent.marker) continue;
    for (const child of bulletForms) {
      test(`${language}: repeated Enter exits ${JSON.stringify(child.marker)} ` +
        `into ${JSON.stringify(parent.marker)}`,
        () => {
        const initial =
          `${prefix} intro:\n${prefix}   ${parent.marker}choices:` +
            `\n${prefix}           ${child.marker}first item` +
            `\n${prefix}           ${child.marker}last item`;
        const next = enter(initial + "|", language);
        assert.equal(next, initial + `\n${prefix}           ${child.next}`);
        assert.equal(freshEnter(next + "|", language), initial + `\n${prefix}   ${parent.next}`);
      });
    }
  }
}

test("resuming a parent places the cursor after the replacement marker", () => {
  const lines = ["  # 9. outer", "  #       - inner", "  #       - "];
  const plan = planEnter(analyzed({
    languageId: "python", lineCount: lines.length, lineAt: (i) => ({ text: lines[i] }),
  }), { line: 2, character: lines[2].length });
  assert.equal(JSON.stringify(plan.cursor), JSON.stringify([2, "  # 10. ".length]));
});

for (const [language, prefix] of Object.entries(languages)) {
  test(`${language}: nested empty bullet resumes outer list at its actual indentation`, () => {
    const head = `\t${prefix}\t1. outer\n\t${prefix}\t\t- inner\n`;
    assert.equal(enter(head + `\t${prefix}\t\t- |`, language), head + `\t${prefix}\t2. `);
  });
}

for (const [language, input] of [
  ["python", "value = '''\n# - this is string content|\n'''"],
  ["javascript", "const value = `\n// - this is string content|\n`;"],
  ["go", "package example\nvar value = `\n// - this is string content|\n`"],
  ["go", "//go:generate some tool|"],
  ["python", "value = 1 # trailing comment|"],
]) test(`${language}: actions respect lexical exclusions`, () =>
  assert.equal(enter(input, language), null));

test("a registry alias receives the same editing behavior " +
  "without action registration changes", () => {
  const { languages } = require("../test-support.test.cjs");
  languages.custom = languages.javascript;
  assert.equal(enter("// 1. hello|", "custom"), "// 1. hello\n// 2. ");
  delete languages.custom;
});

for (const [language, prefix] of [["c", "//"], ["cpp", "//"], ["csharp", "//"],
  ["java", "//"], ["rust", "//"], ["kotlin", "//"],
  ["sql", "--"], ["perl", "#"], ["toml", "#"], ["yaml", "#"], ["rust", "///"], ["rust", "//!"], ["csharp", "///"]]) {
  test(`${language} ${prefix} line actions continue and remove bullets`, () => {
    assert.equal(enter(`${prefix} - first|`, language), `${prefix} - first\n${prefix} - `);
    assert.equal(enter(`${prefix} - |`, language, 4, planBackspace), `${prefix} `);
    assert.equal(
      enter(`${prefix} 1. first|\n${prefix} 2. second`, language),
      `${prefix} 1. first\n${prefix} 2. \n${prefix} 3. second`
    );
  });
}

test("HTML actions preserve delimiters without adding star decoration", () => {
  assert.equal(enter("<!--\n- first|\n- second\n-->", "html"), "<!--\n- first\n- \n- second\n-->");
  assert.equal(enter("<!--\n- |\n-->", "html", 4, planBackspace), "<!--\n\n-->");
  assert.equal(enter("<!--\ntext -->|", "html"), null);
});

test("XML actions preserve delimiters without adding star decoration", () => {
  assert.equal(enter("<!--\n- first|\n- second\n-->", "xml"), "<!--\n- first\n- \n- second\n-->");
  assert.equal(enter("<!--\n- |\n-->", "xml", 4, planBackspace), "<!--\n\n-->");
  assert.equal(enter("<!--\ntext -->|", "xml"), null);
});

test("Rust inner documentation delimiters survive Enter", () => {
  assert.equal(enter("/*!\n * text|\n */", "rust"), "/*!\n * text\n * \n */");
});

for (const [tag, first, next] of
  [["script", "//", "//"], ["script", " *", " *"], ["style", " *", " *"]]) {
  test(`HTML ${tag} ${first} actions use embedded comment positions`, () => {
    const open = first === " *" ? "/**\n" : "";
    const close = first === " *" ? "\n */" : "";
    const before = `<div title="🙂">\n<${tag}>\n${open}`;
    const after = `${close}\n</${tag}>\n</div>`;
    assert.equal(enter(`${before}${first} 1. first|\n${next} 2. second${after}`, "html"),
      `${before}${first} 1. first\n${next} 2. \n${next} 3. second${after}`);
    assert.equal(
      enter(`${before}${first} - |${after}`, "html", 4, planBackspace),
      `${before}${first} ${after}`
    );
  });
}

test("HTML embedded actions stop at tag lines and non-JavaScript script types", () => {
  assert.equal(enter("<script>// text|\n</script>", "html"), null);
  assert.equal(enter("<script>\n// text|</script>", "html"), null);
  assert.equal(enter("<script type=application/json>\n// - text|\n</script>", "html"), null);
  assert.equal(enter("<style type=text/less>\n/* - text| */\n</style>", "html"), null);
  assert.equal(enter("<script>\n/**\n * @param value text|\n */\n</script>", "html"), null);
});

for (const [language, source] of [
  ["yaml", "value: >\n  # - first|"],
  ["yaml", "value: 'text\n  # - first|\n  end'"],
  ["toml", "value = \"\"\"\n# - first|\n\"\"\""],
  ["xml", "<![CDATA[\n<!-- - first| -->\n]]>"],
]) {
  test(`${language} actions leave scalar data alone: ${source}`, () => {
    assert.equal(enter(source, language), null);
  });
}
