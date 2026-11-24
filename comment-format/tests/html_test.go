package tests

import (
	"strings"
	"testing"
	"unicode/utf16"

	cf "github.com/tlmorgan24/config/comment-format/commentformat"
	"github.com/tlmorgan24/config/comment-format/languages"
)

func TestHTMLEmbeddedPipelines(t *testing.T) {
	for _, tt := range []struct{ open, close, scanner, body string }{
		{"<script>", "</script>", "javascript", "  // - " + prose},
		{`<script type="" language=vbscript>`, "</script>", "javascript", "  // - " + prose},
		{"<script type=module>", "</script>", "javascript", "  // - " + prose},
		{"<ScRiPt TyPe=' text/JAVASCRIPT ' data-value='>'>", "</SCRIPT>", "javascript", "  /**\n   * - 🙂 " + prose + "\n   */"},
		{"<script type='text&#47;javascript'>", "</script>", "javascript", "  /* - " + prose + " */"},
		{"<script language=JavaScript>", "</script>", "javascript", "  // - " + prose},
		{"<script type='application/javascript'>", "</script>", "javascript", "  // - " + prose},
		{"<style>", "</style>", "css", "  /* - " + prose + " */"},
		{"<STYLE type=text/css media='screen and (width > 1px)'>", "</STYLE>", "css", "  /**\n   * - 🙂 " + prose + "\n   */"},
	} {
		for _, eol := range []string{"\n", "\r\n"} {
			t.Run(tt.open+"/"+tt.body+"/"+eol, func(t *testing.T) {
				body := strings.ReplaceAll(tt.body, "\n", eol)
				before := "<div title='🙂'>" + eol + tt.open + eol
				after := eol + tt.close + eol + "</div>" + eol
				input := before + body + after
				wantBody, err := languages.Format([]byte(body), tt.scanner, options)
				if err != nil {
					t.Fatal(err)
				}
				want := before + strings.ReplaceAll(
					strings.ReplaceAll(string(wantBody), "\r\n", "\n"),
					"\n",
					eol,
				) + after
				got, err := languages.Format([]byte(input), "html", options)
				if err != nil {
					t.Fatal(err)
				}
				if string(got) != want || string(got) == input {
					t.Fatalf("embedded/document mismatch:\n%s\nwant:\n%s", got, want)
				}
				again, _ := languages.Format(got, "html", options)
				if string(again) != string(got) {
					t.Fatalf("not idempotent:\n%s", again)
				}
				regions := scan(t, "html", input)
				analysis := cf.Analyze(regions, options)
				target := 2
				if strings.Contains(tt.body, "\n") {
					target++
				}
				line := analysis.Lines[target]
				if line == nil || line.Context == nil || line.Context.Bullet == nil {
					t.Fatalf("missing mapped action context: %+v", analysis)
				}
				physical := strings.Split(input, eol)[target]
				end := len(
					utf16.Encode([]rune(physical[:strings.Index(physical, "theta")+len("theta")])),
				)
				live := cf.LiveRegions(
					input,
					regions,
					options,
					cf.Position{Line: target, Character: end},
					nil,
				)
				if live == nil || live.Edit == nil {
					t.Fatalf("missing live edit: %+v", live)
				}
				edit := live.Edit
				lines := strings.Split(input, eol)
				updated := strings.Join(
					append(
						append(
							append([]string{}, lines[:edit.First]...),
							strings.Split(edit.Text, eol)...),
						lines[edit.Last+1:]...),
					eol,
				)
				if updated != want {
					t.Fatalf("mapped live edit mismatch:\n%s\nwant:\n%s", updated, want)
				}
				if edit.Cursor.Line < 2 || edit.Cursor.Line >= len(strings.Split(updated, eol))-3 {
					t.Fatalf("caret outside embedded body: %+v", edit.Cursor)
				}
			})
		}
	}
}

func TestHTMLEmbeddedExclusions(t *testing.T) {
	for _, tt := range []struct{ open, close, body string }{
		{"<script type=' module '>", "</script>", "// " + prose},
		{"<script type=' '>", "</script>", "// " + prose},
		{"<script language='javascript '>", "</script>", "// " + prose},
		{"<script type=application/json>", "</script>", "// " + prose + "\n<!-- " + prose + " -->"},
		{"<script type=application/ld+json>", "</script>", "/* " + prose + " */"},
		{"<script type=importmap>", "</script>", "// " + prose},
		{"<script type=speculationrules>", "</script>", "// " + prose},
		{"<script type=text/typescript>", "</script>", "// " + prose},
		{"<script type=text/template>", "</script>", "<!-- " + prose + " -->"},
		{"<script type='text/javascript; charset=utf-8'>", "</script>", "// " + prose},
		{"<script type=application/json type=text/javascript>", "</script>", "// " + prose},
		{"<script language=vbscript>", "</script>", "// " + prose},
		{"<script src=app.js>", "</script>", "// " + prose},
		{"<style type=text/less>", "</style>", "/* " + prose + " */"},
		{"<textarea>", "</textarea>", "<script>\n// " + prose + "\n</script>"},
		{"<script>", "</script>", "const text = `\n// " + prose + "\n/* " + prose + " */\n`;"},
		{"<style>", "</style>", "a { content: '\n/* " + prose + " */\n'; }"},
		{"<script>", "</script>", "<!--\n// " + prose + "\n-->"},
		{"<script>", "</script>", "<!-- <script>\n</script>\n// " + prose + "\n-->"},
	} {
		t.Run(tt.open+"/"+tt.body, func(t *testing.T) {
			input := tt.open + "\n" + tt.body + "\n" + tt.close + "\n<!-- " + prose + " -->"
			got, _ := languages.Format([]byte(input), "html", options)
			prefix := tt.open + "\n" + tt.body + "\n" + tt.close + "\n"
			if !strings.HasPrefix(string(got), prefix) || string(got) == input {
				t.Fatalf("embedded exclusion or following HTML comment failed:\n%s", got)
			}
			regions := scan(t, "html", input)
			boundary := strings.Count(prefix, "\n")
			for line := range cf.Analyze(regions, options).Lines {
				if line < boundary {
					t.Fatalf("excluded content exposed to actions: %d", line)
				}
			}
		})
	}
}

func TestHTMLEmbeddedTagBoundaries(t *testing.T) {
	for _, tt := range []struct {
		input, protected string
		wantLine         int
	}{
		{"<script>// " + prose + "\n// " + prose + "\n</script>", "<script>// " + prose + "\n", 1},
		{"<script>/* " + prose + " */\n// " + prose + "\n</script>", "<script>/* " + prose + " */\n", 1},
		{"<script>\n// " + prose + "\n// " + prose + "</script>", "// " + prose + "</script>", 1},
		{"<style>\n/* " + prose + " */\n/* " + prose + " */</style>", "/* " + prose + " */</style>", 1},
		{"<script>\n// " + prose, "<script>\n", 1},
		{"<style>\n/* " + prose, "<style>\n", 1},
		{"<script>\n// " + prose + "\nconst end = '</ScRiPt >';\n// outside plain text", "const end = '</ScRiPt >';\n// outside plain text", 1},
		{"<style>\n/* " + prose + " */\na { content: '</style>'; }\n/* outside plain text */", "a { content: '</style>'; }\n/* outside plain text */", 1},
	} {
		t.Run(tt.input, func(t *testing.T) {
			got, _ := languages.Format([]byte(tt.input), "html", options)
			if string(got) == tt.input || !strings.Contains(string(got), tt.protected) {
				t.Fatalf("tag boundary changed or valid body missed:\n%s", got)
			}
			if cf.Analyze(scan(t, "html", tt.input), options).Lines[tt.wantLine] == nil {
				t.Fatal("safe comment missing from actions")
			}
		})
	}
	// A partial tag is editor state, not an embedded document yet.
	incomplete := "<script type='module\n// " + prose
	got, _ := languages.Format([]byte(incomplete), "html", options)
	if string(got) != incomplete {
		t.Fatalf("unfinished tag edited: %s", got)
	}
}

func TestHTMLRawScriptStates(t *testing.T) {
	// The first end tag leaves double-escaped state; the second closes script.
	input := "<script>\n<!-- <script>\n</script>\n<!-- " + prose + " -->\n</script>\n<!-- " + prose + " -->"
	got, _ := languages.Format([]byte(input), "html", options)
	prefix := input[:strings.LastIndex(input, "<!--")]
	if !strings.HasPrefix(string(got), prefix) || string(got) == input {
		t.Fatalf("script escaped end tag handled incorrectly:\n%s", got)
	}
	// A longer name is not a closing tag.
	input = "<script>\nconst s = '</scripture>';\n// " + prose + "\n</script>"
	got, _ = languages.Format([]byte(input), "html", options)
	if string(got) == input {
		t.Fatal("scripture mistaken for script end tag")
	}
}
