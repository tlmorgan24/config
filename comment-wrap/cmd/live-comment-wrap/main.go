// live-comment-wrap streams JSON requests and paragraph edits over stdin/stdout. It
// deliberately never invokes the code formatter used by Format Document.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"slices"

	"github.com/tlmorgan24/config/comment-wrap/commentwrap"
	"github.com/tlmorgan24/config/comment-wrap/config"
	"github.com/tlmorgan24/config/comment-wrap/languages"
)

type request struct {
	Lines         []int                `json:"lines"`
	BlockComments bool                 `json:"blockComments"`
	Operation     string               `json:"operation"`
	Scanner       string               `json:"scanner"`
	Source        string               `json:"source"`
	Language      string               `json:"language"`
	Cursor        commentwrap.Position `json:"cursor"`
	Protected     []int                `json:"protected"`
	Width         int                  `json:"width"`
	TabWidth      int                  `json:"tabWidth"`
	MinColWidth   int                  `json:"minColWidth"`
	TableGap      int                  `json:"tableGap"`
}

func optionsFor(r request) commentwrap.Options {
	return commentwrap.Options{BlockComments: r.BlockComments, Width: r.Width, TabWidth: r.TabWidth, MinColWidth: r.MinColWidth, TableGap: r.TableGap}
}

func regionsFor(r request) ([]commentwrap.Region, error) {
	name := r.Scanner
	if name == "" {
		settings, err := config.Load()
		if err != nil {
			return nil, err
		}
		language, err := settings.Language(r.Language)
		if err != nil {
			return nil, err
		}
		name = language.Scanner
	}
	return languages.Regions([]byte(r.Source), name)
}

// Keep one lexical snapshot, bounded to the latest source. Live reflow and
// actions at that version share scanning work; repeated navigation also reuses
// structural analysis. No filesystem access occurs for editor requests.
type server struct {
	analysisLines   []int
	source, scanner string
	ready           bool
	regions         []commentwrap.Region
	analysis        *commentwrap.Analysis
	options         commentwrap.Options
}

func (s *server) handle(r request) any {
	if r.Operation == "capabilities" {
		return map[string]any{"scanners": languages.Names()}
	}
	if r.Operation != "" && r.Operation != "reflow" && r.Operation != "analyze" {
		return map[string]string{"error": "unknown comment operation"}
	}
	if r.Width < 1 || r.TabWidth < 1 || r.MinColWidth < 1 || r.TableGap < 2 {
		return map[string]string{"error": "invalid comment formatting options"}
	}
	if !s.ready || s.source != r.Source || s.scanner != r.Scanner || r.Scanner == "" {
		regions, err := regionsFor(r)
		if err != nil {
			return map[string]string{"error": err.Error()}
		}
		s.source, s.scanner, s.regions, s.ready = r.Source, r.Scanner, regions, true
		s.analysis = nil
	}
	options := optionsFor(r)
	if r.Operation == "analyze" {
		if s.analysis == nil || s.options != options || !slices.Equal(s.analysisLines, r.Lines) {
			analysis := commentwrap.Analyze(commentwrap.RegionsAt(s.regions, r.Lines), options)
			s.analysis = &analysis
			s.analysisLines = append([]int(nil), r.Lines...)
			s.options = options
		}
		return s.analysis
	}
	return commentwrap.LiveRegions(r.Source, s.regions, options, r.Cursor, r.Protected)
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

func fatal(err error) { fmt.Fprintln(os.Stderr, "live-comment-wrap:", err); os.Exit(1) }
