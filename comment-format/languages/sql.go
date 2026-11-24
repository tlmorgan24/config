package languages

import (
	cf "github.com/tlmorgan24/config/comment-format/commentformat"
	scan "github.com/tlmorgan24/config/comment-format/scanning"

	"strings"
)

func sqlRegions(source []byte) []cf.Region         { return sqlScanRegions(source, "sql") }
func sqlRegionsPostgres(source []byte) []cf.Region { return sqlScanRegions(source, "postgres") }
func sqlRegionsMySQL(source []byte) []cf.Region    { return sqlScanRegions(source, "mysql") }
func sqlRegionsTSQL(source []byte) []cf.Region     { return sqlScanRegions(source, "tsql") }

// sqlScanRegions keeps dialect differences explicit. sql is standard-style SQL; postgres, mysql and
// tsql add their respective quoting and comment conventions.
func sqlScanRegions(input []byte, dialect string) []cf.Region {
	text := string(input)
	out := scan.NewSource(text)
	for i := 0; i < len(text); {
		if strings.HasPrefix(text[i:], "--") &&
			(dialect != "mysql" || i+2 == len(text) || text[i+2] <= 32) ||
			dialect == "mysql" && text[i] == '#' {
			prefix := "--"
			if text[i] == '#' {
				prefix = "#"
			}
			end := scan.LineEnd(text, i)
			out.Line(i, end, prefix, false)
			i = end
			continue
		}
		if strings.HasPrefix(text[i:], "/*") {
			end, closed, nested := scan.BlockEnd(text, i, dialect != "mysql")
			protected := nested || strings.HasPrefix(text[i:], "/*+") ||
				strings.HasPrefix(text[i:], "/*!") ||
				strings.HasPrefix(text[i:], "/*M!")
			out.Block(i, end, closed, "/*", "*/", true, protected)
			i = end
			continue
		}
		if dialect == "postgres" && text[i] == '$' {
			j := i + 1
			if j < len(text) && scan.Ident(text[j]) {
				for j < len(text) && scan.Word(text[j]) {
					j++
				}
			}
			if j < len(text) && text[j] == '$' {
				i = scan.Through(text, j+1, text[i:j+1])
				continue
			}
		}
		if dialect == "tsql" && text[i] == '[' {
			i = scan.Quoted(text, i, ']', false, true)
			continue
		}
		if text[i] == '\'' || text[i] == '"' || dialect == "mysql" && text[i] == '`' {
			escape := dialect == "mysql" ||
				dialect == "postgres" && text[i] == '\'' && i > 0 && (text[i-1] == 'E' || text[i-1] == 'e') &&
					(i < 2 || !scan.Word(text[i-2]))
			i = scan.Quoted(text, i, text[i], escape, true)
			continue
		}
		// Dollar tags are only special at token boundaries, not within identifiers.
		if scan.Ident(text[i]) {
			for i < len(text) && (scan.Word(text[i]) || text[i] == '$') {
				i++
			}
			continue
		}
		i++
	}
	return out.Finish()
}
