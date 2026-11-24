package languages

import (
	"strings"

	"github.com/tlmorgan24/config/comment-format/commentformat"
)

func pythonRegions(source []byte) []commentformat.Region {
	return commentformat.LineRegions(pythonComments(source), commentformat.Style{Prefix: "#"})
}

// pythonComments scans source without requiring syntactically complete code.
func pythonComments(source []byte) []commentformat.Comment {
	lines := strings.SplitAfter(string(source), "\n")
	var comments []commentformat.Comment
	var quote byte
	triple := false
	escaped := false

	for lineNumber, rawLine := range lines {
		line := strings.TrimSuffix(strings.TrimSuffix(rawLine, "\n"), "\r")
		for column := 0; column < len(line); column++ {
			char := line[column]
			if escaped {
				escaped = false
				continue
			}
			if quote != 0 {
				if char == '\\' {
					escaped = true
				} else if triple && column+2 < len(line) && line[column:column+3] == strings.Repeat(string(quote), 3) {
					quote = 0
					triple = false
					column += 2
				} else if !triple && char == quote {
					quote = 0
				}
				continue
			}
			if char == '\'' || char == '"' {
				quote = char
				triple = column+2 < len(line) &&
					line[column:column+3] == strings.Repeat(string(char), 3)
				if triple {
					column += 2
				}
				continue
			}
			if char != '#' {
				continue
			}
			comments = append(comments, commentformat.Comment{
				Line: lineNumber, Column: column, Content: line[column+1:],
				Standalone: strings.TrimSpace(line[:column]) == "", LineContents: line,
			})
			break
		}
	}

	return comments
}
