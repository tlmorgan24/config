package languages

import (
	cf "github.com/tlmorgan24/config/comment-format/commentformat"
	scan "github.com/tlmorgan24/config/comment-format/scanning"

	"strings"
)

type perlHeredoc struct {
	end    string
	indent bool
}

// Perl recognizes comments outside strings, quote-like operators, regexes, heredocs, POD, and data
// sections. POD itself is documentation, not a block comment, and is never rewritten.
func perlRegions(input []byte) []cf.Region {
	text := string(input)
	out := scan.NewSource(text)
	expected := true
	var heredocs []perlHeredoc
	for i := 0; i < len(text); {
		if i == 0 || text[i-1] == '\n' {
			end := scan.LineEnd(text, i)
			line := text[i:end]
			declaration := strings.TrimLeft(line, " \t")
			if (strings.HasPrefix(declaration, "format ") || strings.HasPrefix(declaration, "format\t") || strings.HasPrefix(declaration, "format=")) &&
				strings.HasSuffix(strings.TrimSpace(line), "=") {
				i = end
				if i < len(text) && text[i] == '\r' {
					i++
				}
				if i < len(text) && text[i] == '\n' {
					i++
				}
				for i < len(text) {
					end = scan.LineEnd(text, i)
					line = text[i:end]
					i = end
					if i < len(text) && text[i] == '\r' {
						i++
					}
					if i < len(text) && text[i] == '\n' {
						i++
					}
					if line == "." {
						break
					}
				}
				continue
			}
			if perlDataMarker(line) {
				break
			}
			if strings.HasPrefix(line, "=") && len(line) > 1 && scan.Ident(line[1]) {
				for i < len(text) {
					end = scan.LineEnd(text, i)
					line = text[i:end]
					i = end
					if i < len(text) && text[i] == '\r' {
						i++
					}
					if i < len(text) && text[i] == '\n' {
						i++
					}
					if line == "=cut" || strings.HasPrefix(line, "=cut ") ||
						strings.HasPrefix(line, "=cut\t") {
						break
					}
				}
				continue
			}
		}
		if text[i] == '\n' && len(heredocs) > 0 {
			i++
			for _, h := range heredocs {
				for i < len(text) {
					end := scan.LineEnd(text, i)
					line := text[i:end]
					if h.indent {
						line = strings.TrimLeft(line, " \t")
					}
					i = end
					if i < len(text) && text[i] == '\r' {
						i++
					}
					if i < len(text) && text[i] == '\n' {
						i++
					}
					if line == h.end {
						break
					}
				}
			}
			heredocs = nil
			continue
		}
		if scan.Space(text[i]) {
			i++
			continue
		}
		if text[i] == '#' {
			end := scan.LineEnd(text, i)
			out.Line(i, end, "#", false)
			i = end
			continue
		}
		if strings.HasPrefix(text[i:], "<<") && expected {
			j := i + 2
			indented := false
			if j < len(text) && text[j] == '~' {
				indented = true
				j++
			}
			for j < len(text) && (text[j] == ' ' || text[j] == '\t') {
				j++
			}
			start := j
			label := ""
			if j < len(text) && (text[j] == '\'' || text[j] == '"' || text[j] == '`') {
				end := scan.Quoted(text, j, text[j], true, false)
				if end <= len(text) && end > j+1 && text[end-1] == text[j] {
					label = text[j+1 : end-1]
					j = end
				}
			} else {
				if j < len(text) && text[j] == '\\' {
					j++
					start = j
				}
				for j < len(text) && scan.Word(text[j]) {
					j++
				}
				label = text[start:j]
			}
			if label != "" {
				heredocs = append(heredocs, perlHeredoc{label, indented})
				i = j
				expected = false
				continue
			}
		}
		if text[i] == '\'' || text[i] == '"' || text[i] == '`' {
			i = scan.Quoted(text, i, text[i], true, false)
			expected = false
			continue
		}
		if text[i] == '$' || text[i] == '@' || text[i] == '%' {
			i++
			if i < len(text) && text[i] == '#' {
				i++
			}
			// Dereferences such as `@$q` and `$$s` still end in a variable name.
			for i < len(text) && text[i] == '$' {
				i++
			}
			if i < len(text) && !scan.Word(text[i]) && text[i] != '{' && text[i] != ':' {
				i++
			} else {
				for i < len(text) && (scan.Word(text[i]) || text[i] == ':') {
					i++
				}
			}
			expected = false
			continue
		}
		if scan.Ident(text[i]) {
			start := i
			for i < len(text) && scan.Word(text[i]) {
				i++
			}
			token := text[start:i]
			switch token {
			case "q", "qq", "qw", "qx", "qr", "m", "s", "tr", "y":
				j := i
				for j < len(text) && (text[j] == ' ' || text[j] == '\t') {
					j++
				}
				// A bare hash after whitespace is a comment, not a quote delimiter.
				if j < len(text) && !scan.Word(text[j]) && !scan.Space(text[j]) &&
					!(j > i && text[j] == '#') &&
					!strings.HasPrefix(text[j:], "=>") {
					end, paired := perlDelimited(text, j, token != "q" && token != "qw")
					if token == "s" || token == "tr" || token == "y" {
						if paired {
							for end < len(text) && scan.Space(text[end]) {
								end++
							}
							if end < len(text) {
								end, _ = perlDelimited(text, end, true)
							}
						} else {
							end = perlReplacement(text, end, text[j])
						}
					}
					i = end
					for i < len(text) && scan.Ident(text[i]) {
						i++
					}
					expected = false
					continue
				}
			}
			// Barewords can be user-defined list operators. Prefer treating the following slash or
			// perlHeredoc as a term when Perl's grammar is ambiguous.
			expected = true
			continue
		}
		if strings.HasPrefix(text[i:], "//") && !expected {
			i += 2
			expected = true
			continue
		}
		if text[i] == '/' && expected {
			i, _ = perlDelimited(text, i, true)
			for i < len(text) && scan.Ident(text[i]) {
				i++
			}
			expected = false
			continue
		}
		if text[i] == '\\' {
			// A reference operator leaves the following variable as one lexical token. Skipping its
			// sigil would misread names such as `$s` as quote operators.
			if i+1 < len(text) && strings.ContainsRune("$@%", rune(text[i+1])) {
				i++
				expected = true
				continue
			}
			i = min(i+2, len(text))
			expected = false
			continue
		}
		switch text[i] {
		case ')', ']', '}':
			expected = false
		case '(',
			'[',
			'{',
			'=',
			'~',
			'!',
			',',
			';',
			':',
			'?',
			'+',
			'-',
			'*',
			'/',
			'|',
			'&',
			'<',
			'>':
			expected = true
		default:
			if text[i] >= '0' && text[i] <= '9' {
				expected = false
			}
		}
		i++
	}
	return out.Finish()
}

func perlDelimited(text string, i int, regex bool) (int, bool) {
	open := text[i]
	close := open
	switch open {
	case '(':
		close = ')'
	case '[':
		close = ']'
	case '{':
		close = '}'
	case '<':
		close = '>'
	}
	paired := close != open
	depth := 1
	class := false
	for i++; i < len(text); i++ {
		if text[i] == '\\' {
			i++
			continue
		}
		if regex && open != '[' && text[i] == '[' {
			class = true
			continue
		}
		if class {
			if text[i] == ']' {
				class = false
			}
			continue
		}
		if paired && text[i] == open {
			depth++
		}
		if text[i] == close {
			depth--
			if depth == 0 {
				return i + 1, paired
			}
		}
	}
	return len(text), paired
}
func perlReplacement(text string, i int, close byte) int {
	for ; i < len(text); i++ {
		if text[i] == '\\' {
			i++
			continue
		}
		if text[i] == close {
			return i + 1
		}
	}
	return len(text)
}

func perlDataMarker(line string) bool {
	for _, marker := range []string{"__DATA__", "__END__"} {
		if strings.HasPrefix(line, marker) &&
			(len(line) == len(marker) || !scan.Word(line[len(marker)])) {
			return true
		}
	}
	return false
}
