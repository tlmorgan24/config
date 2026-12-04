// comment-analysis exposes the same comment analysis used by VS Code to terminal editors.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"

	"github.com/tlmorgan24/config/comment-format/commentformat"
	"github.com/tlmorgan24/config/comment-format/config"
	"github.com/tlmorgan24/config/comment-format/languages"
)

func run() error {
	if len(os.Args) != 2 {
		return fmt.Errorf("usage: comment-analysis LANGUAGE")
	}
	settings, err := config.Load()
	if err != nil {
		return err
	}
	if _, ok := settings.Languages[os.Args[1]]; !ok {
		return json.NewEncoder(os.Stdout).Encode(nil)
	}
	language, err := settings.Language(os.Args[1])
	if err != nil {
		return err
	}
	source, err := io.ReadAll(os.Stdin)
	if err != nil {
		return err
	}
	regions, err := languages.Regions(source, language.Scanner)
	if err != nil {
		return err
	}
	analysis := commentformat.Analyze(regions, commentformat.Options{
		Width: language.Width, TabWidth: language.TabWidth, MinColWidth: language.MinColWidth,
		TableGap: language.TableGap, BlockComments: language.BlockComments,
	})
	return json.NewEncoder(os.Stdout).Encode(analysis)
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "comment-analysis:", err)
		os.Exit(1)
	}
}
