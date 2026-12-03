package commentformat

import "strings"

// ClipboardLine describes source syntax independently of wrapping policy. Protected examples and
// documentation tags remain available for deliberate copying; strings never become comment lines.
type ClipboardLine struct {
	Region       int    `json:"region"`
	Indentation  string `json:"indentation"`
	Start        int    `json:"start"`
	End          int    `json:"end"`
	ContentStart int    `json:"contentStart"`
	Prefix       string `json:"prefix"`
	Continuation string `json:"continuation"`
	Marker       string `json:"marker"`
	Opening      bool   `json:"opening"`
	Verbatim     bool   `json:"verbatim"`
}

type ClipboardRegion struct {
	Start   Position     `json:"start"`
	End     Position     `json:"end"`
	Opening *SourceRange `json:"opening,omitempty"`
	Closing *SourceRange `json:"closing,omitempty"`
}

// ClipboardSyntax supplies a language's preferred syntax when no destination comment exists.
type ClipboardSyntax struct {
	Line    string `json:"line,omitempty"`
	Opening string `json:"opening,omitempty"`
	Closing string `json:"closing,omitempty"`
}

type ClipboardContext struct {
	Syntaxes []ClipboardSyntax     `json:"syntaxes"`
	Lines    map[int]ClipboardLine `json:"lines"`
	Ranges   []ClipboardRegion     `json:"ranges"`
}

// Clipboard ignores formatting options, including the block-comment preference. Recognition is
// useful even when automatic rewriting is disabled. Unsafe containers remain unavailable, just as
// they do to the formatter; no clipboard operation should infer syntax from a marker-shaped string.
func Clipboard(regions []Region) ClipboardContext {
	result := ClipboardContext{Lines: map[int]ClipboardLine{}, Ranges: []ClipboardRegion{}}
	for id, region := range regions {
		result.Ranges = append(result.Ranges, ClipboardRegion{Start: region.Start, End: region.End, Opening: region.Opening, Closing: region.Closing})
		if region.Body != nil {
			body := region.Body
			editable := map[int]bool{}
			for _, run := range body.runs() {
				for _, line := range run.Lines {
					editable[line.Line] = true
				}
			}
			separator := " "
			for _, line := range body.Lines {
				if strings.TrimSpace(line.Content) != "" {
					separator = leadingSpace(line.Content)
					break
				}
			}
			for _, line := range body.Lines {
				gap := leadingSpace(line.Content)
				continuationGap := gap
				if strings.TrimSpace(line.Content) == "" {
					continuationGap = separator
				}
				indent := body.Indent
				if body.Prefix != "" && (region.Opening == nil || line.Line != region.Start.Line) {
					indent = leadingSpace(line.Before)
				}
				result.Lines[line.Line] = ClipboardLine{
					Indentation: indent,
					Region:      id, Start: utf16Length(line.Before),
					End:          utf16Length(line.Before + line.Content + leadingSpace(line.After)),
					ContentStart: utf16Length(line.Before + gap), Prefix: line.Before + gap,
					Continuation: body.Indent + body.Prefix + continuationGap,
					Marker:       body.Prefix, Opening: region.Opening != nil && line.Line == region.Start.Line,
					Verbatim: !editable[line.Line],
				}
			}
			continue
		}
		if region.Kind != "line" {
			continue
		}
		for _, line := range region.Lines {
			if !line.Standalone {
				continue
			}
			marker, content := region.Style.Prefix, line.Content
			// Preserve the existing clipboard convention for repeated line decoration, after the
			// scanner has established that this is a real comment.
			if marker == "//" || marker == "#" {
				decoration := marker[len(marker)-1:]
				for strings.HasPrefix(content, decoration) {
					marker += decoration
					content = strings.TrimPrefix(content, decoration)
				}
			}
			before := line.LineContents[:line.Column] + marker
			gap := leadingSpace(content)
			result.Lines[line.Line] = ClipboardLine{
				Indentation: line.LineContents[:line.Column],
				Region:      id, Start: utf16Length(before), End: utf16Length(line.LineContents),
				ContentStart: utf16Length(before + gap), Prefix: before + gap,
				Continuation: before + gap, Marker: marker, Verbatim: line.Verbatim,
			}
		}
	}
	return result
}
