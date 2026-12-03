class CommentEngine {
  constructor(formatter, languageFor) {
    Object.assign(this, { formatter, languageFor, analyses: new Map() });
  }

  async run(document, request) {
    const language = this.languageFor(document);
    if (!language) return null;
    const result = await this.formatter.run(document, {
      ...request, scanner: language.scanner, blockComments: language.blockComments,
    });
    if (result?.error) throw new Error(result.error);
    return result;
  }

  analyze(document, options, lines = []) {
    const language = this.languageFor(document);
    if (!language) return Promise.resolve(null);
    const tabWidth = Number(options?.tabSize) || language.tabWidth;
    const blockComments = language.blockComments;
    const previous = this.analyses.get(document);
    const covered = previous && (previous.all || (lines.length && lines.every((line) =>
      previous.lines.includes(line) || previous.ranges?.some((range) =>
        line >= range.start.line && line <= range.end.line))));
    if (covered && previous?.version === document.version && previous.language === language &&
      previous.tabWidth === tabWidth) {
      return previous.promise;
    }
    const version = document.version;
    const state = {
      version, language, tabWidth, lines, all: !lines.length, key: previous?.key || {},
    };
    state.promise = this.formatter.run(state.key, {
      operation: "analyze", lines, blockComments, scanner: language.scanner,
      source: document.getText(),
      width: language.width, tabWidth, minColWidth: language.minColWidth,
      tableGap: language.tableGap,
    }).then((result) => {
      if (result?.error) throw new Error(result.error);
      const current = this.analyses.get(document) === state && document.version === version &&
        this.languageFor(document) === language && !document.isClosed;
      if (current) state.ranges = result?.ranges;
      return current ? result : null;
    }).catch((error) => {
      if (this.analyses.get(document) === state) this.analyses.delete(document);
      throw error;
    });
    this.analyses.set(document, state);
    return state.promise;
  }

  // Clipboard requests must not be coalesced with typing or navigation requests. Each command
  // owns its queue slot and checks its editor snapshot before applying the result.
  async clipboard(document) {
    const language = this.languageFor(document);
    if (!language) return null;
    return this.clipboardText(document.getText(), language.scanner);
  }

  async clipboardText(source, scanner) {
    const result = await this.formatter.run({}, { operation: "clipboard", source, scanner });
    if (result?.error) throw new Error(result.error);
    return result;
  }

  close(document) { this.analyses.delete(document); }
  reset() { this.analyses.clear(); }
  dispose() { this.reset(); }
}
module.exports = { CommentEngine };
