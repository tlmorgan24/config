package languages

import (
	cf "github.com/tlmorgan24/config/comment-format/commentformat"
	scan "github.com/tlmorgan24/config/comment-format/scanning"

	"unicode/utf8"
)

func rustRegions(source []byte) []cf.Region {
	return scan.Code(
		source,
		scan.Options{
			LineComments:       true,
			DocumentationLines: true,
			InnerDocumentation: true,
			NestedBlocks:       true,
			Shebang:            true,
			Literal:            rustLiteral,
		},
	)
}
func rustLiteral(c *scan.Scanner, i int) int {
	text := c.Text
	j := i
	if text[j] == 'b' || text[j] == 'c' {
		j++
	}
	if j < len(text) && text[j] == 'r' {
		k := j + 1
		for k < len(text) && text[k] == '#' {
			k++
		}
		if k < len(text) && text[k] == '"' {
			return scan.Through(text, k+1, "\""+text[j+1:k])
		}
	}
	if text[i] == '\'' {
		if end := rustChar(text, i); end > i {
			return end
		}
		return i + 1
	}
	return i
}
func rustChar(text string, i int) int {
	j := i + 1
	if j >= len(text) {
		return i
	}
	if text[j] == '\\' {
		j++
		if j >= len(text) {
			return i
		}
		if text[j] == 'u' && j+1 < len(text) && text[j+1] == '{' {
			j = scan.Through(text, j+2, "}")
		} else if text[j] == 'x' {
			j += 3
		} else {
			j++
		}
	} else {
		_, n := utf8.DecodeRuneInString(text[j:])
		j += n
	}
	if j < len(text) && text[j] == '\'' {
		return j + 1
	}
	return i // Lifetime or label
}
