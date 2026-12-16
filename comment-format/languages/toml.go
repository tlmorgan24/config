package languages

import (
	"strings"

	cf "github.com/tlmorgan24/config/comment-format/commentformat"
	scan "github.com/tlmorgan24/config/comment-format/scanning"
)

// TOML literal strings do not interpret backslashes. Multiline strings can end
// with four or five quotes, including one or two literal quotes before the end.
func tomlRegions(source []byte) []cf.Region {
	text := string(source)
	out := scan.NewSource(text)
	for i := 0; i < len(text); {
		switch text[i] {
		case '#':
			end := scan.LineEnd(text, i)
			out.Line(i, end, "#", false)
			i = end
		case '\'', '"':
			quote := text[i]
			if !strings.HasPrefix(text[i:], strings.Repeat(string(quote), 3)) {
				i = scan.Quoted(text, i, quote, quote == '"', false)
				continue
			}
			i += 3
			for i < len(text) {
				if quote == '"' && text[i] == '\\' {
					i++
					if i < len(text) {
						i++
					}
					continue
				}
				if text[i] == quote {
					start := i
					for i < len(text) && text[i] == quote {
						i++
					}
					if i-start >= 3 {
						break
					}
				} else {
					i++
				}
			}
		default:
			i++
		}
	}
	return out.Finish()
}
