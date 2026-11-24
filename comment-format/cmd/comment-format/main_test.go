package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestConfiguredAliasAndBlockSupport(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "config.jsonc")

	t.Setenv("COMMENT_FORMAT_CONFIG", filename)
	t.Setenv("COMMENT_FORMAT_TAB_WIDTH", "")
	for _, flag := range []string{"false", "true"} {
		sourceConfig := fmt.Sprintf(
			`{"defaults":{"width":20,"tabWidth":4,"minColWidth":8,"blockComments":%s},"languages":{"custom":{"scanner":"javascript","documentCommand":"comment-format"}}}`,
			flag,
		)
		if err := os.WriteFile(filename, []byte(sourceConfig), 0600); err != nil {
			t.Fatal(err)
		}
		source := []byte(
			"/* untouched block comment with a long description */\n// alpha beta gamma delta epsilon\n",
		)
		formatted, err := format(source, "custom")
		if err != nil {
			t.Fatal(err)
		}
		unchanged := strings.HasPrefix(
			string(formatted),
			"/* untouched block comment with a long description */\n",
		)
		if unchanged != (flag == "false") ||
			!strings.Contains(string(formatted), "// alpha beta gamma\n// delta epsilon\n") {
			t.Fatalf("unexpected output: %s", formatted)
		}
	}
	if _, err := format(nil, "missing"); err == nil {
		t.Fatal("unconfigured language accepted")
	}
}
