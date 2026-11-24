// Package languages maps scanner families to syntax-aware comment scanners.
// Language IDs and their scanner selection belong exclusively to config.jsonc.
package languages

import (
	"fmt"
	"sort"

	"github.com/tlmorgan24/config/comment-wrap/commentwrap"
	"github.com/tlmorgan24/config/comment-wrap/gowrap"
	"github.com/tlmorgan24/config/comment-wrap/jswrap"
	"github.com/tlmorgan24/config/comment-wrap/pythonwrap"
	"github.com/tlmorgan24/config/comment-wrap/shellwrap"
)

// Scanner implementations return lexical regions, allowing future block scanners
// to attach their own boundaries and style without changing language registration.
type Scanner struct {
	Scan func([]byte) []commentwrap.Region
}

func lineScanner(prefix string, comments func([]byte) []commentwrap.Comment) Scanner {
	return Scanner{Scan: func(source []byte) []commentwrap.Region {
		return commentwrap.LineRegions(comments(source), commentwrap.Style{Prefix: prefix})
	}}
}

var scanners = map[string]Scanner{
	"go":         {Scan: gowrap.Regions},
	"javascript": {Scan: jswrap.Regions},
	"jsx":        {Scan: jswrap.RegionsJSX},
	"python":     lineScanner("#", pythonwrap.Comments),
	"shell":      lineScanner("#", shellwrap.Comments),
}

func Lookup(name string) (Scanner, error) {
	scanner, ok := scanners[name]
	if !ok {
		return Scanner{}, fmt.Errorf("unknown comment scanner %q", name)
	}
	return scanner, nil
}

func Regions(source []byte, name string) ([]commentwrap.Region, error) {
	scanner, err := Lookup(name)
	if err != nil {
		return nil, err
	}
	return scanner.Scan(source), nil
}

func Format(source []byte, name string, options commentwrap.Options) ([]byte, error) {
	regions, err := Regions(source, name)
	if err != nil {
		return nil, err
	}
	return commentwrap.FormatRegions(source, regions, options), nil
}

// Names advertises the scanner families to the extension for config validation.
func Names() []string {
	names := make([]string, 0, len(scanners))
	for name := range scanners {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}
