package tests

import (
	"bytes"
	"strings"
	"testing"

	"github.com/tlmorgan24/config/comment-format/commentformat"
	"github.com/tlmorgan24/config/comment-format/languages"
)

func assertRefinedFormat(t *testing.T, source, want, scanner string, width int) {
	t.Helper()
	opts := commentformat.Options{Width: width, TabWidth: 4, MinColWidth: 8, BlockComments: true}
	got, err := languages.Format([]byte(source), scanner, opts)
	if err != nil || string(got) != want {
		t.Fatalf("got %q, err %v; want %q", got, err, want)
	}
	again, err := languages.Format(got, scanner, opts)
	if err != nil || !bytes.Equal(got, again) {
		t.Fatalf("not idempotent: %q -> %q, %v", got, again, err)
	}
}

func TestRefinedSeparatorsAndHeadings(t *testing.T) {
	for _, filler := range "-_=*~#/" {
		f := string(filler)
		for _, text := range []string{
			strings.Repeat(f, 3),
			strings.Repeat(f, 35),
			f + " " + f + "\t" + f,
			strings.Repeat(f, 3) + "Helpers" + strings.Repeat(f, 3),
			strings.Repeat(f, 4) + " Helpers " + strings.Repeat(f, 5),
		} {
			source := "# before\n# " + text + "\n# after\n"
			assertRefinedFormat(t, source, source, "shell", 80)
		}
		// An unspaced heading uses the same filler on both ends and shortens only its tail.
		source := "# " + strings.Repeat(f, 3) + "Helpers" + strings.Repeat(f, 30) + "  \n"
		want := "# " + strings.Repeat(f, 3) + "Helpers" + strings.Repeat(f, 8) + "\n"
		assertRefinedFormat(t, source, want, "shell", 20)
		want = "# " + strings.Repeat(f, 3) + "Helpers" + strings.Repeat(f, 3) + "\n"
		assertRefinedFormat(t, source, want, "shell", 15)
		// When fewer than three trailing characters would fit, retain the whole heading.
		source = "# " + strings.Repeat(f, 3) + "Helpers" + strings.Repeat(f, 5) + "\n"
		assertRefinedFormat(t, source, source, "shell", 14)
	}
	for _, text := range []string{"---Helpers===", "___Helpers###", "//Helpers///", "---Helpers--", "--Helpers---", "--", "-_-"} {
		source := "# before\n# " + text + "\n# after\n"
		assertRefinedFormat(t, source, "# before "+text+" after\n", "shell", 80)
	}
}

func TestRefinedFenceClosingAndBoundaries(t *testing.T) {
	prose := "words after the fence must be wrapped to the configured width"
	wrapped := "# words after the fence\n# must be wrapped to the\n# configured width\n"
	for _, closer := range []string{"```", "`````", "```  "} {
		protected := "# `````sh\n# preserve    all   spaces and the original long line\n#\n# " + closer + "\n"
		assertRefinedFormat(t, protected+"# "+prose+"\n", protected+wrapped, "shell", 25)
	}
	for _, boundary := range []string{"\n", "value=1\n", "x=1 # end\n"} {
		protected := "# ```sh\n# preserve    all   spaces and the original long line\n"
		assertRefinedFormat(
			t,
			protected+boundary+"# "+prose+"\n",
			protected+boundary+wrapped,
			"shell",
			25,
		)
	}
	// Changes in comment-marker indentation are still comments, so cannot end a fence.
	protected := "# ```sh\n  # preserve    all   spaces and the original long line\n    # ```\n"
	assertRefinedFormat(t, protected+"# "+prose+"\n", protected+wrapped, "shell", 25)
	assertRefinedFormat(
		t,
		"# ```\n# preserve    all   spaces",
		"# ```\n# preserve    all   spaces",
		"shell",
		10,
	)
	// Tildes are separators, but do not introduce fenced examples.
	assertRefinedFormat(t, "# ~~~\n# "+prose+"\n# ~~~\n", "# ~~~\n"+wrapped+"# ~~~\n", "shell", 25)
}

func TestRefinedFencesInBlockComments(t *testing.T) {
	for _, scanner := range []string{"go", "javascript", "jsx"} {
		source := "/*\n * `````sh\n * preserve    all   spaces and the original long line\n * ```\n * words after the fence must be wrapped to the configured width\n */\n"
		want := "/*\n * `````sh\n * preserve    all   spaces and the original long line\n * ```\n * words after the fence\n * must be wrapped to the\n * configured width\n */\n"
		assertRefinedFormat(t, source, want, scanner, 25)
	}
}

func TestRefinedFencesPreserveLiveReflowAcrossIndentation(t *testing.T) {
	source := "# `````sh\n  # preserve    all   spaces and the original long line\n    # ```\n# words after the fence must be wrapped to the configured width\n"
	opts := commentformat.Options{Width: 25, TabWidth: 4, MinColWidth: 8}
	regions, err := languages.Regions([]byte(source), "shell")
	if err != nil {
		t.Fatal(err)
	}
	for line := 0; line <= 2; line++ {
		live := commentformat.LiveRegions(
			source,
			regions,
			opts,
			commentformat.Position{Line: line, Character: 12},
			nil,
		)
		if live != nil && live.Edit != nil {
			t.Fatalf("fenced line %d received live edits: %+v", line, live.Edit)
		}
	}
	live := commentformat.LiveRegions(
		source,
		regions,
		opts,
		commentformat.Position{Line: 3, Character: 20},
		nil,
	)
	if live == nil || live.Edit == nil {
		t.Fatal("live reflow did not resume after the closing fence")
	}
}

func TestRefinedFenceSyntaxAcrossPipelines(t *testing.T) {
	for _, scanner := range []string{"shell", "javascript", "go"} {
		for _, block := range []bool{false, true} {
			if block && scanner == "shell" {
				continue
			}
			prefix, before, after := "# ", "", ""
			if scanner != "shell" {
				prefix = "// "
			}
			if block {
				prefix, before, after = " * ", "/*\n", " */\n"
			}
			for _, opener := range []string{"```", "```js", "  ````` \t js  "} {
				// Labels and multiword suffixes cannot close an existing fence.
				lines := []string{opener, "preserve    all   spaces and the original long line",
					"```js", "``` two words", "preserve    these   spaces too", "````"}
				protected := before + prefix + strings.Join(lines, "\n"+prefix) + "\n"
				source := protected + prefix + "words after the fence must be wrapped to the configured width\n" + after
				want := protected + prefix + "words after the fence\n" + prefix + "must be wrapped to the\n" + prefix + "configured width\n" + after
				assertRefinedFormat(t, source, want, scanner, 25)

				regions, err := languages.Regions([]byte(source), scanner)
				if err != nil {
					t.Fatal(err)
				}
				offset := strings.Count(before, "\n")
				for line := offset; line < offset+len(lines); line++ {
					live := commentformat.LiveRegions(source, regions,
						commentformat.Options{Width: 25, TabWidth: 4, MinColWidth: 8, BlockComments: true},
						commentformat.Position{Line: line, Character: 12}, nil)
					if live != nil && live.Edit != nil {
						t.Fatalf("%s block=%v: fenced line %d received live edits: %+v", scanner, block, line, live.Edit)
					}
				}
			}
			for _, text := range []string{"``` two words", "inline ```js"} {
				source := before + prefix + text + "\n" + prefix + "ordinary prose\n" + after
				want := before + prefix + text + " ordinary prose\n" + after
				assertRefinedFormat(t, source, want, scanner, 80)
			}
		}
	}
}
