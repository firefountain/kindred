// Pure helpers shared by the screens. No Vue, no network.

export const EDIT_FIELDS = [
  'type', 'title', 'authors', 'rightToLeft', 'series', 'seriesIndex', 'publisher',
  'language', 'isbn', 'asin', 'tags', 'description',
];

const SOURCES = {
  openLibrary: 'Open Library',
  googleBooks: 'Google Books',
  appleBooks: 'Apple Books',
  wikidata: 'Wikidata',
  libraryOfCongress: 'Library of Congress',
  crossref: 'Crossref',
  isbnDb: 'ISBNdb',
  annasArchive: 'Anna’s Archive',
  'annas-archive': 'Anna’s Archive',
  manual: 'You',
  'Kindred edit': 'You',
  merged: 'Several sources',
  'device filename': 'From the file name',
  'Your shelf': 'From your shelf',
  'metadata.calibre': 'Calibre',
  embedded: 'From the file',
  'embedded EPUB': 'From the file',
};

export function sourceName(source) {
  const id = typeof source === 'object' ? source?.source : source;
  return id ? SOURCES[id] || String(id) : '';
}

export function authorsLine(item) {
  return (item?.authors || []).join(', ');
}

export function formatBytes(bytes) {
  if (!bytes) return '';
  return bytes < 1048576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
}

export function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

export function ago(date, now = Date.now()) {
  const minutes = (new Date(date) - now) / 60_000;
  const [value, unit] = minutes > -60 ? [minutes, 'minute'] : minutes > -1440 ? [minutes / 60, 'hour'] : [minutes / 1440, 'day'];
  return new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(Math.ceil(value) || 0, unit).replace('this minute', 'just now');
}

// Rounded down, so only a finished book says 100%.
export const percentText = share => `${Math.floor(share * 100 + 1e-6)}%`;

export function duration(ms) {
  const minutes = Math.round((ms || 0) / 60_000);
  if (minutes < 60) return minutes ? `${minutes} min` : '';
  return minutes < 600 && minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${Math.round(minutes / 60)} h`;
}

// The last 26 weeks for a calendar, Monday first, ending today.
// `days` is { '2026-12-12': highlights }; a day in it was read on.
export function readingDays(days, today = new Date()) {
  const count = 25 * 7 + (today.getDay() + 6) % 7 + 1;
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - count + 1 + index).toLocaleDateString('sv');
    return { date, read: date in days, marks: days[date] || 0 };
  });
}

export function isFieldChanged(saved, item, field) {
  const value = source => JSON.stringify(source?.[field] ?? '');
  const empty = text => (text === '[]' ? '""' : text);
  return empty(value(saved)) !== empty(value(item));
}

export function changedFields(saved, item) {
  return EDIT_FIELDS.filter(field => isFieldChanged(saved, item, field));
}

export function isMissingDetails(item) {
  return !item.authors?.length || !item.coverUrl || !item.description;
}

export function isOnKindle(shelfItem) {
  return shelfItem.sync?.status === 'sent';
}

const lower = value => String(value || '').toLowerCase();

// The same match the server uses when it clears the shelf's "sent" mark.
export function isOnShelf(kindleItem, shelfItems) {
  return shelfItems.some(item => isOnKindle(item) && lower(item.sync.filename) === lower(kindleItem.fileName));
}

// The Kindle's own entry for a book sent from the shelf, if it is still there.
export function kindleCopy(shelfItem, kindleItems) {
  return (isOnKindle(shelfItem) && kindleItems.find(item => lower(item.fileName) === lower(shelfItem.sync.filename))) || null;
}

// For some books only the .sdr folder with the Kindle's notes can be seen over USB.
export function isKindleFolder(item) {
  return item.sourceKind === 'kindle-package' || /\.sdr$/i.test(item.fileName || '');
}

// Books on the device worth a second look: leftovers, second copies and files
// Kindred could not identify. Each item is listed once, under its first problem.
export function kindleIssues(items, shelfItems = []) {
  const issues = [];
  const seen = new Map();
  // A copy that came from the shelf is the one to keep, so look at it first.
  const books = items.filter(item => item.type === 'book')
    .sort((a, b) => Number(isOnShelf(b, shelfItems)) - Number(isOnShelf(a, shelfItems)));
  for (const item of books) {
    const key = [lower(item.title).trim(), lower(authorsLine(item)), item.format, item.size || 0].join('|');
    if (/^tmp[_ ]/i.test(item.fileName || '')) {
      issues.push({ item, kind: 'leftover', why: 'Looks like a leftover from an earlier copy.' });
    } else if (!item.authors?.length) {
      issues.push({ item, kind: 'unknown', why: `No author${item.coverUrl ? '' : ' or cover'} found.` });
    } else if (seen.has(key)) {
      issues.push({ item, kind: 'duplicate', why: `A second copy${item.size ? `, ${formatBytes(item.size)} each` : ''}.` });
    } else {
      seen.set(key, item);
    }
  }
  return issues;
}

const COMPARE_FIELDS = [
  ['title', 'Title'], ['subtitle', 'Subtitle'], ['authors', 'Authors'], ['series', 'Series'],
  ['seriesIndex', 'Number'], ['isbn', 'ISBN'], ['publisher', 'Publisher'],
  ['language', 'Language'], ['tags', 'Tags'], ['description', 'Description'],
];

const isEmpty = value => value == null || value === '' || (Array.isArray(value) && !value.length);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const baseLanguage = value => { try { return new Intl.Locale(value).language; } catch { return lower(value); } };
// "eng" and "en-US", or "DEADITE Press" and "Deadite Press", are not worth a question.
function agrees(field, a, b) {
  if (isEmpty(a)) return false;
  if (field === 'language') return baseLanguage(a) === baseLanguage(b);
  return field === 'publisher' ? lower(a) === lower(b) : same(a, b);
}

// One row per detail where a source disagrees with the book. The resolver
// protects the book's own values, so the sources' answers are often among a
// decision's rejected candidates rather than its winner.
export function compareRows(book, result) {
  const decisions = new Map((result?.decisions || []).map(decision => [decision.field, decision]));
  const rows = [];
  const answersFor = field => {
    const decision = decisions.get(field);
    return [decision?.winner, ...(decision?.rejected || [])]
      .filter(entry => entry && entry.source !== 'manual' && !isEmpty(entry.value))
      .sort((a, b) => preferred(b) - preferred(a));
    // Apple carries the publisher's own blurb for the book itself.
    function preferred(entry) { return (entry.confidence || 0) + (field === 'description' && entry.source === 'appleBooks' ? 1 : 0); }
  };
  // ISBN, publisher and language describe one edition, so one source supplies
  // all three: whoever knows the book's own ISBN, or else the surest.
  const isbns = answersFor('isbn');
  const edition = (isbns.find(entry => same(entry.value, book.isbn)) || isbns[0])?.source;
  for (const [field, label] of COMPARE_FIELDS) {
    const all = answersFor(field);
    const best = all.find(entry => (!edition || !['isbn', 'publisher', 'language'].includes(field) || entry.source === edition)
      && !agrees(field, book[field], entry.value));
    if (!best) continue;
    rows.push({
      field,
      label,
      current: book[field],
      suggested: best.value,
      source: best.source,
      confidence: best.confidence || 0,
      other: all.find(entry => !same(entry.value, best.value) && !agrees(field, book[field], entry.value)) || null,
      // Fill gaps by default; never replace something the book already has.
      take: isEmpty(book[field]),
    });
  }
  return rows;
}
