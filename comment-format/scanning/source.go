package scanning

import (
	"sort"
	"strings"

	cf "github.com/tlmorgan24/config/comment-format/commentformat"
)

type Source struct {
	text    string
	lines   []string
	starts  []int
	regions []cf.Region
	pending []cf.Comment
	prefix  string
	doc     bool
}

func NewSource(text string) *Source {
	s := &Source{text: text, lines: strings.SplitAfter(text, "\n"), starts: []int{0}}
	for i := range text {
		if text[i] == '\n' {
			s.starts = append(s.starts, i+1)
		}
	}
	return s
}

func (s *Source) Position(offset int) (int, int) {
	line := sort.Search(len(s.starts), func(i int) bool { return s.starts[i] > offset }) - 1
	return line, offset - s.starts[line]
}

func (s *Source) Flush() {
	for _, r := range cf.LineRegions(s.pending, cf.Style{Prefix: s.prefix}) {
		if s.doc {
			b := &cf.CommentBody{Prefix: s.prefix}
			for _, c := range r.Lines {
				before := c.LineContents[:c.Column+len(s.prefix)]
				b.Indent = c.LineContents[:c.Column]
				b.Lines = append(
					b.Lines,
					cf.BodyLine{Line: c.Line, Before: before, Content: c.Content},
				)
			}
			r.Body = b
		}
		s.regions = append(s.regions, r)
	}
	s.pending = nil
}

func (s *Source) Line(start, end int, prefix string, doc bool) {
	// Compiler, formatter, analyzer and interpreter directives are executable configuration rather
	// than prose, even when written as comments.
	content := strings.TrimSpace(strings.TrimPrefix(s.text[start:end], prefix))
	for _, directive := range []string{"!", "+", "line ", "clang-format", "rustfmt", "NOLINT", "noinspection", "language=", "region", "endregion", "sourceMappingURL", "sourceURL"} {
		if strings.HasPrefix(content, directive) {
			s.Flush()
			return
		}
	}
	first, column := s.Position(start)
	last, _ := s.Position(end)
	// A line comment produced by a translated newline cannot be edited as a physical line comment.
	// Its original spelling is retained verbatim.
	if first != last || !strings.HasPrefix(s.text[start:end], prefix) {
		s.Flush()
		return
	}
	line := strings.TrimRight(s.lines[first], "\r\n")
	// The shared renderer splits physical lines on LF. An isolated CR can terminate multiple lexer
	// comments on that same renderer line; keep it verbatim instead of producing overlapping
	// whole-line edits.
	if strings.ContainsRune(line, '\r') {
		s.Flush()
		return
	}
	if doc && strings.TrimSpace(line[:column]) != "" {
		s.Flush()
		return
	}
	if end > s.starts[first]+len(line) {
		end = s.starts[first] + len(line)
	}
	if s.prefix != prefix || s.doc != doc {
		s.Flush()
	}
	s.prefix, s.doc = prefix, doc
	s.pending = append(
		s.pending,
		cf.Comment{
			Line:         first,
			Column:       column,
			Content:      s.text[start+len(prefix) : end],
			Standalone:   strings.TrimSpace(line[:column]) == "",
			LineContents: line,
		},
	)
}

func (s *Source) Block(start, end int, closed bool, opener, closer string, stars, protected bool) {
	s.Flush()
	first, column := s.Position(start)
	last, finish := s.Position(end)
	r := cf.DelimitedRegion(
		s.lines,
		first,
		last,
		column,
		finish,
		closed,
		false,
		opener,
		closer,
		stars,
	)
	if protected && r.Body != nil {
		r.Body.Verbatim = true
	}
	s.regions = append(s.regions, r)
}

func (s *Source) Finish() []cf.Region { s.Flush(); return s.regions }

func Quoted(text string, i int, quote byte, escapes, doubled bool) int {
	for i++; i < len(text); i++ {
		if escapes && text[i] == '\\' {
			i++
			continue
		}
		if text[i] == quote {
			if doubled && i+1 < len(text) && text[i+1] == quote {
				i++
				continue
			}
			return i + 1
		}
	}
	return len(text)
}

func Through(text string, i int, close string) int {
	if n := strings.Index(text[i:], close); n >= 0 {
		return i + n + len(close)
	}
	return len(text)
}

func Ident(c byte) bool {
	return c == '_' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= 128
}
func Word(c byte) bool  { return Ident(c) || c >= '0' && c <= '9' }
func Space(c byte) bool { return c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\f' }
func LineEnd(text string, i int) int {
	for i < len(text) && text[i] != '\r' && text[i] != '\n' {
		i++
	}
	return i
}

// BlockEnd recognizes nested delimiters where the language permits them. Nested bodies are
// protected as a whole: they often contain commented-out source.
func BlockEnd(text string, i int, nested bool) (end int, closed, nesting bool) {
	depth := 1
	for j := i + 2; j+1 < len(text); j++ {
		if nested && text[j:j+2] == "/*" {
			depth++
			nesting = true
			j++
		} else if text[j:j+2] == "*/" {
			depth--
			j++
			if depth == 0 {
				return j + 1, true, nesting
			}
		}
	}
	return len(text), false, nesting
}

// Append preserves source order when a language delegates an embedded body.
func (s *Source) Append(regions ...cf.Region) { s.regions = append(s.regions, regions...) }

func (s *Source) Len() int { return len(s.text) }
