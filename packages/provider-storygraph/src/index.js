import { parseBookHtml, parseSearchHtml } from './parse.js';

const BASE = 'https://app.thestorygraph.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export function cleanCookie(input = '') {
  return String(input).replace(/^cookie:\s*/i, '').replace(/\s*\n\s*/g, ' ').trim();
}

export function isChallenge(html = '') {
  return /Just a moment/i.test(html) && !/\/books\//.test(html);
}

export function createStoryGraphProvider(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const cookies = cleanCookie(options.cookies || '');

  async function get(path) {
    const response = await fetchImpl(`${BASE}${path}`, {
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-GB,en;q=0.9',
        ...(cookies ? { Cookie: cookies } : {}),
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    if (response.status === 403 || isChallenge(text)) {
      const error = new Error('StoryGraph needs fresh cookies (Cloudflare challenge)');
      error.code = 'challenge';
      throw error;
    }
    if (!response.ok) throw new Error(`StoryGraph returned ${response.status}`);
    return text;
  }

  return {
    id: 'storygraph',
    async status() {
      return { configured: Boolean(cookies) };
    },
    async search(query) {
      const html = await get(`/browse?search_term=${encodeURIComponent(String(query).trim())}`);
      return parseSearchHtml(html);
    },
    async book(id) {
      if (!/^[a-f0-9-]{36}$/i.test(String(id))) throw new Error('Invalid StoryGraph id');
      const [html, reviews, warnings, counts] = await Promise.all([
        get(`/books/${id}`),
        get(`/books/${id}/community_reviews`).catch(() => ''),
        get(`/books/${id}/content_warnings_section`).catch(() => ''),
        get(`/books/${id}/content_warnings`).catch(() => ''),
      ]);
      return parseBookHtml(html, { reviews, warnings, counts });
    },
    async lookup(query) {
      const results = await this.search(query);
      if (!results.length) return null;
      const book = await this.book(results[0].id);
      return { ...book, id: results[0].id, url: `${BASE}/books/${results[0].id}` };
    },
  };
}

export function toMetadataCandidate(book) {
  if (!book?.title) return null;
  const moods = Object.entries(book.insights?.moods || {})
    .filter(([, percent]) => percent >= 20)
    .sort((left, right) => right[1] - left[1])
    .map(([mood]) => mood);
  return {
    source: 'StoryGraph',
    sourceId: book.id,
    title: book.title,
    authors: book.authors || [],
    description: book.description || '',
    isbn: book.isbn || '',
    language: 'en',
    tags: [...new Set([...(book.tags || []), ...moods])],
    coverUrl: book.coverUrl || '',
    storygraph: book.insights || null,
    storygraphId: book.id || '',
    storygraphUrl: book.url || '',
    publishedDate: '',
    publisher: '',
    rating: book.rating,
    pages: book.pages,
  };
}
