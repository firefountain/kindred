import { normalizeMetadata } from '@kindred/metadata-core';
import { defineMetadataPlugin } from '@kindred/plugin-core';

// Metadata-only Anna's Archive provider. It reads Anna's search results purely
// for bibliographic metadata (title, author, language, publisher, cover). It
// deliberately never captures md5 hashes, download links, or file contents --
// this plugin cannot download anything. Acquisition is out of scope by design.

const DEFAULT_BASE_URL = 'https://annas-archive.org';

function stripTags(value = '') {
  return String(value)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildAnnasSearchUrl(query = {}, options = {}) {
  const baseUrl = options.baseUrl || DEFAULT_BASE_URL;
  const url = new URL('/search', baseUrl);
  const isbn = String(query.isbn || '').replace(/[^0-9X]/gi, '');
  const title = String(query.title || '').trim();
  const author = (Array.isArray(query.authors) ? query.authors : [query.author]).filter(Boolean)[0] || '';
  url.searchParams.set('q', isbn || [title, author].filter(Boolean).join(' '));
  return url;
}

// Tolerant parse of Anna's result list -> bibliographic fields only. Anna's
// markup changes often; on a miss this yields [] rather than throwing.
export function parseAnnasMetadata(html = '') {
  const results = [];
  const blocks = String(html).split(/<a\b[^>]*href="\/md5\/[a-f0-9]+"[^>]*>/i).slice(1);
  for (const block of blocks) {
    const chunk = block.split('</a>')[0];
    const title = stripTags((chunk.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i) || [])[1] || '');
    if (!title) continue;
    const info = stripTags((chunk.match(/<div[^>]*class="[^"]*text-xs[^"]*"[^>]*>([\s\S]*?)<\/div>/i) || [])[1] || '');
    const language = (info.match(/\[([a-z]{2})\]/i) || [])[1] || '';
    const author = stripTags((chunk.match(/<div[^>]*italic[^>]*>([\s\S]*?)<\/div>/i) || [])[1] || '');
    const publisher = stripTags((chunk.match(/<div[^>]*class="[^"]*text-sm[^"]*"[^>]*>([\s\S]*?)<\/div>/i) || [])[1] || '');
    const cover = (chunk.match(/<img[^>]*src="([^"]+)"/i) || [])[1] || '';
    results.push({ title, author, language, publisher, cover });
  }
  return results;
}

export function mapAnnasRecord(record = {}, index = 0) {
  const authors = record.author
    ? record.author.split(/\s*(?:,|;|&| and )\s*/i).map(name => name.trim()).filter(Boolean)
    : [];
  const metadata = normalizeMetadata({
    title: record.title,
    authors,
    publisher: record.publisher,
    language: record.language,
    cover: record.cover ? { url: record.cover, source: 'annas-metadata' } : null,
  });
  return {
    // Identify by bibliographic content, never by a download handle.
    id: `annas:${metadata.isbn || metadata.title}:${index}`,
    providerId: 'annas-metadata',
    confidence: calculateAnnasConfidence(metadata),
    metadata,
    evidence: {},
    raw: { title: record.title, author: record.author, language: record.language, publisher: record.publisher },
  };
}

export function calculateAnnasConfidence(metadata = {}) {
  let score = 0.3;
  if (metadata.title) score += 0.1;
  if ((metadata.authors || []).length) score += 0.1;
  if (metadata.publisher) score += 0.05;
  if (metadata.cover) score += 0.05;
  return Math.min(1, Number(score.toFixed(3)));
}

export function createAnnasMetadataPlugin(options = {}) {
  const transport = options.fetch || globalThis.fetch;
  if (typeof transport !== 'function') {
    throw new TypeError('Anna\'s metadata provider requires fetch().');
  }

  async function search(query, context = {}) {
    const controller = new AbortController();
    const timeoutMs = Number(context.timeoutMs || options.timeoutMs) || 8000;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const url = buildAnnasSearchUrl(query, options);
      const response = await transport(url, {
        headers: { Accept: 'text/html', 'User-Agent': String(options.application || 'Kindred') },
        signal: controller.signal,
      });
      // Anna's is frequently challenge-gated; degrade quietly to no metadata
      // rather than erroring the whole multi-provider search.
      if (!response.ok) return [];
      const html = await response.text();
      return parseAnnasMetadata(html)
        .map(mapAnnasRecord)
        .filter(result => result.metadata.title);
    } catch (error) {
      if (error.name === 'AbortError') return [];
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
    id: 'annas-metadata',
    priority: Number(options.priority) || 400,
    search,
    enrich,
  });
}
