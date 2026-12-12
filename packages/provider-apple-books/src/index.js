import { normalizeMetadata, plainText } from '@kindred/metadata-core';
import { defineMetadataPlugin } from '@kindred/plugin-core';

const SEARCH_URL = 'https://itunes.apple.com/search';
// Shop shelves, not genres.
const SHELVES = new Set(['Books', 'Sci-Fi & Fantasy', 'Mysteries & Thrillers', 'Fiction & Literature', 'Professional & Technical']);

// Blurbs often open with a bold advert ("SOON TO BE A SERIES"). Drop it when a
// real description follows.
export function cleanBlurb(html = '') {
  const rest = plainText(String(html).replace(/^\s*<b>[\s\S]*?<\/b>/i, ''));
  return rest.length >= 200 ? rest : plainText(html);
}

export function mapAppleBook(book) {
  return {
    id: String(book.trackId),
    providerId: 'appleBooks',
    confidence: 0.9,
    metadata: normalizeMetadata({
      title: String(book.trackName || '').replace(/\s*\((?:a novel|unabridged)\)$/i, ''),
      authors: String(book.artistName || '').split(/\s*(?:,|&)\s*/).filter(Boolean),
      description: cleanBlurb(book.description),
      tags: (book.genres || []).filter(genre => !SHELVES.has(genre)),
      identifiers: { appleBooks: String(book.trackId) },
      cover: book.artworkUrl100 ? { url: book.artworkUrl100.replace(/\/\d+x\d+bb\./, '/900x1350bb.') } : null,
    }),
  };
}

/** Apple Books: descriptions, genres and covers. It gives no ISBN or publisher. */
export function createAppleBooksPlugin(options = {}) {
  const transport = options.fetch || globalThis.fetch;
  // Apple allows about 20 searches a minute, so requests start at least this far apart.
  const spacing = options.spacingMs ?? 3000;
  let nextStart = 0;

  async function search(query = {}, context = {}) {
    const author = [query.authors || query.author || []].flat()[0] || '';
    const term = [query.title, author].filter(Boolean).join(' ') || query.q;
    if (!term) return [];

    const wait = Math.max(0, nextStart - Date.now());
    nextStart = Date.now() + wait + spacing;
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));

    const url = new URL(SEARCH_URL);
    // ponytail: US store only; add a country setting if Portuguese books come up empty.
    url.search = new URLSearchParams({ media: 'ebook', entity: 'ebook', country: 'us', limit: '8', term });
    const response = await transport(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(Number(context.timeoutMs || options.timeoutMs) || 8000),
    });
    if (!response.ok) throw new Error(`Apple Books request failed with status ${response.status}.`);
    return ((await response.json()).results || []).filter(book => book.kind === 'ebook').map(mapAppleBook);
  }

  return defineMetadataPlugin({ id: 'appleBooks', priority: 640, search });
}
