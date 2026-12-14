// Shared by the renderer (filters, Organize preview) and the main process
// (Organize reads years from it) — hence .mjs in shared/.
//
// Turns free-form date text from metadata into a span of time, at whatever
// precision was written: century > decade > year > season > month > day.
//
//   "20th century"     → 1900 – 2000        "late 1960s"     → 1967 – 1970
//   "1962"             → 1962 – 1963        "Summer 1962"    → Jun 1962 – Sep 1962
//   "March 1962"       → Mar 1962 – Apr     "March 20, 1962" → that day
//   "1960–1970"        → 1960 – 1971        "c. 2014", "circa 2014" → 2014
//   "500 BC"           → -500 – -499        "2014-03-20", "2014-03" (ISO)
//
// Spans are { start, end } in decimal years, end exclusive (1962.5 is the
// middle of 1962). Returns null when nothing date-like is found.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Northern-hemisphere seasons: [first month, months long]. Winter runs Dec → Feb.
const SEASONS = { spring: [2, 3], summer: [5, 3], autumn: [8, 3], fall: [8, 3], winter: [11, 3] };
const ORDINAL_WORDS = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17,
  eighteenth: 18, nineteenth: 19, twentieth: 20, 'twenty-first': 21, 'twenty first': 21,
};

// A calendar moment as a decimal year (month 0-based, day 1-based).
export function decimalYear(year, month = 0, day = 1) {
  const start = Date.UTC(year, 0, 1);
  const next = Date.UTC(year + 1, 0, 1);
  return year + (Date.UTC(year, month, day) - start) / (next - start);
}

const span = (start, end) => ({ start, end });
const monthIndex = (word) => MONTHS.indexOf(word.slice(0, 3).toLowerCase());

// "early" / "mid" / "late" narrow a span to its first, middle or last third.
function qualify(result, qualifier) {
  if (!result || !qualifier) return result;
  const third = (result.end - result.start) / 3;
  if (qualifier === 'early') return span(result.start, result.start + third);
  if (qualifier.startsWith('mid')) return span(result.start + third, result.end - third);
  return span(result.end - third, result.end); // late
}

export function parseDateInterval(input) {
  let text = String(input || '').toLowerCase().trim();
  if (!text) return null;
  // "c." / "ca." mean circa only before a number ("19th c." is a century).
  text = text.replace(/\b(?:c\.|ca\.)\s*(?=\d)|\b(?:circa|approx\.?|about|around)\s*/g, '').replace(/[~?]/g, '').trim();

  const era = /\b(bce?|b\.c\.e?\.?)\b/.test(text) ? -1 : 1;
  text = text.replace(/\b(bce?|ce|ad|b\.c\.e?\.?|a\.d\.)\b/g, '').trim();
  const qualifierMatch = /\b(early|mid|middle|late)[\s-]+/.exec(text);
  const qualifier = qualifierMatch?.[1];
  if (qualifierMatch) text = text.replace(qualifierMatch[0], '');

  // Century: "20th century", "19th c.", "twentieth century"
  let m = /(\d{1,2})(?:st|nd|rd|th)\s*(?:century|cent\.?|c\.?)(?![a-z])/.exec(text);
  const word = Object.keys(ORDINAL_WORDS).find((w) => text.includes(`${w} century`));
  if (m || word) {
    const n = m ? Number(m[1]) : ORDINAL_WORDS[word];
    const result = era > 0 ? span((n - 1) * 100, n * 100) : span(-n * 100, -(n - 1) * 100);
    return qualify(result, qualifier);
  }

  // Range of years: "1960–1970", "1960 - 1970", "1960 to 1970"
  // ("2014-03" also matches, but as a range it would run backwards — so it
  // falls through to the ISO month below.)
  m = /\b(\d{3,4})\s*(?:–|—|-|to)\s*(\d{2,4})\b/.exec(text);
  if (m) {
    const from = Number(m[1]);
    let to = Number(m[2]);
    if (m[2].length === 2) to = Math.floor(from / 100) * 100 + to; // "1960-75"
    if (to >= from) return span(from * era, (to + 1) * era);
  }

  // Decade: "1960s", "the 1960's"
  m = /\b(\d{3})0'?s\b/.exec(text);
  if (m) return qualify(span(Number(m[1]) * 10, Number(m[1]) * 10 + 10), qualifier);

  // ISO: 2014-03-20, 2014-03, 2014/03/20
  m = /\b(\d{4})[-/](\d{1,2})(?:[-/](\d{1,2}))?\b/.exec(text);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]) - 1;
    if (month >= 0 && month < 12) {
      if (m[3]) return span(decimalYear(year, month, Number(m[3])), decimalYear(year, month, Number(m[3]) + 1));
      return span(decimalYear(year, month), decimalYear(year, month + 1));
    }
  }

  const yearMatch = /\b(\d{1,4})\b(?!\s*(?:st|nd|rd|th))/g;
  const years = [...text.matchAll(yearMatch)].map((x) => Number(x[1])).filter((y) => y > 31 || /\d{3,}/.test(String(y)));
  const year = years.length ? years[years.length - 1] * era : null;

  // Season: "summer 1962", "winter of 1962"
  const season = Object.keys(SEASONS).find((s) => new RegExp(`\\b${s}\\b`).test(text));
  if (season && year !== null) {
    const [first, length] = SEASONS[season];
    return span(decimalYear(year, first), decimalYear(year, first + length));
  }

  // Month (optionally with a day): "March 20, 1962", "20 March 1962", "Mar 1962"
  const monthWord = (text.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/) || [])[1];
  if (monthWord && year !== null) {
    const month = monthIndex(monthWord);
    const day = (/\b(\d{1,2})(?:st|nd|rd|th)?\b/.exec(text.replace(String(Math.abs(year)), '')) || [])[1];
    if (day && Number(day) >= 1 && Number(day) <= 31) {
      return span(decimalYear(year, month, Number(day)), decimalYear(year, month, Number(day) + 1));
    }
    return span(decimalYear(year, month), decimalYear(year, month + 1));
  }

  // A bare year
  if (year !== null) return qualify(span(year, year + 1), qualifier);
  return null;
}

// Readable label for a slider position, at the precision the slider uses.
export function formatDecimalYear(value, step) {
  const year = Math.floor(value);
  const label = year < 0 ? `${-year} BC` : String(year);
  if (step >= 1) return label;
  const month = Math.min(11, Math.floor((value - year) * 12 + 1e-6));
  return `${MONTHS[month][0].toUpperCase()}${MONTHS[month].slice(1)} ${label}`;
}
