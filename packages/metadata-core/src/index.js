const TEXT_FIELDS = [
  'title',
  'subtitle',
  'publisher',
  'language',
  'description',
  'series',
  'isbn',
  'asin',
];

const ARRAY_FIELDS = ['authors', 'tags', 'collections'];

export const DEFAULT_PROVIDER_PRIORITY = {
  manual: 1000,
  embedded: 900,
  calibreImport: 800,
  openLibrary: 700,
  googleBooks: 650,
  storygraph: 600,
  appleBooks: 640,
  isbnDb: 620,
  libraryOfCongress: 600,
  wikidata: 590,
  crossref: 550,
  'annas-archive': 400,
  'annas-metadata': 400,
  filename: 100,
  unknown: 0,
};

function cleanText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function unique(values) {
  return [...new Set((Array.isArray(values) ? values : [values])
    .map(cleanText)
    .filter(Boolean))];
}

export function isValidIsbn10(value) {
  const candidate = String(value ?? '').toUpperCase();
  if (!/^\d{9}[\dX]$/.test(candidate)) return false;
  let sum = 0;
  for (let index = 0; index < 10; index += 1) {
    const digit = candidate[index] === 'X' ? 10 : Number(candidate[index]);
    sum += digit * (10 - index);
  }
  return sum % 11 === 0;
}

export function isValidIsbn13(value) {
  const candidate = String(value ?? '');
  if (!/^97[89]\d{10}$/.test(candidate)) return false;
  let sum = 0;
  for (let index = 0; index < 13; index += 1) {
    sum += Number(candidate[index]) * (index % 2 ? 3 : 1);
  }
  return sum % 10 === 0;
}

/**
 * Strip separators and return a checksum-valid ISBN-10 or ISBN-13 (uppercase
 * X), or '' when the value is not a valid ISBN.
 */
export function normalizeIsbn(value) {
  const candidate = String(value ?? '').replace(/[^0-9X]/gi, '').toUpperCase();
  if (candidate.length === 10) return isValidIsbn10(candidate) ? candidate : '';
  if (candidate.length === 13) return isValidIsbn13(candidate) ? candidate : '';
  return '';
}

/** Convert a valid ISBN-10 to its ISBN-13 (978 prefix); '' when invalid. */
export function isbn10To13(value) {
  const isbn10 = normalizeIsbn(value);
  if (isbn10.length !== 10) return '';
  const body = `978${isbn10.slice(0, 9)}`;
  let sum = 0;
  for (let index = 0; index < 12; index += 1) {
    sum += Number(body[index]) * (index % 2 ? 3 : 1);
  }
  return `${body}${(10 - (sum % 10)) % 10}`;
}

/** Normalize any valid ISBN (10 or 13) to ISBN-13; '' when invalid. */
export function toIsbn13(value) {
  const isbn = normalizeIsbn(value);
  return isbn.length === 10 ? isbn10To13(isbn) : isbn;
}

export function normalizeLanguage(value) {
  return cleanText(value).toLowerCase().replace('_', '-');
}

export function normalizeMetadata(input = {}) {
  const normalized = {
    title: cleanText(input.title),
    subtitle: cleanText(input.subtitle),
    authors: unique(input.authors ?? input.author ?? []),
    series: cleanText(input.series),
    seriesIndex:
      input.seriesIndex == null || input.seriesIndex === ''
        ? null
        : Number.isFinite(Number(input.seriesIndex))
          ? Number(input.seriesIndex)
          : null,
    publisher: cleanText(input.publisher),
    language: normalizeLanguage(input.language),
    isbn: normalizeIsbn(input.isbn),
    asin: cleanText(input.asin).toUpperCase(),
    description: cleanText(input.description),
    tags: unique(input.tags ?? input.subjects ?? []),
    collections: unique(input.collections ?? []),
    identifiers: { ...(input.identifiers ?? {}) },
    cover: input.cover ?? null,
  };

  if (normalized.isbn) normalized.identifiers.isbn = normalized.isbn;
  if (normalized.asin) normalized.identifiers.amazon = normalized.asin;

  return normalized;
}


/** Audiobook editions share a book's title and author but not its details. */
export function isAudioEdition({ format = '', publisher = '' } = {}) {
  return /audio|cassette|\bmp3\b|compact disc|\bcd\b/i.test(format)
    || /\baudio|audible|books on tape|tantor|recorded books|brilliance/i.test(publisher);
}

// Catalogue housekeeping that says nothing about the book.
const JUNK_TAG = /[:=]|reading level|staff picks|long now|new york times|accessible book|protected daisy|in library|fictitious character|large type/i;

/** Drop catalogue housekeeping and shorten "Fiction, fantasy, epic" to "Fantasy". */
export function cleanTags(tags = []) {
  const seen = new Map();
  for (const tag of unique(tags)) {
    if (JUNK_TAG.test(tag)) continue;
    const parts = tag.split(/\s*,\s*|\s+[-/]\s+/).filter(Boolean);
    const name = /^fiction$/i.test(parts[0]) && parts[1] && !/^general$/i.test(parts[1]) ? parts[1]
      : parts.filter(part => !/^general$/i.test(part)).join(', ');
    const key = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
    if (name && !seen.has(key)) seen.set(key, name[0].toUpperCase() + name.slice(1));
  }
  return [...seen.values()];
}

/** The searchable title inside a file name or a messy stored title. */
export function cleanLookupTitle(value = '', authors = []) {
  const normalized = text => String(text).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const words = text => normalized(text).split(' ').sort().join(' ');
  const original = String(value)
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/^tmp[_ ]+/i, '')
    .replace(/[_ ][0-9a-f]{8}-[0-9a-f-]{27,}$/i, '')
    .replace(/[_ ][0-9a-f]{32}$/i, '')
    .replace(/[_ ]B0[0-9A-Z]{8}$/, '')
    .replace(/\[[0-9.]+\]/g, ' ')
    .replace(/\([^)]*book\s*\d+[^)]*\)/gi, ' ')
    .replace(/:\s*a novel$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const writers = authors.map(words);
  const chunks = [];
  for (const chunk of original.split(/\s+-\s+/).map(text => text.trim())) {
    if (!normalized(chunk) || chunks.some(existing => normalized(existing) === normalized(chunk))) continue;
    chunks.push(chunk);
  }
  const titles = chunks.filter(chunk => !writers.includes(words(chunk)));
  const kept = titles.length ? titles : chunks;
  if (kept.length > 1 && /^star wars\b/i.test(kept[0]) && kept.at(-1).length > 4) return kept.at(-1);
  return kept.join(' - ') || original;
}

/** Readable text from an HTML description, keeping paragraph breaks. */
export function plainText(value = '') {
  return String(value)
    .replace(/<\/?(?:i|b|em|strong|span|u|a)\b[^>]*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (match, hex, dec) => {
      const code = hex ? parseInt(hex, 16) : Number(dec);
      return code === 160 ? ' ' : code <= 0x10ffff ? String.fromCodePoint(code) : match;
    })
    .replace(/\s+\n/g, '\n')
    .replace(/\n\s+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}
