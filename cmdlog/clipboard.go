package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

type clipboardEvent struct {
	Kind      string `json:"kind"`
	Data      []byte `json:"data"`
	Truncated bool   `json:"truncated"`
	Status    int    `json:"status"`
}

// Keep capture failures separate from clipboard behaviour: bytes continue flowing even when
// recording is full or unavailable. No shell variable ever holds the clipboard bytes.
type clipboardCapture struct {
	data      []byte
	truncated bool
}

func (c *clipboardCapture) Write(p []byte) (int, error) {
	n := min(len(p), maxCapture-len(c.data))
	c.data = append(c.data, p[:n]...)
	c.truncated = c.truncated || n < len(p)
	return len(p), nil
}

func clipboard(args []string) error {
	if len(args) < 2 || (args[0] != "copy" && args[0] != "paste") {
		return errors.New("usage: cmdlog clipboard copy|paste <capture-directory> [clipboard arguments...]")
	}
	kind, dir := args[0], args[1]
	stamp := time.Now().UnixNano()
	program := "pbcopy"
	if kind == "paste" {
		program = "pbpaste"
	}
	cmd := exec.Command(program, args[2:]...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	capture := &clipboardCapture{}
	if kind == "copy" {
		cmd.Stdin = io.TeeReader(os.Stdin, capture)
	} else {
		cmd.Stdout = io.MultiWriter(os.Stdout, capture)
	}
	err := cmd.Run()
	status := 0
	if err != nil {
		status = 1
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			status = exit.ExitCode()
			if wait, ok := exit.Sys().(syscall.WaitStatus); ok && wait.Signaled() {
				status = 128 + int(wait.Signal())
			}
		} else {
			status = 126
			if errors.Is(err, exec.ErrNotFound) {
				status = 127
			}
			fmt.Fprintln(os.Stderr, err)
		}
	}
	// Atomic rename means the recorder never reads an event that is still being written.
	if entries, readErr := os.ReadDir(dir); readErr == nil && len(entries) < 32 {
		if f, createErr := os.CreateTemp(dir, fmt.Sprintf(".event-%020d-", stamp)); createErr == nil {
			name := f.Name()
			writeErr := json.NewEncoder(f).Encode(clipboardEvent{kind, capture.data, capture.truncated, status})
			closeErr := f.Close()
			if writeErr == nil && closeErr == nil {
				_ = os.Rename(name, name+".json")
			} else {
				_ = os.Remove(name)
			}
		}
	} else if readErr == nil {
		// An explicit overflow flag prevents generating a partial replay of many paste calls.
		_ = os.WriteFile(filepath.Join(dir, "overflow"), nil, 0600)
	}
	if err != nil {
		os.Exit(status)
	}
	return nil
}

func readClipboard(dir string) ([]clipboardEvent, bool) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, false
	}
	var events []clipboardEvent
	total, overflow := 0, false
	for _, entry := range entries {
		if entry.Name() == "overflow" {
			overflow = true
		}
		if !strings.HasSuffix(entry.Name(), ".json") || entry.Type()&os.ModeSymlink != 0 {
			continue
		}
		f, err := os.Open(filepath.Join(dir, entry.Name()))
		if err != nil {
			continue
		}
		var event clipboardEvent
		err = json.NewDecoder(io.LimitReader(f, 2*maxCapture)).Decode(&event)
		f.Close()
		if err != nil || (event.Kind != "copy" && event.Kind != "paste") {
			continue
		}
		if len(event.Data) > maxCapture-total {
			event.Data = event.Data[:maxCapture-total]
			event.Truncated = true
		}
		total += len(event.Data)
		events = append(events, event)
	}
	return events, overflow
}

// Captured copies supplement terminal output. A copy already present in that output is kept
// once, so tee/process-substitution commands do not duplicate their output in Alt+C.
func withCopiedOutput(coloured, plain string, events []clipboardEvent) (string, string) {
	for _, event := range events {
		if event.Kind != "copy" || event.Status != 0 {
			continue
		}
		c, p, _ := cleanOutput(event.Data, false)
		if p == "" || strings.Contains(plain, p) {
			continue
		}
		if plain != "" {
			plain += "\n"
			coloured += "\n"
		}
		plain += p
		coloured += c
	}
	return coloured, plain
}
