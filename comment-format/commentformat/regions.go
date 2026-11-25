package commentformat

import "strings"

// Region is one lexical comment boundary. Separate regions must never be joined, even when they
// occupy adjacent source lines. Ranges use UTF-16 editor positions. Block bodies map normalized
// prose back to source without treating delimiters or body decoration as editable text. Line
// documentation comments may also provide a Body to protect tags and examples while retaining their
// line kind.
type Region struct {
	Kind             string
	Start, End       Position
	Opening, Closing *SourceRange
	Lines            []Comment
	Style            Style
	Body             *CommentBody
}

type SourceRange struct {
	Start Position `json:"start"`
	End   Position `json:"end"`
}

func LineRegions(comments []Comment, style Style) []Region {
	// Fence protection ends at code or a physical gap, independently of changes to the comment
	// marker's indentation. Runs can then keep their existing lexical boundaries and prefixes.
	fenced, previous := false, -2
	for i := range comments {
		c := &comments[i]
		if !c.Standalone || c.Line != previous+1 {
			fenced = false
		}
		marker := c.Standalone && commentFence(c.Content, fenced)
		c.Verbatim = c.Standalone && (fenced || marker)
		if marker {
			fenced = !fenced
		}
		previous = c.Line
	}

	boundary := func(i int) bool {
		return i == 0 || !comments[i].Standalone || !comments[i-1].Standalone ||
			comments[i].Line != comments[i-1].Line+1 ||
			lineIndent(
				comments[i].LineContents,
				comments[i].Column,
			) != lineIndent(
				comments[i-1].LineContents,
				comments[i-1].Column,
			)
	}
	count := 0
	for i := range comments {
		if boundary(i) {
			count++
		}
	}
	regions := make([]Region, 0, count)
	for i, c := range comments {
		if !boundary(i) {
			last := &regions[len(regions)-1]
			last.Lines = comments[i-len(last.Lines) : i+1]
			last.End = Position{c.Line, utf16Length(c.LineContents)}
			continue
		}
		regions = append(
			regions,
			Region{Kind: "line", Start: Position{c.Line, utf16Length(c.LineContents[:c.Column])},
				End: Position{
					c.Line,
					utf16Length(c.LineContents),
				}, Lines: comments[i : i+1], Style: style},
		)
	}
	return regions
}

func FormatRegions(source []byte, regions []Region, options Options) []byte {
	lines := strings.SplitAfter(string(source), "\n")

	// Collect source-ordered edits and write the document once. Repeatedly replacing a full
	// document slice would copy its tail for every comment run.
	var output strings.Builder
	output.Grow(len(source))
	next := 0
	var preceding []Comment
	for _, r := range regions {
		var edits []edit
		if r.Body != nil && (r.Kind == "line" || options.BlockComments) {
			edits = r.Body.format(options)
		} else if r.Kind == "line" {
			edits = formatEdits(r.Lines, r.Style, options, preceding...)
		}
		preceding = r.Lines
		for _, e := range edits {
			for _, line := range lines[next:e.first] {
				output.WriteString(line)
			}
			for _, line := range replacementLines(lines, e.first, e.last, e.replacement) {
				output.WriteString(line)
			}
			next = e.last + 1
		}
	}
	for _, line := range lines[next:] {
		output.WriteString(line)
	}
	return []byte(output.String())
}

func LiveRegions(
	source string,
	regions []Region,
	options Options,
	cursor Position,
	protected []int,
) *LiveResult {
	for _, r := range regions {
		if r.Body != nil && (r.Kind == "line" || options.BlockComments) &&
			cursor.Line >= r.Start.Line &&
			cursor.Line <= r.End.Line {
			return r.Body.live(source, options, cursor, protected)
		}
		if r.Kind != "line" || cursor.Line < r.Start.Line || cursor.Line > r.End.Line {
			continue
		}
		result := Live(source, r.Lines, r.Style, options, cursor, protected)
		if result != nil {
			result.Prefix = r.Style.Prefix
		}
		return result
	}
	return nil
}

// RegionsAt restricts structural analysis to comments touched by editor cursors. Lexical scanning
// still sees the complete source so strings remain excluded.
func RegionsAt(regions []Region, lines []int) []Region {
	if len(lines) == 0 {
		return regions
	}
	var selected []Region
	for _, r := range regions {
		for _, line := range lines {
			if line >= r.Start.Line && line <= r.End.Line {
				selected = append(selected, r)
				break
			}
		}
	}
	return selected
}
