package languages

import (
	cf "github.com/tlmorgan24/config/comment-format/commentformat"
	scan "github.com/tlmorgan24/config/comment-format/scanning"

	"strconv"
	"strings"
)

func javaRegions(source []byte) []cf.Region {
	return scan.Code(
		source,
		scan.Options{
			LineComments:       true,
			DocumentationLines: true,
			Transform:          javaTranslate,
			Literal:            javaLiteral,
		},
	)
}
func javaLiteral(c *scan.Scanner, i int) int {
	if strings.HasPrefix(c.Text[i:], "\"\"\"") {
		return javaTripleJava(c.Text, i)
	}
	return i
}
func javaTripleJava(text string, i int) int {
	for i += 3; i < len(text); i++ {
		if text[i] == '\\' {
			i++
			continue
		}
		if strings.HasPrefix(text[i:], "\"\"\"") {
			return i + 3
		}
	}
	return len(text)
}

// Unicode escapes are translated before Java recognizes comments and literals. Protects affected
// physical lines; all output positions refer to original text.
func javaTranslate(text string) scan.Projection {
	if !strings.Contains(text, "\\") {
		return scan.Projection{Text: text}
	}
	var result strings.Builder
	var offsets []int
	unsafe := map[int]bool{}
	line, slashes := 0, 0
	for i := 0; i < len(text); {
		if text[i] == '\\' && slashes%2 == 0 && i+1 < len(text) && text[i+1] == 'u' {
			j := i + 1
			for j < len(text) && text[j] == 'u' {
				j++
			}
			if j+4 <= len(text) {
				if n, err := strconv.ParseUint(text[j:j+4], 16, 16); err == nil {
					decoded := string(rune(n))
					result.WriteString(decoded)
					for range len(decoded) {
						offsets = append(offsets, i)
					}
					unsafe[line] = true
					i = j + 4
					slashes = 0
					continue
				}
			}
		}

		result.WriteByte(text[i])
		offsets = append(offsets, i)
		if text[i] == '\n' {
			line++
		}
		if text[i] == '\\' {
			slashes++
		} else {
			slashes = 0
		}
		i++
	}
	offsets = append(offsets, len(text))
	return scan.Projection{Text: result.String(), Offsets: offsets, ProtectedLines: unsafe}
}
