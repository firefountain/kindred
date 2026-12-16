import { parseBookHtml, parseSearchHtml, parseSimilarHtml } from './parse.js';

export const BASE = 'https://app.thestorygraph.com';
// Cloudflare ties cf_clearance to the browser that earned it, so the browser's
// own user agent is used when it is known. This one is for pasted cookies.
export const FALLBACK_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const ID = /^[a-f0-9-]{36}$/i;
export const LISTS = ['to-read', 'currently-reading', 'books-read', 'did-not-finish'];
export const STATUSES = ['to-read', 'currently-reading', 'read', 'did-not-finish'];
export const MOODS = ['adventurous', 'challenging', 'dark', 'emotional', 'funny', 'hopeful', 'informative', 'inspiring', 'lighthearted', 'mysterious', 'reflective', 'relaxing', 'sad', 'tense'];

/** Rails' JS responses carry their HTML as an escaped string. */
export function unwrapScript(text = '') {
  const value = String(text);
  if (!/\\["'\/n]/.test(value)) return value;
  return value.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\'/g, "'").replace(/\\\//g, '/').replace(/\\\\/g, '\\');
}

/** The reader's progress from a book page's tracking form, or null. */
export function readProgress(html = '') {
  if (!/progress-tracking-form/.test(html)) return null;
  const value = name => Number(String(html).match(new RegExp(`value="(\\d+)"[^>]*name="read_status\\[${name}\\]"|name="read_status\\[${name}\\]"[^>]*value="(\\d+)"`))?.slice(1).find(Boolean) || 0);
  const percent = value('last_reached_percent');
  const pages = value('last_reached_pages');
  const total = value('book_num_of_pages');
  return { percent: percent ? percent / 100 : total && pages ? pages / total : 0 };
}

export function cleanCookie(input = '') {
  return String(input).replace(/^cookie:\s*/i, '').replace(/\s*\n\s*/g, ' ').trim();
}

export function isChallenge(html = '') {
  return /Just a moment/i.test(html) && !/\/books\//.test(html);
}

/** A page served to a signed-in reader has a sign-out link. */
export function isSignedIn(html = '') {
  return /sign_out|Sign out/i.test(html);
}

const simple = value => String(value || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The search result whose title is closest to the one asked for; the first on a tie. */
export function bestResult(results, title) {
  const wanted = simple(title);
  if (!wanted) return results[0] || null;
  const score = result => {
    const found = simple(result.title);
    if (found === wanted) return 3;
    if (found.startsWith(wanted) || wanted.startsWith(found)) return 2;
    return found.includes(wanted) || wanted.includes(found) ? 1 : 0;
  };
  return results.reduce((best, result) => (score(result) > score(best) ? result : best), results[0] || null);
}

export function createStoryGraphProvider(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const cookies = cleanCookie(options.cookies || '');
  const userAgent = options.userAgent || FALLBACK_UA;

  async function get(path, { accept = 'text/html,application/xhtml+xml', method = 'GET', headers = {}, body } = {}) {
    const response = await fetchImpl(`${BASE}${path}`, {
      method,
      headers: {
        'User-Agent': userAgent,
        Accept: accept,
        'Accept-Language': 'en-GB,en;q=0.9',
        ...(cookies ? { Cookie: cookies } : {}),
        ...headers,
      },
      body,
      redirect: 'follow',
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    if (response.status === 403 || isChallenge(text)) {
      const error = new Error('StoryGraph needs you to sign in again (Cloudflare challenge)');
      error.code = 'challenge';
      throw error;
    }
    if (!response.ok) throw new Error(`StoryGraph returned ${response.status}`);
    return text;
  }

  let genreIds = null;
  /** StoryGraph's genre names and the ids its filters use, read once. */
  async function genres() {
    if (!genreIds) {
      const html = await get('/browse');
      const select = html.match(/id="filter-by-genre-input-include"[\s\S]*?<\/select>/i)?.[0] || '';
      genreIds = new Map([...select.matchAll(/<option value="(\d+)">([^<]+)<\/option>/g)].map(match => [match[2].trim().toLowerCase(), match[1]]));
    }
    return genreIds;
  }

  return {
    id: 'storygraph',
    async genres() { return [...(await genres()).keys()]; },
    /** Whether the cookies still get past Cloudflare, and whether they are signed in. */
    async check() {
      if (!cookies) return { ok: false, signedIn: false, error: 'No cookies saved' };
      try {
        return { ok: true, signedIn: isSignedIn(await get('/')) };
      } catch (error) {
        return { ok: false, signedIn: false, error: error.message, code: error.code || '' };
      }
    },
    async search(query) {
      const html = await get(`/browse?search_term=${encodeURIComponent(String(query).trim())}`);
      return parseSearchHtml(html);
    },
    async book(id) {
      if (!ID.test(String(id))) throw new Error('Invalid StoryGraph id');
      const [html, reviews, warnings] = await Promise.all([
        get(`/books/${id}`),
        get(`/books/${id}/community_reviews`).catch(() => ''),
        get(`/books/${id}/content_warnings`).catch(() => ''),
      ]);
      return { ...parseBookHtml(html, { reviews, warnings }), id, url: `${BASE}/books/${id}` };
    },
    /** The books StoryGraph lists as similar, best first. */
    async similar(id) {
      if (!ID.test(String(id))) throw new Error('Invalid StoryGraph id');
      const html = await get(`/similar_books_list?book_id=${id}`);
      return parseSimilarHtml(html).filter(book => book.id !== id).map(book => ({ ...book, url: `${BASE}/books/${book.id}` }));
    },
    /** The signed-in reader's StoryGraph username, or null when signed out. */
    async account() {
      const html = await get('/');
      return isSignedIn(html) ? html.match(/href="\/profile\/([^"/?]+)"/)?.[1] || null : null;
    },
    /**
     * One of the reader's lists: 'to-read', 'currently-reading', 'books-read'
     * or 'did-not-finish'. Lists load in pages of about ten.
     */
    async list(kind, username, { maxPages = 30 } = {}) {
      if (!LISTS.includes(kind)) throw new Error(`Unknown StoryGraph list ${kind}`);
      const books = [];
      const seen = new Set();
      for (let page = 1; page <= maxPages; page += 1) {
        let html;
        try { html = await get(`/${kind}/${encodeURIComponent(username)}${page > 1 ? `?page=${page}` : ''}`); }
        catch (error) { if (page > 1 || /404/.test(error.message)) break; throw error; }
        const fresh = parseSimilarHtml(html).filter(book => !seen.has(book.id) && seen.add(book.id));
        books.push(...fresh);
        if (!fresh.length || !/[?&]page=\d+/.test(html)) break;
      }
      return books;
    },
    /** Moves a book to a list on StoryGraph: the same request as its status button. */
    async setStatus(id, status) {
      if (!ID.test(String(id))) throw new Error('Invalid StoryGraph id');
      if (!STATUSES.includes(status)) throw new Error(`Unknown StoryGraph status ${status}`);
      const page = await get(`/books/${id}`);
      const token = page.match(/<meta name="csrf-token" content="([^"]+)"/)?.[1];
      if (!token) throw new Error('StoryGraph did not offer a form token. Sign in again.');
      await get(`/update-status.js?book_id=${id}&status=${status}`, {
        method: 'POST',
        accept: 'text/javascript, application/javascript',
        headers: { 'X-CSRF-Token': token, 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ authenticity_token: token }).toString(),
      });
      return { id, status };
    },
    /** The reader's own progress on a book page: { percent } (0..1) or null when not tracked. */
    async progress(id) {
      if (!ID.test(String(id))) throw new Error('Invalid StoryGraph id');
      return readProgress(await get(`/books/${id}`));
    },
    /** Saves reading progress as a percentage, like the "Track progress" form. */
    async setProgress(id, percent) {
      if (!ID.test(String(id))) throw new Error('Invalid StoryGraph id');
      const page = await get(`/books/${id}`);
      const token = page.match(/<meta name="csrf-token" content="([^"]+)"/)?.[1];
      if (!token) throw new Error('StoryGraph did not offer a form token. Sign in again.');
      const hidden = name => page.match(new RegExp(`name="read_status\\[${name}\\]"[^>]*?value="([^"]*)"|value="([^"]*)"[^>]*name="read_status\\[${name}\\]"`))?.slice(1).find(value => value != null) || '0';
      const body = new URLSearchParams({
        'read_status[progress_number]': String(Math.round(Math.max(0, Math.min(1, percent)) * 100)),
        'read_status[progress_type]': 'percentage',
        'read_status[last_reached_pages]': hidden('last_reached_pages'),
        'read_status[book_num_of_pages]': hidden('book_num_of_pages'),
        'read_status[last_reached_percent]': hidden('last_reached_percent'),
        book_id: id,
        on_book_page: 'true',
        authenticity_token: token,
      });
      await get('/update-progress', {
        method: 'POST',
        accept: 'text/javascript, application/javascript',
        headers: { 'X-CSRF-Token': token, 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      return { id, percent };
    },
    /**
     * Books for moods, paces and genres, as StoryGraph's "Browse" filters give
     * them. The answer is HTML inside a script, so it is unwrapped first.
     */
    async discover({ moods = [], paces = [], genres = [], all = true, page = 1 } = {}) {
      const query = new URLSearchParams();
      for (const mood of moods) if (MOODS.includes(mood)) query.set(`mood_${mood}`, 'true');
      query.set('moods_and_or', all ? 'and' : 'or');
      for (const pace of paces) if (['slow', 'medium', 'fast'].includes(pace)) query.set(`pace_${pace}`, 'true');
      query.set('genre_include', 'include_any');
      const ids = genres.length ? await this.genres().then(() => genreIds) : new Map();
      for (const genre of genres) {
        const id = ids.get(String(genre).toLowerCase());
        if (id) query.append('genres_include[]', id);
      }
      if (page > 1) query.set('page', String(page));
      query.set('commit', 'Filter');
      const script = await get(`/filter?${query}`, { accept: 'text/javascript, application/javascript', headers: { 'X-Requested-With': 'XMLHttpRequest' } });
      return parseSimilarHtml(unwrapScript(script)).map(book => ({ ...book, url: `${BASE}/books/${book.id}` }));
    },
    async lookup(query, title = query) {
      const results = await this.search(query);
      const hit = bestResult(results, title);
      return hit ? this.book(hit.id) : null;
    },
  };
}

// "Fiction" and "Nonfiction" say nothing a shelf can use.
const VAGUE = new Set(['fiction', 'nonfiction', 'non-fiction']);

export function toMetadataCandidate(book) {
  if (!book?.title) return null;
  return {
    source: 'StoryGraph',
    sourceId: book.id,
    title: book.title,
    authors: book.authors || [],
    description: book.description || '',
    isbn: book.isbn || '',
    language: book.language || '',
    tags: (book.tags || []).filter(tag => !VAGUE.has(tag.toLowerCase())),
    coverUrl: book.coverUrl || '',
    series: book.series || '',
    seriesIndex: book.seriesIndex ?? null,
    storygraph: book.insights || null,
    storygraphId: book.id || '',
    storygraphUrl: book.url || '',
    publishedDate: book.publishedDate || '',
    publisher: book.publisher || '',
    rating: book.rating,
    pages: book.pages,
  };
}
