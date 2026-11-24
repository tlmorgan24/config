package tests

import (
	"github.com/tlmorgan24/config/comment-format/languages"
	"testing"

	"github.com/tlmorgan24/config/comment-format/commentformat"
)

func TestShellFormatWrapsHashCommentsWithoutTouchingStrings(t *testing.T) {
	source := "command --message '# this is not a comment'\n# this comment is long enough to wrap\n"
	formatted, err := languages.Format(
		[]byte(source),
		"shell",
		commentformat.Options{Width: 30, TabWidth: 4, MinColWidth: 30},
	)
	if err != nil {
		t.Fatal(err)
	}
	got := string(formatted)
	want := "command --message '# this is not a comment'\n# this comment is long enough\n# to wrap\n"
	if got != want {
		t.Fatalf("got:\n%s\nwant:\n%s", got, want)
	}
}

func TestShellFormatPromotesLongTrailingComments(t *testing.T) {
	source := "value=1 # this trailing explanation is long enough to move above the code\n"
	formatted, err := languages.Format(
		[]byte(source),
		"shell",
		commentformat.Options{Width: 40, TabWidth: 4, MinColWidth: 30},
	)
	if err != nil {
		t.Fatal(err)
	}
	got := string(formatted)
	want := "# this trailing explanation is long\n# enough to move above the code\nvalue=1\n"
	if got != want {
		t.Fatalf("got:\n%s\nwant:\n%s", got, want)
	}
}

func TestShellFormatRecognizesCommentsAfterShellOperators(t *testing.T) {
	source := "first;# this comment is long enough to wrap after an operator\n"
	formatted, err := languages.Format(
		[]byte(source),
		"shell",
		commentformat.Options{Width: 30, TabWidth: 4, MinColWidth: 30},
	)
	if err != nil {
		t.Fatal(err)
	}
	got := string(formatted)
	want := "# this comment is long enough\n# to wrap after an operator\nfirst;\n"
	if got != want {
		t.Fatalf("got:\n%s\nwant:\n%s", got, want)
	}
}
