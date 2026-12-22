// Hardcover (hardcover.app): moods, genres, tags and content warnings readers
// gave a book, through its GraphQL API with your own token. Its search can
// filter by all of those at once, which StoryGraph's cannot.

const ENDPOINT = 'https://api.hardcover.app/v1/graphql';
const SITE = 'https://hardcover.app';

const simple = text => String(text || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const surname = name => {
  const value = String(name || '');
  const flipped = /^[^,]+,\s*[^,]+$/.test(value) ? value.split(',')[0] : value.split(/\s+/).at(-1);
  return simple(flipped);
};
// Some tags arrive as `- "violence"`.
export const cleanTag = text => String(text || '').replace(/^[\s\-–"'“”]+|[\s"'“”]+$/g, '').trim();

/** A search hit as Kindred uses it. */
export function toBook(document = {}) {
  const tidy = list => [...new Set((list || []).map(cleanTag).filter(Boolean))];
  return {
    id: String(document.id),
    slug: document.slug || '',
    url: document.slug ? `${SITE}/books/${document.slug}` : '',
    title: document.title || '',
    authors: document.author_names || [],
    year: document.release_year || null,
    pages: document.pages || null,
    rating: document.rating ? Math.round(document.rating * 100) / 100 : null,
    ratingsCount: document.ratings_count || 0,
    readers: document.users_count || 0,
    moods: tidy(document.moods).map(mood => mood.toLowerCase()),
    warnings: tidy(document.content_warnings),
    genres: tidy(document.genres),
    tags: tidy(document.tags),
    isbns: document.isbns || [],
    coverUrl: document.image?.url || '',
    series: document.featured_series?.series?.name || document.series_names?.[0] || '',
    seriesIndex: document.featured_series_position ?? document.featured_series?.position ?? null,
  };
}

/** Tags with how many readers gave each, from a book's cached_tags. */
export function readTags(cached = {}) {
  const list = key => (cached?.[key] || [])
    .map(entry => ({ name: cleanTag(entry.tag), count: entry.count || 0 }))
    .filter(entry => entry.name)
    .sort((left, right) => right.count - left.count);
  return {
    moods: Object.fromEntries(list('Mood').map(entry => [entry.name.toLowerCase(), entry.count])),
    warnings: list('Content Warning'),
    genres: list('Genre'),
    tags: list('Tag'),
  };
}

// Values go in backticks so commas and slashes in them are kept.
const quoted = values => `[${values.map(value => `\`${String(value).replace(/`/g, '')}\``).join(',')}]`;
const LENGTHS = { short: 'pages:<300', mid: 'pages:[300..499]', long: 'pages:>=500' };

/**
 * A Typesense filter. `with` topics must all be there (any one with `any`),
 * `without` topics none; topics are looked for in warnings and tags alike.
 */
export function filterFor({ moods = [], genres = [], subjects = [], subjectsAny = false, with: wanted = [], without = [], any = false, length = '', titles = [], ids = [] } = {}) {
  const parts = [];
  for (const mood of moods) parts.push(`moods:=${quoted([mood])}`);
  for (const genre of genres) parts.push(`genres:=${quoted([genre])}`);
  // A subject is a genre or a tag: "Zombies", "Post-apocalyptic", "Survival".
  if (subjects.length) {
    const groups = subjectsAny ? [subjects] : subjects.map(subject => [subject]);
    for (const group of groups) parts.push(`(genres:=${quoted(group)} || tags:=${quoted(group)})`);
  }
  if (wanted.length) {
    const groups = any ? [wanted] : wanted.map(topic => [topic]);
    for (const group of groups) parts.push(`(content_warnings:=${quoted(group)} || tags:=${quoted(group)})`);
  }
  if (without.length) parts.push(`content_warnings:!=${quoted(without)}`);
  if (LENGTHS[length]) parts.push(LENGTHS[length]);
  if (titles.length) parts.push(`title:=${quoted(titles)}`);
  if (ids.length) parts.push(`id:=[${ids.map(Number).filter(Number.isInteger).join(',')}]`);
  return parts.join(' && ');
}

/** The hit that is the book asked for, by title and author, or null. */
export function pickHit(books, { title, authors = [], isbn = '' }) {
  const wanted = simple(title);
  const short = simple(String(title || '').split(/[:(]/)[0]);
  const author = surname(authors[0]);
  const score = book => {
    if (isbn && book.isbns.includes(String(isbn).replace(/[^\dX]/gi, ''))) return 100;
    const found = simple(book.title);
    const fit = found === wanted ? 3 : found === short ? 2 : found.startsWith(short) || short.startsWith(found) ? 1 : 0;
    if (!fit) return 0;
    const byAuthor = !author || book.authors.some(name => surname(name) === author);
    return byAuthor ? fit * 10 + Math.min(9, Math.log10(1 + book.readers)) : 0;
  };
  let best = null;
  let bestScore = 0;
  for (const book of books) {
    const value = score(book);
    if (value > bestScore) { best = book; bestScore = value; }
  }
  return best;
}

// Hardcover allows 60 requests a minute per key; Kindred keeps to 50 and waits
// its turn. Shared by every provider made in this process.
const sent = [];

export function createHardcoverProvider({ token, fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  const bearer = String(token || '').replace(/^Bearer\s+/i, '').trim();

  async function turn() {
    for (;;) {
      const cutoff = Date.now() - 60_000;
      while (sent.length && sent[0] < cutoff) sent.shift();
      if (sent.length < 50) { sent.push(Date.now()); return; }
      await new Promise(resolve => setTimeout(resolve, sent[0] - cutoff + 50));
    }
  }
  async function gql(query, variables = {}) {
    if (!bearer) throw new Error('No Hardcover key saved');
    await turn();
    const response = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}`, 'user-agent': 'Kindred' },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 401 || response.status === 403) throw new Error('Hardcover did not accept the key. Save it again in Settings.');
    if (response.status === 429) throw Object.assign(new Error('Hardcover asks to slow down. Try again in a minute.'), { code: 'busy' });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body) throw new Error(`Hardcover answered ${response.status}`);
    if (body.errors?.length) throw new Error(`Hardcover: ${body.errors[0].message}`);
    if (body.error) throw new Error(`Hardcover: ${body.error_description || body.error}`);
    return body.data;
  }

  // Free text is matched against what a book is about, not only its title.
  const ABOUT = { fields: 'title,genres,tags,description', weights: '2,4,4,1', typos: '1,1,1,1' };
  async function search({ query = '*', filter = '', page = 1, perPage = 20, sort = '', about = false } = {}) {
    const text = about ? ABOUT : {};
    const data = await gql(
      'query($q: String!, $f: String, $p: Int, $n: Int, $s: String, $fields: String, $weights: String, $typos: String) { search(query: $q, query_type: "Book", page: $p, per_page: $n, filter_by: $f, sort: $s, fields: $fields, weights: $weights, typos: $typos) { results error } }',
      { q: query, f: filter || null, p: page, n: perPage, s: sort || null, fields: text.fields || null, weights: text.weights || null, typos: text.typos || null },
    );
    if (data.search?.error) throw new Error(`Hardcover search: ${data.search.error}`);
    const results = data.search?.results || {};
    return { books: (results.hits || []).map(hit => toBook(hit.document)), found: results.found || 0 };
  }

  return {
    async me() { return (await gql('{ me { id username } }')).me?.[0] || null; },
    search,
    /** The book itself, by ISBN or by title and author. */
    async find({ title, authors = [], isbn = '' }) {
      const query = [String(title || '').split(':')[0], authors[0] ? String(authors[0]).split(',').reverse().join(' ') : ''].join(' ').trim();
      if (!query) return null;
      const { books } = await search({ query, perPage: 8 });
      return pickHit(books, { title, authors, isbn });
    },
    /** Moods, warnings, genres and tags with how many readers gave each. */
    async tags(id) {
      const data = await gql('query($id: Int!) { books_by_pk(id: $id) { cached_tags } }', { id: Number(id) });
      return readTags(data.books_by_pk?.cached_tags || {});
    },
    /** Books by mood, subject, length and topics, and free text about them; most read first. */
    discover(options = {}, { page = 1, perPage = 25 } = {}) {
      const about = String(options.about || '').trim();
      return search({ query: about || '*', about: Boolean(about), filter: filterFor(options), page, perPage, sort: about ? '' : 'users_count:desc' });
    },
    /** Hardcover's own "readers also liked" for a book, best first. */
    async similarIds(id) {
      const data = await gql('query($id: Int!) { books_by_pk(id: $id) { cached_similar_book_ids } }', { id: Number(id) });
      return (data.books_by_pk?.cached_similar_book_ids || []).map(String);
    },
    /** Books by id, in the order asked. */
    async byIds(ids = []) {
      const out = new Map();
      for (let start = 0; start < ids.length; start += 25) {
        const chunk = ids.slice(start, start + 25);
        const { books } = await search({ filter: filterFor({ ids: chunk }), perPage: 25 });
        for (const book of books) out.set(book.id, book);
      }
      return ids.map(String).map(id => out.get(id)).filter(Boolean);
    },
    /** The genres readers use most, for picking subjects. */
    async subjects() {
      const names = [];
      for (let offset = 0; offset < 500; offset += 100) {
        const data = await gql('query($o: Int!) { tags(where: {tag_category: {slug: {_eq: "genre"}}}, order_by: {count: desc}, limit: 100, offset: $o) { tag count } }', { o: offset });
        names.push(...(data.tags || []).map(entry => ({ name: cleanTag(entry.tag), count: entry.count })));
      }
      // Leave out shelf names ("did-not-finish"), list markers and non-Latin duplicates.
      return names.filter(({ name }) => name && /^[\p{Script=Latin}0-9 &'’,.\-()/]+$/u.test(name) && !/[;"]|^\d|-to-|did-not|to-read|currently|owned/i.test(name));
    },
    /** Hardcover's copy of each book asked for, or null: one request for up to 30. */
    async match(wanted = []) {
      const titles = [...new Set(wanted.flatMap(book => [book.title, String(book.title || '').split(':')[0].trim()]).filter(Boolean))].slice(0, 60);
      if (!titles.length) return [];
      const { books } = await search({ filter: filterFor({ titles }), perPage: 100, sort: 'users_count:desc' });
      return wanted.map(book => pickHit(books, book));
    },
  };
}
