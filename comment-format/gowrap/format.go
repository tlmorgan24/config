package gowrap

import (
	"bytes"
	"go/scanner"
	"go/token"
	"strings"

	"github.com/tlmorgan24/config/comment-format/commentformat"
)

func cgoFollows(source []byte) bool {
	fset := token.NewFileSet()
	var lexer scanner.Scanner
	lexer.Init(fset.AddFile("", -1, len(source)), source, nil, 0)
	_, kind, _ := lexer.Scan()
	if kind != token.IMPORT {
		return false
	}
	_, kind, text := lexer.Scan()
	if kind == token.LPAREN {
		_, kind, text = lexer.Scan()
	}
	return kind == token.STRING && (text == `"C"` || text == "`C`")
}

func Format(source []byte, options commentformat.Options) []byte {
	return commentformat.FormatRegions(source, Regions(source), options)
}

// Comments scans source without requiring syntactically complete code.
func Comments(source []byte) []commentformat.Comment {
	comments, _ := scan(source)
	return comments
}

func Regions(source []byte) []commentformat.Region {
	comments, blocks := scan(source)
	return commentformat.MergeRegions(commentformat.LineRegions(comments, commentformat.Style{Prefix: "//"}), blocks)
}

func scan(source []byte) ([]commentformat.Comment, []commentformat.Region) {
	lines := strings.SplitAfter(string(source), "\n")
	fileSet := token.NewFileSet()
	file := fileSet.AddFile("", -1, len(source))
	var sourceScanner scanner.Scanner
	sourceScanner.Init(file, source, nil, scanner.ScanComments)

	var comments []commentformat.Comment
	var blocks []commentformat.Region
	pendingComments, pendingBlocks := 0, 0
	for {
		position, kind, text := sourceScanner.Scan()
		if kind == token.EOF {
			break
		}
		if kind != token.COMMENT {
			if kind == token.IMPORT && cgoFollows(source[file.Offset(position):]) {
				comments = comments[:pendingComments]
				for i := pendingBlocks; i < len(blocks); i++ {
					if blocks[i].Body != nil {
						blocks[i].Body.Verbatim = true
					}
				}
			}
			if kind != token.SEMICOLON {
				pendingComments, pendingBlocks = len(comments), len(blocks)
			}
			continue
		}
		current := fileSet.PositionFor(position, false)
		if kind == token.COMMENT && strings.HasPrefix(text, "/*") {
			start := file.Offset(position)
			finish := len(source)
			closed := false
			if n := bytes.Index(source[start+2:], []byte("*/")); n >= 0 {
				finish = start + 2 + n + 2
				closed = true
			}
			// An unterminated comment may end before scanner has recorded the
			// final newline in token.File's line table. Measure its raw span.
			span := source[start:finish]
			lastLine := current.Line - 1 + bytes.Count(span, []byte{'\n'})
			endColumn := current.Column - 1 + len(span)
			if newline := bytes.LastIndexByte(span, '\n'); newline >= 0 {
				endColumn = len(span) - newline - 1
			}
			r := commentformat.BlockRegion(lines, current.Line-1, lastLine, current.Column-1, endColumn, closed, false)
			// Go line directives are compiler input, not prose.
			if r.Body != nil && strings.HasPrefix(text, "/*line ") {
				r.Body.Verbatim = true
			}
			blocks = append(blocks, r)
			continue
		}
		if kind != token.COMMENT || !strings.HasPrefix(text, "//") {
			continue
		}
		if current.Line < 1 || current.Line > len(lines) || isDirective(text) {
			continue
		}

		line := strings.TrimSuffix(strings.TrimSuffix(lines[current.Line-1], "\n"), "\r")
		commentStart := current.Column - 1
		if commentStart < 0 || commentStart > len(line) {
			continue
		}
		comments = append(comments, commentformat.Comment{
			Line:         current.Line - 1,
			Column:       commentStart,
			Content:      strings.TrimPrefix(text, "//"),
			Standalone:   strings.TrimSpace(line[:commentStart]) == "",
			LineContents: line,
		})
	}

	return comments, blocks
}

func isDirective(comment string) bool {
	text := strings.TrimSpace(strings.TrimPrefix(comment, "//"))
	return strings.HasPrefix(text, "go:") || strings.HasPrefix(text, "nolint") || strings.HasPrefix(text, "lint:")
}
