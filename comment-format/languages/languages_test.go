package languages_test

import (
	"bytes"
	"strings"
	"testing"

	"github.com/tlmorgan24/config/comment-format/commentformat"
	"github.com/tlmorgan24/config/comment-format/config"
	"github.com/tlmorgan24/config/comment-format/gowrap"
	"github.com/tlmorgan24/config/comment-format/jswrap"
	"github.com/tlmorgan24/config/comment-format/languages"
	"github.com/tlmorgan24/config/comment-format/pythonwrap"
	"github.com/tlmorgan24/config/comment-format/shellwrap"
)

func TestRegistryParity(t *testing.T) {
	t.Setenv("COMMENT_FORMAT_CONFIG", "../config.jsonc")
	settings, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	samples := map[string]string{"go": "//", "javascript": "//", "jsx": "//", "python": "#", "shell": "#"}
	options := commentformat.Options{Width: 24, TabWidth: 4, MinColWidth: 8, TableGap: 2}
	for id := range settings.Languages {
		t.Run(id, func(t *testing.T) {
			language, err := settings.Language(id)
			if err != nil {
				t.Fatal(err)
			}
			prefix := samples[language.Scanner]
			source := []byte(prefix + " - alpha beta gamma delta epsilon")
			regions, err := languages.Regions(source, language.Scanner)
			if err != nil {
				t.Fatal(err)
			}
			formatted, err := languages.Format(source, language.Scanner, options)
			if err != nil {
				t.Fatal(err)
			}
			if bytes.Equal(formatted, source) {
				t.Fatal("document formatting did not wrap")
			}
			live := commentformat.LiveRegions(string(source), regions, options, commentformat.Position{Line: 0, Character: len(source)}, nil)
			if live == nil || live.Edit == nil || live.Edit.Text != string(formatted) {
				t.Fatalf("live/document mismatch: %+v / %s", live, formatted)
			}
			line := commentformat.Analyze(regions, options).Lines[0]
			if line == nil || line.Prefix != prefix || line.Context == nil || !line.Context.Standard {
				t.Fatalf("actions lack shared bullet context: %+v", line)
			}
		})
	}
}

func TestRegionBoundaryAndLexicalExclusions(t *testing.T) {
	source := []byte("package p\nvar s = `\n// fake comment\n`\n//go:generate tool\n// real comment\n")
	regions, err := languages.Regions(source, "go")
	if err != nil {
		t.Fatal(err)
	}
	analysis := commentformat.Analyze(regions, commentformat.Options{TabWidth: 4})
	if len(analysis.Lines) != 1 || analysis.Lines[5] == nil {
		t.Fatalf("unexpected comments: %+v", analysis.Lines)
	}
	if _, err := languages.Regions(source, "unknown"); err == nil {
		t.Fatal("unknown scanner accepted")
	}
}

func BenchmarkPipelines(b *testing.B) {
	source := []byte(strings.Repeat("// alpha beta gamma delta epsilon zeta eta theta\nvar value = 1\n", 2000))
	options := commentformat.Options{Width: 40, TabWidth: 4, MinColWidth: 8, TableGap: 2}
	b.Run("document/original", func(b *testing.B) {
		for b.Loop() {
			gowrap.Format(source, options)
		}
	})
	b.Run("document/regions", func(b *testing.B) {
		for b.Loop() {
			languages.Format(source, "go", options)
		}
	})
	b.Run("live/original", func(b *testing.B) {
		for b.Loop() {
			commentformat.Live(string(source), gowrap.Comments(source), commentformat.Style{Prefix: "//"}, options, commentformat.Position{Line: 2000, Character: 40}, nil)
		}
	})
	b.Run("live/regions", func(b *testing.B) {
		for b.Loop() {
			regions, _ := languages.Regions(source, "go")
			commentformat.LiveRegions(string(source), regions, options, commentformat.Position{Line: 2000, Character: 40}, nil)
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
		{"go", "//", gowrap.Format}, {"javascript", "//", jswrap.Format}, {"python", "#", pythonwrap.Format}, {"shell", "#", shellwrap.Format},
	} {
		t.Run(family.name, func(t *testing.T) {
			for _, eol := range []string{"\n", "\r\n"} {
				for _, ending := range []string{"", eol} {
					source := strings.ReplaceAll("@ alpha beta gamma delta epsilon zeta\n@\n@ 1. first long bullet content with words\n@    continuation\ncode()\n  @ indented prose that wraps across several lines\n  @ short\ncode() @ long trailing comment with more words than the width allows\n@ key  long description that needs wrapping\n@ other  more text\n@ 🙂 unicode words and more words to wrap", "@", family.prefix)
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
