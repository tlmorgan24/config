// Package languages maps scanner families to syntax-aware comment scanners. Language IDs and their
// scanner selection belong exclusively to config.jsonc.
package languages

import (
	"fmt"
	"sort"

	"github.com/tlmorgan24/config/comment-format/commentformat"
)

// Scanner implementations return lexical regions, allowing future block scanners to attach their
// own boundaries and style without changing language registration.
type Scanner struct {
	Scan     func([]byte) []commentformat.Region
	Syntaxes []commentformat.ClipboardSyntax
}

var (
	slashSyntax = []commentformat.ClipboardSyntax{{Line: "//"}}
	hashSyntax  = []commentformat.ClipboardSyntax{{Line: "#"}}
	sqlSyntax   = []commentformat.ClipboardSyntax{{Line: "--"}}
	cssSyntax   = []commentformat.ClipboardSyntax{{Opening: "/*", Closing: "*/"}}
	// Probing the complete document selects the embedded language at a blank HTML line.
	htmlSyntax = []commentformat.ClipboardSyntax{
		{Opening: "<!--", Closing: "-->"}, {Line: "//"}, {Opening: "/*", Closing: "*/"},
	}
)

var scanners = map[string]Scanner{
	"c":          {Scan: cRegions, Syntaxes: slashSyntax},
	"cpp":        {Scan: cppRegions, Syntaxes: slashSyntax},
	"csharp":     {Scan: csharpRegions, Syntaxes: slashSyntax},
	"java":       {Scan: javaRegions, Syntaxes: slashSyntax},
	"rust":       {Scan: rustRegions, Syntaxes: slashSyntax},
	"kotlin":     {Scan: kotlinRegions, Syntaxes: slashSyntax},
	"css":        {Scan: cssRegions, Syntaxes: cssSyntax},
	"html":       {Scan: htmlRegions, Syntaxes: htmlSyntax},
	"xml":        {Scan: xmlRegions, Syntaxes: []commentformat.ClipboardSyntax{{Opening: "<!--", Closing: "-->"}}},
	"toml":       {Scan: tomlRegions, Syntaxes: hashSyntax},
	"yaml":       {Scan: yamlRegions, Syntaxes: hashSyntax},
	"perl":       {Scan: perlRegions, Syntaxes: hashSyntax},
	"sql":        {Scan: sqlRegions, Syntaxes: sqlSyntax},
	"postgres":   {Scan: sqlRegionsPostgres, Syntaxes: sqlSyntax},
	"mysql":      {Scan: sqlRegionsMySQL, Syntaxes: sqlSyntax},
	"tsql":       {Scan: sqlRegionsTSQL, Syntaxes: sqlSyntax},
	"go":         {Scan: goRegions, Syntaxes: slashSyntax},
	"javascript": {Scan: javascriptRegions, Syntaxes: slashSyntax},
	"jsx":        {Scan: javascriptRegionsJSX, Syntaxes: slashSyntax},
	"python":     {Scan: pythonRegions, Syntaxes: hashSyntax},
	"shell":      {Scan: shellRegions, Syntaxes: hashSyntax},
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
