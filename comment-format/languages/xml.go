package languages

import (
	"strings"

	cf "github.com/tlmorgan24/config/comment-format/commentformat"
	scan "github.com/tlmorgan24/config/comment-format/scanning"
)

func xmlRegions(source []byte) []cf.Region {
	text := string(source)
	out := scan.NewSource(text)
	comment := func(i int) int {
		end := scan.Through(text, i+4, "-->")
		closed := end-i >= len("<!---->") && strings.HasSuffix(text[i:end], "-->")
		out.Block(i, end, closed, "<!--", "-->", false, false)
		return end
	}
	for i := 0; i < len(text); {
		switch {
		case strings.HasPrefix(text[i:], "<!--"):
			i = comment(i)
		case strings.HasPrefix(text[i:], "<![CDATA["):
			i = scan.Through(text, i+9, "]]>")
		case strings.HasPrefix(text[i:], "<?"):
			i = scan.Through(text, i+2, "?>")
		case text[i] == '<':
			// Internal DTD subsets can contain comments and quoted entity values.
			// Track brackets so an inner declaration cannot end the outer subset.
			depth := 0
			i++
		markup:
			for i < len(text) {
				switch {
				case strings.HasPrefix(text[i:], "<!--"):
					i = comment(i)
				case strings.HasPrefix(text[i:], "<?"):
					i = scan.Through(text, i+2, "?>")
				case text[i] == '\'' || text[i] == '"':
					i = scan.Quoted(text, i, text[i], false, false)
				case text[i] == '[':
					depth++
					i++
				case text[i] == ']' && depth > 0:
					depth--
					i++
				case text[i] == '>' && depth == 0:
					i++
					break markup
				default:
					i++
				}
			}
		default:
			i++
		}
	}
	return out.Finish()
}
