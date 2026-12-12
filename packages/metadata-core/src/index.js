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
  isbnDb: 620,
  libraryOfCongress: 600,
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

