package tests

import (
	"github.com/tlmorgan24/config/comment-format/languages"
	"testing"

	"github.com/tlmorgan24/config/comment-format/commentformat"
)

func TestJavascriptFormatWrapsSlashCommentsWithoutTouchingStrings(t *testing.T) {
	source := "const url = \"https://example.com\";\n// this comment is long enough to wrap\n"
	formatted, err := languages.Format(
		[]byte(source),
		"javascript",
		commentformat.Options{Width: 30, TabWidth: 4, MinColWidth: 30},
	)
	if err != nil {
		t.Fatal(err)
	}
	got := string(formatted)
	want := "const url = \"https://example.com\";\n// this comment is long enough\n// to wrap\n"
	if got != want {
		t.Fatalf("got:\n%s\nwant:\n%s", got, want)
	}
}

func TestJavascriptFormatIgnoresBlockComments(t *testing.T) {
	source := "/* not a line comment */\n// this comment is long enough to wrap\n"
	formatted, err := languages.Format(
		[]byte(source),
		"javascript",
		commentformat.Options{Width: 30, TabWidth: 4, MinColWidth: 30},
	)
	if err != nil {
		t.Fatal(err)
	}
	got := string(formatted)
	want := "/* not a line comment */\n// this comment is long enough\n// to wrap\n"
	if got != want {
		t.Fatalf("got:\n%s\nwant:\n%s", got, want)
	}
}
