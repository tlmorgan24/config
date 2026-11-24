package languages

import (
	"strings"

	"github.com/tlmorgan24/config/comment-format/commentformat"
)

func javascriptRegions(source []byte) []commentformat.Region {
	return javascriptScanRegions(source, false)
}

// javascriptRegionsJSX also excludes literal JSX text and attribute values. JSX comment containers
// are expressions, so their comments still reach the shared engine.
func javascriptRegionsJSX(source []byte) []commentformat.Region {
	return javascriptScanRegions(source, true)
}

func javascriptScanRegions(source []byte, jsx bool) []commentformat.Region {
	comments, blocks := javascriptScan(source, jsx)
	return commentformat.MergeRegions(
		commentformat.LineRegions(comments, commentformat.Style{Prefix: "//"}),
		blocks,
	)
}

type javascriptExpression struct {
	braces               int
	resume               byte // backtick, JSX tag ('t'), or JSX text ('x')
	closing, selfClosing bool
}

func javascriptJsxStart(line string, column int) bool {
	if column+1 == len(line) {
		return false
	}
	if line[column+1] == '>' {
		return true
	}
	if !javascriptIdentifierStart(line[column+1]) {
		return false
	}
	i := column + 2
	for i < len(line) && (javascriptIdentifierStart(line[i]) || line[i] >= '0' && line[i] <= '9' || strings.ContainsRune(".-:", rune(line[i]))) {
		i++
	}
	// TSX generic arrow functions use a trailing comma or an extends clause.
	tail := strings.TrimLeft(line[i:], " \t")
	return !strings.HasPrefix(tail, ",") && !strings.HasPrefix(tail, "extends ")
}

func javascriptIdentifierStart(char byte) bool {
	return char == '_' || char == '$' || char >= 'a' && char <= 'z' || char >= 'A' && char <= 'Z' ||
		char >= 0x80
}

func javascriptBlockRegion(
	lines []string,
	first, last, start, end int,
	closed, jsx bool,
) commentformat.Region {
	firstLine := strings.TrimSuffix(strings.TrimSuffix(lines[first], "\n"), "\r")
	lastLine := strings.TrimSuffix(strings.TrimSuffix(lines[last], "\n"), "\r")
	container := jsx && strings.TrimSpace(firstLine[:start]) == "{" &&
		(!closed || strings.TrimSpace(lastLine[end:]) == "}")
	return commentformat.BlockRegion(lines, first, last, start, end, closed, container)
}

func javascriptScan(source []byte, jsx bool) ([]commentformat.Comment, []commentformat.Region) {
	lines := strings.SplitAfter(string(source), "\n")
	var comments []commentformat.Comment
	var blocks []commentformat.Region
	var quote byte
	blockComment := false
	blockLine, blockColumn := 0, 0
	escaped := false
	regexAllowed, regex, characterClass := true, false, false
	var expressions []javascriptExpression
	jsxText, jsxTag, jsxClosing, jsxSelfClosing := false, false, false, false
	jsxDepth := 0
	var jsxRoots []int
	var jsxQuote byte

	for lineNumber, rawLine := range lines {
		line := strings.TrimSuffix(strings.TrimSuffix(rawLine, "\n"), "\r")
		for column := 0; column < len(line); column++ {
			if blockComment {
				if column+1 < len(line) && line[column:column+2] == "*/" {
					blockComment = false
					blocks = append(
						blocks,
						javascriptBlockRegion(
							lines,
							blockLine,
							lineNumber,
							blockColumn,
							column+2,
							true,
							jsx,
						),
					)
					column++
				}
				continue
			}
			char := line[column]
			if jsxText {
				if char == '<' {
					jsxText, jsxTag, jsxSelfClosing = false, true, false
					jsxClosing = column+1 < len(line) && line[column+1] == '/'
				} else if char == '{' {
					expressions = append(expressions, javascriptExpression{braces: 1, resume: 'x'})
					jsxText, regexAllowed = false, true
				}
				continue
			}
			if jsxTag {
				if jsxQuote != 0 {
					if char == jsxQuote {
						jsxQuote = 0
					}
					continue
				}
				if char == '\'' || char == '"' {
					jsxQuote = char
					continue
				}
				if char == '{' {
					expressions = append(
						expressions,
						javascriptExpression{
							braces:      1,
							resume:      't',
							closing:     jsxClosing,
							selfClosing: jsxSelfClosing,
						},
					)
					jsxTag, regexAllowed = false, true
					continue
				}
				if char == '>' {
					if jsxClosing {
						jsxDepth--
					} else if !jsxSelfClosing {
						jsxDepth++
					}
					jsxTag, jsxText, regexAllowed = false, jsxDepth > 0, false
					if len(jsxRoots) > 0 && jsxDepth == jsxRoots[len(jsxRoots)-1] {
						jsxRoots = jsxRoots[:len(jsxRoots)-1]
						jsxText = false
					}
				} else if char != ' ' && char != '\t' {
					jsxSelfClosing = char == '/'
				}
				continue
			}
			if regex {
				if escaped {
					escaped = false
				} else if char == '\\' {
					escaped = true
				} else if char == '[' {
					characterClass = true
				} else if char == ']' {
					characterClass = false
				} else if char == '/' && !characterClass {
					regex = false
					regexAllowed = false
				}
				continue
			}
			if quote != 0 {
				if escaped {
					escaped = false
				} else if char == '\\' {
					escaped = true
				} else if char == quote {
					quote = 0
					regexAllowed = false
				} else if quote == '`' && char == '$' && column+1 < len(line) && line[column+1] == '{' {
					expressions = append(expressions, javascriptExpression{braces: 1, resume: '`'})
					quote = 0
					regexAllowed = true
					column++
				}
				continue
			}
			if jsx && char == '<' && regexAllowed && javascriptJsxStart(line, column) {
				jsxRoots = append(jsxRoots, jsxDepth)
				jsxTag, jsxClosing, jsxSelfClosing = true, false, false
				continue
			}
			if column+1 < len(line) && line[column:column+2] == "/*" {
				blockComment = true
				blockLine, blockColumn = lineNumber, column
				column++
				continue
			}
			if char == '"' || char == '\'' || char == '`' {
				quote = char
				continue
			}
			if column+1 >= len(line) || line[column:column+2] != "//" {
				if char == '/' && regexAllowed {
					regex = true
					characterClass = false
					escaped = false
					continue
				}
				if len(expressions) > 0 {
					last := len(expressions) - 1
					if char == '{' {
						expressions[last].braces++
					}
					if char == '}' {
						expressions[last].braces--
						if expressions[last].braces == 0 {
							switch expressions[last].resume {
							case '`':
								quote = '`'
							case 't':
								jsxTag = true
								jsxClosing, jsxSelfClosing = expressions[last].closing, expressions[last].selfClosing
							case 'x':
								jsxText = true
							}
							expressions = expressions[:last]
							continue
						}
					}
				}
				if char == ' ' || char == '\t' || char == '\r' {
					continue
				}
				if javascriptIdentifierStart(char) {
					start := column
					for column+1 < len(line) {
						next := line[column+1]
						if !(javascriptIdentifierStart(next) || next >= '0' && next <= '9') {
							break
						}
						column++
					}
					switch line[start : column+1] {
					case "return",
						"throw",
						"case",
						"delete",
						"typeof",
						"void",
						"new",
						"in",
						"of",
						"yield",
						"await":
						regexAllowed = true
					default:
						regexAllowed = false
					}
				} else if (char == '+' || char == '-') && column+1 < len(line) && line[column+1] == char {
					// Prefix/postfix increment does not change javascriptExpression context.
					column++
				} else {
					regexAllowed = !(char == ')' || char == ']' || char == '}' || char >= '0' && char <= '9' || char == '.')
				}
				continue
			}
			comments = append(comments, commentformat.Comment{
				Line: lineNumber, Column: column, Content: line[column+2:],
				Standalone: strings.TrimSpace(line[:column]) == "", LineContents: line,
			})
			break
		}
		// A regular javascriptExpression cannot cross a physical newline.
		regex, characterClass = false, false
		if quote == 0 {
			escaped = false
		}
	}

	if blockComment {
		last := len(lines) - 1
		line := strings.TrimSuffix(strings.TrimSuffix(lines[last], "\n"), "\r")
		blocks = append(
			blocks,
			javascriptBlockRegion(lines, blockLine, last, blockColumn, len(line), false, jsx),
		)
	}
	return comments, blocks
}
