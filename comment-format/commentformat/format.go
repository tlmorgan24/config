package commentformat

import (
	"strings"
	"unicode"
)

// Options controls comment formatting.
type Options struct {
	// BlockComments enables formatting and editing supported block bodies.
	BlockComments bool
	Width         int
	TabWidth      int
	MinColWidth   int
	// TableGap is the minimum space between columns; values below 2 use 2.
	TableGap int
}

// Comment describes a line comment found by a language-specific scanner.
type Comment struct {
	Line         int
	Column       int
	Content      string
	Standalone   bool
	LineContents string
	Verbatim     bool // inside a fenced example, including its delimiter lines
}

// Style defines how wrapped comments are written.
type Style struct {
	Prefix string
}

type edit struct {
	first, last int
	replacement []string
}

// Format reflows comments. All replacements are computed against the original line numbers and then
// applied from bottom to top, so replacing one comment cannot invalidate the locations of comments
// that have not been applied yet.
func Format(lines []string, comments []Comment, style Style, options Options) []string {
	edits := formatEdits(comments, style, options)
	for k := len(edits) - 1; k >= 0; k-- {
		e := edits[k]
		lines = replaceRange(lines, e.first, e.last, e.replacement)
	}
	return lines
}

func formatEdits(comments []Comment, style Style, options Options, preceding ...Comment) []edit {
	var edits []edit
	for i := 0; i < len(comments); {
		c := comments[i]
		if !c.Standalone {
			if e, ok := trailingEdit(c, style, options); ok {
				previous := preceding
				if i > 0 {
					previous = comments[i-1 : i]
				}
				if len(previous) > 0 {
					p := previous[len(previous)-1]
					// Moving a trailing comment must not join it to a separate comment above.
					if p.Standalone && p.Line+1 == c.Line && strings.TrimSpace(p.Content) != "" &&
						lineIndent(
							p.LineContents,
							p.Column,
						) == lineIndent(
							c.LineContents,
							c.Column,
						) {
						e.replacement = append(
							[]string{lineIndent(c.LineContents, c.Column) + style.Prefix},
							e.replacement...)
					}
				}
				edits = append(edits, e)
			}
			i++
			continue
		}

		// A run is a sequence of standalone comments on consecutive lines whose comment marks are
		// aligned.
		indent := lineIndent(c.LineContents, c.Column)
		j := i
		for j+1 < len(comments) &&
			comments[j+1].Standalone &&
			comments[j+1].Line == comments[j].Line+1 &&
			lineIndent(comments[j+1].LineContents, comments[j+1].Column) == indent {
			j++
		}
		run := comments[i : j+1]
		i = j + 1
		if !hasText(run) {
			continue
		}
		edits = append(edits, edit{
			first:       run[0].Line,
			last:        run[len(run)-1].Line,
			replacement: formatRun(run, indent, style, options),
		})
	}

	return edits
}

func hasText(run []Comment) bool {
	for _, c := range run {
		if strings.TrimSpace(c.Content) != "" {
			return true
		}
	}
	return false
}

func trailingEdit(c Comment, style Style, options Options) (edit, bool) {
	content := strings.TrimSpace(c.Content)
	if content == "" {
		return edit{}, false
	}
	if displayWidth(strings.TrimRight(c.LineContents, "\r\n"), options) <= options.Width {
		return edit{}, false
	}
	prefix := lineIndent(c.LineContents, c.Column) + style.Prefix + commentIndent(c.Content)
	wrapped := wrapWithPrefix(content, prefix, options)
	code := strings.TrimRight(c.LineContents[:c.Column], " \t")
	return edit{first: c.Line, last: c.Line, replacement: append(wrapped, code)}, true
}

// Wrap breaks comment content into lines using the supplied comment style.
func Wrap(content, indent string, style Style, options Options) []string {
	return wrapWithPrefix(content, indent+style.Prefix+" ", options)
}

func wrapWithPrefix(content, prefix string, options Options) []string {
	avail := options.Width - displayWidth(prefix, options)
	lines := wrapText(strings.Fields(content), avail, avail, options)
	for i := range lines {
		lines[i] = prefix + lines[i]
	}
	return lines
}

// --------------------------------------------------------------------------- Parsing a run of
// comment lines ---------------------------------------------------------------------------

type cline struct {
	blank    bool
	verbatim bool
	lead     string // whitespace between the comment mark and the text
	rest     string // everything after lead (only the line ending removed)
	text     string // rest without trailing whitespace
	indent   int    // display width of lead
	column   int    // absolute display column where text starts
	items    []string
	seps     []string
}

func parseLines(run []Comment, prefixCols int, options Options) []cline {
	out := make([]cline, len(run))
	for i, c := range run {
		content := strings.TrimRight(c.Content, "\r\n")
		lead := leadingSpace(content)
		rest := content[len(lead):]
		text := strings.TrimRight(rest, " \t")
		indent := displayWidthAt(lead, prefixCols, options)
		ln := cline{
			lead:     lead,
			rest:     rest,
			text:     text,
			blank:    text == "",
			verbatim: c.Verbatim,
			indent:   indent,
			column:   prefixCols + indent,
		}
		if !ln.blank {
			ln.items, ln.seps = splitItems(text)
		}
		out[i] = ln
	}
	return out
}

// splitItems splits text on runs of 2+ whitespace characters (table-item separators). text must
// have no leading or trailing whitespace.
func splitItems(text string) (items, seps []string) {
	start := 0
	for i := 0; i < len(text); {
		if !isSpace(text[i]) {
			i++
			continue
		}
		j := i
		for j < len(text) && isSpace(text[j]) {
			j++
		}
		if j-i >= 2 {
			items = append(items, text[start:i])
			seps = append(seps, text[i:j])
			start = j
		}
		i = j
	}
	items = append(items, text[start:])
	return items, seps
}

type markerInfo struct {
	style     string
	prefixLen int  // bytes of rest up to the first non-whitespace after the marker
	bare      bool // the marker is the only non-whitespace on the line
}

// stdBullet recognises `-`, `*`, `(1)`, `1)` and `1.`, followed either by whitespace and text, or
// by nothing (a bare marker).
func stdBullet(rest string) (markerInfo, bool) {
	var style string
	var end int // index just after the marker
	switch {
	case rest != "" && (rest[0] == '-' || rest[0] == '*'):
		style, end = rest[:1], 1
	case strings.HasPrefix(rest, "("):
		d := digitsFrom(rest, 1)
		if d == 1 || d >= len(rest) || rest[d] != ')' {
			return markerInfo{}, false
		}
		style, end = "(n)", d+1
	default:
		d := digitsFrom(rest, 0)
		if d == 0 || d >= len(rest) || (rest[d] != '.' && rest[d] != ')') {
			return markerInfo{}, false
		}
		style, end = "n"+string(rest[d]), d+1
	}
	if end < len(rest) && !isSpace(rest[end]) {
		return markerInfo{}, false
	}
	if end >= len(strings.TrimRight(rest, " \t")) {
		return markerInfo{style: style, prefixLen: len(rest), bare: true}, true
	}
	return markerInfo{style: style, prefixLen: skipSpace(rest, end)}, true
}

// wordBullet recognises a single word followed by `:` or ` -`, and then either whitespace and text
// or nothing (a bare marker). It only applies inside a list introduced by a line ending in a colon.
func wordBullet(rest string) (markerInfo, bool) {
	t := strings.TrimRight(rest, " \t")
	tokEnd := strings.IndexAny(t, " \t")
	if tokEnd < 0 {
		if len(t) > 1 && strings.HasSuffix(t, ":") {
			return markerInfo{style: "word:", prefixLen: len(rest), bare: true}, true
		}
		return markerInfo{}, false
	}
	if tokEnd == 0 {
		return markerInfo{}, false
	}
	tok := t[:tokEnd]
	switch {
	case len(tok) > 1 && strings.HasSuffix(tok, ":"):
		return markerInfo{style: "word:", prefixLen: skipSpace(rest, tokEnd)}, true
	case t[tokEnd:] == " -":
		return markerInfo{style: "word-", prefixLen: len(rest), bare: true}, true
	case strings.HasPrefix(t[tokEnd:], " - "):
		return markerInfo{style: "word-", prefixLen: skipSpace(rest, tokEnd+3)}, true
	}
	return markerInfo{}, false
}

func digitsFrom(s string, start int) int {
	for start < len(s) && s[start] >= '0' && s[start] <= '9' {
		start++
	}
	return start
}

func skipSpace(s string, i int) int {
	for i < len(s) && isSpace(s[i]) {
		i++
	}
	return i
}

func isSpace(b byte) bool { return b == ' ' || b == '\t' }

func commentFence(text string) bool {
	return strings.HasPrefix(strings.TrimSpace(text), "```")
}

func commentRule(text string) bool {
	var character rune
	count := 0
	for _, r := range text {
		if unicode.IsSpace(r) {
			continue
		}
		if count == 0 {
			if !strings.ContainsRune("-_=*~#/", r) {
				return false
			}
			character = r
		} else if r != character {
			return false
		}
		count++
	}
	return count >= 3
}

// bannerTail finds filler following a decorative heading such as "--- Helpers ---".
func bannerTail(text string) int {
	if len(text) < 3 || !strings.ContainsRune("-_=*~#/", rune(text[0])) {
		return -1
	}
	i := 0
	for i < len(text) && text[i] == text[0] {
		i++
	}
	if i < 3 || i == len(text) {
		return -1
	}
	end := len(text)
	last := text[end-1]
	if last != text[0] {
		return -1
	}
	for end > i && text[end-1] == last {
		end--
	}
	if len(text)-end < 3 || end <= i {
		return -1
	}
	return end
}

// --------------------------------------------------------------------------- Grouping lines into
// logical blocks ---------------------------------------------------------------------------

type blockKind int

const (
	kBlank blockKind = iota
	kProse
	kBullet
	kTable
	kLiteral
	kBanner
)

type tableRow struct {
	cells []string // every item except the last
	seps  []string
	words []string // the last item plus any continuation lines
}

type block struct {
	first, last int // source line indices within the comment run
	kind        blockKind
	lead        string // whitespace after the comment mark, first line
	indent      int    // display width of lead
	words       []string

	// Bullets. marker is what precedes the text on the first line (including the gap); contPad is
	// how far continuation lines are indented relative to lead. textLevel is the absolute indent
	// continuation lines must have to be recognised as part of this bullet (-1 if not yet known).
	marker    string
	contPad   int
	textLevel int
	// style is the marker style, as in markerInfo ("word:", "word-", "-", "n.", ...). It is empty
	// for non-bullets and for whitespace and single-word own-line bullets, which have no recognised
	// marker.
	style string
	// altLevel is a second indent (-1 if none) at which lines continue the bullet: the original
	// indent of a line pulled up into a bare marker.
	altLevel int
	// pullable: a bare standard marker that may still pull up the next line.
	pullable bool
	// ownLine: the marker stays on its own line and the content (starting at textLevel, with
	// leading whitespace cLead) goes on the lines below it.
	ownLine bool
	cLead   string
	// ws: a whitespace bullet. Anything more indented than it belongs to it, and no list can be
	// nested inside it.
	ws bool

	// Tables.
	count int
	rows  []*tableRow
}

// listCtx is a list introduced by a line ending in a colon followed (possibly after blank comment
// lines) by a more indented line.
type listCtx struct {
	introIndent, listIndent int
	style                   string // "-", "*", "(n)", "n)", "n.", "word:", "word-" or "ws"
}

func (l *listCtx) matches(ln cline) bool {
	sb, isStd := stdBullet(ln.rest)
	wb, isWord := wordBullet(ln.rest)
	switch l.style {
	case "ws":
		return !isStd && !isWord
	case "word:", "word-":
		return !isStd && isWord && wb.style == l.style
	default:
		return isStd && sb.style == l.style
	}
}

// listStyleAt works out the style of a list whose first line is cl[k]. ok is false if the first
// line is the start of a table, in which case no list context is needed.
func listStyleAt(cl []cline, k int) (style string, ok bool) {
	if sb, isStd := stdBullet(cl[k].rest); isStd {
		return sb.style, true
	}
	if wb, isWord := wordBullet(cl[k].rest); isWord {
		return wb.style, true
	}
	if len(cl[k].items) >= 2 {
		return "", false
	}
	return "ws", true
}

// bulletBelow reports whether the line after cl[i] is non-blank, more indented than it, and itself
// a bullet (standard or word style).
func bulletBelow(cl []cline, i int) bool {
	if i+1 >= len(cl) || cl[i+1].blank || cl[i+1].indent <= cl[i].indent {
		return false
	}
	if _, ok := stdBullet(cl[i+1].rest); ok {
		return true
	}
	_, ok := wordBullet(cl[i+1].rest)
	return ok
}

func (b *block) contLevel(indent int) bool {
	return indent == b.textLevel || (b.altLevel >= 0 && indent == b.altLevel)
}

// absorbsDeeper reports whether this block takes in any non-bullet, non-table line indented beyond
// its marker, whatever the line's exact indent. That is the case for word bullets (`word:` and
// `word -`) with their content on the marker's line: the marker's length is edited often (renamed
// arguments), which moves the text alignment level and would otherwise orphan existing continuation
// lines. Standard bullets and own-line markers are excluded, as their continuation lines are not
// positioned relative to an editable marker.
func (b *block) absorbsDeeper(indent int) bool {
	return b.kind == kBullet && !b.ownLine && !b.ws &&
		strings.HasPrefix(b.style, "word") && indent > b.indent
}

func scan(cl []cline, options Options) []*block {
	var blocks []*block
	var cur *block
	var lists []*listCtx
	fence := false

	currentLine := 0
	newBlock := func(b *block) {
		b.first, b.last = currentLine, currentLine
		blocks = append(blocks, b)
		cur = b
	}

	for i, ln := range cl {
		currentLine = i
		if ln.verbatim {
			newBlock(
				&block{kind: kLiteral, lead: ln.lead, indent: ln.indent, words: []string{ln.rest}},
			)
			cur = nil
			continue
		}
		marker := commentFence(ln.text)
		if fence || marker || commentRule(ln.text) || bannerTail(ln.text) >= 0 {
			kind := kLiteral
			if !fence && !marker && !commentRule(ln.text) && bannerTail(ln.text) >= 0 {
				kind = kBanner
			}
			if marker {
				fence = !fence
			}
			content := ln.rest
			if kind == kBanner {
				content = ln.text
			}
			newBlock(&block{kind: kind, lead: ln.lead, indent: ln.indent, words: []string{content}})
			cur = nil
			continue
		}
		if ln.blank {
			newBlock(&block{kind: kBlank})
			// A blank comment ends the current paragraph/bullet/table, but not the enclosing
			// list(s): that is decided by the next non-blank line.
			cur = nil
			continue
		}
		I := ln.indent

		// Lists end at a line that is less indented than the list, or that is at the list's indent
		// but not in its style. Blank lines never end a list.
		for len(lists) > 0 {
			top := lists[len(lists)-1]
			if I < top.listIndent || (I == top.listIndent && !top.matches(ln)) {
				lists = lists[:len(lists)-1]
				continue
			}
			break
		}
		var top *listCtx
		if len(lists) > 0 {
			top = lists[len(lists)-1]
		}

		sb, isStd := stdBullet(ln.rest)
		wb, isWord := wordBullet(ln.rest)
		wordInList := top != nil && I == top.listIndent && isWord &&
			(top.style == "word:" || top.style == "word-")

		// Anything more indented than a whitespace bullet is part of it (no nested bullets or
		// tables), as long as no blank line intervenes.
		wsCont := cur != nil && cur.kind == kBullet && cur.ws && I > cur.indent
		// A bullet marker that is the whole of a word bullet line is not an intro for a nested
		// list, even though it ends in a colon.
		markerLine := false

		switch {
		case wsCont:
			cur.words = append(cur.words, strings.Fields(ln.text)...)
		case isStd: // 1. standard bullets
			newBlock(newBullet(ln, sb, options))
		case wordInList: // 2. word bullets (only inside an intro list)
			b := newBullet(ln, wb, options)
			if wb.bare && wb.style == "word:" && bulletBelow(cl, i) {
				// `Args:` followed by a deeper bullet is a bullet of this list that introduces a
				// nested list, not a marker with content.
				b.ownLine = false
			} else {
				markerLine = wb.bare
			}
			newBlock(b)
		case cur != nil && cur.kind == kBullet && cur.pullable && I > cur.indent:
			// A bare standard marker pulls up the line after it.
			cur.pullable = false
			cur.altLevel = I
			cur.words = append(cur.words, strings.Fields(ln.text)...)
		case cur != nil && cur.kind == kBullet && cur.ownLine && cur.textLevel < 0 && I > cur.indent:
			// First line of content under a marker on its own line: never pulled up, but it sets
			// the level for the rest of the content.
			cur.textLevel = I
			cur.cLead = ln.lead
			cur.words = append(cur.words, strings.Fields(ln.text)...)
		case cur != nil && cur.kind == kBullet && cur.contLevel(I):
			// Continuation of the nearest bullet above.
			cur.words = append(cur.words, strings.Fields(ln.text)...)
		case cur != nil && cur.kind == kTable && I == cur.indent && len(ln.items) == cur.count:
			cur.addRow(ln)
		case cur != nil && cur.kind == kTable && I > cur.indent:
			// Continuation of the last column of the row above.
			last := cur.rows[len(cur.rows)-1]
			last.words = append(last.words, strings.Fields(ln.text)...)
		case len(ln.items) >= 2: // 3. tables
			t := &block{kind: kTable, lead: ln.lead, indent: I, count: len(ln.items)}
			t.addRow(ln)
			newBlock(t)
		case top != nil && top.style == "ws" && I == top.listIndent: // 4. whitespace bullets
			if len(strings.Fields(ln.text)) == 1 && i+1 < len(cl) && !cl[i+1].blank &&
				cl[i+1].indent > I {
				// A single word with deeper content below is a marker on its own line.
				newBlock(&block{
					kind: kBullet, lead: ln.lead, indent: I, marker: ln.text,
					ownLine: true, textLevel: -1, altLevel: -1,
				})
				break
			}
			delta := top.listIndent - top.introIndent
			newBlock(&block{
				kind: kBullet, lead: ln.lead, indent: I,
				contPad: delta, textLevel: I + delta, altLevel: -1, ws: true,
				words: strings.Fields(ln.text),
			})
		case cur != nil && cur.absorbsDeeper(I):
			// A word bullet takes any other line indented beyond its marker (no blank comment
			// between), whatever its exact indent, so that renaming the marker does not orphan the
			// continuation lines. Only reached for lines that are not bullets, not table rows and
			// not the first item of a colon-introduced list, as all of those are matched above. It
			// is reflowed to the bullet's text alignment level.
			cur.words = append(cur.words, strings.Fields(ln.text)...)
		case cur != nil && cur.kind == kProse && cur.indent == I: // 5. prose
			cur.words = append(cur.words, strings.Fields(ln.text)...)
		default:
			newBlock(&block{kind: kProse, lead: ln.lead, indent: I, words: strings.Fields(ln.text)})
		}

		cur.last = i

		// A line ending in a colon, followed (possibly after blank comment lines) by a more
		// indented line, introduces a list. A non-bullet line directly below at the text level of a
		// bullet is a continuation of that bullet instead, so it does not start a list. No list can
		// be nested inside a whitespace bullet, whose deeper lines are all part of it.
		if cur.kind != kTable && !cur.ws && !markerLine && strings.HasSuffix(ln.text, ":") {
			nxt := i + 1
			for nxt < len(cl) && cl[nxt].blank {
				nxt++
			}
			if nxt < len(cl) && cl[nxt].indent > I {
				next := cl[nxt]
				_, nextStd := stdBullet(next.rest)
				continuation := nxt == i+1 && cur.kind == kBullet &&
					cur.contLevel(next.indent) && !nextStd
				if style, ok := listStyleAt(cl, nxt); ok && !continuation {
					lists = append(
						lists,
						&listCtx{introIndent: I, listIndent: next.indent, style: style},
					)
				}
			}
		}
	}
	return blocks
}

func newBullet(ln cline, mi markerInfo, options Options) *block {
	if mi.bare && strings.HasPrefix(mi.style, "word") {
		// `arg:` or `arg -` alone: the marker keeps its own line.
		return &block{
			kind: kBullet, lead: ln.lead, indent: ln.indent, marker: ln.text,
			ownLine: true, textLevel: -1, altLevel: -1, style: mi.style,
		}
	}
	marker := ln.rest[:mi.prefixLen]
	text := ln.rest[mi.prefixLen:]
	if mi.bare {
		marker = strings.TrimRight(marker, " \t") + " "
	}
	cols := displayWidthAt(marker, ln.column, options)
	return &block{
		kind: kBullet, lead: ln.lead, indent: ln.indent,
		marker: marker, contPad: cols, textLevel: ln.indent + cols, altLevel: -1,
		style:    mi.style,
		pullable: mi.bare,
		words:    strings.Fields(text),
	}
}

func (b *block) addRow(ln cline) {
	n := len(ln.items)
	b.rows = append(b.rows, &tableRow{
		cells: ln.items[:n-1],
		seps:  ln.seps,
		words: strings.Fields(ln.items[n-1]),
	})
}

// --------------------------------------------------------------------------- Rendering
// ---------------------------------------------------------------------------

func formatRun(run []Comment, indentStr string, style Style, options Options) []string {
	prefix := indentStr + style.Prefix
	prefixCols := displayWidth(prefix, options)
	var out []string
	for _, b := range scan(parseLines(run, prefixCols, options), options) {
		out = append(out, b.render(prefix, prefixCols, options)...)
	}
	return out
}

func (b *block) render(prefix string, prefixCols int, options Options) []string {
	var out []string
	switch b.kind {
	case kBlank:
		out = append(out, prefix)
	case kLiteral:
		out = append(out, prefix+b.lead+b.words[0])
	case kBanner:
		text := b.words[0]
		if tail := bannerTail(text); tail >= 0 {
			available := options.Width - displayWidth(prefix+b.lead+text[:tail], options)
			if available >= 3 && available < len(text)-tail {
				text = text[:tail+available]
			}
		}
		out = append(out, prefix+b.lead+text)
	case kProse:
		avail := options.Width - prefixCols - b.indent
		for _, l := range wrapText(b.words, avail, avail, options) {
			out = append(out, prefix+b.lead+l)
		}
	case kBullet:
		out = append(out, b.renderBullet(prefix, prefixCols, options)...)
	case kTable:
		out = append(out, b.renderTable(prefix, prefixCols, options)...)
	}
	return out
}

func (b *block) renderBullet(prefix string, prefixCols int, options Options) []string {
	if b.ownLine {
		out := []string{prefix + b.lead + b.marker}
		avail := options.Width - prefixCols - displayWidthAt(b.cLead, prefixCols, options)
		for _, l := range wrapText(b.words, avail, avail, options) {
			out = append(out, prefix+b.cLead+l)
		}
		return out
	}
	if len(b.words) == 0 {
		return []string{prefix + b.lead + strings.TrimRight(b.marker, " \t")}
	}
	firstAvail := options.Width - prefixCols - b.indent - displayWidthAt(
		b.marker,
		prefixCols+b.indent,
		options,
	)
	contAvail := options.Width - prefixCols - b.indent - b.contPad
	contLead := b.lead + spaces(b.contPad)
	var out []string
	for i, l := range wrapText(b.words, firstAvail, contAvail, options) {
		if i == 0 {
			out = append(out, prefix+b.lead+b.marker+l)
		} else {
			out = append(out, prefix+contLead+l)
		}
	}
	return out
}

// tableGap must be at least 2 so rendered columns are recognised as a table.
const tableGap = 2

func (b *block) renderTable(prefix string, prefixCols int, options Options) []string {
	gap := options.TableGap
	if gap < tableGap {
		gap = tableGap
	}
	cols := b.count - 1
	colW := make([]int, cols)
	sum := 0
	for k := 0; k < cols; k++ {
		for _, r := range b.rows {
			if w := displayWidthAt(r.cells[k], prefixCols+b.indent+sum, options) + gap; w > colW[k] {
				colW[k] = w
			}
		}
		sum += colW[k]
	}
	avail := options.Width - prefixCols - b.indent - sum
	if avail < options.MinColWidth {
		avail = options.MinColWidth
	}
	contLead := b.lead + spaces(sum)

	var out []string
	for _, r := range b.rows {
		var sb strings.Builder
		sb.WriteString(prefix)
		sb.WriteString(b.lead)
		column := prefixCols + b.indent
		for k := 0; k < cols; k++ {
			sb.WriteString(r.cells[k])
			sb.WriteString(spaces(colW[k] - displayWidthAt(r.cells[k], column, options)))
			column += colW[k]
		}
		lines := wrapText(r.words, avail, avail, options)
		if len(lines) == 0 {
			lines = []string{""}
		}
		out = append(out, strings.TrimRight(sb.String()+lines[0], " \t"))
		for _, l := range lines[1:] {
			out = append(out, prefix+contLead+l)
		}
	}
	return out
}

// wrapText greedily fills lines of at most firstAvail (first line) and contAvail (other lines)
// columns. Words are never split, so a word wider than the line gets a line of its own. A line is
// never started with a word that would make it look like the start of a new bullet; the break moves
// to another word instead.
func wrapText(words []string, firstAvail, contAvail int, options Options) []string {
	if firstAvail < 1 {
		firstAvail = 1
	}
	if contAvail < 1 {
		contAvail = 1
	}
	var lines []string
	for i := 0; i < len(words); {
		avail := contAvail
		if len(lines) == 0 {
			avail = firstAvail
		}
		j, w := i, 0
		for j < len(words) {
			ww := displayWidth(words[j], options)
			if j > i && w+1+ww > avail {
				break
			}
			if j > i {
				w++
			}
			w += ww
			j++
		}
		if j < len(words) && looksLikeBullet(words, j) {
			k := j - 1
			for k > i && looksLikeBullet(words, k) {
				k--
			}
			if k > i {
				j = k
			} else {
				// Cannot break earlier: keep the marker on this line (overfull).
				j++
				for j < len(words) && looksLikeBullet(words, j) {
					j++
				}
			}
		}
		lines = append(lines, strings.Join(words[i:j], " "))
		i = j
	}
	return lines
}

// looksLikeBullet reports whether a line starting with words[b] would be read as a standard bullet:
// a marker, with or without text after it (a marker alone on a line is a bare bullet).
func looksLikeBullet(words []string, b int) bool {
	_, ok := stdBullet(words[b])
	return ok
}

// --------------------------------------------------------------------------- Helpers
// ---------------------------------------------------------------------------

func spaces(n int) string {
	if n < 0 {
		n = 0
	}
	return strings.Repeat(" ", n)
}

func leadingSpace(s string) string {
	return s[:len(s)-len(strings.TrimLeft(s, " \t"))]
}

func lineIndent(line string, column int) string {
	return leadingSpace(line[:column])
}

func commentIndent(content string) string {
	return leadingSpace(content)
}

// displayWidth measures s starting at column zero.
func displayWidth(s string, options Options) int {
	return displayWidthAt(s, 0, options)
}

// displayWidthAt measures the columns occupied by s starting at column. Tabs advance to the next
// configured tab stop; combining and format characters count as 0, East Asian wide characters and
// emoji as 2, and other printable characters as 1.
func displayWidthAt(s string, column int, options Options) int {
	w := column
	tabWidth := options.TabWidth
	if tabWidth < 1 {
		tabWidth = 1
	}
	for _, r := range s {
		switch {
		case r == '\t':
			w += tabWidth - w%tabWidth
		case r < 0x20 || r == 0x7f:
		case unicode.In(r, unicode.Mn, unicode.Me, unicode.Cf):
		case isWide(r):
			w += 2
		default:
			w++
		}
	}
	return w - column
}

func isWide(r rune) bool {
	switch {
	case r >= 0x1100 && r <= 0x115F,
		r >= 0x2E80 && r <= 0x303E,
		r >= 0x3041 && r <= 0x33FF,
		r >= 0x3400 && r <= 0x4DBF,
		r >= 0x4E00 && r <= 0x9FFF,
		r >= 0xA000 && r <= 0xA4CF,
		r >= 0xAC00 && r <= 0xD7A3,
		r >= 0xF900 && r <= 0xFAFF,
		r >= 0xFE30 && r <= 0xFE4F,
		r >= 0xFF00 && r <= 0xFF60,
		r >= 0xFFE0 && r <= 0xFFE6,
		r >= 0x1F300 && r <= 0x1F64F,
		r >= 0x1F900 && r <= 0x1F9FF,
		r >= 0x20000 && r <= 0x3FFFD:
		return true
	}
	return false
}

// replacementLines gives each replacement line the line ending of the original range (the last new
// line takes the ending of the last original line, so a missing final newline stays missing).
func replacementLines(lines []string, first, last int, replacement []string) []string {
	mid := LineEnding(lines[first])
	if mid == "" {
		mid = "\n"
		if first > 0 {
			if e := LineEnding(lines[first-1]); e != "" {
				mid = e
			}
		}
	}
	end := LineEnding(lines[last])
	for i := range replacement {
		if i == len(replacement)-1 {
			replacement[i] += end
		} else {
			replacement[i] += mid
		}
	}
	return replacement
}

func replaceRange(lines []string, first, last int, replacement []string) []string {
	replacement = replacementLines(lines, first, last, replacement)
	tail := append([]string(nil), lines[last+1:]...)
	return append(append(lines[:first], replacement...), tail...)
}

func ReplaceLine(lines []string, line int, replacement []string, ending string) []string {
	return ReplaceLines(lines, line, line, replacement, ending)
}

func ReplaceLines(
	lines []string,
	firstLine, lastLine int,
	replacement []string,
	ending string,
) []string {
	for i := range replacement {
		replacement[i] += ending
	}
	return append(lines[:firstLine], append(replacement, lines[lastLine+1:]...)...)
}

func LineEnding(line string) string {
	if strings.HasSuffix(line, "\r\n") {
		return "\r\n"
	}
	if strings.HasSuffix(line, "\n") {
		return "\n"
	}
	return ""
}
