package main

import (
	"context"
	"database/sql"
	"fmt"
	"sort"
	"strings"
	"unicode/utf8"

	"mvdan.cc/sh/v3/syntax"
)

// Executions retain their existing IDs. Variant IDs identify selectable commands and are
// independent of execution IDs; existing IDs are preserved when upgrading an old database.
func migrateClipboard(db *sql.DB) error {
	var version int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version >= 2 {
		return err
	}
	ctx := context.Background()
	conn, err := db.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	if _, err = conn.ExecContext(ctx, "BEGIN IMMEDIATE"); err != nil {
		return err
	}
	defer conn.ExecContext(ctx, "ROLLBACK")
	if err = conn.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version < 2 {
		_, err = conn.ExecContext(ctx, `
CREATE TABLE command_variants (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 execution_id INTEGER NOT NULL REFERENCES commands(id),
 kind TEXT NOT NULL CHECK (kind IN ('original', 'paste')),
 command TEXT NOT NULL,
 note TEXT NOT NULL DEFAULT '',
 UNIQUE(execution_id, kind)
);
INSERT INTO command_variants(id, execution_id, kind, command)
 SELECT id, id, 'original', command FROM commands ORDER BY id;
CREATE INDEX variants_command ON command_variants(command);
CREATE TABLE clipboard_events (
 id INTEGER PRIMARY KEY,
 execution_id INTEGER NOT NULL REFERENCES commands(id),
 kind TEXT NOT NULL CHECK (kind IN ('copy', 'paste')),
 data BLOB NOT NULL,
 truncated INTEGER NOT NULL,
 status INTEGER NOT NULL
);
CREATE INDEX clipboard_execution ON clipboard_events(execution_id);
CREATE TRIGGER command_original AFTER INSERT ON commands BEGIN
 INSERT INTO command_variants(execution_id, kind, command) VALUES (new.id, 'original', new.command);
END;
CREATE TRIGGER command_cleanup AFTER DELETE ON commands BEGIN
 DELETE FROM command_variants WHERE execution_id = old.id;
 DELETE FROM clipboard_events WHERE execution_id = old.id;
END;
CREATE TRIGGER clipboard_expiry AFTER UPDATE OF output_expired ON commands WHEN new.output_expired = 1 BEGIN
 DELETE FROM command_variants WHERE execution_id = new.id AND kind = 'paste';
 DELETE FROM clipboard_events WHERE execution_id = new.id;
 UPDATE command_variants SET note = 'Clipboard content expired with output.'
 WHERE execution_id = new.id AND kind = 'original' AND note != '';
END;
PRAGMA user_version = 2;`)
		if err != nil {
			return err
		}
	}
	_, err = conn.ExecContext(ctx, "COMMIT")
	return err
}

// A subshell keeps each heredoc local to its call site, including inside pipelines and $(...).
// head preserves a missing final newline; the quoted delimiter prevents shell expansion.
func pasteSource(data []byte) string {
	delim := "CMDLOG_PASTE"
	for strings.Contains("\n"+string(data)+"\n", "\n"+delim+"\n") {
		delim += "_"
	}
	body := string(data)
	program := "cat"
	if len(data) > 0 && !strings.HasSuffix(body, "\n") {
		program = fmt.Sprintf("head -c %d", len(data))
		body += "\n"
	}
	return " ( command " + program + " <<'" + delim + "'\n" + body + delim + "\n) "
}

// Parsing avoids touching strings, comments, arguments named v, or heredoc bodies. Only
// reconstruct executions whose call sites can be matched without guessing about runtime order.
func expandedPaste(source string, events []clipboardEvent) (string, string) {
	var pastes []clipboardEvent
	for _, e := range events {
		if e.Kind == "paste" {
			pastes = append(pastes, e)
		}
	}
	if len(pastes) == 0 {
		return "", ""
	}
	for _, e := range pastes {
		if e.Truncated || e.Status != 0 || !utf8.Valid(e.Data) || strings.ContainsRune(string(e.Data), 0) {
			return "", "Paste variant unavailable: incomplete, failed or non-text paste."
		}
		if string(e.Data) != string(pastes[0].Data) {
			return "", "Paste variant unavailable: clipboard changed between calls; call-site order is ambiguous."
		}
	}
	file, err := syntax.NewParser().Parse(strings.NewReader(source), "")
	if err != nil {
		return "", "Paste variant unavailable: unsupported shell syntax."
	}
	type span struct{ start, end uint }
	var calls []span
	unsafe := false
	syntax.Walk(file, func(node syntax.Node) bool {
		switch n := node.(type) {
		case *syntax.FuncDecl, *syntax.ForClause, *syntax.WhileClause:
			unsafe = true
		case *syntax.Stmt:
			if n.Background {
				unsafe = true
			}
		case *syntax.CallExpr:
			if len(n.Args) == 0 {
				break
			}
			name := n.Args[0].Lit()
			if name != "v" && name != "pbpaste" {
				break
			}
			if len(n.Assigns) != 0 {
				unsafe = true
			}
			for _, arg := range n.Args[1:] {
				if arg.Lit() == "" {
					unsafe = true
				}
			}
			calls = append(calls, span{n.Args[0].Pos().Offset(), n.Args[len(n.Args)-1].End().Offset()})
		}
		return true
	})
	if unsafe || len(calls) != len(pastes) {
		return "", "Paste variant unavailable: paste calls cannot be matched safely to this command."
	}
	replacement := pasteSource(pastes[0].Data)
	sort.Slice(calls, func(i, j int) bool { return calls[i].start < calls[j].start })
	for i := len(calls) - 1; i >= 0; i-- {
		s := calls[i]
		source = source[:s.start] + replacement + source[s.end:]
	}
	if len(source) > maxCapture {
		return "", "Paste variant unavailable: expanded command exceeds the capture limit."
	}
	return source, ""
}
