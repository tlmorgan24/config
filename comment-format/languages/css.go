package languages

import (
	cf "github.com/tlmorgan24/config/comment-format/commentformat"
	scan "github.com/tlmorgan24/config/comment-format/scanning"

	"strings"
)

func cssRegions(source []byte) []cf.Region {
	return scan.Code(source, scan.Options{Literal: cssLiteral})
}
func cssLiteral(c *scan.Scanner, i int) int {
	text := c.Text
	if i+4 <= len(text) && strings.EqualFold(text[i:i+4], "url(") {
		i += 4
		for i < len(text) && text[i] != ')' {
			if text[i] == '\'' || text[i] == '"' {
				i = scan.Quoted(text, i, text[i], true, false)
			} else if text[i] == '\\' {
				i = min(i+2, len(text))
			} else {
				i++
			}
		}
		if i < len(text) {
			i++
		}
		return i
	}
	if text[i] == '\\' {
		return min(i+2, len(text))
	}
	return i
}
