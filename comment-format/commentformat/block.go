package commentformat

import (
	"sort"
	"strings"
)

// BodyLine separates editable prose from source syntax. Before includes body
// decoration; After includes a closing delimiter and its preceding whitespace.
type BodyLine struct {
	Line                   int
	Before, Content, After string
}

type CommentBody struct {
	Lines          []BodyLine
	Indent, Prefix string
	Verbatim       bool
}

// MergeRegions preserves lexical order even when scanners collect different
// comment kinds separately. Region boundaries remain independent.
func MergeRegions(a, b []Region) []Region {
	result := append(a, b...)
	sort.SliceStable(result, func(i, j int) bool {
		if result[i].Start.Line != result[j].Start.Line {
			return result[i].Start.Line < result[j].Start.Line
		}
		return result[i].Start.Character < result[j].Start.Character
	})
	return result
}

// BlockRegion accepts byte columns from a lexer and exports editor coordinates.
// Comments sharing a line with code are retained lexically but not rewritten:
// introducing a newline there can change semantics (for example JS return).
// allowAffixes lets a lexer approve a safe container around the delimiters.
func BlockRegion(lines []string, first, last, start, end int, closed, allowAffixes bool) Region {
	return DelimitedRegion(lines, first, last, start, end, closed, allowAffixes, "/*", "*/", true)
}

// DelimitedRegion builds a body independently of a language's lexer. Decoration
// is optional: HTML, for example, has delimiters but no leading star convention.
func DelimitedRegion(lines []string, first, last, start, end int, closed, allowAffixes bool, opener, closer string, stars bool) Region {
	lineAt := func(i int) string { return strings.TrimSuffix(strings.TrimSuffix(lines[i], "\n"), "\r") }
	openingLine, closingLine := lineAt(first), lineAt(last)
	if !closed {
		end = min(end, len(closingLine))
	}
	openEnd := start + len(opener)
	for stars && openEnd < len(openingLine) && openingLine[openEnd] == '*' && !(closed && first == last && openEnd >= end-len(closer)) {
		openEnd++
	}
	if closed && first == last && openEnd > end-len(closer) {
		openEnd = start + len(opener)
	}
	opening := SourceRange{Position{first, utf16Length(openingLine[:start])}, Position{first, utf16Length(openingLine[:openEnd])}}
	r := Region{Kind: "block", Start: opening.Start, End: Position{last, utf16Length(closingLine[:end])}, Opening: &opening}
	if closed {
		closing := SourceRange{Position{last, utf16Length(closingLine[:end-len(closer)])}, r.End}
		r.Closing = &closing
	}
	if !allowAffixes && (strings.TrimSpace(openingLine[:start]) != "" || strings.TrimSpace(closingLine[end:]) != "") {
		return r
	}
	base := leadingSpace(openingLine[:start])
	b := &CommentBody{Indent: base + strings.Repeat(" ", openEnd-start+1), Prefix: ""}
	// Infer body decoration from interior lines, never from the opener's text.
	decorated, found := stars, false
	for i := first + 1; i <= last; i++ {
		s := lineAt(i)
		if i == last && closed {
			s = s[:end-len(closer)]
		}
		if strings.TrimSpace(s) == "" {
			continue
		}
		if !found {
			b.Indent = leadingSpace(s)
		} else {
			indent := leadingSpace(s)
			for !strings.HasPrefix(indent, b.Indent) {
				b.Indent = b.Indent[:len(b.Indent)-1]
			}
		}
		found = true
		if !strings.HasPrefix(strings.TrimLeft(s, " \t"), "*") {
			decorated = false
		}
	}
	if !found {
		decorated = stars && openEnd-start >= 3
		if decorated {
			b.Indent = base + " "
		}
	}
	if decorated {
		b.Prefix = "*"
	} else if strings.HasSuffix(b.Indent, " ") {
		// Keep one separator space as prose indentation, just like // comments.
		b.Indent = strings.TrimSuffix(b.Indent, " ")
	}
	firstEnd := len(openingLine)
	if closed && first == last {
		firstEnd = end - len(closer)
	}
	if firstEnd < openEnd {
		return r
	}
	if !decorated && strings.TrimSpace(openingLine[openEnd:firstEnd]) != "" {
		// Inline prose establishes its own baseline. A wrapped bullet's
		// hanging continuation must not become a deeper baseline on each save.
		b.Indent = base + strings.Repeat(" ", openEnd-start)
	}
	canonical := b.Indent + b.Prefix
	for i := first; i <= last; i++ {
		s := lineAt(i)
		lo, hi := 0, len(s)
		if i == first {
			lo = openEnd
		}
		if i == last && closed {
			hi = end - len(closer)
		}
		if i != first && strings.TrimSpace(s[:hi]) == "" && i == last && closed {
			break
		}
		if i != first {
			if b.Prefix != "" {
				lo = len(leadingSpace(s[:hi]))
				if lo < hi && s[lo] == '*' {
					lo++
				}
			} else if strings.HasPrefix(s[:hi], canonical) {
				lo = len(canonical)
			}
		}
		if lo > hi {
			return r
		}
		after := s[hi:]
		if after != "" {
			trim := len(strings.TrimRight(s[lo:hi], " \t")) + lo
			after = s[trim:]
			hi = trim
		}
		b.Lines = append(b.Lines, BodyLine{i, s[:lo], s[lo:hi], after})
	}
	r.Body = b
	return r
}

// normalized runs share the existing prose parser. Tags and fenced examples
// form protected boundaries, so prose cannot be joined into documentation syntax.
func (b *CommentBody) runs() []Region {
	if b.Verbatim {
		return nil
	}
	var runs []Region
	var current []Comment
	flush := func() {
		if len(current) > 0 {
			runs = append(runs, Region{Kind: "line", Start: Position{Line: current[0].Line}, End: Position{Line: current[len(current)-1].Line}, Lines: current, Style: Style{Prefix: b.Prefix}})
			current = nil
		}
	}
	fence, tag := "", false
	for _, ln := range b.Lines {
		text := strings.TrimSpace(ln.Content)
		marker := ""
		if strings.HasPrefix(text, "```") || strings.HasPrefix(text, "~~~") {
			length := 3
			for length < len(text) && text[length] == text[0] {
				length++
			}
			marker = text[:length]
		}
		if fence != "" {
			flush()
			if len(marker) >= len(fence) && marker[0] == fence[0] && strings.TrimSpace(text[len(marker):]) == "" {
				fence = ""
			}
			continue
		}
		if marker != "" {
			flush()
			fence = marker
			continue
		}
		if text == "" {
			tag = false
		}
		if protectedBlockText(text) {
			tag = true
		}
		if tag {
			flush()
			continue
		}
		current = append(current, Comment{Line: ln.Line, Column: len(b.Indent), Content: ln.Content, Standalone: true, LineContents: b.Indent + b.Prefix + ln.Content})
	}
	flush()
	return runs
}

func protectedBlockText(text string) bool {
	for _, prefix := range []string{"@", "\\", "#", "<", "{@", "go:", "eslint", "stylelint", "clang-format", "NOLINT", "sourceMappingURL", "sourceURL", "prettier-", "istanbul ", "c8 ", "v8 ", "global ", "globals ", "jshint ", "jslint ", "tslint:", "exported "} {
		if strings.HasPrefix(text, prefix) {
			return true
		}
	}
	return false
}

func (b *CommentBody) line(number int) *BodyLine {
	if len(b.Lines) == 0 {
		return nil
	}
	i := number - b.Lines[0].Line
	if i < 0 || i >= len(b.Lines) {
		return nil
	}
	return &b.Lines[i]
}

// Reserve any extra width occupied by an opening or closing delimiter. Body
// rendering can then reuse the same width calculation for every physical line.
func (b *CommentBody) options(options Options) Options {
	before, after := 0, 0
	for _, ln := range b.Lines {
		if strings.TrimSpace(ln.Content) == "" {
			continue
		}
		before = max(before, displayWidth(ln.Before, options)-displayWidth(b.Indent+b.Prefix, options))
		after = max(after, displayWidth(ln.After, options))
	}
	options.Width = max(1, options.Width-before-after)
	return options
}

// render restores source syntax only at the ends of the replaced body span.
// It also returns editable text spans for the editor's atomic whitespace edits.
func (b *CommentBody) render(first, last int, normalized []string) ([]string, []TextSpan) {
	output := make([]string, len(normalized))
	spans := make([]TextSpan, len(normalized))
	prefix := b.Indent + b.Prefix
	for i, s := range normalized {
		before, after := prefix, ""
		if i == 0 {
			before = b.line(first).Before
		}
		if i == len(normalized)-1 {
			after = b.line(last).After
		}
		content := strings.TrimPrefix(s, prefix)
		output[i] = before + content + after
		spans[i] = TextSpan{utf16Length(before), utf16Length(before + content)}
	}
	return output, spans
}

func (b *CommentBody) format(options Options) []edit {
	var edits []edit
	for _, run := range b.runs() {
		for _, e := range formatEdits(run.Lines, run.Style, b.options(options)) {
			e.replacement, _ = b.render(e.first, e.last, e.replacement)
			edits = append(edits, e)
		}
	}
	return edits
}

func (b *CommentBody) live(source string, options Options, cursor Position, protected []int) *LiveResult {
	ln := b.line(cursor.Line)
	if ln == nil || cursor.Character < utf16Length(ln.Before) || cursor.Character > utf16Length(ln.Before+ln.Content) {
		return nil
	}
	lines := strings.Split(source, "\n")
	for _, bodyLine := range b.Lines {
		lines[bodyLine.Line] = b.Indent + b.Prefix + bodyLine.Content
	}
	virtual := cursor
	virtual.Character += utf16Length(b.Indent+b.Prefix) - utf16Length(ln.Before)
	result := LiveRegions(strings.Join(lines, "\n"), b.runs(), b.options(options), virtual, protected)
	if result == nil || result.Edit == nil {
		return result
	}
	e := result.Edit
	var spans []TextSpan
	for line := e.First; line <= e.Last; line++ {
		ln := b.line(line)
		spans = append(spans, TextSpan{utf16Length(ln.Before), utf16Length(ln.Before + ln.Content)})
	}
	e.BeforeSpans = spans
	rendered, afterSpans := b.render(e.First, e.Last, strings.Split(strings.ReplaceAll(e.Text, "\r\n", "\n"), "\n"))
	e.AfterSpans = afterSpans
	eol := "\n"
	if strings.Contains(source, "\r\n") {
		eol = "\r\n"
	}
	e.Text = strings.Join(rendered, eol)
	index := e.Cursor.Line - e.First
	e.Cursor.Character += afterSpans[index].Start - utf16Length(b.Indent+b.Prefix)
	return result
}
