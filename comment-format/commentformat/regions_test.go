package commentformat

import (
	"testing"
)

func TestExplicitRegionBoundariesArePreserved(t *testing.T) {
	source := []byte("// alpha\n// beta")
	comments := []Comment{
		{Line: 0, Content: " alpha", Standalone: true, LineContents: "// alpha"},
		{Line: 1, Content: " beta", Standalone: true, LineContents: "// beta"},
	}
	style := Style{Prefix: "//"}
	regions := []Region{
		{
			Kind:  "line",
			Start: Position{Line: 0},
			End:   Position{Line: 0},
			Lines: comments[:1],
			Style: style,
		},
		{
			Kind:  "line",
			Start: Position{Line: 1},
			End:   Position{Line: 1},
			Lines: comments[1:],
			Style: style,
		},
	}
	options := Options{Width: 40, TabWidth: 4, MinColWidth: 8, TableGap: 2}
	if got := string(FormatRegions(source, regions, options)); got != string(source) {
		t.Fatalf("regions merged: %q", got)
	}
	live := LiveRegions(string(source), regions, options, Position{Line: 0, Character: 8}, nil)
	if live == nil || live.Last != 0 || live.Edit != nil {
		t.Fatalf("live crossed region: %+v", live)
	}
	analysis := Analyze(regions, options)
	if analysis.Lines[0].Region == analysis.Lines[1].Region {
		t.Fatal("actions lost region boundaries")
	}
}

func TestLineRegionRangesUseEditorCoordinates(t *testing.T) {
	comments := []Comment{
		{Line: 2, Column: len("🙂 "), Content: " content", LineContents: "🙂 // content"},
	}
	regions := LineRegions(comments, Style{Prefix: "//"})
	if len(regions) != 1 || regions[0].Start.Character != 3 || regions[0].End.Character != 13 {
		t.Fatalf("unexpected region coordinates: %+v", regions)
	}
}

func TestUnimplementedRegionsRemainUntouched(t *testing.T) {
	source := []byte("/* alpha beta gamma */")
	regions := []Region{
		{
			Kind:  "block",
			Start: Position{},
			End:   Position{},
			Lines: []Comment{{Content: " alpha beta gamma "}},
			Style: Style{Prefix: " *"},
		},
	}
	for _, enabled := range []bool{false, true} {
		options := Options{
			Width:         10,
			TabWidth:      4,
			MinColWidth:   8,
			TableGap:      2,
			BlockComments: enabled,
		}
		if got := string(FormatRegions(source, regions, options)); got != string(source) {
			t.Fatalf("unsupported region changed: %q", got)
		}
		if LiveRegions(string(source), regions, options, Position{Character: 5}, nil) != nil {
			t.Fatal("unsupported region reflowed")
		}
		if len(Analyze(regions, options).Lines) > 0 {
			t.Fatal("unsupported region exposed to actions")
		}
	}
}

func BenchmarkLongCommentRegions(b *testing.B) {
	comments := make([]Comment, 4000)
	for i := range comments {
		comments[i] = Comment{
			Line:         i,
			Content:      " alpha beta gamma delta epsilon",
			Standalone:   true,
			LineContents: "// alpha beta gamma delta epsilon",
		}
	}
	b.ReportAllocs()
	for b.Loop() {
		LineRegions(comments, Style{Prefix: "//"})
	}
}
