const { fenced } = require('./fences');
const { markup: markupLanguages, known } = require('./languages');
const OPEN = { '(': ')', '[': ']', '{': '}' };
const CLOSE = { ')': '(', ']': '[', '}': '{' };
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr']);
const HTML = new Set(['html', 'php', 'handlebars', 'razor', 'vue', 'svelte', 'astro']);
const COMPONENT_MARKUP = new Set(['vue', 'svelte', 'astro']);
const C_STYLE = new Set(['go', 'javascript', 'javascriptreact', 'typescript', 'typescriptreact',
  'jsonc', 'c', 'cpp', 'csharp', 'java', 'rust', 'swift', 'kotlin', 'dart', 'php']);
const HASH = new Set(['python', 'shellscript', 'ruby', 'perl', 'r', 'yaml', 'toml',
  'dockerfile', 'powershell']);
const JS = new Set(['javascript', 'javascriptreact', 'typescript', 'typescriptreact']);
const commentRegions = new WeakMap();

function isEscaped(text, i) {
  let n = 0;
  while (i > n && text[i - n - 1] === '\\') n++;
  return n % 2 === 1;
}

function bracket(text, i, stack, pairs) {
  const c = text[i];
  if (OPEN[c]) stack.push({ c, i });
  else if (CLOSE[c]) {
    for (let k = stack.length - 1; k >= 0; k--) {
      if (stack[k].c === CLOSE[c]) {
        pairs.push([stack[k].i + 1, i]);
        stack.length = k;
        break;
      }
    }
  }
}

function brackets(text, from, to, pairs) {
  const stack = [];
  for (let i = from; i < to; i++) bracket(text, i, stack, pairs);
}

// Returns the end of a string, even when it is unfinished. Its brackets always have their own
// stack; a stray delimiter cannot consume an enclosing code pair.
function quoted(text, from, to, language, multiline, pairs, prose = false) {
  const ch = text[from];
  const triple = language === 'python' && text.slice(from, from + 3) === ch.repeat(3);
  const delimiter = ch.repeat(triple ? 3 : 1);
  const start = from + delimiter.length;
  const raw = ch === '`' && language === 'go';
  const spansLines = multiline || triple || ch === '`' || language === 'shellscript';
  let end = start;
  while (end < to) {
    if (!spansLines && (text[end] === '\n' || text[end] === '\r')) break;
    if (text.startsWith(delimiter, end) && (raw || !isEscaped(text, end))) {
      pairs.push([start, end]);
      brackets(text, start, end, pairs);
      return end + delimiter.length;
    }
    end++;
  }
  // An unmatched apostrophe/quotation mark in prose is ordinary punctuation, rather than an
  // unfinished code string that owns the rest of the region.
  if (prose) return from + delimiter.length;
  brackets(text, start, end, pairs);
  return end;
}

function commentSyntax(language, markup) {
  const lines = [];
  const blocks = [];
  if (C_STYLE.has(language)) { lines.push('//'); blocks.push(['/*', '*/']); }
  if (HASH.has(language) || language === 'php') lines.push('#');
  if (language === 'css' || language === 'scss' || language === 'less') blocks.push(['/*', '*/']);
  if (language === 'scss' || language === 'less') lines.push('//');
  if (language === 'sql') { lines.push('--'); blocks.push(['/*', '*/']); }
  if (language === 'lua') { lines.push('--'); blocks.push(['--[[', ']]']); }
  if (language === 'ini') lines.push(';', '#');
  if (markup) blocks.push(['<!--', '-->']);
  if (language === 'javascriptreact' || language === 'typescriptreact') blocks.push(['{/*', '*/}']);
  return { lines, blocks };
}

function lineEnd(text, from, to) {
  const end = text.indexOf('\n', from);
  return end < 0 || end > to ? to : end;
}

// Replaces continuation markers with spaces in a local copy, preserving every document offset. An
// unmarked line (including an empty one) ends the region.
function lineComment(text, from, to, marker) {
  let end = lineEnd(text, from, to);
  let body = text.slice(from + marker.length, end);
  while (end < to) {
    const nextEnd = lineEnd(text, end + 1, to);
    const next = text.slice(end + 1, nextEnd);
    const indent = next.match(/^[\t ]*/)[0].length;
    if (!next.startsWith(marker, indent)) break;
    body += '\n' + ' '.repeat(indent + marker.length) + next.slice(indent + marker.length);
    end = nextEnd;
  }
  return { start: from + marker.length, end, body };
}

// Tags are scanned rather than matched with a flat regex so nested JSX expressions and `>` inside
// quoted attributes do not end the opening tag early.
function tagAt(text, from, to) {
  const head = text.slice(from, to).match(/^<(\/?)([A-Za-z][\w:.-]*)(?=[\s/>])/);
  const fragment = text.startsWith('<>', from) || text.startsWith('</>', from);
  if (!head && !fragment) return null;
  if (fragment) return { name: '', closing: text[from + 1] === '/', self: false,
    end: from + (text[from + 1] === '/' ? 3 : 2) };
  let depth = 0;
  let quote = null;
  for (let i = from + head[0].length; i < to; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote && !isEscaped(text, i)) quote = null;
    } else if (ch === '"' || ch === "'" || (depth && ch === '`')) quote = ch;
    else if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === '>' && depth === 0) return {
      name: head[2], closing: Boolean(head[1]), self: text[i - 1] === '/', end: i + 1,
    };
    else if (ch === '<' && depth === 0) return null;
  }
  return null;
}

function regexEnd(text, from, to) {
  let inClass = false;
  for (let i = from + 1; i < to && text[i] !== '\n'; i++) {
    if (isEscaped(text, i)) continue;
    if (text[i] === '[') inClass = true;
    else if (text[i] === ']') inClass = false;
    else if (text[i] === '/' && !inClass) {
      while (i + 1 < to && /[a-z]/i.test(text[i + 1])) i++;
      return i + 1;
    }
  }
  return null;
}

function findPairs(text, language = 'plaintext', markup = false) {
  if (language === 'markdown') {
    const pairs = [], regions = [];
    function append(start, end, id) {
      const part = findPairs(text.slice(start, end), id, markupLanguages.has(id));
      pairs.push(...part.map(p => p.map(n => n + start)));
      regions.push(...(commentRegions.get(part) || []).map(r => ({ ...r,
        start: r.start + start, end: r.end + start,
        contentStart: r.contentStart + start, contentEnd: r.contentEnd + start,
      })));
    }
    let start = 0;
    for (const fence of fenced(text)) {
      append(start, fence.start, 'plaintext');
      const id = known.has(fence.language) && fence.language !== 'markdown'
        ? fence.language : 'plaintext';
      append(fence.body, fence.end, id);
      start = fence.after;
    }
    append(start, text.length, 'plaintext');
    commentRegions.set(pairs, regions);
    return pairs;
  }
  const pairs = [];
  const regions = [];
  commentRegions.set(pairs, regions);
  const syntax = commentSyntax(language, markup);

  const rawSyntax = { script: commentSyntax('javascript', false),
    style: commentSyntax('css', false) };
  function scan(source, from, to, comments, inComment = false, offset = 0, attributes = false) {
    const local = [];
    const stack = [];
    const tags = [];
    let rawTag = null;
    const rawClose = { script: /^<\/script\s*>/i, style: /^<\/style\s*>/i };
    for (let i = from; i < to;) {
      const ch = source[i];
      // HTML script/style contents are raw text, so apparent tags in their strings or comparisons
      // cannot become element-content pairs.
      const tagAllowed = !rawTag || (ch === '<' && rawClose[rawTag].test(source.slice(i)));
      const currentSyntax = rawTag ? rawSyntax[rawTag] : syntax;

      if (comments) {
        const block = currentSyntax.blocks.find(([start]) => source.startsWith(start, i));
        const line = !block && currentSyntax.lines.find((marker) => source.startsWith(marker, i) &&
          !isEscaped(source, i) &&
            !(language === 'shellscript' && i > 0 && !/[\s;(&|]/.test(source[i - 1])));
        if (block || line) {
          // Skip comments in code while scanning their contents with fresh stacks. Remember their
          // bounds so expansion inside stays local.
          if (block) {
            const start = i + block[0].length;
            let end = source.indexOf(block[1], start);
            if (end < 0 || end > to) end = to;
            regions.push({ start: i + offset, end: Math.min(to, end + block[1].length) + offset,
              contentStart: start + offset, contentEnd: end + offset, includeEnd: end === to });
            scan(source, start, end, false, true, offset);
            i = Math.min(to, end + block[1].length);
          } else {
            const region = lineComment(source, i, to, line);
            regions.push({ start: i + offset, end: region.end + offset,
              contentStart: region.start + offset,
                contentEnd: region.end + offset, includeEnd: true });
            scan(region.body, 0, region.body.length, false, true, offset + region.start);
            i = region.end;
          }
          continue;
        }
      }

      if (markup && tagAllowed && ch === '<') {
        const tag = tagAt(source, i, to);
        if (tag) {
          const html = HTML.has(language);
          const component = COMPONENT_MARKUP.has(language) && /^[A-Z]/.test(tag.name);
          const name = html && !component ? tag.name.toLowerCase() : tag.name;
          if (tag.closing) {
            for (let k = tags.length - 1; k >= 0; k--) {
              if (tags[k].name === name) {
                local.push([tags[k].end, i]);
                tags.length = k;
                break;
              }
            }
            rawTag = null;
          } else if (!tag.self && !(html && !component && VOID.has(name))) {
            tags.push({ name, end: tag.end });
            if (html && (name === 'script' || name === 'style')) rawTag = name;
          }
          // Attribute punctuation still participates, isolated from tag text.
          scan(source, i + (tag.closing ? 2 : 1) + tag.name.length,
            tag.end - 1, comments, inComment, offset, true);
          i = tag.end;
          continue;
        }
      }

      if ((ch === '"' || ch === "'" || ch === '`') && !isEscaped(source, i)) {
        const prose = inComment || language === 'markdown' || language === 'plaintext' ||
          (markup && !attributes && !JS.has(language) && !rawTag);
        if (prose && ch === "'" && /\w/.test(source[i - 1] || '')
          && /\w/.test(source[i + 1] || '')) {
          i++;
          continue;
        }
        // In markup text, a stray quote must not swallow the next actual tag.
        const nextTag = prose && !inComment && markup ? source.indexOf('<', i + 1) : -1;
        i = quoted(source, i, nextTag >= 0 ? Math.min(to, nextTag) : to,
          language, inComment, local, prose);
        continue;
      }
      // Avoid interpreting `//`, `/*`, quotes or brackets inside a JS regex as code. This is a
      // lexical heuristic, not a JavaScript grammar parser.
      if (!inComment && (JS.has(language) || rawTag === 'script') && ch === '/') {
        const before = source.slice(from, i).trimEnd();
        if (!before || /[=(:,!&|?;{\[\n]$/.test(before)
          || /\b(return|throw|case|yield|typeof|void|delete)$/.test(before)) {
          const end = regexEnd(source, i, to);
          if (end) { i = end; continue; }
        }
      }
      bracket(source, i, stack, local);
      i++;
    }
    for (const [start, end] of local) pairs.push([start + offset, end + offset]);
  }

  scan(text, 0, text.length, true);
  return pairs;
}

// Every range excludes its delimiters. Equal ranges are skipped so repeated expansion always makes
// progress, with no intermediate delimiter selection.
function enclosing(pairs, a, b) {
  const region = (commentRegions.get(pairs) || []).find(r =>
    r.start <= a && b <= r.end && (a < r.end || r.includeEnd));
  let best = null;
  for (const p of pairs) {
    if (region && (p[0] < region.contentStart || p[1] > region.contentEnd)) continue;
    if (p[0] <= a && p[1] >= b && (p[0] < a || p[1] > b) &&
        (!best || p[1] - p[0] < best[1] - best[0])) best = p;
  }
  return best;
}

module.exports = { findPairs, enclosing };
