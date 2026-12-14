// Turns the many ways sources write a creator's name into Habitat's
// authorFirst / authorLast, following library cataloguing convention:
//
//   - a "Last, First" form is trusted for the split ("Gogh, Vincent van" →
//     Vincent van / Gogh; "kates, barbara" → Barbara / Kates)
//   - otherwise the last word is the last name ("Julia Margaret Cameron" →
//     Julia Margaret / Cameron)
//   - life dates, nationalities and notes go: "Rembrandt van Rijn (Dutch,
//     1606–1669)", "Emerson, Ralph Waldo, 1803-1882"
//   - all-lowercase or ALL-CAPS names are capitalised properly, keeping
//     particles like van / de / von lowercase inside a name
//   - groups and attributions stay whole as the last name ("Tibet Oral
//     History and Archive Project", "Follower of Frans Hals")
//   - unknown / anonymous makers are left blank

const PARTICLES = new Set(['van', 'von', 'de', 'der', 'den', 'da', 'di', 'du', 'la', 'le', 'del', 'della', 'des', 'dos', 'das', 'ter', 'ten', 'y', 'e', 'of', 'and', 'the', 'zu', 'af', 'al', 'bin', 'ibn']);
const SUFFIXES = /^(jr\.?|sr\.?|junior|senior|ii|iii|iv)$/i;
const TITLES = /^(lord|lady|sir|dame|saint|st\.?|king|queen|prince|princess|count|countess|baron|duke)\b/i;
const UNKNOWN = /^(unknown|anonymous|anon\.?|various|unidentified|n\/a|none)\b/i;
const ATTRIBUTION = /^(follower|workshop|circle|school|studio|manner|attributed|after|style|copy|imitator)\s+(of|to)?\b/i;
const GROUP_WORDS = /\b(llc|inc|ltd|co\.|company|corporation|society|project|museum|library|church|conference|group|studio|workshop|factory|firm|association|committee|department|university|college|institute|press|records|podcast|show|news|archive|collection|council|club|band|orchestra|ensemble|news)\b/i;

function decode(text) {
  return String(text || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// First name in a list, minus notes: parentheses, life dates, "restored by…".
function clean(raw) {
  let text = decode(String(raw || '').split('\n')[0]);
  text = text.split(/\s{2,}|;|\s+restored by\b|\s+digiti[sz]ation:|\s+uploaded by\b/i)[0];
  text = text.replace(/\([^)]*\)/g, ' ');                       // (Dutch, 1606–1669), (restoration)
  text = text.replace(/,?\s*(?:ca?\.\s*|active\s+|b\.\s*|d\.\s*)?\d{3,4}\s*(?:[-–—/]\s*(?:ca?\.\s*)?\d{0,4})?\s*\??\.?$/i, ''); // , 1803-1882 / 1752-1805.
  text = text.replace(/\s+/g, ' ').replace(/[\s,;:]+$/, '');
  // A final full stop goes after a word ("Church."), but stays after an
  // initial or abbreviation ("Melvyn C.", "Co.", "Jr.").
  if (/\p{L}{4,}\.$/u.test(text)) text = text.slice(0, -1);
  return text.trim();
}

// Capitalise a name that arrived all-lowercase or ALL-CAPS.
function capitalise(name) {
  const hasLower = /[a-zà-ÿ]/.test(name);
  const hasUpper = /[A-ZÀ-Þ]/.test(name);
  if (hasLower && hasUpper) return name; // already mixed case — trust it
  return name.toLowerCase().split(' ').map((word, i) => {
    if (i > 0 && PARTICLES.has(word)) return word;
    return word
      .split('-').map((part) => part
        .replace(/^(mc|mac|o')(\p{L})/u, (_, prefix, letter) => prefix.charAt(0).toUpperCase() + prefix.slice(1) + letter.toUpperCase())
        .replace(/^\p{L}/u, (c) => c.toUpperCase()))
      .join('-')
      .replace(/\.(\p{L})/gu, (_, c) => `.${c.toUpperCase()}`); // initials: "c.m." → "C.M."
  }).join(' ');
}

// Cultures given in place of a maker (e.g. "Ancient Greek") stay whole.
const CULTURE = /^(ancient |classical |late |early )?(greek|roman|egyptian|etruscan|chinese|japanese|korean|persian|islamic|byzantine|maya|mayan|aztec|inca|olmec|moche|celtic|assyrian|babylonian|sumerian|coptic|french|italian|german|english|british|dutch|flemish|spanish|american|indian|african|mexican|peruvian)$/i;

const isGroup = (name) => CULTURE.test(name) || GROUP_WORDS.test(name) || /[:&/]|\s-\s|\d/.test(name) || name.split(' ').length > 5 || ATTRIBUTION.test(name);

// raw: the name as the source gives it. sortForm: a "Last, First" form if the
// source has one (e.g. The Met's artistAlphaSort). → { authorFirst, authorLast }
function personName(raw, { sortForm } = {}) {
  const blank = { authorFirst: '', authorLast: '' };
  const name = capitalise(clean(raw));
  if (!name || UNKNOWN.test(name)) return blank;
  if (isGroup(name) || /\(firm\b/i.test(decode(raw))) {
    // "attributed to Guido Rey" → "Attributed to Guido Rey"
    return { authorFirst: '', authorLast: name.charAt(0).toUpperCase() + name.slice(1) };
  }

  // A sort form without a comma that matches the name means the family name
  // comes first (e.g. The Met's "Kiyohara Yukinobu").
  if (sortForm && !sortForm.includes(',') && clean(sortForm) === clean(raw) && name.includes(' ')) {
    const [family, ...given] = name.split(' ');
    return { authorFirst: given.join(' '), authorLast: family };
  }

  // "Last, First" (from the source's sort form, or the name itself).
  const sorted = sortForm ? capitalise(clean(sortForm)) : name;
  const parts = sorted.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 2) {
    const [left, right] = parts;
    if (SUFFIXES.test(right)) {
      // "Henry Livingston, Jr." → Henry / Livingston Jr.
      const words = left.split(' ');
      return { authorFirst: words.slice(0, -1).join(' '), authorLast: `${words[words.length - 1]} ${right}` };
    }
    if (TITLES.test(right)) return { authorFirst: left, authorLast: right }; // "George Gordon, Lord Byron"
    if (left.split(' ').length <= 3) return { authorFirst: right, authorLast: left }; // inverted
  }

  const words = name.replace(/,/g, '').split(' ');
  // "Willem Hekking jr." / "Moses Cohen de Vries junior": the suffix stays with the last name.
  if (words.length > 2 && SUFFIXES.test(words[words.length - 1])) {
    return { authorFirst: words.slice(0, -2).join(' '), authorLast: words.slice(-2).join(' ') };
  }
  if (words.length === 1) return { authorFirst: '', authorLast: words[0] };
  return { authorFirst: words.slice(0, -1).join(' '), authorLast: words[words.length - 1] };
}

// For showing a maker in Browse results: "Vincent van Gogh".
function displayName(raw, options) {
  const { authorFirst, authorLast } = personName(raw, options);
  return [authorFirst, authorLast].filter(Boolean).join(' ');
}

module.exports = { personName, displayName };
