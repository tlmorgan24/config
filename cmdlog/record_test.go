package main

import (
	"database/sql"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/creack/pty"
)

// Runs the real recorder in a subprocess because record restores the terminal and calls os.Exit.
func TestRecordProcess(t *testing.T) {
	if os.Getenv("CMDLOG_TEST_RECORD") != "1" {
		return
	}
	if err := record([]string{os.Getenv("CMDLOG_TEST_SHELL")}); err != nil {
		t.Fatal(err)
	}
}

func TestRecordOutputWithoutNewline(t *testing.T) {
	zsh, err := exec.LookPath("zsh")
	if err != nil {
		t.Skip("zsh is not installed")
	}
	if _, err := exec.LookPath("perl"); err != nil {
		t.Skip("perl is not installed")
	}
	pScript, err := filepath.Abs("../.zsh/text-processing/p/p.zsh")
	if err != nil {
		t.Fatal(err)
	}
	rc, err := os.ReadFile("../.zsh/cmdlog.zsh")
	if err != nil {
		t.Fatal(err)
	}
	// Use the actual recording hooks without loading the rest of the user's shell configuration.
	_, hooks, ok := strings.Cut(string(rc), "# Keep the secret as an unexported variable,")
	if !ok {
		t.Fatal("recording hooks not found")
	}
	hooks = "# Keep the secret as an unexported variable," + hooks
	hooks, _, ok = strings.Cut(hooks, "# Ctrl+r: search the recorded history")
	if !ok {
		t.Fatal("end of recording hooks not found")
	}
	for _, mark := range []string{"default", "custom", "empty"} {
		t.Run(mark, func(t *testing.T) {
			dir := t.TempDir()
			setup := "PROMPT='cmdlog-test> '; RPROMPT=''; HISTFILE=''\n"
			setup += "source '" + strings.ReplaceAll(pScript, "'", "'\\''") + "'\n"
			switch mark {
			case "custom":
				setup += "PROMPT_EOL_MARK='%F{red}[no newline]%f'\n"
			case "empty":
				setup += "PROMPT_EOL_MARK=''\n"
			}
			// Sourcing twice must not duplicate the prompt marker or hooks.
			if err := os.WriteFile(filepath.Join(dir, ".zshrc"), []byte(setup+hooks+hooks), 0600); err != nil {
				t.Fatal(err)
			}
			shell := filepath.Join(dir, "shell")
			if err := os.WriteFile(shell, []byte("#!/bin/sh\nexec '"+zsh+"' -d\n"), 0700); err != nil {
				t.Fatal(err)
			}
			cmd := exec.Command(os.Args[0], "-test.run=^TestRecordProcess$")
			cmd.Env = append(os.Environ(), "CMDLOG_TEST_RECORD=1", "CMDLOG_TEST_SHELL="+shell,
				"CMDLOG_DIR="+dir, "ZDOTDIR="+dir, "TERM=xterm-256color", "TERM_PROGRAM=")
			terminal, err := pty.StartWithSize(cmd, &pty.Winsize{Rows: 24, Cols: 80})
			if err != nil {
				t.Fatal(err)
			}
			done := make(chan struct{})
			var waitErr error
			go func() { waitErr = cmd.Wait(); close(done) }()
			t.Cleanup(func() { cmd.Process.Kill(); terminal.Close(); <-done })
			chunks := make(chan string, 64)
			go func() {
				defer close(chunks)
				buf := make([]byte, 4096)
				for {
					n, err := terminal.Read(buf)
					if n > 0 {
						chunks <- string(buf[:n])
					}
					if err != nil {
						return
					}
				}
			}()
			awaitPrompt := func() {
				t.Helper()
				var output string
				timer := time.NewTimer(5 * time.Second)
				defer timer.Stop()
				for !strings.Contains(output, "cmdlog-test> ") {
					select {
					case chunk, ok := <-chunks:
						if !ok {
							t.Fatalf("terminal closed before prompt: %q", output)
						}
						output += chunk
					case <-timer.C:
						t.Fatalf("timed out waiting for prompt: %q", output)
					}
				}
			}
			awaitPrompt()
			latex := `\sum_{i}\left(\frac{\text{Threat}_i × \text{Vulnerability}_i × \text{Impact}_i}{\text{Controls}_i}\right)`
			cases := []struct {
				command, output string
				status          int
			}{
				{
					`printf '%s' '\sum_{i}\left(\frac{Threat × Vulnerability × Impact}{Controls}\right)' | p -p 's/\\frac{(.*)}/ $a = $1 =~ s#\b(\w+)\b#\\text{$1}_i#rg; "\\frac{".$a."}" /e'`,
					latex,
					0,
				},
				{`printf '%s' '` + latex + `'`, latex, 0},
				{`printf 'first\nlast'`, "first\nlast", 0},
				{`printf 'normal\n'`, "normal", 0},
				{`printf '10%%\r100%%'; false`, "100%", 1},
				{`true`, "", 0},
				// When PROMPT_SP is off, precmd's end marker remains the output boundary.
				{`unsetopt prompt_sp; printf '%s' 'no prompt padding'`, "no prompt padding", 0},
			}
			for _, tc := range cases {
				fmt.Fprintln(terminal, tc.command)
				awaitPrompt()
			}
			fmt.Fprintln(terminal, "exit")
			select {
			case <-done:
				if waitErr != nil {
					t.Fatal(waitErr)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("recorder did not exit")
			}
			db, err := sql.Open("sqlite", filepath.Join(dir, "history.db"))
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			for _, tc := range cases {
				var colored, plain string
				var status int
				var interactive bool
				err := db.QueryRow(`SELECT output, output_plain, status, interactive FROM commands WHERE command = ?`, tc.command).
					Scan(&colored, &plain, &status, &interactive)
				if err != nil {
					t.Fatalf("%s: %v", tc.command, err)
				}
				if colored != tc.output || plain != tc.output || status != tc.status ||
					interactive {
					t.Errorf(
						"%s: got colored=%q plain=%q status=%d interactive=%v; want output=%q status=%d",
						tc.command,
						colored,
						plain,
						status,
						interactive,
						tc.output,
						tc.status,
					)
				}
			}
		})
	}
}
