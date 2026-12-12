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

export function normalizeIsbn(value) {
  const candidate = String(value ?? '').replace(/[^0-9X]/gi, '').toUpperCase();
  return /^(?:\d{9}[\dX]|97[89]\d{10})$/.test(candidate) ? candidate : '';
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

