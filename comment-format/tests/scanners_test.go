package tests

import (
	"strings"
	"testing"

	cf "github.com/tlmorgan24/config/comment-format/commentformat"
	"github.com/tlmorgan24/config/comment-format/languages"
)

const prose = "alpha beta gamma delta epsilon zeta eta theta"

var options = cf.Options{BlockComments: true, Width: 26, TabWidth: 4, MinColWidth: 8, TableGap: 2}

func scan(t *testing.T, name, text string) []cf.Region {
	t.Helper()
	regions, err := languages.Regions([]byte(text), name)
	if err != nil {
		t.Fatal(err)
	}
	return regions
}

// Every lexical exclusion is followed by a real comment. This catches both false positives and
// scanners that swallow the rest of a valid document.
func TestLexicalExclusions(t *testing.T) {
	tests := []struct{ name, source, marker string }{
		{"c", `const char *s = "/* fake */ // fake";`, "//"},
		{"c", "#define FOO(x) \\\n  /* fake prose */ x", "//"},
		{"c", "// continued \\\nnot code /* fake */", "//"},
		{"c", "const char*s=\"hello\\\n// fake\";", "//"},
		{"cpp", "auto s = u8R\"tag(\n// fake\n/* fake */\n)tag\";", "//"},
		{"cpp", "auto s = R\"(\" /* fake */)\";", "//"},
		{"cpp", "auto n = 1'000'000 + 0xA'B;", "//"},
		{"cpp", "auto s = R\"tag(hello )ta\\\ng\"\n// fake\n)tag\";", "//"},
		{"java", "String s = \"\"\"\n// fake\n/* fake */\n\"\"\";", "//"},
		{"java", `String s = "\u0022; /* translated comment */`, "//"},
		{"java", `// protected \u000a String s = "/* fake */";`, "//"},
		{"csharp", "var s = @\"hello \"\"\n// fake\n/* fake */\";", "//"},
		{"csharp", "var s = \"\"\"\n// fake\n/* fake */\n\"\"\";", "//"},
		{"csharp", "var s = $\"literal // fake {\"/* fake */\"}\";", "//"},
		{"csharp", "var s = $$\"\"\"\n// fake {literal} {{\"/* fake */\"}}\n\"\"\";", "//"},
		{"rust", "let s = br###\"\n// fake\n/* fake */\n\"###;", "//"},
		{"rust", "fn f<'a>(x: &'a str) { let c = '\\''; }", "//"},
		{"kotlin", "val s = \"\"\"\n// fake\n/* fake */\n\"\"\"", "//"},
		{"kotlin", "val s = \"${\"/* fake */\"} // fake\"", "//"},
		{"kotlin", "val `/* fake */` = 1", "//"},
		{"css", "a { content: \"/* fake */\"; background: url(data:fake/*literal*/); }", "/*"},
		{"sql", "SELECT '-- fake', 'it''s /* fake */', \"-- identifier\";", "--"},
		{"postgres", "SELECT $tag$\n-- fake\n/* fake */\n$tag$, E'it\\'s -- fake';", "--"},
		{"mysql", "SELECT '# fake', `-- fake`, 'it\\'s /* fake */', 1--2;", "--"},
		{"tsql", "SELECT [name]]-- fake], N'it''s /* fake */';", "--"},
		{
			"html",
			"<div title=\"<!-- fake -->\"></div>\n<script>let s = '<!-- fake -->';</script>\n<style>/* fake */</style>\n<textarea><!-- fake --></textarea>",
			"<!--",
		},
		{"perl", "my $s = \"# fake\"; my $t = '# fake';", "#"},
		{"perl", "my $s = q{# fake}; my $t = qq(foo (# fake)); my @a = qw(# fake);", "#"},
		{"perl", "my $r = qr{[#] /* fake */}; $s =~ s/# fake/# replacement/; $s =~ tr[#][x];", "#"},
		{"perl", "$s =~ /[#] fake/; print /# fake/; my $x = $a / $b;", "#"},
		{"perl", "my $s = <<'END';\n# fake\nEND", "#"},
		{"perl", "print <<~ONE, <<'TWO';\n  # fake\n  ONE\n# fake\nTWO", "#"},
		{"perl", "=pod\n# fake\n=head1 title\n=cut", "#"},
		{"perl", "my $last = $#array; my $v = $q;", "#"},
		{"perl", "custom /# fake/;", "#"},
		{"perl", "my $r = qr{[}#]}; my $s = $x // '# literal';", "#"},
		{"perl", "custom <<EOF;\n# fake\nEOF", "#"},
		{"perl", "format STDOUT =\n# literal format text\n.", "#"},
		{"perl", "  format STDOUT =\n# literal format text\n.", "#"},
		{"html", "<div title=\"İ <!-- fake -->\">İ</div>", "<!--"},
	}
	for _, tt := range tests {
		t.Run(tt.name+"/"+tt.source, func(t *testing.T) {
			real := tt.marker + " " + prose
			if tt.marker == "/*" {
				real += " */"
			}
			if tt.marker == "<!--" {
				real += " -->"
			}
			input := tt.source + "\n" + real + "\n"
			regions := scan(t, tt.name, input)
			got, err := languages.Format([]byte(input), tt.name, options)
			if err != nil {
				t.Fatal(err)
			}
			if !strings.HasPrefix(string(got), tt.source+"\n") {
				t.Fatalf("literal/source changed:\n%s", got)
			}
			if string(got) == input {
				t.Fatalf("real comment not formatted: %+v", regions)
			}
			analysis := cf.Analyze(regions, options)
			realLine := strings.Count(tt.source, "\n") + 1
			for line := range analysis.Lines {
				if line < realLine {
					t.Fatalf(
						"non-comment line %d exposed to actions: %+v",
						line,
						analysis.Lines[line],
					)
				}
			}
		})
	}
}

type commentStyle struct{ open, close string }

// Share the syntax cases between formatter pipeline and prose-search compatibility tests.
func commentStyles(name string) []commentStyle {
	styles := []commentStyle{{"/*", "*/"}, {"/**", "*/"}}
	switch name {
	case "html", "xml":
		return []commentStyle{{"<!--", "-->"}}
	case "perl", "python", "shell", "toml", "yaml":
		return []commentStyle{{"#", ""}}
	case "css":
		return styles
	case "sql", "postgres", "tsql":
		return append(styles, commentStyle{"--", ""})
	case "mysql":
		return append(styles, commentStyle{"--", ""}, commentStyle{"#", ""})
	}
	styles = append(styles, commentStyle{"//", ""})
	switch name {
	case "c", "cpp", "java", "csharp", "rust":
		styles = append(styles, commentStyle{"///", ""})
	}
	if name == "rust" {
		styles = append(styles, commentStyle{"//!", ""}, commentStyle{"/*!", "*/"})
	}
	return styles
}

func TestCommentStylesAcrossPipelines(t *testing.T) {
	for _, name := range languages.Names() {
		for _, style := range commentStyles(name) {
			for _, eol := range []string{"\n", "\r\n"} {
				t.Run(name+"/"+style.open+"/"+eol, func(t *testing.T) {
					input := style.open + " - " + prose
					cursor := len(input)
					if style.close != "" {
						input += " " + style.close
					}
					regions := scan(t, name, input)
					formatted, err := languages.Format([]byte(input), name, options)
					if err != nil {
						t.Fatal(err)
					}
					if string(formatted) == input {
						t.Fatalf("not wrapped: %s", input)
					}
					again, _ := languages.Format(formatted, name, options)
					if string(again) != string(formatted) {
						t.Fatalf("not idempotent:\n%s\nthen:\n%s", formatted, again)
					}
					analysis := cf.Analyze(regions, options)
					line := analysis.Lines[0]
					if line == nil || line.Context == nil || line.Context.Bullet == nil {
						t.Fatalf("missing action context: %+v", line)
					}
					live := cf.LiveRegions(
						input,
						regions,
						options,
						cf.Position{Line: 0, Character: cursor},
						nil,
					)
					if live == nil || live.Edit == nil || live.Edit.Text != string(formatted) {
						t.Fatalf("live/document mismatch: %+v / %s", live, formatted)
					}
					// Re-scan actual multiline output with both newline conventions.
					multiline := strings.ReplaceAll(string(formatted), "\n", eol) + eol
					once, _ := languages.Format([]byte(multiline), name, options)
					if string(once) != multiline {
						t.Fatalf("multiline layout changed: %q -> %q", multiline, once)
					}
					if style.close != "" {
						disabled := options
						disabled.BlockComments = false
						untouched, _ := languages.Format([]byte(input), name, disabled)
						if string(untouched) != input ||
							len(cf.Analyze(regions, disabled).Lines) > 0 ||
							cf.LiveRegions(
								input,
								regions,
								disabled,
								cf.Position{Character: cursor},
								nil,
							) != nil {
							t.Fatal("block switch ignored")
						}
					}
				})
			}
		}
	}
}

func TestProtectedSyntax(t *testing.T) {
	cases := []struct{ name, text string }{
		{"rust", "/* outer " + prose + " /* nested */ tail */"},
		{"kotlin", "/* outer " + prose + " /* nested */ tail */"},
		{"postgres", "/* outer " + prose + " /* nested */ tail */"},
		{"mysql", "/*! SELECT " + prose + " */"},
		{"mysql", "/*+ " + prose + " */"},
		{"sql", "/*+ " + prose + " */"},
		{"html", "<!--[if IE]>\n" + prose + "\n<![endif]-->"},
		{"html", "<!--#include " + prose + " -->"},
		{"perl", "__DATA__\n# " + prose},
		{"perl", "__END__\n# " + prose},
		{"perl", "__DATA__ # trailing comment\n# " + prose},
		{"perl", "#!/usr/bin/perl " + prose},
		{"cpp", "// NOLINT " + prose},
		{"css", "/* stylelint-disable " + prose + " */"},
		{"csharp", "/// <summary>\n/// " + prose + "\n/// </summary>"},
		{"java", "/**\n * @param value " + prose + "\n * continued tag " + prose + "\n */"},
		{"rust", "/// ```rust\n/// " + prose + "\n/// ```"},
	}
	for _, tt := range cases {
		t.Run(tt.name+"/"+tt.text, func(t *testing.T) {
			got, _ := languages.Format([]byte(tt.text), tt.name, options)
			if string(got) != tt.text {
				t.Fatalf("protected syntax changed:\n%s", got)
			}
			regions := scan(t, tt.name, tt.text)
			for _, line := range cf.Analyze(regions, options).Lines {
				if strings.TrimSpace(line.Content) != "" {
					t.Fatal("protected syntax exposed to actions")
				}
			}
			for i := 0; i <= strings.Count(tt.text, "\n"); i++ {
				if live := cf.LiveRegions(tt.text, regions, options, cf.Position{Line: i, Character: 5}, nil); live != nil &&
					live.Edit != nil {
					t.Fatal("protected syntax live edited")
				}
			}
		})
	}
}

func TestInterpolationComments(t *testing.T) {
	for _, tt := range []struct{ name, text string }{
		{"csharp", "var s = $\"{\n// " + prose + "\nvalue}\";"},
		{"csharp", "var s = $$\"\"\"\n{{\n/* " + prose + " */\nvalue}}\n\"\"\";"},
		{"kotlin", "val s = \"${\n// " + prose + "\nvalue}\""},
		{"kotlin", "val s = \"\"\"${\n/* " + prose + " */\nvalue}\"\"\""},
	} {
		t.Run(tt.name+"/"+tt.text, func(t *testing.T) {
			regions := scan(t, tt.name, tt.text)
			if len(regions) != 1 {
				t.Fatalf("real interpolation comment missing: %+v", regions)
			}
			got, _ := languages.Format([]byte(tt.text), tt.name, options)
			if string(got) == tt.text {
				t.Fatal("real interpolation comment not formatted")
			}
		})
	}
}

func FuzzScanners(f *testing.F) {
	for _, seed := range []string{"<!-->", "A0000000000000000 A000#00000000000000000\r00#0000000000000000000000000000000000000000000000000000000000000000", "<script>\n// alpha beta gamma delta\n</script>", "<style>\n/* alpha beta gamma delta */\n</style>", "<script TYPE=module>\n/**\n * 🙂 description\n */\n</SCRIPT>", "<script>\n<!-- <script>\n</script>\n-->\n</script>", "", "/*", "/**/", "/*\n", "<!--", "<!-- -->", "\"", "'", "// 🙂", "\\u002f*", "$\"{ /*", "qr{#}", "<<~'END'\n", "/* /* */ */"} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, text string) {
		if len(text) > 2048 {
			t.Skip()
		}
		for _, name := range []string{"c", "cpp", "java", "csharp", "rust", "kotlin", "css", "html", "sql", "postgres", "mysql", "tsql", "perl"} {
			regions := scan(t, name, text)
			cf.FormatRegions([]byte(text), regions, options)
			cf.Analyze(regions, options)
			for _, r := range regions {
				if r.Body != nil {
					for _, line := range r.Body.Lines {
						cf.LiveRegions(
							text,
							regions,
							options,
							cf.Position{Line: line.Line, Character: len(line.Before)},
							nil,
						)
					}
				}
			}
		}
	})
}

func TestUnfinishedBlocksAndStyleBoundaries(t *testing.T) {
	for _, name := range []string{"c", "cpp", "java", "csharp", "rust", "kotlin", "css", "sql", "postgres", "mysql", "tsql", "html"} {
		opener, closer := "/**", "*/"
		if name == "html" {
			opener, closer = "<!--", "-->"
		}
		input := opener + " " + prose
		regions := scan(t, name, input)
		got, _ := languages.Format([]byte(input), name, options)
		if string(got) == input || strings.Contains(string(got), closer) {
			t.Fatalf("%s: unfinished comment not preserved/wrapped: %s", name, got)
		}
		if len(cf.Analyze(regions, options).Lines) == 0 {
			t.Fatalf("%s: unfinished comment lacks actions", name)
		}
	}
	for _, name := range []string{"c", "cpp", "csharp", "rust", "java"} {
		input := "/// " + prose + "\n// " + prose
		regions := scan(t, name, input)
		if len(regions) != 2 || regions[0].Style.Prefix != "///" ||
			regions[1].Style.Prefix != "//" {
			t.Fatalf("%s: mixed markers merged: %+v", name, regions)
		}
		disabled := options
		disabled.BlockComments = false
		got, _ := languages.Format([]byte(input), name, disabled)
		if string(got) == input {
			t.Fatalf("%s: line docs disabled by block option", name)
		}
	}
}
