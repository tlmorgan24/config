package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func fixture(t *testing.T, source string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "config.jsonc")
	if err := os.WriteFile(path, []byte(source), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("COMMENT_FORMAT_CONFIG", path)
	t.Setenv("COMMENT_FORMAT_TAB_WIDTH", "")
	t.Setenv("COMMENT_FORMAT_CONFIG_SNAPSHOT", "")
}

func TestLanguageDefaultsAndOverrides(t *testing.T) {
	fixture(t, `{
		"defaults": {"width":100,"tabWidth":4,"minColWidth":30},
		"languages": {
			"new-language":{"scanner":"javascript","documentCommand":"comment-format"},
			"overridden":{"scanner":"javascript","documentCommand":"comment-format","width":80,"tableGap":4}
		}
	} // EOF comment without a final newline`)
	settings, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	language, err := settings.Language("new-language")
	if err != nil || language.Width != 100 || language.TabWidth != 4 ||
		language.MinColWidth != 30 ||
		language.TableGap != 2 ||
		!language.BlockComments {
		t.Fatalf("inherited settings: %+v, %v", language, err)
	}
	language, err = settings.Language("overridden")
	if err != nil || language.Width != 80 || language.TableGap != 4 {
		t.Fatalf("overrides: %+v, %v", language, err)
	}
	t.Setenv("COMMENT_FORMAT_TAB_WIDTH", "2")
	language, err = settings.Language("new-language")
	if err != nil || language.TabWidth != 2 {
		t.Fatalf("editor tab width: %+v, %v", language, err)
	}
	if _, err := settings.Language("unknown"); err == nil {
		t.Fatal("expected an error for an unconfigured language")
	}
}

func TestInvalidConfig(t *testing.T) {
	for _, source := range []string{
		`{`,
		`{"defaults":{"width":100,"tabWidth":4,"minColWidth":30},"languages":{"go":{"scanner":"javascript","documentCommand":"go-format","tableGap":0}}}`,
		`{"defaults":{"width":100,"tabWidth":4,"minColWidth":30},"languages":{"go":{"scanner":"javascript","documentCommand":"go-format","tableGap":1}}}`,
		`{"defaults":{"width":100,"tabWidth":4,"minColWidth":30},"languages":{"go":{"scanner":"javascript","documentCommand":"go-format","tableGap":-2}}}`,

		`{"languages":{}}`,
		`{"defaults":{"width":100,"tabWidth":4,"minColWidth":30},"languages":{"go":{}}}`,
		`{"defaults":{"width":100,"tabWidth":4,"minColWidth":30},"languages":{"go":{"scanner":"javascript","documentCommand":"go-format","width":0}}}`,
	} {
		t.Run(source, func(t *testing.T) {
			fixture(t, source)
			if _, err := Load(); err == nil {
				t.Fatal("expected an invalid config error")
			}
		})
	}
}

func TestInstalledConfigPathAndMissingOverride(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("COMMENT_FORMAT_CONFIG", "")
	if _, err := Load(); err == nil ||
		!strings.Contains(err.Error(), filepath.Join(home, "comment-format", "config.jsonc")) {
		t.Fatalf("expected relocated config path in error: %v", err)
	}
	t.Setenv("COMMENT_FORMAT_CONFIG", filepath.Join(home, "missing.json"))
	if _, err := Load(); err == nil {
		t.Fatal("an explicitly selected missing config must fail")
	}
}

func TestRepositoryConfig(t *testing.T) {
	t.Setenv("COMMENT_FORMAT_CONFIG", "../config.jsonc")
	t.Setenv("COMMENT_FORMAT_TAB_WIDTH", "")
	t.Setenv("COMMENT_FORMAT_CONFIG_SNAPSHOT", "")
	settings, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := settings.Language("jsonc"); err != nil {
		t.Fatal(err)
	}
	t.Setenv("COMMENT_FORMAT_TAB_WIDTH", "auto")
	if _, err := settings.Language("go"); err == nil {
		t.Fatal("expected invalid editor tab width error")
	}
}

func TestTableGapDefaultInherited(t *testing.T) {
	fixture(
		t,
		`{"defaults":{"width":100,"tabWidth":4,"minColWidth":30,"tableGap":3},"languages":{"go":{"scanner":"javascript","documentCommand":"go-format"}}}`,
	)
	settings, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	language, err := settings.Language("go")
	if err != nil || language.TableGap != 3 {
		t.Fatalf("inherited gap: %+v, %v", language, err)
	}
}

func TestEditorSnapshotAndProcessingPreferences(t *testing.T) {
	t.Setenv("COMMENT_FORMAT_CONFIG", filepath.Join(t.TempDir(), "missing.jsonc"))
	t.Setenv("COMMENT_FORMAT_CONFIG_SNAPSHOT", `{
  "defaults":{"scanner":"javascript","documentCommand":"comment-format","width":80,"tabWidth":2,"minColWidth":10,"tableGap":3,"blockComments":true},
  "languages":{"inherited":{},"custom":{"blockComments":false}}
 }`)
	t.Setenv("COMMENT_FORMAT_TAB_WIDTH", "")
	settings, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	language, err := settings.Language("inherited")
	if err != nil || language.Width != 80 || language.TabWidth != 2 || !language.BlockComments {
		t.Fatalf("snapshot defaults mismatch: %+v, %v", language, err)
	}
	language, err = settings.Language("custom")
	if err != nil || language.BlockComments {
		t.Fatalf("snapshot overrides mismatch: %+v, %v", language, err)
	}
}

func TestInvalidBlockPreference(t *testing.T) {
	for _, setting := range []string{`"blockComments":"true"`, `"blockComments":1`} {
		fixture(
			t,
			`{"defaults":{"width":100,"tabWidth":4,"minColWidth":30},"languages":{"custom":{"scanner":"javascript","documentCommand":"comment-format",`+setting+`}}}`,
		)
		if _, err := Load(); err == nil {
			t.Fatalf("invalid setting accepted: %s", setting)
		}
	}
}
