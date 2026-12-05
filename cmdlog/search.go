package main

import (
	"bufio"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	reset  = "\x1b[0m"
	bold   = "\x1b[1m"
	dim    = "\x1b[2m"
	red    = "\x1b[31m"
	green  = "\x1b[32m"
	yellow = "\x1b[33m"

	// Exact colours from my terminal's Catppuccin Mocha theme (24-bit, as the theme's 16 ANSI
	// colours don't include them)
	rosewater = "\x1b[38;2;245;224;220m" // #f5e0dc
	mauve     = "\x1b[38;2;203;166;247m" // #cba6f7
)

// search prints one line per distinct command (its most recent run), newest first, for fzf:
//
//	id<TAB>time<TAB>status<TAB>command
//
// Newlines in a command are shown as ↵ (and tabs as spaces) so each command stays on one line;
// `cmdlog get <id>` then gives back the command exactly as typed. With `--here`, only commands run
// in the current directory are included. Commands are coloured as zsh colours them if
// `$CMDLOG_HIGHLIGHT` is set (see highlight.go).
// With --output, every execution with retained, non-empty output is included, with its plain
// output in a fifth field. The collector searches that field and removes it from displayed rows.
func search(args []string) error {
	dir := "" // Empty means any directory.
	outputs := false
	for _, arg := range args {
		switch arg {
		case "--output":
			outputs = true
		case "--here":
			// Getwd gives `$PWD` when it's valid, so this matches the directory zsh recorded (e.g.
			// /tmp, not /private/tmp).
			wd, err := os.Getwd()
			if err != nil {
				return err
			}
			dir = wd
		default:
			return errors.New("usage: cmdlog search [--here] [--output]")
		}
	}

	db, err := openDB()
	if err != nil {
		return err
	}
	defer db.Close()

	query := `
		SELECT v.id, c.started, c.status, v.command, c.dir
		FROM command_variants v JOIN commands c ON c.id = v.execution_id
		WHERE v.id IN (SELECT id FROM (
		 SELECT v.id, row_number() OVER (PARTITION BY v.command ORDER BY c.id DESC, v.id DESC) AS rank
		 FROM command_variants v JOIN commands c ON c.id = v.execution_id WHERE ?1 = '' OR c.dir = ?1
		) WHERE rank = 1)
		ORDER BY c.id DESC, v.id`
	if outputs {
		query = `SELECT v.id, c.started, c.status, v.command, c.dir, c.output_plain
			FROM command_variants v JOIN commands c ON c.id = v.execution_id
			WHERE (?1 = '' OR c.dir = ?1) AND c.output_expired = 0 AND c.output_plain != '' ORDER BY c.id DESC, v.id`
	}
	rows, err := db.Query(query, dir)
	if err != nil {
		return err
	}
	defer rows.Close()

	h := startHighlighter()
	defer h.close()
	out := bufio.NewWriter(os.Stdout)
	defer out.Flush()
	for rows.Next() {
		var id int64
		var started float64
		var status sql.NullInt64
		var command, commandDir string
		var output string
		fields := []any{&id, &started, &status, &command, &commandDir}
		if outputs {
			fields = append(fields, &output)
		}
		if err := rows.Scan(fields...); err != nil {
			return err
		}
		// Clipboard text is shell source in generated variants, but terminal control sequences
		// must never be replayed into fzf's list. get still returns the exact stored bytes.
		_, command, _ = cleanOutput([]byte(command), false)
		if coloured, ok := h.highlight(commandDir, command); ok {
			command = coloured
		}
		command = strings.NewReplacer("\r\n", " ↵ ", "\n", " ↵ ", "\t", " ").Replace(command)
		fmt.Fprintf(
			out,
			"%d\t%s%s%s\t%s\t%s",
			id,
			dim,
			formatTime(started, "2006-01-02 15:04"),
			reset,
			statusSymbol(status),
			command,
		)
		if outputs {
			// Keep one TSV row per execution. Matching treats line breaks and tabs as spaces.
			fmt.Fprintf(out, "\t%s", strings.NewReplacer("\n", " ", "\r", " ", "\t", " ").Replace(output))
		}
		fmt.Fprintln(out)
	}
	return rows.Err()
}

// show prints a command's details, then its output (for fzf's preview). The command is coloured as
// zsh colours it if `$CMDLOG_HIGHLIGHT` is set (see highlight.go).
func show(args []string) error {
	db, id, err := openForID(args)
	if err != nil {
		return err
	}
	defer db.Close()

	var started float64
	var ended sql.NullFloat64
	var dir, command string
	var status sql.NullInt64
	var output sql.NullString
	var interactive, truncated, expired bool
	var executionID int64
	var kind, note string
	err = db.QueryRow(`SELECT c.started, c.ended, c.dir, v.command, c.status, c.output, c.interactive, c.truncated, c.output_expired, c.id, v.kind, v.note
	 FROM command_variants v JOIN commands c ON c.id = v.execution_id WHERE v.id = ?`, id).
		Scan(&started, &ended, &dir, &command, &status, &output, &interactive, &truncated, &expired, &executionID, &kind, &note)
	if err != nil {
		return err
	}

	h := startHighlighter()
	_, displayCommand, _ := cleanOutput([]byte(command), false)
	if coloured, ok := h.highlight(dir, displayCommand); ok {
		fmt.Println(coloured)
	} else {
		fmt.Printf("%s%s%s%s\n", bold, rosewater, displayCommand, reset)
	}
	h.close()
	label := "Original command"
	if kind == "paste" {
		label = "Generated from paste"
	}
	fmt.Printf("%s%s · variant %d · execution %d%s\n", dim, label, id, executionID, reset)
	variants, err := db.Query(`SELECT id, kind, command FROM command_variants WHERE execution_id = ? AND id != ? ORDER BY id`, executionID, id)
	if err != nil {
		return err
	}
	for variants.Next() {
		var otherID int64
		var otherKind, otherCommand string
		if err := variants.Scan(&otherID, &otherKind, &otherCommand); err != nil {
			variants.Close()
			return err
		}
		otherLabel := "Original command"
		if otherKind == "paste" {
			otherLabel = "Generated from paste"
		}
		// Sanitise metadata before displaying shell source containing arbitrary clipboard bytes.
		_, safe, _ := cleanOutput([]byte(otherCommand), false)
		fmt.Printf("%s%s (variant %d):%s\n%s\n", dim, otherLabel, otherID, reset, safe)
	}
	if err := variants.Err(); err != nil {
		variants.Close()
		return err
	}
	variants.Close()
	if note != "" {
		fmt.Printf("%s%s%s\n", dim, note, reset)
	}

	if home, err := os.UserHomeDir(); err == nil &&
		(dir == home || strings.HasPrefix(dir, home+"/")) {
		dir = "~" + dir[len(home):]
	}
	details := []string{formatTime(started, "2006-01-02 15:04:05")}
	if ended.Valid {
		details = append(details, formatDuration(ended.Float64-started))
	}

	fmt.Printf(
		"%s%s%s%s · %s%s  %s\n\n",
		mauve,
		dir,
		reset,
		dim,
		strings.Join(details, " · "),
		reset,
		statusText(status, ended.Valid),
	)
	if interactive {
		fmt.Printf("%s(interactive program: only output after it exited is kept)%s\n", dim, reset)
	}
	clips, err := db.Query(`SELECT kind, data, truncated, status FROM clipboard_events WHERE execution_id = ? ORDER BY id`, executionID)
	if err != nil {
		return err
	}
	for clips.Next() {
		var kind string
		var data []byte
		var clipped bool
		var status int
		if err := clips.Scan(&kind, &data, &clipped, &status); err != nil {
			clips.Close()
			return err
		}
		label := "Pasted input"
		if kind == "copy" {
			label = "Copied output"
		}
		if clipped {
			label += " (truncated)"
		}
		if status != 0 {
			label += fmt.Sprintf(" (exit %d)", status)
		}
		_, safe, _ := cleanOutput(data, false)
		fmt.Printf("%s%s:%s\n%s\n\n", dim, label, reset, safe)
	}
	if err := clips.Err(); err != nil {
		clips.Close()
		return err
	}
	clips.Close()
	if truncated {
		fmt.Printf("%s(output too long: only the end is kept)%s\n", dim, reset)
	}
	if expired {
		fmt.Printf("%s(output expired)%s\n", dim, reset)
	} else if output.String == "" {
		fmt.Printf("%s(no output)%s\n", dim, reset)
	} else {
		fmt.Println(output.String)
	}
	return nil
}

// get prints the selected variant exactly as stored (to put back on the command line).
func get(args []string) error {
	db, id, err := openForID(args)
	if err != nil {
		return err
	}
	defer db.Close()

	var command string
	if err := db.QueryRow(`SELECT command FROM command_variants WHERE id = ?`, id).Scan(&command); err != nil {
		return err
	}
	fmt.Print(command)
	return nil
}

func openForID(args []string) (*sql.DB, int64, error) {
	if len(args) != 1 {
		return nil, 0, errors.New("expected a single variant id")
	}
	id, err := strconv.ParseInt(args[0], 10, 64)
	if err != nil {
		return nil, 0, fmt.Errorf("invalid variant id %q", args[0])
	}
	db, err := openDB()
	return db, id, err
}

// copyOutput leaves the clipboard untouched on expired or empty output, and reports success only
// after pbcopy exits successfully. No preview metadata or colour escapes enter the clipboard.
func copyOutput(args []string) error {
	db, id, err := openForID(args)
	if err != nil {
		return err
	}
	defer db.Close()
	var output sql.NullString
	var expired bool
	if err := db.QueryRow(`SELECT c.output_plain, c.output_expired FROM commands c JOIN command_variants v ON v.execution_id = c.id WHERE v.id = ?`, id).Scan(&output, &expired); err != nil {
		return err
	}
	if expired {
		return errors.New("output expired")
	}
	if output.String == "" {
		return errors.New("no output to copy")
	}
	cmd := exec.Command("pbcopy")
	cmd.Stdin = strings.NewReader(output.String)
	return cmd.Run()
}

func statusSymbol(status sql.NullInt64) string {
	switch {
	case !status.Valid:
		return yellow + "?" + reset
	case status.Int64 == 0:
		return green + "✓" + reset
	case suspended(status.Int64):
		return yellow + "⏸" + reset
	default:
		return red + "✗" + reset
	}
}

func statusText(status sql.NullInt64, finished bool) string {
	switch {
	case !finished:
		return yellow + "did not finish" + reset
	case !status.Valid:
		return yellow + "exit status unknown" + reset
	case status.Int64 == 0:
		return green + "exit 0" + reset
	case suspended(status.Int64):
		return fmt.Sprintf("%ssuspended (exit %d)%s", yellow, status.Int64, reset)
	default:
		return fmt.Sprintf("%sexit %d%s", red, status.Int64, reset)
	}
}

// suspended reports whether an exit status means the command was suspended (e.g. with ctrl+z)
// rather than finished. zsh gives such a command the status 128 + the number of the signal that
// stopped it.
func suspended(status int64) bool {
	switch syscall.Signal(status - 128) {
	case syscall.SIGTSTP, syscall.SIGTTIN, syscall.SIGTTOU, syscall.SIGSTOP:
		return true
	}
	return false
}

func formatTime(unix float64, layout string) string {
	return time.Unix(0, int64(unix*1e9)).Format(layout)
}

func formatDuration(seconds float64) string {
	d := time.Duration(seconds * float64(time.Second))
	switch {
	case d < time.Second:
		return fmt.Sprintf("%dms", d.Milliseconds())
	case d < time.Minute:
		return fmt.Sprintf("%.1fs", d.Seconds())
	default:
		return d.Round(time.Second).String()
	}
}
