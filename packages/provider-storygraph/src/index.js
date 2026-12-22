import { parseBookHtml, parseChallenge, parseSearchHtml, parseSimilarHtml, parseStats, parseWarnings, stripTags } from './parse.js';

export const BASE = 'https://app.thestorygraph.com';
// Cloudflare ties cf_clearance to the browser that earned it, so the browser's
// own user agent is used when it is known. This one is for pasted cookies.
export const FALLBACK_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const ID = /^[a-f0-9-]{36}$/i;
export const LISTS = ['to-read', 'currently-reading', 'books-read', 'did-not-finish', 'owned-books'];
export const STATUSES = ['to-read', 'currently-reading', 'read', 'did-not-finish', 'paused'];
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

const decodeEntities = value => String(value).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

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

  /** POSTs like Rails' remote links and buttons do: with the page's form token. */
  async function post(path, { from = '/', body = {} } = {}) {
    const page = await get(from);
    const token = page.match(/<meta name="csrf-token" content="([^"]+)"/)?.[1];
    if (!token) throw new Error('StoryGraph did not offer a form token. Sign in again.');
    return get(path, {
      method: 'POST',
      accept: 'text/javascript, application/javascript, text/vnd.turbo-stream.html, text/html',
      headers: { 'X-CSRF-Token': token, 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ authenticity_token: token, ...body }).toString(),
    });
  }

  return {
    id: 'storygraph',
    /**
     * StoryGraph's short "who is this for" line, and the one for this reader
     * when StoryGraph has worked it out (it needs books marked read, with stars).
     * Asking for the personal one also asks StoryGraph to work it out, so callers
     * should not ask often.
     */
    async preview(id, { personal = false } = {}) {
      if (!ID.test(String(id))) throw new Error('Invalid StoryGraph id');
      const page = await get(`/books/${id}`);
      const user = page.match(/personalized-preview\.turbo_stream\?[^"]*user_id=([a-f0-9-]{36})/)?.[1];
      if (!user) return { general: '', personal: '' };
      const read = async mine => {
        const stream = await get(`/personalized-preview.turbo_stream?book_id=${id}&personalized=${mine}&user_id=${user}`, { accept: 'text/vnd.turbo-stream.html' }).catch(() => '');
        const html = stream.match(/<template>([\s\S]*?)<\/template>/)?.[1] || stream;
        const line = stripTags(html.replace(/<button[\s\S]*?<\/button>/gi, ' '));
        const half = line.slice(0, Math.ceil(line.length / 2)).trim();
        return line === `${half} ${half}` ? half : line; // the frame repeats its text for small screens
      };
      const general = await read(false);
      let mine = personal ? await read(true) : '';
      if (/not yet been processed|sent for reprocessing/i.test(mine)) mine = '';
      return { general, personal: mine };
    },
    async markOwned(id) {
      if (!ID.test(String(id))) throw new Error('Invalid StoryGraph id');
      await post(`/mark-as-owned?book_id=${id}`, { from: `/books/${id}` });
      return { id, owned: true };
    },
    /** Adds a To-Read book to the Up Next queue (StoryGraph allows five). */
    async addUpNext(id) {
      if (!ID.test(String(id))) throw new Error('Invalid StoryGraph id');
      const answer = await post(`/add-to-up-next?book_id=${id}`, { from: `/books/${id}` });
      if (/limit of 5 reached/i.test(answer) && !/Remove from Up Next/i.test(answer)) throw new Error('Your StoryGraph Up Next queue is full (five books).');
      return { id };
    },
    /** Every book in a series, with its number when it has one. */
    async series(seriesId) {
      if (!/^\d+$/.test(String(seriesId))) throw new Error('Invalid StoryGraph series');
      return parseSimilarHtml(await get(`/series/${seriesId}`)).map(book => ({ ...book, url: `${BASE}/books/${book.id}` }));
    },
    /** The reader's stats charts for a year, or all time with year 0. */
    async stats(username, year = 0) {
      return parseStats(await get(`/stats/${encodeURIComponent(username)}?year=${Number(year) || 0}`));
    },
    /**
     * Stars (0.25 to 5) and an optional review for a book marked read. Kindred
     * fills StoryGraph's own review form, whatever its fields are called.
     */
    async review(id, { rating, text = '' }) {
      if (!ID.test(String(id))) throw new Error('Invalid StoryGraph id');
      const html = await get(`/reviews/new?book_id=${id}`);
      const form = [...html.matchAll(/<form[^>]*action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/g)].find(match => /rating/i.test(match[2]));
      if (!form) throw new Error('StoryGraph only takes a review once the book is marked read there.');
      const fields = {};
      for (const input of form[2].matchAll(/<input[^>]*>/g)) {
        const name = input[0].match(/name="([^"]+)"/)?.[1];
        if (!name || /authenticity_token/.test(name)) continue;
        const type = input[0].match(/type="([^"]+)"/)?.[1] || 'text';
        if (type === 'hidden') fields[name] = decodeEntities(input[0].match(/value="([^"]*)"/)?.[1] || '');
      }
      const ratingName = form[2].match(/name="([^"]*rating[^"]*)"/i)?.[1];
      const textName = form[2].match(/<textarea[^>]*name="([^"]+)"/i)?.[1] || form[2].match(/name="([^"]*(?:review|body|content|text)[^"]*)"/i)?.[1];
      if (!ratingName) throw new Error('StoryGraph changed its review form; Kindred could not find the stars.');
      fields[ratingName] = String(rating);
      if (textName && text) fields[textName] = text;
      await post(form[1].replace(/&amp;/g, '&'), { from: `/reviews/new?book_id=${id}`, body: fields });
      return { id, rating };
    },
    /** What readers noted is in a book: { graphic, moderate, minor }, each [{ name, count }]. */
    async contentNotes(id) {
      if (!ID.test(String(id))) throw new Error('Invalid StoryGraph id');
      return parseWarnings(await get(`/books/${id}/content_warnings`));
    },
    async setFavorite(id, on = true) {
      if (!ID.test(String(id))) throw new Error('Invalid StoryGraph id');
      await post(`/favorites/${on ? 'add' : 'remove'}/${id}?from_book_page=true`, { from: `/books/${id}` });
      return { id, favorite: on };
    },
    /** Replaces your own StoryGraph tags on a book. */
    async setTags(id, tags = []) {
      if (!ID.test(String(id))) throw new Error('Invalid StoryGraph id');
      const body = new URLSearchParams({ book_id: id, commit: 'Update' });
      if (!tags.length) body.append('user_tags[]', '');
      for (const tag of tags) body.append('user_tags[]', String(tag).trim().toLowerCase());
      const page = await get(`/books/${id}`);
      const token = page.match(/<meta name="csrf-token" content="([^"]+)"/)?.[1];
      if (!token) throw new Error('StoryGraph did not offer a form token. Sign in again.');
      body.set('authenticity_token', token);
      await get('/update-book-user-tags', {
        method: 'POST',
        accept: 'text/javascript, application/javascript, text/html',
        headers: { 'X-CSRF-Token': token, 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      return { id, tags };
    },
    async challenge(username) {
      return parseChallenge(await get(`/reading_challenges/dashboard/${encodeURIComponent(username)}`));
    },
    async setGoal(books) {
      const goal = Math.round(Number(books));
      if (!(goal >= 1 && goal <= 100000)) throw new Error('Pick a goal from 1 book up.');
      await post('/reading_goals', { from: '/reading_goals/new', body: { 'reading_goal[goal]': String(goal), 'reading_goal[progress_updates]': '1' } });
      return { goal };
    },
    /** An author's books, a page of ten at a time, in StoryGraph's (alphabetical) order. */
    async authorBooks(authorId, { page = 1 } = {}) {
      if (!ID.test(String(authorId))) throw new Error('Invalid StoryGraph author');
      const html = await get(`/authors/${authorId}${page > 1 ? `?page=${page}` : ''}`);
      return { books: parseSimilarHtml(html).map(book => ({ ...book, url: `${BASE}/books/${book.id}` })), more: new RegExp(`/authors/${authorId}\\?page=${page + 1}`).test(html) };
    },
    async editions(id) {
      if (!ID.test(String(id))) throw new Error('Invalid StoryGraph id');
      return parseSimilarHtml(await get(`/books/${id}/editions`));
    },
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
    async discover({ moods = [], paces = [], genres = [], all = true, page = 1, length = '', type = '', skipSeries = false, skipToRead = false } = {}) {
      const query = new URLSearchParams();
      const LENGTHS = { short: 'number_of_pages_less_300', mid: 'number_of_pages_300_to_499', long: 'number_of_pages_500_plus' };
      if (LENGTHS[length]) query.set(LENGTHS[length], 'true');
      if (type === 'fiction' || type === 'nonfiction') query.set(`type_${type}`, 'true');
      if (skipSeries) query.set('dont_show_series_books', 'true');
      if (skipToRead) query.set('dont_show_to_read_books', 'true');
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
      query.set('last_sort', 'Popular this week'); // the form's own default; without it StoryGraph sorts by last updated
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
