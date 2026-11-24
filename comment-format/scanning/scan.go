package scanning

import (
	"strings"

	cf "github.com/tlmorgan24/config/comment-format/commentformat"
)

// Options describes comment syntax and supplies language-owned literal and translation rules.
// Literal returns its input offset when no literal matches.
type Options struct {
	LineComments, DocumentationLines, InnerDocumentation bool
	NestedBlocks, Preprocessor, Shebang, DigitSeparators bool
	Literal                                              func(*Scanner, int) int
	Transform                                            func(string) Projection
}

// Projection maps a lexer's translated bytes back to the original source. Nil Offsets is the
// identity map. ProtectedLines cannot receive edits.
type Projection struct {
	Text           string
	Offsets        []int
	ProtectedLines map[int]bool
}

// Scanner lets a language's literal parser delegate interpolation expressions back to the shared
// scanner while retaining its source and comment boundaries.
type Scanner struct {
	Text       string
	out        *Source
	options    Options
	projection Projection
}

func Code(input []byte, options Options) []cf.Region {
	original := string(input)
	projection := Projection{Text: original}
	if options.Transform != nil {
		projection = options.Transform(original)
	}
	c := Scanner{
		Text:       projection.Text,
		out:        NewSource(original),
		options:    options,
		projection: projection,
	}
	c.Scan(0, false)
	return c.out.Finish()
}

func (c *Scanner) offset(i int) int {
	if c.projection.Offsets == nil {
		return i
	}
	return c.projection.Offsets[i]
}

func (c *Scanner) protected(start, end int) bool {
	if len(c.projection.ProtectedLines) == 0 {
		return false
	}
	first, _ := c.out.Position(c.offset(start))
	last, _ := c.out.Position(c.offset(end))
	for line := first; line <= last; line++ {
		if c.projection.ProtectedLines[line] {
			return true
		}
	}
	return false
}

// Scan stops after a matching `}` when expression is true. Language literals can recursively call
// Scan for interpolation without exposing literal text to edits.
func (c *Scanner) Scan(i int, expression bool) int {
	text := c.Text
	if i == 0 && c.options.Shebang && strings.HasPrefix(text, "#!") &&
		!strings.HasPrefix(strings.TrimSpace(text[2:]), "[") {
		i = LineEnd(text, 0)
	}
	for i < len(text) {
		if expression && text[i] == '}' {
			return i + 1
		}
		if expression && text[i] == '{' {
			i = c.Scan(i+1, true)
			continue
		}
		if c.options.Preprocessor && text[i] == '#' {
			start := strings.LastIndexByte(text[:i], '\n') + 1
			if strings.TrimSpace(text[start:i]) == "" {
				i = LineEnd(text, i)
				continue
			}
		}
		if strings.HasPrefix(text[i:], "/*") {
			end, closed, nested := BlockEnd(text, i, c.options.NestedBlocks)
			opener := "/*"
			if c.options.InnerDocumentation && strings.HasPrefix(text[i:], "/*!") {
				opener = "/*!"
			}
			c.out.Block(
				c.offset(i),
				c.offset(end),
				closed,
				opener,
				"*/",
				true,
				nested || c.protected(i, end),
			)
			i = end
			continue
		}
		if c.options.LineComments && strings.HasPrefix(text[i:], "//") {
			end := LineEnd(text, i)
			prefix, doc := "//", false
			if c.options.DocumentationLines && strings.HasPrefix(text[i:], "///") &&
				!strings.HasPrefix(text[i:], "////") {
				prefix, doc = "///", true
			}
			if c.options.InnerDocumentation && strings.HasPrefix(text[i:], "//!") {
				prefix, doc = "//!", true
			}
			if !c.protected(i, end) {
				c.out.Line(c.offset(i), c.offset(end), prefix, doc)
			} else {
				c.out.Flush()
			}
			i = end
			continue
		}
		if c.options.Literal != nil {
			if end := c.options.Literal(c, i); end > i {
				i = end
				continue
			}
		}
		if text[i] >= '0' && text[i] <= '9' {
			for i < len(text) && (Word(text[i]) || text[i] == '.' || c.options.DigitSeparators && text[i] == '\'' && i+1 < len(text) && Word(text[i+1])) {
				i++
			}
			continue
		}
		if text[i] == '\'' || text[i] == '"' {
			i = Quoted(text, i, text[i], true, false)
			continue
		}
		if Ident(text[i]) {
			for i < len(text) && Word(text[i]) {
				i++
			}
			continue
		}
		i++
	}
	return i
}
