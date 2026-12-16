package tests

import (
	"strings"
	"testing"

	cf "github.com/tlmorgan24/config/comment-format/commentformat"
	"github.com/tlmorgan24/config/comment-format/languages"
)

// Check both preservation and recovery: real comments after each excluded value
// must still be available to formatting, live reflow and editing actions.
func TestDataLanguageExclusions(t *testing.T) {
	for _, tt := range []struct{ name, source string }{
		{"toml", `value = "# literal"`},
		{"toml", `value = 'C:\'`},
		{"toml", `value = "escaped \" # literal"`},
		{"toml", "value = \"\"\"\n# " + prose + "\n\"\"\""},
		{"toml", "value = '''\n# " + prose + "\nC:\\'''"},
		{"toml", "value = \"\"\"\n# " + prose + "\n\"\"\"\"\""},
		{"toml", "value = '''\n# " + prose + "\n'''''"},
		{"toml", `"# quoted.key" = ['# literal', "# literal"]`},
		{"xml", "<![CDATA[\n<!-- " + prose + " -->\n]]>"},
		{"xml", "<?process <!-- " + prose + " --> ?>"},
		{"xml", "<!DOCTYPE root [<!ENTITY text '<!-- " + prose + " -->'>]>"},
		{"xml", "<script>\n// " + prose + "\n</script>"},
		{"xml", "<style>\n/* " + prose + " */\n</style>"},
		{"xml", "<root attribute='&lt;!-- " + prose + " -->'/>"},
		{"yaml", "value: |\n  # " + prose + "\n  more"},
		{"yaml", "value: >-\n\n  # " + prose + "\n    more"},
		{"yaml", "value: |2+\n  # " + prose + "\n"},
		{"yaml", "value: >+2\n  # " + prose + "\n"},
		{"yaml", "- |2\n  # " + prose},
		{"yaml", "- key: |2\n    # " + prose},
		{"yaml", "- - |2\n    # " + prose},
		{"yaml", "value: &anchor !custom |\n  # " + prose},
		{"yaml", "value: 'it''s text\n  # " + prose + "\n  end'"},
		{"yaml", "value: \"escaped \\\" text\n  # " + prose + "\n  end\""},
		{"yaml", "value: [one, 'two\n  # " + prose + "\n  end']"},
		{"yaml", "value: {\"key\":\"text\n  # " + prose + "\n  end\"}"},
		{"yaml", "value: https://example.test/#fragment"},
		{"yaml", "value: plain'quote\n  more\n"},
		{"yaml", "value: !<tag:example.test,2026:item#part> data"},
		{"yaml", "%TAG !e! tag:example.test,2026: # " + prose},
		{"yaml", "--- |\n  # " + prose},
	} {
		for _, eol := range []string{"\n", "\r\n"} {
			t.Run(tt.name+"/"+tt.source+"/"+eol, func(t *testing.T) {
				prefix := strings.ReplaceAll(tt.source+"\n", "\n", eol)
				comment := "# " + prose
				if tt.name == "xml" {
					comment = "<!-- " + prose + " -->"
				}
				source := prefix + comment
				got, err := languages.Format([]byte(source), tt.name, options)
				if err != nil {
					t.Fatal(err)
				}
				if !strings.HasPrefix(string(got), prefix) || string(got) == source {
					t.Fatalf("value changed or following comment not wrapped:\n%s", got)
				}
				again, _ := languages.Format(got, tt.name, options)
				if string(again) != string(got) {
					t.Fatalf("not idempotent:\n%s", again)
				}
				analysis := cf.Analyze(scan(t, tt.name, source), options)
				boundary := strings.Count(prefix, "\n")
				for line := range analysis.Lines {
					if line < boundary {
						t.Fatalf("data exposed to editing actions at line %d", line)
					}
				}
				if analysis.Lines[boundary] == nil {
					t.Fatal("following comment missing from analysis")
				}
			})
		}
	}
}

func TestDataLanguageCommentContexts(t *testing.T) {
	for _, tt := range []struct {
		name, source string
		line         int
	}{
		{"yaml", "value: plain'quote # " + prose, 0},
		{"yaml", "value: plain\n  'continued # " + prose, 1},
		{"yaml", "value: [plain'quote, other] # " + prose, 0},
		{"yaml", "plain\n'continued # " + prose, 1},
		{"yaml", "- key: plain\n  'next': \"value\" # " + prose, 1},
		{"yaml", "value: | # " + prose + "\n  data", 0},
		{"yaml", "value: |2\n  data\n # " + prose, 2},
		{"yaml", "- key: |2\n    data\n  # " + prose, 2},
		{"yaml", "value: |\n  data\n---\n# " + prose, 3},
		{"xml", "<!DOCTYPE root [\n<!-- " + prose + " -->\n<!ELEMENT root ANY>\n]>", 1},
		{"xml", "<textarea>\n<!-- " + prose + " -->\n</textarea>", 1},
		{"toml", "value = 'C:\\' # " + prose, 0},
		{"toml", "value = '''text''''' # " + prose, 0},
	} {
		t.Run(tt.name+"/"+tt.source, func(t *testing.T) {
			regions := scan(t, tt.name, tt.source)
			for _, region := range regions {
				if region.Start.Line == tt.line {
					return
				}
			}
			t.Fatalf("missing comment at line %d: %+v", tt.line, regions)
		})
	}
}

func TestDataLanguageUnfinishedValues(t *testing.T) {
	for _, tt := range []struct{ name, source string }{
		{"toml", "value = '''\n# " + prose},
		{"toml", "value = \"\"\"\n# " + prose},
		{"yaml", "value: 'text\n  # " + prose},
		{"yaml", "value: |\n  # " + prose},
		{"xml", "<![CDATA[\n<!-- " + prose + " -->"},
		{"xml", "<?process\n<!-- " + prose + " -->"},
	} {
		t.Run(tt.name+"/"+tt.source, func(t *testing.T) {
			got, _ := languages.Format([]byte(tt.source), tt.name, options)
			if string(got) != tt.source {
				t.Fatalf("unfinished data changed: %s", got)
			}
			if len(cf.Analyze(scan(t, tt.name, tt.source), options).Lines) != 0 {
				t.Fatal("unfinished data exposed to actions")
			}
		})
	}
}
