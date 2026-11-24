package languages

import (
	cf "github.com/tlmorgan24/config/comment-format/commentformat"
	scan "github.com/tlmorgan24/config/comment-format/scanning"

	"strings"
)

func csharpRegions(source []byte) []cf.Region {
	return scan.Code(
		source,
		scan.Options{
			LineComments:       true,
			DocumentationLines: true,
			Preprocessor:       true,
			Literal:            csharpLiteral,
		},
	)
}
func csharpLiteral(c *scan.Scanner, i int) int {
	text := c.Text
	j := i
	dollars := 0
	verbatim := false
	if text[j] == '@' {
		verbatim = true
		j++
	}
	for j < len(text) && text[j] == '$' {
		dollars++
		j++
	}
	if !verbatim && j < len(text) && text[j] == '@' {
		verbatim = true
		j++
	}
	if j < len(text) && text[j] == '"' {
		n := 0
		for j+n < len(text) && text[j+n] == '"' {
			n++
		}
		if n >= 3 && !verbatim {
			return csharpRawString(c, j, n, dollars)
		}
		return csharpQuotedString(c, j, verbatim, dollars > 0)
	}
	return i
}
func csharpQuotedString(c *scan.Scanner, i int, verbatim, interpolated bool) int {
	text := c.Text
	for i++; i < len(text); {
		if text[i] == '"' {
			if verbatim && i+1 < len(text) && text[i+1] == '"' {
				i += 2
				continue
			}
			return i + 1
		}
		if !verbatim && text[i] == '\\' {
			i = min(i+2, len(text))
			continue
		}
		if interpolated && text[i] == '{' {
			if i+1 < len(text) && text[i+1] == '{' {
				i += 2
				continue
			}
			i = c.Scan(i+1, true)
			continue
		}
		i++
	}
	return i
}
func csharpRawString(c *scan.Scanner, i, quotes, dollars int) int {
	text := c.Text
	close := strings.Repeat("\"", quotes)
	for i += quotes; i < len(text); {
		if strings.HasPrefix(text[i:], close) {
			return i + quotes
		}
		if dollars > 0 && text[i] == '{' {
			j := i
			for j < len(text) && text[j] == '{' {
				j++
			}
			if j-i >= dollars {
				i = c.Scan(j, true)
				for n := 1; n < dollars && i < len(text) && text[i] == '}'; n++ {
					i++
				}
				continue
			}
			i = j
			continue
		}
		i++
	}
	return i
}
