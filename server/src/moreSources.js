import express from 'express';
import { createHardcoverProvider } from '@kindred/provider-hardcover';
import { createDoesTheDogDieProvider } from '@kindred/provider-doesthedogdie';
import { createLibraryThingProvider } from '@kindred/provider-librarything';
import { bookTags, describedAs, fitOf, parseQuery, spellingsOf, standardAbout, standardContent } from '@kindred/tags';
import { bookKey, collapseSeries } from './storygraphShelf.js';

/**
 * Hardcover and DoesTheDogDie for the shelf: what is in each book, from more
 * readers than StoryGraph alone. Each book is looked up once, again every month
 * when found and every week when not; one request at a time, gently.
 */

const DAY = 86_400_000;
const RECHECK_FOUND = 30 * DAY;
const RECHECK_MISSES = 7 * DAY;
const KEEP = 80; // answers kept per side for one book

// Subjects that say nothing about taste.
const VAGUE = new Set(['fiction', 'general', 'adult', 'novel', 'novels', 'literature', 'english', 'books', 'ebook', 'kindle', 'audiobook', 'nonfiction', 'non-fiction', 'adult fiction']);
const key = text => String(text || '').toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
// "The Complete Series Boxset", "Books 1-3": bundles of books, not books.
const BUNDLE = /\b(box ?set|boxed set|complete (series|collection|trilogy)|series collection|collection:|omnibus|books? \d+ ?(-|–|to|&) ?\d+|\d+ book (set|series|collection))\b/i;
// Subjects nearly every book has say little: their weight shrinks with how common they are.
const BROAD = new Map(Object.entries({ 'science fiction': 0.25, fantasy: 0.2, adventure: 0.25, 'young adult': 0.3, romance: 0.3, contemporary: 0.3, classics: 0.3, lgbtq: 0.3, mystery: 0.4, thriller: 0.5, thrillers: 0.5, 'action & adventure': 0.3, 'literary fiction': 0.4, history: 0.3, war: 0.5, suspense: 0.5 }));
const sharp = subject => BROAD.get(subject) ?? 1;

// The standard name each subject key stands for, for showing it.
const NAMES = new Map();
/** What a book is about, as subject keys: its genres and tags in Kindred's standard names. */
export const subjectsOf = book => [...new Set([...(book.genres || []), ...(book.tags || [])]
  .flatMap(entry => standardAbout(entry.name || entry))
  .map(found => (typeof found === 'string' ? found : found.other))
  .map(name => { const id = key(name); if (!NAMES.has(id)) NAMES.set(id, name); return id; })
  .filter(entry => entry && !VAGUE.has(entry)))];
export const subjectName = id => NAMES.get(id) || id.replace(/\b\w/g, letter => letter.toUpperCase());
const contentKeys = list => [...new Set((list || []).flatMap(entry => standardContent(entry.name || entry)).map(key))];
/** Search options with each standard name sent in every spelling Hardcover uses. */
export function withSpellings(options) {
  const spell = list => (list || []).map(name => spellingsOf(name));
  return { ...options, subjects: spell(options.subjects), with: spell(options.with), without: spell(options.without) };
}

/**
 * What you like, from the shelf: subjects of every book (twice for books you
 * finished or are reading) and moods from StoryGraph's taste, else Hardcover's.
 */
export function profileFrom(items, { moods = [], active = new Set() } = {}) {
  const subjects = new Map();
  const hcMoods = new Map();
  for (const item of items) {
    const weight = active.has(item.id) ? 2 : 1;
    const own = subjectsOf({ genres: item.hardcover?.genres || [], tags: item.tags || [] });
    for (const subject of own) subjects.set(subject, (subjects.get(subject) || 0) + weight);
    for (const [mood, count] of Object.entries(item.hardcover?.moods || {})) hcMoods.set(mood, (hcMoods.get(mood) || 0) + weight * Math.min(count, 10) / 10);
  }
  const top = map => [...map.entries()].sort((a, b) => b[1] - a[1]);
  const moodList = moods.length ? moods : top(hcMoods);
  const weighed = top(subjects).map(([subject, weight]) => [subject, weight * sharp(subject)]).sort((a, b) => b[1] - a[1]);
  return { subjects: new Map(weighed.slice(0, 40)), moods: new Map(moodList.slice(0, 6)) };
}

/**
 * Orders books: "for-you" by how well moods and subjects fit your shelf (a
 * little popularity breaks ties), "gems" the same but favouring books few have
 * read, "popular" by readers. `like` adds closeness to one book. Adds `why`.
 */
export function rankBooks(books, profile, { sort = 'for-you', like = null, have = new Set(), relevance = false } = {}) {
  // For free-text searches, Hardcover's own order (how well the words matched) counts too.
  const place = new Map(books.map((book, index) => [book.id, 1 - index / Math.max(1, books.length)]));
  const maxSubject = Math.max(1, ...profile.subjects.values());
  const maxMood = Math.max(0.001, ...profile.moods.values());
  const likeSubjects = like ? new Set(subjectsOf(like)) : null;
  const likeMoods = like ? new Set(like.moods || []) : null;
  const likeWarnings = like ? new Set(contentKeys(like.warnings)) : null;
  const scored = collapseSeries(books.filter(book => !BUNDLE.test(book.title))).map(book => {
    const subjects = subjectsOf(book);
    const sharedSubjects = subjects.filter(subject => profile.subjects.has(subject)).sort((a, b) => profile.subjects.get(b) - profile.subjects.get(a));
    const sharedMoods = (book.moods || []).filter(mood => profile.moods.has(mood)).sort((a, b) => profile.moods.get(b) - profile.moods.get(a));
    const subjectFit = sharedSubjects.slice(0, 5).reduce((sum, subject) => sum + profile.subjects.get(subject) / maxSubject, 0);
    const moodFit = sharedMoods.slice(0, 4).reduce((sum, mood) => sum + profile.moods.get(mood) / maxMood, 0);
    let likeness = 0;
    if (like) {
      const same = (list, set) => list.filter(entry => set.has(entry)).length / Math.max(1, set.size);
      likeness = 3 * same(subjects.filter(subject => sharp(subject) === 1), new Set([...likeSubjects].filter(subject => sharp(subject) === 1))) + 2 * same(book.moods || [], likeMoods) + same(contentKeys(book.warnings), likeWarnings);
    }
    const fame = Math.log10(1 + (book.readers || 0));
    const liked = book.rating ? (book.rating - 3.6) * (book.ratingsCount >= 5 ? 1 : 0.3) : 0;
    const taste = subjectFit * 1.5 + moodFit + likeness + (relevance ? 2 * place.get(book.id) : 0);
    // Books almost nobody has read are often duplicates or odd editions.
    const unknown = (book.readers || 0) < 5 ? 1 : 0;
    const score = sort === 'popular' ? book.readers || 0
      : sort === 'gems' ? taste + liked - 0.6 * Math.max(0, fame - 2.5) - 0.8 * unknown
        : taste + 0.15 * fame + 0.5 * liked - 0.8 * unknown;
    const why = [
      sharedMoods.slice(0, 2).join(', '),
      [...sharedSubjects].sort((a, b) => sharp(b) - sharp(a)).slice(0, 3).map(subjectName).join(', '),
      book.readers ? `${book.readers.toLocaleString('en')} reader${book.readers === 1 ? '' : 's'}${book.rating && book.ratingsCount >= 3 ? `, ${book.rating.toFixed(1)} stars` : ''}` : 'Barely read yet',
    ].filter(Boolean).join(' · ');
    return { ...book, owned: have.has(bookKey(book.title, book.authors)), why, score };
  });
  return scored.sort((a, b) => b.score - a.score);
}

/** Open Library's books with every subject asked (any spelling of each), most read first. */
export async function openLibraryBySubject(parsed, { fetchImpl = fetch } = {}) {
  const clause = name => `subject:(${spellingsOf(name).slice(0, 6).map(spelling => `"${spelling.toLowerCase().replace(/"/g, '')}"`).join(' OR ')})`;
  const q = parsed.about.slice(0, 3).map(clause).join(' AND ');
  const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&fields=key,title,author_name,subject,readinglog_count,first_publish_year,number_of_pages_median,cover_i&sort=readinglog&limit=40`;
  const response = await fetchImpl(url, { headers: { 'user-agent': 'Kindred (personal book manager)' }, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Open Library answered ${response.status}`);
  const { docs = [] } = await response.json();
  return docs.map(doc => ({
    id: `ol:${doc.key}`, title: doc.title, authors: doc.author_name || [], year: doc.first_publish_year || null, pages: doc.number_of_pages_median || null,
    subjects: (doc.subject || []).slice(0, 60), readers: doc.readinglog_count || 0, url: `https://openlibrary.org${doc.key}`,
    coverUrl: doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg` : '', genres: [], tags: [], warnings: [], moods: [],
  }));
}

const RANK = { 'to-read': 1, 'did-not-finish': 2, paused: 2, 'currently-reading': 3, read: 4 };
/**
 * Where Kindred has a book: your reading on the Kindle first, then a pause or
 * give-up you set, then what StoryGraph says (to-read, read).
 */
export function kindredStatus(item, record) {
  let status = record?.status === 'finished' ? 'read' : record?.status === 'reading' ? 'currently-reading' : null;
  const held = item.storygraphHold;
  if (held && status === 'currently-reading' && (record?.lastReadAt || 0) <= held.at) status = held.status;
  if (item.storygraphStatus === 'read') return 'read';
  if (!status && held) return held.status;
  return status || item.storygraphStatus || (item.upNext ? 'to-read' : null);
}

export function createMoreSources({ store, keyFor, searchStoryGraph = null, searchOpenLibrary = parsed => openLibraryBySubject(parsed), catalogue = null, reading = null, onFinished = () => {}, taste = null, now = Date.now, pause = ms => new Promise(resolve => setTimeout(resolve, ms)), gapMs = 1200, dddGapMs = 4000, log = () => {}, cache = null, makeHardcover = token => createHardcoverProvider({ token }), makeDdd = apiKey => createDoesTheDogDieProvider({ apiKey }), makeLibraryThing = token => createLibraryThingProvider({ token }) }) {
  const state = { running: false, done: 0, total: 0, foundHardcover: 0, foundDdd: 0, at: null, error: '' };
  const syncState = { running: false, at: null, pushed: 0, pulled: 0, error: '' };
  let queue = Promise.resolve();
  const serial = task => (queue = queue.then(task, task));
  const hardcover = () => { const key = keyFor('hardcover'); return key ? makeHardcover(key) : null; };
  const ddd = () => { const key = keyFor('doesTheDogDie'); return key ? makeDdd(key) : null; };
  const libraryThing = () => { const key = keyFor('libraryThing'); return key ? makeLibraryThing(key) : null; };
  const talpaState = { remaining: null, note: '' };

  const books = () => Object.values(store.read().libraries || {})
    .flatMap(library => (library.items || []).filter(item => (item.type || 'book') === 'book').map(item => ({ library, item })));
  const due = (checkedAt, found) => !checkedAt || now() - checkedAt > (found ? RECHECK_FOUND : RECHECK_MISSES);
  const yearOf = item => Number(String(item.publishedDate || item.year || '').slice(0, 4)) || null;

  async function hardcoverFor(hc, item) {
    const book = await hc.find({ title: item.title, authors: item.authors || [], isbn: item.isbn || '' });
    if (!book) return null;
    await pause(gapMs);
    const tags = await hc.tags(book.id);
    return {
      // The title it has on Hardcover: for a translation, the original's ("Dune" for "Der Wüstenplanet").
      id: book.id, url: book.url, title: book.title, authors: book.authors, rating: book.rating, ratingsCount: book.ratingsCount, readers: book.readers,
      moods: tags.moods, warnings: tags.warnings, genres: tags.genres.slice(0, 12), tags: tags.tags.slice(0, 20),
    };
  }

  /** DoesTheDogDie knows books by their original title: a translation is looked up as the original first. */
  async function dddFor(client, item, hardcover = item.hardcover) {
    const original = hardcover?.title && bookKey(hardcover.title, []) !== bookKey(item.title, []) ? hardcover.title : '';
    let found = original ? await client.find({ title: original, year: null }) : null;
    if (!found) found = await client.find({ title: item.title, year: yearOf(item) });
    if (!found) return null;
    await pause(dddGapMs);
    const answers = await client.answers(found.id);
    return { id: found.id, url: found.url, yes: answers.yes.slice(0, KEEP), no: answers.no.slice(0, KEEP) };
  }

  /** Looks up every book due for it. `only` limits it to those item ids and asks again. */
  function fill({ force = false, only = null } = {}) {
    return serial(async () => {
      let hc = hardcover();
      let dog = ddd();
      if (!hc && !dog) return { ...state };
      const slowed = [];
      const groups = new Map();
      for (const entry of books()) {
        const { item } = entry;
        const wanted = only ? only.includes(item.id)
          : force || (hc && due(item.hardcoverCheckedAt, item.hardcover)) || (dog && due(item.dddCheckedAt, item.ddd));
        if (!wanted) continue;
        const key = bookKey(item.title, item.authors);
        groups.set(key, [...(groups.get(key) || []), entry]);
      }
      Object.assign(state, { running: true, done: 0, total: groups.size, foundHardcover: 0, foundDdd: 0, error: '' });
      try {
        for (const group of groups.values()) {
          const { item } = group[0];
          const patch = {};
          const asked = only || force;
          if (hc && (asked || due(item.hardcoverCheckedAt, item.hardcover))) {
            try {
              patch.hardcover = await hardcoverFor(hc, item);
              patch.hardcoverCheckedAt = now();
              if (patch.hardcover) state.foundHardcover += 1;
            } catch (error) {
              // Asked to slow down: this source rests until the next run; the other goes on.
              if (error.code === 'busy') { hc = null; slowed.push('Hardcover'); } else log(`Hardcover lookup failed for ${item.title}: ${error.message}`);
            }
            await pause(gapMs);
          }
          if (dog && (asked || due(item.dddCheckedAt, item.ddd))) {
            try {
              patch.ddd = await dddFor(dog, item, patch.hardcover ?? item.hardcover);
              patch.dddCheckedAt = now();
              if (patch.ddd) state.foundDdd += 1;
            } catch (error) {
              if (error.code === 'busy') { dog = null; slowed.push('DoesTheDogDie'); } else log(`DoesTheDogDie lookup failed for ${item.title}: ${error.message}`);
            }
            await pause(dddGapMs);
          }
          if (Object.keys(patch).length) for (const { library, item: copy } of group) store.updateItem(library.id, copy.id, patch);
          state.done += 1;
          if (!hc && !dog) break;
        }
        if (slowed.length) state.error = `${slowed.join(' and ')} asked Kindred to slow down; the rest waits for the next run.`;
      } catch (error) {
        state.error = error.message;
      } finally {
        state.running = false;
        state.at = now();
      }
      return { ...state };
    });
  }

  const cached = async (key, ttl, load) => {
    const kept = cache?.get(key);
    if (kept && now() - kept.at < ttl) return kept.value;
    const value = await load();
    cache?.set(key, value);
    return value;
  };

  const needHardcover = () => {
    const hc = hardcover();
    if (!hc) throw Object.assign(new Error('Save your Hardcover key in Settings first.'), { status: 409 });
    return hc;
  };
  // Shelf items, and which ones you finished or are reading (from StoryGraph's taste).
  function profile() {
    const items = books().map(({ item }) => item);
    const mine = taste?.() || {};
    const active = new Set((mine.sources || []).map(item => item.id));
    return profileFrom(items, { moods: mine.moods || [], active });
  }
  // Books on your shelf, by their own title and, for a translation, the original's: "Dune" is owned when "Der Wüstenplanet" is.
  const have = () => new Set(books().flatMap(({ item }) => [bookKey(item.title, item.authors),
    ...(item.hardcover?.title ? [bookKey(item.hardcover.title, item.hardcover.authors?.length ? item.hardcover.authors : item.authors)] : [])]));
  const HC_PAGES = 2; // Hardcover hands out 25 at a time; Kindred ranks 50 at once.

  async function pool(hc, options, page) {
    const out = [];
    let found = 0;
    for (let index = 0; index < HC_PAGES; index += 1) {
      const answer = await cached(`discover:${JSON.stringify([options, (page - 1) * HC_PAGES + index + 1])}`, DAY, () => hc.discover(options, { page: (page - 1) * HC_PAGES + index + 1, perPage: 25 }));
      found = answer.found;
      out.push(...answer.books);
      if (answer.books.length < 25) break;
    }
    return { books: out, found, more: found > page * HC_PAGES * 25 };
  }

  /**
   * Books by mood, subject, length, what is in them and free text, from
   * Hardcover, ranked for you. When too few have all the moods asked for,
   * the moods rank the books instead of ruling them out.
   */
  async function discover(options, { page = 1, sort = 'for-you' } = {}) {
    const hc = needHardcover();
    options = withSpellings(options);
    let answer = await pool(hc, options, page);
    let soft = false;
    if (options.moods?.length && answer.found < 20 && page === 1) {
      const loose = await pool(hc, { ...options, moods: [] }, page);
      if (loose.found > answer.found) {
        const asked = new Set(options.moods);
        const strict = new Set(answer.books.map(book => book.id));
        loose.books.sort((a, b) => (strict.has(b.id) - strict.has(a.id)) || (b.moods.filter(mood => asked.has(mood)).length - a.moods.filter(mood => asked.has(mood)).length));
        answer = loose;
        soft = true;
      }
    }
    const mine = profile();
    if (soft) for (const mood of options.moods) mine.moods.set(mood, Math.max(...mine.moods.values(), 1) * 1.5);
    const ranked = rankBooks(answer.books, mine, { sort, have: have(), relevance: Boolean(options.about) });
    return { books: ranked, found: answer.found, more: answer.more, soft };
  }

  /**
   * A search in plain words ("end of the world book with sexual themes") across
   * every source at once: Hardcover by tags and by what descriptions say, Open
   * Library by its library subjects, StoryGraph by mood, pace and genre. Books
   * from the others get what's in them from their Hardcover copy; every book is
   * checked against everything asked before it is kept.
   */
  async function ask(text, { sort = 'for-you' } = {}) {
    const hc = needHardcover();
    const parsed = parseQuery(text);
    const asked = parsed.about.length + parsed.with.length + parsed.without.length + parsed.moods.length + (parsed.length ? 1 : 0);
    // LibraryThing's Talpa reads the whole sentence for what it means; each work is found on Hardcover by ISBN.
    const fromTalpa = async () => {
      const lt = libraryThing();
      if (!lt || !String(text).trim()) return [];
      const id = `talpa:${String(text).toLowerCase().replace(/\s+/g, ' ').trim()}`;
      const kept = cache?.get(id);
      let answer = kept && now() - kept.at < 7 * DAY ? kept.value : null;
      if (!answer) {
        answer = await lt.talpa(text, { limit: 30 });
        cache?.set(id, answer);
        if (Number.isFinite(answer.remaining)) talpaState.remaining = answer.remaining;
      }
      talpaState.note = answer.warning || '';
      const copies = await hc.byIsbns(answer.works.flatMap(work => work.isbns.slice(0, 5)));
      return answer.works.map(work => {
        const copy = copies.find(book => book.isbns.some(isbn => work.isbns.includes(isbn))) || null;
        return { book: copy || { id: `lt:${work.workId}`, title: work.title, authors: [], url: work.url, genres: [], tags: [], warnings: [], moods: [] }, rank: work.rank, url: work.url };
      });
    };
    // Kindred's own catalogue, searched by meaning: the closest books, while they stay close to the best one.
    const fromMeaning = async () => {
      if (!catalogue?.ready()) return [];
      const near = await catalogue.search(text, { count: 120 });
      // Each book's match is weighed against the best one's: 1 is the best.
      return near.filter(({ match }) => match >= 0.55).slice(0, 60).map(({ book, match }) => ({ book, similarity: match }));
    };
    const meaningQuietly = () => fromMeaning().catch(error => { log(`Catalogue: ${error.message}`); return []; });
    if (!asked && !parsed.like) {
      // Nothing Kindred has a tag for: Talpa's reading of it first, then Hardcover's own word search.
      const [near, talpa, answer] = await Promise.all([
        meaningQuietly(),
        fromTalpa().catch(error => { log(`Talpa: ${error.message}`); talpaState.note = error.message; return []; }),
        parsed.rest.length ? pool(hc, { about: parsed.rest.join(' ') }, 1) : Promise.resolve({ books: [], found: 0 }),
      ]);
      const seen = new Set();
      const books = [
        ...near.map(({ book, similarity }) => ({ ...lean(book), sources: ['Hardcover'], meaning: similarity })),
        ...talpa.map(({ book, rank }) => ({ ...lean(book), sources: ['LibraryThing'], talpaRank: rank })),
        ...rankBooks(answer.books, profile(), { sort, have: have(), relevance: true }).map(book => ({ ...lean(book), sources: ['Hardcover'] })),
      ].filter(book => { const id = bookKey(book.title, book.authors || []); if (seen.has(id)) return false; seen.add(id); return true; });
      const mine = have();
      for (const book of books) book.owned = book.owned ?? mine.has(bookKey(book.title, book.authors || []));
      return { parsed, books, found: books.length, loosened: false, sources: { Hardcover: near.length + answer.books.length, LibraryThing: talpa.length }, talpa: { on: Boolean(libraryThing()), remaining: talpaState.remaining, note: talpaState.note } };
    }
    const content = { with: parsed.with, without: parsed.without, length: parsed.length };
    const fromHardcover = async () => {
      const runs = [() => pool(hc, withSpellings({ ...content, subjects: parsed.about, moods: parsed.moods }), 1)];
      // Books a source never tagged that way, whose description says it.
      for (const name of parsed.about.slice(0, 3)) for (const words of describedAs(name)) runs.push(() => pool(hc, withSpellings({ ...content, described: words }), 1));
      const out = [];
      for (const run of runs) {
        try { out.push(...(await run()).books); } catch (error) { if (error.code === 'busy') break; throw error; }
      }
      return out;
    };
    const quietly = promise => promise.catch(error => { log(`Search: ${error.message}`); return []; });
    const [hcBooks, olBooks, sgBooks, ltBooks, near] = await Promise.all([
      fromHardcover(),
      quietly(parsed.about.length ? searchOpenLibrary(parsed) : Promise.resolve([])),
      quietly(searchStoryGraph ? searchStoryGraph(parsed) : Promise.resolve([])),
      fromTalpa().catch(error => { log(`Talpa: ${error.message}`); talpaState.note = error.message; return []; }),
      meaningQuietly(),
    ]);

    // One entry per book; the others borrow their Hardcover copy's tags, warnings and description.
    const byKey = new Map();
    const add = (book, source, copy = null) => {
      const id = bookKey(book.title, book.authors || []);
      const entry = byKey.get(id) || { book: copy || book, sources: [], extra: { tags: [], subjects: [], moods: [] } };
      if (!entry.sources.includes(source)) entry.sources.push(source);
      if (copy && entry.book !== copy && !entry.sources.includes('Hardcover')) entry.book = { ...copy, coverUrl: copy.coverUrl || book.coverUrl };
      entry.extra.subjects.push(...(book.subjects || []));
      if (source === 'StoryGraph') entry.extra.tags.push(...(book.tags || []));
      entry.extra.moods.push(...(source === 'StoryGraph' ? book.moods || [] : []));
      if (source === 'StoryGraph') Object.assign(entry, { storygraphId: book.id, pace: book.pace });
      byKey.set(id, entry);
    };
    for (const book of hcBooks) add(book, 'Hardcover');
    const others = [...olBooks.map(book => [book, 'Open Library']), ...sgBooks.map(book => [book, 'StoryGraph'])];
    const copies = others.length ? await match(others.map(([book]) => ({ title: book.title, authors: book.authors || [] })).slice(0, 60)).catch(() => []) : [];
    others.forEach(([book, source], index) => add(book, source, copies[index] || null));
    for (const { book, rank } of ltBooks) {
      add(book, 'LibraryThing');
      const entry = byKey.get(bookKey(book.title, book.authors || []));
      entry.talpaRank = Math.min(entry.talpaRank || Infinity, rank);
    }
    for (const { book, similarity } of near) {
      add(book, 'Hardcover');
      const entry = byKey.get(bookKey(book.title, book.authors || []));
      entry.meaning = Math.max(entry.meaning || 0, similarity);
      if (!entry.book.description) entry.book = { ...entry.book, description: book.description };
    }

    const checked = [...byKey.values()].map(entry => {
      const { book, extra } = entry;
      // Each source under its own name: Hardcover's tags, StoryGraph's genres, Open Library's subjects.
      const tags = bookTags({
        tags: extra.subjects,
        storygraph: { genres: extra.tags },
        hardcover: { genres: book.genres || [], tags: book.tags || [], warnings: (book.warnings || []).map(name => ({ name })) },
        description: book.description,
      });
      const moods = [...new Set([...(book.moods || []), ...extra.moods])];
      // Readers tagged it that way (Hardcover, StoryGraph, or two sources agreeing), or only a description or open subject list says so.
      const tagged = new Set([...tags.about, ...tags.content].filter(found => found.sources.includes('Hardcover') || found.sources.includes('StoryGraph') || found.sources.length > 1).map(found => found.name));
      const solid = [...parsed.about, ...parsed.with].every(name => tagged.has(name) || (name === 'Pandemic' && tagged.has('Pandemic/Epidemic')));
      return { entry, solid, fit: fitOf(tags, parsed, { moods, pages: book.pages || 0 }) };
    });
    // Talpa, or the meaning search, understood the sentence itself: those books stay unless they have something you said to leave out.
    const understood = entry => Boolean(entry.talpaRank || entry.meaning);
    let kept = checked.filter(({ fit, entry }) => fit.fits || (understood(entry) && !fit.clash.length));
    const loosened = kept.length < 5;
    // Too few with everything: the ones with most of it, nothing asked to be left out.
    if (loosened) kept = checked.filter(({ fit, entry }) => fit.score > 0 || (understood(entry) && !fit.clash.length)).sort((a, b) => b.fit.score - a.fit.score).slice(0, 40);
    const byId = new Map(kept.map(({ entry, fit, solid }) => [entry.book.id, { entry, fit, solid }]));
    const ranked = rankBooks(kept.map(({ entry }) => ({ ...entry.book, moods: [...new Set([...(entry.book.moods || []), ...entry.extra.moods])] })), profile(), { sort, have: have() })
      .sort((a, b) => (byId.get(b.id).fit.score - byId.get(a.id).fit.score) * (loosened ? 1 : 0) || byId.get(b.id).solid - byId.get(a.id).solid)
      .map(book => {
        const { entry, fit, solid } = byId.get(book.id);
        return { ...lean(book), sources: entry.sources, storygraphId: entry.storygraphId || '', pace: entry.pace || book.pace || '', missing: understood(entry) && !fit.fits ? [] : fit.missing, byDescription: !solid && !understood(entry), talpaRank: entry.talpaRank || null, meaning: entry.meaning || null };
      });
    // Closest in meaning first, a lift for fitting every tag and for Talpa's choices; the ranking above breaks ties.
    const weigh = (book, index) => 0.35 * (book.meaning || 0) + (byId.get(book.id).fit.fits ? 0.2 : 0)
      + (book.talpaRank ? 0.1 * Math.max(0, 1 - book.talpaRank / 30) + 0.05 : 0) + 0.04 * (1 - index / Math.max(1, ranked.length));
    if (sort === 'for-you' && ranked.some(book => book.meaning || book.talpaRank)) {
      const weights = new Map(ranked.map((book, index) => [book, weigh(book, index)]));
      ranked.sort((a, b) => weights.get(b) - weights.get(a));
    }
    const counts = {};
    for (const book of ranked) for (const source of book.sources) counts[source] = (counts[source] || 0) + 1;
    return { parsed, books: ranked, found: ranked.length, loosened, sources: counts, talpa: { on: Boolean(libraryThing()), remaining: talpaState.remaining, note: talpaState.note } };
  }
  const lean = ({ description, ...book }) => book;

  /** Books like one on your shelf: Hardcover's readers-also-liked, closest first. */
  async function like(itemId, { sort = 'for-you' } = {}) {
    const hc = needHardcover();
    const entry = books().find(({ item }) => item.id === itemId);
    if (!entry) throw Object.assign(new Error('That book is not on your shelf.'), { status: 404 });
    let seed = entry.item.hardcover;
    if (!seed) {
      const found = await hc.find({ title: entry.item.title, authors: entry.item.authors || [], isbn: entry.item.isbn || '' });
      if (!found) throw Object.assign(new Error('Hardcover does not know this book, so it cannot find others like it.'), { status: 404 });
      seed = { id: found.id, moods: {}, genres: found.genres.map(name => ({ name })), warnings: found.warnings.map(name => ({ name })) };
    }
    const ids = await cached(`similar:${seed.id}`, 7 * DAY, () => hc.similarIds(seed.id));
    let found = await cached(`similar-books:${seed.id}`, 7 * DAY, () => hc.byIds(ids.slice(0, 75)));
    // Few readers-also-liked: books sharing its main subjects fill in.
    const seedSubjects = subjectsOf({ genres: seed.genres || [] }).slice(0, 2).map(subjectName);
    if (found.length < 15 && seedSubjects.length) found = [...found, ...(await hc.discover(withSpellings({ subjects: seedSubjects, subjectsAny: true }), { perPage: 25 })).books];
    const likeBook = {
      genres: seed.genres || [], tags: entry.item.tags || [],
      moods: Object.entries(seed.moods || {}).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([mood]) => mood),
      warnings: (seed.warnings || []).map(warning => warning.name),
    };
    const mine = have();
    const self = bookKey(entry.item.title, entry.item.authors);
    const ranked = rankBooks(found.filter(book => bookKey(book.title, book.authors) !== self), profile(), { sort, like: likeBook, have: mine });
    return { books: ranked, found: ranked.length, title: entry.item.title };
  }

  /** Subjects to pick from: your shelf's first, then Hardcover's most used. */
  async function subjects() {
    const shelf = [...profile().subjects.keys()];
    const hc = hardcover();
    const all = hc ? await cached('subjects', 30 * DAY, () => hc.subjects()).catch(() => []) : [];
    const seen = new Set();
    const out = [];
    // Hardcover's genres in the standard names; ones Kindred has no name for come last.
    const standard = all.flatMap(entry => standardAbout(entry.name)).filter(found => typeof found === 'string');
    const others = all.flatMap(entry => standardAbout(entry.name)).filter(found => typeof found !== 'string').map(found => found.other);
    // Your shelf's standard names first, then its other tags.
    const known = new Set(standard.map(key));
    const isStandard = id => known.has(id) || standardAbout(subjectName(id)).some(found => typeof found === 'string');
    const shelfNames = [...shelf.filter(isStandard), ...shelf.filter(id => !isStandard(id))].map(subjectName);
    for (const name of [...shelfNames, ...standard, ...others]) {
      const id = key(name);
      if (!id || seen.has(id) || VAGUE.has(id)) continue;
      seen.add(id);
      out.push({ name, shelf: shelf.includes(id) });
    }
    return out;
  }

  /** Hardcover's copy of each book, for books found elsewhere (StoryGraph results). */
  async function match(wanted) {
    const hc = hardcover();
    if (!hc) return wanted.map(() => null);
    const keys = wanted.map(book => `match:${bookKey(book.title, book.authors || [])}`);
    const out = keys.map(key => { const kept = cache?.get(key); return kept && now() - kept.at < 7 * DAY ? kept : null; });
    const missing = wanted.filter((_, index) => !out[index]);
    if (missing.length) {
      const found = await hc.match(missing);
      let next = 0;
      wanted.forEach((_, index) => {
        if (out[index]) return;
        const value = found[next++] || null;
        cache?.set(keys[index], value);
        out[index] = { value };
      });
    }
    return out.map(entry => entry.value);
  }

  /**
   * Status, progress and stars with Hardcover, both ways, like StoryGraph:
   * the side that changed since the last sync wins; when both did, the further
   * along one does. A "read" on Hardcover is never moved back.
   */
  function sync() {
    return serial(async () => {
      const hc = hardcover();
      if (!hc || !reading) return { ...syncState };
      Object.assign(syncState, { running: true, pushed: 0, pulled: 0, error: '' });
      try {
        const mine = new Map((await hc.library()).map(entry => [entry.bookId, entry]));
        await pause(gapMs);
        const view = reading.view(Object.values(store.read().libraries || {}));
        const progress = new Map();
        for (const book of view.books) for (const id of book.itemIds) progress.set(id, book);
        const seen = new Set();
        for (const { library, item } of books()) {
          const id = item.hardcover?.id;
          if (!id || seen.has(id)) continue;
          seen.add(id);
          const copies = books().filter(entry => entry.item.hardcover?.id === id);
          const record = copies.map(entry => progress.get(entry.item.id)).find(Boolean);
          const local = kindredStatus(item, record);
          const theirs = mine.get(String(id)) || null;
          const remote = theirs?.status || null;
          const last = item.hardcoverSynced?.status ?? null;
          const remoteMoved = remote !== last;
          const localMoved = local !== null && local !== last;
          let status = remote;
          let userBook = theirs?.id || null;
          let readId = theirs?.readId || null;
          const patch = {};

          if (local && local !== remote && remote !== 'read' && localMoved && (!remoteMoved || (RANK[local] || 0) >= (RANK[remote] || 0))) {
            userBook = await hc.setStatus(id, local, userBook);
            status = local;
            syncState.pushed += 1;
            await pause(gapMs);
            if (!readId && ['currently-reading', 'read'].includes(local)) { readId = await hc.readOf(userBook); await pause(gapMs); }
            if (local === 'read') {
              readId = await hc.setProgress(userBook, 1, { readId, pages: theirs?.pages, finished: true });
              await pause(gapMs);
            }
          } else if (remote && remoteMoved && remote !== local) {
            if (remote === 'read' && record?.status !== 'finished') {
              reading.setPercent(item, library, 1, 'hardcover');
              onFinished(item);
              syncState.pulled += 1;
            } else if (['paused', 'did-not-finish'].includes(remote)) {
              // Kept until you open the book again; StoryGraph gets it on its next sync.
              patch.storygraphHold = { status: remote, at: now() };
              syncState.pulled += 1;
            }
          }

          let percent = record?.percent ?? null;
          if (status === 'currently-reading' && userBook) {
            const there = theirs?.percent ?? null;
            if (percent != null && (there == null || percent - there >= 0.01)) {
              readId = await hc.setProgress(userBook, percent, { readId, pages: theirs?.pages });
              syncState.pushed += 1;
              await pause(gapMs);
            } else if (there != null && (percent == null || there - percent >= 0.01)) {
              reading.setPercent(item, library, there, 'hardcover');
              percent = there;
              syncState.pulled += 1;
            }
          }

          // Stars you gave on finishing go to Hardcover too.
          const stars = item.storygraphRating ?? null;
          let rating = theirs?.rating ?? null;
          if (stars && status === 'read' && userBook && stars !== rating && stars !== item.hardcoverSynced?.rating) {
            await hc.setRating(userBook, stars);
            rating = stars;
            syncState.pushed += 1;
            await pause(gapMs);
          }
          Object.assign(patch, { hardcoverStatus: status, hardcoverSynced: { status, percent, rating, at: now() } });
          for (const copy of copies) store.updateItem(copy.library.id, copy.item.id, patch);
        }
      } catch (error) {
        syncState.error = error.code === 'busy' ? 'Hardcover asked Kindred to slow down; the rest waits for the next sync.' : error.message;
      } finally {
        syncState.running = false;
        syncState.at = now();
      }
      return { ...syncState };
    });
  }

  const status = () => ({ ...state, sync: { ...syncState }, hardcover: Boolean(keyFor('hardcover')), ddd: Boolean(keyFor('doesTheDogDie')), libraryThing: Boolean(keyFor('libraryThing')), talpaRemaining: talpaState.remaining });
  return { fill, sync, ask, discover, like, subjects, match, status };
}

const list = value => String(value || '').split(',').map(entry => entry.trim()).filter(Boolean);
const sortOf = req => (['for-you', 'gems', 'popular'].includes(req.query.sort) ? req.query.sort : 'for-you');

/** /api/v1/sources: Hardcover and DoesTheDogDie. */
export function createMoreSourcesRouter({ sources }) {
  const router = express.Router();
  const fail = (res, error) => res.status(error.status || 502).json({ error: error.message });
  router.get('/status', (_req, res) => res.json(sources.status()));
  router.post('/fill', (req, res) => {
    const only = Array.isArray(req.body?.only) ? req.body.only.map(String).slice(0, 50) : null;
    sources.fill({ force: req.body?.force === true, only }).catch(() => {});
    return res.status(202).json(sources.status());
  });
  router.post('/hardcover/sync', async (_req, res) => {
    try { return res.json(await sources.sync()); } catch (error) { return fail(res, error); }
  });
  router.get('/hardcover/discover', async (req, res) => {
    try {
      const page = Math.max(1, Math.min(50, Number(req.query.page) || 1));
      const options = {
        moods: list(req.query.moods).map(mood => mood.toLowerCase()),
        genres: list(req.query.genres),
        with: list(req.query.with),
        without: list(req.query.without),
        any: req.query.any === '1',
        length: String(req.query.length || ''),
        subjects: list(req.query.subjects),
        subjectsAny: req.query.subjectsAny === '1',
        about: String(req.query.about || '').slice(0, 200),
      };
      return res.json({ ...(await sources.discover(options, { page, sort: sortOf(req) })), page });
    } catch (error) { return fail(res, error); }
  });
  router.get('/hardcover/ask', async (req, res) => {
    try { return res.json(await sources.ask(String(req.query.q || '').slice(0, 300), { sort: sortOf(req) })); } catch (error) { return fail(res, error); }
  });
  router.get('/hardcover/like/:itemId', async (req, res) => {
    try { return res.json(await sources.like(req.params.itemId, { sort: sortOf(req) })); } catch (error) { return fail(res, error); }
  });
  router.get('/hardcover/subjects', async (_req, res) => {
    try { return res.json({ subjects: await sources.subjects() }); } catch (error) { return fail(res, error); }
  });
  router.post('/hardcover/match', async (req, res) => {
    const wanted = (Array.isArray(req.body?.books) ? req.body.books : []).slice(0, 30)
      .map(book => ({ title: String(book?.title || '').slice(0, 300), authors: Array.isArray(book?.authors) ? book.authors.map(String).slice(0, 5) : [] }))
      .filter(book => book.title);
    try { return res.json({ books: await sources.match(wanted) }); } catch (error) { return fail(res, error); }
  });
  return router;
}
