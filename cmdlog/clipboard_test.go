package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/creack/pty"
)

func TestPasteReplay(t *testing.T) {
	for _, data := range []string{"", "hello", "hello\n", "hello\n\n", "界\n$HOME `exit 7` $(exit 8) ' \\\nCMDLOG_PASTE\nlast"} {
		for _, source := range []string{"v", "v | cat", "pbpaste -Prefer txt", "cat <(v)", "v; pbpaste", "printf '%s' \"$(v)\"", "echo v >/dev/null; v"} {
			t.Run(fmt.Sprintf("%q/%s", data, source), func(t *testing.T) {
				events := []clipboardEvent{{Kind: "paste", Data: []byte(data)}}
				if source == "v; pbpaste" {
					events = append(events, events[0])
				}
				expanded, note := expandedPaste(source, events)
				if expanded == "" {
					t.Fatalf("no expansion: %s", note)
				}
				cmd := exec.Command("zsh", "-fc", expanded)
				output, err := cmd.CombinedOutput()
				if err != nil {
					t.Fatalf("%v: %s\n%s", err, output, expanded)
				}
				want := data
				if source == "v; pbpaste" {
					want += data
				}
				if strings.HasPrefix(source, "printf") {
					want = strings.TrimRight(data, "\n")
				}
				if string(output) != want {
					t.Fatalf("got %q, want %q\n%s", output, want, expanded)
				}
			})
		}
	}
}

func TestUnsafePasteReplay(t *testing.T) {
	for _, source := range []string{"echo v", "echo 'v'", "# v\necho ok", "v; v", "for x in a b; do v; done", "v &", "f() { v; }; f", "v $(echo -Prefer)"} {
		if expanded, note := expandedPaste(source, []clipboardEvent{{Kind: "paste", Data: []byte("text")}}); expanded != "" || note == "" {
			t.Fatalf("unsafe expansion %q: %q (%s)", source, expanded, note)
		}
	}
	for _, event := range []clipboardEvent{
		{Kind: "paste", Data: []byte("partial"), Truncated: true},
		{Kind: "paste", Data: []byte("failed"), Status: 1},
		{Kind: "paste", Data: []byte{0}},
		{Kind: "paste", Data: []byte{0xff}},
	} {
		if expanded, _ := expandedPaste("v", []clipboardEvent{event}); expanded != "" {
			t.Fatalf("unsafe expansion %q", expanded)
		}
	}
	if expanded, _ := expandedPaste("v; v", []clipboardEvent{{Kind: "paste", Data: []byte("a")}, {Kind: "paste", Data: []byte("b")}}); expanded != "" {
		t.Fatal("guessed which clipboard value belonged to which invocation")
	}
}

func writeClipboardEvent(t *testing.T, dir, name string, event clipboardEvent) {
	t.Helper()
	data, err := json.Marshal(event)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, name+".json"), data, 0600); err != nil {
		t.Fatal(err)
	}
}

func TestClipboardVariantsAndRetention(t *testing.T) {
	db := historyDB(t)
	t.Setenv("CMDLOG_HIGHLIGHT", "")
	w := newWriter(db, "clipboard-test")
	dir := t.TempDir()
	writeClipboardEvent(t, dir, "1", clipboardEvent{Kind: "paste", Data: []byte("find this input\n")})
	writeClipboardEvent(t, dir, "2", clipboardEvent{Kind: "copy", Data: []byte("copied result\n")})
	c := w.start("/tmp", "v | c")
	c.clipboardDir = dir
	c.capture([]byte("copied result\r\n"))
	status := 0
	w.finish(c, &status)
	// A barrier keeps the writer alive while these assertions use its connection.
	ready := make(chan struct{})
	w.submit(func() { close(ready) })
	<-ready
	defer w.close()
	var original, generated, execution int64
	if err := db.QueryRow(`SELECT id, execution_id FROM command_variants WHERE kind = 'original'`).Scan(&original, &execution); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT id FROM command_variants WHERE execution_id = ? AND kind = 'paste'`, execution).Scan(&generated); err != nil {
		t.Fatal(err)
	}
	if original == generated {
		t.Fatal("variants share an ID")
	}
	rows := captureStdout(t, func() error { return search(nil) })
	if strings.Count(rows, "\n") != 2 || !strings.Contains(rows, "find this input") || strings.Contains(rows, "[paste]") {
		t.Fatal(rows)
	}
	preview := captureStdout(t, func() error { return show([]string{strconv.FormatInt(generated, 10)}) })
	for _, text := range []string{"Generated from paste", "Original command", "execution 1", "v | c", "Pasted input", "Copied output"} {
		if !strings.Contains(preview, text) {
			t.Fatalf("missing %q: %s", text, preview)
		}
	}
	originalText := captureStdout(t, func() error { return get([]string{strconv.FormatInt(original, 10)}) })
	if originalText != "v | c" {
		t.Fatal(originalText)
	}
	var output string
	var accounted, actual int
	if err := db.QueryRow(`SELECT output_plain, output_bytes FROM commands WHERE id = ?`, execution).Scan(&output, &accounted); err != nil {
		t.Fatal(err)
	}
	if output != "copied result" {
		t.Fatalf("duplicated output: %q", output)
	}
	bin := t.TempDir()
	clipboardPath := filepath.Join(bin, "copied")
	if err := os.WriteFile(filepath.Join(bin, "pbcopy"), []byte("#!/bin/sh\ncat > \"$TEST_COPIED\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+":"+os.Getenv("PATH"))
	t.Setenv("TEST_COPIED", clipboardPath)
	for _, id := range []int64{original, generated} {
		if err := copyOutput([]string{strconv.FormatInt(id, 10)}); err != nil {
			t.Fatal(err)
		}
		copied, err := os.ReadFile(clipboardPath)
		if err != nil || string(copied) != "copied result" {
			t.Fatalf("variant %d copied %q (%v)", id, copied, err)
		}
	}
	if err := db.QueryRow(`SELECT length(CAST(output AS BLOB)) + length(CAST(output_plain AS BLOB)) +
	 (SELECT sum(length(data)) FROM clipboard_events WHERE execution_id = c.id) +
	 (SELECT length(CAST(command AS BLOB)) FROM command_variants WHERE execution_id = c.id AND kind = 'paste') FROM commands c WHERE id = ?`, execution).Scan(&actual); err != nil {
		t.Fatal(err)
	}
	if actual != accounted {
		t.Fatalf("accounted %d, actual %d", accounted, actual)
	}
	if _, err := db.Exec(`UPDATE commands SET output_expired = 1, output = NULL, output_plain = NULL, output_bytes = 0 WHERE id = ?`, execution); err != nil {
		t.Fatal(err)
	}
	var variants, clips int
	_ = db.QueryRow(`SELECT count(*) FROM command_variants`).Scan(&variants)
	_ = db.QueryRow(`SELECT count(*) FROM clipboard_events`).Scan(&clips)
	if variants != 1 || clips != 0 {
		t.Fatalf("expired clipboard retained: variants=%d clips=%d", variants, clips)
	}
	if _, err := db.Exec(`DELETE FROM commands`); err != nil {
		t.Fatal(err)
	}
	_ = db.QueryRow(`SELECT count(*) FROM command_variants`).Scan(&variants)
	if variants != 0 {
		t.Fatal("orphaned variants")
	}
}

func TestCopiedOutputSupplement(t *testing.T) {
	coloured, plain := withCopiedOutput("terminal", "terminal", []clipboardEvent{{Kind: "copy", Data: []byte("copied\n")}})
	if plain != "terminal\ncopied" || coloured != plain {
		t.Fatalf("%q / %q", coloured, plain)
	}
}

func TestVariantMigrationPreservesIDs(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CMDLOG_DIR", dir)
	db, err := sql.Open("sqlite", filepath.Join(dir, "history.db"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(schema); err != nil {
		t.Fatal(err)
	}
	if err := migrateRetention(db); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO commands(id,session,started,dir,command) VALUES (3,'s',1,'/tmp','old'), (9,'s',2,'/tmp','new')`); err != nil {
		t.Fatal(err)
	}
	db.Close()
	db, err = openDB()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, id := range []int64{3, 9} {
		var execution int64
		if err := db.QueryRow(`SELECT execution_id FROM command_variants WHERE id = ?`, id).Scan(&execution); err != nil || execution != id {
			t.Fatalf("legacy ID %d became %d (%v)", id, execution, err)
		}
	}
	if _, err := db.Exec(`INSERT INTO command_variants(execution_id,kind,command) VALUES (3,'paste','generated')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO commands(session,started,dir,command) VALUES ('s',3,'/tmp','later')`); err != nil {
		t.Fatal(err)
	}
	var variantID, executionID int64
	if err := db.QueryRow(`SELECT id, execution_id FROM command_variants WHERE command = 'later'`).Scan(&variantID, &executionID); err != nil {
		t.Fatal(err)
	}
	if variantID == executionID {
		t.Fatal("variant ID allocation unexpectedly reused execution IDs")
	}
}

func TestClipboardCaptureLimit(t *testing.T) {
	var capture clipboardCapture
	input := bytes.Repeat([]byte("x"), 2*maxCapture)
	if n, err := capture.Write(input); err != nil || n != len(input) {
		t.Fatalf("capture interrupted stream: %d, %v", n, err)
	}
	if len(capture.data) != maxCapture || !capture.truncated {
		t.Fatal("capture was not bounded")
	}
	dir := t.TempDir()
	writeClipboardEvent(t, dir, "1", clipboardEvent{Kind: "paste", Data: input[:maxCapture]})
	writeClipboardEvent(t, dir, "2", clipboardEvent{Kind: "paste", Data: []byte("extra")})
	events, _ := readClipboard(dir)
	if len(events) != 2 || !events[1].Truncated || len(events[1].Data) != 0 {
		t.Fatalf("aggregate limit: %+v", events)
	}
	if expanded, _ := expandedPaste("v; v", events); expanded != "" {
		t.Fatal("replayed an incomplete capture")
	}
}

func TestClipboardRecorderIntegration(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "cmdlog")
	if output, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, output)
	}
	for name, script := range map[string]string{
		"pbpaste": "#!/bin/sh\ncat \"$TEST_CLIPBOARD\"\n",
		"pbcopy":  "#!/bin/sh\ncat > \"$TEST_COPIED\"\n",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(script), 0700); err != nil {
			t.Fatal(err)
		}
	}
	data := []byte("exact input\n\n$HOME '界'")
	if err := os.WriteFile(filepath.Join(dir, "clipboard"), data, 0600); err != nil {
		t.Fatal(err)
	}
	rc, err := os.ReadFile("../.zsh/cmdlog.zsh")
	if err != nil {
		t.Fatal(err)
	}
	hooks, _, _ := strings.Cut(string(rc), "# ctrl+r: search the recorded history")
	setup := "PROMPT='clipboard-test> '; RPROMPT=''; HISTFILE=''\nalias c=pbcopy v=pbpaste\n"
	if err := os.WriteFile(filepath.Join(dir, ".zshrc"), []byte(setup+hooks), 0600); err != nil {
		t.Fatal(err)
	}
	shell := filepath.Join(dir, "shell")
	zsh, err := exec.LookPath("zsh")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(shell, []byte("#!/bin/sh\nexec '"+zsh+"' -d\n"), 0700); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(bin, "record", shell)
	cmd.Env = append(os.Environ(), "PATH="+dir+":"+os.Getenv("PATH"), "ZDOTDIR="+dir, "CMDLOG_DIR="+dir,
		"TEST_CLIPBOARD="+filepath.Join(dir, "clipboard"), "TEST_COPIED="+filepath.Join(dir, "copied"), "TERM=xterm-256color", "TERM_PROGRAM=")
	terminal, err := pty.StartWithSize(cmd, &pty.Winsize{Rows: 24, Cols: 120})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	t.Cleanup(func() { cmd.Process.Kill(); terminal.Close() })
	chunks := make(chan string, 128)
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
		timer := time.NewTimer(10 * time.Second)
		defer timer.Stop()
		var output string
		for {
			select {
			case chunk, ok := <-chunks:
				output += chunk
				if strings.Contains(output, "clipboard-test> ") {
					return
				}
				if !ok {
					t.Fatalf("recorder exited: %s", output)
				}
			case <-timer.C:
				t.Fatalf("no prompt: %s", output)
			}
		}
	}
	awaitPrompt()
	for _, line := range []string{"v | c", "pbpaste | pbcopy", "printf '%s' \"$(v)\" > \"$TEST_COPIED\"", "pbpaste > \"$TEST_COPIED\""} {
		if _, err := terminal.Write([]byte(line + "\n")); err != nil {
			t.Fatal(err)
		}
		awaitPrompt()
		copied, err := os.ReadFile(filepath.Join(dir, "copied"))
		if err != nil || !bytes.Equal(copied, data) {
			t.Fatalf("%s: clipboard changed: %q (%v)", line, copied, err)
		}
	}
	_, _ = terminal.Write([]byte("exit\n"))
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("recorder did not exit")
	}
	t.Setenv("CMDLOG_DIR", dir)
	db, err := openDB()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var generated, pasted, copied int
	_ = db.QueryRow(`SELECT count(*) FROM command_variants WHERE kind = 'paste'`).Scan(&generated)
	_ = db.QueryRow(`SELECT count(*) FROM clipboard_events WHERE kind = 'paste'`).Scan(&pasted)
	_ = db.QueryRow(`SELECT count(*) FROM clipboard_events WHERE kind = 'copy'`).Scan(&copied)
	if generated != 4 || pasted != 4 || copied != 2 {
		t.Fatalf("generated=%d pasted=%d copied=%d", generated, pasted, copied)
	}
}
