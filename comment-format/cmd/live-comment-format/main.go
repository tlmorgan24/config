// live-comment-format streams JSON requests and paragraph edits over stdin/stdout. It deliberately
// never invokes the code formatter used by Format Document.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"slices"

	"github.com/tlmorgan24/config/comment-format/commentformat"
	"github.com/tlmorgan24/config/comment-format/config"
	"github.com/tlmorgan24/config/comment-format/languages"
)

type request struct {
	Lines         []int                  `json:"lines"`
	BlockComments bool                   `json:"blockComments"`
	Operation     string                 `json:"operation"`
	Scanner       string                 `json:"scanner"`
	Source        string                 `json:"source"`
	Language      string                 `json:"language"`
	Cursor        commentformat.Position `json:"cursor"`
	Protected     []int                  `json:"protected"`
	Width         int                    `json:"width"`
	TabWidth      int                    `json:"tabWidth"`
	MinColWidth   int                    `json:"minColWidth"`
	TableGap      int                    `json:"tableGap"`
}

func optionsFor(r request) commentformat.Options {
	return commentformat.Options{
		BlockComments: r.BlockComments,
		Width:         r.Width,
		TabWidth:      r.TabWidth,
		MinColWidth:   r.MinColWidth,
		TableGap:      r.TableGap,
	}
}

func scannerFor(r request) (languages.Scanner, error) {
	name := r.Scanner
	if name == "" {
		settings, err := config.Load()
		if err != nil {
			return languages.Scanner{}, err
		}
		language, err := settings.Language(r.Language)
		if err != nil {
			return languages.Scanner{}, err
		}
		name = language.Scanner
	}
	return languages.Lookup(name)
}

// Keeps one lexical snapshot, bounded to the latest source. Live reflow and actions at that version
// share scanning work; repeated navigation also reuses structural analysis. No filesystem access
// occurs for editor requests.
type server struct {
	analysisLines   []int
	source, scanner string
	ready           bool
	regions         []commentformat.Region
	syntaxes        []commentformat.ClipboardSyntax
	analysis        *commentformat.Analysis
	options         commentformat.Options
}

func (s *server) handle(r request) any {
	if r.Operation == "capabilities" {
		return map[string]any{"scanners": languages.Names()}
	}
	if r.Operation != "" && r.Operation != "reflow" && r.Operation != "analyze" && r.Operation != "clipboard" {
		return map[string]string{"error": "unknown comment operation"}
	}
	if r.Operation != "clipboard" && (r.Width < 1 || r.TabWidth < 1 || r.MinColWidth < 1 || r.TableGap < 2) {
		return map[string]string{"error": "invalid comment formatting options"}
	}
	if !s.ready || s.source != r.Source || s.scanner != r.Scanner || r.Scanner == "" {
		scanner, err := scannerFor(r)
		if err != nil {
			return map[string]string{"error": err.Error()}
		}
		s.source, s.scanner, s.regions, s.ready = r.Source, r.Scanner, scanner.Scan([]byte(r.Source)), true
		s.syntaxes = scanner.Syntaxes
		s.analysis = nil
	}
	if r.Operation == "clipboard" {
		result := commentformat.Clipboard(s.regions)
		result.Syntaxes = s.syntaxes
		return result
	}
	options := optionsFor(r)
	if r.Operation == "analyze" {
		if s.analysis == nil || s.options != options || !slices.Equal(s.analysisLines, r.Lines) {
			analysis := commentformat.Analyze(commentformat.RegionsAt(s.regions, r.Lines), options)
			s.analysis = &analysis
			s.analysisLines = append([]int(nil), r.Lines...)
			s.options = options
		}
		return s.analysis
	}
	return commentformat.LiveRegions(r.Source, s.regions, options, r.Cursor, r.Protected)
}

func main() {
	decoder, encoder := json.NewDecoder(os.Stdin), json.NewEncoder(os.Stdout)
	server := &server{}
	for {
		r := request{TableGap: 2}
		if err := decoder.Decode(&r); err == io.EOF {
			return
		} else if err != nil {
			fatal(err)
		}
		result := server.handle(r)
		if err := encoder.Encode(result); err != nil {
			fatal(err)
		}
	}
}

func fatal(err error) { fmt.Fprintln(os.Stderr, "live-comment-format:", err); os.Exit(1) }
