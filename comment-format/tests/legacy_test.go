package tests

import (
	"bytes"
	"github.com/tlmorgan24/config/comment-format/commentformat"
	"github.com/tlmorgan24/config/comment-format/languages"
	"strings"
	"testing"
)

func BenchmarkPipelines(b *testing.B) {
	source := []byte(
		strings.Repeat("// alpha beta gamma delta epsilon zeta eta theta\nvar value = 1\n", 2000),
	)
	options := commentformat.Options{Width: 40, TabWidth: 4, MinColWidth: 8, TableGap: 2}
	b.Run("document/original", func(b *testing.B) {
		for b.Loop() {
			legacyGoFormat(source, options)
		}
	})
	b.Run("document/regions", func(b *testing.B) {
		for b.Loop() {
			languages.Format(source, "go", options)
		}
	})
	b.Run("live/original", func(b *testing.B) {
		for b.Loop() {
			commentformat.Live(
				string(source),
				lineComments(source, "go"),
				commentformat.Style{Prefix: "//"},
				options,
				commentformat.Position{Line: 2000, Character: 40},
				nil,
			)
		}
	})
	b.Run("live/regions", func(b *testing.B) {
		for b.Loop() {
			regions, _ := languages.Regions(source, "go")
			commentformat.LiveRegions(
				string(source),
				regions,
				options,
				commentformat.Position{Line: 2000, Character: 40},
				nil,
			)
		}
	})
	b.Run("actions/analysis", func(b *testing.B) {
		for b.Loop() {
			regions, _ := languages.Regions(source, "go")
			commentformat.Analyze(regions, options)
		}
	})
}

func TestRegionFormattingPreservesExistingOutput(t *testing.T) {
	options := commentformat.Options{Width: 30, TabWidth: 4, MinColWidth: 8, TableGap: 2}
	for _, family := range []struct {
		name, prefix string
		format       func([]byte, commentformat.Options) []byte
	}{
		{"go", "//", legacyGoFormat}, {"javascript", "//", legacyJavascriptFormat}, {"python", "#", legacyPythonFormat}, {"shell", "#", legacyShellFormat},
	} {
		t.Run(family.name, func(t *testing.T) {
			for _, eol := range []string{"\n", "\r\n"} {
				for _, ending := range []string{"", eol} {
					source := strings.ReplaceAll(
						"@ alpha beta gamma delta epsilon zeta\n@\n@ 1. first long bullet content with words\n@    continuation\ncode()\n  @ indented prose that wraps across several lines\n  @ short\ncode() @ long trailing comment with more words than the width allows\n@ key  long description that needs wrapping\n@ other  more text\n@ 🙂 unicode words and more words to wrap",
						"@",
						family.prefix,
					)
					source = strings.ReplaceAll(source, "\n", eol) + ending
					want := family.format([]byte(source), options)
					got, err := languages.Format([]byte(source), family.name, options)
					if err != nil || !bytes.Equal(got, want) {
						t.Fatalf("got %q, want %q, err %v", got, want, err)
					}
				}
			}
		})
	}
}

func legacyGoFormat(source []byte, options commentformat.Options) []byte {
	return []byte(
		strings.Join(
			commentformat.Format(
				strings.SplitAfter(string(source), "\n"),
				lineComments(source, "go"),
				commentformat.Style{Prefix: "//"},
				options,
			),
			"",
		),
	)
}

func legacyJavascriptFormat(source []byte, options commentformat.Options) []byte {
	return []byte(
		strings.Join(
			commentformat.Format(
				strings.SplitAfter(string(source), "\n"),
				lineComments(source, "javascript"),
				commentformat.Style{Prefix: "//"},
				options,
			),
			"",
		),
	)
}

func legacyPythonFormat(source []byte, options commentformat.Options) []byte {
	return []byte(
		strings.Join(
			commentformat.Format(
				strings.SplitAfter(string(source), "\n"),
				lineComments(source, "python"),
				commentformat.Style{Prefix: "#"},
				options,
			),
			"",
		),
	)
}

func legacyShellFormat(source []byte, options commentformat.Options) []byte {
	return []byte(
		strings.Join(
			commentformat.Format(
				strings.SplitAfter(string(source), "\n"),
				lineComments(source, "shell"),
				commentformat.Style{Prefix: "#"},
				options,
			),
			"",
		),
	)
}

// Feeds scanner-confirmed line comments to the original line formatter for the legacy output
// comparison, independently of the region-formatting path.
func lineComments(source []byte, name string) []commentformat.Comment {
	regions, err := languages.Regions(source, name)
	if err != nil {
		panic(err)
	}
	var comments []commentformat.Comment
	for _, region := range regions {
		comments = append(comments, region.Lines...)
	}
	return comments
}
