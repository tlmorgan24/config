package languages

import (
	cf "github.com/tlmorgan24/config/comment-format/commentformat"
	scan "github.com/tlmorgan24/config/comment-format/scanning"

	"strings"
)

func kotlinRegions(source []byte) []cf.Region {
	return scan.Code(
		source,
		scan.Options{LineComments: true, NestedBlocks: true, Shebang: true, Literal: kotlinLiteral},
	)
}
func kotlinLiteral(c *scan.Scanner, i int) int {
	if c.Text[i] == '`' {
		return scan.Through(c.Text, i+1, "`")
	}
	if c.Text[i] == '"' {
		return kotlinQuotedString(c, i, strings.HasPrefix(c.Text[i:], "\"\"\""))
	}
	return i
}
func kotlinQuotedString(c *scan.Scanner, i int, triple bool) int {
	text := c.Text
	quote := "\""
	if triple {
		quote = "\"\"\""
	}
	for i += len(quote); i < len(text); {
		if strings.HasPrefix(text[i:], quote) {
			return i + len(quote)
		}
		if !triple && text[i] == '\\' {
			i = min(i+2, len(text))
			continue
		}
		if strings.HasPrefix(text[i:], "${") {
			i = c.Scan(i+2, true)
			continue
		}
		i++
	}
	return i
}
