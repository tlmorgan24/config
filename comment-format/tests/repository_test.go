package tests

import (
	"bytes"
	"strings"
	"testing"

	"github.com/tlmorgan24/config/comment-format/commentformat"
	"github.com/tlmorgan24/config/comment-format/languages"
)

func TestRepositoryTrailingPromotionKeepsParagraphBoundary(t *testing.T) {
	for _, family := range []struct{ scanner, prefix, code string }{
		{"shell", "#", "value=1"},
		{"go", "//", "var value = 1"},
		{"javascript", "//", "const value = 1;"},
		{"python", "#", "value = 1"},
		{"perl", "#", "my $value = 1;"},
	} {
		t.Run(family.scanner, func(t *testing.T) {
			for _, eol := range []string{"\n", "\r\n"} {
				for _, ending := range []string{"", eol} {
					source := family.prefix + " Section heading" + eol + family.code + "  " + family.prefix + " explanation belonging to this value" + ending
					want := family.prefix + " Section heading" + eol + family.prefix + eol + family.prefix + " explanation belonging to" + eol + family.prefix + " this value" + eol + family.code + ending
					opts := commentformat.Options{Width: 28, TabWidth: 4, MinColWidth: 8}
					got, err := languages.Format([]byte(source), family.scanner, opts)
					if err != nil || string(got) != want {
						t.Fatalf("got %q, err %v; want %q", got, err, want)
					}
					again, err := languages.Format(got, family.scanner, opts)
					if err != nil || !bytes.Equal(got, again) {
						t.Fatalf("second format changed %q to %q: %v", got, again, err)
					}
				}
			}
		})
	}
}

func TestRepositorySectionRulesAndFencedExamples(t *testing.T) {
	for _, scanner := range []string{"go", "shell", "perl", "javascript"} {
		t.Run(scanner, func(t *testing.T) {
			prefix := "#"
			if scanner == "go" || scanner == "javascript" {
				prefix = "//"
			}
			for _, fence := range []string{"```", "`````"} {
				lines := []string{
					" -------------------------", " Section title", " -------------------------",
					"", " " + fence + "sh", "   shellify [-f] [DEST] <<'EOF'",
					"   p -l 'print $F[0]'", "   EOF", "   --- literal example ----------------------------------------",
					"   \"//    a\\n//      b\" becomes \"// a\\n//   b\".", "", " " + fence,
					" paragraph after the example with enough words to wrap",
				}
				source := prefix + strings.Join(lines, "\n"+prefix) + "\n"
				opts := commentformat.Options{Width: 32, TabWidth: 4, MinColWidth: 8}
				got, err := languages.Format([]byte(source), scanner, opts)
				if err != nil {
					t.Fatal(err)
				}
				protected := prefix + strings.Join(lines[:len(lines)-1], "\n"+prefix) + "\n"
				if !bytes.HasPrefix(got, []byte(protected)) {
					t.Fatalf("lost section or example structure:\n%s", got)
				}
				again, err := languages.Format(got, scanner, opts)
				if err != nil || !bytes.Equal(got, again) {
					t.Fatalf("second format changed %q to %q: %v", got, again, err)
				}
				regions, _ := languages.Regions([]byte(source), scanner)
				for line := 4; line < len(lines)-1; line++ {
					live := commentformat.LiveRegions(
						source,
						regions,
						opts,
						commentformat.Position{
							Line:      line,
							Character: len(prefix) + len(lines[line]),
						},
						nil,
					)
					if live != nil && live.Edit != nil {
						t.Fatalf("live reflow changed fenced line %d: %+v", line, live.Edit)
					}
				}
			}
		})
	}
}

func TestRepositoryPerlReferenceDoesNotHideFollowingComments(t *testing.T) {
	for _, variable := range []string{"$s", "$q", "@s", "%q"} {
		source := "my $doc = PPI::Document->new(\\" + variable + "->{body});\n# These restrictions apply only to composed stages. Ordinary variables live in a separate package per stage.\n"
		opts := commentformat.Options{Width: 60, TabWidth: 4, MinColWidth: 8}
		got, err := languages.Format([]byte(source), "perl", opts)
		if err != nil || bytes.Equal(got, []byte(source)) {
			t.Fatalf("comment after reference to %s was missed: %s, %v", variable, got, err)
		}
		if !bytes.HasPrefix(got, []byte(strings.Split(source, "\n")[0]+"\n")) {
			t.Fatalf("reference changed: %s", got)
		}
	}
}

func TestRepositoryDecorativeHeadingFitsWidth(t *testing.T) {
	source := "# --- quoting helpers ----------------------------------------------------\n"
	want := "# --- quoting helpers ------------------\n"
	opts := commentformat.Options{Width: 40, TabWidth: 4, MinColWidth: 8}
	got, err := languages.Format([]byte(source), "perl", opts)
	if err != nil || string(got) != want {
		t.Fatalf("got %q, err %v; want %q", got, err, want)
	}
	again, err := languages.Format(got, "perl", opts)
	if err != nil || !bytes.Equal(got, again) {
		t.Fatalf("heading is not stable: %q -> %q, %v", got, again, err)
	}
}

func TestRepositoryPerlDereferenceDoesNotHideFollowingComments(t *testing.T) {
	for _, expression := range []string{"@$q", "%$s", "$$q", "$#$s", "$::q"} {
		code := "my $value = " + expression + ";\nmy $text = \"# a string that must not become a comment or change its spelling\";\n"
		source := code + "# This is a real comment after the dereference with enough words to need wrapping.\n"
		opts := commentformat.Options{Width: 40, TabWidth: 4, MinColWidth: 8}
		got, err := languages.Format([]byte(source), "perl", opts)
		if err != nil || bytes.Equal(got, []byte(source)) || !bytes.HasPrefix(got, []byte(code)) {
			t.Fatalf("dereference %s changed code or hid the comment: %q, %v", expression, got, err)
		}
	}
}
