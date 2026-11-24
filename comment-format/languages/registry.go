// Package languages maps scanner families to syntax-aware comment scanners.
// Language IDs and their scanner selection belong exclusively to config.jsonc.
package languages

import (
	"fmt"
	"sort"

	"github.com/tlmorgan24/config/comment-format/commentformat"
)

// Scanner implementations return lexical regions, allowing future block scanners
// to attach their own boundaries and style without changing language registration.
type Scanner struct {
	Scan func([]byte) []commentformat.Region
}

var scanners = map[string]Scanner{
	"c":          {Scan: cRegions},
	"cpp":        {Scan: cppRegions},
	"csharp":     {Scan: csharpRegions},
	"java":       {Scan: javaRegions},
	"rust":       {Scan: rustRegions},
	"kotlin":     {Scan: kotlinRegions},
	"css":        {Scan: cssRegions},
	"html":       {Scan: htmlRegions},
	"perl":       {Scan: perlRegions},
	"sql":        {Scan: sqlRegions},
	"postgres":   {Scan: sqlRegionsPostgres},
	"mysql":      {Scan: sqlRegionsMySQL},
	"tsql":       {Scan: sqlRegionsTSQL},
	"go":         {Scan: goRegions},
	"javascript": {Scan: javascriptRegions},
	"jsx":        {Scan: javascriptRegionsJSX},
	"python":     {Scan: pythonRegions},
	"shell":      {Scan: shellRegions},
}

func Lookup(name string) (Scanner, error) {
	scanner, ok := scanners[name]
	if !ok {
		return Scanner{}, fmt.Errorf("unknown comment scanner %q", name)
	}
	return scanner, nil
}

func Regions(source []byte, name string) ([]commentformat.Region, error) {
	scanner, err := Lookup(name)
	if err != nil {
		return nil, err
	}
	return scanner.Scan(source), nil
}

func Format(source []byte, name string, options commentformat.Options) ([]byte, error) {
	regions, err := Regions(source, name)
	if err != nil {
		return nil, err
	}
	return commentformat.FormatRegions(source, regions, options), nil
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
