// comment-format formats comments for any language in the shared registry.
package main

import (
	"fmt"
	"io"
	"os"

	"github.com/tlmorgan24/config/comment-format/commentformat"
	"github.com/tlmorgan24/config/comment-format/config"
	"github.com/tlmorgan24/config/comment-format/languages"
)

func format(source []byte, id string) ([]byte, error) {
	settings, err := config.Load()
	if err != nil {
		return nil, err
	}
	language, err := settings.Language(id)
	if err != nil {
		return nil, err
	}
	return languages.Format(source, language.Scanner, commentformat.Options{
		Width: language.Width, TabWidth: language.TabWidth, MinColWidth: language.MinColWidth,
		TableGap: language.TableGap, BlockComments: language.BlockComments,
	})
}

func main() {
	source, err := io.ReadAll(os.Stdin)
	id := config.LanguageID("")
	if id == "" && len(os.Args) > 1 {
		id = os.Args[1]
	}
	if err == nil {
		source, err = format(source, id)
	}
	if err == nil {
		_, err = os.Stdout.Write(source)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "comment-format:", err)
		os.Exit(1)
	}
}
