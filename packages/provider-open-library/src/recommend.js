import fs from 'node:fs';
import { cleanLookupTitle } from '@kindred/metadata-core';
import { politeFetch } from '@kindred/plugin-core';
import { headingsFor, SUPPORTING, themeOf, themesIn } from './themes.js';

const SEARCH_URL = 'https://openlibrary.org/search.json';
const FIELDS = 'key,title,author_name,author_key,first_publish_year,cover_i,readinglog_count,ratings_average,ratings_count,subject,series_key,series_name,series_position';

const list = value => [value ?? []].flat().map(entry => String(entry).trim()).filter(Boolean);
const simple = text => String(text || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const quoted = text => `"${String(text).replace(/["\\]/g, ' ').trim()}"`;
// "Haldeman, Joe" and "Joe Haldeman" share a surname, which is enough next to a title.
const surname = name => simple(name.includes(',') ? name.split(',')[0] : name).split(' ').at(-1);
const titleKey = (title, authors = []) => simple(cleanLookupTitle(title, authors).replace(/\(.*?\)/g, ' ').replace(/(.)[:;/].*$/, '$1')).replace(/^(the|a|an) /, '');
const isBundle = title => /\b(box(ed)? ?set|collection|omnibus|\d+ books?|books? \d+\s*[-–]\s*\d+|trilogy|complete|sampler|series|summary|study guide|trivia)\b/i.test(title);

// Library headings arrive as "Fiction, science fiction, hard science fiction" or
// "Epidemics--Fiction". Split into plain topics, without the ones that say nothing.
const NOISE = /^(general|fiction|non ?fiction|novels?|literature|books?|adult|contemporary|popular|reviewed|in library|specimens|series|humou?r|short stories|news|comics|comic books|strips|american|english|british)$|staff picks|language|large type|new york times|bestsell|award|reading level|accessible|daisy|translation|juvenile|long now|fiction in|graphic novels|comic|\b(american|english|british) |\b(de|des|du|et|la|le|les|el|los|las|y|und|der|spatial|guerras|romans|nouvelles|ficci[oó]n)\b/;
// True of thousands of books, so sharing one of these says little.
const BROAD = /^(science fiction|fantasy|fantasy fiction|epic|fantasy, epic|horror|horror (fiction|tales)|war|war stories|military|science|romance|thrillers?|suspense|suspense fiction|mystery|action|adventure|adventure stories|space opera|media tie-in|history|business|women|men|man-woman relationships|famil(y|ies)|friendship|brothers|sisters|orphans|life|death|space and time|fiction .*)$/;
export function topics(subjects) {
  return new Set(list(subjects)
    .flatMap(subject => subject.replace(/^fiction:\s*/i, '').split(/\s*\|\s*/))
    .filter(subject => !/[:=]|\d{3}|fictitious|\(imaginary|[^\x20-\x7e]/i.test(subject))
    .map(subject => subject.toLowerCase())
    .flatMap(subject => subject.split(/^(juvenile )?fiction\b|^comics/.test(subject) ? /\s*(?:,|\/|--|\s-\s|&)\s*/ : /\s*(?:\/|--|\s-\s)\s*/))
    .map(topic => topic.replace(/(, fiction| in fiction| \(fiction\))$/, '').replace(/^(sci-?fi|science-fiction)$/, 'science fiction').trim())
    .filter(topic => topic.length > 2 && !NOISE.test(topic)));
}
const isFiction = subjects => list(subjects).some(subject => /(?<!non-?)fiction|fantasy|novel|horror|stories|romance|thriller/i.test(subject));
const GENRES = ['science fiction', 'fantasy', 'horror', 'romance', 'thriller', 'mystery'];
const genresOf = subjects => {
  const counts = GENRES.map(genre => list(subjects).filter(subject => subject.toLowerCase().includes(genre)).length);
  return GENRES.filter((_, index) => counts[index] && counts[index] >= Math.max(...counts) / 3);
};
// One stray "juvenile" heading is common on books for adults.
// A novel that was also drawn has a few of these; a comic has many.
const isComic = subjects => list(subjects).filter(subject => /comic|graphic novel|manga/i.test(subject)).length > list(subjects).length / 5;
const forChildren = subjects => list(subjects).filter(subject => /juvenile|children's|picture book/i.test(subject)).length;

// Topics as written, plus the themes they belong to, each with how much it counts.
function about(subjects, described = new Map()) {
  const found = new Map(described);
  for (const topic of topics(subjects)) {
    const theme = themeOf(topic);
    // Several headings for one theme ("Astronauts", "Space flight") make it a bigger part of the book.
    if (theme === SUPPORTING) found.set(theme, 0.5);
    else if (theme) found.set(theme, Math.min(2, found.get(theme) >= 1 ? found.get(theme) + 0.25 : 1));
    if (theme !== topic && theme !== SUPPORTING) found.set(topic, 1);
  }
  return found;
}

/**
 * `docs` that are like a book, best first, each with the topics it shares.
 * `described` holds the themes of the book's description.
 */
export function rankSimilar(subjects, docs, described) {
  const wanted = about(subjects, described);
  const genres = genresOf(subjects);
  const telling = [...wanted.keys()].filter(topic => !BROAD.test(topic));
  const solid = telling.filter(topic => wanted.get(topic) >= 1);
  const needed = solid.length ? solid : telling;
  const themesOf = shared => new Set(shared.map(themeOf).filter(Boolean));
  const found = docs.map(doc => {
    const theirs = about(doc.subject);
    return { doc, shared: [...theirs.keys()].filter(topic => wanted.has(topic)), size: topics(doc.subject).size };
  })
    // "Both are horror" is no reason when more is known about the book, nor is a passing mention.
    .filter(({ doc, shared }) => (!needed.length || shared.some(topic => needed.includes(topic)))
      && shared.length
      && isFiction(doc.subject) === isFiction(subjects)
      // Two books about shipwrecks are not alike if one is a romance.
      && (!genres.length || themesOf(shared).size > 1 || genresOf(doc.subject).some(genre => genres.includes(genre)))
      && isComic(doc.subject) === isComic(subjects)
      && (forChildren(subjects) > 1 || !forChildren(doc.subject)));
  const frequency = {};
  for (const { shared } of found) for (const topic of shared) frequency[topic] = (frequency[topic] || 0) + 1;
  // "Epidemics" in common says more than "horror" in common.
  const rarity = topic => Math.log(1 + found.length / frequency[topic]) * (BROAD.test(topic) ? 0.25 : 1);
  // Themes are the heart of the book, so they count in full however common they are here.
  const worth = topic => wanted.get(topic) * (themeOf(topic) === topic ? Math.max(2, rarity(topic)) : rarity(topic));
  return found.map(({ doc, shared, size }) => {
    const votes = doc.ratings_count || 0;
    const rating = ((doc.ratings_average || 0) * votes + 3.7 * 20) / (votes + 20); // few votes count for little
    const overlap = shared.reduce((sum, topic) => sum + worth(topic), 0) / Math.sqrt(8 + size);
    return { doc, score: overlap * (rating - 2.5), shared: [...new Set(shared.sort((a, b) => worth(b) - worth(a)).map(topic => themeOf(topic) || topic))] };
  }).sort((a, b) => b.score - a.score);
}

const RANKING = 3;
const MONTH = 30 * 24 * 60 * 60_000;
function readSaved(file) {
  try { return file ? JSON.parse(fs.readFileSync(file, 'utf8')) : []; } catch { return []; }
}
// The headings are bulky and have done their job once books are ranked.
const slim = ({ subject, ...doc }) => doc;

/** Next in the series, more by the author and similar books, from Open Library. */
export function createRecommender(options = {}) {
  // Open Library asks for about one request a second.
  const transport = politeFetch(options.fetch || globalThis.fetch, options.spacingMs ?? 1000);
  const remembered = new Map();
  // Answers are kept on disk for a month, so a whole library is only looked up once.
  const saved = new Map(readSaved(options.cacheFile));
  function keep(key, data) {
    saved.set(key, { at: Date.now(), data });
    while (saved.size > 500) saved.delete(saved.keys().next().value);
    if (!options.cacheFile) return;
    try {
      fs.writeFileSync(`${options.cacheFile}.tmp`, JSON.stringify([...saved]), { mode: 0o600 });
      fs.renameSync(`${options.cacheFile}.tmp`, options.cacheFile);
    } catch { /* only a cache: it is looked up again next time */ }
  }
  // Raise RANKING when the ranking changes, so saved answers are made again.
  const keyOf = item => JSON.stringify([RANKING, item.title, item.authors, item.tags, [...themesIn(item.description)]]);
  const isKnown = item => Date.now() - (saved.get(keyOf(item))?.at || 0) < MONTH;

  async function getJson(url) {
    const response = await transport(url, { headers: { Accept: 'application/json', 'User-Agent': options.application || 'Kindred' }, timeoutMs: 15000 });
    if (!response.ok) throw new Error(response.status === 429 ? 'Open Library is busy. Try again in a minute.' : `Open Library did not answer (status ${response.status}).`);
    return response.json();
  }

  async function ask(q, limit, sort) {
    const url = new URL(SEARCH_URL);
    url.search = new URLSearchParams({ q, limit: String(limit), fields: FIELDS, ...(sort ? { sort } : {}) });
    return (await getJson(url)).docs || [];
  }

  // Search results leave the description out.
  async function describe(key) {
    const { description } = await getJson(new URL(`${key}.json`, SEARCH_URL));
    return description?.value || description || '';
  }

  async function look(item) {
    const authors = list(item.authors);
    const title = cleanLookupTitle(item.title, authors);
    const records = (await ask(`title:${quoted(title)}${authors.length ? ` author:${quoted(surname(authors[0]))}` : ''}`, 8, 'readinglog'))
      .filter(doc => titleKey(doc.title) === titleKey(title));
    const work = records[0];
    // Records of one book are often split, each with part of the headings.
    const subjects = [...new Set([...list(item.tags), ...records.filter(doc => doc.author_key?.[0] === work.author_key?.[0]).flatMap(doc => list(doc.subject))])];

    const seriesKey = records.find(doc => doc.series_key?.length)?.series_key[0];
    const author = work?.author_key?.[0] ? `author_key:${work.author_key[0]}` : authors.length ? `author:${quoted(authors[0])}` : '';
    const wanted = topics(subjects);
    const described = themesIn(item.description || (work && await describe(work.key)));
    const main = [...described.keys()].filter(theme => described.get(theme) === 1);
    const themes = new Set([...(main.length ? main : described.keys()), ...[...wanted].map(themeOf).filter(theme => theme && theme !== SUPPORTING)]);
    const telling = [...wanted, ...themes].filter(topic => !BROAD.test(topic));
    const useful = telling.length ? telling : [...wanted];
    const headings = [...new Set([...headingsFor([...themes]), ...subjects.filter(subject => [...topics(subject)].some(topic => useful.includes(topic)))])].slice(0, 30);

    const either = values => `(${values.map(value => `subject:${quoted(value)}`).join(' OR ')})`;
    const genres = genresOf(subjects);

    const [series, byAuthor, like] = await Promise.all([
      seriesKey ? ask(`series_key:${seriesKey}`, 50) : [],
      author ? ask(`${author} language:eng`, 40, 'readinglog').then(docs => (docs.length ? docs : ask(author, 40, 'readinglog'))) : [],
      // ponytail: English only, as Open Library's headings are; a book's own language is too often wrong to filter by.
      headings.length ? ask(`${either(headings)} ${genres.length && themes.size < 2 ? `${either(genres)} ` : ''}language:eng readinglog_count:[15 TO *]`, 200) : [],
    ]);
    return { title, authors: authors.length ? authors : list(work?.author_name), found: Boolean(work), seriesKey, genre: telling.length ? '' : useful.slice(0, 2).join(' and '), series: series.map(slim),
      similar: rankSimilar(subjects, like, described).slice(0, 50).map(({ doc, shared }) => ({ doc: slim(doc), shared: shared.slice(0, 2) })),
      // Anthologies list every contributor; the book is the first one's.
      byAuthor: byAuthor.filter(doc => !work || list(work.author_key).includes(doc.author_key?.[0])).map(slim) };
  }

  // `remembered` only joins up lookups already on their way.
  async function answerFor(item) {
    const key = keyOf(item);
    if (isKnown(item)) return saved.get(key).data;
    if (!remembered.has(key)) remembered.set(key, look(item).then(data => { keep(key, data); return data; }).finally(() => remembered.delete(key)));
    return remembered.get(key);
  }

  const ownedKeys = new WeakMap(); // one list of books is checked against many times
  function keysFor(owned) {
    if (!ownedKeys.has(owned)) {
      ownedKeys.set(owned, owned.map(book => ({ key: titleKey(cleanLookupTitle(book.title, list(book.authors)), list(book.authors)), names: list(book.authors).map(surname) })));
    }
    return ownedKeys.get(owned);
  }

  async function recommend(item, owned = []) {
    const { title, authors, found, seriesKey, genre, series, byAuthor, similar } = await answerFor(item);

    // Books already here, plus anything shown further up the page.
    const seen = [{ key: titleKey(title, authors), names: authors.map(surname) }, ...keysFor(owned)];
    const fresh = doc => {
      const entry = { key: titleKey(doc.title, list(doc.author_name)), names: list(doc.author_name).map(surname) };
      if (!entry.key || !doc.author_name || seen.some(book => book.key === entry.key && (!book.names.length || book.names.some(name => entry.names.includes(name))))) return false;
      seen.push(entry);
      return true;
    };
    const card = (doc, extra) => ({
      id: doc.key, title: doc.title, authors: list(doc.author_name).slice(0, 2), year: doc.first_publish_year || null,
      coverUrl: doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg?default=false` : '',
      url: `https://openlibrary.org${doc.key}`, ...extra,
    });

    const place = doc => Number.parseFloat(doc.series_position?.[doc.series_key?.indexOf(seriesKey)]) || Infinity;
    const current = Math.min(...series.filter(doc => titleKey(doc.title) === titleKey(title)).map(place), Infinity);
    const inOrder = [...series].sort((a, b) => place(a) - place(b));
    // What comes after this book first, then what came before it.
    const nextFirst = current === Infinity ? inOrder : [...inOrder.filter(doc => place(doc) > current), ...inOrder.filter(doc => place(doc) <= current)];
    const seriesName = series[0]?.series_name?.[series[0].series_key.indexOf(seriesKey)] || '';

    const result = {
      title, authors, found,
      series: { name: seriesName, books: nextFirst.filter(doc => !isBundle(doc.title) && fresh(doc)).slice(0, 6).map(doc => card(doc, { why: place(doc) === Infinity ? '' : `Book ${place(doc)}` })) },
      author: { name: authors[0] || '', books: byAuthor.filter(doc => !isBundle(doc.title) && fresh(doc)).slice(0, 6).map(doc => card(doc, { why: doc.first_publish_year > 1800 ? String(doc.first_publish_year) : '' })) },
      // `genre` is set when a genre is all there was to go on.
      similar: { genre, books: [] },
    };
    const writers = new Set(authors.map(surname));
    for (const { doc, shared } of similar) {
      if (!/[a-z]/i.test(doc.title)) continue; // listed under its original Japanese or Russian title
      if (result.similar.books.length === 12) break;
      const names = list(doc.author_name).map(surname);
      if (Number.parseFloat(doc.series_position?.[0]) > 1) continue; // nobody starts at book five
      // One book per writer, and never this one's: that is the list above.
      if (isBundle(doc.title) || names.some(name => writers.has(name)) || !fresh(doc)) continue;
      names.forEach(name => writers.add(name));
      result.similar.books.push(card(doc, { why: shared.slice(0, 2).join(', ') }));
    }
    return result;
  }
  return Object.assign(recommend, { isKnown });
}

const sameBook = book => `${titleKey(book.title, book.authors)}|${surname(book.authors[0] || '')}`;

/** One set of suggestions from the suggestions of many books. */
export function combine(results) {
  const found = results.filter(result => result.found); // without a match there is nothing solid to go on
  const shown = new Set();
  const once = book => !shown.has(sameBook(book)) && Boolean(shown.add(sameBook(book)));
  const because = (book, titles) => ({ ...book, because: [...new Set(titles)].slice(0, 2) });

  const bySeries = new Map();
  for (const { series } of found) if (series.name && series.books.length && !bySeries.has(series.name)) bySeries.set(series.name, series.books[0]);
  const series = [...bySeries].map(([name, book]) => ({ ...book, why: [name, book.why].filter(Boolean).join(', ') })).filter(once);

  const perAuthor = new Map();
  for (const { title, author } of found) {
    const name = surname(author.name);
    if (author.books.length && !perAuthor.has(name)) perAuthor.set(name, author.books.filter(once).slice(0, 2).map(book => because({ ...book, why: '' }, [title])));
  }

  // Suggested by several of your books, and high on their lists, comes first.
  const scores = new Map();
  for (const { title, similar } of found) {
    similar.books.forEach((book, rank) => {
      const entry = scores.get(sameBook(book)) || { book, score: 0, titles: [] };
      entry.score += (similar.genre ? 0.3 : 1) / (rank + 4);
      entry.titles.push(title);
      scores.set(sameBook(book), entry);
    });
  }
  const writers = new Set(found.flatMap(result => result.authors.map(surname)));
  const similar = [];
  for (const { book, titles } of [...scores.values()].sort((a, b) => b.score - a.score)) {
    const names = book.authors.map(surname);
    if (names.some(name => writers.has(name)) || !once(book)) continue;
    names.forEach(name => writers.add(name));
    similar.push(because(book, titles));
    if (similar.length === 24) break;
  }
  return { series, authors: [...perAuthor.values()].flat().slice(0, 18), similar };
}

/** Suggestions for a whole library, growing while the books are looked up. */
export function createLibraryRecommender(recommend) {
  let running = false;
  let error = '';

  async function lookUp(books) {
    running = true;
    error = '';
    for (const book of books) {
      try { await recommend(book); } catch (problem) { error = problem.message; break; }
    }
    running = false;
  }

  return async function forYou(owned, { start = false } = {}) {
    // ponytail: the 60 newest books, at about four seconds each the first time.
    const seen = new Set();
    const books = owned.filter(item => item.type === 'book' && item.title && !seen.has(titleKey(item.title, list(item.authors))) && seen.add(titleKey(item.title, list(item.authors))))
      .sort((a, b) => String(b.addedAt || '').localeCompare(String(a.addedAt || ''))).slice(0, 60);
    const missing = books.filter(book => !recommend.isKnown(book));
    if (start && missing.length && !running) lookUp(missing);
    const ready = books.filter(book => recommend.isKnown(book));
    return { running, error, done: ready.length, total: books.length, ...combine(await Promise.all(ready.map(book => recommend(book, owned)))) };
  };
}
