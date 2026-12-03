package main

import (
	"os"
	"strings"
	"testing"
	"unicode/utf16"

	"github.com/tlmorgan24/config/comment-format/commentformat"
)

func marked(s string) (string, commentformat.Position) {
	at := strings.Index(s, "|")
	before := s[:at]
	line := strings.Count(before, "\n")
	start := strings.LastIndex(before, "\n") + 1
	return strings.Replace(
		s,
		"|",
		"",
		1,
	), commentformat.Position{
		Line:      line,
		Character: len(utf16.Encode([]rune(before[start:]))),
	}
}

func liveMarked(
	t *testing.T,
	input, language string,
	width int,
	protected ...int,
) (string, *commentformat.LiveResult) {
	t.Helper()
	source, cursor := marked(input)
	result := reflow(
		request{
			Source:      source,
			Language:    language,
			Cursor:      cursor,
			Protected:   protected,
			Width:       width,
			TabWidth:    4,
			MinColWidth: 8,
		},
	)
	if result == nil || result.Edit == nil {
		return input, result
	}
	e := result.Edit
	lines := strings.Split(source, "\n")
	replacement := strings.Split(e.Text, "\n")
	lines = append(
		append(append([]string{}, lines[:e.First]...), replacement...),
		lines[e.Last+1:]...)
	line := lines[e.Cursor.Line]
	units, at := 0, 0
	for i, r := range line {
		if units == e.Cursor.Character {
			at = i
			break
		}
		units += utf16.RuneLen(r)
		at = i + len(string(r))
	}
	lines[e.Cursor.Line] = line[:at] + "|" + line[at:]
	return strings.Join(lines, "\n"), result
}

func TestLive(t *testing.T) {
	tests := []struct {
		name, input, want, language string
		width                       int
		protected                   []int
	}{
		{
			name:  "overflow follows typed word",
			input: "// alpha beta gamma del|ta epsilon",
			want:  "// alpha beta gamma\n// del|ta epsilon",
			width: 22,
		},
		{
			name:  "underflow pulls words up",
			input: "// alpha|\n// beta gamma",
			want:  "// alpha| beta gamma",
			width: 30,
		},
		{
			name:  "trailing typing space survives",
			input: "// alpha beta gamma delta |",
			want:  "// alpha beta gamma\n// delta |",
			width: 22,
		},
		{
			name:  "space at wrap follows next word",
			input: "// alpha beta gamma |delta",
			want:  "// alpha beta gamma\n// |delta",
			width: 22,
		},
		{
			name:  "unicode caret uses UTF16",
			input: "// 🙂 alpha beta gam|ma delta",
			want:  "// 🙂 alpha beta\n// gam|ma delta",
			width: 20,
		},
		{
			name:      "protected Enter stays split",
			input:     "// alpha\n// be|ta gamma",
			want:      "// alpha\n// be|ta gamma",
			width:     30,
			protected: []int{1},
		},
		{
			name:      "protected lower segment still wraps",
			input:     "// alpha\n// beta gamma delta eps|ilon",
			want:      "// alpha\n// beta gamma delta\n// eps|ilon",
			width:     22,
			protected: []int{1},
		},
		{
			name:      "protected upper segment still wraps",
			input:     "// alpha beta gamma del|ta\n// epsilon",
			want:      "// alpha beta gamma\n// del|ta\n// epsilon",
			width:     22,
			protected: []int{1},
		},
		{
			name:      "several protected breaks",
			input:     "// alpha\n// beta\n// gamma del|ta epsilon",
			want:      "// alpha\n// beta\n// gamma del|ta epsilon",
			width:     25,
			protected: []int{1, 2},
		},
		{
			name:  "standard bullet hanging indent",
			input: "// - alpha beta gamma del|ta",
			want:  "// - alpha beta gamma\n//   del|ta",
			width: 22,
		},
		{
			name:  "bullet sibling separate",
			input: "// - alpha|\n// - beta gamma",
			want:  "// - alpha|\n// - beta gamma",
			width: 30,
		},
		{
			name:     "word bullet keeps context",
			input:    "# Args:\n#   name: alpha beta gam|ma delta\n#   next: untouched text",
			want:     "# Args:\n#   name: alpha beta\n#         gam|ma delta\n#   next: untouched text",
			language: "python",
			width:    25,
		},
		{
			name:     "whitespace bullet keeps context",
			input:    "# Args:\n#   alpha beta gamma del|ta\n#   next item",
			want:     "# Args:\n#   alpha beta gamma\n#     del|ta\n#   next item",
			language: "python",
			width:    24,
		},
		{
			name:     "own line marker preserved",
			input:    "# Args:\n#   name:\n#     alpha beta gamma del|ta",
			want:     "# Args:\n#   name:\n#     alpha beta gamma\n#     del|ta",
			language: "python",
			width:    24,
		},
		{
			name:      "bare marker protection",
			input:     "// -\n//   alpha beta gam|ma delta",
			want:      "// -\n//   alpha beta gam|ma\n//   delta",
			width:     23,
			protected: []int{1},
		},
		{name: "new bullet typing space survives", input: "// - |", want: "// - |", width: 20},
		{
			name:      "blank stays editable",
			input:     "// alpha\n// |",
			want:      "// alpha\n// |",
			width:     20,
			protected: []int{1},
		},
		{
			name:  "directive excluded",
			input: "//go:generate some very long com|mand",
			want:  "//go:generate some very long com|mand",
			width: 15,
		},
		{
			name:  "trailing comment excluded",
			input: "x := 1 // alpha beta gam|ma delta",
			want:  "x := 1 // alpha beta gam|ma delta",
			width: 15,
		},
		{
			name:  "Go raw string excluded",
			input: "package p\nvar s = `\n// alpha beta gam|ma delta\n`",
			want:  "package p\nvar s = `\n// alpha beta gam|ma delta\n`",
			width: 15,
		},
		{
			name:     "Python triple string excluded",
			input:    "s = '''\n# alpha beta gam|ma delta\n'''",
			want:     "s = '''\n# alpha beta gam|ma delta\n'''",
			language: "python",
			width:    15,
		},
		{
			name:     "JS template excluded",
			input:    "const s = `\n// alpha beta gam|ma delta\n`;",
			want:     "const s = `\n// alpha beta gam|ma delta\n`;",
			language: "javascript",
			width:    15,
		},
		{
			name:  "only active paragraph",
			input: "// alpha beta gamma delta\n//\n// eps|ilon\n// zeta eta",
			want:  "// alpha beta gamma delta\n//\n// eps|ilon zeta eta",
			width: 25,
		},

		{
			name:  "single-row table wraps",
			input: "// alpha  be|ta gamma delta",
			want:  "// alpha  be|ta\n//        gamma\n//        delta",
			width: 16,
		},
		{
			name:     "single-row table after intro wraps",
			input:    "# Options:\n#   --all   al|pha beta gamma delta",
			want:     "# Options:\n#   --all  al|pha\n#          beta\n#          gamma\n#          delta",
			language: "shellscript",
			width:    20,
		},
		{
			name:  "single-row continuation reflows",
			input: "// a     alpha beta\n//       gam|ma delta",
			want:  "// a  alpha beta\n//    gam|ma\n//    delta",
			width: 16,
		},
		{
			name:  "accidental extra separator splits table",
			input: "// a  alpha beta\n// bb  gamma  del|ta\n// c  epsilon zeta",
			want:  "// a  alpha beta\n// bb  gamma  del|ta\n// c  epsilon zeta",
			width: 16,
		},
		{
			name:  "table shrinks old padding",
			input: "// a        alpha be|ta\n// bb       gamma",
			want:  "// a   alpha be|ta\n// bb  gamma",
			width: 40,
		},
		{
			name:  "table cursor in removed padding",
			input: "// a       | alpha\n// bb       gamma",
			want:  "// a   |alpha\n// bb  gamma",
			width: 40,
		},
		{
			name:  "table continuation follows alignment",
			input: "// a        alpha beta\n//          gam|ma\n// bb       delta",
			want:  "// a   alpha beta\n//     gam|ma\n// bb  delta",
			width: 20,
		},
		{
			name:  "table alignment and wrapping",
			input: "// a  alpha beta gamma del|ta\n// bb  epsilon zeta",
			want:  "// a   alpha beta gamma\n//     del|ta\n// bb  epsilon zeta",
			width: 25,
		},
		{
			name:     "own-line marker typing gap",
			input:    "# Args:\n#   name: |\n#     content",
			want:     "# Args:\n#   name: |\n#     content",
			language: "python",
			width:    30,
		},
		{
			name:  "active multiple spaces preserved",
			input: "// alpha  |beta",
			want:  "// alpha  |beta",
			width: 30,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			language := tt.language
			if language == "" {
				language = "go"
			}
			got, _ := liveMarked(t, tt.input, language, tt.width, tt.protected...)
			if got != tt.want {
				t.Fatalf("got:\n%s\nwant:\n%s", got, tt.want)
			}
		})
	}
}

func TestLiveCRLF(t *testing.T) {
	source, cursor := marked("// alpha beta gamma del|ta\r\ncode()")
	result := reflow(
		request{
			Source:      source,
			Language:    "go",
			Cursor:      cursor,
			Width:       22,
			TabWidth:    4,
			MinColWidth: 8,
		},
	)
	if result == nil || result.Edit == nil ||
		result.Edit.Text != "// alpha beta gamma\r\n// delta" {
		t.Fatalf("unexpected result: %+v", result)
	}
}

func TestLiveConfiguredTableGap(t *testing.T) {
	source, cursor := marked("// a        alpha|\n// bb       beta")
	result := reflow(
		request{
			Source:      source,
			Language:    "go",
			Cursor:      cursor,
			Width:       40,
			TabWidth:    4,
			MinColWidth: 8,
			TableGap:    4,
		},
	)
	if result == nil || result.Edit == nil || result.Edit.Text != "// a     alpha\n// bb    beta" {
		t.Fatalf("unexpected result: %+v", result)
	}
}

func TestLiveSingleRowTableIsIdentified(t *testing.T) {
	_, result := liveMarked(t, "// alpha   be|ta gamma delta", "go", 16)
	if result == nil || result.First != 0 || result.Last != 0 || !result.SingleRowTable || result.Edit == nil {
		t.Fatalf("expected a recognized single-row table with a formatting edit: %+v", result)
	}
}

func TestMain(m *testing.M) {
	os.Setenv("COMMENT_FORMAT_CONFIG", "../../config.jsonc")
	os.Exit(m.Run())
}

func TestSharedSnapshotAndRequestErrors(t *testing.T) {
	s := &server{}
	r := request{
		Operation:   "analyze",
		Scanner:     "go",
		Source:      "// 1. hello",
		Width:       40,
		TabWidth:    4,
		MinColWidth: 8,
		TableGap:    2,
	}
	first := s.handle(r).(*commentformat.Analysis)
	if s.handle(r) != first {
		t.Fatal("same snapshot was analyzed twice")
	}
	r.Operation = "reflow"
	if _, ok := s.handle(r).(*commentformat.LiveResult); !ok {
		t.Fatal("live did not reuse scanner")
	}
	if s.analysis != first {
		t.Fatal("live discarded reusable analysis")
	}
	r.Operation = "analyze"
	r.TabWidth = 8
	if s.handle(r) == first {
		t.Fatal("indentation change reused structural analysis")
	}
	r.Scanner = "missing"
	if _, ok := s.handle(r).(map[string]string); !ok {
		t.Fatal("unknown scanner did not return an error")
	}
	r.Scanner = "go"
	r.Source = "// 2. changed"
	if s.handle(r) == first {
		t.Fatal("changed source reused old analysis")
	}
	r.Operation = "unknown"
	if _, ok := s.handle(r).(map[string]string); !ok {
		t.Fatal("unknown operation accepted")
	}
	r.Operation = "analyze"
	r.TabWidth = 0
	if _, ok := s.handle(r).(map[string]string); !ok {
		t.Fatal("invalid options accepted")
	}
}

func TestActionAnalysisTargetsWholeLexicalRegions(t *testing.T) {
	s := &server{}
	r := request{
		Operation:   "analyze",
		Scanner:     "go",
		Source:      "// first\n// more first\ncode()\n// second\n// more second",
		Lines:       []int{1},
		Width:       40,
		TabWidth:    4,
		MinColWidth: 8,
		TableGap:    2,
	}
	result := s.handle(r).(*commentformat.Analysis)
	if len(result.Lines) != 2 || result.Lines[0] == nil || result.Lines[1] == nil {
		t.Fatalf("unexpected region: %+v", result.Lines)
	}
	r.Lines = []int{4}
	result = s.handle(r).(*commentformat.Analysis)
	if len(result.Lines) != 2 || result.Lines[3] == nil || result.Lines[4] == nil {
		t.Fatalf("cursor movement reused the wrong region: %+v", result.Lines)
	}
	r.Lines = []int{1, 4}
	result = s.handle(r).(*commentformat.Analysis)
	if len(result.Lines) != 4 {
		t.Fatalf("multiple cursors lost comments: %+v", result.Lines)
	}
}

// Exercises the production request handler for the existing live-reflow fixtures.
func reflow(r request) *commentformat.LiveResult {
	if r.TableGap == 0 {
		r.TableGap = 2
	}
	result := (&server{}).handle(r)
	if err, ok := result.(map[string]string); ok {
		panic(err["error"])
	}
	return result.(*commentformat.LiveResult)
}

func TestClipboardContextIsIndependentOfWrapping(t *testing.T) {
	for _, fixture := range []struct {
		scanner, source, marker string
		line, start, end        int
	}{
		{"javascript", "/**\n * @param 🙂 value\n */", "*", 1, 2, 18},
		{"rust", "//! description", "//!", 0, 3, 15},
		{"html", "<script>\n// description\n</script>", "//", 1, 2, 14},
		{"html", "<!-- description -->", "", 0, 4, 17},
		{"css", "/* description */", "", 0, 2, 15},
		{"mysql", "# description", "#", 0, 1, 13},
	} {
		t.Run(fixture.scanner+fixture.source, func(t *testing.T) {
			s := &server{}
			result := s.handle(request{Operation: "clipboard", Scanner: fixture.scanner, Source: fixture.source}).(commentformat.ClipboardContext)
			line, ok := result.Lines[fixture.line]
			if !ok || line.Marker != fixture.marker || line.Start != fixture.start || line.End != fixture.end {
				t.Fatalf("unexpected body span: %+v", line)
			}
			if line.ContentStart <= line.Start || line.Continuation == "" {
				t.Fatalf("missing whitespace context: %+v", line)
			}
		})
	}
}

func TestClipboardContextExcludesStringsAndIncludesFences(t *testing.T) {
	for _, fixture := range []struct{ scanner, source string }{
		{"python", "value = '''\n# literal\n'''"},
		{"javascript", "const value = `\n// literal\n`;"},
		{"go", "package p\nvar value = `\n// literal\n`"},
	} {
		result := (&server{}).handle(request{Operation: "clipboard", Scanner: fixture.scanner, Source: fixture.source}).(commentformat.ClipboardContext)
		if len(result.Lines) != 0 {
			t.Fatalf("string exposed as comment: %+v", result)
		}
	}
	result := (&server{}).handle(request{Operation: "clipboard", Scanner: "javascript", Source: "/**\n * ```js\n * const value = 1;\n * ```\n */"}).(commentformat.ClipboardContext)
	if _, ok := result.Lines[2]; !ok {
		t.Fatal("fenced example unavailable to clipboard")
	}
	if result.Ranges[0].Opening == nil || result.Ranges[0].Closing == nil {
		t.Fatal("missing delimiters")
	}
}

func TestClipboardDefaultsAndMarkerIndentation(t *testing.T) {
	for _, fixture := range []struct{ scanner, line, opening, closing string }{
		{"javascript", "//", "", ""}, {"python", "#", "", ""},
		{"sql", "--", "", ""}, {"mysql", "--", "", ""},
		{"css", "", "/*", "*/"}, {"html", "", "<!--", "-->"},
	} {
		result := (&server{}).handle(request{Operation: "clipboard", Scanner: fixture.scanner}).(commentformat.ClipboardContext)
		if len(result.Syntaxes) == 0 || result.Syntaxes[0].Line != fixture.line ||
			result.Syntaxes[0].Opening != fixture.opening || result.Syntaxes[0].Closing != fixture.closing {
			t.Fatalf("%s has incorrect defaults: %+v", fixture.scanner, result.Syntaxes)
		}
	}
	result := (&server{}).handle(request{Operation: "clipboard", Scanner: "python", Source: "  # first\n    # second"}).(commentformat.ClipboardContext)
	if result.Lines[0].Indentation != "  " || result.Lines[1].Indentation != "    " {
		t.Fatalf("relative marker positions lost: %+v", result.Lines)
	}
	result = (&server{}).handle(request{Operation: "clipboard", Language: "go"}).(commentformat.ClipboardContext)
	if len(result.Syntaxes) != 1 || result.Syntaxes[0].Line != "//" {
		t.Fatal("configured-language requests lost the default comment syntax")
	}
}
