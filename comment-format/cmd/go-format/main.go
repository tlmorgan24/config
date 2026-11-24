package main

import (
	"bytes"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/tlmorgan24/config/comment-format/commentformat"
	"github.com/tlmorgan24/config/comment-format/config"
	"github.com/tlmorgan24/config/comment-format/languages"
)

func main() {
	source, err := io.ReadAll(os.Stdin)
	if err != nil {
		fatal(err)
	}

	settings, err := config.Load()
	if err != nil {
		fatal(err)
	}
	language, err := settings.Language(config.LanguageID("go"))
	if err != nil {
		fatal(err)
	}

	width := language.Width
	if configuredWidth := maxLineLength(os.Args[1:]); configuredWidth > 0 {
		width = configuredWidth
	}
	source, err = languages.Format(source, language.Scanner, commentformat.Options{
		BlockComments: language.BlockComments,
		Width:         width,
		TabWidth:      language.TabWidth,
		MinColWidth:   language.MinColWidth, TableGap: language.TableGap,
	})
	if err != nil {
		fatal(err)
	}

	golines, err := exec.LookPath("golines")
	if err != nil {
		goPath, goPathErr := exec.Command("go", "env", "GOPATH").Output()
		if goPathErr != nil {
			fatal(fmt.Errorf("find golines: %w", err))
		}
		golines = filepath.Join(strings.TrimSpace(string(goPath)), "bin", "golines")
		if _, statErr := os.Stat(golines); statErr != nil {
			fatal(fmt.Errorf("find golines: %w", err))
		}
	}

	command := exec.Command(golines, formatterArgs(os.Args[1:], width, language.TabWidth)...)
	command.Stdin = bytes.NewReader(source)
	command.Stdout = os.Stdout
	command.Stderr = os.Stderr
	if err := command.Run(); err != nil {
		fatal(err)
	}
}

func maxLineLength(args []string) int {
	for i, arg := range args {
		if arg == "-m" && i+1 < len(args) {
			if width, err := strconv.Atoi(args[i+1]); err == nil && width > 0 {
				return width
			}
		}
		if strings.HasPrefix(arg, "-m=") {
			if width, err := strconv.Atoi(strings.TrimPrefix(arg, "-m=")); err == nil && width > 0 {
				return width
			}
		}
		if strings.HasPrefix(arg, "--max-len=") {
			if width, err := strconv.Atoi(strings.TrimPrefix(arg, "--max-len=")); err == nil &&
				width > 0 {
				return width
			}
		}
	}
	return 0
}

func formatterArgs(args []string, width, tabWidth int) []string {
	filtered := make([]string, 0, len(args))
	hasWidth := false
	hasTabWidth := false
	for _, arg := range args {
		if arg != "--shorten-comments" {
			filtered = append(filtered, arg)
		}
		if arg == "-t" || strings.HasPrefix(arg, "-t=") || arg == "--tab-len" ||
			strings.HasPrefix(arg, "--tab-len=") {
			hasTabWidth = true
		}
		if arg == "-m" || strings.HasPrefix(arg, "-m=") || strings.HasPrefix(arg, "--max-len=") {
			hasWidth = true
		}
	}
	if !hasWidth {
		filtered = append([]string{"-m", strconv.Itoa(width)}, filtered...)
	}
	if !hasTabWidth {
		filtered = append(filtered, "--tab-len="+strconv.Itoa(tabWidth))
	}
	return filtered
}

func fatal(err error) {
	fmt.Fprintf(os.Stderr, "go-format: %v\n", err)
	os.Exit(1)
}
