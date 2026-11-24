package tests

import (
	"strings"
	"testing"

	"github.com/tlmorgan24/config/comment-format/commentformat"
	"github.com/tlmorgan24/config/comment-format/languages"
)

func TestBlockCommentsAcrossPipelines(t *testing.T) {
	options := commentformat.Options{
		BlockComments: true,
		Width:         26,
		TabWidth:      4,
		MinColWidth:   8,
		TableGap:      2,
	}
	for _, scanner := range []string{"go", "javascript", "jsx"} {
		for _, source := range []string{
			"/* alpha beta gamma delta epsilon zeta eta theta */",
			"/** alpha beta gamma delta epsilon zeta eta theta */",
			"/**\n * alpha beta gamma delta epsilon zeta eta theta\n */",
			"  /*\n   alpha beta gamma delta epsilon zeta eta theta\n  */",
			"/*\nalpha beta gamma delta epsilon zeta eta theta\n*/",
			"/*\n   1. alpha beta gamma delta epsilon zeta eta theta\n   2. second item\n*/",
			"/**\n * alpha beta gamma delta epsilon zeta eta theta\n *\n * @param value This documentation tag and its spacing must remain exactly as written.\n *   continuation of the tag\n */",
			"/**\n * alpha beta gamma delta epsilon zeta eta theta\n * ```js\n * const value = 'this code must stay on its original line';\n * ```\n */",
			"/**\n * alpha beta gamma delta epsilon zeta eta theta\n * ````js\n * const value = 'this code must stay on its original line';\n * ```closing\n */",
			"/* alpha beta gamma delta epsilon zeta eta theta",
			"/**\n * alpha beta gamma delta epsilon zeta eta theta",
			"/**\n * alpha beta gamma delta epsilon zeta eta theta\n * key    a long description that wraps to several lines\n * other  another long description with more words\n */",
		} {
			t.Run(scanner+"/"+source, func(t *testing.T) {
				for _, eol := range []string{"\n", "\r\n"} {
					input := strings.ReplaceAll(source, "\n", eol)
					if eol == "\r\n" && !strings.Contains(input, eol) {
						input += eol
					}
					formatted, err := languages.Format([]byte(input), scanner, options)
					if err != nil {
						t.Fatal(err)
					}
					if string(formatted) == input {
						t.Fatalf("block was not wrapped: %q", input)
					}
					again, _ := languages.Format(formatted, scanner, options)
					if string(again) != string(formatted) {
						t.Fatalf("not idempotent:\n%s\nthen:\n%s", formatted, again)
					}
					if strings.Count(string(formatted), "/*") != 1 ||
						strings.Count(string(formatted), "*/") != strings.Count(input, "*/") {
						t.Fatalf("delimiters changed: %s", formatted)
					}
					if eol == "\r\n" &&
						strings.Contains(strings.ReplaceAll(string(formatted), eol, ""), "\n") {
						t.Fatalf("line endings changed: %q", formatted)
					}
					for _, preserved := range []string{"@param value This documentation tag and its spacing must remain exactly as written.", "  continuation of the tag", "const value = 'this code must stay on its original line';"} {
						if strings.Contains(input, preserved) &&
							!strings.Contains(string(formatted), preserved) {
							t.Fatalf("protected text changed: %s", formatted)
						}
					}
					regions, _ := languages.Regions([]byte(input), scanner)
					analysis := commentformat.Analyze(regions, options)
					lineNumber := 0
					if strings.Contains(source, "\n") {
						lineNumber = 1
					}
					line := analysis.Lines[lineNumber]
					if line == nil || line.ContentEnd == nil || line.Continuation == nil {
						t.Fatalf("missing action boundaries: %+v", analysis)
					}
					character := *line.ContentEnd
					if lineNumber == regions[0].End.Line && regions[0].Closing != nil {
						character--
					}
					live := commentformat.LiveRegions(
						input,
						regions,
						options,
						commentformat.Position{Line: lineNumber, Character: character},
						nil,
					)
					if live == nil || live.Edit == nil || len(live.Edit.BeforeSpans) == 0 ||
						len(live.Edit.AfterSpans) == 0 {
						t.Fatalf("missing live body edit: %+v", live)
					}
					lines := strings.Split(input, eol)
					e := live.Edit
					updated := strings.Join(
						append(
							append(
								append([]string{}, lines[:e.First]...),
								strings.Split(e.Text, eol)...),
							lines[e.Last+1:]...),
						eol,
					)
					if strings.Count(updated, "/*") != 1 ||
						strings.Count(updated, "*/") != strings.Count(input, "*/") {
						t.Fatalf("live changed delimiters: %s", updated)
					}
					// Disabled blocks remain unavailable to every feature.
					disabled := options
					disabled.BlockComments = false
					unchanged, _ := languages.Format([]byte(input), scanner, disabled)
					if string(unchanged) != input ||
						len(commentformat.Analyze(regions, disabled).Lines) != 0 ||
						commentformat.LiveRegions(
							input,
							regions,
							disabled,
							commentformat.Position{Line: lineNumber, Character: *line.ContentEnd},
							nil,
						) != nil {
						t.Fatal("block option not respected")
					}
				}
			})
		}
	}
}

func TestBlockCommentsPreserveUnsafeAndEmptySource(t *testing.T) {
	options := commentformat.Options{
		BlockComments: true,
		Width:         15,
		TabWidth:      4,
		MinColWidth:   8,
		TableGap:      2,
	}
	for _, scanner := range []string{"go", "javascript"} {
		for _, source := range []string{
			"/**/", "/***/", "/* */", "/*\n */", "/**\n *\n */",
			"return /* alpha beta gamma delta epsilon zeta */ value",
			"/* alpha beta gamma delta epsilon zeta */ code()",
			"x := `/* alpha beta gamma delta epsilon zeta */`",
			`value = "/* alpha beta gamma delta epsilon zeta */"`,
		} {
			got, err := languages.Format([]byte(source), scanner, options)
			if err != nil || string(got) != source {
				t.Fatalf("%s changed protected source %q to %q (%v)", scanner, source, got, err)
			}
		}
	}
	for _, source := range []string{
		"/*\nlong C declaration with meaningful newlines and spacing\n*/\nimport \"C\"",
		"/*\nlong C declaration with meaningful newlines and spacing\n*/\nimport (\n\"C\"\n)",
		"/*\nlong C declaration with meaningful newlines and spacing\n*/\n// more preamble\nimport \"C\"",
		"/*line a-very-long-filename.go:10*/\npackage p",
	} {
		got, _ := languages.Format([]byte(source), "go", options)
		if string(got) != source {
			t.Fatalf("cgo preamble changed: %s", got)
		}
	}
}

func FuzzBlockPipelines(f *testing.F) {
	for _, source := range []string{"/*", "/**/", "/*\r", "/*\r\n", "/**\n * hello\r\n */", "/* alpha beta gamma */", "`fake ${ /* real */ value }`", "//line :99\n/* text */"} {
		f.Add(source)
	}
	f.Fuzz(func(t *testing.T, source string) {
		if len(source) > 2048 {
			t.Skip()
		}
		options := commentformat.Options{
			BlockComments: true,
			Width:         25,
			TabWidth:      4,
			MinColWidth:   8,
			TableGap:      2,
		}
		for _, scanner := range []string{"go", "javascript", "jsx"} {
			regions, err := languages.Regions([]byte(source), scanner)
			if err != nil {
				t.Fatal(err)
			}
			commentformat.FormatRegions([]byte(source), regions, options)
			commentformat.Analyze(regions, options)
			for _, r := range regions {
				if r.Body == nil {
					continue
				}
				for _, line := range r.Body.Lines {
					commentformat.LiveRegions(
						source,
						regions,
						options,
						commentformat.Position{Line: line.Line, Character: len(line.Before)},
						nil,
					)
				}
			}
		}
	})
}

func TestBlockRegionBoundariesAndUnicode(t *testing.T) {
	source := "/**\n * 🙂 alpha beta gamma delta epsilon zeta\n */\n/* separate */\n// another comment\n"
	options := commentformat.Options{
		BlockComments: true,
		Width:         22,
		TabWidth:      4,
		MinColWidth:   8,
		TableGap:      2,
	}
	for _, scanner := range []string{"go", "javascript"} {
		regions, _ := languages.Regions([]byte(source), scanner)
		if len(regions) != 3 || regions[0].Opening == nil || regions[0].Closing == nil {
			t.Fatalf("missing lexical boundaries: %+v", regions)
		}
		analysis := commentformat.Analyze(regions, options)
		if analysis.Lines[1].Region == analysis.Lines[3].Region {
			t.Fatal("blocks share action region")
		}
		live := commentformat.LiveRegions(
			source,
			regions,
			options,
			commentformat.Position{Line: 1, Character: 5},
			nil,
		)
		if live == nil || live.Edit == nil || live.Edit.Cursor.Character != 5 {
			t.Fatalf("unicode cursor mapping: %+v", live)
		}
		for _, cursor := range []commentformat.Position{{Line: 0, Character: 1}, {Line: 2, Character: 2}, {Line: 3, Character: 14}} {
			if commentformat.LiveRegions(source, regions, options, cursor, nil) != nil {
				t.Fatalf("delimiter cursor was editable: %+v", cursor)
			}
		}
	}
}

func TestBlockLayoutRemainsStableAtDifferentWidths(t *testing.T) {
	for width := 12; width <= 50; width++ {
		options := commentformat.Options{
			BlockComments: true,
			Width:         width,
			TabWidth:      4,
			MinColWidth:   8,
			TableGap:      2,
		}
		for _, source := range []string{
			"/** one two three four five six seven eight nine ten eleven twelve */",
			"/* one two three four five six seven eight nine ten eleven twelve */",
			"\t/** one two three four five six seven eight nine ten eleven twelve */",
			"{/* one two three four five six seven eight nine ten eleven twelve */}",
		} {
			formatted, _ := languages.Format([]byte(source), "jsx", options)
			again, _ := languages.Format(formatted, "jsx", options)
			if string(again) != string(formatted) {
				t.Fatalf("width %d unstable:\n%s\nthen:\n%s", width, formatted, again)
			}
		}
	}
}

func TestJavaScriptRegexTemplatesAndJSXBlocks(t *testing.T) {
	options := commentformat.Options{
		BlockComments: true,
		Width:         20,
		TabWidth:      4,
		MinColWidth:   8,
		TableGap:      2,
	}
	for _, source := range []string{
		"const pattern = /[/*]/;\n/* alpha beta gamma delta epsilon zeta */",
		"const template = `/* fake */ ${\n/* alpha beta gamma delta epsilon zeta */\nvalue}`;",
		"{/* alpha beta gamma delta epsilon zeta */}",
		"{/*\n * alpha beta gamma delta epsilon zeta\n */}",
		"const element = <div title=\"/* literal */\">it's literal text\n/* fake JSX comment */\n{/* alpha beta gamma delta epsilon zeta */}\n</div>;",
		"const element = <div slot={<span>{`literal ${value}`}</span>}>\n{/* alpha beta gamma delta epsilon zeta */}\n</div>;",
		"const generic = <T,>(value: T) => value;\n{/* alpha beta gamma delta epsilon zeta */}",
		"const generic = <T extends Value>(value: T) => value;\n{/* alpha beta gamma delta epsilon zeta */}",
	} {
		got, _ := languages.Format([]byte(source), "jsx", options)
		if string(got) == source {
			t.Fatalf("real block not wrapped: %s", source)
		}
		if strings.Contains(source, "/[/*]/") &&
			!strings.HasPrefix(string(got), "const pattern = /[/*]/;\n") {
			t.Fatalf("regex changed: %s", got)
		}
		if strings.Contains(source, "fake") &&
			!strings.HasPrefix(string(got), "const template = `/* fake */ ${\n") {
			if strings.HasPrefix(source, "const template") {
				t.Fatalf("template text changed: %s", got)
			}
		}
		if strings.Contains(source, "fake JSX") &&
			!strings.Contains(string(got), "/* fake JSX comment */") {
			t.Fatalf("JSX text changed: %s", got)
		}
		if strings.HasPrefix(source, "{") &&
			(!strings.HasPrefix(string(got), "{/*") || !strings.HasSuffix(string(got), "}")) {
			t.Fatalf("JSX wrapper changed: %s", got)
		}
	}
}

func TestInlineBlockBulletBaselineIsStable(t *testing.T) {
	options := commentformat.Options{
		BlockComments: true,
		Width:         26,
		TabWidth:      4,
		MinColWidth:   8,
		TableGap:      2,
	}
	for _, scanner := range []string{"go", "javascript", "css", "html"} {
		for _, indent := range []string{"", "  ", "\t"} {
			open, close := "/*", "*/"
			if scanner == "html" {
				open, close = "<!--", "-->"
			}
			input := indent + open + " - alpha beta gamma delta epsilon zeta eta theta " + close
			once, err := languages.Format([]byte(input), scanner, options)
			if err != nil {
				t.Fatal(err)
			}
			twice, _ := languages.Format(once, scanner, options)
			if string(once) != string(twice) {
				t.Fatalf(
					"%s: hanging bullet indentation changed:\n%s\nthen:\n%s",
					scanner,
					once,
					twice,
				)
			}
		}
	}
}
