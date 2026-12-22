import { cleanLookupTitle } from '@kindred/metadata-service';
import { toMetadataCandidate } from '@kindred/provider-storygraph';

/**
 * StoryGraph for the whole shelf:
 *  - fill: finds each book on StoryGraph and keeps its moods, pace, warnings;
 *  - sync: reading status and progress, both ways;
 *  - taste: the moods of the books you finish, and picks that match them;
 *  - discover: books by mood, pace and genre, for the Store.
 * Everything runs one request at a time with a pause between books.
 */

const DAY = 86_400_000;
const RECHECK_MISSES = 7 * DAY;
const RANK = { 'to-read': 1, 'did-not-finish': 2, paused: 2, 'currently-reading': 3, read: 4 };
const STALLED_AFTER = 30 * 86_400_000;
const FINISHED = 0.95;

const simple = text => String(text || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// "Hawkins, Rich" is Rich Hawkins.
export const authorName = name => (/^[^,]+,\s*[^,]+$/.test(String(name || '')) ? String(name).split(',').map(part => part.trim()).reverse().join(' ') : String(name || '').trim());
const surname = name => simple(authorName(name)).split(' ').at(-1) || '';
export const bookKey = (title, authors = []) => `${simple(cleanLookupTitle(title || '', authors)).replace(/ (a novel|book \d+)$/, '')}|${surname(authors[0])}`;

/** Ways to ask StoryGraph for a book, best first. */
export function lookupQueries(item) {
  const authors = item.authors || [];
  const author = authorName(authors[0]);
  const title = String(item.title || '').trim();
  const clean = cleanLookupTitle(title, authors).replace(/\s*\((?:[^)]*\b(?:book|series|vol(?:ume)?)\b[^)]*)\)\s*/gi, ' ').trim();
  // "The Plague Series (Book 1): The Last Plague" is The Last Plague.
  const afterColon = /^[^:]*\b(series|book|vol(ume)?|saga|trilogy|cycle)\b[^:]*:\s*(.+)$/i.exec(clean)?.[3]?.trim();
  const beforeColon = clean.includes(':') ? clean.split(':')[0].trim() : '';
  const titles = [...new Set([title, clean, afterColon, beforeColon].filter(value => value && value.length > 1))];
  return [...new Set([...titles.map(value => [value, author].filter(Boolean).join(' ')), ...titles])].map(query => ({ query, title: titles.find(value => query.startsWith(value)) || title }));
}

/** How well a search result's title fits: 0 no, 1 contains, 2 starts with, 3 same. */
export function titleFit(found, wanted) {
  const a = simple(found);
  const b = simple(wanted);
  if (!a || !b) return 0;
  if (a === b) return 3;
  if (a.startsWith(b) || b.startsWith(a)) return 2;
  return a.includes(b) || b.includes(a) ? 1 : 0;
}

/** Collapses runs like "Ajin, Volume 12", "Ajin, Volume 13" to the first one. */
export function collapseSeries(books) {
  const seen = new Set();
  return books.filter(book => {
    const key = simple(String(book.title).replace(/[,:(#]?\s*(?:vol(?:ume)?\.?|book|part|#)\s*\d+.*$/i, '').replace(/\s+\d+\s*$/, '')) + '|' + surname(book.authors?.[0]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Mood and pace leanings from your reading: finished books count fully,
 * books well under way a bit, books left early count against.
 */
export function tasteFrom(entries, now = Date.now()) {
  const moods = {};
  const paces = {};
  let books = 0;
  let finished = 0;
  for (const { record, insight } of entries) {
    if (!insight?.moods) continue;
    const done = record.percent >= FINISHED || record.storygraphStatus === 'read';
    const stalled = !done && record.percent != null && record.percent < 0.25 && record.lastReadAt && now - record.lastReadAt > 45 * DAY;
    const weight = record.storygraphStatus === 'did-not-finish' || stalled ? -0.5 : done ? 1 : record.percent >= 0.5 ? 0.6 : record.percent > 0 ? 0.3 : 0;
    if (!weight) continue;
    books += 1;
    if (done) finished += 1;
    for (const [mood, percent] of Object.entries(insight.moods)) moods[mood] = (moods[mood] || 0) + weight * percent / 100;
    for (const [pace, percent] of Object.entries(insight.pace || {})) paces[pace] = (paces[pace] || 0) + weight * percent / 100;
  }
  const ranked = map => Object.entries(map).filter(([, score]) => score > 0).sort((a, b) => b[1] - a[1]);
  return { books, finished, moods: ranked(moods), paces: ranked(paces) };
}

/** How much a book's chips match a taste; also says why. */
export function tasteScore(book, taste) {
  const top = new Map(taste.moods.slice(0, 6));
  const shared = (book.moods || []).filter(mood => top.has(mood));
  const pace = taste.paces[0]?.[0];
  const score = shared.reduce((sum, mood) => sum + top.get(mood), 0) + (pace && book.pace === pace ? 0.5 : 0);
  return { score, shared, pace: pace && book.pace === pace ? pace : '' };
}

const digits = value => String(value || '').replace(/[^\dX]/gi, '').toUpperCase();
/** The edition a copy is: same ISBN, else a digital one with a page count. */
export function pickEdition(editions = [], item = {}) {
  const isbn = digits(item.isbn);
  return (isbn && editions.find(edition => digits(edition.isbn) === isbn))
    || editions.find(edition => /digital|kindle|ebook/i.test(edition.format) && edition.pages)
    || null;
}

export function createStoryGraphShelf({ store, reading, provider, owned = () => [], now = Date.now, pause = ms => new Promise(resolve => setTimeout(resolve, ms)), gapMs = 700, log = () => {}, cache = null, onFinished = () => {} }) {
  const state = {
    fill: { running: false, done: 0, total: 0, found: 0, at: null, error: '' },
    sync: { running: false, at: null, pushed: 0, pulled: 0, error: '', username: '', lists: {} },
  };
  let queue = Promise.resolve();
  const serial = task => (queue = queue.then(task, task));

  const libraries = () => Object.values(store.read().libraries || {});
  const books = () => libraries().flatMap(library => (library.items || []).filter(item => (item.type || 'book') === 'book').map(item => ({ library, item })));

  async function findBook(sg, item) {
    for (const { query, title } of lookupQueries(item)) {
      const results = await sg.search(query);
      const best = results.map(result => ({ result, fit: titleFit(result.title, title) })).sort((a, b) => b.fit - a.fit)[0];
      if (best?.fit) return sg.book(best.result.id);
      await pause(gapMs);
    }
    return null;
  }

  /** The fields one StoryGraph book gives a shelf item: insights always, details only where empty. */
  function patchFor(item, book) {
    const candidate = toMetadataCandidate(book);
    const patch = { storygraph: book.insights, storygraphId: book.id, storygraphUrl: book.url, storygraphSeriesId: book.seriesId || '', storygraphPages: book.pages || null, storygraphAuthorIds: book.authorIds || [], storygraphFavorite: Boolean(book.favorite), storygraphCheckedAt: now() };
    const sources = { storygraph: 'StoryGraph' };
    const empty = key => item[key] == null || item[key] === '' || (Array.isArray(item[key]) && !item[key].length);
    for (const key of ['description', 'tags', 'series', 'publisher', 'isbn', 'language', 'coverUrl']) {
      const value = candidate[key];
      if (empty(key) && value != null && value !== '' && !(Array.isArray(value) && !value.length)) { patch[key] = value; sources[key] = 'StoryGraph'; }
    }
    if (patch.series && candidate.seriesIndex != null && empty('seriesIndex')) { patch.seriesIndex = candidate.seriesIndex; sources.seriesIndex = 'StoryGraph'; }
    return { ...patch, metadataSource: sources };
  }

  /** Finds StoryGraph details for every book that has none. `force` asks again for misses. */
  function fill({ force = false, only = null } = {}) {
    return serial(async () => {
      const sg = provider();
      if (!sg) return state.fill;
      // Books found before series were read are looked at once more.
      const wanted = books().filter(({ item }) => (only ? only.includes(item.id)
        : item.storygraphId ? item.storygraphSeriesId === undefined || item.storygraphPages === undefined || item.storygraphAuthorIds === undefined
          : force || !item.storygraphCheckedAt || now() - item.storygraphCheckedAt > RECHECK_MISSES));
      // The shelf's copy and the Kindle's copy are one lookup.
      const groups = new Map();
      for (const entry of wanted) {
        const key = bookKey(entry.item.title, entry.item.authors);
        groups.set(key, [...(groups.get(key) || []), entry]);
      }
      Object.assign(state.fill, { running: true, done: 0, total: groups.size, found: 0, error: '' });
      try {
        for (const group of groups.values()) {
          let book = null;
          const known = group[0].item.storygraphId;
          try { book = known && !only ? await sg.book(known) : await findBook(sg, group[0].item); }
          catch (error) {
            if (error.code === 'challenge') throw error;
            log(`StoryGraph lookup failed for ${group[0].item.title}: ${error.message}`);
          }
          // The page count of the edition this copy is: its ISBN, else an ebook.
          let editions = [];
          if (book && sg.editions) {
            await pause(gapMs);
            editions = await sg.editions(book.id).catch(() => []);
          }
          for (const { library, item } of group) {
            const edition = book && pickEdition(editions, item);
            store.updateItem(library.id, item.id, book ? patchFor(item, edition?.pages ? { ...book, pages: edition.pages } : book) : { storygraphCheckedAt: now() });
          }
          if (book) state.fill.found += 1;
          state.fill.done += 1;
          await pause(gapMs);
        }
      } catch (error) {
        state.fill.error = error.message;
      } finally {
        state.fill.running = false;
        state.fill.at = now();
      }
      return { ...state.fill };
    });
  }

  /** Kindred's reading record for each shelf item, by item id. */
  function readingByItem() {
    const view = reading.view(libraries());
    const map = new Map();
    for (const book of view.books) for (const id of book.itemIds) map.set(id, book);
    return map;
  }

  /**
   * Status and progress, both ways. For each book on StoryGraph, the side that
   * changed since the last sync wins; when both did, the further along one does.
   * A "read" on StoryGraph is never moved back by Kindred.
   */
  function sync() {
    return serial(async () => {
      const sg = provider();
      if (!sg) return state.sync;
      Object.assign(state.sync, { running: true, pushed: 0, pulled: 0, error: '' });
      try {
        const username = await sg.account();
        if (!username) throw new Error('StoryGraph is signed out. Sign in again in Settings.');
        state.sync.username = username;
        const onStoryGraph = new Map();
        const lists = {};
        for (const [list, status] of [['to-read', 'to-read'], ['currently-reading', 'currently-reading'], ['books-read', 'read'], ['did-not-finish', 'did-not-finish']]) {
          lists[status] = await sg.list(list, username).catch(() => []);
          for (const book of lists[status]) if ((RANK[status] || 0) > (RANK[onStoryGraph.get(book.id)?.status] || 0)) onStoryGraph.set(book.id, { status, book });
          await pause(gapMs);
        }
        // Books on your lists that the shelf has under no StoryGraph id yet.
        const byKey = new Map([...onStoryGraph.values()].map(entry => [bookKey(entry.book.title, entry.book.authors), entry.book.id]));
        for (const { library, item } of books()) {
          if (item.storygraphId) continue;
          const id = byKey.get(bookKey(item.title, item.authors));
          if (id) store.updateItem(library.id, item.id, { storygraphId: id, storygraphUrl: `https://app.thestorygraph.com/books/${id}` });
        }

        const progress = readingByItem();
        const seen = new Set();
        for (const { library, item } of books()) {
          const id = item.storygraphId;
          if (!id || seen.has(id)) continue;
          seen.add(id);
          const copies = books().filter(entry => entry.item.storygraphId === id);
          const record = copies.map(entry => progress.get(entry.item.id)).find(Boolean);
          let kindred = record?.status === 'finished' ? 'read' : record?.status === 'reading' ? 'currently-reading' : null;
          // A paused or abandoned book stays that way until you open it again.
          const held = item.storygraphHold;
          if (held && kindred === 'currently-reading') {
            if ((record?.lastReadAt || 0) <= held.at) kindred = held.status;
            else for (const copy of copies) store.updateItem(copy.library.id, copy.item.id, { storygraphHold: null });
          }
          const remote = onStoryGraph.get(id)?.status || null;
          const last = item.storygraphSynced?.status ?? null;
          const remoteMoved = remote !== last;
          const localMoved = kindred !== null && kindred !== last;
          let status = remote;
          // Paused books are on no list Kindred reads, so StoryGraph looks silent about them.
          if (held && kindred === held.status && !remote) status = held.status;

          if (kindred && kindred !== status && remote !== 'read' && (localMoved && (!remoteMoved || (RANK[kindred] || 0) >= (RANK[remote] || 0)))) {
            await sg.setStatus(id, kindred);
            status = kindred;
            state.sync.pushed += 1;
            await pause(gapMs);
          } else if (remote && remoteMoved && remote !== kindred && remote === 'read' && record?.status !== 'finished') {
            reading.setPercent(item, library, 1, 'storygraph');
            state.sync.pulled += 1;
          }

          if (status === 'read' && remote !== 'read') {
            for (const copy of copies) store.updateItem(copy.library.id, copy.item.id, { storygraphRatePending: true });
            onFinished(item);
          }
          // Everything on the shelf is a book you own.
          if (copies.some(copy => copy.library.kind === 'local') && !item.storygraphOwned) {
            try {
              await sg.markOwned(id);
              for (const copy of copies) store.updateItem(copy.library.id, copy.item.id, { storygraphOwned: true });
              state.sync.pushed += 1;
            } catch (error) { log(`StoryGraph owned: ${error.message}`); }
            await pause(gapMs);
          }
          // Up Next is kept in Kindred; StoryGraph gets each new one.
          if (item.upNext && !item.storygraphUpNext && status !== 'read' && status !== 'currently-reading') {
            try {
              if (!status) { await sg.setStatus(id, 'to-read'); status = 'to-read'; await pause(gapMs); }
              await sg.addUpNext(id);
              for (const copy of copies) store.updateItem(copy.library.id, copy.item.id, { storygraphUpNext: true });
              state.sync.pushed += 1;
            } catch (error) { log(`StoryGraph Up Next: ${error.message}`); }
            await pause(gapMs);
          }

          let percent = record?.percent ?? null;
          if (status === 'currently-reading') {
            const theirs = (await sg.progress(id).catch(() => null))?.percent ?? null;
            await pause(gapMs);
            if (percent != null && (theirs == null || percent - theirs >= 0.01)) {
              await sg.setProgress(id, percent);
              state.sync.pushed += 1;
              await pause(gapMs);
            } else if (theirs != null && (percent == null || theirs - percent >= 0.01)) {
              reading.setPercent(item, library, theirs, 'storygraph');
              percent = theirs;
              state.sync.pulled += 1;
            }
          }
          for (const copy of copies) store.updateItem(copy.library.id, copy.item.id, { storygraphStatus: status, storygraphSynced: { status, percent, at: now() } });
        }
        // What is on your StoryGraph lists but not on the shelf, for the Store.
        const have = new Set(books().map(({ item }) => item.storygraphId).filter(Boolean));
        state.sync.lists = Object.fromEntries(Object.entries(lists).map(([status, list]) => [status, list.filter(book => !have.has(book.id))]));
      } catch (error) {
        state.sync.error = error.message;
      } finally {
        state.sync.running = false;
        state.sync.at = now();
      }
      return { ...state.sync };
    });
  }

  function taste() {
    const progress = readingByItem();
    const seen = new Set();
    const entries = [];
    for (const { item } of books()) {
      if (!item.storygraph || seen.has(item.storygraphId || item.id)) continue;
      seen.add(item.storygraphId || item.id);
      const record = progress.get(item.id) || {};
      entries.push({ record: { ...record, storygraphStatus: item.storygraphStatus }, insight: item.storygraph, item });
    }
    return { ...tasteFrom(entries, now()), sources: entries.filter(entry => (entry.record.percent || 0) > 0 || entry.record.storygraphStatus === 'read').map(entry => entry.item) };
  }

  const ownedKeys = () => new Set(owned().map(book => bookKey(book.title, book.authors)));

  /** Books like the ones you finish: StoryGraph's similar books for each, ranked by your moods. */
  async function forYou({ similar }) {
    const profile = taste();
    if (!profile.moods.length) return { taste: profile, books: [] };
    const have = ownedKeys();
    const pool = new Map();
    for (const item of profile.sources.slice(0, 6)) {
      if (!item.storygraphId) continue;
      for (const book of await similar(item.storygraphId)) {
        if (have.has(bookKey(book.title, book.authors)) || pool.has(book.id)) continue;
        pool.set(book.id, { ...book, because: [`“${item.title}”`] });
      }
    }
    const ranked = [...pool.values()]
      .map(book => ({ book, ...tasteScore(book, profile) }))
      .filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .map(entry => ({ ...entry.book, why: [entry.shared.join(', '), entry.pace && `${entry.pace}-paced`].filter(Boolean).join(' · ') }));
    return { taste: { books: profile.books, finished: profile.finished, moods: profile.moods.slice(0, 6), paces: profile.paces.slice(0, 2) }, books: collapseSeries(ranked).slice(0, 18) };
  }

  /** StoryGraph's similar books for one book, those matching your moods first. */
  async function similarFor(id, { similar }) {
    const profile = taste();
    const have = ownedKeys();
    const books = (await similar(id)).filter(book => !have.has(bookKey(book.title, book.authors)));
    if (!profile.moods.length) return collapseSeries(books).map(book => ({ ...book, why: [book.moods.slice(0, 2).join(', '), book.pace && `${book.pace}-paced`].filter(Boolean).join(' · ') }));
    // Keep StoryGraph's own order as a tie-breaker: it already knows what is alike.
    return collapseSeries(books)
      .map((book, index) => ({ book, index, ...tasteScore(book, profile) }))
      .sort((a, b) => (b.score - a.score) || (a.index - b.index))
      .map(entry => ({ ...entry.book, why: entry.shared.length ? `${entry.shared.join(', ')}, like ${profile.finished ? 'the books you finish' : 'your books'}` : [entry.book.moods.slice(0, 2).join(', '), entry.book.pace && `${entry.book.pace}-paced`].filter(Boolean).join(' · ') }));
  }

  /** One page of books for moods, paces and genres, without long series runs. */
  async function discover(filters, { page = 1, cache = null } = {}) {
    const sg = provider();
    if (!sg) return [];
    const key = `discover:${JSON.stringify({ ...filters, page })}`;
    const kept = cache?.get(key);
    const books = kept && now() - kept.at < DAY ? kept.value : await sg.discover({ ...filters, page });
    if (!kept || now() - kept.at >= DAY) cache?.set(key, books);
    const have = ownedKeys();
    return collapseSeries(books).map(book => ({ ...book, owned: have.has(bookKey(book.title, book.authors)) }));
  }

  const cached = async (key, ttl, load) => {
    const kept = cache?.get(key);
    if (kept && now() - kept.at < ttl) return kept.value;
    try {
      const value = await load();
      cache?.set(key, value);
      return value;
    } catch (error) {
      if (kept) return kept.value;
      throw error;
    }
  };

  /** Up Next: shelf books in the order you want them, oldest pick first. */
  function upNext() {
    const progress = readingByItem();
    return books().filter(({ library, item }) => library.kind === 'local' && item.upNext)
      .filter(({ item }) => !['finished'].includes(progress.get(item.id)?.status))
      .sort((a, b) => a.item.upNext - b.item.upNext)
      .map(({ library, item }) => ({ libraryId: library.id, item }));
  }
  function setUpNext(itemId, on) {
    for (const { library, item } of books()) {
      if (item.id !== itemId) continue;
      store.updateItem(library.id, item.id, on ? { upNext: now(), storygraphUpNext: false } : { upNext: null });
    }
    return upNext();
  }

  /** StoryGraph's "who is this for" line, and yours once it knows your taste. Kept a week. */
  async function preview(item) {
    const sg = provider();
    if (!sg || !item.storygraphId) return null;
    const personal = taste().finished > 0;
    return cached(`preview:${item.storygraphId}:${personal}`, 7 * DAY, () => sg.preview(item.storygraphId, { personal }));
  }

  /** For each series you have a book from: what is missing before your last one, and what comes next. */
  async function seriesGaps() {
    const sg = provider();
    if (!sg) return [];
    const mine = books().filter(({ item }) => item.storygraphSeriesId);
    const ids = [...new Set(mine.map(({ item }) => item.storygraphSeriesId))];
    const have = new Set(books().map(({ item }) => item.storygraphId).filter(Boolean));
    const haveKeys = ownedKeys();
    const out = [];
    for (const seriesId of ids) {
      const list = await cached(`series:${seriesId}`, 7 * DAY, () => sg.series(seriesId)).catch(() => []);
      const numbered = list.filter(book => Number.isInteger(book.seriesIndex));
      const owns = book => have.has(book.id) || haveKeys.has(bookKey(book.title, book.authors));
      const indexes = numbered.filter(owns).map(book => book.seriesIndex);
      if (!indexes.length) continue;
      const top = Math.max(...indexes);
      const byIndex = new Map();
      for (const book of numbered) if (!byIndex.has(book.seriesIndex)) byIndex.set(book.seriesIndex, book);
      const missing = [...byIndex.values()].filter(book => book.seriesIndex < top && !indexes.includes(book.seriesIndex)).sort((a, b) => a.seriesIndex - b.seriesIndex);
      const next = [...byIndex.values()].filter(book => book.seriesIndex > top).sort((a, b) => a.seriesIndex - b.seriesIndex)[0] || null;
      if (!missing.length && !next) continue;
      out.push({ seriesId, series: numbered[0]?.series || mine.find(({ item }) => item.storygraphSeriesId === seriesId).item.series, have: indexes.sort((a, b) => a - b), total: byIndex.size, missing, next });
    }
    return out;
  }

  async function stats(year = 0) {
    const sg = provider();
    if (!sg) return null;
    const username = state.sync.username || await sg.account();
    if (!username) return null;
    return cached(`stats:${username}:${year}`, 60 * 60_000, () => sg.stats(username, year));
  }

  /** Stars and a review for a finished book, sent to StoryGraph. */
  async function review(itemId, { rating, text }) {
    const sg = provider();
    if (!sg) throw new Error('Sign in to StoryGraph in Settings first.');
    const entries = books().filter(({ item }) => item.id === itemId);
    const id = entries[0]?.item.storygraphId;
    if (!id) throw new Error('This book is not linked to StoryGraph yet.');
    if (entries[0].item.storygraphStatus !== 'read') { await sg.setStatus(id, 'read'); await pause(gapMs); }
    await sg.review(id, { rating, text });
    for (const { library, item } of books().filter(({ item }) => item.storygraphId === id)) {
      store.updateItem(library.id, item.id, { storygraphStatus: 'read', storygraphRating: rating, storygraphRatePending: false });
    }
    return { rating };
  }
  /** Finished books waiting for stars, one per StoryGraph book, shelf copy first. */
  function toRate() {
    const seen = new Set();
    return books().sort((a, b) => (a.library.kind === 'local' ? -1 : 0) - (b.library.kind === 'local' ? -1 : 0))
      .filter(({ item }) => item.storygraphRatePending && !seen.has(item.storygraphId) && seen.add(item.storygraphId))
      .map(({ library, item }) => ({ libraryId: library.id, item }));
  }
  function skipReview(itemId) {
    const id = books().find(({ item }) => item.id === itemId)?.item.storygraphId;
    for (const { library, item } of books().filter(({ item }) => item.id === itemId || (id && item.storygraphId === id))) {
      store.updateItem(library.id, item.id, { storygraphRatePending: false });
    }
  }

  // Pause and give up: kept until you read the book again.
  function stalled() {
    const progress = readingByItem();
    const seen = new Set();
    return books().filter(({ item }) => {
      const record = progress.get(item.id);
      const key = item.storygraphId || item.id;
      if (!record || record.status !== 'reading' || seen.has(key)) return false;
      seen.add(key);
      if (item.storygraphHold && (record.lastReadAt || 0) <= item.storygraphHold.at) return false;
      if (item.storygraphKeep && now() - item.storygraphKeep < STALLED_AFTER) return false;
      return record.lastReadAt && now() - record.lastReadAt > STALLED_AFTER;
    }).map(({ library, item }) => ({ libraryId: library.id, item: { ...item, lastReadAt: progress.get(item.id).lastReadAt, percent: progress.get(item.id).percent } }));
  }
  const copiesOf = itemId => {
    const first = books().find(({ item }) => item.id === itemId);
    if (!first) throw new Error('Book not found');
    const id = first.item.storygraphId;
    return { id, copies: books().filter(({ item }) => item.id === itemId || (id && item.storygraphId === id)) };
  };
  /** status: 'paused', 'did-not-finish', or 'keep' to say you are still reading it. */
  async function hold(itemId, status) {
    const { id, copies } = copiesOf(itemId);
    if (status === 'keep') {
      for (const { library, item } of copies) store.updateItem(library.id, item.id, { storygraphKeep: now(), storygraphHold: null });
      return { status };
    }
    if (!['paused', 'did-not-finish'].includes(status)) throw new Error('Pick pause or give up.');
    const sg = provider();
    if (sg && id) await sg.setStatus(id, status);
    for (const { library, item } of copies) {
      store.updateItem(library.id, item.id, { storygraphHold: { status, at: now() }, ...(id ? { storygraphStatus: status, storygraphSynced: { ...(item.storygraphSynced || {}), status, at: now() } } : {}) });
    }
    return { status };
  }

  async function challenge() {
    const sg = provider();
    if (!sg) return null;
    const username = state.sync.username || await sg.account();
    if (!username) return null;
    return cached(`challenge:${username}:${new Date(now()).getFullYear()}`, 60 * 60_000, () => sg.challenge(username));
  }
  async function setGoal(books) {
    const sg = provider();
    if (!sg) throw new Error('Sign in to StoryGraph in Settings first.');
    await sg.setGoal(books);
    const username = state.sync.username || await sg.account();
    const fresh = await sg.challenge(username);
    cache?.set(`challenge:${username}:${new Date(now()).getFullYear()}`, fresh);
    return fresh;
  }

  async function setMyTags(itemId, tags) {
    const clean = [...new Set((tags || []).map(tag => String(tag).trim().toLowerCase()).filter(Boolean))].slice(0, 30);
    const { id, copies } = copiesOf(itemId);
    const sg = provider();
    if (sg && id) await sg.setTags(id, clean);
    for (const { library, item } of copies) store.updateItem(library.id, item.id, { myTags: clean });
    return { tags: clean, sent: Boolean(sg && id) };
  }
  async function setFavorite(itemId, on) {
    const { id, copies } = copiesOf(itemId);
    const sg = provider();
    if (sg && id) await sg.setFavorite(id, on);
    for (const { library, item } of copies) store.updateItem(library.id, item.id, { storygraphFavorite: Boolean(on) });
    return { favorite: Boolean(on), sent: Boolean(sg && id) };
  }

  /** Books by authors on your shelf that you do not have, newest first. */
  async function fromYourAuthors({ pages = 6, limit = 18 } = {}) {
    const sg = provider();
    if (!sg) return [];
    const authors = new Map();
    for (const { item } of books()) for (const authorId of item.storygraphAuthorIds || []) {
      if (!authors.has(authorId)) authors.set(authorId, item.authors?.[0] || '');
    }
    const have = new Set(books().map(({ item }) => item.storygraphId).filter(Boolean));
    const haveKeys = ownedKeys();
    const shortKey = book => bookKey(String(book.title).split(':')[0], book.authors?.slice(0, 1));
    const ownedShort = new Set(books().map(({ item }) => shortKey(item)));
    const found = new Map();
    for (const [authorId] of [...authors].slice(0, 10)) {
      const list = await cached(`author:${authorId}`, 7 * DAY, async () => {
        const all = [];
        for (let page = 1; page <= pages; page += 1) {
          const { books: some, more } = await sg.authorBooks(authorId, { page });
          all.push(...some);
          if (!more) break;
          await pause(gapMs);
        }
        return all;
      }).catch(() => []);
      for (const book of list) {
        if (have.has(book.id) || haveKeys.has(bookKey(book.title, book.authors)) || ownedShort.has(shortKey(book))) continue;
        if ((book.authors || []).length > 3) continue; // anthologies
        const key = shortKey(book);
        const kept = found.get(key);
        if (!kept || (book.year || 0) > (kept.year || 0)) found.set(key, { ...book, why: `${book.authors[0]}${book.year ? `, ${book.year}` : ''}` });
      }
    }
    return [...found.values()].sort((a, b) => (b.year || 0) - (a.year || 0)).slice(0, limit);
  }

  /** StoryGraph's popular books this week, in the order your moods like them. */
  async function popular({ cache: pageCache } = {}) {
    const result = await discover({}, { page: 1, cache: pageCache });
    const profile = taste();
    return (result.books || result).filter(book => !book.owned)
      .map(book => ({ book, fit: tasteScore(book, profile) }))
      .sort((a, b) => b.fit.score - a.fit.score)
      .map(({ book, fit }) => ({ ...book, why: fit.shared.length ? `Popular this week, and ${fit.shared.join(', ')}` : 'Popular this week' }));
  }

  /** What is in each book, for Store results. Cached a month; asked one at a time. */
  const notesQueue = { running: Promise.resolve() };
  async function notesFor(ids = []) {
    const sg = provider();
    if (!sg) return {};
    const out = {};
    const wanted = [...new Set(ids)].filter(id => /^[a-f0-9-]{36}$/i.test(id)).slice(0, 12);
    // Own copies already know.
    for (const { item } of books()) if (wanted.includes(item.storygraphId) && item.storygraph?.warnings) out[item.storygraphId] = item.storygraph.warnings;
    const job = notesQueue.running.then(async () => {
      for (const id of wanted.filter(entry => !out[entry])) {
        const fresh = !cache?.get(`notes:${id}`);
        out[id] = await cached(`notes:${id}`, 30 * DAY, () => sg.contentNotes(id)).catch(() => null);
        if (fresh) await pause(gapMs);
      }
    });
    notesQueue.running = job.catch(() => {});
    await job;
    const short = notes => {
      if (!notes) return null;
      const lot = (notes.graphic || []).map(entry => entry.name);
      return { lot, some: (notes.moderate || []).map(entry => entry.name).filter(name => !lot.includes(name)) };
    };
    return Object.fromEntries(Object.entries(out).filter(([, notes]) => notes).map(([id, notes]) => [id, short(notes)]));
  }

  /** A first page for the Kindle copy: what StoryGraph readers say about it. */
  async function cardFor(item) {
    if (!item?.storygraph) return null;
    const moods = Object.entries(item.storygraph.moods || {}).filter(([, value]) => value >= 25).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([mood]) => mood);
    const pace = Object.entries(item.storygraph.pace || {}).sort((a, b) => b[1] - a[1])[0]?.[0];
    const lot = (item.storygraph.warnings?.graphic || []).slice(0, 8).map(entry => entry.name);
    const some = (item.storygraph.warnings?.moderate || []).slice(0, 6).map(entry => entry.name);
    const line = await preview(item).catch(() => null);
    return { moods, pace, lot, some, rating: item.storygraph.rating || null, line: line?.personal || line?.general || '', series: item.series ? `${item.series}${item.seriesIndex ? ` #${item.seriesIndex}` : ''}` : '' };
  }

  return { notesFor, stalled, hold, challenge, setGoal, setMyTags, setFavorite, fromYourAuthors, popular, cardFor, upNext, setUpNext, preview, seriesGaps, stats, review, skipReview, toRate, fill, sync, taste, forYou, discover, similarFor, findBook: item => findBook(provider(), item), status: () => structuredClone(state) };
}
