import { normalizeMetadata } from '@kindred/metadata-core';
import { defineMetadataPlugin } from '@kindred/plugin-core';

const DEFAULT_BASE_URL = 'https://api2.isbndb.com';

function cleanArray(value) {
  return [...new Set(
    (Array.isArray(value) ? value : value ? [value] : [])
      .map(item => String(item).trim())
      .filter(Boolean),
  )];
}

function stripMarkup(value = '') {
  return String(value).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function buildIsbndbSearchUrl(query = {}, options = {}) {
  const baseUrl = options.baseUrl || DEFAULT_BASE_URL;
  const isbn = String(query.isbn || '').replace(/[^0-9X]/gi, '');
  if (isbn) return new URL(`/book/${encodeURIComponent(isbn)}`, baseUrl);

  const title = String(query.title || '').trim();
  // Nothing to look up: /books/ with an empty title is not a valid request.
  if (!title) return null;
  const url = new URL(`/books/${encodeURIComponent(title)}`, baseUrl);
  url.searchParams.set('pageSize', String(Math.max(1, Math.min(Number(options.limit) || 10, 20))));
  url.searchParams.set('column', 'title');
  return url;
}

export function mapIsbndbBook(book = {}) {
  const subtitle = book.title_long && book.title_long !== book.title ? book.title_long : '';
  const metadata = normalizeMetadata({
    title: book.title,
    subtitle,
    authors: cleanArray(book.authors),
    publisher: book.publisher,
    language: book.language,
    description: stripMarkup(book.synopsis || book.overview || ''),
    isbn: book.isbn13 || book.isbn || '',
    tags: cleanArray(book.subjects),
    cover: book.image ? { url: book.image, source: 'isbnDb' } : null,
  });

  return {
    id: book.isbn13 || book.isbn || book.title || metadata.title,
    providerId: 'isbnDb',
    confidence: calculateIsbndbConfidence(book),
    metadata,
    evidence: {
      isbn: (book.isbn13 || book.isbn) ? ['ISBNdb exact catalogue record'] : [],
    },
    raw: book,
  };
}

export function calculateIsbndbConfidence(book = {}) {
  let score = 0.5;
  if (book.title) score += 0.1;
  if (cleanArray(book.authors).length) score += 0.1;
  if (book.isbn13 || book.isbn) score += 0.2;
  if (book.image) score += 0.05;
  return Math.min(1, Number(score.toFixed(3)));
}

export function createIsbndbPlugin(options = {}) {
  const transport = options.fetch || globalThis.fetch;
  if (typeof transport !== 'function') {
    throw new TypeError('ISBNdb provider requires fetch().');
  }
  const apiKey = options.apiKey || process.env.ISBNDB_API_KEY || '';

  async function search(query, context = {}) {
    // ISBNdb is a paid API; without a key the provider is inert rather than erroring.
    if (!apiKey) return [];
    const url = buildIsbndbSearchUrl(query, options);
    if (!url) return [];

    const controller = new AbortController();
    const timeoutMs = Number(context.timeoutMs || options.timeoutMs) || 8000;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await transport(url, {
        headers: { Accept: 'application/json', Authorization: apiKey },
        signal: controller.signal,
      });
      // ISBNdb answers 404 for an unknown ISBN / no title hits: that is "no
      // results", not a provider failure.
      if (response.status === 404) return [];
      if (!response.ok) throw new Error(`ISBNdb request failed with status ${response.status}.`);
      const payload = await response.json();
      const books = payload.books || (payload.book ? [payload.book] : []);
      return books
        .map(mapIsbndbBook)
        .filter(result => result.metadata.title);
    } catch (error) {
      if (error.name === 'AbortError') throw new Error(`ISBNdb request timed out after ${timeoutMs}ms.`);
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function enrich(book, context = {}) {
    const metadata = book.metadata || book;
    const results = await search({
      title: metadata.title,
      isbn: metadata.isbn,
    }, { ...context, timeoutMs: context.timeoutMs || options.timeoutMs });
    return results[0] || null;
  }

  return defineMetadataPlugin({
    id: 'isbnDb',
    priority: Number(options.priority) || 620,
    search,
    enrich,
  });
}
