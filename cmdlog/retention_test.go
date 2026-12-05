package main

import (
	"database/sql"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func historyDB(t *testing.T) *sql.DB {
	t.Helper()
	t.Setenv("CMDLOG_DIR", t.TempDir())
	db, err := openDB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func captureStdout(t *testing.T, action func() error) string {
	t.Helper()
	f, err := os.CreateTemp(t.TempDir(), "stdout")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	previous := os.Stdout
	os.Stdout = f
	defer func() { os.Stdout = previous }()
	if err := action(); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Seek(0, 0); err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(f)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestRetentionAtFullCapacity(t *testing.T) {
	db := historyDB(t)
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	stmt, err := tx.Prepare(`INSERT INTO commands(session, started, dir, command, output, output_plain, output_bytes)
		VALUES ('test', 1, '/tmp', ?, ?, ?, ?)`)
	if err != nil {
		t.Fatal(err)
	}
	// Populate the full count and size budgets with actual UTF-8 output, not just byte counters.
	output := strings.Repeat("界", 1748)
	for i := 0; i <= maxExecutions; i++ {
		if _, err := stmt.Exec(fmt.Sprint(i), output, output, 2*len(output)); err != nil {
			t.Fatal(err)
		}
	}
	stmt.Close()
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if err := enforceRetention(db); err != nil {
		t.Fatal(err)
	}
	var count, total, expired, minimum int
	err = db.QueryRow(`SELECT count(*), sum(output_bytes), sum(output_expired), min(id) FROM commands`).Scan(&count, &total, &expired, &minimum)
	if err != nil {
		t.Fatal(err)
	}
	if count != maxExecutions || minimum != 2 || total > maxOutputBytes || expired == 0 {
		t.Fatalf("count=%d minimum=%d bytes=%d expired=%d", count, minimum, total, expired)
	}
	var actual int
	if err := db.QueryRow(`SELECT sum(COALESCE(length(CAST(output AS BLOB)),0) + COALESCE(length(CAST(output_plain AS BLOB)),0)) FROM commands`).Scan(&actual); err != nil {
		t.Fatal(err)
	}
	if actual != total {
		t.Fatalf("stored bytes %d, accounted %d", actual, total)
	}
	if err := db.QueryRow(`SELECT output_expired FROM commands ORDER BY id DESC LIMIT 1`).Scan(&expired); err != nil || expired != 0 {
		t.Fatalf("newest output expired: %d, %v", expired, err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM commands WHERE output_expired = 1 AND (output IS NOT NULL OR output_plain IS NOT NULL)`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("expired output still stored: %d, %v", count, err)
	}
}

func TestMigrationAndExpiredPreview(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CMDLOG_DIR", dir)
	db, err := sql.Open("sqlite", filepath.Join(dir, "history.db"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(schema); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO commands(session,started,dir,command,output,output_plain) VALUES ('s',1,'/tmp','large',?,?), ('s',2,'/tmp','small','界','界')`, strings.Repeat("x", maxCapture+100), strings.Repeat("x", maxCapture+100)); err != nil {
		t.Fatal(err)
	}
	db.Close()
	db, err = openDB()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var expired, size int
	if err := db.QueryRow(`SELECT output_expired FROM commands WHERE id=1`).Scan(&expired); err != nil || expired != 1 {
		t.Fatalf("expired=%d: %v", expired, err)
	}
	if err := db.QueryRow(`SELECT output_bytes FROM commands WHERE id=2`).Scan(&size); err != nil || size != 6 {
		t.Fatalf("bytes=%d: %v", size, err)
	}
	if err := migrateRetention(db); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CMDLOG_HIGHLIGHT", "")
	if preview := captureStdout(t, func() error { return show([]string{"1"}) }); !strings.Contains(preview, "output expired") {
		t.Fatal(preview)
	}
	if err := copyOutput([]string{"1"}); err == nil || err.Error() != "output expired" {
		t.Fatalf("copy expired: %v", err)
	}
}

func TestSearchExecutionsAndCopyPlainOutput(t *testing.T) {
	db := historyDB(t)
	t.Setenv("CMDLOG_HIGHLIGHT", "")
	dir, _ := os.Getwd()
	_, err := db.Exec(`INSERT INTO commands(session,started,dir,command,output,output_plain,output_expired) VALUES
		('s',1,?,'build','error','error',0), ('s',2,?,'build','success','success',0),
		('s',3,'/elsewhere','other','other','other',0), ('s',4,?,'expired',NULL,NULL,1),
		('s',5,?,'empty','','',0), ('s',6,?,'unicode',?, ?,0)`, dir, dir, dir, dir, dir, "\x1b[31m界\nline\t2\x1b[0m", "界\nline\t2")
	if err != nil {
		t.Fatal(err)
	}
	commands := captureStdout(t, func() error { return search(nil) })
	if strings.Contains(commands, "1\t") || !strings.Contains(commands, "2\t") {
		t.Fatal(commands)
	}
	outputs := captureStdout(t, func() error { return search([]string{"--output", "--here"}) })
	if len(strings.Split(strings.TrimSpace(outputs), "\n")) != 3 || !strings.Contains(outputs, "\tbuild\terror") || !strings.Contains(outputs, "\t界 line 2") {
		t.Fatal(outputs)
	}
	bin := t.TempDir()
	clipboard := filepath.Join(bin, "clipboard")
	if err := os.WriteFile(filepath.Join(bin, "pbcopy"), []byte("#!/bin/sh\ncat > \"$TEST_CLIPBOARD\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("TEST_CLIPBOARD", clipboard)
	if err := copyOutput([]string{"6"}); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(clipboard)
	if string(data) != "界\nline\t2" {
		t.Fatalf("clipboard %q", data)
	}
	if err := copyOutput([]string{"5"}); err == nil {
		t.Fatal("copied empty output")
	}
	if err := os.WriteFile(filepath.Join(bin, "pbcopy"), []byte("#!/bin/sh\nexit 1\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := copyOutput([]string{"6"}); err == nil {
		t.Fatal("clipboard failure ignored")
	}
}

func TestCaptureKeepsBoundedTail(t *testing.T) {
	c := &command{}
	c.capture([]byte(strings.Repeat("a", maxCapture*3) + "final error"))
	if len(c.output) != maxCapture || !c.truncated || !strings.HasSuffix(string(c.output), "final error") {
		t.Fatalf("capture bytes=%d truncated=%v", len(c.output), c.truncated)
	}
}
