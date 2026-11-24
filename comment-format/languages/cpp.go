package languages

import (
	cf "github.com/tlmorgan24/config/comment-format/commentformat"
	scan "github.com/tlmorgan24/config/comment-format/scanning"

	"strings"
)

func cppRegions(source []byte) []cf.Region {
	return scan.Code(
		source,
		scan.Options{
			LineComments:       true,
			DocumentationLines: true,
			InnerDocumentation: true,
			Preprocessor:       true,
			DigitSeparators:    true,
			Literal:            cppLiteral,
			Transform:          func(text string) scan.Projection { return scan.Splice(text, cppRawAfterPrefix, cppDigitSeparator) },
		},
	)
}
func cppLiteral(c *scan.Scanner, i int) int {
	for _, prefix := range []string{"R\"", "u8R\"", "uR\"", "UR\"", "LR\""} {
		if strings.HasPrefix(c.Text[i:], prefix) {
			quote := i + len(prefix) - 1
			end := cppRawQuote(c.Text, quote)
			if end > quote {
				return end
			}
			break
		}
	}
	return i
}
func cppRawAfterPrefix(text string, i int, emitted string) int {
	if text[i] == '"' && len(emitted) > 0 && emitted[len(emitted)-1] == 'R' {
		return cppRawQuote(text, i)
	}
	return i
}
func cppRawQuote(text string, i int) int {
	j := i + 1
	for j < len(text) && j-i <= 17 && text[j] != '(' && !scan.Space(text[j]) && text[j] != ')' && text[j] != '\\' {
		j++
	}
	if j < len(text) && text[j] == '(' {
		return scan.Through(text, j+1, ")"+text[i+1:j]+"\"")
	}
	return i
}
func cppDigitSeparator(before string) bool {
	i := len(before) - 1
	for i >= 0 && (scan.Word(before[i]) || before[i] == '\'' || before[i] == '.') {
		i--
	}
	return i+1 < len(before) && before[i+1] >= '0' && before[i+1] <= '9'
}
