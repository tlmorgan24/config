package languages

import (
	cf "github.com/tlmorgan24/config/comment-format/commentformat"
	scan "github.com/tlmorgan24/config/comment-format/scanning"

	"html"
	"strings"
)

// htmlRegions exposes HTML comments and delegates inline JavaScript/CSS bodies to the same scanners
// used for standalone files. Attribute values remain HTML text.
func htmlRegions(input []byte) []cf.Region {
	text := string(input)
	lower := htmlAsciiLower(text)
	out := scan.NewSource(text)
	for i := 0; i < len(text); {
		if strings.HasPrefix(text[i:], "<!--") {
			end := scan.Through(text, i+4, "-->")
			closed := end-i >= len("<!---->") && strings.HasSuffix(text[i:end], "-->")
			body := strings.TrimSpace(text[i+4 : end])
			protected := strings.HasPrefix(htmlAsciiLower(body), "[if") ||
				strings.HasPrefix(body, "#")
			out.Block(i, end, closed, "<!--", "-->", false, protected)
			i = end
			continue
		}
		if text[i] != '<' {
			i++
			continue
		}
		j := i + 1
		if j < len(text) && text[j] == '/' {
			j++
		}
		start := j
		for j < len(text) && (scan.Word(text[j]) || text[j] == '-' || text[j] == ':') {
			j++
		}
		name := lower[start:j]
		if name == "" {
			if strings.HasPrefix(text[i:], "<!") || strings.HasPrefix(text[i:], "<?") {
				i = htmlTagEnd(text, j)
			} else {
				i++
			}
			continue
		}
		closing := i+1 < len(text) && text[i+1] == '/'
		attrs, end, complete := htmlAttributes(text, j)
		i = end
		if !complete {
			return out.Finish()
		}
		if closing {
			continue
		}
		switch name {
		case "plaintext":
			return out.Finish()
		case "script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes":
			end := htmlRawEnd(lower, i, name)
			switch name {
			case "script":
				if htmlInlineJavaScript(attrs) && !htmlLegacyScript(text[i:end]) {
					htmlAppendEmbedded(out, i, end, javascriptRegions([]byte(text[i:end])))
				}
			case "style":
				typ := htmlAsciiLower(strings.Trim(attrs["type"], " \t\r\n\f"))
				if typ == "" || typ == "text/css" {
					htmlAppendEmbedded(out, i, end, cssRegions([]byte(text[i:end])))
				}
			}
			i = end
		}
	}
	return out.Finish()
}

func htmlAsciiLower(text string) string {
	bytes := []byte(text)
	for i, b := range bytes {
		if b >= 'A' && b <= 'Z' {
			bytes[i] = b + 32
		}
	}
	return string(bytes)
}

// Attribute names are case insensitive; the first duplicate wins, and character references in
// values are decoded before deciding which scanner applies.
func htmlAttributes(text string, i int) (map[string]string, int, bool) {
	attrs := map[string]string{}
	for i < len(text) {
		if scan.Space(text[i]) || text[i] == '/' {
			i++
			continue
		}
		if text[i] == '>' {
			return attrs, i + 1, true
		}
		start := i
		for i < len(text) && !scan.Space(text[i]) && text[i] != '/' && text[i] != '>' && text[i] != '=' {
			i++
		}
		if i == start {
			i++
			continue
		}
		name := htmlAsciiLower(text[start:i])
		for i < len(text) && scan.Space(text[i]) {
			i++
		}
		value := ""
		if i < len(text) && text[i] == '=' {
			i++
			for i < len(text) && scan.Space(text[i]) {
				i++
			}
			if i < len(text) && (text[i] == '\'' || text[i] == '"') {
				quote := text[i]
				i++
				start = i
				for i < len(text) && text[i] != quote {
					i++
				}
				value = text[start:i]
				if i < len(text) {
					i++
				}
			} else {
				start = i
				for i < len(text) && !scan.Space(text[i]) && text[i] != '>' {
					i++
				}
				value = text[start:i]
			}
		}
		if _, exists := attrs[name]; !exists {
			attrs[name] = html.UnescapeString(value)
		}
	}
	return attrs, i, false
}

func htmlInlineJavaScript(attrs map[string]string) bool {
	if _, external := attrs["src"]; external {
		return false
	}
	typ, present := attrs["type"]
	if !present && attrs["language"] != "" {
		typ = "text/" + attrs["language"]
	}
	if typ == "" || htmlAsciiLower(typ) == "module" {
		return true
	}
	if present {
		typ = strings.Trim(typ, " \t\r\n\f")
	}
	typ = htmlAsciiLower(typ)
	switch typ {
	case "application/ecmascript",
		"application/javascript",
		"application/x-ecmascript",
		"application/x-javascript",
		"text/ecmascript",
		"text/javascript",
		"text/javascript1.0",
		"text/javascript1.1",
		"text/javascript1.2",
		"text/javascript1.3",
		"text/javascript1.4",
		"text/javascript1.5",
		"text/jscript",
		"text/livescript",
		"text/x-ecmascript",
		"text/x-javascript":
		return true
	}
	return false
}

// HTML closes raw text at an appropriate end tag even inside a JS/CSS string. Script's legacy
// escaped and double-escaped states affect which end tag counts. See
// https://html.spec.whatwg.org/multipage/parsing.html#script-data-state.
func htmlRawEnd(lower string, i int, name string) int {
	state := 0 // Script data, escaped, double escaped
	closing := "</" + name
	boundary := func(end int) bool {
		return end == len(lower) || scan.Space(lower[end]) || lower[end] == '>' || lower[end] == '/'
	}
	for i < len(lower) {
		if name == "script" {
			if state == 0 && strings.HasPrefix(lower[i:], "<!--") {
				state = 1
				i += 4
				continue
			}
			if state != 0 && strings.HasPrefix(lower[i:], "-->") {
				state = 0
				i += 3
				continue
			}
			if state == 1 && strings.HasPrefix(lower[i:], "<script") && boundary(i+7) {
				state = 2
				i += 7
				continue
			}
		}
		if strings.HasPrefix(lower[i:], closing) && boundary(i+len(closing)) {
			if state == 2 {
				state = 1
				i += len(closing)
				continue
			}
			return i
		}
		i++
	}
	return i
}

// Legacy HTML comment wrappers have different JS lexical rules. Preserves those script bodies,
// while still locating their HTML end tags correctly.
func htmlLegacyScript(body string) bool {
	if strings.Contains(body, "<!--") {
		return true
	}
	for line := range strings.SplitSeq(body, "\n") {
		if strings.HasPrefix(strings.TrimLeft(line, " \t\r"), "-->") {
			return true
		}
	}
	return false
}

// Only complete physical comment lines are exposed. Replacing a line containing an opening/closing
// HTML tag would otherwise erase that tag. This also prevents an unterminated embedded comment from
// consuming a closing tag during editing.
func htmlAppendEmbedded(s *scan.Source, start, end int, regions []cf.Region) {
	s.Flush()
	first, _ := s.Position(start)
	last, _ := s.Position(end)
	safe := func(line int) bool { return line > 0 && (end == s.Len() || line+first < last) }
	for _, r := range regions {
		if r.Kind == "line" {
			var lines []cf.Comment
			for _, line := range r.Lines {
				if safe(line.Line) {
					lines = append(lines, line)
				}
			}
			for _, run := range cf.LineRegions(lines, r.Style) {
				s.Append(htmlShiftEmbedded(run, first))
			}
		} else if safe(r.Start.Line) && safe(r.End.Line) {
			s.Append(htmlShiftEmbedded(r, first))
		}
	}
}

func htmlShiftEmbedded(r cf.Region, offset int) cf.Region {
	r.Start.Line += offset
	r.End.Line += offset
	if r.Opening != nil {
		r.Opening.Start.Line += offset
		r.Opening.End.Line += offset
	}
	if r.Closing != nil {
		r.Closing.Start.Line += offset
		r.Closing.End.Line += offset
	}
	for i := range r.Lines {
		r.Lines[i].Line += offset
	}
	if r.Body != nil {
		for i := range r.Body.Lines {
			r.Body.Lines[i].Line += offset
		}
	}
	return r
}

func htmlTagEnd(text string, i int) int {
	for i < len(text) {
		if text[i] == '\'' || text[i] == '"' {
			i = scan.Quoted(text, i, text[i], false, false)
			continue
		}
		if text[i] == '>' {
			return i + 1
		}
		i++
	}
	return i
}
