import { normalizeMetadata } from '@kindred/metadata-core';
import { defineMetadataPlugin } from '@kindred/plugin-core';

const DEFAULT_BASE_URL = 'https://www.loc.gov';

function first(value) {
  return Array.isArray(value) ? value[0] : value;
}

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

// LoC "number" entries mix ISBNs, LCCNs etc. Pull the first ISBN-shaped value.
function extractIsbn(numbers) {
  for (const value of cleanArray(numbers)) {
    if (!/isbn/i.test(value)) continue;
    const digits = value.replace(/[^0-9X]/gi, '');
    if (digits.length === 10 || digits.length === 13) return digits;
  }
  return '';
}

export function buildLocSearchUrl(query = {}, options = {}) {
  const baseUrl = options.baseUrl || DEFAULT_BASE_URL;
  const count = Math.max(1, Math.min(Number(options.limit) || 12, 25));
  const url = new URL('/books/', baseUrl);

  const isbn = String(query.isbn || '').replace(/[^0-9X]/gi, '');
  const title = String(query.title || '').trim();
  const author = cleanArray(query.authors || query.author)[0] || '';

  url.searchParams.set('fo', 'json');
  url.searchParams.set('c', String(count));
  url.searchParams.set('q', [isbn || title, author].filter(Boolean).join(' '));

  return url;
}

export function mapLocResult(result = {}) {
  const coverUrl = first(result.image_url) || result.image || '';
  const metadata = normalizeMetadata({
    title: first(result.title),
    authors: cleanArray(result.contributor).slice(0, 5),
    publisher: first(result.publisher),
    language: first(result.language),
    description: stripMarkup(first(result.description) || ''),
    isbn: extractIsbn(result.number),
    tags: [...cleanArray(result.subject), ...cleanArray(result.partof)].slice(0, 20),
    cover: coverUrl ? { url: coverUrl, source: 'libraryOfCongress' } : null,
  });

  return {
    id: result.id || result.url || first(result.title) || metadata.title,
    providerId: 'libraryOfCongress',
    confidence: calculateLocConfidence(result),
    metadata,
    evidence: {
      title: result.id ? [`LoC item ${result.id}`] : [],
      isbn: metadata.isbn ? ['LoC catalogue number'] : [],
    },
    raw: result,
  };
}

export function calculateLocConfidence(result = {}) {
  let score = 0.4;
  if (first(result.title)) score += 0.1;
  if (cleanArray(result.contributor).length) score += 0.1;
  if (cleanArray(result.publisher).length) score += 0.05;
  if (cleanArray(result.subject).length) score += 0.05;
  return Math.min(1, Number(score.toFixed(3)));
}

function createHeaders(options) {
  const application = String(options.application || 'Kindred').trim();
  const contact = String(options.contact || '').trim();
  return {
    Accept: 'application/json',
    'User-Agent': contact ? `${application} (${contact})` : application,
  };
}

export function createLibraryOfCongressPlugin(options = {}) {
  const transport = options.fetch || globalThis.fetch;
  if (typeof transport !== 'function') {
    throw new TypeError('Library of Congress provider requires fetch().');
  }

  async function search(query, context = {}) {
    const controller = new AbortController();
    const timeoutMs = Number(context.timeoutMs || options.timeoutMs) || 8000;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const url = buildLocSearchUrl(query, options);
      const response = await transport(url, { headers: createHeaders(options), signal: controller.signal });
      if (!response.ok) throw new Error(`Library of Congress request failed with status ${response.status}.`);
      const payload = await response.json();
      return (payload.results || [])
        .map(mapLocResult)
        .filter(result => result.metadata.title);
    } catch (error) {
      if (error.name === 'AbortError') throw new Error(`Library of Congress request timed out after ${timeoutMs}ms.`);
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function enrich(book, context = {}) {
    const metadata = book.metadata || book;
    const results = await search({
      title: metadata.title,
      authors: metadata.authors,
      isbn: metadata.isbn,
    }, { ...context, timeoutMs: context.timeoutMs || options.timeoutMs });
    return results[0] || null;
  }

  return defineMetadataPlugin({
    id: 'libraryOfCongress',
    priority: Number(options.priority) || 600,
    search,
    enrich,
  });
}
