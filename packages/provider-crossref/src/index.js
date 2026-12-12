import { normalizeMetadata } from '@kindred/metadata-core';
import { defineMetadataPlugin } from '@kindred/plugin-core';

const DEFAULT_BASE_URL = 'https://api.crossref.org';
const SELECT_FIELDS = [
  'DOI', 'title', 'subtitle', 'author', 'publisher',
  'published-print', 'published-online', 'ISBN', 'type', 'abstract',
].join(',');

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

// Crossref abstracts are JATS XML; strip tags down to plain text.
function stripMarkup(value = '') {
  return String(value).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function authorName(author = {}) {
  return [author.given, author.family].filter(Boolean).join(' ').trim()
    || String(author.name || '').trim();
}

export function buildCrossrefSearchUrl(query = {}, options = {}) {
  const baseUrl = options.baseUrl || DEFAULT_BASE_URL;
  const rows = Math.max(1, Math.min(Number(options.limit) || 8, 20));
  const url = new URL('/works', baseUrl);

  const isbn = String(query.isbn || '').replace(/[^0-9X]/gi, '');
  const title = String(query.title || '').trim();
  const author = cleanArray(query.authors || query.author)[0] || '';

  url.searchParams.set('rows', String(rows));
  url.searchParams.set('select', SELECT_FIELDS);
  url.searchParams.set('filter', 'type:book');
  url.searchParams.set('query.bibliographic', [title, author, isbn].filter(Boolean).join(' '));
  if (options.contact) url.searchParams.set('mailto', String(options.contact).trim());

  return url;
}

export function mapCrossrefWork(work = {}) {
  const isbns = cleanArray(work.ISBN).map(value => value.replace(/[^0-9X]/gi, ''));
  const metadata = normalizeMetadata({
    title: first(work.title),
    subtitle: first(work.subtitle),
    authors: (work.author || []).map(authorName).filter(Boolean),
    publisher: work.publisher,
    description: stripMarkup(work.abstract || ''),
    isbn: isbns.find(value => value.length === 13) || isbns[0] || '',
    identifiers: {
      ...(work.DOI ? { doi: work.DOI } : {}),
      ...(isbns.length ? { isbn: isbns[0] } : {}),
    },
  });

  return {
    id: work.DOI || isbns[0] || first(work.title) || metadata.title,
    providerId: 'crossref',
    confidence: calculateCrossrefConfidence(work),
    metadata,
    evidence: {
      title: work.DOI ? [`Crossref work ${work.DOI}`] : [],
      isbn: isbns.length ? [`Crossref returned ${isbns.length} ISBN value(s)`] : [],
    },
    raw: work,
  };
}

export function calculateCrossrefConfidence(work = {}) {
  let score = 0.4;
  if (work.DOI) score += 0.1;
  if (first(work.title)) score += 0.1;
  if ((work.author || []).length) score += 0.1;
  if (cleanArray(work.ISBN).length) score += 0.15;
  if (work.publisher) score += 0.05;
  return Math.min(1, Number(score.toFixed(3)));
}

function createHeaders(options) {
  const application = String(options.application || 'Kindred').trim();
  const contact = String(options.contact || '').trim();
  return {
    Accept: 'application/json',
    'User-Agent': contact ? `${application} (mailto:${contact})` : application,
  };
}

export function createCrossrefPlugin(options = {}) {
  const transport = options.fetch || globalThis.fetch;
  if (typeof transport !== 'function') {
    throw new TypeError('Crossref provider requires fetch().');
  }

  async function search(query, context = {}) {
    const controller = new AbortController();
    const timeoutMs = Number(context.timeoutMs || options.timeoutMs) || 8000;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const url = buildCrossrefSearchUrl(query, options);
      const response = await transport(url, { headers: createHeaders(options), signal: controller.signal });
      if (!response.ok) throw new Error(`Crossref request failed with status ${response.status}.`);
      const payload = await response.json();
      return (payload.message?.items || [])
        .map(mapCrossrefWork)
        .filter(result => result.metadata.title);
    } catch (error) {
      if (error.name === 'AbortError') throw new Error(`Crossref request timed out after ${timeoutMs}ms.`);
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
    id: 'crossref',
    priority: Number(options.priority) || 550,
    search,
    enrich,
  });
}
