package tests

import (
	"bytes"
	"testing"

	"github.com/tlmorgan24/config/comment-format/commentformat"
	"github.com/tlmorgan24/config/comment-format/config"
	"github.com/tlmorgan24/config/comment-format/languages"
)

func TestRegistryParity(t *testing.T) {
	t.Setenv("COMMENT_FORMAT_CONFIG", "../config.jsonc")
	settings, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	samples := map[string]string{
		"go":         "//",
		"javascript": "//",
		"jsx":        "//",
		"python":     "#",
		"shell":      "#",
		"c":          "//",
		"cpp":        "//",
		"csharp":     "//",
		"java":       "//",
		"rust":       "//",
		"kotlin":     "//",
		"css":        "/*",
		"html":       "<!--",
		"xml":        "<!--",
		"toml":       "#",
		"yaml":       "#",
		"sql":        "--",
		"perl":       "#",
	}
	options := commentformat.Options{
		BlockComments: true,
		Width:         24,
		TabWidth:      4,
		MinColWidth:   8,
		TableGap:      2,
	}
	for id := range settings.Languages {
		t.Run(id, func(t *testing.T) {
			language, err := settings.Language(id)
			if err != nil {
				t.Fatal(err)
			}
			prefix := samples[language.Scanner]
			source := []byte(prefix + " - alpha beta gamma delta epsilon")
			cursor := len(source)
			if prefix == "/*" {
				source = append(source, []byte(" */")...)
			}
			if prefix == "<!--" {
				source = append(source, []byte(" -->")...)
			}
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
			live := commentformat.LiveRegions(
				string(source),
				regions,
				options,
				commentformat.Position{Line: 0, Character: cursor},
				nil,
			)
			if live == nil || live.Edit == nil || live.Edit.Text != string(formatted) {
				t.Fatalf("live/document mismatch: %+v / %s", live, formatted)
			}
			line := commentformat.Analyze(regions, options).Lines[0]
			if line == nil || line.Prefix != prefix || line.Context == nil ||
				!line.Context.Standard {
				t.Fatalf("actions lack shared bullet context: %+v", line)
			}
		})
	}
}

func TestRegionBoundaryAndLexicalExclusions(t *testing.T) {
	source := []byte(
		"package p\nvar s = `\n// fake comment\n`\n//go:generate tool\n// real comment\n",
	)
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
