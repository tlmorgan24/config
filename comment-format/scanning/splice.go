package scanning

import "strings"

// Splice removes escaped line endings before lexing, preserving original byte positions and
// protecting affected physical lines. A language may supply raw literal and numeric separator rules
// to suspend splicing within raw literals.
func Splice(
	text string,
	rawLiteral func(text string, i int, emitted string) int,
	separator func(string) bool,
) Projection {
	if !strings.Contains(text, "\\") {
		return Projection{Text: text}
	}
	var result strings.Builder
	var offsets []int
	unsafe := map[int]bool{}
	line := 0
	var state byte
	escaped := false
	for i := 0; i < len(text); {
		if text[i] == '\\' && i+1 < len(text) {
			n := 0
			if text[i+1] == '\n' {
				n = 2
			} else if text[i+1] == '\r' {
				n = 2
				if i+2 < len(text) && text[i+2] == '\n' {
					n++
				}
			}
			if n > 0 {
				unsafe[line] = true
				line++
				unsafe[line] = true
				i += n
				continue
			}
		}
		if rawLiteral != nil {
			emitted := result.String()
			var prev byte
			if len(emitted) > 0 {
				prev = emitted[len(emitted)-1]
			}
			if state == 0 {
				if end := rawLiteral(text, i, emitted); end > i {
					for k := i; k < end; k++ {
						result.WriteByte(text[k])
						offsets = append(offsets, k)
						if text[k] == '\n' {
							line++
						}
					}
					i = end
					continue
				}
			}
			switch state {
			case 'l':
				if text[i] == '\n' {
					state = 0
				}
			case 'b':
				if prev == '*' && text[i] == '/' {
					state = 0
				}
			case '\'', '"':
				if escaped {
					escaped = false
				} else if text[i] == '\\' {
					escaped = true
				} else if text[i] == state {
					state = 0
				}
			default:
				if prev == '/' && text[i] == '/' {
					state = 'l'
				} else if prev == '/' && text[i] == '*' {
					state = 'b'
				} else if text[i] == '"' || text[i] == '\'' && (separator == nil || !separator(emitted)) {
					state = text[i]
				}
			}
		}
		result.WriteByte(text[i])
		offsets = append(offsets, i)
		if text[i] == '\n' {
			line++
		}
		i++
	}
	offsets = append(offsets, len(text))
	return Projection{Text: result.String(), Offsets: offsets, ProtectedLines: unsafe}
}
