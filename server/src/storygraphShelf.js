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
const RANK = { 'to-read': 1, 'did-not-finish': 2, 'currently-reading': 3, read: 4 };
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

export function createStoryGraphShelf({ store, reading, provider, owned = () => [], now = Date.now, pause = ms => new Promise(resolve => setTimeout(resolve, ms)), gapMs = 700, log = () => {} }) {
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
    const patch = { storygraph: book.insights, storygraphId: book.id, storygraphUrl: book.url, storygraphCheckedAt: now() };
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
      const wanted = books().filter(({ item }) => (only ? only.includes(item.id) : !item.storygraphId && (force || !item.storygraphCheckedAt || now() - item.storygraphCheckedAt > RECHECK_MISSES)));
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
          try { book = await findBook(sg, group[0].item); }
          catch (error) {
            if (error.code === 'challenge') throw error;
            log(`StoryGraph lookup failed for ${group[0].item.title}: ${error.message}`);
          }
          for (const { library, item } of group) store.updateItem(library.id, item.id, book ? patchFor(item, book) : { storygraphCheckedAt: now() });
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
          const kindred = record?.status === 'finished' ? 'read' : record?.status === 'reading' ? 'currently-reading' : null;
          const remote = onStoryGraph.get(id)?.status || null;
          const last = item.storygraphSynced?.status ?? null;
          const remoteMoved = remote !== last;
          const localMoved = kindred !== null && kindred !== last;
          let status = remote;

          if (kindred && kindred !== remote && remote !== 'read' && (localMoved && (!remoteMoved || (RANK[kindred] || 0) >= (RANK[remote] || 0)))) {
            await sg.setStatus(id, kindred);
            status = kindred;
            state.sync.pushed += 1;
            await pause(gapMs);
          } else if (remote && remoteMoved && remote !== kindred && remote === 'read' && record?.status !== 'finished') {
            reading.setPercent(item, library, 1, 'storygraph');
            state.sync.pulled += 1;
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

  return { fill, sync, taste, forYou, discover, similarFor, findBook: item => findBook(provider(), item), status: () => structuredClone(state) };
}
