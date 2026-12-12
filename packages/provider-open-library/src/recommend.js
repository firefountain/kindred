import { cleanLookupTitle } from '@kindred/metadata-core';
import { politeFetch } from '@kindred/plugin-core';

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
const NOISE = /^(general|fiction|non ?fiction|novels?|literature|books?|adult|contemporary|popular|reviewed|in library|specimens|series|humou?r|short stories|news|comics|comic books|strips|american|english|british)$|staff picks|language|large type|new york times|bestsell|award|reading level|accessible|daisy|translation|juvenile|long now|fiction in|graphic novels|\b(american|english|british) |\b(de|des|du|et|la|le|les|el|los|las|y|und|der|spatial|guerras|romans|nouvelles|ficci[oó]n)\b/;
// True of thousands of books, so sharing one of these says little.
const BROAD = /^(science fiction|fantasy|fantasy fiction|epic|fantasy, epic|horror|horror (fiction|tales)|war|war stories|military|science|romance|thrillers?|suspense|suspense fiction|mystery|action|adventure|adventure stories|space opera|media tie-in|history|business|fiction .*)$/;
export function topics(subjects) {
  return new Set(list(subjects)
    .filter(subject => !/[:=]|\d{3}|fictitious|\(imaginary|[^\x20-\x7e]/i.test(subject))
    .map(subject => subject.toLowerCase())
    .flatMap(subject => subject.split(/^(juvenile )?fiction\b|^comics/.test(subject) ? /\s*(?:,|\/|--|\s-\s|&)\s*/ : /\s*(?:\/|--|\s-\s)\s*/))
    .map(topic => topic.replace(/(, fiction| in fiction| \(fiction\))$/, '').replace(/^(sci-?fi|science-fiction)$/, 'science fiction').trim())
    .filter(topic => topic.length > 2 && !NOISE.test(topic)));
}
const isFiction = subjects => list(subjects).some(subject => /fiction|fantasy|novel|horror|stories|romance|thriller/i.test(subject));
const GENRES = ['science fiction', 'fantasy', 'horror', 'romance', 'thriller', 'mystery'];
const genresOf = subjects => {
  const counts = GENRES.map(genre => list(subjects).filter(subject => subject.toLowerCase().includes(genre)).length);
  return GENRES.filter((_, index) => counts[index] && counts[index] >= Math.max(...counts) / 3);
};
// One stray "juvenile" heading is common on books for adults.
const forChildren = subjects => list(subjects).filter(subject => /juvenile|children's|picture book/i.test(subject)).length;

/** Other books like `docs`, best first, each with the topics it shares. */
export function rankSimilar(subjects, docs) {
  const wanted = topics(subjects);
  const genres = genresOf(subjects);
  const found = docs.map(doc => ({ doc, shared: [...topics(doc.subject)].filter(topic => wanted.has(topic)), size: topics(doc.subject).size }))
    .filter(({ doc, shared }) => shared.length
      && isFiction(doc.subject) === isFiction(subjects)
      // Two books about shipwrecks are not alike if one is a romance.
      && (!genres.length || genresOf(doc.subject).some(genre => genres.includes(genre)))
      && (forChildren(subjects) > 1 || !forChildren(doc.subject)));
  const frequency = {};
  for (const { shared } of found) for (const topic of shared) frequency[topic] = (frequency[topic] || 0) + 1;
  // "Epidemics" in common says more than "horror" in common.
  const rarity = topic => Math.log(1 + found.length / frequency[topic]) * (BROAD.test(topic) ? 0.25 : 1);
  return found.map(({ doc, shared, size }) => {
    const votes = doc.ratings_count || 0;
    const rating = ((doc.ratings_average || 0) * votes + 3.7 * 20) / (votes + 20); // few votes count for little
    const overlap = shared.reduce((sum, topic) => sum + rarity(topic), 0) / Math.sqrt(8 + size);
    return { doc, score: overlap * (rating - 2.5), shared: shared.sort((a, b) => rarity(b) - rarity(a)) };
  }).sort((a, b) => b.score - a.score);
}

/** Next in the series, more by the author and similar books, from Open Library. */
export function createRecommender(options = {}) {
  // Open Library asks for about one request a second.
  const transport = politeFetch(options.fetch || globalThis.fetch, options.spacingMs ?? 1000);
  const remembered = new Map();

  async function ask(q, limit, sort) {
    const url = new URL(SEARCH_URL);
    url.search = new URLSearchParams({ q, limit: String(limit), fields: FIELDS, ...(sort ? { sort } : {}) });
    const response = await transport(url, { headers: { Accept: 'application/json', 'User-Agent': options.application || 'Kindred' }, timeoutMs: 15000 });
    if (!response.ok) throw new Error(response.status === 429 ? 'Open Library is busy. Try again in a minute.' : `Open Library did not answer (status ${response.status}).`);
    return (await response.json()).docs || [];
  }

  async function look(item) {
    const authors = list(item.authors);
    const title = cleanLookupTitle(item.title, authors);
    const records = (await ask(`title:${quoted(title)}${authors.length ? ` author:${quoted(surname(authors[0]))}` : ''}`, 8, 'readinglog'))
      .filter(doc => titleKey(doc.title) === titleKey(title));
    const work = records[0];
    // Records of one book are often split, each with part of the headings.
    const subjects = [...list(item.tags), ...records.filter(doc => doc.author_key?.[0] === work.author_key?.[0]).flatMap(doc => list(doc.subject))];

    const seriesKey = records.find(doc => doc.series_key?.length)?.series_key[0];
    const author = work?.author_key?.[0] ? `author_key:${work.author_key[0]}` : authors.length ? `author:${quoted(authors[0])}` : '';
    const wanted = topics(subjects);
    const telling = [...wanted].filter(topic => !BROAD.test(topic));
    const useful = telling.length ? telling : [...wanted];
    const headings = [...new Set(subjects)].filter(subject => [...topics(subject)].some(topic => useful.includes(topic))).slice(0, 25);

    const either = values => `(${values.map(value => `subject:${quoted(value)}`).join(' OR ')})`;
    const genres = genresOf(subjects);

    const [series, byAuthor, like] = await Promise.all([
      seriesKey ? ask(`series_key:${seriesKey}`, 50) : [],
      author ? ask(`${author} language:eng`, 40, 'readinglog').then(docs => (docs.length ? docs : ask(author, 40, 'readinglog'))) : [],
      // ponytail: English only, as Open Library's headings are; a book's own language is too often wrong to filter by.
      headings.length ? ask(`${either(headings)} ${genres.length ? `${either(genres)} ` : ''}language:eng readinglog_count:[40 TO *]`, 100) : [],
    ]);
    return { title, authors: authors.length ? authors : list(work?.author_name), seriesKey, subjects, genre: telling.length ? '' : useful.slice(0, 2).join(' and '), series, like,
      // Anthologies list every contributor; the book is the first one's.
      byAuthor: byAuthor.filter(doc => !work || list(work.author_key).includes(doc.author_key?.[0])) };
  }

  return async function recommend(item, owned = []) {
    const key = JSON.stringify([item.title, item.authors, item.tags]);
    if (!remembered.has(key)) {
      if (remembered.size >= 200) remembered.delete(remembered.keys().next().value);
      const pending = look(item);
      remembered.set(key, pending);
      pending.catch(() => remembered.delete(key));
    }
    const { title, authors, seriesKey, subjects, genre, series, byAuthor, like } = await remembered.get(key);

    // Books already here, plus anything shown further up the page.
    const seen = [{ title, authors }, ...owned.map(book => ({ title: cleanLookupTitle(book.title, list(book.authors)), authors: list(book.authors) }))]
      .map(book => ({ key: titleKey(book.title, book.authors), names: book.authors.map(surname) }));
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
      series: { name: seriesName, books: nextFirst.filter(doc => !isBundle(doc.title) && fresh(doc)).slice(0, 6).map(doc => card(doc, { why: place(doc) === Infinity ? '' : `Book ${place(doc)}` })) },
      author: { name: authors[0] || '', books: byAuthor.filter(doc => !isBundle(doc.title) && fresh(doc)).slice(0, 6).map(doc => card(doc, { why: doc.first_publish_year > 1800 ? String(doc.first_publish_year) : '' })) },
      // `genre` is set when a genre is all there was to go on.
      similar: { genre, books: [] },
    };
    const writers = new Set(authors.map(surname));
    for (const { doc, shared } of rankSimilar(subjects, like)) {
      if (result.similar.books.length === 12) break;
      const names = list(doc.author_name).map(surname);
      // One book per writer, and never this one's: that is the list above.
      if (isBundle(doc.title) || names.some(name => writers.has(name)) || !fresh(doc)) continue;
      names.forEach(name => writers.add(name));
      result.similar.books.push(card(doc, { why: shared.slice(0, 2).join(', ') }));
    }
    return result;
  };
}
