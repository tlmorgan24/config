package commentformat

import (
	"strconv"
	"strings"
	"unicode/utf16"
)

func utf16Length(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

type Marker struct {
	Marker string `json:"marker"`
	Core   string `json:"core"`
	Gap    string `json:"gap"`
	Number *int   `json:"number"`
	Empty  bool   `json:"empty"`
}

type BulletContext struct {
	Standard          bool           `json:"standard"`
	Bullet            *Marker        `json:"bullet"`
	Separator         string         `json:"separator"`
	TextSeparator     *string        `json:"textSeparator"`
	AltSeparator      *string        `json:"altSeparator"`
	HasContent        bool           `json:"hasContent"`
	OwnLine           bool           `json:"ownLine"`
	Line              int            `json:"line"`
	Direct            bool           `json:"direct"`
	FollowedByContent bool           `json:"followedByContent"`
	Parent            *BulletContext `json:"parent,omitempty"`
}

type CommentLine struct {
	Region       int            `json:"region"`
	Prefix       string         `json:"prefix"`
	Indentation  string         `json:"indentation"`
	Separator    string         `json:"separator"`
	Content      string         `json:"content"`
	Context      *BulletContext `json:"context"`
	Continuation *string        `json:"continuation,omitempty"`
	ContentEnd   *int           `json:"contentEnd,omitempty"`
}

type Analysis struct {
	Lines    map[int]*CommentLine `json:"lines"`
	Ranges   []SourceRange        `json:"ranges"`
	TabWidth int                  `json:"tabWidth"`
}

// Analyze exposes the formatter's structural interpretation to editor actions. Only
// scanner-confirmed standalone comments can receive action edits.
func Analyze(regions []Region, options Options) Analysis {
	result := Analysis{Lines: map[int]*CommentLine{}, TabWidth: options.TabWidth}
	for regionID, region := range regions {
		if region.Body != nil && (region.Kind == "line" || options.BlockComments) {
			body := region.Body
			analysis := Analyze(body.runs(), body.options(options))
			if len(analysis.Lines) > 0 {
				result.Ranges = append(
					result.Ranges,
					SourceRange{Start: region.Start, End: region.End},
				)
			}
			for number, line := range analysis.Lines {
				ln := body.line(number)
				line.Region = regionID
				line.Indentation = leadingSpace(ln.Before)
				line.Prefix = strings.TrimPrefix(ln.Before, line.Indentation)
				continuation := body.Indent + body.Prefix
				line.Continuation = &continuation
				if ln.Line == region.Start.Line && strings.TrimSpace(ln.Content) == "" {
					line.Separator = " "
					for _, following := range body.Lines[1:] {
						if strings.TrimSpace(following.Content) != "" {
							line.Separator = leadingSpace(following.Content)
							break
						}
					}
				}
				gap := ln.After[:len(ln.After)-len(strings.TrimLeft(ln.After, " \t"))]
				end := utf16Length(ln.Before + ln.Content + gap)
				line.ContentEnd = &end
				result.Lines[number] = line
			}
			continue
		}
		if region.Kind != "line" || len(region.Lines) == 0 || !region.Lines[0].Standalone {
			continue
		}
		result.Ranges = append(result.Ranges, SourceRange{Start: region.Start, End: region.End})
		run := region.Lines
		prefix := lineIndent(run[0].LineContents, run[0].Column) + region.Style.Prefix
		prefixCols := displayWidth(prefix, options)
		parsed := parseLines(run, prefixCols, options)
		for i, c := range run {
			result.Lines[c.Line] = &CommentLine{Region: regionID, Prefix: region.Style.Prefix,
				Indentation: lineIndent(
					c.LineContents,
					c.Column,
				), Separator: parsed[i].lead, Content: parsed[i].rest}
		}
		blocks := scan(parsed, options)
		var ancestors []*BulletContext
		for _, b := range blocks {
			if b.kind == kBlank {
				// Manual lists continue with an empty indented line instead of a repeated marker.
				// Preserve its list ancestry so Enter can exit one level, just as it does on an
				// empty standard bullet.
				for j := len(ancestors) - 1; j >= 0; j-- {
					ctx := ancestors[j]
					if displayWidthAt(
						ctx.Separator,
						prefixCols,
						options,
					) == parsed[b.first].indent {
						if !ctx.Standard {
							copy := *ctx
							result.Lines[run[b.first].Line].Context = &copy
						}
						break
					}
				}
				continue
			}
			for len(ancestors) > 0 && displayWidthAt(ancestors[len(ancestors)-1].Separator, prefixCols, options) >= b.indent {
				ancestors = ancestors[:len(ancestors)-1]
			}
			if b.kind != kBullet {
				continue
			}
			_, standard := stdBullet(parsed[b.first].rest)
			ctx := &BulletContext{
				Standard:   standard,
				Separator:  b.lead,
				HasContent: len(b.words) > 0,
				OwnLine:    b.ownLine,
				Line:       run[b.first].Line,
			}
			if standard || strings.HasPrefix(b.style, "word") {
				mi, _ := stdBullet(parsed[b.first].rest)
				if !standard {
					mi, _ = wordBullet(parsed[b.first].rest)
				}
				raw := parsed[b.first].rest[:mi.prefixLen]
				core := strings.TrimRight(raw, " \t")
				// A non-bare marker contains its trailing gap in prefixLen.
				marker := &Marker{Marker: raw, Core: core, Gap: raw[len(core):], Empty: mi.bare}
				if standard && b.style != "-" && b.style != "*" {
					digits := strings.Trim(core, "().")
					if n, err := strconv.Atoi(digits); err == nil {
						marker.Number = &n
					}
				}
				ctx.Bullet = marker
			}
			if b.ownLine {
				if b.textLevel >= 0 {
					v := b.cLead
					ctx.TextSeparator = &v
				}
			} else {
				// Spaces must reach the marker's visual text column, including any tabs in its gap.
				// Editor offsets are mapped separately.
				v := b.lead + spaces(b.contPad)
				ctx.TextSeparator = &v
			}
			if b.altLevel >= 0 {
				for j := b.first + 1; j <= b.last; j++ {
					if parsed[j].indent == b.altLevel {
						v := parsed[j].lead
						ctx.AltSeparator = &v
						break
					}
				}
			}
			// A half-typed single-word item is an own-line marker for Enter even before its first
			// content line exists. Rendering remains unchanged.
			if b.ws && len(strings.Fields(parsed[b.first].text)) == 1 {
				ctx.OwnLine = true
				ctx.TextSeparator = nil
			}
			if len(ancestors) > 0 {
				ctx.Parent = ancestors[len(ancestors)-1]
			}
			ancestors = append(ancestors, ctx)
			for i := b.first; i <= b.last; i++ {
				copy := *ctx
				copy.Direct = i == b.first
				copy.FollowedByContent = i < b.last
				result.Lines[run[i].Line].Context = &copy
			}
		}
	}
	return result
}
