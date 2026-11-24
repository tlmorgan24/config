package commentformat

import (
	"strings"
	"testing"
)

func TestDisplayWidthTabStops(t *testing.T) {
	for _, tc := range []struct {
		text                  string
		start, tabWidth, want int
	}{
		{"\t", 0, 4, 4},
		{"a\tb", 0, 4, 5},
		{"abcd\t", 0, 4, 8},
		{"\t\t", 1, 4, 7},
		{"a\tb", 2, 4, 3},
		{"a\tb", 2, 8, 7},
		{"界\tx", 0, 4, 5},
		{"e\u0301\tx", 1, 4, 4},
	} {
		if got := displayWidthAt(tc.text, tc.start, Options{TabWidth: tc.tabWidth}); got != tc.want {
			t.Errorf(
				"width of %q at column %d with tab size %d = %d, want %d",
				tc.text,
				tc.start,
				tc.tabWidth,
				got,
				tc.want,
			)
		}
	}
}

func TestFormatTabStops(t *testing.T) {
	for _, tc := range []struct {
		name, source, want string
		width              int
	}{
		{"comment gap", "#\tone two three\n", "#\tone two three\n", 17},
		{"mixed indentation", " \t#\tone two three\n", " \t#\tone two three\n", 21},
		{"bullet continuation", "# -\tone two\n#   three four\n", "# -\tone two three\n#   four\n", 17},
		{"table cell", "# a\tb  one two three four\n# ccc  five six seven\n", "# a\tb  one two three\n#      four\n# ccc  five six seven\n", 21},
		{"later table cell", "# a  x\ty  one two\n# b  zzz  three four\n", "# a  x\ty  one two\n# b  zzz   three four\n", 21},
		{"trailing comment fits", "x\t# one two\n", "x\t# one two\n", 13},
	} {
		t.Run(tc.name, func(t *testing.T) {
			options := Options{TabWidth: 4, MinColWidth: 8}
			got := formatText(tc.source, tc.width, options)
			if got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
			if again := formatText(got, tc.width, options); again != got {
				t.Fatalf("second pass changed output to %q", again)
			}
		})
	}
}

func TestLiveAndAnalyzeTabStops(t *testing.T) {
	source := "# -\tone two\n#   three four"
	lines := strings.Split(source, "\n")
	var comments []Comment
	for i, line := range lines {
		comments = append(
			comments,
			Comment{Line: i, Content: line[1:], Standalone: true, LineContents: line},
		)
	}
	style := Style{Prefix: "#"}
	options := Options{Width: 17, TabWidth: 4, MinColWidth: 8}
	want := "# -\tone two three\n#   four"
	result := Live(
		source,
		comments,
		style,
		options,
		Position{Line: 1, Character: len(lines[1])},
		nil,
	)
	if result == nil || result.Edit == nil || result.Edit.Text != want {
		t.Fatalf("live reflow should produce %q, got %+v", want, result)
	}
	analysis := Analyze(LineRegions(comments, style), options)
	for i := range lines {
		ctx := analysis.Lines[i].Context
		if ctx == nil || ctx.Line != 0 || ctx.TextSeparator == nil || *ctx.TextSeparator != "   " {
			t.Fatalf("line %d should continue the bullet at column 4, got %+v", i, ctx)
		}
	}
}
