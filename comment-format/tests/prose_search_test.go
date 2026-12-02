package tests

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	cf "github.com/tlmorgan24/config/comment-format/commentformat"
	"github.com/tlmorgan24/config/comment-format/languages"
)

// Search real formatter output, sharing the style inventory with its pipeline tests. This keeps
// the search wrapper lightweight while making compatibility a checked repository requirement.
func TestProseSearchFormatterOutput(t *testing.T) {
	for _, tool := range []string{"rg", "python3", "zsh"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skipf("prose-search integration requires %s: %v", tool, err)
		}
	}
	wrapper, err := filepath.Abs("../../.zsh/text-processing/rg/rg.zsh")
	if err != nil {
		t.Fatal(err)
	}
	// Pass the file as an argument so neither paths nor phrases are interpolated into shell code.
	search := func(t *testing.T, source []byte) {
		t.Helper()
		for _, fixed := range []bool{false, true} {
			args := []string{"-f", "-c", `source "$1"; shift; rg --prose "$@"`, "prose-search", wrapper}
			if fixed {
				args = append(args, "-F")
			}
			args = append(args, prose)
			cmd := exec.Command("zsh", args...)
			cmd.Stdin = bytes.NewReader(source)
			for _, entry := range os.Environ() {
				if !strings.HasPrefix(entry, "RIPGREP_CONFIG_PATH=") {
					cmd.Env = append(cmd.Env, entry)
				}
			}
			var stderr bytes.Buffer
			cmd.Stderr = &stderr
			got, err := cmd.Output()
			if err != nil || !bytes.Contains(got, []byte("alpha")) || !bytes.Contains(got, []byte("theta")) {
				t.Fatalf("search (-F=%v) missed formatted prose:\n%s\noutput: %s\nerror: %v\n%s",
					fixed, source, got, err, &stderr)
			}
		}
	}
	for _, name := range languages.Names() {
		for _, style := range commentStyles(name) {
			for _, decorated := range []bool{false, true} {
				if decorated && style.close != "*/" {
					continue
				}
				for _, indent := range []string{"", "  ", "\t"} {
					for _, eol := range []string{"\n", "\r\n"} {
						t.Run(fmt.Sprintf("%s/%s/stars=%v/indent=%q/eol=%q", name, style.open, decorated, indent, eol), func(t *testing.T) {
							input := indent + style.open + " - " + prose
							if decorated {
								input = indent + style.open + eol + indent + " * - " + prose + eol + indent + " */"
							} else if style.close != "" {
								input += " " + style.close
							}
							input += eol
							opts := cf.Options{Width: 26, BlockComments: true, TabWidth: 4, MinColWidth: 8, TableGap: 2}
							formatted, err := languages.Format([]byte(input), name, opts)
							if err != nil || bytes.Equal(formatted, []byte(input)) || bytes.Contains(formatted, []byte(prose)) {
								t.Fatalf("fixture was not wrapped: %q -> %q (%v)", input, formatted, err)
							}
							if eol == "\r\n" && bytes.Contains(bytes.ReplaceAll(formatted, []byte(eol), nil), []byte("\n")) {
								t.Fatalf("fixture lost CRLF line endings: %q", formatted)
							}
							search(t, formatted)
						})
					}
				}
			}
		}
	}
}
