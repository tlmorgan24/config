// The annotation occupies exactly five eight-character columns, including its spacing.
const COLUMN_WIDTH = 40;
const MESSAGE_WIDTH = COLUMN_WIDTH - 6;
const commitColours = ['#89b4fa', '#a6e3a1', '#f9e2af', '#f5c2e7', '#94e2d5', '#fab387'];
const uncommittedColour = '#9399b2';
const uncommittedMessage = '-- uncommitted --';
// Light-theme age scale: newest is darkest. Reverse it for dark themes.
const ageColours = [
  '#54230d',
  '#70300f',
  '#8d3c11',
  '#a24510',
  '#b85010',
  '#eb670f',
  '#f68c41',
  '#fbaf74',
  '#ffcfaa',
  '#ffe7d1',
];

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function ageRange(lines, now = Date.now()) {
  let youngest = Infinity;
  let oldest = -Infinity;

  for (const line of lines) {
    if (!line || /^0+$/.test(line.commit)) {
      continue;
    }
    const days = ageDays(line, now);

    youngest = Math.min(youngest, days);
    oldest = Math.max(oldest, days);
  }

  return {
    youngest: Number.isFinite(youngest) ? youngest : 0,
    oldest: Number.isFinite(oldest) ? oldest : 0,
  };
}

function ageDays(line, now) {
  if (/^0+$/.test(line.commit)) {
    return 0;
  }
  const seconds = Number(line['committer-time'] || line['author-time']);

  return Number.isFinite(seconds) ? Math.max(0, (now / 1000 - seconds) / 86400) : 0;
}

function relativeDate(days) {
  if (days < 1 / 24) {
    return 'now';
  }
  if (days < 1) {
    return `${Math.floor(days * 24)}h`;
  }
  if (days < 7) {
    return `${Math.floor(days)}d`;
  }
  if (days < 30) {
    return `${Math.floor(days / 7)}w`;
  }
  if (days < 365) {
    return `${Math.min(11, Math.floor(days / 30))}m`;
  }

  return `${Math.floor(days / 365)}y`;
}

function formatLine(line, previous, now = Date.now(), range) {
  const uncommitted = /^0+$/.test(line.commit);
  const days = ageDays(line, now);
  const span = range ? range.oldest - range.youngest : 0;
  const age = uncommitted
    ? null
    : span <= 0
      ? 0
      : Math.max(
          0,
          Math.min(
            ageColours.length - 1,
            Math.round(((days - range.youngest) / span) * (ageColours.length - 1)),
          ),
        );
  const colour = uncommitted ? null : parseInt(line.commit.slice(0, 6), 16) % commitColours.length;

  if (previous?.commit === line.commit && previous.historicalRevision === line.historicalRevision) {
    return { label: '\u00a0'.repeat(COLUMN_WIDTH), colour, age };
  }
  const message = uncommitted ? uncommittedMessage : line.summary || '';
  const time = uncommitted ? '' : relativeDate(days);
  // Reserve two cells for non-Latin graphemes so wide text and emoji cannot spill into code.
  const segments = [...segmenter.segment(message.replace(/\s+/gu, ' '))].map(
    (item) => item.segment,
  );
  const cells = (text) => (/^[\x20-\x7e\u00a0-\u024f]*$/u.test(text) ? 1 : 2);
  const total = segments.reduce((sum, text) => sum + cells(text), 0);
  let truncated = '';
  let used = 0;
  const limit = total > MESSAGE_WIDTH ? MESSAGE_WIDTH - 1 : MESSAGE_WIDTH;

  for (const segment of segments) {
    if (used + cells(segment) > limit) {
      break;
    }
    truncated += segment;
    used += cells(segment);
  }

  if (total > MESSAGE_WIDTH) {
    truncated += '…';
    used++;
  }
  const padded = truncated + ' '.repeat(MESSAGE_WIDTH - used);

  return {
    // Non-breaking spaces preserve the empty continuation column in the editor renderer.
    label: `${time.padStart(3)} ${padded}  `.replace(/ /g, '\u00a0'),
    colour,
    age,
  };
}

module.exports = {
  COLUMN_WIDTH,
  commitColours,
  uncommittedColour,
  uncommittedMessage,
  ageColours,
  relativeDate,
  formatLine,
  ageRange,
};
