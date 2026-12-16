package languages

import (
	"strings"

	cf "github.com/tlmorgan24/config/comment-format/commentformat"
	scan "github.com/tlmorgan24/config/comment-format/scanning"
)

// Scan presentation syntax rather than requiring a complete YAML document: live
// editing commonly leaves collections and quoted scalars temporarily unfinished.
func yamlRegions(source []byte) []cf.Region {
	text := string(source)
	out := scan.NewSource(text)
	flow, blockBase, blockIndent, plainBase := 0, -1, -1, -1
	plain := false
	var quote byte
	for offset := 0; offset < len(text); {
		end := scan.LineEnd(text, offset)
		line := text[offset:end]
		indent := len(line) - len(strings.TrimLeft(line, " "))
		blank := strings.TrimSpace(line) == ""
		if blockBase >= 0 {
			if blank {
				goto nextLine
			}
			if blockIndent < 0 && indent > blockBase {
				blockIndent = indent
			}
			if blockIndent >= 0 && indent >= blockIndent {
				goto nextLine
			}
			blockBase, blockIndent = -1, -1
		}
		if quote == 0 && flow == 0 && !blank && indent <= plainBase {
			plain = false
		}
		if quote == 0 && indent == 0 && (strings.HasPrefix(line, "%") ||
			yamlDocumentMarker(line)) {
			plain, flow = false, 0
			// Directives are executable configuration; retain the whole line.
			if strings.HasPrefix(line, "%") {
				goto nextLine
			}
		}
		for j := 0; j < len(line); {
			if j == 0 && quote == 0 && yamlDocumentMarker(line) {
				j = 3
				continue
			}
			c := line[j]
			if quote != 0 {
				if quote == '"' && c == '\\' {
					j += 2
					continue
				}
				if c == quote {
					if quote == '\'' && j+1 < len(line) && line[j+1] == '\'' {
						j += 2
						continue
					}
					quote = 0
				}
				j++
				continue
			}
			if c == '#' && (j == 0 || scan.Space(line[j-1])) {
				out.Line(offset+j, end, "#", false)
				plain = false
				break
			}
			if scan.Space(c) {
				j++
				continue
			}
			if flow > 0 && strings.ContainsRune(",[]{}", rune(c)) {
				plain = false
				if c == '[' || c == '{' {
					flow++
				}
				if c == ']' || c == '}' {
					flow--
				}
				j++
				continue
			}
			separated := j+1 == len(line) || scan.Space(line[j+1]) ||
				(flow > 0 && strings.ContainsRune(",[]{}", rune(line[j+1])))
			if c == ':' && (separated || flow > 0 && !plain) || !plain && (c == '-' || c == '?') && separated {
				plain = false
				j++
				continue
			}
			if !plain {
				switch c {
				case '\'', '"':
					quote = c
					j++
					continue
				case '[', '{':
					flow++
					j++
					continue
				case '&', '*', '!':
					// Properties and aliases are tokens, not scalar text. Verbatim
					// tags can contain punctuation, including hash characters.
					if c == '!' && j+1 < len(line) && line[j+1] == '<' {
						j = scan.Through(line, j+2, ">")
					} else {
						for j < len(line) && !scan.Space(line[j]) && !strings.ContainsRune(",[]{}", rune(line[j])) {
							j++
						}
					}
					continue
				case '|', '>':
					if flow == 0 {
						if digit, ok := yamlBlockHeader(line[j+1:]); ok {
							blockBase = yamlNodeIndent(line, indent, j)
							blockIndent = -1
							if digit > 0 {
								blockIndent = blockBase + digit
							}
							j++
							continue
						}
					}
				}
				plain, plainBase = true, yamlNodeIndent(line, indent, j)
				// A root plain scalar may continue at the same indentation.
				// Mapping and sequence values must continue deeper than their parent.
				if j == indent {
					plainBase--
				}
			}
			j++
		}
	nextLine:
		offset = end
		if offset < len(text) && text[offset] == '\r' {
			offset++
		}
		if offset < len(text) && text[offset] == '\n' {
			offset++
		}
	}
	return out.Finish()
}

func yamlDocumentMarker(line string) bool {
	return len(line) >= 3 && (line[:3] == "---" || line[:3] == "...") &&
		(len(line) == 3 || scan.Space(line[3]))
}

func yamlBlockHeader(rest string) (int, bool) {
	digit, chomp := 0, false
	i := 0
	for ; i < len(rest) && !scan.Space(rest[i]); i++ {
		switch c := rest[i]; {
		case c >= '1' && c <= '9' && digit == 0:
			digit = int(c - '0')
		case (c == '+' || c == '-') && !chomp:
			chomp = true
		default:
			return 0, false
		}
	}
	tail := strings.TrimSpace(rest[i:])
	return digit, tail == "" || strings.HasPrefix(tail, "#")
}

// Compact sequences can contain mappings or further sequences on the same line.
// Their child indentation is the column after each sequence indicator.
func yamlNodeIndent(line string, indent, target int) int {
	base := indent
	for k := indent; k+1 < target && line[k] == '-' && scan.Space(line[k+1]); {
		k += 2
		for k < target && scan.Space(line[k]) {
			k++
		}
		if k < target {
			base = k
		}
	}
	return base
}
