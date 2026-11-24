package tests

import (
	"github.com/tlmorgan24/config/comment-format/languages"
	"testing"

	"github.com/tlmorgan24/config/comment-format/commentformat"
)

func TestPythonFormatWrapsCommentsWithoutTouchingStrings(t *testing.T) {
	source := "message = '# not a comment'\n# this comment is long enough to wrap\n"
	formatted, err := languages.Format(
		[]byte(source),
		"python",
		commentformat.Options{Width: 30, TabWidth: 4, MinColWidth: 30},
	)
	if err != nil {
		t.Fatal(err)
	}
	got := string(formatted)
	want := "message = '# not a comment'\n# this comment is long enough\n# to wrap\n"
	if got != want {
		t.Fatalf("got:\n%s\nwant:\n%s", got, want)
	}
}

func TestPythonFormatIgnoresTripleQuotedStrings(t *testing.T) {
	source := "\"\"\"\n# not a comment\n\"\"\"\n# this comment is long enough to wrap\n"
	formatted, err := languages.Format(
		[]byte(source),
		"python",
		commentformat.Options{Width: 30, TabWidth: 4, MinColWidth: 30},
	)
	if err != nil {
		t.Fatal(err)
	}
	got := string(formatted)
	want := "\"\"\"\n# not a comment\n\"\"\"\n# this comment is long enough\n# to wrap\n"
	if got != want {
		t.Fatalf("got:\n%s\nwant:\n%s", got, want)
	}
}
